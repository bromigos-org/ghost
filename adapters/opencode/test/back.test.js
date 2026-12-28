import assert from "node:assert/strict"
import test from "node:test"
import { changesOf, fresh, lookOf, needsOf, remember, span } from "../lib/back.js"
import { ghostsNote } from "../lib/senders.js"

const M = 60_000
const from = 100 * M
const to = 300 * M
const item = (key, step, more = {}, status = {}) => ({ kind: "ticket", key, card: key, title: `Thing ${key}`, at: 1, ghost: "builder", open: { route: `/c/acme/s/${key}` }, status: { step, label: step, detail: null, blocked: null, ...status }, ...more })
const told = (id, at, name, said, kind = "session") => ({ id, type: "synthetic", time: { created: at }, metadata: { ghostShift: { from: { kind, name }, said } } })
const answer = (id, completed, text, finish = "stop") => ({ id, type: "assistant", finish, time: { created: completed - 1, completed }, content: [{ type: "text", text }] })
const drawn = ({ lines }) => lines.map(({ who, title, words }) => [who, title, words].filter(Boolean).join(" | "))

test("work that stands elsewhere than at the last look is a line, work that stands where it stood is none", () => {
  const before = lookOf(from, { items: [item("a", "review"), item("b", "writing"), item("c", "ci"), item("d", "filed")] })
  const now = [item("a", "live", { times: { live: 200 * M } }), item("b", "writing"), item("c", "ci", {}, { blocked: "CI failed: lint" }), item("d", "started")]
  const found = changesOf({ from, to, look: before, items: now })
  assert.deepEqual(drawn(found), ["Blocked | Thing c | CI failed: lint", "Max | Thing d | Max started", "Lab | Thing a | Live"])
  assert.deepEqual(found.lines.map(({ at, key }) => [key, at]), [["c", null], ["d", null], ["a", 200 * M]], "a time only where a record has one, never an earlier step's")
})

test("without a last look only what a record dates in between counts, and filing alone doesn't", () => {
  const at = (minute) => ({ prs: { "acme/app#1": { opened: minute * M } } })
  const pr = { pr: "acme/app#1" }
  assert.deepEqual(drawn(changesOf({ from, to, items: [item("a", "review", { ...pr, times: at(200) }), item("b", "review", { ...pr, times: at(50) }), item("c", "filed", { at: 200 * M })] })).length, 1)
})

test("helpers that ended are one line a task, a program's messages one line each program, the Lead's last word stands first", () => {
  const helper = (id, state, ended, task) => ({ id, short: "Scout · Finn", topic: "Pictures", state, ended, task: task && { key: task, title: task } })
  const messages = [
    answer("a0", 50 * M, "Old."), told("p0", 60 * M, "Claude Code", "before"), told("p1", 150 * M, "Claude Code", "One\nmore"), told("p2", 160 * M, "Claude Code", "Two"),
    { id: "n", type: "synthetic", time: { created: 170 * M }, ...ghostsNote("s", "x", { name: "Scout · Finn", session: "ses_1", end: "overtime" }) },
    answer("a1", 180 * M, "I look.", "tool-calls"), answer("a2", 190 * M, "**The fix is in v1.2 and works.** Nothing else moved."), { id: "u", type: "user", text: "ok", time: { created: 310 * M } }, answer("a3", 320 * M, "Later."),
  ]
  const helpers = [helper("h1", "done", 120 * M, "Lost runs"), helper("h2", "out of time", 140 * M, "Lost runs"), helper("h3", "done", 130 * M, "Talk"), helper("h4", "working", 0, "Talk"), helper("h5", "done", 90 * M, "Talk")]
  const found = changesOf({ from, to, messages, helpers, session: "s" })
  assert.deepEqual(drawn(found), ["Finn | Talk | 1 finished", "Crew | Lost runs | 1 finished, 1 stopped early", "Claude Code | Two | 2 messages"])
  assert.deepEqual(found.answer, { text: "The fix is in v1.2 and works.", at: 190 * M, open: { ask: { session: "s", message: "a2" } } })
  assert.deepEqual(found.lines[0].open, { session: "h3" })
})

test("nothing changed and nothing new for the person: nothing to come back to", () => {
  const groups = [{ key: "waiting", movers: [{ mover: "founder", cards: [{ title: "Approve the price page", state: "a decision", route: "/c/acme/s/1", url: null, since: null }] }, { mover: "vector", cards: [{ title: "Other" }] }] }]
  const needs = needsOf(groups)
  assert.deepEqual(needs, [{ key: "/c/acme/s/1", title: "Approve the price page", words: "a decision", at: null, open: { url: null, route: "/c/acme/s/1" } }])
  const none = changesOf({ from, to })
  assert.equal(fresh(none, needs, lookOf(from, { needs })), false, "seen before")
  assert.equal(fresh(none, needs, lookOf(from)), true)
  assert.equal(fresh(none, [], null), false)
  assert.equal(fresh({ ...none, answer: { text: "x" } }, [], null), true)
})

test("a look is remembered by session, the newest; a reading that failed keeps what was known", () => {
  let looks = remember({}, "a", lookOf(1, { items: [item("x", "ci")], needs: [{ key: "n" }] }))
  looks = remember(looks, "a", lookOf(2), { work: false, needs: false })
  assert.deepEqual(looks.a, { at: 2, work: { x: "ci" }, needs: ["n"] })
  for (let i = 0; i < 70; i++) looks = remember(looks, `s${i}`, lookOf(10 + i))
  assert.equal(Object.keys(looks).length, 60)
  assert.ok(looks.s69 && !looks.a)
})

test("how long it was, in words", () => {
  assert.deepEqual([20_000, 60 * M, 180 * M, 72 * 60 * M].map(span), ["1 minute", "60 minutes", "3 hours", "3 days"])
})
