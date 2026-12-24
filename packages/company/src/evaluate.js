// Evaluate the system: how your company's ghosts and machines did, from one answer of the session store
// (`GET /v1/evaluation`), drawn for a terminal and read in plain words. Code writes the words, no model: a line
// appears only when a count stands behind it, a cause only as the ledgers name it with its count, and what the
// store does not know reads "not known", never a zero. Pure: no clock, no reads and no colour of its own but `readEvaluation`.
//
//   evaluationOf(answer, company)            that company's part, or null
//   readingOf(part)                          the reading: plain sentences
//   evaluationRows({ answer, company, ... })  the whole page as rows of coloured parts (ghost's screen)
//   evaluationLines({ ..., paint })           the same as lines (the terminal)

export const BLOCKS = {
  unicode: { full: "█", mid: "▓", low: "░", free: "·", ladder: "▁▂▃▄▅▆▇█", unknown: "?" },
  ascii: { full: "#", mid: "=", low: "-", free: ".", ladder: ".:-=+*%#", unknown: "?" },
}
const UNKNOWN = "not known"
const NEXT = { founder: "you", owner: "you", vector: "the lead", builder: "a builder", doctor: "the shift doctor", ticket: "another ticket", queue: "the queue", reviewer: "the reviewer", schedule: "its schedule", ghost: "a ghost", nobody: "nobody" }

const known = (value) => typeof value === "number" && Number.isFinite(value)
const list = (value) => (Array.isArray(value) ? value.filter((one) => one && typeof one === "object") : [])
// Words of the store's on one line, with nothing in them that could move a terminal's cursor.
const plain = (text, most = 160) => {
  const line = String(text ?? "").replace(/[\p{Cc}\p{Cf}]+/gu, " ").replace(/\s+/g, " ").trim()
  return line.length > most ? `${line.slice(0, most - 1).trimEnd()}…` : line
}
const num = (value, digits = 0) => (known(value) ? value.toLocaleString("en-US", { maximumFractionDigits: digits }) : UNKNOWN)
const short = (value) => (known(value) ? num(value) : "?")
const hours = (value) => (known(value) ? `${num(value, value < 10 ? 1 : 0)} h` : `hours ${UNKNOWN}`)
const share = (value) => (known(value) ? `${Math.round(value * 100)}%` : "?")

export function took(seconds) {
  if (!known(seconds)) return "?"
  if (seconds < 90) return `${Math.round(seconds)} s`
  if (seconds < 90 * 60) return `${Math.round(seconds / 60)} min`
  return seconds < 48 * 3600 ? `${num(seconds / 3600, 1)} h` : `${num(seconds / 86400, 1)} days`
}

export const evaluationOf = (answer, company) => list(answer?.by_company).find((part) => part.company === company) ?? null

const stepOf = (rows, step) => list(rows).find((row) => row.step === step) ?? null
// Runs that ended without their work pushed. One whose end nobody ever told is neither: it is counted apart.
const lostOf = (rows) => list(rows).filter((row) => row.gave === false && row.how !== "no_end" && known(row.runs))
const untold = (rows) => list(rows).find((row) => row.how === "no_end")?.runs ?? 0
const than = (pair) => {
  if (!known(pair?.before) || !known(pair.now)) return ""
  return pair.now === pair.before ? " (the same the day before)" : ` (${num(pair.before)} the day before)`
}

// The last 24 hours of the ghosts' places, or null from a store that doesn't say.
const placesOf = (part) => (known(part?.places?.day?.now?.places_h) && part.places.day.now.places_h > 0 ? part.places.day.now : null)

