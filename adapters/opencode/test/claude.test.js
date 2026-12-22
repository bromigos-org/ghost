// Claude Code as an OpenCode model (lib/claude.js), against a stand-in program that speaks the documented
// stream-json and MCP (packages/claude/test/fake-claude.mjs): steps, tool calls, one program per session, what
// makes it start anew, and its errors as OpenCode and plan fallover read them.
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { limitFrom, pickId, resolve } from "../../../packages/jobs/src/index.js"
import { programIdentity } from "../../../packages/claude/src/child.js"
import { claudeError, createClaudeModels, errorOf, replay } from "../lib/claude.js"
import { createFallover, SIGNED_OUT_TEXT } from "../lib/fallover.js"
import { serverMap } from "../lib/servers.js"

const FAKE = fileURLToPath(new URL("../../../packages/claude/test/fake-claude.mjs", import.meta.url))
const tool = (name) => ({ type: "function", name, description: `The ${name} tool.`, inputSchema: { type: "object", properties: {} } })
const TOOLS = [tool("shell"), tool("read"), tool("subagent")]
const user = (text) => ({ role: "user", content: [{ type: "text", text }] })
const fake = (...steps) => user(`FAKE:${JSON.stringify(steps)}`)

function rig(t, { env = {}, settings = {}, accounts, now } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-cc-test-"))
  const logFile = path.join(dir, "log")
  const models = createClaudeModels({ file: FAKE, identity: programIdentity(FAKE), node: process.execPath, folderOf: async () => dir, env: { PATH: process.env.PATH, HOME: dir, FAKE_CLAUDE_LOG: logFile, GHOST_GATEWAY_KEY: "never", ANTHROPIC_API_KEY: "never", ANTHROPIC_BASE_URL: "never", CLAUDE_CODE_OAUTH_TOKEN: "never", CLAUDE_CONFIG_DIR: "never", ...env }, settings, ...(accounts ? { accounts } : {}), ...(now ? { now } : {}) })
  t.after(() => (models.close(), fs.rmSync(dir, { recursive: true, force: true })))
  const model = models.languageModel("opus-5.5")
  const history = []
  return {
    dir,
    models,
    history,
    log: () => (fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []),
    // One step, as OpenCode asks for it; what Claude said joins the history.
    async step(added = [], { session = "ses_1", signal, tools = TOOLS } = {}) {
      history.push(...added)
      const { stream } = await model.doStream({ prompt: [{ role: "system", content: "You are the Builder." }, ...history], tools, headers: { "x-opencode-session-id": session }, abortSignal: signal })
      const parts = []
      for await (const part of stream) parts.push(part)
      const text = parts.filter((part) => part.type === "text-delta").map((part) => part.delta).join("")
      const calls = parts.filter((part) => part.type === "tool-call")
      history.push({ role: "assistant", content: [...(text ? [{ type: "text", text }] : []), ...calls.map((call) => ({ ...call, input: JSON.parse(call.input) }))] })
      return { parts, text, calls, finish: parts.at(-1) }
    },
  }
}
const result = (call, text) => ({ role: "tool", content: [{ type: "tool-result", toolCallId: call.toolCallId, toolName: call.toolName, output: { type: "text", value: text } }] })

test("a turn: Claude's tool calls are the host's to run, and their results go back to the same program", async (t) => {
  const { step, log, models, dir } = rig(t)
  const first = await step([fake({ text: "Looking." }, { call: [{ name: "shell", input: { command: "ls" } }, { name: "read", input: { path: "a" } }] }, { text: "Saw $1 and $2" })])
  // the text came in its own message, so the step carries both
  assert.equal(first.text, "Looking.")
  assert.deepEqual(first.calls.map((call) => [call.toolName, JSON.parse(call.input), call.providerExecuted]), [["shell", { command: "ls" }, undefined], ["read", { path: "a" }, undefined]])
  assert.equal(first.finish.finishReason.unified, "tool-calls")
  assert.deepEqual(first.finish.usage.inputTokens, { total: 17, noCache: 10, cacheRead: 5, cacheWrite: 2 })
  const second = await step(first.calls.map((call, i) => result(call, ["files", "words"][i])))
  assert.equal(second.text, "Saw files and words")
  assert.equal(second.finish.finishReason.unified, "stop")
  const third = await step([user("and now?")])
  assert.equal(third.text, "HEARD and now?")
  const starts = log().filter((entry) => entry.argv)
  assert.equal(starts.length, 1, "one program for the whole session")
  assert.equal(fs.realpathSync(starts[0].cwd), fs.realpathSync(dir), "in the session's folder")
  assert.equal(models.sessions.size, 1)
})

