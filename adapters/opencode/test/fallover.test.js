import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { createFallover, CONTINUE_TEXT } from "../lib/fallover.js"
import { createEventLog, memorySink } from "../../../packages/session/src/index.js"
import { liveRows } from "../server.js"
import { tempDir } from "../../../test/temp.js"
import { LAB_SHORT, noteSpent, readSpent } from "../../../packages/jobs/src/index.js"

const RESETS = Date.parse("2026-12-06T23:00:00Z")
const failed = (sessionID, error) => ({ type: "session.execution.failed", data: { sessionID, error } })
const QUOTA = { type: "provider.quota", status: 429, message: "The usage limit has been reached", response: { body: JSON.stringify({ error: { type: "usage_limit_reached", resets_at: RESETS / 1000 } }) } }

function rig({ agent = "lead", model = "chatgpt-main", start = Date.parse("2026-12-06T20:00:00Z"), spentFile = null, chains = null, onServers = null } = {}) {
  let clock = start
  const sink = memorySink()
  const log = createEventLog({ sinks: [sink] })
  const sessions = { s1: { id: "s1", agent, model: { providerID: "lab", id: model } } }
  const calls = []
  const ctx = {
    session: {
      get: async ({ sessionID }) => ({ data: sessions[sessionID] }),
      switchModel: async ({ sessionID, model }) => (calls.push(["switch", model.id]), (sessions[sessionID].model = model)),
      prompt: async ({ text }) => calls.push(["prompt", text]),
      interrupt: async () => calls.push(["interrupt"]),
    },
  }
  const fallover = createFallover({ ctx: () => ctx, provider: "lab", log, now: () => clock, spentFile, onServers, options: { timeZone: "America/Los_Angeles", ...(chains ? { chains } : {}) } })
  return { fallover, calls, sessions, events: () => sink.events, tick: (ms) => (clock += ms) }
}

test("a usage limit moves the session to the next model, says so, and carries on", async () => {
  const r = rig()
  await r.fallover.handle(failed("s1", QUOTA))
  assert.deepEqual(r.calls, [["switch", LAB_SHORT], ["prompt", CONTINUE_TEXT]])
  const switched = r.events().find((e) => e.type === "model.switched")
  assert.equal(switched.actor, "engine")
  assert.deepEqual(
    { ...switched.data, skipped: switched.data.skipped.length },
    { job: "lead", lane: null, from: "chatgpt-main", to: LAB_SHORT, reason: "plan_limit", plan: "chatgpt", provider: "openai", status: 429, resets_at: "2026-12-06T23:00:00.000Z", skipped: 2 },
  )
  r.fallover.close()
})

test("other failures leave the session where it is", async () => {
  const r = rig()
  await r.fallover.handle(failed("s1", { type: "provider.auth", status: 401, message: "bad key" }))
  await r.fallover.handle({ type: "session.retry.scheduled", data: { sessionID: "s1", error: { type: "provider.rate-limit", status: 429, message: "slow down", retryAfterMs: 2000 } } })
  assert.deepEqual(r.calls, [])
  assert.equal(r.events().length, 0)
})

test("a long rate-limit retry is interrupted and moved instead of waited out", async () => {
  const r = rig()
  const body = JSON.stringify({ type: "error", error: { type: "rate_limit_error", message: "This request would exceed your account's rate limit." } })
  await r.fallover.handle({ type: "session.retry.scheduled", data: { sessionID: "s1", error: { type: "provider.rate-limit", status: 429, message: "rate limit", response: { body }, retryAfterMs: 3600_000 } } })
  assert.deepEqual(r.calls.map((c) => c[0]), ["interrupt", "switch", "prompt"])
  assert.equal(r.events().find((e) => e.type === "model.switched").data.provider, "anthropic")
  r.fallover.close()
})

