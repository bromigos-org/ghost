// When a session goes idle, from OpenCode's documented public event stream.
//
// The layer used to wait on the session hook `experimental.idle`, which is not in OpenCode's documented
// hook list and may change shape. The documented event stream (server plugin docs, "Events":
// ctx.event.subscribe({ types })) reports `session.execution.succeeded` when a session finishes a run with
// no error or stop. A synthetic message sent after it starts the agent again (`session.synthetic`: "Starts
// the agent unless resume is false"), so the continuation still works, one run later.
//
// The hook also listed the session's own background work. Here that list is rebuilt from the same stream:
// a child session (from `session.created` with a parentID) that is executing, and a shell between
// `session.shell.started` and `session.shell.ended`. When that work finishes it wakes the session, whose
// next `succeeded` brings us back here.
//
// More can wake a session than that list shows: ghost's monitors, its queued jobs, a session it asked. `wakes(sessionID)`
// says so (packages/session wakes.js). And such work can go away without waking anyone (a monitor that was stopped, an
// answer that never comes), so a quiet session that waits is looked at again every `againMs`, until it runs again or
// nothing is left to wait for.

export const IDLE_EVENT_TYPES = [
  "session.created",
  "session.deleted",
  "session.inbox.enqueued",
  "session.execution.started",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
  "session.shell.started",
  "session.shell.ended",
]

export function createIdleWatch({ onIdle, onMessage = () => {}, wakes = () => null, againMs = 15_000 }) {
  const parentOf = new Map() // child session -> parent session
  const running = new Set() // sessions executing now
  const shells = new Map() // shell key -> { sessionID, shellID, command }

  const quiet = new Map() // session that went idle while it waits for something -> its timer

  const shellKey = (data) => `${data.sessionID}:${data.shell?.id ?? data.shell?.shellID ?? JSON.stringify(data.shell ?? null)}`

  function background(sessionID) {
    const work = []
    for (const [child, parent] of parentOf) if (parent === sessionID && running.has(child)) work.push({ kind: "subagent", sessionID, childID: child })
    for (const shell of shells.values()) if (shell.sessionID === sessionID) work.push({ kind: "shell", ...shell })
    const other = wakes(sessionID)
    if (other) work.push({ kind: other, sessionID })
    return work
  }

  function awake(sessionID) {
    clearInterval(quiet.get(sessionID))
    quiet.delete(sessionID)
  }

  // What ends usually wakes the session a moment later: only when nothing is left at two looks in a row is it idle again.
  function waitFor(sessionID) {
    awake(sessionID)
    let gone = false
    const timer = setInterval(() => {
      if (background(sessionID).length > 0) return void (gone = false)
      if (!gone) return void (gone = true)
      awake(sessionID)
      Promise.resolve(onIdle({ sessionID, background: [], again: true })).catch(() => {})
    }, againMs)
    timer.unref?.()
    quiet.set(sessionID, timer)
  }

  async function handle(event) {
    const data = event?.data ?? {}
    const sessionID = data.sessionID
    if (!sessionID) return
    switch (event.type) {
      case "session.created":
        if (data.parentID) parentOf.set(sessionID, data.parentID)
        return
      case "session.deleted":
        parentOf.delete(sessionID)
        running.delete(sessionID)
        awake(sessionID)
        return
      case "session.inbox.enqueued":
        if (fromSomeone(data.item)) await onMessage({ sessionID })
        return
      case "session.execution.started":
        awake(sessionID)
        running.add(sessionID)
        return
      case "session.execution.failed":
      case "session.execution.interrupted":
        running.delete(sessionID)
        return
      case "session.shell.started":
        shells.set(shellKey(data), { sessionID, shellID: data.shell?.id, command: data.shell?.command })
        return
      case "session.shell.ended":
        shells.delete(shellKey(data))
        return
      case "session.execution.succeeded": {
        running.delete(sessionID)
        const work = background(sessionID)
        if (work.length) waitFor(sessionID)
        await onIdle({ sessionID, background: work })
        return
      }
    }
  }

  return {
    types: IDLE_EVENT_TYPES,
    handle,
    close() {
      for (const sessionID of [...quiet.keys()]) awake(sessionID)
    },
  }
}

// Whether an item in a session's inbox is a message from the person, a program or another session: not the result of
// background work, and not what ghost says itself.
function fromSomeone(item) {
  const from = item?.payload?.metadata?.ghostShift?.from?.kind
  return item?.type === "user" ? from !== "ghost" : item?.type === "synthetic" && Boolean(from) && from !== "ghost"
}

// Runs the watch on a host's event stream until `signal` aborts. Errors in one event never end the loop.
export function runIdleWatch(subscribe, watch, { signal, log = () => {} } = {}) {
  return (async () => {
    try {
      for await (const event of subscribe({ types: watch.types, signal })) {
        try {
          await watch.handle(event)
        } catch (error) {
          log("idle watch: event failed", { type: event?.type, error: String(error?.message ?? error) })
        }
      }
    } catch (error) {
      if (!signal?.aborted) log("idle watch: event stream ended", { error: String(error?.message ?? error) })
    }
  })()
}
