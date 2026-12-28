// What the Company panel and the Tickets view show, from two answers of your company's session store: its
// statistics (GET /v1/stats) and its Command Center (GET /v1/command), as the agents repository's
// docs/sessions.md has them. Pure: no clock of its own, no network, so every rule here is tested.
//
// Health, in three words a screen colours:
//   healthy  work passes through as fast as it goes live
//   slow     a stage holds at least a quarter of a day's work
//   blocked  a stage holds a day's work or more, or nothing went live this week while work waits there
// A day's work is how many changes went live a day over the window's whole days (the store's flow
// `fully_done`), so the rule scales with the company. A stage with nothing in it is `idle`; one the store
// cannot count is `unknown`, never a zero.

import { facesOf } from "./faces.js"

export const HEALTH = ["healthy", "slow", "blocked", "idle", "unknown"]

// From ticket to live, in the order a change meets them. `from`: where the count comes from.
export const STAGES = [
  { key: "queued", label: "Queued", hint: "Cards waiting for a free ghost or a free account", from: "command" },
  { key: "working", label: "Working", hint: "Ghosts on a card now", from: "command" },
  { key: "review", label: "Review", hint: "Changes waiting at review", from: "flow" },
  { key: "merge", label: "Merge", hint: "Changes waiting in the merge line", from: "flow" },
  { key: "pin", label: "Lab pin", hint: "Merged, waiting for the lab to pin the new build", from: "flow" },
  { key: "roll", label: "Roll-out", hint: "Pinned, rolling out where it runs", from: "flow" },
  { key: "publish", label: "Publish", hint: "Merged, waiting for the next release", from: "flow" },
  { key: "check", label: "Check", hint: "Live, its Done-when check running", from: "flow" },
  { key: "live", label: "Live", hint: "Went live today: runs where it ships and its Done-when passed", from: "flow" },
]

// Who moves a card next (the store's `mover`), in words.
export const MOVERS = {
  ghost: "a ghost",
  reviewer: "the reviewer",
  queue: "the queue",
  ticket: "another ticket",
  vector: "VECTOR",
  builder: "a builder",
  doctor: "the shift doctor",
  schedule: "its schedule",
  founder: "you",
  nobody: "nobody",
}
export const moverWords = (mover) => MOVERS[mover] ?? "someone"

// The movers whose cards move by themselves: never the biggest blocker.
const MOVING = new Set(["ghost", "reviewer", "schedule"])
const WINDOW_MS = { seven_day: 7 * 86_400_000, five_hour: 5 * 3_600_000 }
const STALE_READING_S = 3 * 3600

const count = (block) => (block && Number.isInteger(block.count) ? block.count : null)
const forCompany = (company) => (row) => !company || !row?.company || row.company === company

// How many changes went live a day, over the window's whole days; null when there is none.
export function livePerDay(stats, company = null) {
  const flow = stats?.flow
  if (!flow || flow.state !== "ok" || !Array.isArray(flow.series)) return null
  const whole = flow.series.filter(forCompany(company)).filter((bucket) => !bucket.partial)
  if (!whole.length) return null
  return whole.reduce((sum, bucket) => sum + (count(bucket.fully_done) ?? 0), 0) / whole.length
}

export function healthOf(n, perDay) {
  if (n === null || n === undefined) return "unknown"
  if (n === 0) return "idle"
  if (!perDay) return "blocked"
  const days = n / perDay
  return days < 0.25 ? "healthy" : days < 1 ? "slow" : "blocked"
}

