// A plan that is out is tried with one short turn when ghost has no address to call for it: your own Claude Code
// (a CC: plan) through the Claude Code program, and an account's plan (OpenCode holds its sign-in) through a
// throwaway OpenCode session.
//
// Claude Code is the stand-in program the other Claude tests use (packages/claude/test/fake-claude.mjs), whose
// limit answer is held to the Agent SDK's published message types in claude-next-account.test.js (rate_limit_event
// with rate_limit_info.status "rejected" and resetsAt in unix seconds, then an error result).
//
// The OpenCode stand-in mirrors the plugin client calls ghost already makes (lib/engine.js startSession,
// server.js delegate): session.create({ model: { providerID, id }, title, location }) answers { data: { id } } and
// refuses a model without both ids; session.prompt({ sessionID, text }) refuses an unknown session; the turn's end
// comes as OpenCode's own session.execution.succeeded / session.execution.failed event (lib/fallover.js
// FALLOVER_EVENTS); session.remove({ sessionID }) refuses an unknown one.
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { programIdentity } from "../../../packages/claude/src/child.js"
import { createEventLog, memorySink } from "../../../packages/session/src/index.js"
import { limitFrom, noteSpent, readSpent } from "../../../packages/jobs/src/index.js"
import { createClaudeModels, TRY_TEXT } from "../lib/claude.js"
import { createFallover } from "../lib/fallover.js"
import { serverMap } from "../lib/servers.js"

const FAKE = fileURLToPath(new URL("../../../packages/claude/test/fake-claude.mjs", import.meta.url))
const MIN = 60_000
const START = Date.parse("2026-12-06T20:00:00Z")

function claudeRig(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-cc-try-"))
  const models = createClaudeModels({ file: FAKE, identity: programIdentity(FAKE), node: process.execPath, folderOf: async () => dir, env: { PATH: process.env.PATH, HOME: dir, TMPDIR: dir } })
  t.after(() => (models.close(), fs.rmSync(dir, { recursive: true, force: true })))
  return models
}

test("a Claude plan's try is one turn of Claude Code: a limit is read from its answer, an answer is ok", async (t) => {
  const models = claudeRig(t)
  const resetsAt = Math.floor((START + 3 * 86400_000) / 1000)
  const limited = await models.tryPlan("opus-5.5", { text: `FAKE:${JSON.stringify([{ limit: resetsAt }])}` })
  assert.equal(limited.ok, false)
  assert.equal(limited.error.status, 402)
  assert.deepEqual(limitFrom(limited.error, { now: START }), { provider: "claude-code", status: 402, resets_at: new Date(resetsAt * 1000).toISOString() })
  assert.deepEqual(await models.tryPlan("opus-5.5"), { ok: true })
  assert.equal(models.sessions.size, 0, "the try's program is not kept")
  // A model ghost does not run on Claude Code is refused before any program starts.
  assert.equal((await models.tryPlan("gpt-6.2-sol")).error.status, 400)
})

test("a CC: session moved off its Claude plan goes back when Claude Code answers the try", async (t) => {
  const models = claudeRig(t)
  let clock = START
  const sessions = { s1: { id: "s1", agent: "lead", model: { providerID: "claude-code", id: "opus-5.5" } } }
  const ctx = {
    session: {
      get: async ({ sessionID }) => ({ data: sessions[sessionID] }),
      switchModel: async ({ sessionID, model }) => (sessions[sessionID].model = model),
      prompt: async () => {},
      interrupt: async () => {},
    },
  }
  const tried = []
  const claude = { tryPlan: (model, options) => (tried.push(model), models.tryPlan(model, options)) }
  const fallover = createFallover({ ctx: () => ctx, provider: "lab", log: createEventLog({ sinks: [memorySink()] }), engines: () => new Set(["claude-code"]), now: () => clock, claude: () => claude, options: { chains: { lead: ["CC:opus-5.5", "chatgpt-main", "local"] } } })
  t.after(() => fallover.close())
  const body = JSON.stringify({ error: { type: "claude_code_usage_limit", message: "You've hit your weekly limit", resets_at: (START + 3 * 86400_000) / 1000 } })
  await fallover.handle({ type: "session.execution.failed", data: { sessionID: "s1", error: { status: 402, message: "You've hit your weekly limit", response: { body } } } })
  assert.notEqual(sessions.s1.model.id, "opus-5.5")
  assert.equal(fallover.book.isOut("claude", clock), true)
  clock += 30 * MIN
  await fallover.tick()
  assert.deepEqual(tried, ["opus-5.5"])
  assert.equal(fallover.book.isOut("claude", clock), false)
  assert.deepEqual(sessions.s1.model, { providerID: "claude-code", id: "opus-5.5" })
})

