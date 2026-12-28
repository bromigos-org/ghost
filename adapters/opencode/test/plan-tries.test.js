import assert from "node:assert/strict"
import fs from "node:fs"
import http from "node:http"
import path from "node:path"
import { test } from "node:test"
import { createFallover } from "../lib/fallover.js"
import { serverMap, tryModel } from "../lib/servers.js"
import { createEventLog, memorySink } from "../../../packages/session/src/index.js"
import { tempDir } from "../../../test/temp.js"
import { LAB_SHORT, readSpent } from "../../../packages/jobs/src/index.js"
import { OFFER, offerKeys, takeKeys } from "../../../packages/keys/src/index.js"

// A plan that ran out with a reset days away is tried again with one cheap call, and a session moved off it
// goes back once the try answers.
//
// The stand-in serves what an OpenAI-compatible server serves for this call and refuses what it refuses:
// only POST /chat/completions (OpenAI's Chat Completions API, https://platform.openai.com/docs/api-reference/chat/create,
// "Request body", read 2026-12-27): another path is a 404, another verb a 405, a wrong key a 401, and a 400 for a
// body without `model` ("you must provide a model parameter") or `messages`, a message without a known `role` or
// with `content` neither a string nor an array of parts, a `max_tokens` that is not a whole number of at least 1,
// an argument the API does not know ("Unrecognized request argument supplied"), and a known optional argument
// whose value is not of the type or range the page gives it (ARGUMENTS, below). Its limit answer is OpenAI's real
// insufficient_quota body (as in packages/jobs/test/plans.test.js); a good answer is the API's completion shape.
const QUOTA_BODY = { error: { message: "You exceeded your current quota, please check your plan and billing details.", type: "insufficient_quota", param: null, code: "insufficient_quota" } }
const MIN = 60_000
// The message shapes of the Request body's `messages` (same page): developer, system and user messages carry
// `content` as a string or a non-empty array of parts (text parts { type: "text", text }, and for a user also
// { type: "image_url", image_url: { url } }); an assistant message has string content, or null or no content beside
// tool_calls, each { id, type: "function", function: { name, arguments: string } }; a
// tool message needs its tool_call_id and content. Anything else is refused. (The deprecated "function" role is
// not served by this stand-in: the try never sends it.)
const toolCall = (call) => typeof call?.id === "string" && call.id !== "" && call.type === "function" && typeof call.function?.name === "string" && call.function.name !== "" && typeof call.function.arguments === "string"
const textPart = (part) => part?.type === "text" && typeof part.text === "string"
const userPart = (part) => textPart(part) || (part?.type === "image_url" && typeof part.image_url?.url === "string")
const parts = (content, ok) => typeof content === "string" || (Array.isArray(content) && content.length > 0 && content.every(ok))
function validMessage(message) {
  if (!message || typeof message !== "object") return false
  if (message.role === "developer" || message.role === "system") return parts(message.content, textPart)
  if (message.role === "user") return parts(message.content, userPart)
  if (message.role === "assistant") {
    // tool_calls, when sent, is a non-empty list of { id, type: "function", function: { name, arguments } }.
    if (message.tool_calls !== undefined && !(Array.isArray(message.tool_calls) && message.tool_calls.length > 0 && message.tool_calls.every(toolCall))) return false
    return parts(message.content, textPart) || ((message.content === null || message.content === undefined) && Array.isArray(message.tool_calls))
  }
  if (message.role === "tool") return typeof message.tool_call_id === "string" && parts(message.content, textPart)
  return false
}
// The other arguments the stand-in knows, each held to the type and range the same page gives it ("Request body"):
// a value that is not one of those is a 400, as the real API answers "Invalid type for '<name>'" or a value out of
// range. Every one of these is optional and may also be null where the page says "or null".
const whole = (min, max = Infinity) => (value) => Number.isInteger(value) && value >= min && value <= max
const decimal = (min, max) => (value) => typeof value === "number" && Number.isFinite(value) && value >= min && value <= max
const orNull = (ok) => (value) => value === null || ok(value)
// A function's name and a response_format json_schema's name are both "a-z, A-Z, 0-9, or contain underscores and
// dashes, with a maximum length of 64" (same page); `tools` is a list of "A max of 128 functions".
const NAME = /^[A-Za-z0-9_-]{1,64}$/
const tool = (item) => item?.type === "function" && typeof item.function?.name === "string" && NAME.test(item.function.name) && (item.function.parameters === undefined || (typeof item.function.parameters === "object" && item.function.parameters !== null && !Array.isArray(item.function.parameters)))
const ARGUMENTS = {
  max_completion_tokens: orNull(whole(1)),
  temperature: orNull(decimal(0, 2)),
  top_p: orNull(decimal(0, 1)),
  n: orNull(whole(1, 128)),
  stream: orNull((value) => typeof value === "boolean"),
  stop: orNull((value) => typeof value === "string" || (Array.isArray(value) && value.length >= 1 && value.length <= 4 && value.every((item) => typeof item === "string"))),
  user: (value) => typeof value === "string",
  seed: orNull(Number.isInteger),
  tools: (value) => Array.isArray(value) && value.length <= 128 && value.every(tool),
  tool_choice: (value) => ["none", "auto", "required"].includes(value) || (value?.type === "function" && typeof value.function?.name === "string" && value.function.name !== ""),
  response_format: (value) => ["text", "json_object"].includes(value?.type) || (value?.type === "json_schema" && typeof value.json_schema?.name === "string" && NAME.test(value.json_schema.name)),
}
const KNOWN = new Set(["model", "messages", "max_tokens", ...Object.keys(ARGUMENTS)])

