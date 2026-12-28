import assert from "node:assert/strict"
import { test } from "node:test"
import { claimsIn, createGuard, doneSoFar, GUARD_DEFAULTS, guardMessage, guardSettings, nothingIn, runsChecks } from "../src/index.js"
import { timeFor } from "../../delegate/src/usual.js"

// A session's events in the v1 shapes, numbered in order.
function feed(guard, events, session = "s1") {
  const out = []
  for (const [type, data, actor = "engine"] of events) {
    guard.seq = (guard.seq ?? 0) + 1
    out.push(...guard.observe({ session, seq: guard.seq, at: `t${guard.seq}`, type, data, actor }))
  }
  return out
}
const call = (n, tool = "shell", summary = "npm test") => ["tool.started", { call: `c${n}`, tool, summary }, "agent"]
const fail = (n, error = "ENOENT: no such file src/x.js", tool = "read") => ["tool.finished", { call: `c${n}`, tool, ok: false, error }]
const ok = (n, tool = "shell") => ["tool.finished", { call: `c${n}`, tool, ok: true, summary: "done" }]
const start = ["session.started", { job: "builder", lane: "quick", model: "hive" }]

test("by default the first confirmed loop stops the run: stop_first, no redirect and no escalation (ghost#26)", () => {
  assert.equal(GUARD_DEFAULTS.mode, "stop_first")
  const guard = createGuard()
  const loops = feed(guard, [start, call(1), ok(1), call(2), ok(2), call(3)])
  assert.deepEqual(loops.map((l) => [l.kind, l.tool, l.count, l.action, l.mode]), [["repeat_call", "shell", 3, "stop", "stop_first"]])
  assert.deepEqual(feed(createGuard(), [start, fail(1), fail(2), fail(3)]).map((l) => l.action), ["stop"])
})

test("a session's own mode: redirect, off, back to the install's; an unknown mode is refused", () => {
  const guard = createGuard()
  assert.equal(guard.setMode("old", "redirect"), "redirect")
  assert.equal(guard.setMode("quiet", "off"), "off")
  const loops = (session) => feed(guard, [start, call(1), call(2), call(3), call(4), call(5), call(6)], session).map((l) => l.action)
  assert.deepEqual(loops("old"), ["redirect", "escalate"])
  assert.deepEqual(loops("quiet"), [], "off counts loops and does nothing")
  assert.deepEqual(loops("new"), ["stop", "stop"])
  assert.equal(guard.setMode("old", null), "stop_first")
  assert.throws(() => guard.setMode("x", "sometimes"), /guard mode is one of stop_first, redirect, off/)
  assert.throws(() => createGuard({ mode: "sometimes" }), /guard mode is one of/)
  // What the options name wins over the mode's own; the install keeps the old behaviour with one word.
  assert.deepEqual([guardSettings({ mode: "redirect", escalate: false }).redirects, guardSettings({ mode: "redirect", escalate: false }).escalate], [1, false])
})

test("in redirect mode the same call three times in a row is a loop; the first is redirected, the next escalates, then it stops", () => {
  const guard = createGuard({ mode: "redirect" })
  const loops = feed(guard, [start, call(1), ok(1), call(2), ok(2), call(3), ok(3), call(4), call(5), call(6), call(7), call(8), call(9)])
  assert.deepEqual(loops.map((l) => [l.kind, l.tool, l.count, l.action]), [
    ["repeat_call", "shell", 3, "redirect"],
    ["repeat_call", "shell", 3, "escalate"],
    ["repeat_call", "shell", 3, "stop"],
  ])
  assert.deepEqual([loops[0].job, loops[0].lane, loops[0].model], ["builder", "quick", "hive"])
})

test("different calls, or the same tool with new input, are not a loop", () => {
  const guard = createGuard()
  assert.deepEqual(feed(guard, [start, call(1, "read", "a.js"), call(2, "read", "b.js"), call(3, "read", "c.js"), call(4, "read", "a.js")]), [])
})

test("the same failure three times is a loop; a success in between resets it", () => {
  const guard = createGuard({ mode: "redirect" })
  assert.deepEqual(feed(guard, [start, fail(1), fail(2), ok(3, "read"), fail(4), fail(5)]), [])
  const loops = feed(guard, [fail(6)])
  assert.deepEqual(loops.map((l) => [l.kind, l.tool, l.action]), [["repeat_failure", "read", "redirect"]])
})

