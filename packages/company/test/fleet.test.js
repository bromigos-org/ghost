// The /fleet view's data: which stop each ghost or builder is at on the track from ticket to live, the counts at
// each stop, one word for a blocked one, and what moved between two readings.
import assert from "node:assert/strict"
import { test } from "node:test"
import { blockedWord, fleetView, movesOf, STOPS, stopOfCard, stopOfStep } from "../src/index.js"

test("the track's seven stops, ticket to live", () => {
  assert.deepEqual(STOPS.map((stop) => stop.key), ["ticket", "writing", "pr", "review", "ci", "line", "live"])
})

test("a card's stop from the words of its state and who moves it next", () => {
  assert.equal(stopOfCard({ phrase: "Starting", mover: "ghost" }), "ticket")
  assert.equal(stopOfCard({ state: "Writing", mover: "ghost" }), "writing")
  assert.equal(stopOfCard({ state: "Fixing", mover: "ghost" }), "writing")
  assert.equal(stopOfCard({ state: "Opening the pull request", mover: "ghost" }), "pr")
  assert.equal(stopOfCard({ state: "Writing", mover: "reviewer" }), "review")
  assert.equal(stopOfCard({ state: "Checks running" }), "ci")
  assert.equal(stopOfCard({ state: "Merging" }), "line")
  assert.equal(stopOfCard({}), "ticket")
})

test("a work item's step folds onto the track: merged and pinned are still on their way to live", () => {
  assert.deepEqual(["filed", "started", "writing", "pr", "review", "ci", "line", "merged", "pinned", "live", "?"].map(stopOfStep),
    ["ticket", "ticket", "writing", "pr", "review", "ci", "line", "line", "line", "live", "ticket"])
})

test("one word for why it is blocked", () => {
  assert.equal(blockedWord("CI failed: test"), "CI")
  assert.equal(blockedWord("Merge line red: build"), "red")
  assert.equal(blockedWord("Merge line held"), "held")
  assert.equal(blockedWord("Taken out of the merge line: a conflict"), "dequeued")
  assert.equal(blockedWord("Stuck · no pull request"), "stuck")
  assert.equal(blockedWord("The builder asks a question"), "question")
  assert.equal(blockedWord("The builder failed"), "failed")
  assert.equal(blockedWord(""), null)
})

const view = { stages: [
  { key: "queued", count: 179 }, { key: "working", count: 7 }, { key: "review", count: 2 }, { key: "merge", count: 16 },
  { key: "pin", count: 3 }, { key: "roll", count: 1 }, { key: "publish", count: 23 }, { key: "check", count: 0 }, { key: "live", count: 4 },
] }
const tickets = { groups: [{ key: "now", cards: [
  { title: "Wire the planner", state: "Opening the pull request", mover: "ghost", ghost: "builder", route: "/c/acme/s/ses_1" },
  { title: "Verify the app", state: "Reviewing", mover: "reviewer", ghost: "verifier", route: "/c/acme/s/ses_2" },
  { title: "Restart tickets", state: "Queued", mover: "queue", route: "/c/acme/s/ses_3" },
  { title: "Fold steps", state: "Writing", mover: "ghost", ghost: "builder", route: "/c/acme/s/ses_4" },
] }] }
const work = [
  { key: "card:ACME-1", kind: "builder", title: "Messaging prototype (ACME-1)", status: { step: "ci", blocked: "CI failed: contract", waiting: false }, open: { route: "/c/acme/s/ses_9" } },
  { key: "card:ACME-2", kind: "ticket", title: "Fold steps", status: { step: "line", blocked: null, waiting: false, detail: "waiting, 2nd in line" }, open: { route: "/c/acme/s/ses_4" } },
]

test("the fleet: this session's own work first, then the ghosts moving now; the stops with their counts", () => {
  const fleet = fleetView({ view, tickets, work })
  assert.deepEqual(fleet.stops.map((stop) => [stop.key, stop.count]), [["ticket", 179], ["writing", 7], ["pr", 1], ["review", 2], ["ci", 1], ["line", 16], ["live", 4]])
  assert.deepEqual(fleet.ghosts.map((one) => [one.title, one.stop, one.waiting, one.blocked, one.mine]), [
    ["Messaging prototype", "ci", false, "CI", true],
    ["Fold steps", "line", true, null, true],
    ["Wire the planner", "pr", false, null, false],
    ["Verify the app", "review", true, null, false],
  ])
  assert.equal(fleet.ghosts[0].job, "builder")
  assert.equal(fleetView({ view, tickets, work, most: 3 }).ghosts.length, 3)
  assert.deepEqual(fleetView().ghosts, [])
  assert.ok(fleetView().stops.every((stop) => stop.count === null))
})

test("what moved between two readings: arrived, moved, went live, blocked, gone", () => {
  const before = { ghosts: [{ key: "a", stop: "pr" }, { key: "b", stop: "line" }, { key: "c", stop: "ci" }, { key: "d", stop: "writing" }, { key: "e", stop: "review" }] }
  const after = { ghosts: [{ key: "a", stop: "review" }, { key: "b", stop: "live" }, { key: "c", stop: "ci", blocked: "CI" }, { key: "e", stop: "review" }, { key: "f", stop: "ticket" }] }
  assert.deepEqual(movesOf(before, after), { a: "moved", b: "live", c: "blocked", d: "gone", f: "arrived" })
})

test("the same work once, by its session, never by its title; two cards with one title are two", () => {
  const twins = { groups: [{ key: "now", cards: [
    { title: "Same words", state: "Writing", mover: "ghost", route: "/c/acme/s/ses_a" },
    { title: "Same words", state: "Writing", mover: "ghost", route: "/c/acme/s/ses_b" },
    { title: "Other words", state: "Writing", mover: "ghost", route: "/c/acme/s/ses_4" },
  ] }] }
  const fleet = fleetView({ tickets: twins, work })
  assert.deepEqual(fleet.ghosts.map((one) => one.route), ["/c/acme/s/ses_9", "/c/acme/s/ses_4", "/c/acme/s/ses_a", "/c/acme/s/ses_b"])
  assert.equal(fleet.ghosts[0].title, "Messaging prototype")
})

test("cards with no address and one title are two ghosts; one session is one ghost; a bare key is no title", () => {
  const nameless = { groups: [{ key: "now", cards: [
    { title: "Same words", state: "Writing", mover: "ghost" },
    { title: "Same words", state: "Writing", mover: "ghost" },
  ] }] }
  const keys = fleetView({ tickets: nameless }).ghosts.map((one) => one.key)
  assert.equal(new Set(keys).size, 2)
  const both = [
    { key: "card:ACME-3", kind: "builder", title: "ACME-3", status: { step: "ci" }, open: { route: "/c/acme/s/ses_7" } },
    { key: "pr:acme/app#5", kind: "pr", title: "Pull request #5", status: { step: "ci" }, open: { route: "/c/acme/s/ses_7" } },
  ]
  const fleet = fleetView({ work: both })
  assert.equal(fleet.ghosts.length, 1)
  assert.equal(fleet.ghosts[0].title, null)
  assert.equal(fleet.stops.find((stop) => stop.key === "ci").count, 1)
})
