// Monitors: a shell command left running for a session, whose output wakes the session. Each line it prints
// is an event; lines that come close together (`batchMs`) wake the session once, as one message, and its end
// (its exit, a stop, or its time running out) wakes it once more. The session carries on meanwhile or ends its
// turn, and is told when something happens: no sleeping or polling in the model's own turn.
//
//   one notice        a command that ends when its condition holds:
//                     until gh pr checks 47 | grep -qv pending; do sleep 120; done; gh pr checks 47
//   one per event     a command that prints a line per event and ends when it is done (a merge queue, a log)
//
// The command runs in the session's folder, through `bash -c`, in a process group of its own, so a stop or a
// time-out ends everything it started. It is a shell command like any other: the session's rules decide it
// (a job whose shell does not run commands has no monitor tool; a hard deny is refused; in ASK mode the person
// is asked first, through OpenCode's own permission request). OpenCode wakes the session with a synthetic
// message (ctx.session.synthetic). `ghost run` does not wait for one (a background shell is the way to wait there).
//
// Surviving a restart: with a store (`options.store`, ghost-shift/monitors.json beside the sessions folder),
// every running monitor is written down when it starts and taken off when it ends. When ghost closes, its
// monitors stop but stay written down; the next ghost that holds the control socket calls `resume()`, which
// starts each again with the same id for the time it had left (a `monitor.resumed` event on its session, no
// wake). Only a monitor whose command its session's rules allowed outright when it started, and still allow, is
// started again: one the person had to say yes to (ASK mode) never is. One whose time ran out meanwhile, or
// that would need a yes now, is not: its session is woken once to say so. One whose session is gone is dropped
// quietly. One still run by another live ghost is left alone. The store is changed under a lock file, so two
// ghosts never lose each other's changes.
// A monitor may run up to a week (MAX_MINUTES), so a long watch need not be restarted every day.

import { spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { effectOf } from "./permissions.js"
import { monitorsNote } from "./senders.js"

export const MONITOR_TOOL = "monitor"

// The longest a monitor may run: a week. ghost.json's `monitor.timeoutMinutes` is the time when a call gives none.
export const MAX_MINUTES = 10080

export const MONITOR_DESCRIPTION = [
  "Watch something that takes a while (CI, a merge queue, a log) without waiting in your turn. `start` runs `command` in",
  "the background in this session's folder: each line it prints wakes you with that line (lines close together come as one",
  "message), and you are told when it ends. For one notice, give a command that ends when the condition holds, e.g.",
  "`until gh pr checks 47 --required | grep -qv pending; do sleep 120; done; gh pr checks 47`; for an event stream, one that",
  "prints a line per event (filter it: every line is a message) and ends when done. Poll remote services no faster than",
  "every 2 minutes. `list` shows this session's monitors, `stop` ends one. After `start`, carry on or end your turn: do not",
  "sleep or check on it.",
].join(" ")

export const MONITOR_INPUT = {
  type: "object",
  properties: {
    action: { type: "string", enum: ["start", "list", "stop"] },
    command: { type: "string", description: "start: the shell command; each line it prints is an event" },
    description: { type: "string", description: "start: what it watches, in a few words (shown with every event)" },
    timeoutMinutes: { type: "integer", minimum: 1, maximum: MAX_MINUTES, description: `start: stop it after this long (default 30, at most ${MAX_MINUTES}, a week); it carries on after ghost restarts` },
    id: { type: "string", description: "stop: the monitor's id" },
  },
  required: ["action"],
  additionalProperties: false,
}

export const MONITOR_DEFAULTS = { batchMs: 2000, timeoutMinutes: 30, maxPerSession: 8, maxWakesPerMinute: 20, tailLines: 20, maxLineChars: 2000 }

// ctx: () => OpenCode's plugin context. rulesFor(session, agent) -> the permission rules that session runs under
// (its job's and its own), to decide the command the way OpenCode decides a shell call.
// sessionExists(session) -> true, false (gone), or null (can't tell now), for monitors started again.
// modeOf(session) -> the session's mode as its record says ("ask", "auto") or null. orphansOf(id) -> the process
// groups still running a monitor's command (Linux's /proc; elsewhere none can be found).
export function createMonitors({ ctx, log = null, rulesFor = () => [], options = {}, spawnCommand = defaultSpawn, now = () => Date.now(), alive = processAlive, orphansOf = orphanGroups, endGroup = endProcessGroup, sessionExists = async () => true, modeOf = () => null, self = process.pid } = {}) {
  const { store: storeFile = null, ...rest } = options
  const settings = { ...MONITOR_DEFAULTS, ...rest }
  const running = new Map() // id -> monitor
  const store = storeFile ? monitorStore(storeFile) : null
  let closing = false
  let resuming = null
  // This ghost, in the store: its pid (to tell whether it still runs) and a random id (a pid can be reused).
  const instance = crypto.randomBytes(6).toString("hex")
  const unremoved = new Set() // ended for good, but the store could not be changed then

  const emit = (session, type, data) => log?.emit(session, type, data, { actor: "ghost" }).catch(() => {})

  // The model reads `text`, the monitor's id in it; the person sees `said`.
  async function wake(monitor, text, said) {
    await ctx()
      .session.synthetic(monitorsNote(monitor, text, said))
      .catch((error) => console.error(`ghost: monitor ${monitor.id} could not wake its session: ${error.message}`))
  }

  function flush(monitor) {
    clearTimeout(monitor.batch)
    monitor.batch = null
    if (!monitor.pending.length) return
    const lines = monitor.pending.splice(0)
    monitor.events += lines.length
    const now = Date.now()
    monitor.wakes = monitor.wakes.filter((at) => now - at < 60_000)
    monitor.wakes.push(now)
    void emit(monitor.session, "monitor.event", { monitor: monitor.id, lines })
    void wake(monitor, `<monitor id="${monitor.id}" description="${attr(monitor.description)}">\n${lines.join("\n")}\n</monitor>`, lines.join("\n"))
    if (monitor.wakes.length > settings.maxWakesPerMinute) stop(monitor.id, "too_many_events")
  }

  function line(monitor, text) {
    if (monitor.ended) return
    monitor.pending.push(text.length > settings.maxLineChars ? `${text.slice(0, settings.maxLineChars)} …` : text)
    monitor.batch ??= setTimeout(() => flush(monitor), settings.batchMs)
  }

  function ended(monitor, { code, signal }) {
    if (monitor.ended) return
    flush(monitor)
    monitor.ended = true
    clearTimeout(monitor.timer)
    running.delete(monitor.id)
    const reason = monitor.stopReason ?? (code === 0 ? "exited" : "failed")
    // Closed with ghost, it stays written down for the next ghost to start again; any other end takes it off.
    const resumes = reason === "closed" && Boolean(store) && monitor.resumable === true
    // Taken off; if that fails, the next sweep and this ghost's close try again, and never start it.
    if (!resumes && store && !store.remove(monitor.id)) unremoved.add(monitor.id)
    const how = {
      exited: "exited 0",
      failed: code === null ? `ended by ${signal}` : `exited ${code}`,
      stopped: "stopped",
      timed_out: `ran out of time (${monitor.timeoutMinutes} min)`,
      too_many_events: `stopped: more than ${settings.maxWakesPerMinute} messages a minute; start it again with a tighter filter`,
      closed: "stopped: ghost closed",
    }[reason]
    void emit(monitor.session, "monitor.ended", { monitor: monitor.id, reason, exit_code: code ?? null, events: monitor.events, ...(resumes ? { resumes: true } : {}) })
    if (reason === "stopped" || reason === "closed") return
    const tail = monitor.stderr.length ? `\nIts last error output:\n${monitor.stderr.join("\n")}` : ""
    void wake(monitor, `<monitor id="${monitor.id}" description="${attr(monitor.description)}" ended="${attr(how)}">\nThe monitor ${how} after ${monitor.events} ${monitor.events === 1 ? "event" : "events"}.${tail}\n</monitor>`, `It ${how} after ${monitor.events} ${monitor.events === 1 ? "event" : "events"}.${tail}`)
  }

  function stop(id, reason = "stopped") {
    const monitor = running.get(id)
    if (!monitor || monitor.ended) return false
    // The first reason holds: a monitor stopped on purpose and then closed with ghost is still stopped. Stopped
    // for good, it is taken off at once, so a crash before its command ends can't bring it back.
    monitor.stopReason ??= reason
    if (monitor.stopReason !== "closed" && store && !store.remove(id)) unremoved.add(id)
    monitor.kill()
    return true
  }

  // Runs a monitor's command and keeps it: a new one from `start`, or one written down before, from `resume`.
  // `resumable`: its session's rules allowed the command outright when it started (no yes was asked for).
  function launch({ id, session, agent = null, folder, command, description, timeoutMinutes, started, until, resumable, resumedFrom = false }) {
    const monitor = { id, session, agent, command, description, folder, timeoutMinutes, started, until, resumable, pending: [], stderr: [], events: 0, wakes: [], batch: null, ended: false, stopReason: null }
    const record = { id, session, agent, folder, command, description, timeoutMinutes, started, until, resumable, owner: self, instance, pid: null }
    // Written down as this ghost's before it runs (one the person said yes to as well, so a crash leaves nothing
    // running unseen: the next ghost ends it and tells the session); started again only when that worked.
    // Started again: only while its record is still there (another ghost may have finished it meanwhile).
    if (resumedFrom ? !store?.replace(record) : store && !store.put(record)) {
      if (resumedFrom) return null
    }
    // Waiting for the store may have taken it past its time: left for the next sweep to end and say so.
    if (resumedFrom && Date.parse(until) <= now()) return { expired: true }
    const child = spawnCommand(command, { cwd: folder ?? undefined, env: { ...process.env, GHOST_SESSION_ID: session, GHOST_MONITOR_ID: id } })
    monitor.pid = child.pid
    monitor.kill = () => {
      try {
        process.kill(-child.pid, "SIGTERM")
      } catch {
        child.kill("SIGTERM")
      }
      setTimeout(() => {
        try {
          process.kill(-child.pid, "SIGKILL")
        } catch {}
      }, 5000).unref()
    }
    running.set(id, monitor)
    if (store) store.put({ ...record, pid: child.pid ?? null })
    readLines(child.stdout, (text) => line(monitor, text))
    readLines(child.stderr, (text) => {
      monitor.stderr.push(text.slice(0, settings.maxLineChars))
      if (monitor.stderr.length > settings.tailLines) monitor.stderr.shift()
    })
    child.on("error", (error) => {
      monitor.stderr.push(error.message)
      ended(monitor, { code: 127, signal: null })
    })
    child.on("close", (code, signal) => ended(monitor, { code, signal }))
    monitor.timer = setTimeout(() => stop(id, "timed_out"), Math.max(0, Date.parse(until) - now()))
    monitor.timer.unref?.()
    return monitor
  }

  // Monitors written down by a ghost that closed or crashed, started again where they left off. Only the ghost
  // holding the control socket calls it (`may()` says it still does, checked before each start). One sweep at a
  // time. Returns what it did: { resumed, ended, left }.
  function resume({ may = () => true } = {}) {
    resuming ??= sweep(may).finally(() => {
      resuming = null
    })
    return resuming
  }

  async function sweep(may) {
    const done = { resumed: [], ended: [], left: [] }
    if (!store) return done
    const go = () => !closing && may()
    for (const record of store.all()) {
      if (!go()) break
      if (running.has(record.id)) continue
      // This ghost's own, not running: it ended and could not be taken off then. Taken off now, never started.
      if (record.instance === instance || unremoved.has(record.id)) {
        if (store.remove(record.id)) unremoved.delete(record.id)
        continue
      }
      // Another ghost that is still running has it: not this one's.
      if (record.owner && record.owner !== self && alive(record.owner)) {
        done.left.push(record.id)
        continue
      }
      // Taken off first: a session is told at most once, even when the file can't be written again.
      const drop = async (why, reason) => {
        if (!store.remove(record.id)) return done.left.push(record.id)
        done.ended.push(record.id)
        if (!why) return
        void emit(record.session, "monitor.ended", { monitor: record.id, reason, exit_code: null, events: 0 })
        await wake(record, `<monitor id="${record.id}" description="${attr(record.description)}" ended="${attr(why)}">\nThe monitor ${why} while ghost was not running, so it was not started again. Start it again if the wait goes on.\n</monitor>`, `It ${why} while ghost was not running, so it was not started again.`)
      }
      // A command still running from a ghost that crashed is ended first, whatever happens next, so it never runs
      // twice and never outlives its session: every process group whose environment names this monitor.
      let stuck = false
      const groups = orphansOf(record.id)
      // Where the processes can't be looked at, a group still alive under its old id is waited out, never doubled.
      // And an old group still alive that the search didn't find (another user's view, or `env -i`) is waited out,
      // never ended (its id may be another program's now) and never doubled.
      if (record.pid && groupAlive(record.pid) && !(groups ?? []).includes(record.pid)) stuck = true
      for (const group of groups ?? []) {
        if (!go()) break
        if (!(await endGroup(group))) stuck = true
      }
      if (stuck || !go()) {
        done.left.push(record.id)
        continue
      }
      const exists = await sessionExists(record.session)
      if (!go()) break
      if (exists === null) {
        done.left.push(record.id)
        continue
      }
      if (exists === false) {
        await drop(null)
        continue
      }
      const left = Date.parse(record.until) - now()
      if (!Number.isFinite(left) || left <= 0) {
        await drop(`ran out of time (${record.timeoutMinutes} min)`, "timed_out")
        continue
      }
      // Its session's rules decide again, and a monitor the person had to say yes to is never started silently.
      // A session in ASK mode (its record says so; its own rules are not kept across a restart) never is either.
      const effect = record.resumable === true && modeOf(record.session) !== "ask" ? effectOf(await rulesFor(record.session, record.agent), "shell", record.command) : "ask"
      if (!go()) break
      if (effect !== "allow") {
        await drop("needs a yes for its command now", "stopped")
        continue
      }
      if (!go()) break
      // Its time may have run out meanwhile.
      if (Date.parse(record.until) - now() <= 0) {
        await drop(`ran out of time (${record.timeoutMinutes} min)`, "timed_out")
        continue
      }
      const monitor = launch({ ...record, resumable: true, resumedFrom: true })
      if (monitor?.expired) {
        await drop(`ran out of time (${record.timeoutMinutes} min)`, "timed_out")
        continue
      }
      if (!monitor) {
        done.left.push(record.id)
        continue
      }
      void emit(record.session, "monitor.resumed", { monitor: record.id, description: record.description, until: record.until, remaining_minutes: Math.ceil(left / 60_000) })
      done.resumed.push(record.id)
    }
    return done
  }

  async function start({ session, agent, folder, command, description, timeoutMinutes }) {
    if (typeof command !== "string" || !command.trim()) return "Not started: `command` is the shell command to run."
    if (typeof description !== "string" || !description.trim()) return "Not started: `description` says what it watches, in a few words."
    const minutes = timeoutMinutes ?? settings.timeoutMinutes
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_MINUTES) return `Not started: \`timeoutMinutes\` is a whole number from 1 to ${MAX_MINUTES}.`
    const mine = [...running.values()].filter((monitor) => monitor.session === session)
    if (mine.length >= settings.maxPerSession) return `Not started: this session already has ${mine.length} monitors running (at most ${settings.maxPerSession}). Stop one first.`
    // The command is a shell command of this session: its rules decide it, as OpenCode decides a shell call.
    const effect = effectOf(await rulesFor(session, agent), "shell", command)
    if (closing) return "Not started: ghost is closing."
    if (effect === "deny") return `Not started: this session may not run \`${command.trim().split("\n")[0].slice(0, 200)}\` (its rules deny that shell command).`
    if (effect === "ask") {
      const asked = await askFirst(ctx(), { session, agent, command })
      if (asked !== true) return `Not started: ${asked}`
      if (closing) return "Not started: ghost is closing."
    }
    const id = `mon_${crypto.randomBytes(4).toString("hex")}`
    const until = new Date(now() + minutes * 60_000).toISOString()
    const monitor = launch({ id, session, agent, folder, command, description: description.trim().slice(0, 120), timeoutMinutes: minutes, started: new Date(now()).toISOString(), until, resumable: effect === "allow" })
    void emit(session, "monitor.started", { monitor: id, command, description: monitor.description, timeout_minutes: minutes, until })
    return `Started monitor ${id} (${monitor.description}), for up to ${minutes} min. Each line it prints wakes you, and you are told when it ends. Carry on or end your turn; do not sleep or check on it.`
  }

  return {
    running,
    resume,
    async execute(input, { sessionID, agent, folder }) {
      const action = input?.action
      if (action === "start") return start({ session: sessionID, agent, folder, command: input.command, description: input.description, timeoutMinutes: input.timeoutMinutes })
      if (action === "list") {
        const mine = [...running.values()].filter((monitor) => monitor.session === sessionID)
        if (!mine.length) return "No monitors are running for this session."
        return mine.map((monitor) => `${monitor.id}: ${monitor.description} (since ${monitor.started}, ${monitor.events} events, until ${monitor.until}): ${monitor.command.split("\n")[0].slice(0, 200)}`).join("\n")
      }
      if (action === "stop") {
        const monitor = running.get(input?.id)
        if (!monitor || monitor.session !== sessionID) return `No monitor ${input?.id ?? "(no id)"} is running for this session (\`list\` shows them).`
        stop(monitor.id)
        return `Stopped monitor ${monitor.id} (${monitor.description}).`
      }
      return "`action` is start, list or stop."
    },
    stop,
    // Whether one of the session's monitors still runs and will wake it. One that was stopped says nothing more.
    wakes: (session) => [...running.values()].some((monitor) => monitor.session === session && !monitor.ended && !["stopped", "closed"].includes(monitor.stopReason)),
    // Every monitor of one session (it was removed), or all of them (ghost is closing).
    stopAll(session = null) {
      if (!session) {
        closing = true
        for (const id of [...unremoved]) if (store?.remove(id)) unremoved.delete(id)
      }
      for (const monitor of [...running.values()]) if (!session || monitor.session === session) stop(monitor.id, "closed")
    },
  }
}

