import { test } from "node:test"
import assert from "node:assert/strict"
import { claimsIn, counted, countedShort, crewLines, crewWords, distinguish, headingOf, STAYS, taskOf } from "../lib/crew.js"
import { createNames } from "../lib/names.js"

const now = Date.parse("2026-01-01T12:00:00Z")
let ids = 0
const helper = (short, state, { task = "Fix the export", ago = 0, taken = false, ...more } = {}) => ({ id: `ses_${ids++}`, job: "scout", short, state, topic: null, ended: ["working", "waiting"].includes(state) ? null : now - ago, taken, task: task && { key: task.toLowerCase(), title: task }, ...more })
const drawn = (helpers, options = {}) => crewLines(helpers, { now, ...options }).map((line) => (line.kind === "helper" ? `${line.helper.short}${line.times ? ` ${line.times}` : ""}` : `${line.kind}: ${[line.title, line.words].filter(Boolean).join(", ")}`))
const OLD = STAYS + 1000

test("40 retired Scouts leave nine distinct crew and footer names, even after restart", () => {
  let time = now
  const events = []
  const restart = () => createNames({ now: () => time, eventsOf: (id) => events.filter((event) => event.session === id) })
  let names = restart()
  const emit = (session, type, data) => {
    const event = { session, type, at: new Date(time).toISOString(), data }
    events.push(event)
    names.seen(event)
  }
  const rows = []
  function start() {
    const id = `ses_${rows.length}_same`
    const name = names.next("lead", "scout")
    names.created("lead", name, id)
    emit("lead", "job.delegated", { child: id, job: "scout", name })
    const short = `Scout · ${name}`
    rows.push({ session: { id }, status: "running", who: { character: name, name: short, short } })
    return id
  }
  for (let i = 0; i < 40; i++) {
    const id = start()
    assert.equal(rows.at(-1).who.character, "Skye")
    emit(id, "run.ended", { outcome: "succeeded" })
    rows.at(-1).status = "idle"
    time += STAYS
  }
  names = restart()
  for (let i = 0; i < 9; i++) start()
  const shown = distinguish(structuredClone(rows))
  const footer = shown.slice(40).map(({ who }) => who.character)
  assert.equal(new Set(footer).size, 9)
  assert.ok(footer.every((name) => /^[A-Za-z]+$/.test(name)))
  const helpers = shown.map(({ session, status, who }) => helper(who.short, status === "running" ? "working" : "done", { id: session.id, task: null, ago: OLD }))
  const lines = crewLines(helpers, { now, open: new Set([""]) }).filter((line) => line.helper)
  assert.deepEqual(lines.slice(0, 9).map(({ helper }) => helper.short), footer.map((name) => `Scout · ${name}`))
  assert.deepEqual(lines.slice(9).map(({ helper }) => helper.id), rows.slice(0, 40).map(({ session }) => session.id))
  assert.equal(new Set(lines.map(({ helper }) => helper.short)).size, 49)
  rows[0].status = "running"
  const resumed = distinguish(rows)
  assert.notEqual(resumed[0].who.character, resumed[40].who.character)
})

test("recent jobs, untaken failures and continuations keep their names", () => {
  let time = now
  const names = createNames({ now: () => time })
  const next = () => names.next("lead", "scout")
  const end = (session, outcome) => names.seen({ session, type: "run.ended", data: { outcome }, at: new Date(time).toISOString() })
  names.created("lead", next(), "first")
  end("first", "failed")
  time += OLD
  assert.equal(next(), "Finn")
  names.created("lead", "Finn", "second")
  end("second", "succeeded")
  names.seen({ session: "lead", type: "message.assistant", at: new Date(time).toISOString() })
  assert.equal(next(), "Skye")
  names.created("lead", "Skye", "third")
  assert.equal(next(), "Mae")
  names.seen({ session: "lead", type: "job.continued", data: { child: "first", name: "Skye" } })
  end("third", "succeeded")
  time += OLD
  assert.equal(next(), "Finn")
})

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

test("history keeps every session addressable even without topics or tasks", () => {
  const crew = Array.from({ length: 9 }, () => helper("Skye", "done", { task: null, ago: OLD })).concat(helper("Finn", "done", { task: null, ago: OLD, topic: "Review logs" }))
  assert.deepEqual(drawn(crew), ["over: 10 finished"])
  assert.deepEqual(crewLines(crew, { now, open: new Set(["over"]) }).slice(1).map(({ helper }) => helper.id), crew.map(({ id }) => id))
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
