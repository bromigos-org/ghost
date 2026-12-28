import assert from "node:assert/strict"
import test from "node:test"
import { readTimes, sessionWork, timesOf } from "../../../packages/company/src/index.js"
import { answerEnd } from "../lib/rows.js"
import { ghostsNote } from "../lib/senders.js"
import { askOf, finished, markOfStop, pathOf, standing, stopsOf, stopsOfAll, trailsOf } from "../lib/trail.js"

const user = (id, at, metadata) => ({ id, type: "user", text: "words", metadata, time: { created: at } })
const answer = (id, content = [], finish = "stop") => ({ id, type: "assistant", agent: "lead", content, finish })
const call = (id) => ({ type: "tool", id, name: "delegate", state: { status: "completed", input: {}, content: [] } })
const filed = (n) => ({ type: "tool", id: `c${n}`, name: "ticket", time: { completed: n }, state: { status: "completed", input: { title: `Thing ${n}` }, content: [{ type: "text", text: `Filed ACME-${n} in Acme / Backlog: Thing ${n}` }] } })
const back = (id, child) => ({ id, type: "synthetic", description: "x", metadata: { source: "subagent", childID: child }, time: { created: 5 } })

test("a trail starts at the person's own message, also through the helpers in between", () => {
  const lead = [user("u1", 1), answer("a1", [call("k1")]), user("u2", 3), answer("a2"), back("s1", "ses_h"), answer("a3", [filed(7)], "tool-calls"), answer("a4")]
  const helper = [user("h1", 2, { ghostShift: { from: { kind: "ghost", name: "Lead" } } }), answer("h2", [filed(8)])]
  const sessions = new Map([["ses_lead", { messages: lead }], ["ses_h", { messages: helper, parentID: "ses_lead", call: "k1" }]])
  assert.deepEqual(askOf(sessions, "ses_lead", "a3"), { who: null, session: "ses_lead", message: "u1", at: 1 }, "the message that started the helper, not the last one said")
  assert.equal(askOf(sessions, "ses_h", "h2").message, "u1")
  const trails = trailsOf(sessions, "ses_lead", sessionWork([lead, helper]))
  assert.deepEqual(trails.map(({ under, ask, items }) => [under, ask.message, items.map((item) => item.card)]), [["a4", "u1", ["ACME-7"]], ["a1", "u1", ["ACME-8"]]])
  // No call kept, or a clock's or a monitor's word: nobody is named.
  assert.equal(askOf(new Map([...sessions, ["ses_h", { messages: helper, parentID: "ses_lead" }]]), "ses_lead", "a3"), null)
  const monitor = { id: "m1", type: "synthetic", ...ghostsNote("ses_lead", "x", { name: "Monitor · runs", monitor: "mon_1" }) }
  assert.equal(askOf(new Map([["ses_lead", { messages: [monitor, answer("a", [filed(1)])] }]]), "ses_lead", "a"), null)
  // A turn that goes on has no answer to stand under yet.
  assert.deepEqual(trailsOf(new Map([["ses_lead", { messages: lead.slice(0, 6) }]]), "ses_lead", sessionWork([lead.slice(0, 6)])), [])
})

test("a program that asked is named, and the person's word goes before a helper's note", () => {
  const program = { id: "p", type: "synthetic", metadata: { ghostShift: { from: { kind: "session", name: "Claude Code" }, said: "do it" } }, time: { created: 2 } }
  assert.equal(askOf(new Map([["s", { messages: [program, answer("a")] }]]), "s", "a").who, "Claude Code")
  assert.equal(askOf(new Map([["s", { messages: [user("u", 1), back("b", "ses_x"), answer("a")] }]]), "s", "a").message, "u")
})

const ask = { who: null, session: "s", message: "u", at: 1 }
const item = (step, more = {}, status = {}) => ({ kind: "ticket", card: "ACME-7", at: 2, pr: "acme/app#7", ghost: "builder", open: { url: "https://x/7", route: "/c/acme/s/ses_1" }, status: { step, label: step, detail: null, waiting: false, blocked: null, ...status }, ...more })
const drawn = (stops) => stops.map((stop) => `${markOfStop(stop)} ${[stop.label, stop.note].filter(Boolean).join(", ")}`)

test("each stop is what is recorded; what isn't known is a hollow end", () => {
  assert.deepEqual(drawn(stopsOf(item("filed"), ask)), ["● You asked", "● Filed", "○ Built, not picked up yet", "○ Lab", "○ Result, not in yet"])
  assert.deepEqual(drawn(stopsOf(item("writing"), null)), ["● Filed", "◉ Max is writing", "○ Lab", "○ Result, not in yet"])
  assert.deepEqual(drawn(stopsOf(item("ci", {}, { label: "CI", detail: "3 of 8 checks" }), ask)), ["● You asked", "● Filed", "● Max built it", "◉ CI, 3 of 8 checks", "○ Result, not in yet"])
  assert.deepEqual(drawn(stopsOf(item("pinned", { flow: "publish" }, { label: "merged", detail: "waiting for the next release" }), ask)).slice(3), ["◉ Merged, waiting for the next release", "○ Result, not in yet"], "a release that waits is not a lab that started")
  assert.deepEqual(drawn(stopsOf(item("pinned", { flow: "check" }, { label: "lab started", detail: "checking its Done-when" }), ask)).slice(3), ["● Lab started", "○ Result, checking its Done-when"])
  const live = stopsOf(item("live", { times: { prs: { "acme/app#7": { opened: 5 } }, lab: 8, live: 9 } }), ask)
  assert.deepEqual([drawn(live).at(-1), live.map((stop) => stop.at), finished(live)], ["● Live", [1, 2, 5, 8, 9], true])
  assert.deepEqual(drawn(stopsOf(item("live"), ask, { known: false })), ["● You asked", "● Filed", "○ Built", "○ Lab", "○ Result, not in yet"], "the store said nothing")
  assert.deepEqual(drawn(stopsOf(item("filed", {}, { blocked: "Waits for a yes" }), ask))[2], "! Not started")
  assert.deepEqual(drawn(stopsOf(item("pr", { ghost: "somebody" }), ask))[2], "● Built", "a ghost this ghost doesn't know has no name here")
  assert.deepEqual(drawn(stopsOf(item("review", { kind: "pr", card: null }), ask))[1], "● Change opened")
})

