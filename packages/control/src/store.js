// The control socket reads sessions from the durable log: the JSON Lines files under the events folder
// ($XDG_STATE_HOME/ghost-shift/sessions). Any ghost process can serve any session's events this way,
// whichever process runs the session.

import fs from "node:fs"
import path from "node:path"
import { readEvents, readJsonl, sessionFileName } from "../../session/src/index.js"
import { foldTasks } from "../../tasks/src/index.js"

// Fold a session's events into its row for `sessions.list`. A Claude Code or Codex session ghost mirrors has
// `mirror`: { from, ref, company, updated, turns, subagents, forks: [{ session, turns }], behind }. A session
// whose goal has a shared task list has `tasks`: [{ id, title, state, holder: { session, job } | null, until }].
// A session with monitors running or waiting to start again has `monitors`: [{ monitor, description, state, until }].
export function foldSession(events) {
  const row = { session: events[0]?.session ?? null, state: "idle", last_seq: 0, updated: null, pending: { permissions: [], questions: [] } }
  const permissions = new Map()
  const questions = new Map()
  const monitors = new Map()
  for (const event of events) {
    row.last_seq = event.seq
    row.updated = event.at
    const data = event.data ?? {}
    if (event.type === "session.started") {
      for (const key of ["job", "lane", "name", "topic", "agent", "model", "parent", "folder", "title", "mode", "engine", "mirror"]) if (data[key] !== undefined) row[key] = data[key]
      if (row.mirror) row.mirror = { ...row.mirror, forks: [] }
    } else if (event.type === "state.changed") row.state = data.state
    else if (event.type === "run.ended" && data.reason === "cut_off") {
      // Its ghost is gone (adapters/opencode/lib/cutoff.js), and what it asked with it: nobody can answer those now.
      permissions.clear()
      questions.clear()
    }
    else if (event.type === "mirror.updated" && row.mirror) {
      row.mirror = { ...row.mirror, updated: data.updated ?? row.mirror.updated, turns: data.turns ?? null, ...(data.subagents !== undefined ? { subagents: data.subagents } : {}), ...(data.company ? { company: data.company } : {}), behind: data.behind ?? null }
    } else if (event.type === "mirror.continued" && row.mirror) row.mirror = { ...row.mirror, forks: [...row.mirror.forks, { session: data.session, turns: data.turns }], behind: null }
    else if (event.type === "mirror.caught_up" && row.mirror) row.mirror = { ...row.mirror, forks: row.mirror.forks.map((fork) => (fork.session === data.session ? { ...fork, turns: data.turns } : fork)), behind: null }
    else if (event.type === "permission.asked") permissions.set(data.request_id, { request_id: data.request_id, summary: data.summary, category: data.category, options: data.options })
    else if (event.type === "permission.answered") permissions.delete(data.request_id)
    else if (event.type === "question.asked") questions.set(data.request_id, { request_id: data.request_id, title: data.title })
    else if (event.type === "question.answered") questions.delete(data.request_id)
    else if (event.type === "monitor.started" || event.type === "monitor.resumed") monitors.set(data.monitor, { monitor: data.monitor, description: data.description ?? null, state: "running", until: data.until ?? null })
    else if (event.type === "monitor.ended") {
      // Closed with its ghost but written down, it waits for the next ghost to start it again.
      if (data.resumes && monitors.has(data.monitor)) monitors.set(data.monitor, { ...monitors.get(data.monitor), state: "waiting" })
      else monitors.delete(data.monitor)
    }
    else if (event.type === "handoff.made") {
      row.handed_off = data.to ?? true
      if (data.handoff) row.handoff = { id: data.handoff, to: data.to ?? null, company: data.company ?? null, bundle: data.bundle ?? null, ref: null, url: null }
    } else if (event.type === "handoff.linked" && row.handoff?.id === data.handoff) row.handoff = { ...row.handoff, ref: data.ref ?? null, url: data.url ?? null }
  }
  // A mirrored session's time is the last activity in its own tool, not when ghost noticed it.
  if (row.mirror?.updated) row.updated = row.mirror.updated
  // The goal's shared task list: who holds what (packages/tasks). Only on a session that has one.
  if (events.some((event) => String(event.type).startsWith("task."))) row.tasks = foldTasks(events)
  // Its monitors still running, or waiting for the next ghost to start them again (adapters/opencode/lib/monitor.js).
  if (monitors.size) row.monitors = [...monitors.values()]
  row.pending.permissions = [...permissions.values()]
  row.pending.questions = [...questions.values()]
  return row
}

export function listSessions(dir) {
  let names
  try {
    names = fs.readdirSync(dir).filter((name) => name.endsWith(".jsonl"))
  } catch (error) {
    if (error.code === "ENOENT") return []
    throw error
  }
  return names
    .map((name) => foldSession(readJsonl(path.join(dir, name))))
    .filter((row) => row.session)
    .sort((a, b) => String(b.updated).localeCompare(String(a.updated)))
}

export function sessionInfo(dir, session) {
  try {
    return foldSession(readJsonl(path.join(dir, sessionFileName(session))))
  } catch (error) {
    if (error.code === "ENOENT") return null
    throw error
  }
}

export { readEvents }

// Every event after `after`, then each new one as it is written, until `signal` aborts. Reads the file,
// so it follows sessions run by other ghost processes too. fs.watch wakes it; a slow poll covers the
// file systems where watching misses writes.
export function followEvents(dir, session, { after = 0, signal, onEvent, pollMs = 1000 }) {
  const file = path.join(dir, sessionFileName(session))
  let last = after
  let reading = false
  let again = false
  const read = () => {
    if (signal?.aborted) return
    if (reading) {
      again = true
      return
    }
    reading = true
    try {
      for (const event of readEvents(dir, session, { after: last, limit: Number.MAX_SAFE_INTEGER }).events) {
        if (event.seq <= last) continue
        last = event.seq
        onEvent(event)
      }
    } catch {}
    reading = false
    if (again) {
      again = false
      read()
    }
  }
  read()
  let watcher = null
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    watcher = fs.watch(dir, (_, name) => {
      if (!name || name === path.basename(file)) read()
    })
    watcher.on("error", () => {})
  } catch {}
  const timer = setInterval(read, pollMs)
  timer.unref?.()
  const stop = () => {
    clearInterval(timer)
    watcher?.close()
  }
  signal?.addEventListener("abort", stop, { once: true })
  return stop
}