function openCode({ onPrompt }) {
  const sessions = { s1: { id: "s1", agent: "lead", model: { providerID: "github-copilot", id: "gpt-6.2-sol" } } }
  const calls = []
  const ctx = {
    session: {
      get: async ({ sessionID }) => ({ data: sessions[sessionID] }),
      create: async (spec) => {
        if (typeof spec?.model?.providerID !== "string" || typeof spec?.model?.id !== "string") throw new Error("model: providerID and id are required")
        const id = `ses_try${calls.filter((c) => c[0] === "create").length + 1}`
        sessions[id] = { id, model: spec.model }
        calls.push(["create", spec.model])
        return { data: { id } }
      },
      prompt: async ({ sessionID, text }) => {
        if (!sessions[sessionID]) throw new Error(`Session not found: ${sessionID}`)
        calls.push(["prompt", sessionID, text])
        if (sessionID !== "s1") setImmediate(() => onPrompt(sessionID))
      },
      remove: async ({ sessionID }) => {
        if (!sessions[sessionID]) throw new Error(`Session not found: ${sessionID}`)
        delete sessions[sessionID]
        calls.push(["remove", sessionID])
      },
      switchModel: async ({ sessionID, model }) => (sessions[sessionID].model = model),
      interrupt: async ({ sessionID }) => calls.push(["interrupt", sessionID]),
    },
  }
  return { ctx, calls, sessions }
}

test("an account's plan is tried with one turn of a throwaway OpenCode session, removed after", async (t) => {
  let clock = START
  let answer = "limit"
  const QUOTA = { type: "provider.quota", status: 429, message: "You have exceeded your premium requests allowance.", response: { body: '{"error":{"code":"quota_exceeded"}}' } }
  let fallover
  const oc = openCode({
    onPrompt: (sessionID) =>
      fallover.handle(answer === "limit" ? { type: "session.execution.failed", data: { sessionID, error: QUOTA } } : { type: "session.execution.succeeded", data: { sessionID } }),
  })
  const servers = serverMap({ servers: { mine: { provider: "github-copilot", account: true } } }, "lab")
  fallover = createFallover({ ctx: () => oc.ctx, provider: "lab", log: createEventLog({ sinks: [memorySink()] }), now: () => clock, servers, options: { plans: { "mine/*": "my-copilot" }, chains: { lead: ["mine/gpt-6.2-sol", "local"] } } })
  t.after(() => fallover.close())
  await fallover.handle({ type: "session.execution.failed", data: { sessionID: "s1", error: QUOTA } })
  assert.equal(fallover.book.isOut("my-copilot", clock), true)
  assert.equal(oc.sessions.s1.model.id, "local")

  clock += 30 * MIN
  await fallover.tick()
  assert.deepEqual(oc.calls.slice(-3), [["create", { providerID: "github-copilot", id: "gpt-6.2-sol" }], ["prompt", "ses_try1", TRY_TEXT], ["remove", "ses_try1"]])
  assert.equal(fallover.book.isOut("my-copilot", clock), true, "still a limit: still out")
  assert.equal(oc.sessions.s1.model.id, "local")
  assert.equal(fallover.moved.has("ses_try1"), false, "the try is never a session fallover moves")

  answer = "ok"
  clock += 30 * MIN
  await fallover.tick()
  assert.deepEqual(oc.calls.at(-1)[0], "remove")
  assert.equal(fallover.book.isOut("my-copilot", clock), false)
  assert.deepEqual(oc.sessions.s1.model, { providerID: "github-copilot", id: "gpt-6.2-sol" })
  assert.deepEqual(Object.keys(oc.sessions), ["s1"], "no try session is left")
})