test("several things share one path with how many got to each stop", () => {
  const all = ["live", "review", "writing", "filed"].map((step) => stopsOf(item(step), ask))
  assert.deepEqual(drawn(stopsOfAll(all)), ["● You asked", "● 4 filed", "◐ 2 of 4 built, 1 on the way", "◐ 1 of 4 in the lab, 1 on the way", "◐ 1 of 4 live, 3 not in yet"])
  assert.ok(finished(stopsOfAll([all[0], all[0]])))
  assert.match(drawn(stopsOfAll([all[1], stopsOf(item("ci", {}, { blocked: "CI failed" }), ask)]))[3], /^! Lab, 1 blocked$/)
})

test("the path fits the width: whole to where the work stands, dotted after it", () => {
  const { cell, cells } = pathOf(stopsOf(item("writing"), ask), 70)
  assert.equal(cell, 14)
  assert.deepEqual(cells.map(({ line }) => line[0] ?? ""), ["━", "━", "┄", "┄", ""])
  assert.ok(cells.every(({ line }) => line.length <= 13))
  assert.deepEqual(pathOf(stopsOfAll([stopsOf(item("live"), ask), stopsOf(item("ci"), ask)]), 65).cells.map(({ label }) => label), ["You asked", "2 filed", "2 of 2 built", "1 in the lab", "1 of 2 live"])
  assert.deepEqual(standing(stopsOf(item("filed"), ask)), { label: "Filed", note: "not picked up yet", at: 2 })
  assert.equal(standing(stopsOf(item("review", {}, { label: "in review", detail: "In review" }), ask)).note, null)
})

test("the times are the events' own; a step back in the lab starts again", () => {
  const event = (seq, type, payload, minute) => ({ seq, type, payload, occurred_at: new Date(minute * 60_000).toISOString() })
  const first = timesOf([event(1, "attempt.started", { mode: "review" }, 1), event(2, "attempt.started", { mode: "new" }, 2), event(3, "pr.opened", { display: "acme/app#7" }, 3), event(4, "state.changed", { flow_step: "check" }, 4)])
  assert.deepEqual(first, { seq: 4, started: 120_000, prs: { "acme/app#7": { opened: 180_000 } }, lab: 240_000, live: null })
  const again = timesOf([event(4, "state.changed", { flow_step: "live" }, 9), event(5, "state.changed", { flow_step: "review" }, 5), event(6, "state.changed", { flow_step: "live" }, 6)], first)
  assert.deepEqual([again.lab, again.live, again.started], [360_000, 360_000, 120_000])
  assert.equal(first.seq, 4)
})

test("a session's events are read on from where the last reading stopped, and a store that is away keeps what was known", async () => {
  const asked = []
  let next = 2
  let away = false
  const get = async (route) => {
    asked.push(route)
    if (away) throw new Error("away")
    const seq = next++
    return { events: [{ seq, type: "pr.opened", payload: { display: `acme/app#${seq}` }, occurred_at: "2026-12-01T00:00:00Z" }], next: seq === 2 ? 2 : null }
  }
  const seen = new Map()
  const read = (lastSeq) => readTimes({ get, company: "acme", session: "ses_1", lastSeq, seen })
  assert.deepEqual(Object.keys((await read(3)).prs), ["acme/app#2", "acme/app#3"])
  assert.deepEqual(asked, ["/v1/t/acme/sessions/ses_1/events?after=0&limit=500", "/v1/t/acme/sessions/ses_1/events?after=2&limit=500"])
  await read(3)
  assert.equal(asked.length, 2, "nothing new: not asked")
  away = true
  assert.equal(Object.keys((await read(9)).prs).length, 2)
})

test("the row that ends an answer is found by the answer's message", () => {
  const node = (children = [], more = {}) => {
    const made = { ...more, getChildren: () => children }
    for (const child of children) child.parent = made
    return made
  }
  const text = (words) => node([], { plainText: words })
  const end = node([node([text("Lead · gpt-6 · 24s")])])
  const root = node([node([text("Lead · gpt-6 · 9s")], { id: "msg_0" }), node([text("Filed 1 ticket")], { id: "msg_1" }), node([text("Done.")], { id: "session-part:msg_1:text:0" }), end])
  assert.equal(answerEnd(root, { id: "msg_1", agent: "lead" }), end)
  assert.equal(answerEnd(root, { id: "msg_9", agent: "lead" }), null)
})
