// Coming back to a session: first what waits for the person, then what changed while they were away, a line for each thing.
// Away is only what a record says: the terminal lost the focus, or the session was last on the screen then. A quiet
// keyboard alone is not being away. Pure: tui.jsx draws it.
import { firstLine } from "../../../packages/session/src/index.js"
import { getJob } from "../../../packages/jobs/src/index.js"
import { active, counted } from "./crew.js"
import { sentBy } from "./senders.js"
import { standing, stopsOf } from "./trail.js"

export const AWAY_MS = 5 * 60_000
export const LINES = 6
const KEPT = 60 // sessions whose last look is remembered

// What is remembered of a look at a session: when, where its work stood, and what waited for the person.
export const lookOf = (at, { items = [], needs = [] } = {}) => ({ at, work: Object.fromEntries(items.filter((item) => item.status).map((item) => [item.key, stateOf(item)])), needs: needs.map((need) => need.key) })
const stateOf = ({ status }) => `${status.step}${status.blocked ? " !" : ""}`
// A reading that failed says nothing about the work: what was known of it stays.
export function remember(looks, session, look, { work = true, needs = true } = {}) {
  const before = looks[session]
  const now = { ...look, work: work ? look.work : before?.work ?? {}, needs: needs ? look.needs : before?.needs ?? [] }
  return Object.fromEntries([...Object.entries(looks).filter(([id]) => id !== session), [session, now]].sort(([, a], [, b]) => b.at - a.at).slice(0, KEPT))
}

// The company's cards that wait for the person, each once.
export const needsOf = (groups = []) =>
  (groups.find((group) => group.key === "waiting")?.movers ?? []).filter((mover) => mover.mover === "founder").flatMap((mover) => mover.cards)
    .map((card) => ({ key: card.route ?? card.url ?? card.title, title: card.title, words: card.state, at: Date.parse(card.since ?? "") || null, open: card.url || card.route ? { url: card.url, route: card.route } : null }))

// Markdown's signs taken off, and the first sentence.
const sentence = (text) => {
  const line = firstLine(String(text).replace(/^\s*(?:[-*>#]+|\d+\.)\s+/gm, "").replace(/\*\*|__|`/g, ""))
  return line.match(/^.{12,}?[.!?](?=\s|$)/)?.[0] ?? line
}

// What changed between `from` and `to`: { answer, lines }.
//   answer  { text, open }: the Lead's last word, when it came in between
//   lines   { at, who, title, words, open, bad }, oldest first: work (`key`: the item's), helpers by their task, and who
//           else wrote
// `look`: what is remembered of the last look; `items`: the work feed's; `helpers`: the crew's (crew.js).
export function changesOf({ from, to, look = null, messages = [], items = [], helpers = [], session = null, titleOf = (item) => item.title ?? "Work" }) {
  const within = (at) => typeof at === "number" && at > from && at <= to
  const lines = []
  for (const item of items) {
    if (!item.status) continue
    const stops = stopsOf(item)
    const now = stateOf(item)
    const before = look?.work?.[item.key]
    const at = stops.findLast((stop) => stop.state !== "open" && within(stop.at))?.at ?? null
    // Known before: it stands elsewhere now. Not known: only what a record dates in between, and no mere filing.
    if (before !== undefined ? before === now : at === null || (item.status.step === "filed" && !item.status.blocked)) continue
    const { label, note } = standing(stops)
    // When it got where it stands, by its record: never an earlier step's time.
    const moved = stops.findLast((stop) => stop.state !== "open")?.at ?? null
    lines.push({ key: item.key, at: moved, who: item.status.blocked ? "Blocked" : ["merged", "pinned", "live"].includes(item.status.step) ? "Lab" : getJob(String(item.ghost ?? "").replaceAll("_", "-"))?.character ?? "Work", title: titleOf(item), words: item.status.blocked ?? [label, note].filter(Boolean).join(" · "), bad: Boolean(item.status.blocked), open: item.open ?? null })
  }
  const tasks = new Map()
  for (const helper of helpers) {
    if (active(helper) || !within(helper.ended)) continue
    const title = helper.task?.title ?? helper.topic ?? helper.short
    tasks.set(title, [...(tasks.get(title) ?? []), helper])
  }
  for (const [title, ended] of tasks) lines.push({ at: Math.max(...ended.map((helper) => helper.ended)), who: ended.length === 1 ? ended[0].short.split(" · ").at(-1) : "Crew", title, words: counted(ended).replaceAll(" · ", ", "), bad: false, open: ended.length === 1 ? { session: ended[0].id } : null })
  const wrote = new Map()
  for (const message of messages) {
    const sent = message.type === "synthetic" && within(message.time?.created) ? sentBy(message.metadata) : null
    if (sent && ["session", "script", "member"].includes(sent.from.kind)) wrote.set(sent.from.name, [...(wrote.get(sent.from.name) ?? []), { message, sent }])
  }
  for (const [who, all] of wrote) {
    const { message, sent } = all.at(-1)
    lines.push({ at: message.time.created, who, title: firstLine(sent.said), words: all.length > 1 ? `${all.length} messages` : "", bad: false, open: { ask: { session, message: message.id } } })
  }
  const last = messages.findLast((message) => message.type === "assistant" && message.finish && !["tool-calls", "unknown"].includes(message.finish) && within(message.time?.completed))
  const text = (last?.content ?? []).findLast((part) => part.type === "text" && part.text?.trim())?.text
  return { answer: text ? { text: sentence(text), at: last.time.completed, open: { ask: { session, message: last.id } } } : null, lines: lines.sort((a, b) => (a.at ?? 0) - (b.at ?? 0)) }
}

// Whether there is something to come back to: a change, or something that waits for the person and didn't before.
export const fresh = ({ answer, lines }, needs, look) => Boolean(answer || lines.length || needs.some((need) => !(look?.needs ?? []).includes(need.key)))

// "3 hours", "12 minutes"
export function span(ms) {
  const minutes = Math.max(1, Math.round(ms / 60_000))
  const [n, word] = minutes < 90 ? [minutes, "minute"] : minutes < 36 * 60 ? [Math.round(minutes / 60), "hour"] : [Math.round(minutes / 1440), "day"]
  return `${n} ${word}${n === 1 ? "" : "s"}`
}