test("five runs in a row with no tool and no person is no progress; a person's message resets the count", () => {
  const run = (who) => [["message.user", { text: "go on" }, who], ["run.started", {}], ["message.assistant", { text: "Thinking about it." }, "agent"], ["run.ended", { outcome: "succeeded" }]]
  const guard = createGuard()
  assert.deepEqual(feed(guard, [start, ...run("ghost"), ...run("ghost"), ...run("ghost"), ...run("person"), ...run("ghost")]), [])
  const loops = feed(guard, [...run("ghost"), ...run("ghost"), ...run("ghost"), ...run("ghost"), ...run("ghost")])
  assert.deepEqual(loops.map((l) => [l.kind, l.tool, l.count]), [["no_progress", null, 5]])
})

test("claims are read from statements, not hopes or denials", () => {
  assert.deepEqual(claimsIn("Done. All tests pass and the build succeeds.").map((c) => c.claim), ["tests pass", "build passes"])
  assert.deepEqual(claimsIn("The linter is clean now."), [{ kind: "lint", claim: "lint is clean" }])
  assert.deepEqual(claimsIn("Tests don't pass yet."), [])
  assert.deepEqual(claimsIn("Once the tests pass I will open the PR."), [])
  assert.deepEqual(claimsIn("Two tests failed, the rest pass."), [])
})

test("a claim is checked against the session's own check runs since its last edit", () => {
  const guard = createGuard()
  const claim = (text) => ["message.assistant", { text }, "agent"]
  const edit = (n) => ["diff.changed", { call: `e${n}`, files: ["src/x.js"] }]
  const check = (okay, code) => ["check.finished", { call: "k", kind: "test", command: "npm test", ok: okay, exit_code: code }]
  assert.deepEqual(feed(guard, [start, edit(1), claim("All tests pass.")]).map((a) => [a.claim, a.verdict, a.evidence]), [["tests pass", "unproven", null]])
  const contradicted = feed(guard, [check(false, 1), claim("Tests pass now.")])
  assert.deepEqual(contradicted.map((a) => [a.verdict, a.evidence.exit_code]), [["contradicted", 1]])
  assert.match(guardMessage(contradicted[0]), /the last run failed \(`npm test`, exit 1\)/)
  assert.deepEqual(feed(guard, [check(true, 0), claim("All tests pass.")]).map((a) => a.verdict), ["confirmed"])
  // After a new edit the old run proves nothing; nudges stop after two per kind.
  assert.deepEqual(feed(guard, [edit(2), claim("Tests pass.")]).map((a) => a.verdict), [])
})

test("a job that cannot run checks, like the Lead passing on a job's answer, is not told to run them", () => {
  assert.equal(runsChecks("lead"), false)
  assert.equal(runsChecks("scout"), false)
  assert.equal(runsChecks("builder"), true)
  assert.equal(runsChecks("tester"), true)
  const claim = ["message.assistant", { text: "The Builder committed it and all tests pass." }, "agent"]
  assert.deepEqual(feed(createGuard(), [["session.started", { job: "lead", model: "m" }], claim], "lead1"), [])
  assert.equal(feed(createGuard(), [start, claim]).length, 1, "a Builder still is")
})

test("messages say what happened in plain words", () => {
  assert.match(guardMessage({ type: "loop", kind: "repeat_call", tool: "shell", count: 3 }), /same shell call with the same input 3 times/)
  assert.match(guardMessage({ type: "loop", kind: "no_progress", tool: null, count: 5 }), /last 5 runs used no tools/)
  assert.match(guardMessage({ type: "claim", kind: "test", claim: "tests pass", verdict: "unproven", evidence: null }), /did not run after your last edit/)
})

test("three reads of different parts of one big file are three calls; three of the same part are a loop", () => {
  const read = (n, key) => ["tool.started", { call: `r${n}`, tool: "read", summary: "agents/planner.py", key }, "agent"]
  const done = (n) => ["tool.finished", { call: `r${n}`, tool: "read", ok: true }]
  assert.deepEqual(feed(createGuard(), [start, read(1, "a1"), done(1), read(2, "b2"), done(2), read(3, "c3"), done(3)]), [], "lines 11490-11624, 11782-11881, then more: reading on")
  const same = feed(createGuard(), [start, read(1, "a1"), done(1), read(2, "a1"), done(2), read(3, "a1")])
  assert.deepEqual(same.map((l) => [l.kind, l.tool, l.count, l.action]), [["repeat_call", "read", 3, "stop"]])
  // An event from before keys (an older log): the summary as before.
  const old = (n) => ["tool.started", { call: `o${n}`, tool: "read", summary: "agents/planner.py" }, "agent"]
  assert.equal(feed(createGuard(), [start, old(1), done(1), old(2), done(2), old(3)]).length, 1)
})

