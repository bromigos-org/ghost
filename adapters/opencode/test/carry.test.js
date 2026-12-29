// How many jobs run at once on your own model (lib/carry.js), where a job goes when its model's places are taken
// (lib/children.js, lib/fallover.js `choices`), and what the line says.
import assert from "node:assert/strict"
import { test } from "node:test"
import { CARRY_EVENTS, createCarry, LEAST, MOST, START } from "../lib/carry.js"
import { createChildren, PLAN_PLACES } from "../lib/children.js"
import { createFallover } from "../lib/fallover.js"
import { hubFor } from "../lib/hub.js"
import { delegate } from "../server.js"
import { agentId, planOf, resolveAll, seatOf, takesMore } from "../../../packages/jobs/src/index.js"
import { withAccounts } from "../../../packages/providers/src/index.js"
import { createEventLog, memorySink } from "../../../packages/session/src/index.js"

const tick = () => new Promise((resolve) => setImmediate(resolve))
const brief = (job, extra = {}) => ({ job, goal: `Do the ${job} part.`, deliverable: "One line.", scope: "This folder.", check: "The line is there.", stopWhen: "The line is there.", ...extra })

// `count` answers of a model of your own, each this fast (tokens a second) and this long until its first word.
let message = 0
function answers(carry, count, { speed = 15, wait = 1500, model = "local", tokens = 200 } = {}) {
  for (let i = 0; i < count; i++) {
    const data = { sessionID: "s", assistantMessageID: `m${++message}` }
    carry.heard({ type: CARRY_EVENTS[0], created: wait, data: { ...data, started: 0, model: { providerID: "lab", id: model } } })
    carry.heard({ type: CARRY_EVENTS[1], created: wait, data })
    carry.heard({ type: CARRY_EVENTS[2], created: wait + (tokens / speed) * 1000, data })
    // The step ends once its tools have run: that time is nobody's writing.
    carry.heard({ type: CARRY_EVENTS[3], created: wait + (tokens / speed) * 1000 + 60_000, data: { ...data, tokens: { output: tokens, reasoning: 0 } } })
  }
}
const carryOf = (more = {}) => createCarry({ seatOf: ({ id }) => (id === "local" ? "own:gateway" : null), ...more })

test("your own model starts with six places; slow answers take them away to three, quick ones bring them back", () => {
  let opened = 0
  const carry = carryOf({ onMore: () => opened++ })
  assert.equal(carry.limit("own:gateway"), START)
  answers(carry, 9, { speed: 5 })
  assert.equal(carry.limit("own:gateway"), 6, "not judged by a few")
  answers(carry, 1, { speed: 5 })
  assert.equal(carry.limit("own:gateway"), 5)
  answers(carry, 100, { speed: 5 })
  assert.equal(carry.limit("own:gateway"), LEAST, "never fewer than before")
  assert.equal(opened, 0)
  answers(carry, 10, { speed: 10 })
  assert.equal(carry.limit("own:gateway"), LEAST, "between slow and quick it stays")
  answers(carry, 100, { speed: 15 })
  assert.equal(carry.limit("own:gateway"), START, "back, and no further at this speed")
  assert.equal(opened, 3, "each place opened is said")
})

test("a long wait for the first word takes a place away, also when the answers are short; a plan's answers say nothing", () => {
  const carry = carryOf()
  answers(carry, 10, { wait: 20_000, tokens: 5 })
  assert.equal(carry.limit("own:gateway"), 5)
  answers(carry, 100, { speed: 1, model: "chatgpt-main" })
  assert.equal(carry.limit("own:gateway"), 5)
})

test("a server that stays quick with every place taken gets more, up to twelve; not while places are free", () => {
  let taken = false
  const carry = carryOf({ taken: () => taken })
  answers(carry, 200, { speed: 60 })
  assert.equal(carry.limit("own:gateway"), START)
  taken = true
  answers(carry, 200, { speed: 60 })
  assert.equal(carry.limit("own:gateway"), MOST)
})

test("what was measured is forgotten after a quarter of an hour without an answer", () => {
  let clock = 0
  const carry = carryOf({ now: () => clock })
  answers(carry, 100, { speed: 5 })
  assert.equal(carry.limit("own:gateway"), LEAST)
  clock += 16 * 60_000
  assert.equal(carry.limit("own:gateway"), START)
})

test("a job goes to the first of its models with a free place, waits when there is none, and takes whichever opens first", async () => {
  const children = createChildren({ max: (seat) => (seat === "own" ? 2 : 1) })
  const ran = []
  const admit = (id, ...models) => children.admit("lead", async ({ model }) => (ran.push(`${id} ${model}`), id), { picks: () => models.map((model) => ({ model })) })
  assert.equal(admit("a", "own", "plan").pick.model, "own")
  admit("b", "own", "plan")
  assert.equal(admit("c", "own", "plan").pick.model, "plan", "its own model is full")
  assert.deepEqual(admit("private", "own"), { queued: 1, running: 2, max: 2, minutes: null })
  assert.equal(admit("d", "own", "plan").queued, 2)
  await tick()
  children.finished("c")
  await tick()
  assert.deepEqual(ran, ["a own", "b own", "c plan", "d plan"], "the one that may go there goes; the private one still waits")
  children.finished("a")
  await tick()
  assert.equal(ran.at(-1), "private own")
})