test("after the reset the session goes back to its first model", async () => {
  const r = rig()
  await r.fallover.handle(failed("s1", QUOTA))
  r.tick(RESETS - Date.parse("2026-12-06T20:00:00Z") + 1000)
  await r.fallover.handle({ type: "session.execution.succeeded", data: { sessionID: "s1" } })
  const back = r.events().filter((e) => e.type === "model.switched").at(-1)
  assert.deepEqual([back.data.from, back.data.to, back.data.reason], [LAB_SHORT, "chatgpt-main", "plan_reset"])
  assert.equal(r.fallover.moved.size, 0)
  r.fallover.close()
})

test("new work skips the plan that is out until it resets", async () => {
  const r = rig()
  await r.fallover.handle(failed("s1", QUOTA))
  const row = { job: "lead", lane: null, model: "chatgpt-main", skipped: [] }
  assert.equal(r.fallover.current("lead", undefined, row).model, LAB_SHORT)
  r.tick(4 * 3600_000)
  assert.equal(r.fallover.current("lead", undefined, row), row)
  r.fallover.close()
})

test("a strict job with every plan out is paused, with a plain note for the owner", async () => {
  const r = rig({ agent: "planner", model: "copilot-claude-deep" })
  await r.fallover.handle(failed("s1", { type: "provider.quota", status: 429, message: "You have exceeded your premium requests allowance.", response: { body: '{"error":{"code":"quota_exceeded"}}' }, retryAfterMs: 3600_000 }))
  assert.deepEqual(r.calls, [])
  const types = r.events().map((e) => [e.type, e.data.state ?? e.data.text])
  assert.deepEqual(types[0], ["state.changed", "blocked"])
  assert.match(types[1][1], /^Planner is paused: every plan in its chain hit its limit; the first resets 1:00 PM\.$/)
  assert.equal(r.events().some((e) => e.type === "model.switched"), false)
  r.fallover.close()
})

test("a session started on its agent runs on the agent's live model, and that is what it moves from", async () => {
  const sink = memorySink()
  const calls = []
  const ctx = {
    session: {
      get: async () => ({ data: { id: "s2", agent: "lead" } }),
      switchModel: async ({ model }) => calls.push(model.id),
      prompt: async () => {},
    },
  }
  const fallover = createFallover({ ctx: () => ctx, provider: "lab", log: createEventLog({ sinks: [sink] }), liveModel: (agent) => (agent === "lead" ? "chatgpt-main" : null), now: () => Date.parse("2026-12-06T20:00:00Z") })
  await fallover.handle(failed("s2", QUOTA))
  assert.deepEqual(calls, [LAB_SHORT])
  assert.equal(sink.events.find((e) => e.type === "model.switched").data.from, "chatgpt-main")
  fallover.close()
})

test("a plan that ran out is remembered: the next ghost starts past it, asks it again in time, and forgets it once it works", async () => {
  const dir = tempDir("ghost-spent-")
  const spentFile = path.join(dir, "ghost-shift", "plans.json")
  const chains = { lead: ["chatgpt-main", "copilot-gpt-main", "local"] }
  const first = rig({ spentFile, chains })
  assert.equal(first.fallover.spent(), null)
  await first.fallover.handle(failed("s1", QUOTA))
  first.fallover.close()
  assert.deepEqual(JSON.parse(fs.readFileSync(spentFile, "utf8")), { chatgpt: { until: "2026-12-06T23:00:00.000Z", resets_at: "2026-12-06T23:00:00.000Z", at: "2026-12-06T20:00:00.000Z" } })
  assert.equal(fs.statSync(spentFile).mode & 0o777, 0o600)

  let again = 0
  const next = rig({ spentFile, chains, model: "copilot-gpt-main", start: Date.parse("2026-12-06T21:00:00Z"), onServers: () => again++ })
  const live = (r) => liveRows(null, { fallover: { chains } }, null, r.fallover.spent()).get("lead")
  assert.equal(live(next).model, "copilot-gpt-main", "past the spent plan")
  await next.fallover.handle({ type: "session.execution.succeeded", data: { sessionID: "s1" } })
  assert.equal(live(next).model, "copilot-gpt-main", "another plan's success says nothing of it")
  next.sessions.s1.model.id = "chatgpt-main"
  await next.fallover.handle({ type: "session.execution.succeeded", data: { sessionID: "s1" } })
  assert.equal(live(next).model, "chatgpt-main", "it works again")
  assert.equal(again, 1)
  assert.deepEqual(JSON.parse(fs.readFileSync(spentFile, "utf8")), {})
  next.fallover.close()

  // A reset days away: asked again after six hours, for a plan can be back early.
  noteSpent(spentFile, "chatgpt", { until: RESETS + 5 * 86400_000, resets_at: null }, RESETS)
  assert.equal(readSpent(spentFile, RESETS + 5.9 * 3600_000).size, 1)
  assert.equal(readSpent(spentFile, RESETS + 6.1 * 3600_000).size, 0)
  // Every other choice out: what only an earlier ghost saw is asked before the session pauses.
  const last = rig({ spentFile, chains: { lead: ["chatgpt-main", "copilot-gpt-main"] }, model: "copilot-gpt-main", start: RESETS + 1000 })
  await last.fallover.handle(failed("s1", { type: "provider.quota", status: 402, message: "quota_exceeded" }))
  assert.deepEqual(last.calls[0], ["switch", "chatgpt-main"])
  last.fallover.close()
  fs.writeFileSync(spentFile, "not json")
  assert.equal(readSpent(spentFile).size, 0)
})