// The open cards by who moves them and what they wait for: the store's `held_counts` (every card, not the 50
// listed), else counted from the lists it sent.
export function heldOf(command, company = null) {
  if (Array.isArray(command?.held_counts)) return command.held_counts.filter(forCompany(company))
  const counts = new Map()
  for (const section of ["now", "others", "not_yet"]) {
    for (const card of command?.[section] ?? []) {
      if (!forCompany(company)(card)) continue
      const key = `${section}\u0000${card.mover ?? "unknown"}\u0000${card.waits_for ?? ""}`
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
  }
  return [...counts].map(([key, n]) => {
    const [section, mover, waits_for] = key.split("\u0000")
    return { company, section, mover, waits_for, count: n }
  })
}

// The one thing holding the most cards that won't move by themselves: the largest group of open cards,
// now or on someone else's lane, whose mover is not a ghost, the reviewer or a schedule, and not the plain
// queue ("Queued: starts when a ghost is free" is the queue working).
export function biggestBlocker(held) {
  const stuck = held.filter((row) => ["now", "others"].includes(row.section) && !MOVING.has(row.mover) && !(row.mover === "queue" && /^Queued\b/.test(row.waits_for ?? "")))
  if (!stuck.length) return null
  const top = stuck.reduce((best, row) => (row.count > best.count ? row : best))
  return { count: top.count, words: plainWords(top.waits_for) || `Waits for ${moverWords(top.mover)}`, mover: top.mover, who: moverWords(top.mover) }
}

// One account of the writers' room: how much of its window it used against how much of the window passed.
export function writerOf(account, now) {
  const used = Number.isFinite(account?.used_pct) ? account.used_pct : null
  const length = WINDOW_MS[account?.window] ?? null
  const resets = Date.parse(account?.resets_at ?? "")
  const pace = length && Number.isFinite(resets) ? Math.round(Math.min(1, Math.max(0, (now - (resets - length)) / length)) * 100) : null
  const benched = account?.benched_until && Date.parse(account.benched_until) > now
  const health = benched ? "blocked" : used === null ? "unknown" : used >= 100 ? "blocked" : pace !== null && used > pace + 10 ? "slow" : "healthy"
  const age = account?.week?.age_s ?? null
  return {
    label: account?.label || "An account",
    engine: account?.engine ?? null,
    used,
    pace,
    health,
    benched: Boolean(benched),
    resetsAt: Number.isFinite(resets) ? new Date(resets).toISOString() : null,
    stale: age !== null && age > STALE_READING_S,
  }
}

// One plan of the store's subscriptions list (GET /v1/plans, the desktop's "use and pace"): a Claude account or the
// ChatGPT plan by its week, a Copilot account by its month of credits (the gateway's estimate). A plan the store
// has no reading of is `reported: false`, never a zero. The lab's own models are free and not a writer's limit.
export function writerOfPlan(plan, now) {
  const window = (plan?.windows ?? []).find((one) => one.kind === "week" || one.kind === "month") ?? null
  const resets = Date.parse(window?.resets_at ?? "")
  let start = null
  if (Number.isFinite(resets)) {
    if (window.kind === "month") {
      // The same day a month before, or that month's last day when it is shorter (31 March from 28 February).
      const at = new Date(resets)
      const year = at.getUTCMonth() === 0 ? at.getUTCFullYear() - 1 : at.getUTCFullYear()
      const month = (at.getUTCMonth() + 11) % 12
      const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
      start = Date.UTC(year, month, Math.min(at.getUTCDate(), last), at.getUTCHours(), at.getUTCMinutes(), at.getUTCSeconds())
    } else start = resets - WINDOW_MS.seven_day
  }
  const used = Number.isFinite(window?.used_pct) ? window.used_pct : null
  const pace = start !== null && resets > start ? Math.round(Math.min(1, Math.max(0, (now - start) / (resets - start))) * 100) : null
  const benched = plan?.state === "benched"
  const health = benched || plan?.state === "spent" ? "blocked" : used === null ? "unknown" : used >= 100 ? "blocked" : pace !== null && used > pace + 10 ? "slow" : "healthy"
  const asOf = Date.parse(plan?.as_of ?? "")
  return {
    // Short enough for the sidebar: "Claude, account 4" reads "Claude 4". Copilot says what it counts: the store's
    // reading is the lab gateway's estimate of the lab's own use (the shift doctor's `plans.copilot`). The account's
    // total, the owner's editor included, is on GitHub's billing page; reading it would take the owner's own billing
    // token, which ghost does not use.
    label: plan?.family === "copilot" ? "Copilot (lab use)" : (plan?.name || "A plan").replace(/^Claude, account (\d+)$/, "Claude $1"),
    scope: plan?.family === "copilot" ? "lab" : null,
    engine: plan?.family ?? null,
    used,
    pace,
    health,
    benched,
    reported: plan?.state !== "unknown" && used !== null,
    window: window?.kind ?? null,
    credits: window?.unit === "credits" && Number.isFinite(window.used) ? { used: window.used, limit: Number.isFinite(window.limit) ? window.limit : null } : null,
    estimate: plan?.estimate === true,
    resetsAt: Number.isFinite(resets) ? new Date(resets).toISOString() : null,
    stale: Number.isFinite(asOf) && now - asOf > STALE_READING_S * 1000,
  }
}

// VECTOR's record: what the lab's coordinating agent did for this company and why, newest first, in its own
// sentences. { mode, lines: [{ at, text, title, url, kind }] }, or null for a store without one, or one
// where VECTOR has never been on. A ticket is named by its title, never its key.
const VECTOR_MODES = {
  watch: "Watching: it writes down what it would ask, and asks nothing yet",
  on: "Coordinating: it asks the Leads and the queue to move what stands still",
}
// As many whole sentences of a line as fit in `most` characters, at least the first: a screen with little room ends
// where a sentence does. A stop inside a ticket's name (“…”) is not one.
export function wholeSentences(text, most) {
  let quoted = false
  let end = 0
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "“") quoted = true
    else if (text[i] === "”") quoted = false
    else if (!quoted && /[.!?]/.test(text[i]) && (i + 1 === text.length || text[i + 1] === " ")) {
      if (end && i + 1 > most) break
      end = i + 1
    }
  }
  return end ? text.slice(0, end) : text
}
// A store's words as one plain line: no terminal controls, no marks that turn the direction of writing, no more than `most`.
const COLOURS = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)?)/g
const bareLine = (value, most) => (typeof value === "string" ? value.slice(0, most).replace(COLOURS, "").replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, " ") : "")
const plainLine = (value, most) => plainWords(bareLine(value, most))
const pageOf = (link) => {
  const url = typeof link === "string" && link.length <= 2000 && URL.canParse(link) ? new URL(link) : null
  return url?.protocol === "https:" && !url.username && !url.password ? url.href : null
}
export function vectorView(answer, company = null) {
  if (!Array.isArray(answer?.record) || (company && typeof answer.company === "string" && answer.company !== company)) return null
  const lines = answer.record
    .slice(0, 200)
    .filter((row) => row && typeof row === "object")
    .map((row) => {
      const title = plainLine(row.title, 200) || null
      const ref = typeof row.ref === "string" && /^[A-Z][A-Z0-9]{0,11}-[0-9]{1,9}$/.test(row.ref) ? row.ref : null
      // The name goes in before the cleaning, which takes a session's number (GS-12) out.
      const name = title ? `“${title}”` : ref?.startsWith("GS-") ? "a ghost's work" : "a ticket"
      const line = bareLine(row.line, 600)
      return {
        at: typeof row.at === "string" && Number.isFinite(Date.parse(row.at)) ? row.at : null,
        text: plainWords(ref ? line.replace(new RegExp(`\\b${ref}\\b`, "g"), () => name) : line),
        title,
        kind: typeof row.kind === "string" ? row.kind : null,
        url: pageOf(row.link),
      }
    })
    .filter((row) => row.text)
  if (!lines.length && !VECTOR_MODES[answer.mode]) return null
  return { mode: answer.off_by_an_owner ? "Switched off by an owner" : (VECTOR_MODES[answer.mode] ?? "Off"), lines }
}

