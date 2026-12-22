// Next Turn's data: each pool's next runs in 3-minute beats up to NOW, last beat's misses below it, and the fleet-wide
// events (GitHub's allowance coming back, an account resetting) with what each lets happen.
import assert from "node:assert/strict"
import { test } from "node:test"
import { allowanceBack, BEAT_MS, boardFor, fleetEvents, nextTurn } from "../src/index.js"

const NOW = Date.parse("2026-12-21T21:15:00Z") // 13:15 Pacific
const at = (minutes) => new Date(NOW + minutes * 60_000).toISOString()
const job = (title, lane, next, strip = []) => ({ id: title, title, enabled: true, where: { lane }, next: next.map(at), strip })
const BOARD = { jobs: [
  job("build", "agents", [6, 18, 33]),
  job("smoke", "amd64", [6, 18, 39]),
  job("lint", "agents", [27]),
  job("verify", "agents", [9], [{ at: at(-2), outcome: "missed" }]),
  { ...job("paused", "agents", [3]), enabled: false },
  job("tidy", null, [12]),
] }
const HELD = [
  { section: "now", mover: "queue", waits_for: "Not started · GitHub's allowance is nearly gone (1649 of 5750 left), and it is kept for the runs already going; it returns at 21:51 UTC, and the next tick plans", count: 5 },
  { section: "now", mover: "queue", waits_for: "Waiting: GitHub's allowance is nearly gone (1649 of 5750 left), and it is kept for the runs already going; it returns at 21:51 UTC, and the next tick plans this", count: 11 },
  { section: "now", mover: "queue", waits_for: "Queued: starts when a ghost is free", count: 156 },
]

test("GitHub's allowance comes back at the time the waiting cards say, today or tomorrow", () => {
  assert.equal(allowanceBack(HELD[0].waits_for, NOW), Date.parse("2026-12-21T21:51:00Z"))
  assert.equal(allowanceBack("it returns at 03:10 UTC", NOW), Date.parse("2026-12-22T03:10:00Z"))
  assert.equal(allowanceBack("Queued", NOW), null)
})

test("fleet-wide events: the allowance with every card waiting on it, and an account that is out coming back", () => {
  const writers = [
    { label: "Claude 1", health: "blocked", resetsAt: at(30) },
    { label: "Claude 4", health: "healthy", resetsAt: at(20) },
    { label: "Claude 3", health: "blocked", resetsAt: at(600) },
  ]
  const events = fleetEvents({ held: HELD, writers, now: NOW, until: NOW + 45 * 60_000 })
  assert.deepEqual(events.map((one) => [one.label, one.effect, (one.at - NOW) / 60_000]), [["Claude 1 resets", "a writer is back", 30], ["GitHub API back", "16 cards can retry", 36]])
})

test("the rows: newest at the top, NOW, and one beat below it; each pool's runs in its own lane; paused jobs left out", () => {
  const turn = nextTurn({ board: BOARD, view: { writers: [], stages: [{ key: "merge", count: 16 }, { key: "publish", count: 23 }, { key: "queued", count: 179 }] }, held: HELD, now: NOW })
  assert.deepEqual(turn.lanes.map((lane) => lane.key), ["agents", "amd64", "the lab"])
  assert.equal(turn.rows.length, 16)
  assert.equal(turn.rows.at(-2).now, true)
  assert.equal(turn.rows.at(-2).at, NOW)
  const find = (minutes) => turn.rows.find((row) => row.at === NOW + minutes * 60_000)
  assert.deepEqual(find(6).items.agents.map((item) => item.title), ["build"])
  assert.equal(find(6).parallel, true, "two pools start together")
  assert.equal(find(3).items.agents.length, 0, "paused")
  assert.deepEqual(find(12).items["the lab"].map((item) => item.title), ["tidy"])
  assert.deepEqual(turn.rows.at(-1).items.agents, [{ title: "verify", state: "missed" }])
  assert.deepEqual(find(36).events.map((one) => one.label), ["GitHub API back"])
  assert.deepEqual(turn.held, { merge: 16, publish: 23 })
  assert.equal(BEAT_MS, 180_000)
})

test("no board yet: no lanes, still the clock's rows and events", () => {
  const turn = nextTurn({ board: null, view: null, held: HELD, now: NOW })
  assert.deepEqual(turn.lanes, [])
  assert.ok(turn.rows.some((row) => row.events.length))
})

test("each return time is its own event with its own cards; an event keeps its own minute; a job with no title shows none", () => {
  const held = [
    { section: "now", mover: "queue", waits_for: "Waiting: GitHub's allowance ... it returns at 21:40 UTC, and", count: 3 },
    { section: "now", mover: "queue", waits_for: "Waiting: GitHub's allowance ... it returns at 21:53 UTC, and", count: 4 },
  ]
  const events = fleetEvents({ held, writers: [], now: NOW, until: NOW + 45 * 60_000 })
  assert.deepEqual(events.map((one) => [new Date(one.at).toISOString().slice(11, 16), one.effect]), [["21:40", "3 cards can retry"], ["21:53", "4 cards can retry"]])
  const turn = nextTurn({ board: { jobs: [{ id: "job-7f3a", enabled: true, where: { lane: "agents" }, next: [at(6)] }] }, now: NOW })
  assert.deepEqual(turn.rows.find((row) => row.at === NOW + 6 * 60_000).items.agents, [{ title: "a scheduled job", state: "scheduled" }])
})

test("whose board: shown for the account the feed shows; read again for another; nothing until the feed knows or when refused", () => {
  const read = { store: "https://s", company: "acme", who: "#a" }
  assert.equal(boardFor({ state: "ok", store: "https://s", company: "acme", who: "#a" }, read), "show")
  assert.equal(boardFor({ state: "ok", store: "https://s", company: "acme", who: "#b" }, read), "again")
  assert.equal(boardFor({ state: "ok", store: "https://s", company: "other", who: "#a" }, read), "again")
  assert.equal(boardFor({ state: "loading", store: "https://s", company: "acme", who: null }, read), "wait")
  assert.equal(boardFor({ state: "unavailable", code: "signed_out", store: "https://s", company: "acme", who: "#a" }, read), "wait")
  assert.equal(boardFor({ state: "unavailable", code: "unreachable", store: "https://s", company: "acme", who: "#a" }, read), "show")
  assert.equal(boardFor({ state: "ok", store: "https://s", company: "acme", who: "#a" }, null), "again")
})
