// Throughput: is the fleet moving? Started, merged and live side by side, day by day (day counts: a ticket worked on
// several days counts on each, so they are not tickets and no share or leak is drawn from them); and over the last
// two hours, each tick of the engine:
// how many tickets were ready and how many it started (a tick that started nothing while work was ready is where the
// fleet stalled). From the store's statistics (`GET /v1/stats`: `flow.series`, `landed.series`, `fleet.ticks`).
// Pure: no clock and no reads of its own but `readThroughput`.

export const SPANS = [
  { key: "2h", label: "2 h", hint: "Each tick of the engine in the last two hours: tickets ready, and how many it started" },
  { key: "7d", label: "7 d", hint: "Each day of the last week: work started, merged and live" },
  { key: "28d", label: "28 d", hint: "Each day of the last four weeks: work started, merged and live" },
]

const DAY = 86_400_000
const dateOf = (ms) => new Date(ms).toISOString().slice(0, 10)
const whole = (value) => (Number.isInteger(value) && value >= 0 ? value : null)
const countOf = (cell) => whole(cell?.count ?? cell)

// Days: [{ at, started, merged, live, partial }], oldest first, the company's own days (the store's buckets).
// `now`: the days run on to today's (the bucket that holds `now`, at the same local midnight as the store's buckets),
// so a today the store sent nothing for is an unknown today, not left out.
export function daysOf(stats, company, now = null) {
  const days = new Map()
  const day = (at) => {
    if (!days.has(at)) days.set(at, { at, started: null, merged: null, live: null, partial: false })
    return days.get(at)
  }
  for (const row of stats?.flow?.series ?? []) {
    if (company && row.company !== company) continue
    const one = day(row.at)
    // A measure the store didn't give stays null, never a zero.
    const started = countOf(row.worked_on)
    const live = countOf(row.fully_done)
    if (started !== null) one.started = (one.started ?? 0) + started
    if (live !== null) one.live = (one.live ?? 0) + live
    one.partial ||= row.partial === true
  }
  for (const row of stats?.landed?.series ?? []) {
    if (company && row.company !== company) continue
    const one = day(row.at)
    const merged = countOf(row)
    if (merged !== null) one.merged = (one.merged ?? 0) + merged
    one.partial ||= row.partial === true
  }
  const known = [...days.values()].filter((one) => Number.isFinite(Date.parse(one.at))).sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
  // Every calendar day from the first to the last, a day the store sent nothing for kept as unknown (never skipped,
  // so the chart doesn't join across it and a window of N days is N calendar days).
  const out = []
  for (const one of known) {
    const last = out.at(-1)
    if (last) {
      for (let gap = Date.parse(last.at) + DAY; dateOf(gap) < dateOf(Date.parse(one.at)); gap += DAY) {
        out.push({ at: new Date(gap).toISOString().replace(/\.000Z$/, "+00:00"), started: null, merged: null, live: null, partial: false })
      }
    }
    out.push(one)
  }
  const last = out.at(-1)
  if (last && Number.isFinite(now)) {
    for (let next = Date.parse(last.at) + DAY; next <= now; next += DAY) {
      out.push({ at: new Date(next).toISOString().replace(/\.000Z$/, "+00:00"), started: null, merged: null, live: null, partial: next + DAY > now })
    }
  }
  return out
}

// Ticks: [{ at, ready, started, ok, stalled }], oldest first. `stalled`: tickets were ready and it started none, or it
// failed. A number the store doesn't have is null, never a zero.
export function ticksOf(stats, company) {
  const fleet = stats?.fleet?.state === "ok" ? stats.fleet : null
  const ticks = (fleet?.ticks ?? []).filter((tick) => !company || tick.company === company)
  return ticks
    .filter((tick) => Number.isFinite(Date.parse(tick.at ?? "")))
    .map((tick) => {
      const ready = whole(tick.ready)
      const started = whole(tick.started)
      const ok = typeof tick.ok === "boolean" ? tick.ok : null
      return { at: Date.parse(tick.at), ready, started, ok, stalled: ok === false || (ready > 0 && started === 0) }
    })
    .sort((a, b) => a.at - b.at)
}

// The view for one span: { span, days | ticks, totals, words }. `words`: one plain line that says how it went.
export function throughputOf({ stats, company, span = "7d", now = null }) {
  if (span === "2h") {
    if (stats?.fleet?.state !== "ok") return { span, ticks: [], totals: null, words: "The engine's ticks are not read" }
    // The last two hours only, when the page says what time it is (the store's list can reach further back).
    const ticks = ticksOf(stats, company).filter((tick) => !Number.isFinite(now) || (tick.at > now - 2 * 3_600_000 && tick.at <= now))
    const read = ticks.filter((tick) => tick.started !== null)
    const started = read.length ? read.reduce((n, tick) => n + tick.started, 0) : null
    const stalled = ticks.filter((tick) => tick.stalled).length
    const failed = ticks.filter((tick) => tick.ok === false).length
    const latest = ticks.at(-1)
    const words = !ticks.length
      ? "No tick in the last two hours"
      : `${ticks.length} tick${ticks.length === 1 ? "" : "s"}, ${started === null ? "?" : started} started` +
        (read.length < ticks.length ? ` (${ticks.length - read.length} not read)` : "") +
        (stalled ? ` · ${stalled} stalled${failed ? ` (${failed} failed)` : ""}` : "") +
        ` · ${latest.ready === null ? "?" : latest.ready} ready at the last tick`
    return { span, ticks, totals: { ticks: ticks.length, started, stalled, failed }, words }
  }
  const all = daysOf(stats, company, now)
  const days = all.slice(span === "28d" ? -28 : -7)
  // Day counts over the days the store gave each measure for; null when it gave none. Each day counts the work a ghost
  // started that day (a ticket worked on three days counts three times), what merged, and of that day's started work
  // what is live now: so they are compared day by day, never added up into a share of tickets.
  const sum = (key) => (days.some((day) => day[key] !== null) ? days.reduce((n, day) => n + (day[key] ?? 0), 0) : null)
  const totals = { started: sum("started"), merged: sum("merged"), live: sum("live") }
  const shown = (n) => (n === null ? "?" : n.toLocaleString("en-US"))
  const words = !days.length
    ? "No days read yet"
    : `Day counts: ${shown(totals.started)} started · ${shown(totals.merged)} merged · ${shown(totals.live)} live (a ticket counts on each day it was worked on)`
  return { span, days, totals, words }
}

// The statistics behind the view, for one company, through the page's `get(route)`: 28 days, by day.
export async function readThroughput({ get, company }) {
  return get(`/v1/stats?companies=${encodeURIComponent(company)}&days=28&bucket=day`)
}