// The Company panel: { company, name, stages, perDay, blocker, line, writers, needsYou, vector }.
export function companyView({ stats, command, plans = null, vector = null, company = null, now = Date.now() }) {
  const held = heldOf(command, company)
  const sum = (section, mover) => held.filter((row) => row.section === section && row.mover === mover).reduce((n, row) => n + row.count, 0)
  const perDay = livePerDay(stats, company)
  const flowOk = stats?.flow?.state === "ok"
  const middle = stats?.flow?.middle ?? {}
  const series = (stats?.flow?.series ?? []).filter(forCompany(company))
  const today = series.length ? series[series.length - 1] : null
  // Cards counted only from an answer that has them: held_counts, or the lists themselves.
  const cardsKnown = Array.isArray(command?.held_counts) || Array.isArray(command?.now)
  const counts = {
    queued: cardsKnown ? sum("now", "queue") : null,
    working: cardsKnown ? sum("now", "ghost") : null,
    live: flowOk && today ? count(today.fully_done) : null,
  }
  for (const key of ["review", "merge", "pin", "roll", "publish", "check"]) counts[key] = flowOk ? count(middle[key]) : null
  const stages = STAGES.map((stage) => {
    const n = counts[stage.key]
    let health = healthOf(n, perDay)
    if (stage.key === "working") health = n === null ? "unknown" : n > 0 ? "healthy" : counts.queued ? "blocked" : "idle"
    if (stage.key === "live") health = n === null ? "unknown" : n > 0 ? "healthy" : "idle"
    return { key: stage.key, label: stage.label, hint: stage.hint, count: n, health }
  })
  const accounts = stats?.accounts?.state === "ok" ? (stats.accounts.accounts ?? []).filter(forCompany(company)) : null
  const named = (command?.companies ?? []).find((row) => row?.slug === company)?.name
  return {
    company,
    name: typeof named === "string" && named.trim() ? named.trim() : company,
    stages,
    perDay: perDay === null ? null : Math.round(perDay * 10) / 10,
    blocker: cardsKnown ? biggestBlocker(held) : null,
    line: { count: counts.merge, health: stages.find((stage) => stage.key === "merge").health },
    // The store's subscriptions list when it has one (every plan, Copilot included), else the statistics' accounts.
    writers: Array.isArray(plans?.plans) ? plans.plans.filter((plan) => plan.family !== "lab").map((plan) => writerOfPlan(plan, now)) : accounts ? accounts.map((account) => writerOf(account, now)) : null,
    needsYou: Number.isInteger(command?.counts?.needs_you) ? command.counts.needs_you : null,
    // Every open card counted by who moves it and what it waits for (Next Turn reads the clock's waits from it).
    held,
    vector: vectorView(vector, company),
    // The last report on the fleet, as it reads at a given moment: it grows old while a window stands open.
    fleet: (at) => facesOf({ stats, company, now: at }),
  }
}

