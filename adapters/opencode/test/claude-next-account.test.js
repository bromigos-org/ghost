// The move to your next Claude sign-in, written down (issue #187): when a CC: session's sign-in runs out (or is
// signed out) and another sign-in is free, the session's stream gets a `model.switched` event, reason
// "next_account", from and to the same CC: rung, naming the sign-in left and the one taken; plan fallover does
// not move it to ChatGPT. Against the stand-in Claude Code program the other Claude tests use
// (packages/claude/test/fake-claude.mjs) and the real event log (packages/session).
//
// What the real Claude Code says when a plan runs out or the sign-in is refused, as Anthropic publishes it: the
// Agent SDK's message types, @anthropic-ai/claude-agent-sdk 0.3.357 on npm (the SDK for Claude Code 2.1.357),
// sdk.d.ts, read 2026-12-23 (https://www.npmjs.com/package/@anthropic-ai/claude-agent-sdk; overview at
// https://code.claude.com/docs/en/agent-sdk/overview):
//   line 6984  SDKRateLimitEvent   { type: "rate_limit_event", rate_limit_info: SDKRateLimitInfo, uuid, session_id }
//   line 6999  SDKRateLimitInfo    status: "allowed" | "allowed_warning" | "rejected"; resetsAt?: number (unix seconds)
//   line 4452  SDKAssistantMessage error?: SDKAssistantMessageError
//   line 4543  SDKAssistantMessageError, the list in SDK_ERRORS below
//   line 7139  SDKResultSuccess / 7031 SDKResultError: type "result", subtype, is_error
// The first two tests below hold the stand-in program to those shapes for the two cases this file drives, and show
// that the SDK's other answers (a limit only warned of, an overloaded server) never pass a sign-in over.
//
// The OpenCode stand-in answers session.get({ sessionID }) with { data: Session.Info }, the shape plan fallover
// reads (lib/fallover.js sessionOf, test/fallover.test.js rig); an unknown session answers { data: undefined }.
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { createClaudeChild, programIdentity } from "../../../packages/claude/src/child.js"
import { createEventLog, memorySink } from "../../../packages/session/src/index.js"
import { accountLabel, accountSwitched, claudeError, createClaudeModels } from "../lib/claude.js"
import { createFallover } from "../lib/fallover.js"
import { serverMap } from "../lib/servers.js"

const FAKE = fileURLToPath(new URL("../../../packages/claude/test/fake-claude.mjs", import.meta.url))
const tool = (name) => ({ type: "function", name, description: `The ${name} tool.`, inputSchema: { type: "object", properties: {} } })
const TOOLS = [tool("shell"), tool("read")]
const user = (text) => ({ role: "user", content: [{ type: "text", text }] })
const fake = (...steps) => user(`FAKE:${JSON.stringify(steps)}`)
// sdk.d.ts line 4543, as published.
const SDK_ERRORS = ["authentication_failed", "oauth_org_not_allowed", "account_on_hold", "verification_required", "billing_error", "rate_limit", "overloaded", "invalid_request", "model_not_found", "server_error", "unknown", "max_output_tokens", "cloud_credential_error"]
const RATE_STATUS = ["allowed", "allowed_warning", "rejected"]

