import { readEvents } from "../../../packages/session/src/index.js"

function bucket() {
  const rows = new Map()
  const keys = new Map()
  function count({ tool, key, ok, bytes, duration_ms, summary }) {
    if (typeof tool !== "string" || !/^[\w.-]{1,160}$/.test(tool)) tool = "(unknown)"
    if (!rows.has(tool)) {
      rows.set(tool, { calls: 0, failed: 0, missing_status: 0, repeats: 0, missing_key: 0, empty: 0, bytes: 0, missing_bytes: 0, duration_ms: 0, missing_duration: 0 })
      keys.set(tool, new Set())
    }
    const row = rows.get(tool)
    // Older logs retain only a masked, possibly truncated preview. Keep its
    // storage size separate; it cannot prove how large the answer was.
    if (typeof summary === "string") row.summary_bytes = (row.summary_bytes ?? 0) + Buffer.byteLength(summary)
    row.calls++
    if (ok === false) row.failed++
    else if (ok !== true) row.missing_status++
    if (typeof key !== "string" || !key) row.missing_key++
    else if (keys.get(tool).has(key)) row.repeats++
    else keys.get(tool).add(key)
    if (Number.isSafeInteger(bytes) && bytes >= 0) {
      row.bytes += bytes
      if (ok === true && bytes === 0) row.empty++
    } else row.missing_bytes++
    if (Number.isFinite(duration_ms) && duration_ms >= 0) row.duration_ms += duration_ms
    else row.missing_duration++
  }
  return { count, rows }
}

// Use the call id, not the order in which concurrent calls finish. An execute
// completion is a snapshot of its children, not another set of outer events.
export function toolHealth(events, session) {
  const top = bucket()
  const nested = bucket()
  const seen = new Set()
  const pending = new Map()
  const gaps = { duplicate_events: 0, unmatched_finishes: 0, unfinished: 0, missing_nested: 0, invalid: 0 }
  function record(start, finish) {
    if (!finish) gaps.unfinished++
    const { tool, key } = start.data
    const result = finish?.data
    top.count({ tool, key, ok: result?.ok, bytes: result?.bytes, summary: result?.summary, duration_ms: Date.parse(finish?.at) - Date.parse(start.at) })
    if (tool !== "execute") return
    if (!Array.isArray(result?.nested)) gaps.missing_nested++
    else for (const child of result.nested) nested.count(child ?? {})
  }
  for (const event of events) {
    if (event?.session !== session || !["tool.started", "tool.finished"].includes(event.type)) continue
    const call = event.data?.call
    if (!event.id || !call) {
      gaps.invalid++
      continue
    }
    if (seen.has(event.id)) {
      gaps.duplicate_events++
      continue
    }
    seen.add(event.id)
    if (event.type === "tool.started") {
      if (pending.has(call)) record(pending.get(call))
      pending.set(call, event)
    } else if (pending.has(call)) {
      record(pending.get(call), event)
      pending.delete(call)
    } else gaps.unmatched_finishes++
  }
  for (const start of pending.values()) record(start)
  return { top_level: Object.fromEntries(top.rows), nested: Object.fromEntries(nested.rows), gaps }
}

export function currentToolHealth(dir, session) {
  if (!dir || !session) return { unavailable: true }
  const { found, events } = readEvents(dir, session, { limit: Infinity })
  return found ? toolHealth(events, session) : { unavailable: true }
}