test("the program runs unmodified, with ghost's tools only, no setting of yours and no key of ghost's", async (t) => {
  const { step, log } = rig(t)
  await step([user("hi")])
  const [{ argv, env, system }] = log()
  const value = (name) => argv[argv.indexOf(name) + 1]
  assert.equal(value("--tools"), "", "none of Claude Code's own tools: every action passes the host's permission rules")
  assert.equal(value("--model"), "claude-opus-5-5")
  assert.equal(value("--setting-sources"), "")
  assert.equal(value("--allowedTools"), "mcp__ghost")
  for (const flag of ["-p", "--strict-mcp-config", "--no-session-persistence", "--disable-slash-commands"]) assert.ok(argv.includes(flag), flag)
  assert.ok(!argv.some((arg) => /dangerously|bypass/i.test(arg)))
  for (const name of ["GHOST_GATEWAY_KEY", "ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CONFIG_DIR"]) assert.ok(!env.includes(name), name)
  assert.ok(system.startsWith("You are the Builder."))
  assert.deepEqual(log().find((entry) => entry.tools).tools.map((entry) => entry.name), ["shell", "read"], "OpenCode's subagent tool is not offered")
})

test("a program that gives no tool-use id still gets each result for its own call", async (t) => {
  const { step } = rig(t, { env: { FAKE_CLAUDE_NO_META: "1" } })
  const first = await step([fake({ call: [{ name: "shell", input: { command: "a", n: 1 } }, { name: "shell", input: { command: "b" } }] }, { text: "$1 $2" })])
  assert.equal((await step(first.calls.toReversed().map((call) => result(call, `ran-${JSON.parse(call.input).command}`)))).text, "ran-a ran-b")
})

test("what the person says while a tool runs reaches Claude in the same turn", async (t) => {
  const { step, log } = rig(t)
  const { calls } = await step([fake({ call: [{ name: "shell", input: {} }] }, { text: "ok" })])
  assert.equal((await step([result(calls[0], "out"), user("stop after this")])).text, "ok")
  assert.match(log().find((entry) => entry.results).results[0], /^out\nWhile you worked, a new message came in for you.*stop after this$/s)
})

test("a history it did not see starts a new program from that history; another session has its own", async (t) => {
  const { step, history, log } = rig(t)
  await step([user("first")])
  // Another model answered a turn in between (a plan ran out, then reset).
  history.push(user("second"), { role: "assistant", content: [{ type: "text", text: "from another model" }] })
  const back = await step([user("third")])
  assert.match(back.text, /^HEARD <session-so-far>.*\[user\]\n+first.*\[you\]\n+HEARD first.*\[user\]\n+second.*from another model.*<\/session-so-far>\nthird$/s)
  assert.equal(log().filter((entry) => entry.argv).length, 2)
  // A compaction rewrites the history.
  history.splice(0, history.length, user("summary of it all"))
  assert.equal((await step([])).text, "HEARD summary of it all")
  await step([user("elsewhere")], { session: "ses_2" })
  assert.equal(log().filter((entry) => entry.argv).length, 4)
})

test("a stop ends the program, and the next message carries the history over", async (t) => {
  const { step, history, models } = rig(t)
  const controller = new AbortController()
  setTimeout(() => controller.abort(), 700)
  await assert.rejects(step([fake({ text: "Working" }, { hang: true })], { signal: controller.signal }))
  assert.equal(models.sessions.size, 0)
  history.push({ role: "assistant", content: [{ type: "text", text: "Working" }] })
  assert.match((await step([user("go on")])).text, /\[you\]\n+Working.*go on$/s)
})

test("idle programs end: after their time, and past the most kept", async (t) => {
  // The idle clock is the test's own (the adapter's only timers are its idle ones): a busy machine, however slow its
  // programs start, can't end one before its time or keep one after it.
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const { step, models } = rig(t, { settings: { idleMs: 300, maxIdle: 2 } })
  for (const session of ["a", "b", "c"]) await step([user(session)], { session })
  assert.deepEqual([...models.sessions.keys()], ["b", "c"], "the longest idle goes first")
  t.mock.timers.tick(299)
  assert.equal(models.sessions.size, 2, "not before their time")
  t.mock.timers.tick(1)
  assert.equal(models.sessions.size, 0, "and at it")
})