function standIn({ key = null } = {}) {
  // reply: (response, body) => what the server answers to a request it accepted, in place of its own completion,
  // so a test can play an odd answer; every request is still held to the checks above first.
  const state = { mode: "limit", requests: [], reply: null }
  const server = http.createServer((request, response) => {
    let raw = ""
    request.on("data", (chunk) => (raw += chunk))
    request.on("end", () => {
      const send = (status, body) => {
        response.writeHead(status, { "content-type": "application/json" })
        response.end(JSON.stringify(body))
      }
      if (request.url !== "/v1/chat/completions") return send(404, { error: { message: `Invalid URL (${request.method} ${request.url})`, type: "invalid_request_error" } })
      if (request.method !== "POST") return send(405, { error: { message: "Method not allowed", type: "invalid_request_error" } })
      if (key && request.headers.authorization !== `Bearer ${key}`) return send(401, { error: { message: "Incorrect API key provided", type: "invalid_request_error", code: "invalid_api_key" } })
      let body
      try {
        body = JSON.parse(raw)
      } catch {
        return send(400, { error: { message: "We could not parse the JSON body of your request.", type: "invalid_request_error" } })
      }
      if (typeof body.model !== "string" || !body.model) return send(400, { error: { message: "you must provide a model parameter", type: "invalid_request_error" } })
      if (!Array.isArray(body.messages) || !body.messages.length) return send(400, { error: { message: "Missing required parameter: 'messages'.", type: "invalid_request_error", param: "messages", code: "missing_required_parameter" } })
      const unknown = Object.keys(body).find((name) => !KNOWN.has(name))
      if (unknown) return send(400, { error: { message: `Unrecognized request argument supplied: ${unknown}`, type: "invalid_request_error" } })
      const bad = body.messages.findIndex((message) => !validMessage(message))
      if (bad !== -1) return send(400, { error: { message: `Invalid value for 'messages[${bad}]'.`, type: "invalid_request_error", param: `messages[${bad}]`, code: "invalid_value" } })
      if ("max_tokens" in body && !(Number.isInteger(body.max_tokens) && body.max_tokens >= 1)) return send(400, { error: { message: "Invalid type for 'max_tokens': expected an integer of at least 1.", type: "invalid_request_error", param: "max_tokens", code: "invalid_type" } })
      const wrong = Object.keys(ARGUMENTS).find((name) => name in body && !ARGUMENTS[name](body[name]))
      if (wrong) return send(400, { error: { message: `Invalid value for '${wrong}'.`, type: "invalid_request_error", param: wrong, code: "invalid_value" } })
      state.requests.push(body)
      if (state.mode === "limit") return send(429, QUOTA_BODY)
      if (state.reply) return state.reply(response, body)
      send(200, { id: "chatcmpl-1", object: "chat.completion", created: 1, model: body.model, choices: [{ index: 0, message: { role: "assistant", content: "Ok" }, finish_reason: "length" }], usage: { prompt_tokens: 8, completion_tokens: 1, total_tokens: 9 } })
    })
  })
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ state, url: `http://127.0.0.1:${server.address().port}/v1`, close: () => new Promise((done) => server.close(done)) })))
}

