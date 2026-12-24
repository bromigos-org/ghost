// The plans that ran out, remembered on disk between ghosts: without it each new session asked the spent plan first,
// was refused and only then moved on. Only the plan's name and times are kept, never an account or a key.
//   { "<plan>": { "until": "<ISO>", "resets_at": "<ISO>" | null, "at": "<ISO>" } }
// A plan can be back before its reset (you bought more, the provider reset it early), so it is asked again at the
// latest REMEMBER_MS after it last refused; `ghost setup` forgets them all, and so does a session that runs on one.

import fs from "node:fs"
import path from "node:path"
import { planOf } from "./plans.js"

export const REMEMBER_MS = 6 * 60 * 60_000

function entries(file) {
  try {
    const kept = JSON.parse(fs.readFileSync(file, "utf8"))
    return kept && typeof kept === "object" && !Array.isArray(kept) ? Object.entries(kept) : []
  } catch {
    return []
  }
}

// Map plan -> { until: ms, resets_at } of those still out. No file, or one that can't be read: none.
export function readSpent(file, now = Date.now()) {
  const out = new Map()
  for (const [plan, entry] of file ? entries(file) : []) {
    const at = Date.parse(entry?.at)
    const until = Math.min(Date.parse(entry?.until), at + REMEMBER_MS)
    if (at <= now && until > now) out.set(plan, { until, resets_at: Number.isFinite(Date.parse(entry.resets_at)) ? entry.resets_at : null })
  }
  return out
}

// One plan noted (`entry`: { until: ms, resets_at }) or forgotten (null). Not being able to is no error: the next ghost
// asks the plan first, as without this file.
export function noteSpent(file, plan, entry, now = Date.now()) {
  if (!file || !plan) return
  try {
    const kept = new Map(entries(file).filter(([, one]) => Date.parse(one?.until) > now))
    if (entry) kept.set(plan, { until: new Date(entry.until).toISOString(), resets_at: entry.resets_at ?? null, at: new Date(now).toISOString() })
    else if (!kept.delete(plan)) return
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    const temp = `${file}.${process.pid}.tmp`
    fs.writeFileSync(temp, `${JSON.stringify(Object.fromEntries(kept), null, 2)}\n`, { mode: 0o600 })
    fs.renameSync(temp, file)
  } catch {}
}

// The rungs of those plans, for `resolve`'s `spent`; null when none is out.
export function spentRungs(spent, { plans = {}, models = {}, servers = [] } = {}) {
  if (!spent?.size) return null
  return { has: (rung) => spent.has(planOf(rung, plans, models, servers)), get: () => "plan limit" }
}
