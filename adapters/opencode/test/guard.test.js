import assert from "node:assert/strict"
import { test } from "node:test"
import { createGuardRunner } from "../lib/guard.js"
import { createEventLog, memorySink } from "../../../packages/session/src/index.js"

function rig(options = {}, info = null) {
  const sink = memorySink()
  const log = createEventLog({ sinks: [sink] })
  const calls = []
  const ctx = {
    session: {
      get: async () => info,
      prompt: async ({ sessionID, text }) => calls.push(sessionID === "s1" ? ["prompt", text] : ["prompt", text, sessionID]),
      synthetic: async ({ sessionID, text }) => calls.push(sessionID === "s1" ? ["prompt", text] : ["prompt", text, sessionID]),
      switchModel: async ({ model }) => calls.push(["switch", model.id]),
      interrupt: async () => calls.push(["interrupt"]),
    },
  }
  const runner = createGuardRunner({ ctx: () => ctx, provider: "lab", log, options, translator: { expectMessage() {}, lastText: () => "I still look for the runs." } })
  const emit = (type, data, actor = "engine") => log.emit("s1", type, data, { actor })
  const loop = async () => {
    for (let i = 0; i < 3; i++) await emit("tool.started", { call: `c${i}`, tool: "shell", summary: "npm test" }, "agent")
    await runner.idle()
  }
  return { runner, calls, emit, loop, events: (type) => sink.events.filter((e) => e.type === type) }
}

test("by default the first confirmed loop stops the run and pauses the session, with nothing tried first", async () => {
  const r = rig()
  await r.emit("session.started", { job: "builder", lane: "quick", model: "local" })
  await r.loop()
  assert.deepEqual(r.events("run.guarded").map((e) => [e.data.kind, e.data.action, e.data.to]), [["repeat_call", "stop", null]])
  assert.deepEqual(r.calls, [["interrupt"]], "no redirect, no model switch")
  assert.deepEqual(r.events("state.changed").at(-1).data, { state: "blocked", why: "loop" })
  assert.equal(r.events("note").at(-1).data.text, "Builder is paused: it kept making the same shell call. Look at the session and send it a new instruction to carry on.")
})

test("a session started in redirect mode keeps the old ladder while the install stops at the first loop", async () => {
  const r = rig()
  assert.equal(r.runner.setMode("s1", "redirect"), "redirect")
  await r.emit("session.started", { job: null, model: "local" })
  await r.loop()
  await r.loop()
  assert.deepEqual(r.events("run.guarded").map((e) => e.data.action), ["redirect", "stop"])
  assert.match(r.events("note").at(-1).data.text, /, and changing approach and a stronger model did not help\./)
})

test("private work is never escalated: it stays on your own models, and is stopped instead", async () => {
  const r = rig({ mode: "redirect" }, { data: { metadata: { ghostShift: { private: true } } } })
  await r.emit("session.started", { job: "builder", lane: "quick", model: "local" })
  await r.loop()
  await r.loop()
  await r.runner.idle()
  assert.deepEqual(r.events("run.guarded").map((e) => e.data.action), ["redirect", "stop"])
  assert.ok(!r.calls.some(([what]) => what === "switch"))
})

test("in redirect mode a loop is redirected, then escalated to a stronger model of the job's chain, then stopped", async () => {
  const r = rig({ mode: "redirect" })
  await r.emit("session.started", { job: "builder", lane: "quick", model: "local" })
  await r.loop()
  assert.equal(r.calls[0][0], "prompt")
  assert.match(r.calls[0][1], /same shell call/)
  await r.loop()
  await r.runner.idle()
  assert.deepEqual(r.calls.slice(1, 2), [["switch", "chatgpt-small"]])
  const stuck = r.events("model.switched")[0].data
  assert.deepEqual([stuck.from, stuck.to, stuck.reason], ["local", "chatgpt-small", "stuck"])
  await r.loop()
  await r.runner.idle()
  assert.deepEqual(r.events("run.guarded").map((e) => [e.data.kind, e.data.tool, e.data.count, e.data.action, e.data.to]), [
    ["repeat_call", "shell", 3, "redirect", null],
    ["repeat_call", "shell", 3, "escalate", "chatgpt-small"],
    ["repeat_call", "shell", 3, "stop", null],
  ])
  assert.ok(r.calls.some((c) => c[0] === "interrupt"))
  assert.deepEqual(r.events("state.changed").at(-1).data, { state: "blocked", why: "loop" })
  assert.match(r.events("note").at(-1).data.text, /^Builder is paused: it kept making the same shell call/)
})

