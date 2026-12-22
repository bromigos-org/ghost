// Hold Board's data: which gate holds each open card, each gate's gauge from the store, and what frees it.
import assert from "node:assert/strict"
import { test } from "node:test"
import { gateOf, holdBoard, machineKind, plainWords, readHolds } from "../src/index.js"

const NOW = Date.parse("2026-12-21T21:15:00Z")
const ALLOWANCE = "Waiting: GitHub's allowance is nearly gone (1,649 of 5,750 left), and it is kept for the runs already going; it returns at 21:51 UTC, and the next tick plans this"
const row = (section, mover, waits_for, count, company = "acme") => ({ company, section, mover, waits_for, count })
const COMMAND = {
  counts: { needs_you: 2 },
  held_counts: [
    row("others", "vector", "Lead · sorting this out", 193),
    row("others", "builder", "A builder takes it: work on the engine or the lab", 188),
    row("now", "queue", "Queued: starts when a ghost is free", 156),
    row("now", "queue", ALLOWANCE, 11),
    row("now", "queue", "Not started · GitHub's allowance is nearly gone (1,649 of 5,750 left); it returns at 21:51 UTC", 5),
    row("now", "queue", "Waiting: the size check is reading it before its first start.", 3),
    row("now", "queue", "Waiting: master is red (lab/running): a change on it could not pass", 1),
    row("now", "ghost", "A ghost is on it", 7),
    row("now", "schedule", "Running now", 3),
    row("now", "schedule", "Failed once: it runs again by itself", 1),
    row("now", "reviewer", "Waits for the reviewer", 1),
    row("not_yet", "ticket", "Waits for ACME-540 to be done", 1),
    row("others", "doctor", "Keeps failing: the shift doctor finds the cause and files the fix", 2),
    row("others", "vector", "Lead · sorting this out", 40, "other-co"),
  ],
}
const STATS = {
  flow: { middle: { review: { count: 2 }, merge: { count: 16 } } },
  fleet: {
    state: "ok",
    by_company: [{ company: "acme", slots: { in_use: 6, capacity: 6 }, runners: [
      { set: "lane", label: "agents", running: 4, queued: 3, max: 4 },
      { set: "amd64", label: "agents-amd64", running: 1, queued: 0, max: null },
    ] }],
  },
}
const LINE = { state: "ok", repos: [{ counts: { testing: 2, waiting: 5, runs_waiting: 1, runs_running: 2 }, entries: [{ verdict: "green" }, { verdict: "pending" }] }] }
const gate = (board, key) => board.gates.find((one) => one.key === key)

test("each open card's gate: by its words first (GitHub, the merge line), then by who moves it", () => {
  assert.equal(gateOf(row("now", "queue", ALLOWANCE, 1)), "github")
  assert.equal(gateOf(row("now", "queue", "Waiting: master is red", 1)), "line")
  assert.equal(gateOf(row("now", "queue", "Queued: starts when a ghost is free", 1)), "slots")
  assert.equal(gateOf(row("now", "queue", "Workflow finished · awaiting next plan", 1)), "engine")
  assert.equal(gateOf(row("others", "vector", "Lead · decides", 1)), "lead")
  assert.equal(gateOf(row("others", "builder", "Waits for the coordinator", 1)), "builders")
  assert.equal(gateOf(row("not_yet", "ticket", "Waits for its parts", 1)), "parts")
  assert.equal(gateOf(row("now", "schedule", "Failed once: it runs again by itself", 1)), "doctor")
  assert.equal(gateOf(row("now", "ghost", "A ghost is on it", 1)), null, "moving work holds nothing")
  assert.equal(gateOf(row("now", "schedule", "Running now", 1)), null)
  assert.equal(gateOf(row("not_yet", "nobody", "Parked until its parts land", 1)), "engine", "parked with nobody to move it is held")
  assert.equal(gateOf(row("now", "queue", "Work on this is outside the lab, with the founders' own agents: no pull request yet.", 1)), null)
})