test("a place that opens without a job ending starts the next in line", async () => {
  let max = 1
  const children = createChildren({ max: () => max })
  const ran = []
  for (const id of ["a", "b"]) children.admit("lead", async () => (ran.push(id), id), { model: "own" })
  children.look()
  assert.deepEqual(ran, ["a"])
  max = 2
  children.look()
  assert.deepEqual(ran, ["a", "b"])
})

test("the line says about how long: from what such jobs take, how far the running ones are, and who is ahead", async () => {
  let clock = 0
  const children = createChildren({ max: 2, now: () => clock })
  const admit = (id, minutes) => children.admit("lead", async () => id, { model: "own", minutes: () => minutes })
  admit("a", 10)
  clock += 4 * 60_000
  admit("b", 20)
  assert.equal(admit("c", 5).minutes, 6, "a has 6 of its 10 left")
  assert.equal(admit("d", 5).minutes, 11, "c takes a's place, for 5")
  assert.equal(admit("e", null).minutes, 16)
  assert.equal(admit("f", 5).minutes, null, "nobody has timed the one ahead")
  await tick()
  clock += 60 * 60_000
  assert.equal(children.running("lead"), 2)
  const late = createChildren({ max: 1, now: () => clock })
  late.admit("lead", async () => "x", { model: "own", minutes: () => 10 })
  clock += 60 * 60_000
  assert.equal(late.admit("lead", async () => "y", { model: "own" }).minutes, 1, "past its time: any minute")
})

// The delegate tool with ghost's own chains, one session's places, and real fallover.
const ALL = resolveAll({ engines: new Set(["claude-code"]) })
const live = new Map(ALL.map((row) => [agentId(row.job, row.lane), row]))
function rig({ chains = {}, room = null, max = 1, overflow = true, usual = null } = {}) {
  const created = []
  const sessions = {}
  const calls = []
  const sink = memorySink()
  const log = createEventLog({ sinks: [sink] })
  const ctx = {
    session: {
      get: async ({ sessionID }) => ({ data: sessions[sessionID] ?? { id: sessionID, location: { directory: "/work" } } }),
      create: async (input) => (created.push(input), (sessions[`child_${created.length}`] = { id: `child_${created.length}`, ...input }), { id: `child_${created.length}` }),
      prompt: async () => ({ id: "msg" }),
      synthetic: async () => ({ id: "msg" }),
      switchModel: async ({ sessionID, model }) => (calls.push([sessionID, model.id]), (sessions[sessionID].model = model)),
      interrupt: async () => ({ interrupted: true }),
    },
  }
  const fallover = createFallover({ ctx: () => ctx, provider: "lab", log, engines: () => new Set(["claude-code"]), options: { chains } })
  const children = createChildren({ max, seat: (model) => seatOf(model) })
  const send = async (job, extra) => (await delegate(ctx, live, "lab", brief(job, extra), { sessionID: "ses_lead", agent: "lead" }, log, null, fallover, { children, room, overflow, usual, worktrees: false, isOwn: (model) => planOf(model) === null, named: async (job, lane, name) => ({ row: ALL.find((row) => row.job === job).model === name ? live.get(agentId(job, lane)) : null, runs: [] }) })).content
  return { ctx, send, children, fallover, calls, log, models: () => created.map(({ model }) => model.id), created, events: (type) => sink.events.filter((event) => event.type === type).map((event) => event.data) }
}

