// Finding this computer's Claude Code and Codex sessions, for the mirror (mirror.js), which lists them next to
// ghost's own and keeps them current.
//
// What it reads, and nothing more:
//   Claude Code  <CLAUDE_CONFIG_DIR or ~/.claude>/projects/*/*.jsonl          (its own subagents' files, one
//                                                                             folder further down, are not sessions)
//   Codex        <CODEX_HOME or ~/.codex>/sessions/**/rollout-*.jsonl          (its subagent threads are left out)
// The names, sizes and times of those files; the first 8 KB of each Codex file, to leave out its subagent
// threads; and for the sessions on the page being listed only, the first 256 KB and the last 64 KB of each
// file: the folder, the last activity and the first line the person typed. Never a tool's settings,
// sign-ins, history index or databases, and never a whole session file (that is the import, when the
// person opens one). Nothing is sent anywhere. The first line is cut short and goes through the same
// secret masks as every imported text (packages/session's redact).
//
// A listing is newest first and holds at most the newest 2,000 sessions per tool (Codex's subagent threads
// left out first); a page holds 20 by default (200 at most), and `next_offset` says where the next starts.

import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { redact } from "../../session/src/index.js"

export const DISCOVER_LIMITS = { head: 256 * 1024, tail: 64 * 1024, probe: 8 * 1024, page: 20, maxPage: 200, files: 2000, probes: 20000, first: 120 }
export const TOOL_NAMES = { "claude-code": "Claude Code", codex: "Codex", ghost: "ghost" }
const UUID = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i

// Where each tool keeps its sessions, honouring the same overrides the tools themselves do.
export function sessionRoots(env = process.env, home = os.homedir()) {
  return {
    "claude-code": path.join(env.CLAUDE_CONFIG_DIR || path.join(home, ".claude"), "projects"),
    codex: path.join(env.CODEX_HOME || path.join(home, ".codex"), "sessions"),
  }
}

// A session's id from its file name: Claude Code names the file after the session, Codex ends the rollout's
// name with it.
export function idOfFile(file) {
  return path.basename(file).match(UUID)?.[1]?.toLowerCase() ?? null
}

export const refOf = (tool, id) => `${tool}:${id}`
export function parseRef(text) {
  const match = /^(claude-code|codex):([0-9a-f-]{36})$/i.exec(String(text ?? "").trim())
  return match ? { tool: match[1].toLowerCase(), id: match[2].toLowerCase() } : null
}

const entries = (dir) => {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return []
  }
}
const statOf = (file) => {
  try {
    const stat = fs.statSync(file)
    return stat.isFile() && stat.size > 0 ? stat : null
  } catch {
    return null
  }
}

// The candidate files, newest first: names and stats only. Links are not followed.
function claudeFiles(root) {
  const found = []
  for (const project of entries(root)) {
    if (!project.isDirectory()) continue
    for (const entry of entries(path.join(root, project.name))) {
      if (!entry.isFile() || !entry.name.endsWith(".jsonl") || !idOfFile(entry.name)) continue
      const file = path.join(root, project.name, entry.name)
      const stat = statOf(file)
      if (stat) found.push({ tool: "claude-code", file, id: idOfFile(entry.name), mtimeMs: stat.mtimeMs, size: stat.size, ino: stat.ino })
    }
  }
  return found
}

function codexFiles(root, depth = 0, found = []) {
  for (const entry of entries(root)) {
    const file = path.join(root, entry.name)
    if (entry.isDirectory() && depth < 4) codexFiles(file, depth + 1, found)
    else if (entry.isFile() && /^rollout-.*\.jsonl$/.test(entry.name) && idOfFile(entry.name)) {
      const stat = statOf(file)
      if (stat) found.push({ tool: "codex", file, id: idOfFile(entry.name), mtimeMs: stat.mtimeMs, size: stat.size, ino: stat.ino })
    }
  }
  return found
}

function readRange(file, start, length) {
  const fd = fs.openSync(file, "r")
  try {
    const buffer = Buffer.alloc(length)
    const read = fs.readSync(fd, buffer, 0, length, start)
    return buffer.subarray(0, read).toString("utf8")
  } finally {
    fs.closeSync(fd)
  }
}

