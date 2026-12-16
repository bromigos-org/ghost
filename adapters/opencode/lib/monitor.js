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
// message (ctx.session.synthetic). A monitor lives as long as the ghost process that started it; `ghost run`
// does not wait for one (a background shell is the way to wait there).

import { spawn } from "node:child_process"
import crypto from "node:crypto"
import { effectOf } from "./permissions.js"

export const MONITOR_TOOL = "monitor"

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
    timeoutMinutes: { type: "integer", minimum: 1, maximum: 1440, description: "start: stop it after this long (default 30, at most 1440)" },
    id: { type: "string", description: "stop: the monitor's id" },
  },
  required: ["action"],
  additionalProperties: false,
}

export const MONITOR_DEFAULTS = { batchMs: 2000, timeoutMinutes: 30, maxPerSession: 8, maxWakesPerMinute: 20, tailLines: 20, maxLineChars: 2000 }

// ctx: () => OpenCode's plugin context. rulesFor(session, agent) -> the permission rules that session runs under
// (its job's and its own), to decide the command the way OpenCode decides a shell call.
export function createMonitors({ ctx, log = null, rulesFor = () => [], options = {}, spawnCommand = defaultSpawn } = {}) {
  const settings = { ...MONITOR_DEFAULTS, ...options }
  const running = new Map() // id -> monitor

  const emit = (session, type, data) => log?.emit(session, type, data, { actor: "ghost" }).catch(() => {})

  async function wake(monitor, text, description) {
    await ctx()
      .session.synthetic({ sessionID: monitor.session, text, description, metadata: { ghostShift: { monitor: monitor.id } } })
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
    void wake(monitor, `<monitor id="${monitor.id}" description="${attr(monitor.description)}">\n${lines.join("\n")}\n</monitor>`, `monitor: ${monitor.description}`)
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
    const how = {
      exited: "exited 0",
      failed: code === null ? `ended by ${signal}` : `exited ${code}`,
      stopped: "stopped",
      timed_out: `ran out of time (${monitor.timeoutMinutes} min)`,
      too_many_events: `stopped: more than ${settings.maxWakesPerMinute} messages a minute; start it again with a tighter filter`,
      closed: "stopped: ghost closed",
    }[reason]
    void emit(monitor.session, "monitor.ended", { monitor: monitor.id, reason, exit_code: code ?? null, events: monitor.events })
    if (reason === "stopped" || reason === "closed") return
    const tail = monitor.stderr.length ? `\nIts last error output:\n${monitor.stderr.join("\n")}` : ""
    void wake(monitor, `<monitor id="${monitor.id}" description="${attr(monitor.description)}" ended="${attr(how)}">\nThe monitor ${how} after ${monitor.events} ${monitor.events === 1 ? "event" : "events"}.${tail}\n</monitor>`, `monitor ended: ${monitor.description}`)
  }

  function stop(id, reason = "stopped") {
    const monitor = running.get(id)
    if (!monitor || monitor.ended) return false
    monitor.stopReason = reason
    monitor.kill()
    return true
  }

  async function start({ session, agent, folder, command, description, timeoutMinutes }) {
    if (typeof command !== "string" || !command.trim()) return "Not started: `command` is the shell command to run."
    if (typeof description !== "string" || !description.trim()) return "Not started: `description` says what it watches, in a few words."
    const minutes = timeoutMinutes ?? settings.timeoutMinutes
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) return "Not started: `timeoutMinutes` is a whole number from 1 to 1440."
    const mine = [...running.values()].filter((monitor) => monitor.session === session)
    if (mine.length >= settings.maxPerSession) return `Not started: this session already has ${mine.length} monitors running (at most ${settings.maxPerSession}). Stop one first.`
    // The command is a shell command of this session: its rules decide it, as OpenCode decides a shell call.
    const effect = effectOf(await rulesFor(session, agent), "shell", command)
    if (effect === "deny") return `Not started: this session may not run \`${command.trim().split("\n")[0].slice(0, 200)}\` (its rules deny that shell command).`
    if (effect === "ask") {
      const asked = await askFirst(ctx(), { session, agent, command })
      if (asked !== true) return `Not started: ${asked}`
    }
    const id = `mon_${crypto.randomBytes(4).toString("hex")}`
    const monitor = { id, session, command, description: description.trim().slice(0, 120), folder, timeoutMinutes: minutes, started: new Date().toISOString(), pending: [], stderr: [], events: 0, wakes: [], batch: null, ended: false, stopReason: null }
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
    monitor.timer = setTimeout(() => stop(id, "timed_out"), minutes * 60_000)
    monitor.timer.unref?.()
    void emit(session, "monitor.started", { monitor: id, command, description: monitor.description, timeout_minutes: minutes })
    return `Started monitor ${id} (${monitor.description}), for up to ${minutes} min. Each line it prints wakes you, and you are told when it ends. Carry on or end your turn; do not sleep or check on it.`
  }

  return {
    running,
    async execute(input, { sessionID, agent, folder }) {
      const action = input?.action
      if (action === "start") return start({ session: sessionID, agent, folder, command: input.command, description: input.description, timeoutMinutes: input.timeoutMinutes })
      if (action === "list") {
        const mine = [...running.values()].filter((monitor) => monitor.session === sessionID)
        if (!mine.length) return "No monitors are running for this session."
        return mine.map((monitor) => `${monitor.id}: ${monitor.description} (since ${monitor.started}, ${monitor.events} events, up to ${monitor.timeoutMinutes} min): ${monitor.command.split("\n")[0].slice(0, 200)}`).join("\n")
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
    // Every monitor of one session (it was removed), or all of them (ghost is closing).
    stopAll(session = null) {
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