test("the board: each gate's cards, gauge and what frees it; the one holding most is the headline", () => {
  const board = holdBoard({ command: COMMAND, stats: STATS, line: LINE, company: "acme", now: NOW })
  assert.equal(board.top.key, "lead")
  assert.equal(gate(board, "lead").cards, 193, "another company's cards are not this one's")
  const github = gate(board, "github")
  assert.deepEqual([github.state, github.cards, github.gauge.used, github.gauge.of], ["hold", 16, 1649, 5750])
  assert.equal(github.frees.at, Date.parse("2026-12-21T21:51:00Z"))
  assert.equal(github.why, "Waiting: GitHub's allowance is nearly gone")
  const slots = gate(board, "slots")
  assert.deepEqual([slots.state, slots.cards, slots.gauge.words], ["hold", 156, "6 of 6 started"])
  const runners = gate(board, "runners")
  assert.equal(runners.cards, 4, "3 queued on the pools and 1 on the merge line's commits")
  assert.equal(runners.gauge.words, "agents 4 running of 4")
  assert.deepEqual(runners.pools.map((pool) => pool.max), [4, null], "a pool whose size isn't known has none")
  const line = gate(board, "line")
  assert.deepEqual([line.cards, line.gauge.words, line.why], [5, "2 testing · 5 waiting", "Waiting: master is red (lab/running): a change on it could not pass"], "the larger of the cards and the line's waiting, never both")
  assert.equal(line.frees.words, "when the branch is green", "cards that say the branch is red")
  assert.equal(gate(board, "review").cards, 2, "the flow's middle when it counts more than the cards")
  assert.equal(gate(board, "engine").cards, 3)
  assert.equal(gate(board, "parts").why, "Waits for another ticket to be done", "no ticket key on screen")
  assert.equal(plainWords("Waits for engine#243 to land"), "Waits for a pull request in engine to land", "a pull request without its owner: no number on screen")
  assert.equal(gate(board, "doctor").cards, 3)
  assert.equal(gate(board, "you").cards, 2)
  assert.equal(board.moving, 10)
  assert.equal(board.held, 193 + 188 + 156 + 16 + 3 + 1 + 1 + 1 + 2 + 1 + 2)
})

test("free slots and a queue that doesn't start: it says the starts wait for GitHub's allowance", () => {
  const stats = { ...STATS, fleet: { state: "ok", by_company: [{ company: "acme", slots: { in_use: 12, capacity: 24 }, runners: [] }] } }
  const slots = gate(holdBoard({ command: COMMAND, stats, line: LINE, company: "acme", now: NOW }), "slots")
  assert.equal(slots.why, "12 slots free: starts wait for GitHub's allowance")
  assert.equal(slots.frees.at, Date.parse("2026-12-21T21:51:00Z"))
  const board = holdBoard({ command: COMMAND, stats, line: LINE, company: "acme", now: NOW })
  assert.deepEqual(board.cause, { key: "github", words: "GitHub's hourly limit is holding starts: 12 slots free, 156 queued", at: Date.parse("2026-12-21T21:51:00Z") })
})

test("no role the reader doesn't see: the store's 'the coordinator' reads as a ghost's question waiting", () => {
  const command = { held_counts: [row("others", "builder", "Waits for the coordinator to answer a ghost's question", 10), row("others", "builder", "Waits for the coordinator, who leads the builders", 2)] }
  const builders = gate(holdBoard({ command, stats: STATS, line: LINE, company: "acme", now: NOW }), "builders")
  assert.deepEqual(builders.reasons, [{ words: "Waits for an answer to a ghost's question", count: 12 }])
  assert.equal(builders.hint, "Work waiting for a builder")
  assert.equal(holdBoard({ command, stats: STATS, line: LINE, company: "acme", now: NOW }).cause, null, "no cause it can't name")
})

test("a pool running more than its listed size has no known size: no rail from it", () => {
  const stats = { fleet: { state: "ok", by_company: [{ company: "acme", slots: { in_use: 1, capacity: 2 }, runners: [{ label: "agents", running: 6, queued: 1, max: 2 }] }] } }
  const runners = gate(holdBoard({ command: COMMAND, stats, line: null, company: "acme", now: NOW }), "runners")
  assert.deepEqual(runners.pools, [{ label: "agents", running: 6, queued: 1, max: null }])
  assert.equal(runners.gauge, null)
})

test("not read stays not read, even with cards waiting on it", () => {
  const board = holdBoard({ command: COMMAND, stats: { fleet: { state: "ok", by_company: [] } }, line: LINE, company: "acme", now: NOW })
  assert.equal(gate(board, "slots").state, "unknown")
  assert.equal(gate(board, "runners").state, "unknown")
})

test("an older store's cards, counted the same way; a fleet row for another company only is unknown here", () => {
  const command = { counts: {}, others: [{ company: "acme", mover: "vector", waits_for: "Lead · decides" }, { company: "acme", mover: "vector", waits_for: "Lead · decides" }] }
  const stats = { fleet: { state: "ok", by_company: [{ company: "other-co", slots: { in_use: 1, capacity: 2 }, runners: [] }] } }
  const board = holdBoard({ command, stats, line: null, company: "acme", now: NOW })
  assert.deepEqual([gate(board, "lead").state, gate(board, "lead").cards], ["hold", 2])
  assert.equal(gate(board, "slots").state, "unknown")
  assert.equal(gate(board, "runners").state, "unknown")
})

