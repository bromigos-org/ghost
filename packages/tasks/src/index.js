// A shared task list per goal: when several jobs work on one goal, each claims a task before it starts, so
// two jobs never do the same work. Host-neutral: adapters hand in who is asking and emit the changes as
// session events; nothing here talks to a host program.
//
// The goal is the session that handed the work out (the Lead's), and its list is stored with that session:
// <events folder>/<session>.tasks.json, next to the session's event log. Jobs of one goal may run in
// different ghost processes, so every change takes a lock file, re-reads the list, changes it and writes it
// back whole (a temp file renamed over the old one).
//
// A claim names the job that holds it ({ session, job }) and lasts `claimMs` from the job's last sign of
// life. Any activity of the holding session renews it (renew). A claim whose job went quiet past its time is
// released the next time anyone reads or changes the list, and the change says so (why: "expired").
//
// One task at a time per job: a job that asks for the next task while it still holds one gets the one it
// holds, so a job cannot hoard the list.

import fs from "node:fs"
import path from "node:path"

export const TASKS_SCHEMA = "ghost-shift.tasks/1"
export const DEFAULT_CLAIM_MS = 10 * 60_000
export const LOCK_STALE_MS = 10_000
export const TASK_STATES = ["open", "claimed", "done"]
export const TASK_ACTIONS = ["list", "add", "claim", "done", "release"]

export const tasksFileName = (goal) => `${String(goal).replace(/[^A-Za-z0-9_.-]/g, "_")}.tasks.json`

const empty = (goal) => ({ schema: TASKS_SCHEMA, goal, next: 1, tasks: [] })
const sleep = new Int32Array(new SharedArrayBuffer(4))
const pause = (ms) => Atomics.wait(sleep, 0, 0, ms)

// The list kept in a file, shared by every process that opens the same file.
export function fileStore(file, goal) {
  const lock = `${file}.lock`
  return {
    file,
    update(change) {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
      for (let tries = 0; ; tries++) {
        try {
          fs.closeSync(fs.openSync(lock, "wx", 0o600))
          break
        } catch (error) {
          if (error.code !== "EEXIST") throw error
          // A holder that died mid-change leaves its lock: past LOCK_STALE_MS it is taken over.
          try {
            if (Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE_MS) fs.rmSync(lock, { force: true })
          } catch {}
          if (tries > 2000) throw new Error(`the task list ${file} stayed locked`)
          pause(5)
        }
      }
      try {
        let list
        try {
          list = JSON.parse(fs.readFileSync(file, "utf8"))
        } catch (error) {
          if (error.code !== "ENOENT") throw error
          list = empty(goal)
        }
        const result = change(list)
        const temp = `${file}.${process.pid}.tmp`
        fs.writeFileSync(temp, `${JSON.stringify(list, null, 2)}\n`, { mode: 0o600 })
        fs.renameSync(temp, file)
        return result
      } finally {
        fs.rmSync(lock, { force: true })
      }
    },
  }
}

// The same in memory, for a host with no events folder.
export function memoryStore(goal) {
  const list = empty(goal)
  return { file: null, update: (change) => change(list) }
}

const holderOf = (task) => (task.holder ? { session: task.holder.session, job: task.holder.job } : null)
const view = (task) => ({ id: task.id, title: task.title, state: task.state, holder: holderOf(task), until: task.until ?? null, done_by: task.done_by ?? null, note: task.note ?? null })

// Releases the claims whose time ran out; each becomes a change { type: "task.released", why: "expired" }.
function sweep(list, now) {
  const changes = []
  for (const task of list.tasks) {
    if (task.state !== "claimed" || Date.parse(task.until) > now) continue
    changes.push({ type: "task.released", data: { task: task.id, title: task.title, session: task.holder.session, job: task.holder.job, why: "expired" } })
    Object.assign(task, { state: "open", holder: null, until: null })
  }
  return changes
}