test("a request with no tools is one answer from a program of its own", async (t) => {
  const { step, models } = rig(t)
  assert.equal((await step([user("name this")], { tools: [] })).text, "HEARD name this")
  assert.equal(models.sessions.size, 0)
})

test("a usage limit, a lost sign-in and a crash are errors OpenCode and plan fallover can read", async (t) => {
  const { step, models } = rig(t)
  const reset = Math.floor(Date.now() / 1000) + 3600
  const failure = (message) => step([message]).then(() => assert.fail("no error"), (error) => error)
  const read = (error) => limitFrom({ status: error.statusCode, message: error.message, body: error.responseBody })
  const limited = await failure(fake({ limit: reset }))
  assert.equal(limited.statusCode, 402)
  assert.equal(limited.isRetryable, false)
  assert.equal(models.errorOf("ses_1"), limited, "kept for a host that drops its status and body")
  assert.match(limited.message, /hit your session limit/)
  assert.equal(read(limited).provider, "claude-code")
  assert.equal(read(limited).resets_at, new Date(reset * 1000).toISOString())
  const out = await failure(fake({ error: "authentication_failed", text: "Not logged in · Please run /login" }))
  assert.deepEqual([out.statusCode, read(out).why], [401, "signed_out"])
  const crashed = await failure(fake({ exit: 3 }))
  assert.deepEqual([crashed.statusCode, crashed.isRetryable, read(crashed)], [503, true, null])
  assert.equal(errorOf({ kind: "model_not_found", text: "no such model" }).statusCode, 400)
  assert.equal(claudeError({ status: 429, code: "x", message: "m" })[Symbol.for("vercel.ai.error.AI_APICallError")], true, "the marker OpenCode looks for")
})

test("a model ghost does not run there is refused before it starts, and when Claude Code moves to it by itself", async (t) => {
  const { models, dir } = rig(t)
  const ask = (id) => models.languageModel(id).doStream({ prompt: [user("hi")], tools: TOOLS, headers: { "x-opencode-session-id": "ses_f" } })
  for (const id of ["fable-5.2", "claude-fable-5-2", "opus", "opus-6"]) await assert.rejects(ask(id), (error) => error.statusCode === 400 && !error.isRetryable && /Opus 5\.5 and smaller only/.test(error.message))
  assert.ok(!fs.existsSync(path.join(dir, "log")), "no program was started")
  for (const env of [{ FAKE_CLAUDE_MODEL: "claude-fable-5-2" }, { FAKE_CLAUDE_ANSWERS_AS: "claude-fable-5-2" }]) {
    const moved = rig(t, { env })
    await assert.rejects(moved.step([fake({ text: "from the wrong model" })]), /Claude Code moved to claude-fable-5-2, which ghost does not run there/)
    assert.equal(moved.models.sessions.size, 0)
  }
})

test("a program that would not use the person's own sign-in is stopped before it answers", async (t) => {
  for (const source of ["ANTHROPIC_API_KEY", "apiKeyHelper", "/login managed key"]) {
    const { step } = rig(t, { env: { FAKE_CLAUDE_KEY_SOURCE: source } })
    await assert.rejects(step([user("hi")]), (error) => error.statusCode === 401 && /would not use your own sign-in/.test(error.message))
  }
})

test("a long history keeps its newest part", () => {
  const messages = [...Array.from({ length: 20 }, (_, i) => [user(`q${i} ${"x".repeat(100)}`), { role: "assistant", content: [{ type: "text", text: `a${i}` }] }]).flat(), user("now")]
  const [history, newest] = replay(messages, { historyChars: 600 })
  assert.match(history.text, /The first \d+ entries are left out/)
  assert.ok(history.text.includes("a19") && !history.text.includes("q0 "))
  assert.equal(newest.text, "now")
})

