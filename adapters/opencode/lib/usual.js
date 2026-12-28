// What ghost's jobs took on this computer (packages/delegate usual.js), kept beside the sessions' records: the guard
// times each order that ran to its end, and the next ones are judged by it.

import fs from "node:fs"
import path from "node:path"
import { usualKey, usualOf } from "../../../packages/delegate/src/usual.js"

const KEPT = 40 // the newest, of each kind on each model

// `own(model)`: whether it is a model of your own. No file (a host that keeps no records): in memory.
export function createUsual({ file = null, own = () => false }) {
  let held = {}
  const times = () => {
    if (!file) return held
    try {
      const kept = JSON.parse(fs.readFileSync(file, "utf8")).minutes
      return Object.fromEntries(Object.entries(kept).map(([key, list]) => [key, list.filter((minutes) => minutes > 0)]))
    } catch {
      return {}
    }
  }
  const of = (job, lane, model, all = times()) => usualOf({ job, lane, model, own: own(model), times: all })
  return {
    of: (job, lane, model) => of(job, lane, model),
    took({ job, lane, model, minutes }) {
      const all = times()
      const key = usualKey(job, lane, model)
      held = { ...all, [key]: [...(all[key] ?? []), minutes].slice(-KEPT) }
      if (!file) return
      const next = `${file}.${process.pid}`
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
      fs.writeFileSync(next, `${JSON.stringify({ minutes: held })}\n`, { mode: 0o600 })
      fs.renameSync(next, file)
    },
    // For the delegate tool: [{ name, job, lane, model }] -> "Scout 16 min (9 of 10 within 30)", of the ones it knows.
    said(rows) {
      const all = times()
      return rows.flatMap(({ name, job, lane, model }) => {
        const usual = of(job, lane, model, all)
        return usual ? [`${name} ${usual.middle} min (9 of 10 within ${usual.most})`] : []
      })
    },
  }
}