test("an account's try that never ends is a failed try after tryWaitMs, and its session is removed", async (t) => {
  let clock = START
  const oc = openCode({ onPrompt: () => {} })
  const servers = serverMap({ servers: { mine: { provider: "github-copilot", account: true } } }, "lab")
  const fallover = createFallover({ ctx: () => oc.ctx, provider: "lab", log: createEventLog({ sinks: [memorySink()] }), now: () => clock, servers, options: { tryWaitMs: 50, plans: { "mine/*": "my-copilot" }, chains: { lead: ["mine/gpt-6.2-sol", "local"] } } })
  t.after(() => fallover.close())
  fallover.book.markOut("my-copilot", new Date(START + 3 * 86400_000).toISOString(), START)
  clock += 30 * MIN
  const result = await fallover.tryOut()
  assert.deepEqual(result.still, [{ plan: "my-copilot", why: "failed", message: "no answer within 0 s" }])
  assert.equal(fallover.book.isOut("my-copilot", clock), true)
  assert.deepEqual(oc.calls.at(-1), ["remove", "ses_try1"])
})

test("with no way to ask a plan, it is left untried and waits for its reset", async () => {
  const fallover = createFallover({ ctx: () => ({ session: {} }), provider: "lab", log: createEventLog({ sinks: [memorySink()] }), now: () => START + 30 * MIN })
  fallover.book.markOut("claude", new Date(START + 3 * 86400_000).toISOString(), START)
  assert.deepEqual((await fallover.tryOut()).untried, ["claude"], "no Claude Code set up")
  fallover.close()
})

for (const hang of ["prompt", "create"]) {
  test(`an account's try whose ${hang} never settles ends after tryWaitMs and does not hold up the tick`, async (t) => {
    let clock = START
    const oc = openCode({ onPrompt: () => {} })
    const made = oc.ctx.session.create
    if (hang === "prompt") oc.ctx.session.prompt = () => new Promise(() => {})
    let late = null
    if (hang === "create") oc.ctx.session.create = (spec) => new Promise((resolve) => (late = () => resolve(made(spec))))
    const servers = serverMap({ servers: { mine: { provider: "github-copilot", account: true } } }, "lab")
    const fallover = createFallover({ ctx: () => oc.ctx, provider: "lab", log: createEventLog({ sinks: [memorySink()] }), now: () => clock, servers, options: { tryWaitMs: 50, plans: { "mine/*": "my-copilot" }, chains: { lead: ["mine/gpt-6.2-sol", "local"] } } })
    t.after(() => fallover.close())
    fallover.book.markOut("my-copilot", new Date(START + 3 * 86400_000).toISOString(), START)
    clock += 30 * MIN
    const result = await fallover.tryOut()
    assert.deepEqual(result.still, [{ plan: "my-copilot", why: "failed", message: "no answer within 0 s" }])
    assert.equal(fallover.book.isOut("my-copilot", clock), true)
    if (hang === "prompt") assert.deepEqual(oc.calls.at(-1), ["remove", "ses_try1"])
    else {
      // The session OpenCode makes after the try gave up is removed at once, and never asked.
      late()
      await new Promise((resolve) => setTimeout(resolve, 20))
      assert.deepEqual(oc.calls.map((call) => call[0]), ["create", "remove"])
    }
  })
}

