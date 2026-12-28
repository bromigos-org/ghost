// How long a job usually takes, by its kind and its model: from what jobs took on this computer (an adapter keeps the
// times), and until there are enough, for your own model, from a measurement of ghost's. In minutes, without the time
// a job waited for the person.

// Orders that ran to their own end on a local model with nothing holding them to a time, three at a time (27 December
// 2026). Other kinds, and models on a plan, were not measured: nothing is said about them until this computer knows.
export const MEASURED = {
  scout: [9.5, 15, 15.4, 26.5, 29.2],
  researcher: [19, 21.4, 22.7, 23.3, 24],
  analyst: [1.4, 2.9, 6.3, 9.8],
}
export const ENOUGH = 5 // times of its own before this computer's count instead
// How far a job that gets on may go: past the time nine of ten need, by half; twice its brief's time when nothing is known.
const PAST_MOST = 1.5
const UNKNOWN = 2
// A brief that names no time: until when it is only said that the job is still at it, and its end while it gets on. Wide, for
// a job that writes; a job that only looks and asks can go on for ever, each call a little different from the last.
const UNTIMED = { writes: { minutes: 60, most: 180 }, reads: { minutes: 30, most: 60 }, known: { minutes: 10, most: 15 } }

export const usualKey = (job, lane, model) => `${job}${lane && lane !== "standard" ? `.${lane}` : ""}|${model}`

// { middle, most }: half of such jobs were done within `middle`, nine of ten within `most`. null when nothing is known.
export function usualOf({ job, lane = null, model, own = false, times = {} }) {
  const here = times[usualKey(job, lane, model)] ?? []
  const list = here.length >= ENOUGH ? here : own && !(lane && lane !== "standard") ? (MEASURED[job] ?? []) : []
  if (!list.length) return null
  const sorted = [...list].sort((a, b) => a - b)
  const at = (share) => Math.max(1, Math.ceil(sorted[Math.ceil(sorted.length * share) - 1]))
  return { middle: at(0.5), most: at(0.9) }
}

// What a brief's time comes to: { minutes, most, raised }. A time under what half of such jobs need is raised to what nine
// of ten need. `most`: how long the job may take in all while it gets on (packages/guard, overtime). `limit` null: the brief
// names no time. `writes`: the job writes files.
export function timeFor(limit, usual = null, { writes = false } = {}) {
  if (limit === null) {
    const least = writes ? UNTIMED.writes : usual ? UNTIMED.known : UNTIMED.reads
    return { minutes: Math.max(least.minutes, usual?.most ?? 0), most: Math.max(least.most, Math.ceil((usual?.most ?? 0) * PAST_MOST)), raised: false }
  }
  const raised = Boolean(usual) && limit < usual.middle
  const minutes = raised ? usual.most : limit
  return { minutes, most: Math.max(minutes, Math.ceil(usual ? usual.most * PAST_MOST : limit * UNKNOWN)), raised }
}
