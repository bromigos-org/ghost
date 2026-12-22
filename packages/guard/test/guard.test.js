import assert from "node:assert/strict"
import { test } from "node:test"
import { claimsIn, createGuard, GUARD_DEFAULTS, guardMessage, guardSettings, runsChecks } from "../src/index.js"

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