test("with no stronger model the escalation is a stop", async () => {
  const r = rig({ mode: "redirect" })
  await r.emit("session.started", { job: null, model: "local" })
  await r.loop()
  await r.loop()
  await r.runner.idle()
  assert.deepEqual(r.events("run.guarded").map((e) => e.data.action), ["redirect", "stop"])
})

test("an unproven claim is recorded and the model is told to run the check; a confirmed one is quiet", async () => {
  const r = rig()
  await r.emit("session.started", { job: "builder", model: "local" })
  await r.emit("diff.changed", { call: "e1", files: ["a.js"] })
  await r.emit("message.assistant", { text: "All tests pass." }, "agent")
  await r.runner.idle()
  assert.deepEqual(r.events("claim.checked").map((e) => [e.data.claim, e.data.verdict]), [["tests pass", "unproven"]])
  assert.match(r.calls.at(-1)[1], /did not run after your last edit/)
  await r.emit("check.finished", { call: "k", kind: "test", command: "npm test", ok: true, exit_code: 0 })
  await r.emit("message.assistant", { text: "All tests pass." }, "agent")
  await r.runner.idle()
  assert.equal(r.events("claim.checked").at(-1).data.verdict, "confirmed")
  assert.equal(r.calls.length, 1)
})

test("guard options turn parts off", async () => {
  const r = rig({ mode: "redirect", claims: false, escalate: false })
  await r.emit("session.started", { job: "builder", lane: "quick", model: "local" })
  await r.emit("message.assistant", { text: "All tests pass." }, "agent")
  await r.loop()
  await r.loop()
  await r.runner.idle()
  assert.deepEqual(r.events("run.guarded").map((e) => e.data.action), ["redirect", "stop"])
  assert.equal(r.events("claim.checked").length, 0)
  assert.match(r.events("note").at(-1).data.text, /, and changing approach did not help\./)
})

test("in `ghost run` the terminal says the loop guard stopped it, and why, before the run is interrupted", async () => {
  const order = []
  const write = process.stderr.write
  const before = process.env.GHOST_RUN
  process.env.GHOST_RUN = "1"
  process.stderr.write = (text) => (order.push(["said", String(text)]), true)
  try {
    const r = rig()
    const interrupt = r.calls.push.bind(r.calls)
    r.calls.push = (entry) => (order.push(entry), interrupt(entry))
    await r.emit("session.started", { job: "builder", lane: "quick", model: "local" })
    await r.loop()
  } finally {
    process.stderr.write = write
    if (before === undefined) delete process.env.GHOST_RUN
    else process.env.GHOST_RUN = before
  }
  assert.deepEqual(order, [["said", "ghost: the loop guard stopped this run: Builder kept making the same shell call (3 times in a row).\n"], ["interrupt"]])
})

test("through the translator: reads of different parts of one file are no loop; the same part three times is", async () => {
  const { createTranslator } = await import("../lib/translate.js")
  const r = rig()
  const translator = createTranslator({ log: { emit: (session, type, data, options) => r.emit(type, data, options?.actor ?? "engine") }, sessionInfo: async () => ({ agent: "reviewer" }) })
  await r.emit("session.started", { job: "reviewer", model: "local" })
  const read = async (id, input) => {
    await translator.handle({ type: "session.tool.input.started", data: { sessionID: "s1", id, name: "read" } })
    await translator.handle({ type: "session.tool.called", data: { sessionID: "s1", id, name: "read", input } })
  }
  for (const [n, offset] of [[1, 11489], [2, 11781], [3, 12000]]) await read(`r${n}`, { filePath: "planner.py", offset, limit: 135 })
  await r.runner.idle()
  assert.deepEqual(r.events("run.guarded"), [], "different lines: reading on")
  assert.equal(new Set(r.events("tool.started").map((e) => e.data.key)).size, 3)
  for (const n of [4, 5]) await read(`r${n}`, { filePath: "planner.py", offset: 13000, limit: 135 })
  await r.runner.idle()
  assert.deepEqual(r.events("run.guarded"), [], "the same lines twice: not yet")
  await read("r6", { filePath: "planner.py", offset: 13000, limit: 135 })
  await r.runner.idle()
  assert.deepEqual(r.events("run.guarded").map((e) => [e.data.kind, e.data.tool]), [["repeat_call", "read"]], "the third time: a loop")
})

