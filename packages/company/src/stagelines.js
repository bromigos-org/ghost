import { plainWords } from "./view.js"

// Stage Lines: a railway time-distance graph of the work. Stages down, time across, one line per ticket, so a flat
// stretch is time spent waiting at a stage and a line going back up is a retry. From each sampled session's own
// events (GET /v1/t/<company>/sessions/<id>/events, in order, each with its time), the stage each state change put
// it at. Pure apart from `readStageLines`, which asks the store.

export const LINE_STAGES = [
  { key: "ticket", label: "Ticket" },
  { key: "writing", label: "Writing" },
  { key: "pr", label: "PR" },
  { key: "review", label: "Review" },
  { key: "ci", label: "CI" },
  { key: "line", label: "Merge line" },
  { key: "pin", label: "Lab pin" },
  { key: "roll", label: "Roll-out" },
  { key: "publish", label: "Publish" },
  { key: "check", label: "Check" },
  { key: "live", label: "Live" },
]
export const LINE_STAGE_AT = Object.fromEntries(LINE_STAGES.map((stage, index) => [stage.key, index]))
export const LINE_WINDOW_MS = 60 * 60_000
export const LINE_SAMPLE = 8

// The stage one event puts its session at, or null when it says nothing about where the work stands.
export function stageOfEvent(event) {
  const payload = event?.payload ?? {}
  switch (event?.type) {
    case "state.changed": {
      const flow = payload.flow_step
      // Merged and waiting for the lab's pin (pin), rolling out, waiting to publish, its Done-when being checked, live.
      if (["pin", "roll", "publish", "check", "live"].includes(flow)) return flow
      if (flow === "merge") return "line"
      if (flow === "review") return "review"
      const words = `${payload.phrase ?? ""}`.toLowerCase()
      if (/review/.test(words)) return "review"
      if (/merg/.test(words)) return "line"
      if (/check/.test(words)) return "ci"
      if (/pull request/.test(words)) return "pr"
      if (/writ|fix|build/.test(words) || payload.lane === "working") return "writing"
      if (["queued", "not_yet", "proposed"].includes(payload.lane) || /queue|start/.test(words)) return "ticket"
      return null
    }
    case "attempt.started":
      return payload.mode === "review" || payload.workflow === "review" ? "review" : "writing"
    case "review.verdict":
      return "review"
    case "pr.opened":
      return "pr"
    case "pr.merged":
      return "pin"
    default:
      return null
  }
}

// One line: [{ at, stage }] in time order, each a change of stage (a repeat of the same stage is no point), from the
// stage it stood at when the window began (its last change before it) to now.
export function stageLineOf(events, { from, now }) {
  const changes = (events ?? [])
    .map((event) => ({ at: Date.parse(event.occurred_at ?? ""), stage: stageOfEvent(event) }))
    .filter((one) => one.stage && Number.isFinite(one.at) && one.at <= now)
    .sort((a, b) => a.at - b.at)
  const before = changes.filter((one) => one.at < from).at(-1)
  const points = before ? [{ at: from, stage: before.stage }] : []
  for (const one of changes.filter((change) => change.at >= from)) if (points.at(-1)?.stage !== one.stage) points.push(one)
  return points
}

// The graph: { from, now, stages, lines: [{ key, title, ghost, points, retries }] }. A retry is a step back up the
// stages (review back to writing, a merge line back to CI).
export function stageLines({ sessions = [], now, window = LINE_WINDOW_MS }) {
  const from = now - window
  const lines = sessions
    .map((session) => {
      const points = stageLineOf(session.events, { from, now })
      const retries = points.filter((point, index) => index > 0 && LINE_STAGE_AT[point.stage] < LINE_STAGE_AT[points[index - 1].stage]).length
      return { key: session.key, title: session.title ?? null, ghost: session.ghost ?? null, points, retries }
    })
    .filter((line) => line.points.length)
  return { from, now, stages: LINE_STAGES, lines }
}

// A title for the screen: names, never ids (a builder's id out; a title that is only a ticket's key is none).
const named = (title) => {
  if (typeof title !== "string") return null
  const words = plainWords(title.replace(/\bbld_[0-9a-z]{4,}\b/g, ""))
  return words && !/^[A-Z][A-Z0-9]{0,11}-[0-9]+$/.test(words) ? words : null
}

// Which sessions to draw: this session's own work first, then the company's cards moving now, at most `most`, and
// only those the store has a session for.
export function stageSampleOf({ work = [], tickets = null, most = LINE_SAMPLE }) {
  const routeId = (route) => /^\/c\/[a-z0-9-]+\/s\/(ses_[A-Za-z0-9]+)/.exec(route ?? "")?.[1] ?? null
  const picked = new Map()
  for (const item of work) {
    const id = item.sessionId ?? routeId(item.open?.route)
    if (id && !picked.has(id)) picked.set(id, { id, title: named(item.title), ghost: item.kind === "builder" ? "builder" : null, mine: true })
  }
  for (const card of tickets?.groups?.find((group) => group.key === "now")?.cards ?? []) {
    const id = routeId(card.route)
    if (id && !picked.has(id)) picked.set(id, { id, title: named(card.title), ghost: card.ghost ?? null, mine: false })
  }
  return [...picked.values()].slice(0, most)
}

// Each sampled session's events in the window: its row (for how far its events go), then its events in chunks going
// back from the newest, until one that says where it stood before the window began (or its first event, or 2,400
// events back): a busy session keeps its whole hour and where it started from.
export const CHUNK = 400
export const MOST_CHUNKS = 6
export async function readStageLines({ get, company, sample, now, window = LINE_WINDOW_MS }) {
  if (!sample.length) return stageLines({ sessions: [], now, window })
  const c = encodeURIComponent(company)
  const from = now - window
  const rows = await get(`/v1/t/${c}/sessions?ids=${sample.map((one) => one.id).join(",")}`)
  const last = new Map((rows?.sessions ?? []).map((row) => [row.session_id, row.last_seq ?? 0]))
  const sessions = await Promise.all(
    sample.map(async (one) => {
      const events = []
      let end = last.get(one.id) ?? 0
      for (let chunk = 0; chunk < MOST_CHUNKS && end > 0; chunk++) {
        const start = Math.max(0, end - CHUNK)
        const page = await get(`/v1/t/${c}/sessions/${encodeURIComponent(one.id)}/events?after=${start}&limit=${end - start}`).catch((error) => (error.code === "not_found" ? { events: [] } : Promise.reject(error)))
        events.unshift(...(page?.events ?? []))
        end = start
        if ((page?.events ?? []).some((event) => stageOfEvent(event) && Date.parse(event.occurred_at ?? "") < from)) break
      }
      return { key: one.id, title: one.title, ghost: one.ghost, events }
    }),
  )
  return stageLines({ sessions, now, window })
}