// store: fileStore or memoryStore. Every call returns { ok, text, tasks, changes } (or { ok, text, task, ... }):
// `text` is what the job reads, `changes` are the session events to record, in order.
export function createTaskList({ store, claimMs = DEFAULT_CLAIM_MS, now = () => Date.now() }) {
  const run = (fn) =>
    store.update((list) => {
      const at = now()
      const changes = sweep(list, at)
      const result = fn(list, at, changes)
      return { ...result, changes, tasks: list.tasks.map(view) }
    })
  const untilFrom = (at) => new Date(at + claimMs).toISOString()
  const mine = (task, holder) => task.holder?.session === holder.session
  const find = (list, id) => list.tasks.find((task) => task.id === id)
  const holderName = (task) => `${task.holder.job} (session ${task.holder.session})`

  return {
    list: () => run(() => ({ ok: true, text: "The task list." })),

    // titles: one or more task titles. Titles already on the list are not added twice.
    add(titles, { by = null } = {}) {
      return run((list, at, changes) => {
        const added = []
        for (const raw of [].concat(titles ?? [])) {
          const title = String(raw ?? "").trim()
          if (!title || list.tasks.some((task) => task.title === title)) continue
          const task = { id: `t${list.next++}`, title, state: "open", holder: null, until: null, added_by: by, added_at: new Date(at).toISOString() }
          list.tasks.push(task)
          added.push(task.id)
          changes.push({ type: "task.added", data: { task: task.id, title, by } })
        }
        return { ok: added.length > 0, added, text: added.length ? `Added ${added.join(", ")}.` : "Nothing added: no new titles." }
      })
    },

    // holder: { session, job }. task: an id, or none for the first open task.
    claim(holder, task = null) {
      return run((list, at, changes) => {
        const held = list.tasks.find((t) => t.state === "claimed" && mine(t, holder))
        let target = task ? find(list, task) : held ?? list.tasks.find((t) => t.state === "open")
        if (task && !target) return { ok: false, text: `No task ${task} on this list.` }
        if (!target) return { ok: false, text: list.tasks.length ? "Every task is claimed or done: nothing for you to start." : "The list is empty." }
        if (target.state === "done") return { ok: false, task: view(target), text: `${target.id} is already done by ${target.done_by?.job ?? "another job"}.` }
        if (target.state === "claimed" && !mine(target, holder))
          return { ok: false, task: view(target), text: `${target.id} is held by ${holderName(target)} until ${target.until}. Pick another task.` }
        if (held && held !== target) return { ok: false, task: view(held), text: `You already hold ${held.id} ("${held.title}"): finish or release it first.` }
        const fresh = target.state === "open"
        Object.assign(target, { state: "claimed", holder: { session: holder.session, job: holder.job }, until: untilFrom(at) })
        if (fresh) target.attempts = (target.attempts ?? 0) + 1
        changes.push({ type: "task.claimed", data: { task: target.id, title: target.title, session: holder.session, job: holder.job, until: target.until } })
        return { ok: true, task: view(target), text: `${fresh ? "Claimed" : "You still hold"} ${target.id}: ${target.title}. Work on it now, then mark it done.` }
      })
    },

    // A sign of life from a job: its claims last claimMs from now. Records nothing.
    renew(session) {
      return run((list, at) => {
        const held = list.tasks.filter((task) => task.state === "claimed" && task.holder.session === session)
        for (const task of held) task.until = untilFrom(at)
        return { ok: held.length > 0, renewed: held.map((task) => task.id), text: held.length ? `Renewed ${held.map((task) => task.id).join(", ")}.` : "No claims to renew." }
      })
    },

    done(holder, task, { note = null } = {}) {
      return run((list, at, changes) => {
        const target = find(list, task)
        if (!target) return { ok: false, text: `No task ${task} on this list.` }
        if (target.state === "done") return { ok: false, task: view(target), text: `${target.id} is already done.` }
        if (!(target.state === "claimed" && mine(target, holder))) return { ok: false, task: view(target), text: `${target.id} is not yours: claim it first.` }
        Object.assign(target, { state: "done", holder: null, until: null, done_by: { session: holder.session, job: holder.job }, note: note ? String(note).slice(0, 500) : null, done_at: new Date(at).toISOString() })
        changes.push({ type: "task.done", data: { task: target.id, title: target.title, session: holder.session, job: holder.job, note: target.note } })
        return { ok: true, task: view(target), text: `Marked ${target.id} done.` }
      })
    },

    // The tasks this session marked done, open again: what it did turned out not to be there.
    reopen(session) {
      return run((list, at, changes) => {
        const back = list.tasks.filter((task) => task.state === "done" && task.done_by?.session === session)
        for (const task of back) {
          changes.push({ type: "task.released", data: { task: task.id, title: task.title, session, job: task.done_by.job, why: "not_written" } })
          Object.assign(task, { state: "open", holder: null, until: null, done_by: null, note: null, done_at: null })
        }
        return { ok: back.length > 0, reopened: back.map(view), text: back.length ? `Open again: ${back.map((task) => task.id).join(", ")}.` : "Nothing to open again." }
      })
    },

    release(holder, task) {
      return run((list, at, changes) => {
        const target = find(list, task)
        if (!target) return { ok: false, text: `No task ${task} on this list.` }
        if (!(target.state === "claimed" && mine(target, holder))) return { ok: false, task: view(target), text: `${target.id} is not yours to release.` }
        Object.assign(target, { state: "open", holder: null, until: null })
        changes.push({ type: "task.released", data: { task: target.id, title: target.title, session: holder.session, job: holder.job, why: "released" } })
        return { ok: true, task: view(target), text: `Released ${target.id}; another job may take it.` }
      })
    },
  }
}

