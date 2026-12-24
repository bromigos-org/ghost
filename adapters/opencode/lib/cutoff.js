// A session whose ghost ended in the middle of its turn (a crash, a power cut, a restart). Its record ends with
// "working" or "blocked", though nothing runs any more. The ghost that holds the control socket looks when it starts
// and once a minute, and writes down what happened: `run.ended` { outcome: "interrupted", reason: "cut_off" }, then
// `state.changed` { state: "idle" } with why. It never starts the session again by itself: whoever runs it sends it
// on (`steer`, `ghost --continue`), as after any turn.
//
// Only a session whose own record names an OpenCode of ghost's that is gone counts: nothing listens on its engine
// socket. The record names the newest ghost process that ran the session, so one that another ghost has taken over
// since is that ghost's.

import fs from "node:fs"
import path from "node:path"
import { isLive, sessionInfo } from "../../../packages/control/src/index.js"
import { createEventLog, jsonlSink } from "../../../packages/session/src/index.js"

export const CUT_OFF = "cut_off"
const RUNNING = ["working", "blocked"]

// events: the sessions folder. own(): this process's engine socket. may(): still the ghost that holds the control socket.
// onCut(): after a look that marked any (the account's sync is told).
export function createCutOff({ events, own = () => null, may = () => true, live = isLive, onCut = () => {} }) {
  const read = new Map() // file -> { stamp, running }, so an unchanged record is not read again
  let busy = null

  const running = (name) => {
    const file = path.join(events, name)
    const { mtimeMs, size } = fs.statSync(file)
    const stamp = `${mtimeMs}/${size}`
    const before = read.get(name)
    if (before?.stamp === stamp) return before.running
    const row = sessionInfo(events, name.slice(0, -".jsonl".length))
    const session = row?.session && !row.mirror && row.engine?.socket && RUNNING.includes(row.state) ? row.session : null
    read.set(name, { stamp, running: session })
    return session
  }

  async function look() {
    let names = []
    try {
      names = fs.readdirSync(events).filter((name) => name.endsWith(".jsonl"))
    } catch {
      return []
    }
    for (const name of read.keys()) if (!names.includes(name)) read.delete(name)
    const cut = []
    for (const name of names) {
      let session = null
      try {
        session = running(name)
      } catch {
        continue // gone or unreadable: the next look asks again
      }
      if (!session) continue
      const socket = sessionInfo(events, session)?.engine?.socket
      if (!socket || socket === own() || (await live(socket))) continue
      // Read again after the wait: another ghost may have taken it over, or its last words may have come.
      const now = sessionInfo(events, session)
      if (!may() || now?.engine?.socket !== socket || !RUNNING.includes(now.state)) continue
      // A log of its own, which reads the record's last number now: another ghost has written there since this one last did.
      const log = createEventLog({ sinks: [jsonlSink(events)] })
      await log.emit(session, "run.ended", { outcome: "interrupted", reason: CUT_OFF })
      await log.emit(session, "state.changed", { state: "idle", why: "cut off: ghost ended in the middle of its turn" })
      cut.push(session)
    }
    if (cut.length) onCut(cut)
    return cut
  }

  // One look at a time; a second ask gets the one under way.
  return { look: () => (busy ??= look().finally(() => (busy = null))) }
}