test("a full model hands the job to the next of its own chain, and says so", async (t) => {
  const r = rig()
  t.after(() => r.fallover.close())
  assert.match(await r.send("scout"), /^Started the Scout Skye on local \(session/)
  assert.match(await r.send("analyst"), /^Started the Analyst Nate on chatgpt-main, because the places on local are taken \(session/)
  await r.send("scout")
  assert.deepEqual(r.models(), ["local", "chatgpt-main", "chatgpt-small"])
  assert.deepEqual(r.events("job.delegated")[1].skipped, [{ rung: "local", why: "taken" }])
  assert.equal(r.created[1].metadata.ghostShift.model, "chatgpt-main")
})

test("never to a key billed by use, to a plan that ran out, or to one with no room; the line says which and why", async (t) => {
  const r = rig({ room: { look: async () => {}, why: (folder, plan) => (folder === "/work" && plan === "copilot" ? "ahead of its pace: 70% used, 40% of its month gone" : null) }, usual: { of: () => ({ middle: 15, most: 27 }) } })
  t.after(() => r.fallover.close())
  r.fallover.book.markOut("chatgpt", new Date(Date.now() + 3600_000).toISOString())
  await r.send("scout")
  const said = await r.send("scout")
  assert.match(said, /^Queued the Scout: 1 job of this session is already running on local \(at most 1 at once there now\)\. Its other models: chatgpt-small, plan limit; copilot-gpt-small, ahead of its pace: 70% used, 40% of its month gone; copilot-claude-small, ahead of its pace: .*; gemini-small, billed by use\. It starts when a place opens, in about 15 min, and its answer/)
  assert.deepEqual(r.models(), ["local"])
  const [queued] = r.events("job.queued")
  assert.deepEqual({ ...queued, why: queued.why.map(({ model }) => model) }, { job: "scout", lane: null, model: "local", place: 1, running: 1, max: 1, minutes: 15, why: ["chatgpt-small", "copilot-gpt-small", "copilot-claude-small", "gemini-small"] })
  assert.equal(takesMore("gemini-api"), false)
  assert.equal(takesMore("openai"), false, "an account that may be an API key")
  assert.equal(takesMore("route:something"), false)
})

test("a ChatGPT sign-in among your accounts takes more only once ghost.json says it is the plan", () => {
  const plansOf = (plans) => {
    const { fallover, models, servers } = withAccounts({ accounts: { openai: { main: "gpt-6.2-sol", small: "gpt-6-luna" } }, ...(plans ? { fallover: { plans } } : {}) })
    return ["chatgpt-small", "openai/gpt-6-luna"].map((rung) => takesMore(planOf(rung, fallover.plans, models, Object.keys(servers))))
  }
  assert.deepEqual(plansOf(null), [false, false])
  assert.deepEqual(plansOf({ "openai/*": "chatgpt", "chatgpt-*": "chatgpt" }), [true, true])
})

test("a plan that is back while a job waits takes it", async (t) => {
  const r = rig({ chains: { scout: ["local", "chatgpt-small"] } })
  t.after(() => r.fallover.close())
  r.fallover.book.markOut("chatgpt", new Date(Date.now() + 3600_000).toISOString())
  await r.send("scout")
  assert.match(await r.send("scout"), /^Queued/)
  r.fallover.book.forget("chatgpt")
  r.children.look()
  await tick()
  await tick()
  assert.deepEqual(r.models(), ["local", "chatgpt-small"])
})

test("a chain of your own models alone, a model the person named, and overflow off: the job waits", async (t) => {
  const own = rig({ chains: { scout: ["local", "local-coder"] } })
  const named = rig()
  const off = rig({ overflow: false })
  t.after(() => [own, named, off].forEach((r) => r.fallover.close()))
  await own.send("scout")
  assert.match(await own.send("scout"), /^Queued the Scout: .* on local \(at most 1 at once there now\)\. It starts/)
  await named.send("scout")
  assert.match(await named.send("scout", { model: "local" }), /^Queued/)
  await off.send("scout")
  assert.match(await off.send("scout"), /^Queued/)
  assert.deepEqual([own, named, off].map((r) => r.models()), [["local"], ["local"], ["local"]])
})

test("private work: only your own models, from the start, in line, and when a model fails", async (t) => {
  const r = rig({ chains: { analyst: ["chatgpt-main", "local", "local-coder"] } })
  t.after(() => r.fallover.close())
  assert.match(await r.send("analyst", { private: true }), /^Started the Analyst Nate on local \(/)
  assert.match(await r.send("analyst", { private: true }), /^Queued the Analyst: .* It starts when a place opens/)
  assert.deepEqual(r.models(), ["local"])
  assert.equal(r.created[0].metadata.ghostShift.private, true)
  assert.match(await r.send("architect", { private: true }), /^Not delegated: this work is private, and the Architect has none of the person's own models to run on now\./)
  assert.match(await r.send("architect", { private: true, model: "chatgpt-deep" }), /^Not delegated: this work is private, and chatgpt-deep is not one of the person's own models\./)
  assert.match(await r.send("scout", { private: "yes" }), /`private` is true or false/)

  // Its model failing leaves it on your own models; the same failure takes a job that is not private to its plan.
  const quota = { type: ["provider", "quota"].join("."), status: 429, message: "The usage limit has been reached" }
  const fails = async () => (await r.fallover.handle({ type: "session.execution.failed", data: { sessionID: "child_1", error: quota } }), r.calls.at(-1)?.[1])
  assert.notEqual(await fails(), "chatgpt-main")
  delete r.created[0].metadata.ghostShift.private
  assert.equal(await fails(), "chatgpt-main")
})

test("delegation.maxChildren set by a person is the number for every model; without it each has its own", () => {
  const seat = "local"
  const set = hubFor({ sinks: [], delegation: { maxChildren: 2 }, guard: false }, { applySteer: async () => {}, tool: "delegate" })
  assert.deepEqual([set.children.max(seat), set.children.max("chatgpt-main")], [2, 2])
  const own = hubFor({ sinks: [], guard: false }, { applySteer: async () => {}, tool: "delegate" })
  assert.deepEqual([own.children.max(seat), own.children.max("chatgpt-main")], [START, PLAN_PLACES])
  answers(own.carry, 10, { speed: 4 })
  assert.equal(own.children.max("local-coder"), 5, "the two roles of one server share its places")
  own.close?.()
  set.close?.()
})
