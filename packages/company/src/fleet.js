import { plainWords } from "./view.js"

// The /fleet view's data (its picture is maze.js): every ghost or builder at work, each on the track from ticket to live, at the stop its
// work has reached, and how many cards wait at each stop. From the same answers as the rest (the Command Center's
// cards, the store's flow, and this session's own work). Pure: the view animates; this only says where.

export const STOPS = [
  { key: "ticket", label: "ticket" },
  { key: "writing", label: "writing" },
  { key: "pr", label: "PR" },
  { key: "review", label: "review" },
  { key: "ci", label: "CI" },
  { key: "line", label: "merge line" },
  { key: "live", label: "live" },
]
// Names, never ids: the Company view's own wording, and a builder's id taken out.
// A title that is only a ticket's key is no name at all.
const name = (title) => {
  if (typeof title !== "string") return null
  const words = plainWords(title.replace(/\bbld_[0-9a-z]{4,}\b/g, ""))
  return words && !/^[A-Z][A-Z0-9]{0,11}-[0-9]+$/.test(words) ? words : null
}

// A card's stop, from the words the store gives its state (phrase) and who moves it next.
export function stopOfCard(card) {
  const words = `${card?.phrase ?? card?.state ?? ""}`.toLowerCase()
  if (card?.mover === "reviewer" || /review/.test(words)) return "review"
  if (/merg/.test(words)) return "line"
  if (/check|\bci\b/.test(words)) return "ci"
  if (/pull request/.test(words)) return "pr"
  // A ghost has it, and the store gives no step ("A ghost is on it"): counted with the ones a ghost works on.
  if (/writ|fix|build|work|sandbox/.test(words) || (card?.mover === "ghost" && !/start|queue/.test(words))) return "writing"
  return "ticket"
}

// A work item's stop (work.js steps), folded onto the track's seven: merged and pinned are still on their way.
const FROM_STEP = { filed: "ticket", started: "ticket", writing: "writing", pr: "pr", review: "review", ci: "ci", line: "line", merged: "line", pinned: "line", live: "live" }
export const stopOfStep = (step) => FROM_STEP[step] ?? "ticket"

// One word for why it is blocked: what a glance needs; the whole reason is on hover.
export function blockedWord(reason) {
  const text = String(reason ?? "").toLowerCase()
  if (!text) return null
  if (/^ci failed|check/.test(text)) return "CI"
  if (/merge line (red|held)/.test(text)) return text.includes("held") ? "held" : "red"
  if (/taken out|dequeued|lost/.test(text)) return "dequeued"
  if (/stuck/.test(text)) return "stuck"
  if (/question|asks/.test(text)) return "question"
  if (/fail/.test(text)) return "failed"
  if (/stopp/.test(text)) return "stopped"
  return text.split(/\W+/).find(Boolean) ?? "blocked"
}

// { stops: [{ key, label, count, busy }], ghosts: [{ key, job, title, stop, waiting, blocked, reason, mine, liveAt }] }.
//   busy: more waits there than goes live in a day.
//   counts: the cards and changes waiting at each stop (queued and working from the cards, the middle from the
//   flow, live today), the same numbers as the Company block.
//   ghosts: this session's own work first (all of it, `mine`), then the company's cards moving now (a ghost, the
//   reviewer), at most `most` in all.
export function fleetView({ view = null, tickets = null, work = [], most = 24 } = {}) {
  const stage = (key) => view?.stages?.find((one) => one.key === key)?.count ?? null
  const counts = {
    ticket: stage("queued"),
    writing: stage("working"),
    pr: null,
    review: stage("review"),
    ci: null,
    line: stage("merge"),
    live: stage("live"),
  }
  const mine = work.map((item) => ({
    key: item.key,
    route: item.open?.route ?? null,
    job: item.ghost ?? (item.kind === "builder" ? "builder" : null),
    title: name(item.title),
    stop: stopOfStep(item.status?.step),
    // Waiting at its step, for a review, or behind others in the merge line.
    waiting: Boolean(item.status?.waiting) || item.status?.step === "review" || (item.status?.step === "line" && /^waiting/.test(item.status?.detail ?? "")),
    blocked: item.status?.blocked ? blockedWord(item.status.blocked) : null,
    reason: item.status?.blocked ?? item.status?.detail ?? null,
    mine: true,
    liveAt: item.times?.live ?? null,
  }))
  const now = tickets?.groups?.find((group) => group.key === "now")?.cards ?? []
  const moving = now
    .filter((card) => ["ghost", "reviewer"].includes(card.mover))
    .map((card, at) => ({
      // Its session, else its page, else its place in the list: never its title (two cards can share one).
      key: card.route ?? card.url ?? `now:${at}`,
      route: card.route ?? null,
      job: card.ghost ?? null,
      title: name(card.title),
      stop: stopOfCard(card),
      waiting: card.mover === "reviewer" || /^waiting/i.test(card.state ?? ""),
      blocked: null,
      reason: card.state ?? null,
      mine: false,
    }))
  // The same work once: a card whose session is one of this session's own items is that item.
  // Two of this session's own items that came to the same session (a builder and its pull request) are one ghost.
  const seen = new Set()
  const once = (one) => !one.route || (seen.has(one.route) ? false : (seen.add(one.route), true))
  const own = mine.filter(once)
  const ghosts = [...own, ...moving.filter(once)].slice(0, Math.max(own.length, most))
  // The store counts no stop for open pull requests or checks: there, the ghosts known to be at it.
  for (const key of ["pr", "ci"]) counts[key] = ghosts.filter((one) => one.stop === key).length || null
  const slow = (key) => view?.stages?.find((one) => one.key === key)?.health === "blocked"
  const busy = { ticket: slow("queued"), review: slow("review"), line: slow("merge") }
  return { stops: STOPS.map((stop) => ({ ...stop, count: counts[stop.key], busy: Boolean(busy[stop.key]) })), ghosts }
}