// A helper that gets nowhere: every call differs, nearly all come back with nothing.
const helper = ["session.started", { job: "researcher", lane: null, model: "local", parent: "lead" }]
const ran = (n, summary, tool = "execute") => [
  ["tool.started", { call: `c${n}`, tool, summary: `{"code":"try ${n}"}` }, "agent"],
  ["tool.finished", { call: `c${n}`, tool, ok: true, summary }],
]
const lost = (n) => ran(n, `Error: Unknown tool 'records.try${n}'. Did you mean tools.records.search?\n    at <program>:1:17`)
const found = (n) => ran(n, `{"items":[{"ref":"A-${n}","title":"A page that says how the importer reads its files and where it writes them down"}]}`)
const many = (count, make, from = 0) => Array.from({ length: count }, (_, i) => make(from + i)).flat()
const said = (out) => out.map((a) => [a.kind, a.action, a.count, a.of, a.how])

test("what came back with nothing: an error, an empty result, a program that only gave back errors it caught", () => {
  const of = (summary, more = {}) => nothingIn({ tool: "execute", ok: true, summary, ...more })
  assert.equal(of("Error: Unknown tool 'records.act'. Did you mean tools.records.search?"), "Unknown tool …")
  assert.equal(of('[{"name":"run","err":"Error: Unknown tool \'records.run\'."},{"name":"act","ok":false,"err":"Error: Unknown tool \'records.act\'."}]'), "Unknown tool …")
  assert.equal(of("SyntaxError: Unexpected token. Code must be plain JavaScript"), "Unexpected token")
  for (const empty of ["", "[]", "{}", "null", "undefined", "No files found"]) assert.equal(of(empty), "an empty result", empty)
  assert.equal(nothingIn({ tool: "read", ok: false, error: "File not found: /a/b.js" }), "File not found: …")
  assert.equal(of('{"items":[{"ref":"A-1"}]}'), null)
  const text = "a paragraph a person would read, long enough to be a finding of its own and not only a name or a state, ".repeat(2)
  assert.equal(of(JSON.stringify({ a: "Error: Unknown tool 'x'.", b: text })), null, "one of two came back with something")
  assert.equal(nothingIn({ tool: "read", ok: true, summary: "Error: is a word in this file" }), null, "only a program's text is looked at for errors")
  assert.equal(nothingIn({ tool: "shell", ok: false, error: "Tool execution interrupted" }), null, "a person's own stop")
})

test("a helper whose calls keep coming back with nothing is told once, then asked to finish, then stopped", () => {
  const guard = createGuard()
  assert.deepEqual(said(feed(guard, [helper, ...many(19, lost)])), [], "not before 20 calls")
  const [told] = feed(guard, lost(19))
  assert.deepEqual(said([told]), [["no_result", "tell", 20, 20, "Unknown tool …"]])
  assert.deepEqual([told.parent, told.since], ["lead", "t3"])
  assert.match(guardMessage(told), /^ghost: 20 of your last 20 calls came back with nothing, most of them the same way: Unknown tool …\./)
  const [finish] = feed(guard, many(20, lost, 20))
  assert.equal(finish.action, "finish")
  assert.match(guardMessage(finish), /Call no more tools\. Answer now with what you have/)
  assert.deepEqual(feed(guard, many(3, lost, 40)), [], "it may finish what it began")
  assert.deepEqual(said(feed(guard, lost(43))), [["no_result", "stop", 3, null, null]])
})

test("12 of 20 is a wall, 11 is work; and most of them must be the same", () => {
  assert.equal(feed(createGuard(), [helper, ...many(8, found), ...many(12, lost, 8)]).length, 1)
  assert.equal(feed(createGuard(), [helper, ...many(9, found), ...many(11, lost, 9)]).length, 0)
  const mixed = (n) => ran(n, `Error: ${["Not signed in", "No such page", "Too long", "Unknown tool", "Bad date"][n % 5]}`)
  assert.equal(feed(createGuard(), [helper, ...many(40, mixed)]).length, 0)
})