// A card's title with the tracker key and session number some titles end with taken out ("… (ACME-12)"):
// names on the screen, ids only behind a copy action.
const TAIL_ID = /\s*\((?:[A-Z][A-Z0-9]{0,11}-[0-9]+|GS-[0-9]+|#[0-9]+)[^)]*\)\s*$/
// Session numbers, session ids and hashes (7 to 64 hex characters with a digit in them, as a commit or a key).
const ANY_ID = /\b(?:GS-[0-9]+|ses_[0-9a-z]{26}|(?=[0-9a-f]*[0-9])[0-9a-f]{7,64})\b/gi
// Names, never ids: the store's sentences that name another ticket or a pull request ("Waits for ACME-540 to be
// done", "Waits for acme/app#12 to land") read as what it is; the card's own key stays behind the copy action.
// Only those sentences: a version or a standard in a title ("GPT-6", "UTF-8") is not a ticket.
const WAITS_FOR_TICKET = /\bWaits for ([A-Z][A-Z0-9]{0,11}-[0-9]+) to be done\b/g
const WAITS_FOR_PR = /\bWaits for (?:[A-Za-z0-9][A-Za-z0-9-]{0,38}\/)?([A-Za-z0-9._-]{1,100})#[0-9]+ to land\b/g
export function plainWords(text) {
  return String(text ?? "")
    .replace(TAIL_ID, "")
    .replace(WAITS_FOR_TICKET, "Waits for another ticket to be done")
    .replace(WAITS_FOR_PR, "Waits for a pull request in $1 to land")
    .replace(ANY_ID, "")
    .replace(/\s+/g, " ")
    .trim()
}
const refOf = (card) => String(card?.title ?? "").match(/\(([A-Z][A-Z0-9]{0,11}-[0-9]+)\)\s*$/)?.[1] ?? null

// One card of the Tickets view. `open`: where Enter takes you: its tracker or pull request page when the
// store has one, else its page in the company's app (a route, `/c/<company>/s/<session>`).
export function cardOf(card) {
  return {
    title: plainWords(card.title) || "A card with no title",
    state: plainWords(card.phrase || card.why || card.waits_for) || null,
    waitsFor: plainWords(card.waits_for) || null,
    mover: card.mover ?? null,
    next: moverWords(card.mover),
    ghost: typeof card.ghost === "string" ? card.ghost : (card.ghost?.id ?? null),
    since: card.since ?? card.at ?? null,
    url: /^https:\/\//.test(card.url ?? "") ? card.url : null,
    route: /^\/c\/[a-z0-9-]+\/s\/[A-Za-z0-9_]+/.test(card.open ?? "") ? card.open : null,
    ref: refOf(card),
  }
}

// The Tickets view: the company's open cards in three groups, each with the true count beside the ones listed.
//   now      work moving: a ghost, the reviewer, the queue or a schedule moves it next
//   waiting  on someone: grouped by who moves it next (you first, then VECTOR, the builders, the doctor...)
//   not_yet  parked: waits for another ticket, a merge or a date
export function ticketsView(command, company = null) {
  const held = heldOf(command, company)
  const total = (section) => held.filter((row) => row.section === section).reduce((n, row) => n + row.count, 0)
  const listed = (section) => (command?.[section] ?? []).filter(forCompany(company)).map(cardOf)
  const needs = (command?.needs_you ?? []).filter(forCompany(company)).map((card) => ({ ...cardOf({ ...card, mover: "founder" }) }))
  const others = listed("others")
  const order = ["founder", "vector", "builder", "doctor", "ticket", "queue", "nobody"]
  // Every mover with cards waiting on it, listed or not: the store lists 50, held_counts counts them all.
  const byMover = new Map(held.filter((row) => row.section === "others").map((row) => [row.mover, []]))
  if (needs.length || command?.counts?.needs_you) byMover.set("founder", [])
  for (const card of [...needs, ...others]) {
    if (!byMover.has(card.mover)) byMover.set(card.mover, [])
    byMover.get(card.mover).push(card)
  }
  const waiting = [...byMover]
    .sort(([a], [b]) => (order.indexOf(a) === -1 ? 99 : order.indexOf(a)) - (order.indexOf(b) === -1 ? 99 : order.indexOf(b)))
    .map(([mover, cards]) => {
      const all = mover === "founder" ? (command?.counts?.needs_you ?? cards.length) : held.filter((row) => row.section === "others" && row.mover === mover).reduce((n, row) => n + row.count, 0)
      return { mover, who: moverWords(mover), cards, total: Math.max(all, cards.length) }
    })
  const now = listed("now")
  const notYet = listed("not_yet")
  // An answer with no cards in it says nothing about how many there are: null, never zero.
  const known = Array.isArray(command?.held_counts) || Array.isArray(command?.now)
  const or = (n) => (known ? n : null)
  return {
    groups: [
      { key: "now", title: "Now", cards: now, total: or(Math.max(total("now"), now.length)) },
      { key: "waiting", title: "Waiting on", movers: waiting, total: or(waiting.reduce((n, group) => n + group.total, 0)) },
      { key: "not_yet", title: "Not yet", cards: notYet, total: or(Math.max(total("not_yet"), notYet.length)) },
    ],
  }
}