test("ghost run learns that a session finished after its move, and only then", async () => {
  const file = path.join(tempDir("ghost-run-"), "run.json")
  process.env.GHOST_RUN_NOTE = file
  try {
    const r = rig()
    await r.fallover.handle({ type: "session.execution.succeeded", data: { sessionID: "s1" } })
    assert.equal(fs.existsSync(file), false, "never moved")
    await r.fallover.handle(failed("s1", QUOTA))
    assert.equal(fs.existsSync(file), false, "moved, not finished")
    await r.fallover.handle({ type: "session.execution.succeeded", data: { sessionID: "s1" } })
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { finished_on: LAB_SHORT })
    await r.fallover.handle(failed("s1", { type: "provider.auth", status: 401, message: "bad key" }))
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { finished_on: null })
    r.fallover.close()
    const child = rig()
    child.sessions.s1.parentID = "ses_caller"
    fs.rmSync(file)
    await child.fallover.handle(failed("s1", QUOTA))
    await child.fallover.handle({ type: "session.execution.succeeded", data: { sessionID: "s1" } })
    assert.equal(fs.existsSync(file), false, "a job's end is not the run's")
    child.fallover.close()
  } finally {
    delete process.env.GHOST_RUN_NOTE
  }
})

test("a review whose plan runs out never moves to the writer's company, nor to a key billed by use: it waits for its plan", async () => {
  const r = rig({ agent: "reviewer", model: "copilot-claude-deep" })
  r.sessions.s1.metadata = { ghostShift: { writer: "chatgpt-main" } }
  await r.fallover.handle(failed("s1", QUOTA))
  assert.deepEqual(r.calls, [], "not chatgpt-main, the Reviewer's usual one, and not gemini-main")
  assert.match(r.events().find((e) => e.type === "note").data.text, /^Reviewer is paused: .*; the first resets 3:00/)
  assert.deepEqual(r.fallover.reasons("reviewer", undefined, "chatgpt-main").filter(({ rung }) => /copilot|gemini/.test(rung)).map(({ why }) => why.replace(/until .*/, "until")), ["plan limit until", "billed by use"])
  r.fallover.close()
})

test("no job reaches a key billed by use because its plans ran out, unless its chain in ghost.json names it", async () => {
  const spent = async (chains) => {
    const r = rig({ agent: "scout", model: "copilot-claude-small", chains })
    for (const plan of ["chatgpt", "copilot"]) r.fallover.book.markOut(plan, new Date(RESETS).toISOString(), 0)
    await r.fallover.handle(failed("s1", QUOTA))
    r.fallover.close()
    return r.calls.find(([what]) => what === "switch")?.[1]
  }
  assert.equal(await spent(null), LAB_SHORT)
  assert.equal(await spent({ scout: ["copilot-claude-small", "chatgpt-small"] }), undefined)
  assert.equal(await spent({ scout: ["copilot-claude-small", "gemini-small"] }), "gemini-small")
})