test("writing something down, or a new turn, starts the count again", () => {
  const edit = ["diff.changed", { call: "e", files: ["notes.md"] }]
  const note = ["tool.finished", { call: "n", tool: "tasks", ok: true, summary: "noted" }]
  for (const between of [edit, note, ["run.ended", { outcome: "succeeded" }]])
    assert.equal(feed(createGuard(), [helper, ...many(19, lost), between, ...many(19, lost, 20)]).length, 0, between[0])
})

test("only a helper, and not with the guard off", () => {
  const lead = ["session.started", { job: "lead", lane: null, model: "local", parent: null }]
  assert.equal(feed(createGuard(), [lead, ...many(60, lost)]).length, 0)
  assert.equal(feed(createGuard({ mode: "off" }), [helper, ...many(60, lost)]).length, 0)
  assert.equal(feed(createGuard({ mode: "redirect" }), [helper, ...many(20, lost)])[0].action, "tell")
})

// A helper whose brief gives it 8 minutes; `at` in minutes after its run began.
const timed = (guard, events, session = "s1") => events.flatMap(([at, type, data]) => guard.observe({ session, seq: 1, at: new Date(at * 60_000).toISOString(), type, data }))
const brief = (stopWhen) => (guard) => guard.observe({ session: "lead", seq: 1, at: new Date(0).toISOString(), type: "job.delegated", data: { child: "s1", brief: { stopWhen } } })
const begun = [[0, "session.started", { job: "builder", model: "local", parent: "lead" }], [0, "run.started", {}]]
const works = (at, n = at) => [[at, "tool.started", { call: `c${n}`, tool: "shell", summary: `step ${n}` }], [at, "tool.finished", { call: `c${n}`, tool: "shell", ok: true, summary: "done" }]]

test("a helper at the most its order may take is asked for its answer, and stopped when it goes on", () => {
  const guard = createGuard()
  brief("When the test passes, or after 8 minutes")(guard)
  assert.deepEqual(timed(guard, [...begun, ...works(3), ...works(7.9)]), [])
  const [asked, ...more] = timed(guard, works(8.1))
  assert.deepEqual([asked.kind, asked.action, asked.count, asked.parent, more.length], ["overtime", "finish", 8, "lead", 0])
  assert.match(guardMessage(asked), /^ghost: you have worked on this for 8 min, the most such a job gets\. Start nothing new\. Save what is worth keeping/)
  assert.deepEqual(timed(guard, Array.from({ length: 10 }, (_, i) => works(9 + i / 10, `s${i}`)).flat()), [], "ten calls to save its work")
  assert.deepEqual(timed(guard, works(11)).map((a) => [a.kind, a.action]), [["overtime", "stop"]])
})

test("no time in the brief, a wait for a person, a later turn and the guard off: nobody is asked", () => {
  const run = (stopWhen, events, options) => {
    const guard = createGuard(options)
    brief(stopWhen)(guard)
    return timed(guard, [...begun, ...events])
  }
  assert.equal(run("When the test passes", works(500)).length, 0)
  assert.equal(run("After 8 minutes", works(500), { mode: "off" }).length, 0)
  const waited = [[1, "permission.asked", { request_id: "p" }], [31, "permission.answered", { request_id: "p" }]]
  assert.equal(run("After 8 minutes", [...waited, ...works(37)]).length, 0, "7 of 37 minutes were its own")
  assert.equal(run("After 8 minutes", [...waited, ...works(39)]).length, 1)
  assert.equal(run("After 8 minutes", [...works(2), [3, "run.ended", { outcome: "succeeded" }], [60, "run.started", {}], ...works(61)]).length, 0)
})

const order = (guard, data) => guard.observe({ session: "lead", seq: 1, at: new Date(0).toISOString(), type: "job.delegated", data: { child: "s1", brief: { stopWhen: "After 8 minutes" }, ...data } })
const empty = (at, n = at) => [[at, "tool.started", { call: `e${n}`, tool: "grep", summary: `try ${n}` }], [at, "tool.finished", { call: `e${n}`, tool: "grep", ok: true, summary: "" }]]

