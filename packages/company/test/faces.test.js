// The fleet as three ghosts: one report's numbers, what the waiting ones wait for, and a report too old to say.
import assert from "node:assert/strict"
import test from "node:test"
import { companyView, faceLines, facesOf, REPORT_MS } from "../src/index.js"

const NOW = Date.parse("2026-12-27T20:00:00Z")
const report = (more = {}, minutes = 9) => ({ fleet: { state: "ok", by_company: [
  { company: "other-co", as_of: new Date(NOW).toISOString(), slots: { in_use: 0, capacity: 9 }, runners: [] },
  { company: "acme", as_of: new Date(NOW - minutes * 60_000).toISOString(), slots: { in_use: 38, capacity: 40 }, runners: [
    { set: "amd64", label: "acme-agents-amd64", running: 5, queued: 11 }, { set: "lane", label: "acme-agents", running: 9, queued: 12 },
  ], ...more },
] } })
const of = (stats, now = NOW) => facesOf({ stats, company: "acme", now })

test("running, waiting and free are one report's, each run once, with what the waiting ones wait for", () => {
  const faces = of(report())
  assert.deepEqual([faces.running, faces.waiting, faces.free, faces.places, faces.known], [14, 23, 2, 40, true])
  assert.deepEqual(faces.for, [{ words: "a machine", count: 12 }, { words: "an Intel/AMD machine", count: 11 }])
  const kinds = [{ set: "lane", label: "acme-agents", running: 0, queued: 1 }, { set: "lane", label: "acme-agents-spark", running: 0, queued: 4 }, { set: "public", label: "ubuntu-latest", running: 0, queued: 2 }, { set: "lane", label: "acme-more", running: 0, queued: 2 }]
  assert.deepEqual(of(report({ runners: kinds })).for, [{ words: "a model machine", count: 4 }, { words: "a machine", count: 3 }, { words: "a GitHub machine", count: 2 }])
  assert.equal(faces.at, NOW - 9 * 60_000)
  assert.equal(faces.shells, null, "the pools are not read")
  const pools = (list) => of(report({ pools: { state: "ok", pools: list } })).shells
  assert.equal(pools([{ pool: "acme-agents-shell", waiting: 3 }, { pool: "acme-agents-shell-large", waiting: 1 }, { pool: "acme-agents", waiting: 7 }]), 4)
  assert.equal(pools([{ pool: "acme-agents-shell", waiting: 3 }, { pool: "acme-agents-shell-large", waiting: null }]), null, "one not read: no sum")
})

test("an old report is unknown, never free; a number the report leaves out is unknown, never a zero", () => {
  const old = of(report({}, 61))
  assert.deepEqual([old.known, old.running, old.waiting, old.free, old.for], [false, null, null, null, []])
  assert.equal(of(report(), NOW - 9 * 60_000 + REPORT_MS).known, true)
  assert.equal(of(report({ slots: { in_use: null, capacity: 40 } })).free, null)
  assert.deepEqual([of(report({ runners: [] })).running, of(report({ runners: [] })).waiting], [null, null])
  assert.equal(of(report({ runners: [{ label: "acme-agents", running: 2, queued: null }] })).waiting, null)
  assert.equal(of(report({ slots: { in_use: 41, capacity: 40 } })).free, 0)
  for (const stats of [null, {}, { fleet: { state: "unavailable" } }, { fleet: { state: "ok", by_company: [] } }, report({ as_of: null })]) assert.equal(of(stats), null)
})

test("the company's view keeps the report, so an open window can say when it grew old", () => {
  assert.equal(companyView({ stats: report(), command: {}, company: "acme", now: NOW }).fleet(NOW).running, 14)
  assert.equal(companyView({ stats: report(), command: {}, company: "acme", now: NOW }).fleet(NOW + REPORT_MS).known, false)
})

test("the faces are four lines of nine, and differ", () => {
  const all = ["running", "waiting", "free", "blank"].map((kind) => faceLines(kind))
  for (const lines of all) assert.deepEqual(lines.map((line) => line.length), [9, 9, 9, 9])
  assert.equal(new Set(all.map(String)).size, 4)
})