test("when the Claude plan runs out the session moves down its chain, and back after the reset", async () => {
  const chains = { "builder:deep": ["CC:opus-5.5", "chatgpt-deep"] }
  const row = resolve("builder", { lane: "deep", engines: new Set(["claude-code"]), chains })
  assert.equal(pickId(row), "CC:opus-5.5")
  const servers = serverMap({}, "lab")
  assert.deepEqual(servers.ref(row), { providerID: "claude-code", id: "opus-5.5" })
  let model = servers.ref(row)
  let now = Date.now()
  let dropped = null
  const prompts = []
  const events = []
  const fallover = createFallover({
    ctx: () => ({ session: { get: async () => ({ agent: "builder-deep", model }), switchModel: async (input) => (model = input.model), prompt: async (input) => prompts.push(input.text) } }),
    provider: "lab",
    log: { emit: async (session, type, data) => events.push({ type, data }) },
    engines: () => new Set(["claude-code"]),
    options: { chains },
    now: () => now,
    servers,
    modelError: () => dropped,
  })
  const limited = errorOf({ kind: "rate_limit", text: "You've hit your weekly limit", limit: { resetsAt: Math.floor(now / 1000) + 600 } })
  const asOpenCode = (error) => ({ sessionID: "s", error: { type: "provider.unknown", status: error.statusCode, message: error.message, response: { body: error.responseBody } } })
  await fallover.handle({ type: "session.execution.failed", data: asOpenCode(limited) })
  assert.deepEqual(model, { providerID: "lab", id: "chatgpt-deep" })
  assert.deepEqual([events[0].data.from, events[0].data.to, events[0].data.reason, events[0].data.plan], ["CC:opus-5.5", "chatgpt-deep", "plan_limit", "claude"])
  assert.equal(fallover.current("builder", "deep", row).model, "chatgpt-deep", "new work skips it too")
  now += 601_000
  await fallover.restoreDue()
  assert.deepEqual(model, { providerID: "claude-code", id: "opus-5.5" })
  // a host that passes on the words alone
  dropped = errorOf({ kind: "authentication_failed", text: "Not logged in" })
  await fallover.handle({ type: "session.execution.failed", data: { sessionID: "s", error: { type: "provider.unknown", message: dropped.message } } })
  assert.deepEqual([model.id, prompts.at(-1), events.at(-1).data.why], ["chatgpt-deep", SIGNED_OUT_TEXT, "signed_out"])
  fallover.close()
})