for (const [name, waitMs, tryPlanOf] of [
  ["whose program never answers", 1500, (models) => (model, options) => models.tryPlan(model, { ...options, text: 'FAKE:[{"hang":true}]' })],
  ["that never settles", 50, () => () => new Promise(() => {})],
]) {
  test(`a Claude Code try ${name} ends after tryWaitMs and does not hold up the tick`, async (t) => {
    let clock = START
    const tryPlan = tryPlanOf(claudeRig(t))
    let ended = null
    const claude = { tryPlan: (model, options) => (ended = tryPlan(model, options)) }
    const fallover = createFallover({ ctx: () => ({ session: {} }), provider: "lab", log: createEventLog({ sinks: [memorySink()] }), engines: () => new Set(["claude-code"]), now: () => clock, claude: () => claude, options: { tryWaitMs: waitMs, chains: { lead: ["CC:opus-5.5", "local"] } } })
    t.after(() => fallover.close())
    fallover.book.markOut("claude", new Date(START + 3 * 86400_000).toISOString(), START)
    clock += 30 * MIN
    const result = await fallover.tryOut()
    assert.deepEqual(result.still, [{ plan: "claude", why: "failed", message: `no answer within ${Math.round(waitMs / 1000)} s` }])
    assert.equal(fallover.book.isOut("claude", clock), true)
    if (waitMs > 50) assert.equal((await ended).ok, false, "its turn is stopped too, and the program with it")
    await fallover.tick()
  })
}

test("a plan back from its try but out again before the tick ends keeps its note for the next ghost", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-try-spent-"))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const spentFile = path.join(dir, "plans.json")
  let clock = START
  let fallover
  const reset = new Date(START + 3 * 86400_000).toISOString()
  const newer = new Date(START + 7 * 86400_000).toISOString()
  const tryPlan = async (plan) => {
    // While copilot is tried, a session's own turn on chatgpt runs out again (fallover's own handler notes it).
    if (plan === "copilot") {
      const until = fallover.book.markOut("chatgpt", newer, clock)
      noteSpent(spentFile, "chatgpt", { until, resets_at: newer }, clock)
    }
    return { ok: true }
  }
  fallover = createFallover({ ctx: () => ({ session: {} }), provider: "lab", log: createEventLog({ sinks: [memorySink()] }), now: () => clock, spentFile, tryPlan })
  t.after(() => fallover.close())
  for (const plan of ["chatgpt", "copilot"]) {
    const until = fallover.book.markOut(plan, reset, START)
    noteSpent(spentFile, plan, { until, resets_at: reset }, START)
  }
  clock += 30 * MIN
  const result = await fallover.tryOut()
  assert.deepEqual(result.back, ["copilot"])
  const kept = readSpent(spentFile, clock)
  assert.deepEqual([...kept.keys()], ["chatgpt"], "copilot is forgotten, chatgpt's newer note stays")
  assert.equal(kept.get("chatgpt").resets_at, newer)
})

test("the fallover hands the book its clock: a plan tried after a slow try is noted at its own start", async (t) => {
  let clock = START
  const tried = []
  let slow = MIN
  const tryPlan = async (plan) => {
    tried.push([plan, clock])
    clock += slow // each try of the first tick takes a minute
    return { ok: false, error: { status: 429, message: "You exceeded your current quota, please check your plan and billing details." } }
  }
  const fallover = createFallover({ ctx: () => ({ session: {} }), provider: "lab", log: createEventLog({ sinks: [memorySink()] }), now: () => clock, tryPlan })
  t.after(() => fallover.close())
  const reset = new Date(START + 3 * 86400_000).toISOString()
  for (const plan of ["chatgpt", "copilot"]) fallover.book.markOut(plan, reset, START)
  clock += 30 * MIN
  await fallover.tryOut()
  assert.deepEqual(tried, [["chatgpt", START + 30 * MIN], ["copilot", START + 31 * MIN]])
  clock = START + 60 * MIN
  slow = 0
  tried.length = 0
  await fallover.tryOut()
  assert.deepEqual(tried.map(([plan]) => plan), ["chatgpt"], "copilot's last try began 29 minutes ago")
})