// The list as a job reads it: one line per task, with who holds what.
export function describeTasks(tasks) {
  if (!tasks?.length) return "The list is empty."
  return tasks
    .map((task) => {
      const who = task.state === "claimed" ? ` (held by ${task.holder.job}, session ${task.holder.session}, until ${task.until})` : task.state === "done" ? ` (done by ${task.done_by?.job ?? "?"})` : ""
      return `${task.id} [${task.state}] ${task.title}${who}`
    })
    .join("\n")
}

// Fold a session's task events into who holds what, for the session's row (phone and desktop read it).
export function foldTasks(events) {
  const tasks = new Map()
  for (const event of events) {
    const data = event.data ?? {}
    if (!String(event.type).startsWith("task.")) continue
    if (event.type === "task.added") tasks.set(data.task, { id: data.task, title: data.title, state: "open", holder: null, until: null })
    const task = tasks.get(data.task) ?? { id: data.task, title: data.title ?? "", state: "open", holder: null, until: null }
    tasks.set(data.task, task)
    if (event.type === "task.claimed") Object.assign(task, { state: "claimed", holder: { session: data.session, job: data.job }, until: data.until ?? null })
    else if (event.type === "task.released") Object.assign(task, { state: "open", holder: null, until: null })
    else if (event.type === "task.done") Object.assign(task, { state: "done", holder: null, until: null, done_by: { session: data.session, job: data.job } })
  }
  return [...tasks.values()]
}

// JSON Schema for the adapters' `tasks` tool.
export const TASKS_INPUT = {
  type: "object",
  properties: {
    action: { type: "string", enum: TASK_ACTIONS, description: "list: see the list and who holds what. add: put tasks on it. claim: take a task before you start it. done: mark your task finished. release: give your task back." },
    titles: { type: "array", items: { type: "string" }, description: "add only: one title per task, each a piece of work one job can finish." },
    task: { type: "string", description: "claim, done, release: the task's id (t1, t2, ...). claim without it takes the first open task." },
    note: { type: "string", description: "done only: one line on what was done and the check's result." },
  },
  required: ["action"],
  additionalProperties: false,
}
