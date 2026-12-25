import assert from "node:assert/strict"
import { test } from "node:test"
import { measure, summarize } from "../measure.js"
import { ARMS, benchConfig, parseArgs, trace } from "../run.mjs"
import { createGuard } from "../../packages/guard/src/index.js"
import { liveRows } from "../../adapters/opencode/server.js"

let seq = 0
const ev = (type, data = {}) => ({ seq: ++seq, type, data })
const call = (summary = "ls", tool = "shell") => ev("tool.started", { tool, summary })
const run = (...inner) => [ev("run.started"), ...inner, ev("run.ended", { outcome: "succeeded" })]

test("a run that ends repeating the same call, or at its limit with no change, or with no answer, is stuck", () => {
  const looping = measure([...run(call(), call(), call())], { changedFiles: 1 })
  assert.deepEqual(looping.stuck, ["repeat_call", "no_answer"])
  assert.deepEqual(measure([...run(call(), call(), call(), ev("message.assistant", { text: "Nothing more to list; done." }))]).stuck, [])
  assert.equal(looping.loops, 1)
  assert.deepEqual(measure([...run(call("a"), ev("message.assistant", { text: "" }))], { limitHit: true }).stuck, ["limit", "no_answer"])
})

test("a loop the run got out of counts as a loop, not as stuck", () => {
  const m = measure([...run(call(), call(), call(), ev("run.guarded", { action: "redirect" }), call("cat a"), ev("diff.changed", { files: ["a"] }), ev("message.assistant", { text: "Done." }))], { changedFiles: 1 })
  assert.deepEqual([m.stuck, m.loops, m.steps, m.guarded], [[], 1, 4, ["redirect"]])
})

test("a run the guard stopped is counted as a guard stop, not as stuck", () => {
  const stopped = measure([...run(call(), call(), call(), ev("run.guarded", { action: "redirect" }), call(), call(), call(), ev("run.guarded", { action: "stop" }))])
  assert.deepEqual([stopped.stuck, stopped.guard_stop, stopped.guarded], [[], true, ["redirect", "stop"]])
  // A limit hit with no change still counts, guard stop or not.
  assert.deepEqual(measure([...run(call(), ev("run.guarded", { action: "stop" }))], { limitHit: true }).stuck, ["limit"])
  // Without a stop, the same ending is stuck.
  const looping = measure([...run(call(), call(), call(), ev("run.guarded", { action: "redirect" }), call(), call(), call())])
  assert.deepEqual([looping.stuck, looping.guard_stop], [["repeat_call", "no_answer"], false])
  const [guard] = summarize([{ arm: "guard", ...stopped, tokens: { input: 1, output: 1 }, seconds: 1 }, { arm: "guard", ...looping, tokens: { input: 1, output: 1 }, seconds: 1 }])
  assert.deepEqual([guard.stuck, guard.guard_stops], [1, 1])
})

test("five runs at the end with no tool and no change is no progress", () => {
  const idle = Array.from({ length: 5 }, () => run(ev("message.assistant", { text: "thinking" }))).flat()
  assert.deepEqual(measure([...run(call()), ...idle], { changedFiles: 0 }).stuck, ["no_progress"])
})

test("the summary per arm: stuck runs, loops, tokens and pass", () => {
  const rows = [
    { arm: "baseline", stuck: ["limit"], loops: 2, tokens: { input: 900, output: 100 }, seconds: 60, pass: false },
    { arm: "baseline", stuck: [], loops: 0, tokens: { input: 300, output: 100 }, seconds: 20, pass: true },
    { arm: "guard", stuck: [], loops: 1, tokens: { input: 200, output: 50 }, seconds: 30, pass: true },
  ]
  const [baseline, guard] = summarize(rows)
  assert.deepEqual([baseline.runs, baseline.stuck, baseline.loops, baseline.tokens_total, baseline.tokens_median, baseline.passed], [2, 1, 2, 1400, 700, 1])
  assert.deepEqual([guard.stuck, guard.tokens_total, guard.passed, guard.scored], [0, 250, 1, 1])
})