test("more Claude sign-ins take turns: a plan that runs out passes the session to the next, and only all of them out falls down the chain", async (t) => {
  let clock = Date.now()
  const { step, log, models } = rig(t, { accounts: [null, "/accounts/work", "/accounts/third"], now: () => clock })
  const reset = Math.floor(clock / 1000) + 3600
  const failure = (added) => step(added).then(() => assert.fail("no error"), (error) => error)

  // Your usual sign-in's plan runs out: the step fails as one to try again, on the next sign-in.
  const first = await failure([fake({ limit: reset, account: "default" }, { limit: reset, account: "/accounts/work" }, { text: "done on the third" })])
  assert.deepEqual([first.statusCode, first.isRetryable], [503, true])
  await new Promise((resolve) => setTimeout(resolve, 200))
  assert.equal(models.errorOf("ses_1").statusCode, 503, "the program's exit after the error does not replace it")
  assert.match(first.message, /^A Claude sign-in was passed over \(its plan is out until .*\); going on with your next one$/)
  assert.equal(limitFrom({ status: first.statusCode, message: first.message, body: first.responseBody }), null, "not a plan limit to plan fallover")
  // OpenCode tries again: a new program on the next sign-in, from the session's history.
  const second = await failure([])
  assert.deepEqual([second.statusCode, second.isRetryable], [503, true])
  const third = await step([])
  assert.equal(third.text, "done on the third")
  const started = log().filter((entry) => entry.argv).map((entry) => entry.account)
  assert.deepEqual(started, [null, "/accounts/work", "/accounts/third"], "each sign-in's own folder, in order")
  assert.deepEqual(models.accounts().map((one) => [one.folder, one.heldUntil]), [[null, reset * 1000], ["/accounts/work", reset * 1000], ["/accounts/third", null]])

  // The last one out too: now it is the plan running out, with the earliest reset, and nothing starts.
  const last = await failure([fake({ limit: reset + 60, account: "/accounts/third" })])
  assert.deepEqual([last.statusCode, last.isRetryable], [402, false])
  assert.match(last.message, /every Claude sign-in's plan is out/)
  assert.equal(limitFrom({ status: last.statusCode, message: last.message, body: last.responseBody }).resets_at, new Date(reset * 1000).toISOString())
  const before = log().length
  const none = await failure([user("again")])
  assert.equal(none.statusCode, 402)
  assert.equal(log().length, before, "no program was started")

  // After the reset, your usual sign-in is used again.
  clock = reset * 1000 + 1
  assert.match((await step([user("back")])).text, /^HEARD <session-so-far>[\s\S]*\nback$/, "a new program, from the session's history")
  assert.equal(log().filter((entry) => entry.argv).at(-1).account, null)
})

test("with one sign-in, a plan running out is the plan limit as before", async (t) => {
  const { step } = rig(t)
  const error = await step([fake({ limit: Math.floor(Date.now() / 1000) + 600 })]).then(() => assert.fail("no error"), (e) => e)
  assert.deepEqual([error.statusCode, error.isRetryable], [402, false])
})

test("a signed-out sign-in among several is passed over for an hour; the next one takes the session", async (t) => {
  let clock = Date.now()
  const { step, log, models } = rig(t, { accounts: [null, "/accounts/work"], now: () => clock })
  const failure = (added) => step(added).then(() => assert.fail("no error"), (error) => error)
  const out = await failure([fake({ error: "authentication_failed", text: "Not logged in · Please run /login" })])
  assert.deepEqual([out.statusCode, out.isRetryable], [503, true])
  assert.match(out.message, /\(it is not signed in now\); going on with your next one$/)
  assert.equal(limitFrom({ status: out.statusCode, message: out.message, body: out.responseBody }), null)
  assert.equal(models.accounts()[0].heldUntil, clock + 60 * 60_000)
  const again = await failure([])
  assert.deepEqual([again.statusCode, limitFrom({ status: again.statusCode, message: again.message, body: again.responseBody }).why], [401, "signed_out"], "the last one: the sign-in's own error")
  // Both out because signed out: a new request is refused as signed out, not as a plan limit, and starts nothing.
  const next = await failure([user("again")])
  assert.deepEqual([next.statusCode, limitFrom({ status: next.statusCode, message: next.message, body: next.responseBody }).why], [401, "signed_out"])
  assert.deepEqual(log().filter((entry) => entry.argv).map((entry) => entry.account), [null, "/accounts/work"])
})

test("a reset already past, or Claude's own words for a limit, never loop or reach plan fallover while another sign-in is free", async (t) => {
  let clock = Date.now()
  const { step, models } = rig(t, { accounts: [null, "/accounts/work"], now: () => clock })
  const past = Math.floor(clock / 1000) - 60
  const error = await step([fake({ limit: past, account: "default" }, { text: "on work" })]).then(() => assert.fail("no error"), (e) => e)
  assert.equal(error.statusCode, 503)
  assert.equal(models.accounts()[0].heldUntil, clock + 60 * 60_000, "a past reset holds it for an hour")
  assert.equal(limitFrom({ status: error.statusCode, message: error.message, body: error.responseBody }), null)
  assert.doesNotMatch(error.message + error.responseBody, /usage limit|rate limit|claude_code_usage_limit|signed_out/i)
  assert.equal((await step([])).text, "on work")
})

test("a program kept for a session is not used again once its sign-in is passed over; a later guess never shortens a known reset", async (t) => {
  let clock = Date.now()
  const { step, log, models } = rig(t, { accounts: [null, "/accounts/work"], now: () => clock })
  assert.equal((await step([user("one")], { session: "ses_a" })).text, "HEARD one")
  const reset = Math.floor(clock / 1000) + 3 * 3600
  // Another session finds the usual sign-in's plan out, with its reset.
  await step([fake({ limit: reset, account: "default" })], { session: "ses_b" }).catch(() => null)
  // ses_a's kept program is on that sign-in: its next turn starts a new one, on the next sign-in.
  await step([user("two")], { session: "ses_a" })
  assert.equal(log().filter((entry) => entry.argv).at(-1).account, "/accounts/work")
  assert.equal(models.accounts()[0].heldUntil, reset * 1000)
})

test("two programs on one sign-in that both run out: a later answer with no reset never shortens the known one", async (t) => {
  const clock = Date.now()
  const { models } = rig(t, { accounts: [null, "/accounts/work"], now: () => clock })
  const model = models.languageModel("opus-5.5")
  const reset = Math.floor(clock / 1000) + 3 * 3600
  const ask = async (session, steps) => {
    const { stream } = await model.doStream({ prompt: [{ role: "system", content: "s" }, fake(...steps)], tools: TOOLS, headers: { "x-opencode-session-id": session } })
    try {
      for await (const _ of stream);
    } catch {}
  }
  // Both start on your usual sign-in; the one with the known reset answers first, the one with none after it.
  await Promise.all([ask("ses_known", [{ limit: reset, account: "default" }]), ask("ses_none", [{ text: "working" }, { text: "still" }, { limit: 1, account: "default" }])])
  assert.equal(models.accounts()[0].heldUntil, reset * 1000)
})