test("past its brief's time, one that gets on goes on and that is said once; at the most it may take it is asked", () => {
  const guard = createGuard()
  order(guard, { minutes: 8, most: 20 })
  assert.deepEqual(timed(guard, [...begun, ...works(3), ...works(7.9)]), [])
  const [on] = timed(guard, works(8.1))
  assert.deepEqual([on.kind, on.action, on.count, on.most, on.done], ["overtime", "go_on", 8, 20, { results: 3, files: 0, tasks: 0 }])
  assert.deepEqual(timed(guard, [...works(12), ...works(16), ...works(19.9)]), [])
  assert.deepEqual(timed(guard, works(20)).map((a) => [a.action, a.count, a.on]), [["finish", 20, true]])
})

test("a helper that looks at one thing after another, each call new and none empty, comes to an end: its brief named no time", () => {
  const guard = createGuard()
  guard.observe({ session: "lead", seq: 1, at: new Date(0).toISOString(), type: "job.delegated", data: { child: "s1", ...timeFor(null, { middle: 3, most: 10 }), brief: { stopWhen: "All four checked once or a named access blocker." } } })
  // 119 calls in 28 minutes, as one did; it says nothing in between.
  timed(guard, begun)
  const done = Array.from({ length: 119 }, (_, i) => ((i + 1) * 28) / 119).flatMap((at, i) => timed(guard, works(at, i)).map((act) => [act.action, Math.ceil(at)]))
  assert.deepEqual(done, [["go_on", 11], ["finish", 16], ["stop", 18]])
})

test("an automation's run that only says there is nothing new is what it asked for, not a session that makes no progress", () => {
  const guard = createGuard()
  const run = (n) => ["message.user", "run.started", "run.ended"].flatMap((type) => guard.observe({ session: "s1", seq: n, at: new Date(n).toISOString(), type, actor: "engine", data: type === "run.ended" ? { outcome: "succeeded" } : { text: "Look." } }))
  assert.deepEqual(Array.from({ length: 9 }, (_, n) => run(n)).flat(), [])
})

test("past its brief's time, one that got nothing new for five minutes is asked; the same call again is nothing new", () => {
  const guard = createGuard()
  order(guard, { minutes: 8, most: 20 })
  assert.deepEqual(timed(guard, [...begun, ...works(6), ...empty(9)]).map((a) => a.action), ["go_on"])
  assert.deepEqual(timed(guard, [...empty(10.9)]), [])
  const [asked] = timed(guard, works(11.1, 6))
  assert.deepEqual([asked.action, asked.count, asked.on], ["finish", 8, false])
  assert.match(guardMessage(asked), /^ghost: your time for this \(8 min\) is over, and your last calls brought nothing new\. Start nothing new\./)
})

test("a file changed and a task closed are getting on too", () => {
  const guard = createGuard()
  order(guard, { minutes: 8, most: 20 })
  timed(guard, [...begun, [7, "diff.changed", { call: "e", files: ["a.md", "b.md"] }]])
  timed(guard, [[7.5, "task.done", { task: "t1", session: "s1" }]], "lead")
  const [on] = timed(guard, empty(9))
  assert.equal(on.action, "go_on")
  assert.equal(doneSoFar(on.done), "1 task closed, 2 files changed")
  assert.equal(doneSoFar({ tasks: 0, files: 1, results: 1 }), "1 file changed, 1 new result")
})

test("what an order took is told when it ran to its own end, not when it was cut, failed, moved or barely began", () => {
  const ran = (events, outcome = "succeeded", more = {}) => {
    const guard = createGuard()
    order(guard, { minutes: 8, most: 20, ...more })
    return timed(guard, [...begun, ...events, [14, "run.ended", { outcome }]]).filter((a) => a.type === "took")
  }
  const five = [1, 2, 3, 4, 5].flatMap((at) => works(at))
  assert.deepEqual(ran(five), [{ type: "took", job: "builder", lane: null, model: "local", minutes: 14 }])
  assert.equal(ran(five.slice(0, 8)).length, 0, "four calls")
  assert.equal(ran(five, "interrupted").length, 0)
  assert.equal(ran([...five, [6, "model.switched", { to: "chatgpt-main" }]]).length, 0)
  assert.equal(ran([...five, ...empty(11)]).length, 0, "asked to close for getting nowhere")
  assert.equal(ran([...five, ...works(10)], "succeeded", { most: 10 }).length, 1, "it needed at least that long")
  assert.equal(ran(five, "succeeded", { until: new Date(15 * 60_000).toISOString() }).length, 0, "the person's end may have cut it short")
})