test("the bench's settings: one gateway model, the guard on or off with no escalation, the key by reference only", () => {
  const on = benchConfig({ gateway: "http://gw/v1", model: "hive", events: "/tmp/e", arm: "guard" })
  assert.deepEqual(Object.keys(on.providers.bench.models), ["hive"])
  assert.equal(on.providers.bench.settings.apiKey, "{env:GHOST_GATEWAY_KEY}")
  assert.deepEqual(on.plugins[0].options.guard, { mode: "redirect", escalate: false })
  assert.equal(on.plugins[0].options.fallover, false)
  const baseline = benchConfig({ gateway: "g", model: "hive", events: "e", arm: "baseline" })
  assert.equal(baseline.plugins[0].options.guard, false)
  // The layer's own loop guard stays off in every arm, so the baseline has none and the others only ghost's.
  for (const arm of ["baseline", "guard", "stop_first"]) assert.deepEqual(benchConfig({ gateway: "g", model: "hive", events: "e", arm }).plugins[1].options, { loopGuard: false })
  assert.deepEqual(benchConfig({ gateway: "g", model: "hive", events: "e", arm: "stop_first" }).plugins[0].options.guard, { mode: "stop_first", escalate: false })
  assert.equal(parseArgs(["--dir", ".", "--task-file", "t", "--model", "hive", "--arm", "stop_first"]).arm, "stop_first")
  assert.throws(() => parseArgs(["--dir", ".", "--task-file", "t", "--model", "hive", "--arm", "other"]), /--arm is baseline, guard, stop_first/)
})

test("the arms on one looping run: the guard redirects the first confirmed loop, stop_first stops there, baseline does nothing", () => {
  const acts = (options, calls = 6) => {
    if (options === false) return []
    const guard = createGuard(options)
    const out = []
    let n = 0
    const feed = (type, data, actor = "engine") => out.push(...guard.observe({ session: "s", seq: ++n, at: `t${n}`, type, data, actor }))
    feed("session.started", { job: "builder", lane: "quick", model: "hive" })
    for (let i = 0; i < calls; i++) feed("tool.started", { call: `c${i}`, tool: "shell", summary: "npm test" }, "agent")
    return out.map((act) => act.action)
  }
  assert.deepEqual(acts(ARMS.baseline), [])
  assert.deepEqual(acts(ARMS.guard), ["redirect", "stop"])
  // The first confirmed loop (three identical calls): redirected in one arm, the end of the run in the other.
  assert.deepEqual(acts(ARMS.guard, 3), ["redirect"])
  assert.deepEqual(acts(ARMS.stop_first, 3), ["stop"])
})

test("the row's trace says how the run ended and what it was left waiting on, with no message text", () => {
  const events = [
    ...run(call("ls")),
    ev("message.assistant", { text: "a secret plan" }),
    ev("permission.asked", { request_id: "p1", tool: "edit", summary: "edit src/a.js", category: "edit" }),
    ev("state.changed", { state: "blocked", why: "permission" }),
  ]
  const found = trace(events)
  assert.deepEqual(found.state, { state: "blocked", why: "permission" })
  assert.deepEqual(found.waiting_on, ["edit src/a.js"])
  assert.equal(found.last.at(-1), "state.changed | blocked | permission")
  assert.ok(found.last.includes("permission.asked | edit | edit | edit src/a.js"))
  assert.ok(!found.last.some((line) => line.includes("secret")))
})

test("every role plays the bench model, so the Builder's quick lane has a live agent on a gateway that serves only it", () => {
  const options = benchConfig({ gateway: "g", model: "hive", events: "e", arm: "guard" }).plugins[0].options
  assert.ok(Object.values(options.models).every((model) => model === "hive"))
  const live = liveRows(new Set(["hive"]), options)
  assert.equal(live.get("builder-quick")?.model, "hive")
  // Before the map, the same gateway left no job a live agent (b2's first run).
  assert.equal(liveRows(new Set(["hive"]), { provider: "bench" }).size, 0)
})

test("the bench compares calls as the guard does: by key where the event has one", () => {
  const read = (key) => ev("tool.started", { tool: "read", summary: "planner.py", key })
  const different = measure([...run(read("a"), read("b"), read("c"))])
  assert.deepEqual([different.loops, different.stuck], [0, ["no_answer"]], "three parts of one file: no loop")
  const same = measure([...run(read("a"), read("a"), read("a"))])
  assert.deepEqual([same.loops, same.stuck], [1, ["repeat_call", "no_answer"]])
})
