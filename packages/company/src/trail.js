// When each thing on the way of a piece of work happened, from its work session's own events in the company's store
// (GET /v1/t/{t}/sessions/{id}/events). Only what an event says: a stop nobody recorded has no time.

const PAGE = 500
const PAGES = 4 // a reading goes on where the last one stopped, so a long session is read in a few

// What the events up to `seq` said: { seq, started, prs: { "org/repo#7": { opened, merged } }, lab, live }, times in ms.
export function timesOf(events, before = { seq: 0, started: null, prs: {}, lab: null, live: null }) {
  const now = { ...before, prs: { ...before.prs } }
  for (const event of events) {
    if (typeof event?.seq === "number" && event.seq <= now.seq) continue
    if (typeof event?.seq === "number") now.seq = event.seq
    const at = Date.parse(event?.occurred_at ?? "")
    const { type, payload } = event ?? {}
    if (Number.isNaN(at)) continue
    if (type === "attempt.started" && (event.attempt?.mode ?? payload?.mode) !== "review") now.started ??= at
    if ((type === "pr.opened" || type === "pr.merged") && typeof payload?.display === "string") {
      const what = type.slice(3)
      now.prs[payload.display] = { ...now.prs[payload.display], [what]: now.prs[payload.display]?.[what] ?? at }
    }
    // In the lab from its first check there; a change that goes back to an earlier step starts again.
    if (type === "state.changed" && payload?.flow_step) {
      const step = payload.flow_step
      now.lab = ["check", "live"].includes(step) ? now.lab ?? at : null
      now.live = step === "live" ? now.live ?? at : null
    }
  }
  return now
}

// The times of one session, read on from what `seen` (Map: a key of the reader's -> times) has. A store without the route,
// or that is away, leaves what was known.
export async function readTimes({ get, company, session, lastSeq = null, seen = new Map(), key = `${company}/${session}` }) {
  let known = seen.get(key)
  if (known && lastSeq !== null && known.seq >= lastSeq) return known
  try {
    for (let page = 0; page < PAGES; page++) {
      const answer = await get(`/v1/t/${encodeURIComponent(company)}/sessions/${encodeURIComponent(session)}/events?after=${known?.seq ?? 0}&limit=${PAGE}`)
      known = timesOf(answer?.events ?? [], known)
      seen.set(key, known)
      if (!answer?.next) break
    }
  } catch {}
  return known ?? null
}