export function readingOf(part, { date = String } = {}) {
  if (part?.state !== "ok") return [plain(part?.reason) || "The store has nothing to read for this company yet."]
  const out = []
  // Where the places' hours went comes first: a ghost at work, a run waiting for a machine and an empty place are three
  // different losses, each with its own remedy.
  const places = placesOf(part)
  if (places && known(places.ghost_h)) {
    out.push(`Of ${hours(places.places_h)} of ghosts' places in the last 24 hours, ghosts worked ${hours(places.ghost_h)}, the other steps of their runs took ${hours(places.other_steps_h)}, runs waited ${hours(places.waiting_machine_h)} for a machine and ${hours(places.empty_ready_h)} stood empty while a ticket was ready.`)
  } else if (places) {
    out.push(`Of ${hours(places.places_h)} of ghosts' places in the last 24 hours, runs held ${hours(places.held_h)} and ${hours(places.empty_ready_h)} stood empty while a ticket was ready. How long runs only waited for a machine is ${UNKNOWN}.`)
  }
  const day = part.changes?.day ?? {}
  if (known(day.started?.now)) {
    out.push(`In the last 24 hours ghosts started ${num(day.started.now)} tickets${than(day.started)}, ${num(day.landed?.now)} landed${than(day.landed)} and ${num(day.live?.now)} went live${than(day.live)}.`)
  }
  // The last whole day, ghosts beside the people and builders who work next to them.
  const whole = list(part.landed?.days).filter((one) => !one.partial && known(one.ghosts)).at(-1)
  if (whole && known(whole.builders)) {
    const all = whole.ghosts + whole.builders + (known(whole.updates) ? whole.updates : 0)
    out.push(`On ${date(whole.at)}, ${num(all)} changes landed: ${num(whole.ghosts)} by ghosts, ${num(whole.builders)} by people and their builders and ${num(whole.updates)} version updates.`)
  }
  const slots = part.at_work?.day?.now
  if (known(slots?.at_work)) {
    out.push(`On average ${num(slots.at_work, 1)} ghosts were at work of ${num(slots.limit, 1)} allowed, read for ${num(slots.known_h, 1)} of the 24 hours.`)
    // The store counts a run whose end it never heard as long as the others were: that part is an estimate.
    if (slots.untold > 0) out.push(`That is an estimate: ${num(slots.untold)} of the runs never told their end${known(part.at_work.usual_run_s) ? ` and count for ${took(part.at_work.usual_run_s)}, the others' mean` : ""}.`)
    if (!places && slots.free_while_ready_h > 0) out.push(`Places stood free for ${hours(slots.free_while_ready_h)} in all while a ready ticket had not started. Why each had not is ${UNKNOWN}.`)
  } else out.push(`How many ghosts were at work is ${UNKNOWN}: ${plain(part.at_work?.reason) || "no tick told it."}`)
  const slowest = list(part.funnel?.day?.now).filter((row) => known(row.p50_s) && row.timed > 0).sort((a, b) => b.p50_s - a.p50_s)[0]
  if (slowest) {
    const label = plain(stepOf(part.funnel.steps, slowest.step)?.label ?? slowest.step, 24)
    out.push(`The slowest step was the way to "${label}": a median of ${took(slowest.p50_s)}, over ${num(slowest.timed)} timed.`)
  }
  const lost = lostOf(part.runs?.day?.now)
  if (lost.length) {
    const all = list(part.runs.day.now).reduce((n, row) => n + (known(row.runs) ? row.runs : 0), 0)
    const most = [...lost].sort((a, b) => b.runs - a.runs)[0]
    out.push(`${num(lost.reduce((n, row) => n + row.runs, 0))} of ${num(all)} runs ended without their work pushed. The most common end: ${plain(most.words)} (${num(most.runs)}, ${hours(most.hours)}).`)
  }
  if (untold(part.runs?.day?.now)) {
    out.push(`No end was ever told for ${num(untold(part.runs.day.now))} more.`)
  }
  const held = part.held?.largest
  if (held) out.push(`The largest hold now: ${num(held.count)} cards, "${plain(held.waits_for, 110).replace(/[.:]$/, "")}". What it costs in starts is ${UNKNOWN}.`)
  return out
}

// How many of `size` cells `value` of `most` fills: at least one for anything above nothing.
export const cells = (value, most, size) => (!known(value) || value <= 0 || !(most > 0) || !size ? 0 : Math.max(1, Math.min(size, Math.round((value / most) * size))))

// The page as rows, each a list of { text, role } (role: a painter's, packages/brand; null is plain ink). `wrap(text,
// width)` breaks words onto lines and `measure(text)` says how wide they are; `time` and `date` write a moment and a
// calendar day. From TWO columns on, the page is two halves side by side.
const TWO = 150
const GAP = 4
export function evaluationRows({ answer, company, columns = 80, unicode = true, time = String, date = String, wrap, measure = (text) => [...text].length }) {
  const glyph = unicode ? BLOCKS.unicode : BLOCKS.ascii
  const two = columns >= TWO
  const width = two ? Math.floor((columns - GAP) / 2) : Math.max(48, Math.min(columns, 110))
  const wide = width >= 74
  const part = evaluationOf(answer, company)
  const left = []
  const right = []
  let rows = left
  const ink = (text, role = null) => ({ text, role })
  const row = (...parts) => rows.push(parts.filter((one) => one.text))
  // Words after `first`, the lines they wrap onto lined up under them.
  const say = (text, first = "") => wrap(text, width - first.length).forEach((line, n) => row(ink((n ? " ".repeat(first.length) : first) + line)))
  const head = (title, note = "") => {
    row()
    const parts = Array.isArray(note) ? note : []
    const beside = !parts.length && note && title.length + note.length + 2 <= width
    row(ink(title, "accent"), ink(beside ? `  ${note}` : "", "muted"), ...parts)
    if (note && !parts.length && !beside) for (const line of wrap(note, width)) row(ink(line, "muted"))
  }
  const name = plain(list(answer?.companies).find((one) => one.slug === company)?.name || company, 40)
  row(ink(`How ${name} is doing`, "brand"), ink(`  read ${time(answer?.generated_at)}`, "muted"))
  row()
  for (const line of readingOf(part, { date })) say(line, "- ")
  if (part?.state !== "ok") return left

  const places = placesOf(part)
  if (places) {
    const kinds = (known(places.ghost_h)
      ? [["ghost_h", glyph.full, "ok", "at work"], ["other_steps_h", glyph.mid, "accent", "other steps"], ["waiting_machine_h", glyph.low, "warn", "waiting"]]
      : [["held_h", glyph.mid, "accent", "held by a run"]]).concat([["empty_ready_h", glyph.free, "muted", "empty, work ready"]])
    head("Places, 24 hours", kinds.flatMap(([, mark, role, words]) => [ink(`  ${mark}`, role), ink(` ${words}`, "muted")]))
    row(...kinds.map(([key, mark, role]) => ink(mark.repeat(cells(places[key], places.places_h, width - 2)), role)))
    row(ink(kinds.map(([key]) => hours(places[key])).join(" + ")), ink(` of ${hours(places.places_h)}`, "muted"))
  }

  const days = list(part.landed?.days)
  if (days.length) {
    // Builders and version updates apart where the store knows who; else one number for everyone else; else not known.
    const split = days.some((day) => known(day.builders))
    const others = days.some((day) => known(day.others))
    const kinds = [["ghosts", glyph.full, "ok"], ...(split ? [["builders", glyph.mid, "accent"], ["updates", glyph.low, "muted"]] : others ? [["others", glyph.mid, "accent"]] : [])]
    const words = { ghosts: "ghosts", builders: "people, builders", updates: "updates", others: "everyone else" }
    head("Landed a day", [...kinds.flatMap(([key, mark, role]) => [ink(`  ${mark}`, role), ink(` ${words[key]}`, "muted")]), ink(others || split ? "" : `; everyone else: ${UNKNOWN}`, "muted")])
    const total = (day) => kinds.reduce((n, [key]) => n + (known(day[key]) ? day[key] : 0), 0)
    const most = Math.max(1, ...days.map(total))
    const room = width - 34
    for (const day of days) {
      row(ink(plain(date(day.at), 7).padEnd(8)), ...kinds.map(([key, mark, role]) => ink(mark.repeat(cells(day[key], most, room)), role)),
        ink(` ${kinds.filter(([key]) => key === "ghosts" || known(day[key])).map(([key]) => num(day[key])).join(" + ")}`), ink(day.partial ? " so far" : "", "muted"))
    }
    // Which repositories the bars count: a ghost's work is known everywhere, everyone else's only where a merge line runs.
    const named = part.landed?.others_split?.repos
    const where = (Array.isArray(named) ? named : []).map((repo) => plain(repo, 40)).filter(Boolean)
    if (others || split) for (const line of wrap(`Counted: ghosts in every repository, everyone else in ${where.length ? where.join(", ") : `some (which: ${UNKNOWN})`}.`, width)) row(ink(line, "muted"))
  }

  const work = part.at_work ?? {}
  const by = list(work.hours)
  if (by.some((hour) => known(hour.at_work))) {
    const most = Math.max(1, ...by.map((hour) => (known(hour.limit) ? hour.limit : 0)))
    const height = (hour) => (known(hour.at_work) ? glyph.ladder[Math.min(7, Math.floor((hour.at_work / most) * 7.99))] : glyph.unknown)
    head("Ghosts at work, by hour", `full height is the limit, ${num(most)}`)
    row(ink(by.map(height).join(""), "ok"), ink(`  now ${num(work.now)} of ${num(work.limit)}, ${num(work.ready)} ready`))
    row(ink(`${time(by[0].at)} to now${by.some((hour) => !known(hour.at_work)) ? `; ${glyph.unknown} is an hour nobody read` : ""}`, "muted"))
  }

  if (two) rows = right
  const funnel = part.funnel ?? {}
  if (list(funnel.steps).length) {
    head("From ready to live", "how many reached each step; median time from the one before")
    const table = (label, day, week) => `${label.padEnd(15)}${[...day, ...(wide ? week : [])].map((text, n) => String(text).padStart([7, 8, 10, 9, 8, 10][n])).join("")}`
    row(ink(table("", ["24 h", "before", "time"], ["7 days", "before", "time"]), "muted"))
    const of = (window, step) => {
      const now = stepOf(window?.now, step)
      return [short(now?.count), short(stepOf(window?.before, step)?.count), step === "ready" ? "" : took(now?.p50_s)]
    }
    for (const { step, label } of list(funnel.steps)) row(ink(table(plain(label, 14), of(funnel.day, step), of(funnel.week, step)).trimEnd()))
  }

  const lost = lostOf(part.runs?.week?.now)
  if (lost.length) {
    head("Runs that ended without their work pushed, 7 days")
    const most = Math.max(...lost.map((one) => one.runs))
    const room = wide ? 14 : 0
    for (const one of lost) {
      row(ink(plain(one.words, 43).padEnd(44)), ink(room ? glyph.full.repeat(cells(one.runs, most, room)).padEnd(room + 1) : "", "warn"), ink(`${num(one.runs).padStart(5)}  ${hours(one.hours)}`))
    }
    if (untold(part.runs.week.now)) row(ink(`No end was ever told for ${num(untold(part.runs.week.now))} more.`, "muted"))
  }

  const held = list(part.held?.now).filter((one) => one.section !== "now")
  if (held.length) {
    head("What holds the open cards now")
    for (const one of held.slice(0, 6)) say(`${plain(one.waits_for)}${NEXT[one.mover] ? ` (next: ${NEXT[one.mover]})` : ""}`, `${num(one.count).padStart(5)}  `)
  }

  head("Machines, 24 hours", "booked: processor, memory")
  const machines = list(part.machines?.machines)
  if (!machines.length) say(plain(part.machines?.reason) || UNKNOWN)
  else {
    const room = wide ? 10 : 0
    const meter = (value) => {
      const full = cells(value, 1, room)
      return [ink(glyph.full.repeat(full)), ink(glyph.free.repeat(room - full), "muted"), ink(`${room ? " " : ""}${share(value).padEnd(room ? 7 : 11)}`)]
    }
    const column = room ? 18 : 11
    row(ink(`${"".padEnd(18)}${"processor".padEnd(column)}${"memory".padEnd(column)}booked now`, "muted"))
    for (const one of machines) row(ink(plain(one.name, 17).padEnd(18)), ...meter(one.cpu), ...meter(one.memory), ink(`${share(one.cpu_booked)}, ${share(one.memory_booked)}`))
  }

  const plans = list(answer?.plans).filter((plan) => plan.family !== "lab")
  if (plans.length) {
    head("Plans")
    const kinds = { week: "week", five_hour: "5 hours", month: "month" }
    for (const plan of plans) {
      const used = list(plan.windows).filter((window) => known(window.used_pct))
        .map((window) => `${kinds[window.kind] ?? plain(window.kind, 12)} ${num(window.used_pct)}% used${window.resets_at ? `, resets ${time(window.resets_at)}` : ""}`)
      const state = plan.state === "spent" ? " (used up)" : plan.state === "benched" ? ` (rests${plan.until ? ` until ${time(plan.until)}` : ""})` : ""
      say(`${used.join("; ") || `use ${UNKNOWN}`}${state}`, plain(plan.name, 21).padEnd(22))
    }
  }

  const next = list(part.unlocks?.next)
  if (next.length) {
    head("The next unlocks", "by hours lost in 7 days")
    next.forEach((one, n) => {
      const ticket = one.ticket ? `Ticket: ${plain(one.ticket.title, 90)}` : "No ticket yet."
      say(`${plain(one.label)}: ${hours(one.hours)} ${one.loss === "wait" ? "of finished work waiting" : "of ghosts' places"}. ${ticket}`, `${n + 1}. `)
    })
  }
  if (!two) return left
  // The right half starts beside the reading, under the page's own first line.
  if (!right[0]?.length) right.shift()
  return Array.from({ length: Math.max(left.length, right.length + 2) }, (_, n) => {
    const [one = [], other = []] = [left[n], right[n - 2]]
    if (!other.length) return one
    return [...one, ink(" ".repeat(Math.max(1, width + GAP - measure(one.map(({ text }) => text).join(""))))), ...other]
  })
}

// The same, as painted lines for a terminal's output.
export const evaluationLines = ({ paint = (_role, text) => text, ...page }) => evaluationRows(page).map((row) => row.map(({ text, role }) => (role ? paint(role, text) : text)).join(""))

const zoned = (options, zone) => {
  const format = new Intl.DateTimeFormat("en-US", { ...options, timeZone: zone })
  return (at) => (Number.isFinite(Date.parse(at ?? "")) ? format.format(new Date(at)) : "at an unknown time")
}
// How the page writes a moment (in `zone`, else this computer's) and one of the store's calendar days, which is
// written as it is, in no zone.
export const evaluationTimes = (zone) => ({
  time: zoned({ weekday: "short", hour: "numeric", minute: "2-digit" }, zone),
  date: zoned({ month: "short", day: "numeric" }, "UTC"),
})

export const evaluationRoute = (company) => `/v1/evaluation?companies=${encodeURIComponent(company)}`

// The answer behind the page, through a page's `get(route)`; `unavailable` where the store is too old for it.
export async function readEvaluation({ get, company }) {
  return get(evaluationRoute(company)).catch((failure) => {
    if (failure?.code === "not_found") return { unavailable: "This session store can't evaluate yet: it needs a newer version." }
    throw failure
  })
}