// Whole JSON records from a slice of a file: a cut line at either end is dropped.
function records(text, { cutStart = false, cutEnd = false } = {}) {
  const lines = text.split("\n")
  if (cutStart) lines.shift()
  if (cutEnd) lines.pop()
  return lines.flatMap((line) => {
    if (!line.trim()) return []
    try {
      return [JSON.parse(line)]
    } catch {
      return []
    }
  })
}

// A Codex subagent thread names its parent near the top of its first record.
function isCodexSubagent(file) {
  let head
  try {
    head = readRange(file, 0, DISCOVER_LIMITS.probe)
  } catch {
    return true
  }
  return /"parent_thread_id"\s*:\s*"[^"]/.test(head) || /"source"\s*:\s*\{\s*"subagent"/.test(head)
}

const oneLine = (text) => {
  const line = String(text ?? "").replace(/\s+/g, " ").trim()
  if (!line) return null
  const max = DISCOVER_LIMITS.first
  const masked = redact(line, Number.MAX_SAFE_INTEGER)
  return masked.length > max ? `${masked.slice(0, max - 1)}…` : masked
}

// The first thing the person typed. Text the tools add themselves comes in tags (<command-name>,
// <environment_context>, <system-reminder>...) or as AGENTS.md; a slash command with arguments reads as
// "/name args".
function typedLine(text) {
  const trimmed = String(text ?? "").trim()
  if (!trimmed) return null
  const command = /<command-name>\s*([^<]+?)\s*<\/command-name>/.exec(trimmed)
  if (command) {
    // "/review 42" says what the session is about; a bare "/clear" does not.
    const args = (/<command-args>([\s\S]*?)<\/command-args>/.exec(trimmed)?.[1] ?? "").trim()
    return args ? `${command[1].startsWith("/") ? "" : "/"}${command[1]} ${args}` : null
  }
  if (trimmed.startsWith("<") || /^# AGENTS\.md instructions/i.test(trimmed) || /^Caveat: /.test(trimmed)) return null
  return trimmed
}

const textOf = (content) =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content
          .filter((part) => part && (part.type === "text" || part.type === "input_text"))
          .map((part) => part.text ?? "")
          .join("\n")
      : ""

function claudeDetails(head, tail) {
  let folder = null
  let first = null
  let summary = null
  for (const record of head) {
    if (record.type === "summary" && !summary) summary = record.summary
    if ((record.type !== "user" && record.type !== "assistant") || record.isSidechain) continue
    folder ??= record.cwd ?? null
    if (record.type === "user" && !record.isMeta && first === null) first = typedLine(textOf(record.message?.content))
    if (folder && first !== null) break
  }
  for (const record of tail) folder ??= record.isSidechain ? null : (record.cwd ?? null)
  return { folder, first: first ?? summary ?? null }
}

function codexDetails(head, tail) {
  let folder = null
  let first = null
  let subagent = false
  for (const record of head) {
    const item = record.payload ?? {}
    if (record.type === "session_meta") {
      folder = item.cwd ?? folder
      subagent = Boolean(item.parent_thread_id || (item.source && typeof item.source === "object" && item.source.subagent))
    } else if (record.type === "event_msg" && item.type === "user_message" && first === null) first = typedLine(item.message)
    else if (record.type === "response_item" && item.type === "message" && item.role === "user" && first === null) first = typedLine(textOf(item.content))
    if (folder && first !== null) break
  }
  for (const record of tail) if (record.type === "turn_context") folder ??= record.payload?.cwd ?? null
  return { folder, first, subagent }
}

// The last activity: the newest timestamp in the file's tail, else the file's own time.
function lastActivity(tail, mtimeMs) {
  for (let i = tail.length - 1; i >= 0; i--) {
    const at = Date.parse(tail[i].timestamp ?? "")
    if (Number.isFinite(at)) return new Date(at).toISOString()
  }
  return new Date(mtimeMs).toISOString()
}

// One discovery per process: rows are kept by file, size and time, so a listing asked for often (a desktop
// app polling the control socket) reads only the files that changed.
export function createDiscovery({ env = process.env, home = os.homedir() } = {}) {
  const probes = new Map() // file -> { key, subagent }
  const rows = new Map() // file -> { key, row }
  const key = (candidate) => `${candidate.size}:${candidate.mtimeMs}`

  const keep = (candidate) => {
    if (candidate.tool !== "codex") return true
    const seen = probes.get(candidate.file)
    if (seen?.key === key(candidate)) return !seen.subagent
    const subagent = isCodexSubagent(candidate.file)
    probes.set(candidate.file, { key: key(candidate), subagent })
    return !subagent
  }

  // Every session file worth listing, newest first, with no file opened but Codex's first 8 KB.
  const candidates = () => {
    const roots = sessionRoots(env, home)
    // Codex's subagent threads are left out before the cap, so they never crowd out real sessions; at most
    // `probes` files per tool are looked at (each once: the probe is kept by file, size and time).
    const byTool = [claudeFiles(roots["claude-code"]), codexFiles(roots.codex)].map((list) => {
      const kept = []
      for (const candidate of list.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, DISCOVER_LIMITS.probes)) {
        if (kept.length >= DISCOVER_LIMITS.files) break
        if (keep(candidate)) kept.push(candidate)
      }
      return kept
    })
    return { roots, all: byTool.flat().sort((a, b) => b.mtimeMs - a.mtimeMs) }
  }

  const describe = (candidate) => {
    const cached = rows.get(candidate.file)
    if (cached?.key === key(candidate)) return cached.row
    const headLength = Math.min(candidate.size, DISCOVER_LIMITS.head)
    const head = records(readRange(candidate.file, 0, headLength), { cutEnd: headLength < candidate.size })
    const tailStart = Math.max(headLength, candidate.size - DISCOVER_LIMITS.tail)
    const tail = tailStart < candidate.size ? records(readRange(candidate.file, tailStart, candidate.size - tailStart), { cutStart: true }) : head
    const details = candidate.tool === "claude-code" ? claudeDetails(head, tail) : codexDetails(head, tail)
    const row = {
      ref: refOf(candidate.tool, candidate.id),
      tool: candidate.tool,
      id: candidate.id,
      folder: details.folder,
      updated: lastActivity(tail.length ? tail : head, candidate.mtimeMs),
      first: oneLine(details.first),
      file: candidate.file,
    }
    rows.set(candidate.file, { key: key(candidate), row })
    return row
  }

  return {
    // Every session file worth listing, newest first: { tool, file, id, mtimeMs, size, ino }.
    scan: () => candidates().all,
    roots: () => sessionRoots(env, home),
    // One file's row: folder, last activity and masked first line, from its head and tail only.
    describe,
    // { sessions, total, counts: { "claude-code", codex }, offset, next_offset, roots }
    list({ limit = DISCOVER_LIMITS.page, offset = 0, tool = null } = {}) {
      const size = Math.max(1, Math.min(Number.isInteger(limit) ? limit : DISCOVER_LIMITS.page, DISCOVER_LIMITS.maxPage))
      const start = Math.max(0, Number.isInteger(offset) ? offset : 0)
      const { roots, all } = candidates()
      const counts = { "claude-code": 0, codex: 0 }
      for (const candidate of all) counts[candidate.tool]++
      const chosen = tool ? all.filter((candidate) => candidate.tool === tool) : all
      const sessions = []
      for (const candidate of chosen.slice(start, start + size)) {
        try {
          sessions.push(describe(candidate))
        } catch {}
      }
      const next = start + size < chosen.length ? start + size : null
      return { sessions, total: chosen.length, counts, offset: start, next_offset: next, roots }
    },
    // The file of one session by its ref ("codex:<id>"), only from the places discovery reads.
    find(ref) {
      const parsed = typeof ref === "string" ? parseRef(ref) : ref
      if (!parsed) return null
      const candidate = candidates().all.find((entry) => entry.tool === parsed.tool && entry.id === parsed.id)
      return candidate ? describe(candidate) : null
    },
    // How many there are, by tool, with no session file read (Codex's first 8 KB aside).
    counts() {
      const counts = { "claude-code": 0, codex: 0 }
      for (const candidate of candidates().all) counts[candidate.tool]++
      return counts
    },
  }
}

// One line for `ghost setup`.
export function foundLine(counts) {
  const claude = counts["claude-code"] ?? 0
  const codex = counts.codex ?? 0
  if (!claude && !codex) return "No Claude Code or Codex sessions found on this computer."
  const parts = [claude && `${claude} Claude Code ${claude === 1 ? "session" : "sessions"}`, codex && `${codex} Codex ${codex === 1 ? "session" : "sessions"}`].filter(Boolean)
  return `Found ${parts.join(" and ")} on this computer; ghost lists them with its own and keeps them current while it runs.`
}
