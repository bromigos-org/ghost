// Next Turn: what the clock will start next, and what will free up, scrolling toward a NOW line. One lane per runner
// pool, each scheduled job's next runs in it; fleet-wide events (GitHub's allowance coming back, an account's week
// resetting) as bars across every lane, each with what it lets happen; the last beat's misses below NOW. From the
// store's schedules board (GET /v1/schedules/board) and the Company feed's answer. Pure: no clock of its own.

export const BEAT_MS = 3 * 60_000
export const BEATS = 14
const FLEET = "fleet" // the events' own lane key
// A job by its title; one without a title is "a scheduled job", never its id.
const titleOf = (job) => (typeof job.title === "string" && job.title.trim() ? job.title.trim() : "a scheduled job")
const NO_LANE = "the lab"

// The time a waiting card says GitHub's allowance returns ("it returns at 21:51 UTC"), on the day it will next be.
export function allowanceBack(words, now) {
  const found = /returns at ([01]?\d|2[0-3]):([0-5]\d) UTC/.exec(words ?? "")
  if (!found) return null
  const at = new Date(now)
  at.setUTCHours(Number(found[1]), Number(found[2]), 0, 0)
  if (at.getTime() < now - BEAT_MS) at.setUTCDate(at.getUTCDate() + 1)
  return at.getTime()
}

// The fleet-wide events in the window: [{ at, kind, label, effect }].
export function fleetEvents({ held = [], writers = [], now, until }) {
  const events = []
  // GitHub's allowance: one event for each time the waiting cards say it returns, with the cards waiting for that time.
  const backs = new Map()
  for (const row of held.filter((one) => /GitHub's allowance/.test(one.waits_for ?? ""))) {
    const at = allowanceBack(row.waits_for, now)
    if (at !== null && at <= until) backs.set(at, (backs.get(at) ?? 0) + (row.count ?? 0))
  }
  for (const [at, cards] of backs) events.push({ at, kind: "allowance", label: "GitHub API back", effect: `${cards} card${cards === 1 ? "" : "s"} can retry` })
  // An account that is out or resting comes back at its reset.
  for (const writer of writers ?? []) {
    const at = Date.parse(writer.resetsAt ?? "")
    if (!Number.isFinite(at) || at < now || at > until || writer.health !== "blocked") continue
    events.push({ at, kind: "reset", label: `${writer.label} resets`, effect: "a writer is back" })
  }
  return events.sort((a, b) => a.at - b.at)
}

// The view: { now, beat, lanes: [{ key, label }], rows: [{ at, items: { [lane]: [{ title, state }] }, events: [...], now }],
// held: the middle's counts }. Rows run from the newest (top) down to NOW and one beat before it, as the design has it.
export function nextTurn({ board = null, view = null, held = [], now, beat = BEAT_MS, beats = BEATS }) {
  const start = Math.floor(now / beat) * beat
  const until = start + beats * beat
  const jobs = (board?.jobs ?? []).filter((job) => job.enabled !== false)
  const laneOf = (job) => (typeof job.where?.lane === "string" && job.where.lane) || NO_LANE
  const lanes = [...new Set(jobs.map(laneOf))].sort().map((key) => ({ key, label: key }))
  const row = (at) => ({ at, items: Object.fromEntries(lanes.map((lane) => [lane.key, []])), events: [], now: at === start })
  const rows = []
  for (let at = until; at >= start - beat; at -= beat) rows.push(row(at))
  const slot = (time) => rows.find((one) => time >= one.at && time < one.at + beat)
  for (const job of jobs) {
    for (const next of job.next ?? []) {
      const at = Date.parse(next)
      if (!Number.isFinite(at) || at < start || at >= until + beat) continue
      slot(at)?.items[laneOf(job)].push({ title: titleOf(job), state: "scheduled" })
    }
    // The last beat's misses, below NOW.
    for (const run of job.strip ?? []) {
      const at = Date.parse(run.at ?? "")
      if (run.outcome === "missed" && at >= start - beat && at < start) slot(at)?.items[laneOf(job)].push({ title: titleOf(job), state: "missed" })
    }
  }
  for (const event of fleetEvents({ held, writers: view?.writers, now, until: until + beat })) slot(event.at)?.events.push(event)
  // Beats where two pools start at once: worth a word (they don't compete for one pool, but they start together).
  for (const one of rows) one.parallel = lanes.filter((lane) => one.items[lane.key].some((item) => item.state === "scheduled")).length > 1
  const middle = Object.fromEntries((view?.stages ?? []).filter((stage) => ["review", "merge", "pin", "roll", "publish", "check"].includes(stage.key)).map((stage) => [stage.key, stage.count]))
  return { now, beat, lanes, rows, held: middle, fleet: FLEET }
}

// The board read, for the view while it is open: GET /v1/schedules/board in the person's time zone.
export async function readBoard({ get, company, timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone }) {
  return get(`/v1/schedules/board?companies=${encodeURIComponent(company)}&tz=${encodeURIComponent(timeZone || "UTC")}`)
}

// Whose board a read is, against what the Company feed shows now ({ state, code, store, company, who }):
//   "show"   the same store, company and account, the sign-in taken: draw it
//   "again"  the feed knows another usable account or company: read again now
//   "wait"   the feed doesn't know whose yet, or the sign-in is refused: show nothing until it does
export function boardFor(shown, read) {
  const usable = Boolean(shown?.store && shown.who && !(shown.state === "unavailable" && ["signed_out", "refused"].includes(shown.code)))
  if (!usable) return "wait"
  return read && shown.store === read.store && shown.company === read.company && shown.who === read.who ? "show" : "again"
}