function rig(t, { accounts, now, agent = "builder-deep", home, startChild } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-cc-next-"))
  const logFile = path.join(dir, "log")
  const sink = memorySink()
  const log = createEventLog({ sinks: [sink] })
  const sessions = { ses_1: { id: "ses_1", agent, model: { providerID: "claude-code", id: "opus-5.5" } } }
  const ctx = { session: { get: async ({ sessionID }) => ({ data: sessions[sessionID] }) } }
  const models = createClaudeModels({
    file: FAKE,
    identity: programIdentity(FAKE),
    node: process.execPath,
    folderOf: async () => dir,
    env: { PATH: process.env.PATH, HOME: dir, FAKE_CLAUDE_LOG: logFile },
    accounts,
    now,
    onAccount: accountSwitched({ ctx: () => ctx, log, home: home ?? dir }),
    ...(startChild ? { startChild } : {}),
  })
  t.after(() => (models.close(), fs.rmSync(dir, { recursive: true, force: true })))
  const model = models.languageModel("opus-5.5")
  const history = []
  return {
    dir,
    ctx,
    models,
    switched: () => sink.events.filter((event) => event.type === "model.switched"),
    started: () => (fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []).filter((entry) => entry.argv).map((entry) => entry.account),
    async step(added = []) {
      history.push(...added)
      const { stream } = await model.doStream({ prompt: [{ role: "system", content: "You are the Builder." }, ...history], tools: TOOLS, headers: { "x-opencode-session-id": "ses_1" } })
      let text = ""
      for await (const part of stream) if (part.type === "text-delta") text += part.delta
      history.push({ role: "assistant", content: text ? [{ type: "text", text }] : [] })
      return text
    },
  }
}
const failure = (promise) => promise.then(() => assert.fail("no error"), (error) => error)
// The event is written after the step's error is handed back; wait for it, never longer than 5 s.
async function until(what, read) {
  for (let waited = 0; waited < 5000; waited += 20) {
    const found = read()
    if (found) return found
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  assert.fail(`no ${what}`)
}

// Each message the stand-in program printed, as the adapter heard it.
const heard = (seen) => seen.filter((event) => event.type === "message").map((event) => event.message)
function checkShape(message) {
  assert.equal(typeof message.uuid, "string", `${message.type}: uuid`)
  assert.equal(typeof message.session_id, "string", `${message.type}: session_id`)
  if (message.type === "rate_limit_event") {
    assert.ok(RATE_STATUS.includes(message.rate_limit_info?.status), `rate_limit_info.status ${message.rate_limit_info?.status}`)
    if ("resetsAt" in message.rate_limit_info) assert.ok(Number.isInteger(message.rate_limit_info.resetsAt) && message.rate_limit_info.resetsAt < 1e11, "resetsAt is unix seconds")
  }
  if (message.type === "assistant" && "error" in message) assert.ok(SDK_ERRORS.includes(message.error), `assistant error ${message.error}`)
  if (message.type === "result") assert.ok(typeof message.subtype === "string" && typeof message.is_error === "boolean", "result: subtype, is_error")
}

test("next_account: the stand-in's plan limit and refused sign-in have the shapes the published Agent SDK gives them", async (t) => {
  const seen = []
  const startChild = (asked) => createClaudeChild({ ...asked, on: (event) => (seen.push(event), asked.on(event)) })
  let clock = Date.now()
  const r = rig(t, { accounts: [null, "/accounts/work"], now: () => clock, startChild })
  const reset = Math.floor(clock / 1000) + 3600
  await failure(r.step([fake({ limit: reset, account: "default" })]))
  const limited = heard(seen)
  for (const message of limited) checkShape(message)
  const event = limited.find((message) => message.type === "rate_limit_event")
  assert.deepEqual(event.rate_limit_info, { status: "rejected", resetsAt: reset })
  assert.equal(limited.find((message) => message.type === "assistant" && message.error).error, "rate_limit")
  assert.equal(limited.find((message) => message.type === "result").is_error, true)

  seen.length = 0
  clock = reset * 1000 + 1
  await failure(r.step([fake({ error: "authentication_failed", text: "Not logged in · Please run /login" })]))
  const refused = heard(seen)
  for (const message of refused) checkShape(message)
  assert.equal(refused.find((message) => message.type === "assistant" && message.error).error, "authentication_failed")
})

// A program that prints exactly the messages it is given, SDK-shaped, for answers the stand-in program cannot give.
function scripted(lines) {
  return async ({ on }) => {
    const send = (message) => on({ type: "message", message: { uuid: crypto.randomUUID(), session_id: "scripted", ...message } })
    return {
      say: () => {
        send({ type: "system", subtype: "init", model: "claude-opus-5-5", apiKeySource: "none", tools: [] })
        for (const message of lines) send(message)
      },
      offer: () => {},
      answer: () => {},
      stop: () => {},
    }
  }
}

test("next_account: the SDK's other answers, a limit only warned of or an overloaded server, pass no sign-in over", async (t) => {
  const clock = Date.now()
  const reset = Math.floor(clock / 1000) + 3600
  const text = (said) => ({ type: "assistant", parent_tool_use_id: null, message: { id: crypto.randomUUID(), role: "assistant", content: [{ type: "text", text: said }] } })
  const warned = rig(t, {
    accounts: [null, "/accounts/work"],
    now: () => clock,
    startChild: scripted([{ type: "rate_limit_event", rate_limit_info: { status: "allowed_warning", resetsAt: reset, rateLimitType: "five_hour", utilization: 0.9 } }, { ...text("API Error: 500"), error: "server_error" }, { type: "result", subtype: "error_during_execution", is_error: true, errors: ["API Error: 500"] }]),
  })
  // The warning came before a failure of another kind: that failure is not the plan running out.
  const failed = await failure(warned.step([user("go")]))
  assert.deepEqual([failed.statusCode, failed.data.error.type], [503, "server_error"])
  assert.deepEqual(warned.models.accounts().map((one) => one.heldUntil), [null, null])

  const busy = rig(t, {
    accounts: [null, "/accounts/work"],
    now: () => clock,
    startChild: scripted([{ ...text("Overloaded"), error: "overloaded" }, { type: "result", subtype: "error_during_execution", is_error: true, errors: ["Overloaded"] }]),
  })
  const error = await failure(busy.step([user("go")]))
  assert.deepEqual([error.statusCode, error.isRetryable, error.data.error.type], [503, true, "overloaded"])
  assert.notEqual(error.data.error.type, claudeError({ status: 503, code: "claude_code_next_account", message: "" }).data.error.type)
  assert.deepEqual(busy.models.accounts().map((one) => one.heldUntil), [null, null])
  await new Promise((resolve) => setTimeout(resolve, 200))
  assert.deepEqual([...warned.switched(), ...busy.switched()], [])
})

test("next_account: a sign-in whose plan runs out writes model.switched to the next sign-in, not to ChatGPT", async (t) => {
  let clock = Date.now()
  const r = rig(t, { accounts: [null, "/accounts/work", "/accounts/third"], now: () => clock })
  const reset = Math.floor(clock / 1000) + 3600
  const error = await failure(r.step([fake({ limit: reset, account: "default" }, { text: "done on work" })]))
  assert.equal(error.statusCode, 503)
  const [moved] = await until("model.switched", () => (r.switched().length ? r.switched() : null))
  assert.equal(moved.actor, "engine")
  assert.deepEqual(moved.data, {
    job: "builder",
    lane: "deep",
    from: "CC:opus-5.5",
    to: "CC:opus-5.5",
    reason: "next_account",
    plan: "claude",
    provider: "claude-code",
    status: 402,
    resets_at: new Date(reset * 1000).toISOString(),
    account: { from: "your usual sign-in", to: "/accounts/work", number: 2, of: 3 },
    skipped: [],
  })

  // Plan fallover reads the same failure as OpenCode reports it, and leaves the session on its Claude rung.
  const chains = { "builder:deep": ["CC:opus-5.5", "chatgpt-deep"] }
  const calls = []
  const fallover = createFallover({
    ctx: () => ({ session: { get: r.ctx.session.get, switchModel: async (input) => calls.push(input), prompt: async () => {}, interrupt: async () => {} } }),
    provider: "lab",
    log: { emit: async () => calls.push("event") },
    engines: () => new Set(["claude-code"]),
    options: { chains },
    servers: serverMap({}, "lab"),
    modelError: (session) => r.models.errorOf(session),
  })
  t.after(() => fallover.close())
  await fallover.handle({ type: "session.execution.failed", data: { sessionID: "ses_1", error: { type: "provider.unknown", status: error.statusCode, message: error.message, response: { body: error.responseBody } } } })
  assert.deepEqual(calls, [], "no move to chatgpt-deep, no plan_limit event")

  // OpenCode tries the step again: it runs on the next sign-in.
  assert.equal(await r.step([]), "done on work")
  assert.deepEqual(r.started(), [null, "/accounts/work"])

  // That one runs out too: the third is next, and that is written down as well.
  await failure(r.step([fake({ limit: reset, account: "/accounts/work" })]))
  const second = await until("a second model.switched", () => r.switched()[1])
  assert.deepEqual(second.data.account, { from: "/accounts/work", to: "/accounts/third", number: 3, of: 3 })
})

test("next_account: a signed-out sign-in is written down as such; the last one out writes no next_account", async (t) => {
  let clock = Date.now()
  const r = rig(t, { accounts: [null, "/accounts/work"], now: () => clock })
  await failure(r.step([fake({ error: "authentication_failed", text: "Not logged in · Please run /login" })]))
  const [moved] = await until("model.switched", () => (r.switched().length ? r.switched() : null))
  assert.deepEqual([moved.data.reason, moved.data.status, moved.data.why, moved.data.resets_at, moved.data.account.to], ["next_account", 401, "signed_out", null, "/accounts/work"])
  // The next one out as well: nothing is left to go on with, so it is plan fallover's to move, not a next_account.
  const last = await failure(r.step([]))
  assert.equal(last.statusCode, 401)
  await new Promise((resolve) => setTimeout(resolve, 200))
  assert.equal(r.switched().length, 1)
})

test("next_account: with one sign-in, a plan running out writes no next_account", async (t) => {
  const r = rig(t, {})
  const error = await failure(r.step([fake({ limit: Math.floor(Date.now() / 1000) + 600 })]))
  assert.equal(error.statusCode, 402)
  await new Promise((resolve) => setTimeout(resolve, 200))
  assert.deepEqual(r.switched(), [])
})

test("next_account: a sign-in in your home is named by ~, your usual one in words, any other by its folder", () => {
  assert.equal(accountLabel(null, "/srv/u/me"), "your usual sign-in")
  assert.equal(accountLabel("/srv/u/me/.claude-work", "/srv/u/me/"), "~/.claude-work")
  assert.equal(accountLabel("/srv/u/meow/.claude", "/srv/u/me"), "/srv/u/meow/.claude")
  assert.equal(accountLabel("/srv/claude-3", "/srv/u/me"), "/srv/claude-3")
})

test("next_account: a session OpenCode no longer knows is still written down, with no job", async () => {
  const sink = memorySink()
  const log = createEventLog({ sinks: [sink] })
  const write = accountSwitched({ ctx: () => ({ session: { get: async () => ({ data: undefined }) } }), log, home: "/srv/u/me" })
  await write({ session: "gone", model: "opus-5.5", from: null, to: "/srv/u/me/.claude-2", number: 2, of: 3, why: "limit", until: Date.parse("2026-12-24T00:00:00Z") })
  assert.deepEqual([sink.events[0].data.job, sink.events[0].data.account.to, sink.events[0].data.resets_at], [null, "~/.claude-2", "2026-12-24T00:00:00.000Z"])
})

test("next_account: a session lookup that fails is said, and the move is still written down, with no job or lane", async () => {
  const sink = memorySink()
  const log = createEventLog({ sinks: [sink] })
  const said = []
  const write = accountSwitched({
    ctx: () => ({ session: { get: async () => { throw new Error("connect ECONNREFUSED") } } }),
    log,
    home: "/srv/u/me",
    warn: (line) => said.push(line),
  })
  await write({ session: "ses_1", model: "opus-5.5", from: null, to: "/srv/u/me/.claude-2", number: 2, of: 3, why: "limit", until: Date.parse("2026-12-24T00:00:00Z") })
  assert.equal(sink.events.length, 1)
  const { data } = sink.events[0]
  assert.deepEqual([data.reason, data.job, data.lane, data.account.to], ["next_account", null, null, "~/.claude-2"])
  assert.equal(said.length, 1)
  assert.match(said[0], /ECONNREFUSED/)
})