// In ASK mode the person says yes first: OpenCode's own permission request for the shell command
// (ctx.permission.assert), the same one a shell call raises. true, or why not.
async function askFirst(ctx, { session, agent, command }) {
  if (typeof ctx?.permission?.assert !== "function") return "this session asks before every shell command, and this OpenCode cannot ask for a monitor's. Run the command once with the shell tool's background option instead."
  try {
    const answer = await ctx.permission.assert({ sessionID: session, action: "shell", resources: [command], ...(agent ? { agent } : {}), metadata: { ghostShift: { monitor: true } } })
    const effect = answer?.effect ?? answer?.data?.effect
    if (effect && effect !== "allow" && effect !== "once" && effect !== "always") return `the shell command was not allowed (${effect}).`
    return true
  } catch (error) {
    return `the shell command was not allowed (${String(error?.message ?? error).slice(0, 200)}).`
  }
}

function defaultSpawn(command, { cwd, env }) {
  return spawn("bash", ["-c", command], { cwd, env, detached: true, stdio: ["ignore", "pipe", "pipe"] })
}

function readLines(stream, onLine) {
  if (!stream) return
  let rest = ""
  stream.setEncoding?.("utf8")
  stream.on("data", (chunk) => {
    const parts = (rest + chunk).split(/\r?\n/)
    rest = parts.pop()
    for (const part of parts) if (part.trim()) onLine(part)
  })
  stream.on("end", () => {
    if (rest.trim()) onLine(rest)
    rest = ""
  })
}

