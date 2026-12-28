import assert from "node:assert/strict"
import { test } from "node:test"
import { progressOf } from "../src/index.js"

test("how long a helper has been at it, and since when it gets nowhere", () => {
  const at = (minute, how = null, more = {}) => ({ at: minute * 60_000, how, ...more })
  const of = (calls, minute) => progressOf({ started: 0, calls, now: minute * 60_000 })
  assert.deepEqual(of([], 2), { minutes: 2, stuck: null })
  assert.deepEqual(of([], 7), { minutes: 7, stuck: 7 }, "no call at all")
  assert.deepEqual(of([at(1), at(8)], 10), { minutes: 10, stuck: null })
  assert.deepEqual(of([at(1), at(2), at(3, "Unknown tool …")], 10), { minutes: 10, stuck: 8 }, "since the last call that brought something")
  assert.deepEqual(of([at(1), at(2, null, { running: true })], 30), { minutes: 30, stuck: null }, "a long test run is work")
  const wall = Array.from({ length: 20 }, (_, i) => at(10 + i, i % 5 ? "Unknown tool …" : null))
  assert.deepEqual(of(wall, 31), { minutes: 31, stuck: 20 }, "a find here and there does not hide the wall")
  assert.deepEqual(of([...wall, at(30, null, { wrote: true })], 31), { minutes: 31, stuck: null }, "it wrote something down")
})
