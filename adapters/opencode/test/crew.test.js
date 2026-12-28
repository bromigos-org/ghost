import { test } from "node:test"
import assert from "node:assert/strict"
import { claimsIn, counted, countedShort, crewLines, crewWords, headingOf, STAYS, taskOf } from "../lib/crew.js"

const now = Date.parse("2026-01-01T12:00:00Z")
let ids = 0
const helper = (short, state, { task = "Fix the export", ago = 0, taken = false, ...more } = {}) => ({ id: `ses_${ids++}`, job: "scout", short, state, topic: null, ended: ["working", "waiting"].includes(state) ? null : now - ago, taken, task: task && { key: task.toLowerCase(), title: task }, ...more })
const drawn = (helpers, options = {}) => crewLines(helpers, { now, ...options }).map((line) => (line.kind === "helper" ? `${line.helper.short}${line.times ? ` ${line.times}` : ""}` : `${line.kind}: ${[line.title, line.words].filter(Boolean).join(", ")}`))
const OLD = STAYS + 1000

test("who works or waits is always shown, a finished one goes to one line after two minutes", () => {
  const crew = [helper("Finn", "done", { ago: OLD }), helper("Skye", "working"), helper("Nora", "waiting"), helper("Max", "done", { ago: STAYS - 1000 })]
  assert.deepEqual(drawn(crew), ["task: Fix the export", "Skye", "Nora", "Max", "more: 1 finished"])
  assert.deepEqual(drawn(crew, { room: 0 }), drawn(crew), "no room is no reason to hide them")
  assert.deepEqual(drawn(crew, { open: new Set(["fix the export"]) }).at(-1), "Finn")
})

test("one that failed or was stopped early stays until the Lead has its result, however long that takes", () => {
  for (const state of ["failed", "stopped", "out of time", "got nowhere"]) {
    assert.deepEqual(drawn([helper("Finn", state, { ago: 60 * OLD })]), ["task: Fix the export", "Finn"], state)
    assert.deepEqual(drawn([helper("Finn", state, { ago: OLD, taken: true })]), ["task: Fix the export, 1 stopped early"], state)
  }
})

test("tasks with someone at work come first, those that are over fold, and give way before anything below them", () => {
  const crew = [helper("Finn", "done", { task: "Old one", ago: 9 * OLD }), helper("Ian", "done", { task: "Newer one", ago: 2 * OLD }), helper("Skye", "working", { task: "Now" }), helper("Nate", "working", { task: null })]
  assert.deepEqual(drawn(crew), ["task: Now", "Skye", "task: Other", "Nate", "task: Newer one, 1 finished", "task: Old one, 1 finished"])
  assert.deepEqual(drawn(crew, { room: 5 }), ["task: Now", "Skye", "task: Other", "Nate", "over: 2 finished"])
  assert.deepEqual(drawn(crew, { room: 5, open: new Set(["over"]) }).slice(4), ["over: 2 finished", "task: Newer one, 1 finished", "task: Old one, 1 finished"])
  assert.deepEqual(drawn(crew, { by: "job", jobName: () => "Scout" }), ["task: Scout", "Skye", "Nate", "more: 2 finished"])
})

test("the same helper several times is one line, and a crew without tasks has no headings", () => {
  const crew = Array.from({ length: 9 }, () => helper("Skye", "done", { task: null, ago: OLD })).concat(helper("Finn", "done", { task: null, ago: OLD, topic: "Review logs" }))
  assert.deepEqual(drawn(crew), ["over: 10 finished"])
  assert.deepEqual(drawn(crew, { open: new Set(["over"]) }), ["over: 10 finished", "Skye 9", "Finn"])
})

test("the counts say what matters, also in less room", () => {
  const crew = [helper("A", "done"), helper("B", "done"), helper("C", "failed"), helper("D", "working"), helper("E", "waiting")]
  assert.equal(crewWords(crew), "1 working, 1 waiting, 5 in all")
  assert.equal(crewWords(crew, true), "1 working, 1 waiting")
  assert.equal(crewWords([]), "no hand-offs yet")
  assert.equal(counted(crew.slice(0, 3)), "2 finished · 1 stopped early")
  assert.deepEqual(countedShort(crew.slice(0, 3)), ["2 done, 1 stopped", "3 · 1 stopped"])
  assert.deepEqual(countedShort(crew.slice(2, 3)), ["1 stopped"])
})

test("a helper's task: the Lead's words, else the task it took, else the request it started from", () => {
  const requests = [{ id: "m1", at: 10, text: "Hi, please look at the runs of `x.js`. Why do runs wait so long?" }, { id: "m2", at: 30, text: "ok" }]
  const claims = claimsIn([{ type: "task.claimed", data: { session: "ses_b", title: "Mend the queue" } }, { type: "task.claimed", data: {} }])
  assert.deepEqual(taskOf({ id: "ses_a", created: 20, task: "Lost work runs" }, { claims, requests }), { key: "lost work runs", title: "Lost work runs" })
  assert.equal(taskOf({ id: "ses_b", created: 20 }, { claims, requests }).title, "Mend the queue")
  assert.equal(taskOf({ id: "ses_c", created: 20 }, { claims, requests }).key, "request:m1")
  assert.equal(taskOf({ id: "ses_c", created: 5 }, { claims, requests }), null, "nothing was asked before it")
  assert.equal(taskOf({ id: "ses_c", created: 40 }, { claims, requests }), null, "a yes is no task")
})

test("a heading is the first sentence that says something, in whole words, without codes", () => {
  assert.equal(headingOf("Great, thanks!\n19 stuck tickets need a look, from ses_abcdef123 on."), "19 stuck tickets need a look…")
  assert.equal(headingOf("Then settle the five, please."), "Settle the five")
  assert.equal(headingOf("yes"), null)
  assert.equal(headingOf(undefined), null)
  assert.doesNotMatch(headingOf("Count the runs of page:acme/pg_abc12345 by day"), /pg_/)
})