const attr = (text) => String(text).replace(/[&"<>]/g, (c) => ({ "&": "&amp;", '"': "&quot;", "<": "&lt;", ">": "&gt;" })[c])

// Where the monitors that should outlive this ghost are written down: one JSON file, written whole each time
// (a temp file renamed over it), readable by this user only, and changed only under a lock file (`<file>.lock`,
// holding its ghost's pid; one left by a ghost that died is taken over), so two ghosts never lose each other's
// changes. A broken or missing file is an empty list. put and remove say whether the file was written.
export function monitorStore(file, { alive = processAlive, waitMs = 2000, staleMs = 10_000 } = {}) {
  const lockFile = `${file}.lock`
  // The records; a missing file is none. `strict`: a file that can't be read throws (EIO, EACCES), and one that
  // isn't the store's JSON is moved aside (kept, named in the log) rather than written over.
  const read = ({ strict = false } = {}) => {
    let text
    try {
      text = fs.readFileSync(file, "utf8")
    } catch (error) {
      if (error.code === "ENOENT" || !strict) return []
      throw error
    }
    try {
      const data = JSON.parse(text)
      if (!Array.isArray(data?.monitors)) throw new Error("no monitors list")
      return data.monitors.filter((m) => m && typeof m.id === "string" && typeof m.session === "string" && typeof m.command === "string")
    } catch (error) {
      if (!strict) return []
      const aside = `${file}.broken-${Date.now()}`
      fs.renameSync(file, aside)
      console.error(`ghost: the monitors' file could not be read (${error.message}); kept as ${aside}, starting a new one`)
      return []
    }
  }
  const locked = (change) => {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    } catch {}
    const until = Date.now() + waitMs
    let fd = null
    while (fd === null) {
      try {
        fd = fs.openSync(lockFile, "wx", 0o600)
      } catch (error) {
        if (error.code !== "EEXIST") return report(error)
        // A lock whose ghost died, or older than any change takes (one left empty by a crash too), is taken over:
        // removed only while it is still the same file, so two ghosts taking it over at once don't remove the
        // new one. The window left is a few microseconds; the file it guards is written whole either way.
        let holder = 0
        let seen = null
        try {
          seen = fs.statSync(lockFile)
          holder = Number(fs.readFileSync(lockFile, "utf8")) || 0
        } catch {}
        const stale = seen && ((holder && holder !== process.pid && !alive(holder)) || Date.now() - seen.mtimeMs > staleMs)
        if (stale) {
          try {
            if (fs.statSync(lockFile).ino === seen.ino) fs.rmSync(lockFile, { force: true })
          } catch {}
          continue
        }
        if (Date.now() > until) return report(new Error("another ghost holds its lock"))
        if (seen) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)
      }
    }
    try {
      fs.writeSync(fd, String(process.pid))
      const before = read({ strict: true })
      const after = change(before)
      if (after === before) return true
      const temp = `${file}.${process.pid}.tmp`
      fs.writeFileSync(temp, `${JSON.stringify({ monitors: after }, null, 2)}\n`, { mode: 0o600 })
      // Still this ghost's lock (another ghost may have taken it over as stale): else nothing is written.
      if (fs.statSync(lockFile).ino !== fs.fstatSync(fd).ino) {
        fs.rmSync(temp, { force: true })
        return report(new Error("its lock was taken over meanwhile"))
      }
      fs.renameSync(temp, file)
      return true
    } catch (error) {
      return report(error)
    } finally {
      try {
        if (fs.statSync(lockFile).ino === fs.fstatSync(fd).ino) fs.rmSync(lockFile, { force: true })
      } catch {}
      fs.closeSync(fd)
    }
  }
  const report = (error) => {
    console.error(`ghost: monitors could not be written down (${error.message}); a monitor may not outlast this ghost`)
    return false
  }
  return {
    all: read,
    has: (id) => read().some((m) => m.id === id),
    put: (record) => locked((monitors) => [...monitors.filter((m) => m.id !== record.id), record]),
    // Written only over a record that is still there; false when it is gone (or the file can't be written).
    replace: (record) => {
      let found = false
      const ok = locked((monitors) => {
        found = monitors.some((m) => m.id === record.id)
        return found ? monitors.map((m) => (m.id === record.id ? record : m)) : monitors
      })
      return ok && found
    },
    remove: (id) => locked((monitors) => (monitors.some((m) => m.id === id) ? monitors.filter((m) => m.id !== id) : monitors)),
  }
}

function processAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === "EPERM"
  }
}

// A monitor's command still running after its ghost crashed: the process group of every process of this user
// whose environment names the monitor (GHOST_MONITOR_ID, which its command and everything it started inherit),
// found in Linux's /proc, so a group whose first process ended is found by the rest. null where /proc can't be
// read (then the old group, if still alive, is waited out); a command that clears its own environment
// (`env -i ...`) can't be found.
function orphanGroups(id, root = "/proc") {
  const groups = new Set()
  let names
  try {
    names = fs.readdirSync(root).filter((name) => /^\d+$/.test(name))
  } catch {
    return null
  }
  const mark = `GHOST_MONITOR_ID=${id}`
  for (const name of names) {
    try {
      if (!fs.readFileSync(`${root}/${name}/environ`, "utf8").split("\0").includes(mark)) continue
      // stat: pid (comm) state ppid pgrp ...; comm may hold spaces, so read after its last ")".
      const stat = fs.readFileSync(`${root}/${name}/stat`, "utf8")
      const group = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[2])
      if (group > 1 && group !== process.pid) groups.add(group)
    } catch {}
  }
  return [...groups]
}

function groupAlive(pgid) {
  try {
    process.kill(-pgid, 0)
    return true
  } catch (error) {
    return error.code === "EPERM"
  }
}

// Ends a process group and waits for it to be gone: SIGTERM, then SIGKILL after 5 s. true once it is gone.
async function endProcessGroup(pgid) {
  const gone = () => {
    try {
      process.kill(-pgid, 0)
      return false
    } catch (error) {
      return error.code === "ESRCH"
    }
  }
  try {
    process.kill(-pgid, "SIGTERM")
  } catch {}
  for (let i = 0; i < 100 && !gone(); i++) {
    if (i === 50) {
      try {
        process.kill(-pgid, "SIGKILL")
      } catch {}
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  return gone()
}