test("the same shell command with other words about itself is the same call", async () => {
  const { inputKey } = await import("../lib/translate.js")
  assert.equal(inputKey({ command: "npm test", description: "Run the tests" }, "shell"), inputKey({ command: "npm test", description: "Again" }, "shell"))
  assert.notEqual(inputKey({ title: "One", description: "a" }, "file_ticket"), inputKey({ title: "Two", description: "a" }, "file_ticket"), "another title: another call")
  assert.notEqual(inputKey({ title: "One", description: "a" }, "file_ticket"), inputKey({ title: "One", description: "b" }, "file_ticket"), "another description: another call")
  assert.equal(inputKey({ command: "npm test", title: "x" }, "bash"), inputKey({ command: "npm test", title: "y" }, "bash"), "a shell's title is its own words too")
  assert.notEqual(inputKey({ command: "npm test" }), inputKey({ command: "npm run lint" }))
  assert.equal(inputKey({ limit: 135, offset: 1, filePath: "x" }), inputKey({ filePath: "x", offset: 1, limit: 135 }), "any key order")
  assert.match(inputKey({ filePath: "x" }), /^[0-9a-f]{16}$/)
  assert.notEqual(inputKey({ filePath: "x" }), (await import("node:crypto")).createHash("sha256").update('{"filePath":"x"}').digest("hex").slice(0, 16), "keyed: no guess can be checked against the record")
})

// A helper of the session `lead` that gets the same refusal, whatever it calls.
async function stuck(r, calls) {
  for (let i = 0; i < calls; i++) {
    r.n = (r.n ?? 0) + 1
    await r.emit("tool.started", { call: `c${r.n}`, tool: "execute", summary: `try ${r.n}` }, "agent")
    await r.emit("tool.finished", { call: `c${r.n}`, tool: "execute", ok: true, summary: `Error: Unknown tool 'records.try${r.n}'.` })
  }
  await r.runner.idle()
}

test("a helper that gets nowhere is told once, then asked for its answer, and the Lead hears why when it has given it", async () => {
  const r = rig()
  await r.emit("session.started", { job: "researcher", model: "local", parent: "lead" })
  await stuck(r, 20)
  assert.deepEqual(r.calls.map((c) => [c[0], c.length]), [["prompt", 2]], "the helper alone")
  assert.match(r.calls[0][1], /take a different way/)
  await stuck(r, 20)
  assert.match(r.calls[1][1], /Answer now with what you have/)
  assert.equal(r.calls.length, 2, "the Lead hears it when it has ended, not before")
  await r.emit("run.ended", { outcome: "succeeded" })
  await r.runner.idle()
  const [, text, to] = r.calls[2]
  assert.equal(to, "lead")
  assert.match(text, /^ghost: Researcher \(session s1\) was ended because it got nowhere: 20 of its last 20 calls came back with nothing, most of them the same way \(Unknown tool …\)/)
  assert.match(text, /Its answer says what it had\. .*another way, another job or another model/)
  assert.deepEqual(r.events("run.guarded").map((e) => [e.data.kind, e.data.action, e.data.count, e.data.of]), [["no_result", "tell", 20, 20], ["no_result", "finish", 20, 20]])
  assert.equal(r.events("state.changed").length, 0, "a helper that was ended waits for nobody")
  await r.emit("run.ended", { outcome: "succeeded" })
  await r.runner.idle()
  assert.equal(r.calls.length, 3, "once")
})