test("an answer with no cards in it, and a flow with no merge count: not read, not GO", () => {
  const board = holdBoard({ command: { counts: {} }, stats: { flow: { middle: {} }, fleet: STATS.fleet }, line: { state: "unavailable" }, company: "acme", now: NOW })
  for (const key of ["github", "slots", "lead", "builders", "engine", "parts", "doctor", "review", "you", "line"]) assert.equal(gate(board, key).state, "unknown", key)
  assert.equal(gate(board, "runners").state, "hold", "the fleet row is still read")
  assert.deepEqual([board.held, board.moving], [null, null], "totals not known, not zero")
})

test("a fleet row without its pools: runners not read", () => {
  const stats = { fleet: { state: "ok", by_company: [{ company: "acme", slots: { in_use: 1, capacity: 2 } }] } }
  assert.equal(gate(holdBoard({ command: COMMAND, stats, line: null, company: "acme", now: NOW }), "runners").state, "unknown")
})

test("what needs you, by kind of card, as the gate's reasons", () => {
  const command = { counts: { needs_you: 3 }, held_counts: [], needs_you: [{ company: "acme", kind: "proposal" }, { company: "acme", kind: "proposal" }, { company: "acme", kind: "failed_run" }, { company: "other-co", kind: "stuck" }] }
  const you = gate(holdBoard({ command, stats: STATS, line: LINE, company: "acme", now: NOW }), "you")
  assert.deepEqual(you.reasons, [{ words: "A proposal waits for your yes", count: 2 }, { words: "A job's last run failed", count: 1 }])
  assert.equal(you.why, "A proposal waits for your yes")
  const listOnly = gate(holdBoard({ command: { ...command, counts: {} }, stats: STATS, line: LINE, company: "acme", now: NOW }), "you")
  assert.deepEqual([listOnly.state, listOnly.cards], ["hold", 3], "no count: the list for this company")
})

test("a red branch holds the merge line even with nothing waiting", () => {
  const line = { state: "ok", repos: [{ counts: { testing: 1, waiting: 0 }, entries: [{ verdict: "red" }] }] }
  const merge = gate(holdBoard({ command: { held_counts: [] }, stats: STATS, line, company: "acme", now: NOW }), "line")
  assert.deepEqual([merge.state, merge.why, merge.frees.words], ["hold", "1 taken out or held: the branch is red", "when the branch is green"])
})

test("a gate's reason is the words most cards wait on once ids are out", () => {
  const command = { held_counts: [
    row("not_yet", "ticket", "Waits for ACME-1 to be done", 6),
    row("not_yet", "ticket", "Waits for ACME-2 to be done", 6),
    row("not_yet", "ticket", "Waits for: split into 2 parts filed under it; it is done when they are.", 10),
  ] }
  assert.equal(gate(holdBoard({ command, stats: STATS, line: LINE, company: "acme", now: NOW }), "parts").why, "Waits for another ticket to be done")
})

test("what the store can't say is unknown, never a zero or a GO", () => {
  const board = holdBoard({ command: { held_counts: [] }, stats: { fleet: { state: "unavailable" } }, line: { state: "unavailable" }, company: "acme", now: NOW })
  assert.equal(gate(board, "slots").state, "unknown")
  assert.equal(gate(board, "runners").state, "unknown")
  assert.equal(gate(board, "line").state, "unknown")
  assert.equal(gate(board, "lead").state, "go")
  assert.equal(board.top, null)
})

test("the reads: the open cards, the statistics and the line, for the folder's company; no line is no line", async () => {
  const asked = []
  const get = async (route) => {
    asked.push(route)
    if (route.startsWith("/v1/line")) throw Object.assign(new Error("no line"), { code: "not_found" })
    return route.startsWith("/v1/command") ? COMMAND : STATS
  }
  const board = await readHolds({ get, company: "acme", now: NOW })
  assert.deepEqual(asked, ["/v1/command?companies=acme&days=7&done_limit=1", "/v1/stats?companies=acme&days=7&bucket=day", "/v1/line?companies=acme"])
  assert.equal(gate(board, "line").cards, 16, "the flow's middle stands in for the line")
  assert.equal(gate(board, "line").frees.words, "when the branch is green", "cards that say the branch is red, with no line read")
})

