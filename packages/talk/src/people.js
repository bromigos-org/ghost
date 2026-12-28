// Who is there to talk to: ghost's own sessions, and the Claude Code and Codex sessions on this computer, as ghost's
// durable log has them (`sessions.list`), and those whose door is open now (doors.js). Only sessions of one company are
// ever named to each other: the others are not listed, not counted, and asking for one by its id says it isn't there.

import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { isLive, listSessions, readEvents } from "../../control/src/index.js"
import { companyResolver, mirrorSessionId, PERSONAL } from "../../transfer/src/mirror.js"
import { TOOL_NAMES } from "../../transfer/src/discover.js"
import { ago, jobName, nameFor } from "./words.js"

export const CLAUDE = "claude-code"
export const CODEX = "codex"
export const addressOf = (tool, id) => mirrorSessionId(tool, id)
export function partsOf(address) {
  const match = /^mirror_([a-z-]+)_(.+)$/.exec(String(address))
  return match ? { tool: match[1], id: match[2] } : { tool: "ghost", id: String(address) }
}
export const toolName = (address) => TOOL_NAMES[partsOf(address).tool] ?? "ghost"

// A folder's company by ghost.json alone. GHOST_COMPANY is left out: it speaks for the program it was set for, never for the
// other sessions here.
export const companyBy = (config, env = process.env) => {
  const { GHOST_COMPANY, ...rest } = env
  return companyResolver({ company: config.company ?? null, folders: config.companyFolders ?? {}, env: rest })
}

// Whether a session in `folder` may know of one in `other`: the same company's, and of private folders (no company names them)
// only the same one, or one inside the other. The home folder holds every private one, so there only the same counts.
export function reachBy(companyOf, home = os.homedir()) {
  const real = (folder) => {
    try {
      return fs.realpathSync(folder)
    } catch {
      return path.resolve(folder)
    }
  }
  const inside = (outer, inner) => outer !== "/" && outer !== real(home) && inner.startsWith(`${outer}${path.sep}`)
  return (folder, other, company = companyOf(other)) => {
    if (!folder || !other || companyOf(folder) !== company) return false
    if (company !== PERSONAL) return true
    const [a, b] = [real(folder), real(other)]
    return a === b || inside(a, b) || inside(b, a)
  }
}

const RECENT = 24 * 60 * 60 * 1000

// Every session one in `folder` can reach: { address, tool, name, job, title, folder, parent, state, updated, there }.
export async function people({ eventsDir, folder, reaches, open = [] }) {
  const doorsOpen = new Map(open.map((door) => [door.address, door]))
  const engines = new Map()
  const live = async (row) => {
    const socket = row.engine?.socket
    if (!socket) return false
    if (!engines.has(socket)) engines.set(socket, isLive(socket))
    return engines.get(socket)
  }
  const found = []
  for (const row of listSessions(eventsDir)) {
    const tool = row.mirror ? partsOf(row.session).tool : "ghost"
    if (![CLAUDE, CODEX, "ghost"].includes(tool)) continue // no way in
    if (!reaches(folder, row.folder, row.mirror?.company)) continue
    const door = doorsOpen.get(row.session)
    doorsOpen.delete(row.session)
    const there = row.mirror ? Boolean(door) : await live(row)
    found.push({
      address: row.session,
      tool,
      job: row.job ?? null,
      who: row.name ?? null,
      title: row.title ?? null,
      folder: row.folder ?? null,
      parent: row.parent ?? null,
      state: row.mirror ? (door?.state ?? null) : row.state,
      asks: row.mirror ? 0 : row.pending.permissions.length + row.pending.questions.length,
      updated: row.updated,
      there,
      seq: row.last_seq,
      name: nameOf({ tool, who: row.name, job: row.job, title: row.title, folder: row.folder }),
    })
  }
  // One so new that ghost hasn't seen it yet.
  for (const door of doorsOpen.values()) {
    if (!door.address || !reaches(folder, door.folder)) continue
    found.push({ address: door.address, tool: partsOf(door.address).tool, job: null, who: null, title: null, folder: door.folder, parent: null, state: door.state ?? null, asks: 0, updated: door.since, there: true, seq: 0, name: door.name })
  }
  return found.sort((a, b) => String(b.updated).localeCompare(String(a.updated)))
}