test("the try is one completion of one token on the plan's model, and reads a limit from the answer", async () => {
  const lab = await standIn({ key: "abc" })
  try {
    const entry = { provider: "lab", url: lab.url, keyEnv: "GHOST_GATEWAY_KEY" }
    assert.deepEqual(await tryModel(entry, "chatgpt-main", { env: { GHOST_GATEWAY_KEY: "abc" } }), { ok: false, error: { status: 429, message: QUOTA_BODY.error.message, body: JSON.stringify(QUOTA_BODY) } })
    assert.deepEqual(lab.state.requests, [{ model: "chatgpt-main", messages: [{ role: "user", content: "ok" }], max_tokens: 1 }])
    lab.state.mode = "ok"
    assert.deepEqual(await tryModel(entry, "chatgpt-main", { env: { GHOST_GATEWAY_KEY: "abc" } }), { ok: true })
    // The stand-in refuses a wrong key as the real one does: a try is no answer then.
    assert.equal((await tryModel(entry, "chatgpt-main", { env: { GHOST_GATEWAY_KEY: "wrong" } })).error.status, 401)
    assert.equal(await tryModel({ provider: "mine", account: true }, "chatgpt-main"), null, "an account has no address to call")
  } finally {
    await lab.close()
  }
})

test("a ghost job moved off a plan goes back to it when its try answers, days before the reset", async () => {
  const lab = await standIn()
  const dir = tempDir("ghost-tries-")
  const spentFile = path.join(dir, "ghost-shift", "plans.json")
  let clock = Date.parse("2026-12-06T20:00:00Z")
  const resets = clock + 3 * 86400_000
  const sink = memorySink()
  const sessions = { s1: { id: "s1", agent: "lead", model: { providerID: "lab", id: "chatgpt-main" } } }
  const calls = []
  const ctx = {
    session: {
      get: async ({ sessionID }) => ({ data: sessions[sessionID] }),
      switchModel: async ({ sessionID, model }) => (calls.push(["switch", model.id]), (sessions[sessionID].model = model)),
      prompt: async ({ text }) => calls.push(["prompt", text]),
      interrupt: async () => calls.push(["interrupt"]),
    },
  }
  // As ghost hands the plugin its gateway (bin/ghost.mjs settings): the address, no key needed here.
  const servers = serverMap({ servers: { gateway: { provider: "lab", url: lab.url } } }, "lab")
  const fallover = createFallover({ ctx: () => ctx, provider: "lab", log: createEventLog({ sinks: [sink] }), now: () => clock, servers, spentFile })
  try {
    const QUOTA = { type: "provider.quota", status: 429, message: "The usage limit has been reached", response: { body: JSON.stringify({ error: { type: "usage_limit_reached", resets_at: resets / 1000 } }) } }
    await fallover.handle({ type: "session.execution.failed", data: { sessionID: "s1", error: QUOTA } })
    assert.deepEqual(calls[0], ["switch", LAB_SHORT])
    assert.equal(fallover.book.isOut("chatgpt", clock), true)

    // Thirty minutes on, the plan is still out: the try answers with a limit, and the session stays.
    clock += 30 * MIN
    await fallover.tick()
    assert.equal(lab.state.requests.length, 1)
    assert.equal(lab.state.requests[0].model, "chatgpt-main")
    assert.equal(fallover.book.isOut("chatgpt", clock), true)
    assert.equal(sessions.s1.model.id, LAB_SHORT)
    // Ten minutes later: not tried again yet.
    clock += 10 * MIN
    await fallover.tick()
    assert.equal(lab.state.requests.length, 1)

    // The plan comes back early; at the next try the session is back on its first model.
    lab.state.mode = "ok"
    clock += 20 * MIN
    await fallover.tick()
    assert.equal(lab.state.requests.length, 2)
    assert.equal(fallover.book.isOut("chatgpt", clock), false)
    assert.equal(sessions.s1.model.id, "chatgpt-main")
    const back = sink.events.filter((e) => e.type === "model.switched").at(-1)
    assert.deepEqual([back.data.from, back.data.to, back.data.reason], [LAB_SHORT, "chatgpt-main", "plan_reset"])
    assert.equal(readSpent(spentFile, clock).size, 0, "the next ghost does not start past it either")
    const row = { job: "lead", lane: null, model: "chatgpt-main", skipped: [] }
    assert.equal(fallover.current("lead", undefined, row), row, "new work starts on it again")
  } finally {
    fallover.close()
    await lab.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("the automatic probe starts when the 30-minute interval is due", async (t) => {
  const start = Date.parse("2026-12-06T20:00:00Z")
  const reset = new Date(start + 3 * 86400_000).toISOString()
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: start })
  const tried = []
  const fallover = createFallover({
    provider: "lab",
    servers: serverMap({}),
    tryPlan: async (plan) => {
      tried.push(plan)
      return { ok: true }
    },
  })
  try {
    fallover.book.markOut("chatgpt", reset)
    await fallover.tick()
    t.mock.timers.tick(30 * MIN - 1)
    assert.deepEqual(tried, [])
    t.mock.timers.tick(1)
    assert.deepEqual(tried, ["chatgpt"])
    await Promise.resolve()
    await Promise.resolve()
    assert.equal(fallover.book.isOut("chatgpt"), false)
  } finally {
    fallover.close()
  }
})

test("with only the gateway, the try goes to the address and key ghost offered the plugin for it", async () => {
  const lab = await standIn({ key: "abc" })
  // As `ghost` offers them (bin/ghost.mjs): the gateway's route for provider "lab" and its key.
  const { offer, close } = await offerKeys({ keys: { GHOST_GATEWAY_KEY: "abc" }, routes: [{ provider: "lab", url: lab.url, key: "GHOST_GATEWAY_KEY" }] }, { env: {} })
  let clock = Date.parse("2026-12-06T20:00:00Z")
  const sessions = { s1: { id: "s1", agent: "lead", model: { providerID: "lab", id: "chatgpt-main" } } }
  const ctx = {
    session: {
      get: async ({ sessionID }) => ({ data: sessions[sessionID] }),
      switchModel: async ({ sessionID, model }) => (sessions[sessionID].model = model),
      prompt: async () => {},
      interrupt: async () => {},
    },
  }
  let fallover
  try {
    await takeKeys({ env: { [OFFER]: offer } })
    fallover = createFallover({ ctx: () => ctx, provider: "lab", log: createEventLog({ sinks: [memorySink()] }), now: () => clock })
    const QUOTA = { type: "provider.quota", status: 429, message: "The usage limit has been reached", response: { body: JSON.stringify({ error: { type: "usage_limit_reached", resets_at: (clock + 3 * 86400_000) / 1000 } }) } }
    await fallover.handle({ type: "session.execution.failed", data: { sessionID: "s1", error: QUOTA } })
    assert.equal(sessions.s1.model.id, LAB_SHORT)
    lab.state.mode = "ok"
    clock += 30 * MIN
    await fallover.tick()
    assert.deepEqual(lab.state.requests.map((body) => body.model), ["chatgpt-main"], "the stand-in took the key: a wrong one is a 401")
    assert.equal(fallover.book.isOut("chatgpt", clock), false)
    assert.equal(sessions.s1.model.id, "chatgpt-main")
  } finally {
    fallover?.close()
    close()
    await lab.close()
  }
})

test("the stand-in refuses what the Chat Completions API refuses", async () => {
  const lab = await standIn()
  const post = (body, at = "/chat/completions", method = "POST") => fetch(`${lab.url}${at}`, { method, headers: { "content-type": "application/json" }, body: method === "POST" ? JSON.stringify(body) : undefined }).then((response) => response.status)
  try {
    const good = { model: "chatgpt-main", messages: [{ role: "user", content: "ok" }], max_tokens: 1 }
    assert.equal(await post(good), 429)
    assert.equal(await post(good, "/completions"), 404)
    assert.equal(await post(good, "/chat/completions", "GET"), 405)
    assert.equal(await post({ ...good, model: undefined }), 400)
    assert.equal(await post({ ...good, messages: [] }), 400)
    assert.equal(await post({ ...good, messages: [{ content: "ok" }] }), 400, "a message without a role")
    assert.equal(await post({ ...good, messages: [{ role: "person", content: "ok" }] }), 400, "an unknown role")
    assert.equal(await post({ ...good, messages: [{ role: "user", content: 5 }] }), 400, "content of the wrong type")
    assert.equal(await post({ ...good, messages: [{ role: "tool", content: "42" }] }), 400, "a tool message without tool_call_id")
    assert.equal(await post({ ...good, messages: [{ role: "user", content: [{ type: "colour", value: "blue" }] }] }), 400, "an unknown content part")
    assert.equal(await post({ ...good, messages: [{ role: "user", content: [{ type: "text" }] }] }), 400, "a text part without text")
    assert.equal(await post({ ...good, messages: [{ role: "user", content: [] }] }), 400, "an empty content array")
    assert.equal(await post({ ...good, messages: [{ role: "system", content: [{ type: "image_url", image_url: { url: "x" } }] }] }), 400, "an image in a system message")
    assert.equal(await post({ ...good, messages: [{ role: "function", content: "x", name: "f" }] }), 400, "the old function role")
    const call = { id: "c1", type: "function", function: { name: "f", arguments: "{}" } }
    for (const [tool_calls, why] of [[[null], "a null call"], [[{}], "an empty call"], [[], "an empty list"], [[{ ...call, type: "tool" }], "a call of another type"], [[{ ...call, id: undefined }], "a call without id"], [[{ ...call, function: { name: "f" } }], "a call without arguments"], [[{ ...call, function: { name: "f", arguments: {} } }], "arguments that are not a string"], [[{ ...call, function: { name: "", arguments: "{}" } }], "a call without a name"], ["c1", "tool_calls not a list"]])
      assert.equal(await post({ ...good, messages: [{ role: "assistant", content: null, tool_calls }, { role: "user", content: "ok" }] }), 400, why)
    assert.equal(await post({ ...good, messages: [{ role: "assistant", content: null }, { role: "user", content: "ok" }] }), 400, "null content without tool_calls")
    assert.equal(await post({ ...good, messages: [{ role: "user", content: [{ type: "text", text: "ok" }] }] }), 429, "text parts are served")
    assert.equal(await post({ ...good, messages: [{ role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "f", arguments: "{}" } }] }, { role: "tool", tool_call_id: "c1", content: "42" }, { role: "user", content: "ok" }] }), 429, "a tool round is served")
    for (const max_tokens of ["1", 0, 1.5, null]) assert.equal(await post({ ...good, max_tokens }), 400, `max_tokens ${JSON.stringify(max_tokens)}`)
    assert.equal(await post({ ...good, colour: "blue" }), 400, "an argument the API does not know")
    assert.equal(lab.state.requests.length, 3, "only the good requests got through")
  } finally {
    await lab.close()
  }
})

