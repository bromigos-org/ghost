// Throughput's data: started, merged and live by day (day counts), and each engine tick's ready and started.
import assert from "node:assert/strict"
import { test } from "node:test"
import { daysOf, throughputOf, ticksOf } from "../src/index.js"

const day = (d) => `2026-12-${String(d).padStart(2, "0")}T08:00:00+00:00`
const THROUGHPUT = {
  flow: { series: [
    { at: day(20), company: "acme", partial: false, worked_on: { count: 40 }, fully_done: { count: 6 } },
    { at: day(21), company: "acme", partial: true, worked_on: { count: 62 }, fully_done: { count: 4 } },
    { at: day(21), company: "other-co", partial: true, worked_on: { count: 9 }, fully_done: { count: 9 } },
  ] },
  landed: { series: [{ at: day(20), company: "acme", count: 12 }, { at: day(21), company: "acme", count: 3, partial: true }] },
  fleet: { state: "ok", ticks: [
    { company: "acme", at: "2026-12-21T20:30:00Z", ok: true, ready: 9, started: 2 },
    { company: "acme", at: "2026-12-21T20:00:00Z", ok: true, ready: 9, started: 0 },
    { company: "acme", at: "2026-12-21T20:15:00Z", ok: false, ready: null, started: null },
    { company: "other-co", at: "2026-12-21T20:20:00Z", ok: true, ready: 1, started: 1 },
  ] },
}

test("a day the store didn't measure stays unknown: not a zero in the day counts", () => {
  const stats = { flow: { series: [{ at: day(20), company: "acme", worked_on: { count: 10 }, fully_done: { count: 4 } }, { at: day(21), company: "acme", worked_on: { count: 6 } }] }, landed: { series: [] } }
  const view = throughputOf({ stats, company: "acme", span: "7d" })
  assert.deepEqual(view.days.map((one) => one.live), [4, null])
  assert.deepEqual(view.totals, { started: 16, merged: null, live: 4 })
  assert.equal(view.words, "Day counts: 16 started · ? merged · 4 live (a ticket counts on each day it was worked on)")
})

test("throughput by day: started, merged and live for the company, oldest first, today partial", () => {
  assert.deepEqual(daysOf(THROUGHPUT, "acme"), [
    { at: day(20), started: 40, merged: 12, live: 6, partial: false },
    { at: day(21), started: 62, merged: 3, live: 4, partial: true },
  ])
  const week = throughputOf({ stats: THROUGHPUT, company: "acme", span: "7d" })
  assert.deepEqual(week.totals, { started: 102, merged: 15, live: 10 })
  assert.equal(week.words, "Day counts: 102 started · 15 merged · 10 live (a ticket counts on each day it was worked on)")
  assert.equal("leak" in week, false, "no leak or share is drawn from day counts")
})

test("throughput by tick: ready and started, a tick that started nothing while work was ready, or failed, stalled", () => {
  const ticks = ticksOf(THROUGHPUT, "acme")
  assert.deepEqual(ticks.map((tick) => [tick.ready, tick.started, tick.stalled]), [[9, 0, true], [null, null, true], [9, 2, false]])
  const span = throughputOf({ stats: THROUGHPUT, company: "acme", span: "2h" })
  assert.equal(span.words, "3 ticks, 2 started (1 not read) · 2 stalled (1 failed) · 9 ready at the last tick")
  assert.equal(throughputOf({ stats: {}, company: "acme", span: "2h" }).words, "The engine's ticks are not read")
  assert.equal(throughputOf({ stats: { fleet: { state: "ok", ticks: [] } }, company: "acme", span: "2h" }).words, "No tick in the last two hours")
})

test("unread starts are no total", () => {
  const ticks = { fleet: { state: "ok", ticks: [{ company: "acme", at: "2026-12-21T20:30:00Z", ok: false, ready: null, started: null }] } }
  assert.equal(throughputOf({ stats: ticks, company: "acme", span: "2h" }).words, "1 tick, ? started (1 not read) · 1 stalled (1 failed) · ? ready at the last tick")
})

test("a calendar day the store sent nothing for is kept, unknown: no line across it, and 7 days are 7 calendar days", () => {
  const stats = { flow: { series: [
    { at: day(18), company: "acme", worked_on: { count: 5 }, fully_done: { count: 1 } },
    { at: day(21), company: "acme", worked_on: { count: 7 }, fully_done: { count: 2 } },
  ] }, landed: { series: [] } }
  assert.deepEqual(daysOf(stats, "acme").map((one) => [one.at.slice(0, 10), one.started]), [["2026-12-18", 5], ["2026-12-19", null], ["2026-12-20", null], ["2026-12-21", 7]])
})

test("the window ends today: a today the store sent nothing for is an unknown today, not an eighth older day", () => {
  const stats = { flow: { series: [13, 14, 15, 16, 17, 18, 19, 20].map((d) => ({ at: day(d), company: "acme", worked_on: { count: d }, fully_done: { count: 1 } })) }, landed: { series: [] } }
  const week = throughputOf({ stats, company: "acme", span: "7d", now: Date.parse("2026-12-21T20:00:00Z") })
  assert.deepEqual(week.days.map((one) => [one.at.slice(5, 10), one.started]), [["12-15", 15], ["12-16", 16], ["12-17", 17], ["12-18", 18], ["12-19", 19], ["12-20", 20], ["12-21", null]])
  assert.equal(week.days.at(-1).partial, true)
})

test("the 2-hour view keeps only the last two hours' ticks", () => {
  const stats = { fleet: { state: "ok", ticks: [
    { company: "acme", at: "2026-12-21T17:00:00Z", ok: true, ready: 9, started: 5 },
    { company: "acme", at: "2026-12-21T20:30:00Z", ok: true, ready: 9, started: 2 },
  ] } }
  const span = throughputOf({ stats, company: "acme", span: "2h", now: Date.parse("2026-12-21T21:00:00Z") })
  assert.deepEqual([span.ticks.length, span.totals.started], [1, 2])
})