// "Builder: mend the gate" -> "mend the gate": the job is said already.
const bare = (title) => title?.replace(/^[^:]{1,20}: /, "")
export const nameOf = ({ tool, who, job, title, folder }) =>
  tool === "ghost" ? nameFor(who ?? jobName(job) ?? "ghost", bare(title)) : nameFor(TOOL_NAMES[tool], folder && path.basename(folder))

// Those worth showing first: at work, open now, or active in the last day.
export const current = (all, now = Date.now()) => all.filter((one) => one.there || ["working", "blocked"].includes(one.state) || now - Date.parse(one.updated) < RECENT)

// One session by its address, or by a name that fits only one other than the asking session `me`: { one } or { error }.
export function pick(all, wanted, me = null) {
  const asked = String(wanted ?? "").trim()
  const exact = all.find((one) => one.address === asked)
  if (exact) return { one: exact }
  const word = asked.toLowerCase()
  const fits = word ? current(all).filter((one) => one.address !== me && [one.name, one.title, one.who, one.job].some((text) => text?.toLowerCase().includes(word))) : []
  if (fits.length === 1) return { one: fits[0] }
  if (fits.length) return { error: `${fits.length} sessions fit "${asked}": ${fits.slice(0, 5).map((one) => `${one.address} (${one.name})`).join(", ")}. Give the id.` }
  return { error: `There is no session "${asked}" here that you can reach. The sessions tool lists them.` }
}

// How long it has been at it, and the last thing it did, from its own events.
export function progress(eventsDir, one, now = Date.now()) {
  if (one.tool !== "ghost") return null
  let events = []
  try {
    events = readEvents(eventsDir, one.address, { after: Math.max(0, one.seq - 400), limit: 400 }).events
  } catch {}
  const run = events.findLast((event) => event.type === "run.started")
  const last = events.findLast((event) => ["message.assistant", "tool.started", "job.delegated", "check.finished"].includes(event.type))
  const did = !last ? null : last.type === "message.assistant" ? line(last.data.text) : last.type === "tool.started" ? line(`${last.data.tool} ${last.data.summary ?? ""}`) : last.type === "job.delegated" ? `handed work to the ${jobName(last.data.job) ?? last.data.job}` : `${last.data.kind} ${last.data.ok ? "passed" : "failed"}`
  return { since: one.state === "working" || one.state === "blocked" ? (run?.at ?? null) : null, did, at: last?.at ?? one.updated, now }
}
const line = (text) => String(text ?? "").replace(/\s+/g, " ").trim().slice(0, 160)

export function describe(eventsDir, one, { me = null, now = Date.now() } = {}) {
  const done = progress(eventsDir, one, now)
  const state = one.address === me ? "this session" : one.tool === "ghost" ? (one.asks ? "waits for the person" : one.there || one.state !== "working" ? one.state : "not running") : one.there ? (one.state ?? "open") : "not open now (a message waits for its next start)"
  const parts = [
    `${one.address}`,
    [one.name, one.title && !one.name.endsWith(bare(one.title)) ? `"${line(bare(one.title)).slice(0, 80)}"` : null].filter(Boolean).join(" "),
    `${state}${done?.since ? ` for ${ago(done.since, now)}` : ""}`,
    one.parent ? `helper of ${one.parent}` : null,
    done?.did ? `last, ${ago(done.at, now)} ago: ${done.did}` : `last active ${ago(one.updated, now)} ago`,
  ]
  return parts.filter(Boolean).join(" | ")
}

export const folderThere = (folder) => Boolean(folder && fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory())