test("each pool's kind of machine in words", () => {
  assert.deepEqual(
    ["acme-agents", "acme-agents-spark", "acme-agents-amd64", "acme-agents-shell", "acme-agents-shell-large", "acme-agents-shell-small", "acme-agents-shell-spark"].map((pool) => machineKind(pool, "acme")),
    ["lane", "snap lane", "amd64 lane", "shell", "large shell", "small shell", "snap shell"],
  )
})

// 23:12 on 21 December: every slot started, 7 jobs running, 17 waiting for a machine.
const FULL = {
  fleet: { state: "ok", by_company: [{ company: "acme", slots: { in_use: 24, capacity: 24 }, runners: [{ label: "acme-agents", running: 20, queued: 4, max: 2 }],
    pools: { state: "ok", pools: [
      { pool: "acme-agents", running: 4, waiting: 14, max: 4, at_most: true },
      { pool: "acme-agents-shell", running: 3, waiting: 0, max: 6, at_most: false },
      { pool: "acme-agents-shell-large", running: 0, waiting: 2, max: 2, at_most: false },
      { pool: "acme-agents-shell-spark", running: 0, waiting: 1, max: 1, at_most: false },
    ] } }] },
}

test("started is not running: every slot started, the jobs running and those waiting for a machine, by kind; that is the cause", () => {
  const board = holdBoard({ command: { held_counts: [] }, stats: FULL, line: null, company: "acme", now: NOW })
  const slots = gate(board, "slots")
  assert.equal(slots.gauge.words, "24 of 24 started")
  assert.equal(slots.why, "24 started · 7 jobs running · at least 17 wait for a machine")
  const machines = gate(board, "runners")
  assert.deepEqual([machines.label, machines.state, machines.cards], ["Lab machines", "hold", 17])
  assert.equal(machines.why, "at least 17 jobs wait for a machine: lane at least 14, large shell 2, snap shell 1")
  assert.deepEqual(machines.pools.map((pool) => [pool.label, pool.running, pool.queued, pool.atMost]), [["lane", 4, 14, true], ["shell", 3, 0, false], ["large shell", 0, 2, false], ["snap shell", 0, 1, false]])
  assert.deepEqual(board.cause, { key: "runners", words: "Lab machines are full: at least 17 jobs wait for one (lane at least 14, large shell 2, snap shell 1)", at: null })
})

test("a pool not read makes the totals '?'; a pool at its most with none waiting still says 'at least'", () => {
  const pools = (list) => ({ fleet: { state: "ok", by_company: [{ ...FULL.fleet.by_company[0], pools: { state: "ok", pools: list } }] } })
  const partial = holdBoard({ command: { held_counts: [] }, stats: pools([{ pool: "acme-agents", running: null, waiting: null, max: null, at_most: null }, { pool: "acme-agents-shell-large", running: 0, waiting: 2, max: 2, at_most: false }]), line: null, company: "acme", now: NOW })
  assert.equal(gate(partial, "slots").why, "24 started · ? jobs running · ? wait for a machine")
  assert.equal(gate(partial, "runners").why, "at least 2 jobs wait for a machine: large shell 2", "what it knows, as a floor")
  const full = holdBoard({ command: { held_counts: [] }, stats: pools([{ pool: "acme-agents", running: 4, waiting: 0, max: 4, at_most: true }, { pool: "acme-agents-shell-large", running: 0, waiting: 2, max: 2, at_most: false }]), line: null, company: "acme", now: NOW })
  assert.equal(gate(full, "slots").why, "24 started · 4 jobs running · at least 2 wait for a machine")
  assert.equal(gate(full, "runners").why, "at least 2 jobs wait for a machine: large shell 2, lane at least 0")
  const saturated = holdBoard({ command: { held_counts: [] }, stats: pools([{ pool: "acme-agents", running: 4, waiting: 0, max: 4, at_most: true }]), line: null, company: "acme", now: NOW })
  assert.deepEqual([gate(saturated, "runners").state, gate(saturated, "runners").why], ["unknown", "lane at its most: jobs may wait at GitHub"], "a floor of zero is not GO")
})

test("pools the store doesn't read: running and waiting are '?', never zero, and no machine cause", () => {
  const stats = { fleet: { state: "ok", by_company: [{ ...FULL.fleet.by_company[0], pools: { state: "unavailable", reason: "not set", pools: [] } }] } }
  const board = holdBoard({ command: { held_counts: [] }, stats, line: null, company: "acme", now: NOW })
  assert.equal(gate(board, "slots").why, "24 started · ? jobs running · ? wait for a machine")
  assert.equal(gate(board, "runners").label, "Runners", "the tick's runs, as before")
  assert.equal(board.cause, null)
})
