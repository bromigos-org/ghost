// What a session does now, from ghost's own record of it (packages/session): the events of the session and of the
// helpers it started, read on as they are written. The record is on disk, so it doesn't matter which ghost runs the
// session, or whether that one starts anew meanwhile.

import fs from "node:fs"
import path from "node:path"
import { sessionFileName } from "../../session/src/index.js"

const TYPES = ["session.started", "state.changed", "run.ended", "permission.asked", "permission.answered", "question.asked", "question.answered", "job.delegated"]
// Lines can be long (a tool's output), and there are many: only those that count are parsed.
const COUNTS = new RegExp(`"type":"(${TYPES.map((type) => type.replace(".", "\\.")).join("|")})"`)
const POLL_MS = 3000 // for file systems where watching misses writes

function record(file) {
  let at = 0
  const seen = { title: "", state: "idle", asks: new Set(), helpers: new Set() }
  const take = ({ type, data = {} }) => {
    if (type === "session.started") seen.title = data.title || seen.title
    else if (type === "state.changed") seen.state = data.state
    else if (type === "job.delegated" && data.child) seen.helpers.add(data.child)
    else if (type.endsWith(".asked")) seen.asks.add(data.request_id)
    else if (type.endsWith(".answered")) seen.asks.delete(data.request_id)
    // Its ghost is gone, and what it asked with it.
    else if (type === "run.ended" && data.reason === "cut_off") seen.asks.clear()
  }
  return {
    seen,
    read() {
      let fd
      try {
        fd = fs.openSync(file, "r")
        const { size } = fs.fstatSync(fd)
        if (size <= at) return
        const more = Buffer.alloc(size - at)
        const got = fs.readSync(fd, more, 0, more.length, at)
        const whole = more.subarray(0, got).lastIndexOf(10) + 1 // the rest is a line still being written
        at += whole
        for (const line of more.subarray(0, whole).toString("utf8").split("\n")) {
          if (!COUNTS.test(line)) continue
          try {
            take(JSON.parse(line))
          } catch {}
        }
      } catch {
        // Not there yet.
      } finally {
        if (fd !== undefined) fs.closeSync(fd)
      }
    },
  }
}

// onChange({ state, title, helpers }): idle, working (also while only a helper is at it) or blocked (the session or a
// helper of it waits for the person); helpers: how many are at work.
export function watchSession({ dir, onChange }) {
  let root = null
  let records = new Map() // session -> record
  let last = null

  const load = (session) => {
    if (records.has(session)) return
    const one = record(path.join(dir, sessionFileName(session)))
    records.set(session, one)
    one.read()
    for (const helper of one.seen.helpers) load(helper)
  }
  const tell = () => {
    const { title, state } = root ? records.get(root).seen : { title: "", state: "idle" }
    const crew = [...records].filter(([session]) => session !== root).map(([, one]) => one.seen)
    const helpers = crew.filter((one) => one.state === "working").length
    const waits = state === "blocked" || [...records.values()].some((one) => one.seen.asks.size)
    const view = { state: waits ? "blocked" : state === "working" || helpers ? "working" : "idle", title, helpers }
    const text = JSON.stringify(view)
    if (text !== last) (last = text), onChange(view)
  }
  const look = (name = null) => {
    for (const [session, one] of [...records]) {
      if (name && name !== sessionFileName(session)) continue
      one.read()
      for (const helper of one.seen.helpers) load(helper)
    }
    if (root) tell()
  }

  let watcher = null
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    watcher = fs.watch(dir, (_, name) => look(name))
    watcher.on("error", () => {})
    watcher.unref()
  } catch {}
  const timer = setInterval(look, POLL_MS)
  timer.unref()

  return {
    follow(session) {
      if (session !== root) records = new Map()
      root = session
      last = null
      if (root) load(root)
      tell()
    },
    stop() {
      clearInterval(timer)
      watcher?.close()
    },
  }
}