test("the stand-in holds each optional argument to its type and range, and serves it when it fits", async () => {
  const lab = await standIn()
  const post = (body) => fetch(`${lab.url}/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then(async (response) => ({ status: response.status, param: (await response.json()).error?.param }))
  try {
    const good = { model: "chatgpt-main", messages: [{ role: "user", content: "ok" }], max_tokens: 1 }
    const fn = { type: "function", function: { name: "look_up", parameters: { type: "object", properties: {} } } }
    // `tools` holds at most 128 functions; a json_schema's name is at most 64 of a-z, A-Z, 0-9, _ and -.
    const tools = (count) => Array.from({ length: count }, (_, i) => ({ type: "function", function: { name: `f${i}` } }))
    const schema = (name) => ({ type: "json_schema", json_schema: { name } })
    // name: [refused values], [served values], from the Request body of https://platform.openai.com/docs/api-reference/chat/create
    const cases = {
      stream: [["true", 1, {}], [true, false, null]],
      temperature: [["0.5", -0.1, 2.5, true], [0, 0.7, 2, null]],
      top_p: [["1", -0.5, 1.5], [0, 0.9, 1, null]],
      n: [["1", 0, 1.5, 129], [1, 3, null]],
      max_completion_tokens: [["1", 0, 2.5], [1, 64, null]],
      seed: [["7", 1.5], [7, -3, null]],
      stop: [[5, [], ["a", "b", "c", "d", "e"], [1]], ["\n", ["a", "b"], null]],
      user: [[5, null], ["someone"]],
      tools: [[{}, [{}], [{ type: "function" }], [{ type: "function", function: { name: "has space" } }], [{ ...fn, function: { name: "f", parameters: [] } }], tools(129)], [[], [fn], tools(128)]],
      tool_choice: [["sometimes", 5, { type: "function" }], ["none", "auto", "required", { type: "function", function: { name: "look_up" } }]],
      response_format: [["json", { type: "yaml" }, { type: "json_schema" }, ...["", "has space", "a.b", "x".repeat(65)].map(schema)], [{ type: "text" }, { type: "json_object" }, schema("answer"), schema("Answer_v-2"), schema("x".repeat(64))]],
    }
    const shown = (value) => (Array.isArray(value) && value.length > 4 ? `${value.length} tools` : JSON.stringify(value))
    let served = 0
    for (const [name, [refused, fits]] of Object.entries(cases)) {
      for (const value of refused) assert.deepEqual(await post({ ...good, [name]: value }), { status: 400, param: name }, `${name} ${shown(value)} is refused`)
      for (const value of fits) assert.equal((await post({ ...good, [name]: value })).status, 429, `${name} ${shown(value)} is served`), served++
    }
    assert.equal(lab.state.requests.length, served, "only the requests that fit got through")
  } finally {
    await lab.close()
  }
})

test("a 2xx is an answer only when it is a whole chat completion", async () => {
  const answers = {
    cut: (response) => (response.writeHead(200, { "content-type": "application/json", "content-length": "500" }), response.write('{"id":"chatcmpl-1","object":"chat.'), setTimeout(() => response.destroy(), 20)),
    empty: (response) => response.writeHead(200, { "content-type": "application/json" }).end(""),
    other: (response) => response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ object: "list", data: [] })),
    nochoice: (response) => response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id: "chatcmpl-1", object: "chat.completion", choices: [] })),
    nullchoice: (response) => response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id: "chatcmpl-1", object: "chat.completion", choices: [null] })),
    emptychoice: (response) => response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id: "chatcmpl-1", object: "chat.completion", choices: [{}] })),
    nomessage: (response) => response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id: "chatcmpl-1", object: "chat.completion", choices: [{ index: 0, message: null, finish_reason: "stop" }] })),
    userchoice: (response) => response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id: "chatcmpl-1", object: "chat.completion", choices: [{ index: 0, message: { role: "user", content: "Ok" }, finish_reason: "stop" }] })),
    emptycalls: (response) => response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id: "chatcmpl-1", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: 5, tool_calls: [] }, finish_reason: "tool_calls" }] })),
    nullcalls: (response) => response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id: "chatcmpl-1", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: null, tool_calls: [null, {}] }, finish_reason: "tool_calls" }] })),
    nocontent: (response) => response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id: "chatcmpl-1", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: null }, finish_reason: "stop" }] })),
    oddfinish: (response) => response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id: "chatcmpl-1", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "Ok" }, finish_reason: "whatever" }] })),
    nofinish: (response) => response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id: "chatcmpl-1", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "Ok" }, finish_reason: null }] })),
    badcontent: (response) => response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id: "chatcmpl-1", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: 5 }, finish_reason: "stop" }] })),
  }
  const lab = await standIn()
  lab.state.mode = "ok"
  const entry = { provider: "lab", url: lab.url }
  try {
    for (const [mode, answer] of Object.entries(answers)) {
      lab.state.reply = answer
      const tried = await tryModel(entry, "chatgpt-main")
      assert.equal(tried.ok, false, `${mode}: not an answer`)
      assert.equal(tried.error.status, 200)
    }
    assert.equal(lab.state.requests.length, Object.keys(answers).length, "every try passed the stand-in's request checks")
    lab.state.reply = answers.cut
    assert.match((await tryModel(entry, "chatgpt-main")).error.message, /could not be read/)
  } finally {
    await lab.close()
  }
})

test("a well-formed choice is an answer: text, or null content beside valid tool calls", async () => {
  const replies = [
    { index: 0, message: { role: "assistant", content: "O" }, finish_reason: "length" },
    { index: 0, message: { role: "assistant", content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "f", arguments: "{}" } }] }, finish_reason: "tool_calls" },
  ]
  const lab = await standIn()
  lab.state.mode = "ok"
  try {
    for (const reply of replies) {
      lab.state.reply = (response, body) => response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id: "chatcmpl-1", object: "chat.completion", created: 1, model: body.model, choices: [reply] }))
      assert.deepEqual(await tryModel({ provider: "lab", url: lab.url }, "chatgpt-main"), { ok: true }, JSON.stringify(reply))
    }
    assert.equal(lab.state.requests.length, replies.length, "every try passed the stand-in's request checks")
    // The same stand-in still refuses a request the API refuses: a try sent to another path or with a bad body is no answer.
    assert.equal((await tryModel({ provider: "lab", url: `${lab.url}/wrong` }, "chatgpt-main")).error.status, 404)
    assert.equal((await tryModel({ provider: "lab", url: lab.url }, "")), null, "no model, no try")
  } finally {
    await lab.close()
  }
})