test("a helper that calls more tools instead of answering is stopped, and the Lead hears its last words", async () => {
  const r = rig()
  await r.emit("session.started", { job: "researcher", model: "local", parent: "lead" })
  await stuck(r, 44)
  assert.deepEqual(r.calls.at(-1), ["interrupt"])
  await r.emit("run.ended", { outcome: "interrupted" })
  await r.runner.idle()
  assert.match(r.calls.at(-1)[1], /It did not finish an answer\. Its last words: I still look for the runs\./)
  assert.equal(r.calls.at(-1)[2], "lead")
})

test("a helper past its brief's time is asked for its answer at the end of it, and the Lead hears that it was the time and how to go on", async () => {
  const sink = memorySink()
  let now = Date.parse("2026-01-01T10:00:00Z")
  const log = createEventLog({ sinks: [sink], now: () => new Date(now).toISOString() })
  const calls = []
  const ctx = { session: { prompt: async ({ sessionID, text }) => calls.push([sessionID, text]), synthetic: async ({ sessionID, text }) => calls.push([sessionID, text]), interrupt: async () => {} } }
  const runner = createGuardRunner({ ctx: () => ctx, provider: "lab", log })
  await log.emit("lead", "job.delegated", { child: "s1", brief: { stopWhen: "After one pass or 8 minutes" } }, { actor: "engine" })
  for (const [type, data] of [["session.started", { job: "researcher", model: "local", parent: "lead" }], ["run.started", {}]]) await log.emit("s1", type, data, { actor: "engine" })
  now += 9 * 60_000
  await log.emit("s1", "tool.finished", { call: "c1", tool: "read", ok: true, summary: "text" }, { actor: "engine" })
  await log.emit("s1", "run.ended", { outcome: "succeeded" }, { actor: "engine" })
  await runner.idle()
  assert.deepEqual(calls.map(([to]) => to), ["s1", "lead"])
  assert.equal(calls[1][1], "ghost: Researcher (session s1) was ended because its time was up (8 min). Its answer says what it had. If something is missing, use what it has and go on with this same one for the rest (continue_job, with its session id): it still has all it found.")
})

test("a helper in a loop is ended, not paused, and the Lead hears what it kept doing", async () => {
  const r = rig()
  await r.emit("session.started", { job: "scout", model: "local", parent: "lead" })
  await r.loop()
  assert.deepEqual(r.calls, [["interrupt"]], "the Lead hears it when it has ended, not before")
  await r.emit("run.ended", { outcome: "interrupted" })
  await r.runner.idle()
  assert.deepEqual(r.calls.slice(1), [["prompt", "ghost: Scout (session s1) was ended because it kept making the same shell call (3 times in a row). It did not finish an answer. Its last words: I still look for the runs. The same brief may well end the same way: change it, take another job or another model, or tell the person what stands in the way.", "lead"]])
  assert.deepEqual(r.events("state.changed"), [], "nobody has to send it on")
  assert.deepEqual(r.events("note").map((e) => e.data.text), ["Scout was ended: it kept making the same shell call (3 times in a row)."])
  // Its next run is a new one: nothing is said twice.
  await r.emit("run.ended", { outcome: "succeeded" })
  await r.runner.idle()
  assert.equal(r.calls.length, 2)
})

test("a helper that keeps failing the same way, or stops working, is ended with that reason too", async () => {
  const failing = rig()
  await failing.emit("session.started", { job: "scout", model: "local", parent: "lead" })
  for (let i = 0; i < 3; i++) {
    await failing.emit("tool.started", { call: `c${i}`, tool: "read", summary: `a${i}` }, "agent")
    await failing.emit("tool.finished", { call: `c${i}`, tool: "read", ok: false, error: "No such file: notes\nat line 1" })
  }
  await failing.emit("run.ended", { outcome: "interrupted" })
  await failing.runner.idle()
  assert.match(failing.calls.at(-1)[1], /was ended because it kept hitting the same read failure \(3 times in a row: No such file: notes\)\. /)

  const idle = rig({ mode: "redirect", redirects: 0, escalate: false })
  await idle.emit("session.started", { job: "scout", model: "local", parent: "lead" })
  for (let i = 0; i < 5; i++) await idle.emit("run.ended", { outcome: "succeeded" })
  await idle.runner.idle()
  assert.match(idle.calls.at(-1)[1], /was ended because it stopped making progress\. Its answer says what it had\. /)
})

