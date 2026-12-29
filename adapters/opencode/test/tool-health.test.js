import assert from "node:assert/strict"
import { test } from "node:test"
import { createEventLog, memorySink } from "../../../packages/session/src/index.js"
import { createTranslator } from "../lib/translate.js"
import { toolHealth } from "../lib/tool-health.js"

test("overlapping reads and a failed batch reconcile by event and call id", async () => {
  const sink = memorySink()
  let clock = 0
  const log = createEventLog({ sinks: [sink], now: () => new Date(clock).toISOString() })
  const translator = createTranslator({ log })
  function send(ms, type, id, data) {
    clock = ms
    return translator.handle({ type: `session.tool.${type}`, data: { sessionID: "ses_test", id, ...data } })
  }
  const input = { path: "private-path" }
  await send(0, "called", "first", { name: "read", input })
  await send(5, "called", "second", { name: "read", input })
  await send(6, "called", "batch", { name: "execute", input: { code: "private-code" } })
  await send(8, "success", "second", { content: [] })
  await send(10, "success", "first", { content: [{ text: "\u2603" }] })
  await send(16, "failed", "batch", { metadata: { toolCalls: [
    { tool: "api.get", input, status: "completed", time: { start: 7, end: 12 }, output: "private" },
    { tool: "api.get", input, status: "error", time: { start: 9, end: 13 } },
    { tool: "api.list", status: "running" },
  ] } })
  const events = sink.events.filter((e) => e.type.startsWith("tool."))
  assert.equal(new Set(events.map((e) => e.id)).size, 6)
  assert.doesNotMatch(JSON.stringify(events.at(-1).data.nested), /private/)
  const report = toolHealth([...events, ...events, { ...events[0], session: "other" }], "ses_test")
  assert.doesNotMatch(JSON.stringify(report), /private|ses_test|first|second|batch|\u2603/)
  assert.equal(report.gaps.duplicate_events, 6)
  assert.deepEqual(report.top_level.read, { calls: 2, repeats: 1, empty: 1, failed: 0, bytes: 3, summary_bytes: 3, duration_ms: 13, missing_status: 0, missing_bytes: 0, missing_key: 0, missing_duration: 0 })
  assert.equal(report.top_level.execute.failed, 1)
  assert.equal(report.top_level.execute.duration_ms, 10)
  assert.equal(report.top_level.execute.missing_bytes, 1)
  assert.deepEqual(report.nested["api.get"], { calls: 2, repeats: 1, empty: 0, failed: 1, bytes: 7, duration_ms: 9, missing_status: 0, missing_bytes: 1, missing_key: 0, missing_duration: 0 })
  assert.equal(report.nested["api.list"].missing_status, 1)
  assert.equal(report.nested["api.list"].missing_duration, 1)
})

test("old summaries, incomplete pairs and absent nested telemetry are not empty answers", () => {
  const event = (id, type, call) => ({ id, session: "one", type: `tool.${type}`, data: { call, tool: "execute", summary: "", ok: true } })
  const report = toolHealth([event(1, "started", "a"), event(2, "finished", "a"), event(3, "finished", "b"), event(4, "started", "c")], "one")
  assert.deepEqual(report.gaps, { duplicate_events: 0, unmatched_finishes: 1, unfinished: 1, missing_nested: 2, invalid: 0 })
  assert.deepEqual(report.top_level.execute, { calls: 2, repeats: 0, empty: 0, failed: 0, bytes: 0, summary_bytes: 0, duration_ms: 0, missing_status: 1, missing_bytes: 2, missing_key: 2, missing_duration: 2 })
})
