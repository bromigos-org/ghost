// `ghost run` ends when the Lead has nothing left to wait for: no job it handed work to is running or in line, and
// none of their answers is on its way. OpenCode 2.4's `run` waits for any session below the one it started; later
// versions wait only for the children their own subagent tool made, and a ghost job is a child session of its own
// making. So ghost holds the Lead at the point where it would go idle (the "experimental.idle" hook, which OpenCode
// awaits) until an answer has reached its inbox; OpenCode then gives the Lead its next turn. On the terminal and in
// `ghost serve` the Lead goes idle as ever, so the person can talk to it meanwhile.

const TYPES = ["session.inbox.enqueued", "session.inbox.delivered", "session.inbox.cancelled"]
const GRACE_MS = 10_000

export const waitsInRun = (env = process.env) => env.GHOST_RUN === "1"

// `children`: lib/children.js. `graceMs`: how long an answer may take to arrive once its job has ended.
export function createRunWait({ subscribe, children, graceMs = GRACE_MS, pollMs = 200 }) {
  const inbox = new Map() // session -> ids waiting in its inbox
  const owed = new Map() // session -> when each of its jobs ended whose answer has not arrived yet
  const controller = new AbortController()
  const at = (map, session, empty) => map.get(session) ?? (map.set(session, empty), empty)
  ;(async () => {
    for await (const { type, data } of subscribe({ types: TYPES, signal: controller.signal })) {
      if (!data?.sessionID || data.item?.payload?.metadata?.ghostShift?.quiet) continue // a line that starts no turn (guard.js go_on)
      if (type !== "session.inbox.enqueued") at(inbox, data.sessionID, new Set()).delete(data.inboxID)
      else {
        at(inbox, data.sessionID, new Set()).add(data.inboxID)
        owed.get(data.sessionID)?.shift()
      }
    }
  })().catch(() => {})
  const waiting = (session) =>
    children.running(session) + children.queued(session) > 0 || (owed.get(session) ?? []).some((ended) => Date.now() - ended < graceMs)
  return {
    // A job of `caller` ended: its answer is on the way.
    ended: (caller) => caller && at(owed, caller, []).push(Date.now()),
    // The "experimental.idle" hook: returns when the session has input again, or nothing more to wait for.
    async idle({ sessionID }) {
      while (!controller.signal.aborted && !inbox.get(sessionID)?.size && waiting(sessionID)) await new Promise((resolve) => setTimeout(resolve, pollMs))
    },
    close: () => controller.abort(),
  }
}