test("a helper past its time that gets on is left to it: the Lead gets one line that starts no turn, and the time it took is kept", async () => {
  let now = Date.parse("2026-01-01T10:00:00Z")
  const sink = memorySink()
  const log = createEventLog({ sinks: [sink], now: () => new Date(now).toISOString() })
  const calls = []
  const kept = []
  const ctx = { session: { prompt: async (input) => calls.push(input), synthetic: async (input) => calls.push(input), interrupt: async () => {} } }
  const runner = createGuardRunner({ ctx: () => ctx, provider: "lab", log, usual: { took: (entry) => kept.push(entry) } })
  await log.emit("lead", "job.delegated", { child: "s1", minutes: 8, most: 20, brief: { stopWhen: "After 8 minutes" } }, { actor: "engine" })
  for (const [type, data] of [["session.started", { job: "scout", model: "local", parent: "lead" }], ["run.started", {}]]) await log.emit("s1", type, data, { actor: "engine" })
  for (let n = 1; n <= 6; n++) {
    now += 2 * 60_000
    await log.emit("s1", "tool.started", { call: `c${n}`, tool: "read", summary: `file ${n}` }, { actor: "agent" })
    await log.emit("s1", "tool.finished", { call: `c${n}`, tool: "read", ok: true, summary: "text" }, { actor: "engine" })
  }
  await log.emit("s1", "run.ended", { outcome: "succeeded" }, { actor: "engine" })
  await runner.idle()
  assert.deepEqual(calls.map(({ sessionID, resume }) => [sessionID, resume]), [["lead", false]], "once, and the helper itself hears nothing")
  assert.equal(calls[0].text, "ghost: Scout (session s1) is still working: 4 new results. Its 8 min are over, but it gets on, so it goes on, for 20 min in all at most. Nothing to do.")
  assert.deepEqual(kept.map(({ job, model, minutes }) => [job, model, minutes]), [["scout", "local", 12]])
})

test("the end the person set: a helper that gets on is asked before it and stopped at it, also after a move to another model", async () => {
  const start = async (events, outcome = "interrupted") => {
    const calls = []
    const sink = memorySink()
    const log = createEventLog({ sinks: [sink] })
    const emit = (session, type, data) => log.emit(session, type, data, { actor: "engine" })
    const ctx = { session: { prompt: async ({ sessionID, text }) => calls.push([sessionID, text]), synthetic: async ({ sessionID, text }) => calls.push([sessionID, text]), interrupt: async () => (calls.push(["stopped"]), emit("s1", "run.ended", { outcome })) } }
    const runner = createGuardRunner({ ctx: () => ctx, provider: "lab", log, options: { mode: "off" }, translator: { expectMessage() {}, lastText: () => "Nine of twelve." } })
    await emit("lead", "job.delegated", { child: "s1", job: "scout", model: "local", until: new Date(Date.now() + 200).toISOString(), brief: { stopWhen: "1 minutes", until: "19:45" } })
    await emit("s1", "session.started", { job: "scout", model: "local", parent: "lead" })
    await emit("s1", "run.started", {})
    for (const [type, data] of events) await emit("s1", type, data)
    await new Promise((resolve) => setTimeout(resolve, 320))
    await runner.idle()
    runner.close()
    return { calls, guarded: sink.events.filter((e) => e.type === "run.guarded").map((e) => [e.data.action, e.data.until]) }
  }
  const moved = [["run.ended", { outcome: "interrupted" }], ["run.started", {}]]
  for (const events of [[], moved]) {
    const { calls, guarded } = await start(events)
    assert.deepEqual(calls.map(([to]) => to), ["s1", "stopped", "lead"])
    assert.match(calls[0][1], /^ghost: the person needs your answer by 19:45, in 1 min at most, and you are ended then\. Start nothing new\./)
    assert.match(calls[2][1], /was ended because the person needed it by 19:45\. It did not finish an answer\. Its last words: Nine of twelve\./)
    assert.deepEqual(guarded, [["finish", "19:45"], ["stop", "19:45"]])
  }
  assert.deepEqual((await start([["run.ended", { outcome: "succeeded" }]])).calls, [], "it was done before: nobody is told anything")
})
