// Finding this computer's Claude Code, Codex, Copilot CLI, Gemini CLI and Cursor sessions, for the mirror (mirror.js), which lists
// them next to ghost's own and keeps them current.
//
// What it reads, and nothing more:
//   Claude Code  <CLAUDE_CONFIG_DIR or ~/.claude>/projects/*/*.jsonl          (its subagents' transcripts,
//                <...>/projects/*/<session>/subagents/agent-*.jsonl            go under their session)
//   Codex        <CODEX_HOME or ~/.codex>/sessions/**/rollout-*.jsonl          (its subagent threads go under
//                                                                             their session)
//   Copilot CLI  <COPILOT_HOME or ~/.copilot>/session-state/<id>/events.jsonl
//   Gemini CLI   <GEMINI_CLI_HOME or ~>/.gemini/tmp/<project>/chats/session-*.json[l]
//                (the first 8 KB for the full session ID)
//   Cursor       ~/.cursor/projects/<project>/agent-transcripts/<id>.jsonl or .../<id>/<id>.jsonl
//                (its agent's transcripts only; never its SQLite stores)
// The names, sizes and times of those files; the first 8 KB of each Codex file, to tell its subagent
// threads and their sessions; the last 64 KB of a subagent transcript for its outcome, when its session's
// brief is made; and for the sessions on the page being listed only, the first 256 KB and the last 64 KB of each
// file: the folder, the last activity and the first line the person typed. Never a tool's settings,
// sign-ins, history index or databases, and never a whole session file (that is the import, when the
// person opens one). Nothing is sent anywhere. The first line is cut short and goes through the same
// secret masks as every imported text (packages/session's redact).
//
// A listing is newest first and holds every session (up to 20,000 per tool); subagent transcripts (Claude
// Code's agent-*.jsonl, Codex's subagent threads) are not sessions of their own but are counted under their
// session. A page holds 20 by default (200 at most), and `next_offset` says where the next starts.

import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { CURSOR, cursorId, cursorMessage } from "./cursor.js"
import { GEMINI, GEMINI_FILE, geminiHeader, geminiPreview, geminiText } from "./gemini.js"
import { redact } from "../../session/src/index.js"

export const DISCOVER_LIMITS = { head: 256 * 1024, tail: 64 * 1024, probe: 8 * 1024, page: 20, maxPage: 200, files: 20000, first: 120 }
export const TOOL_NAMES = { "claude-code": "Claude Code", codex: "Codex", "copilot-cli": "Copilot CLI", [GEMINI]: "Gemini CLI", [CURSOR]: "Cursor", ghost: "ghost" }
// The tools whose sessions discovery finds, in the order they are counted.
export const FOUND_TOOLS = ["claude-code", "codex", "copilot-cli", GEMINI, CURSOR]
const UUID = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i
const UUID_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// Where Claude Code and Codex keep their sessions, honouring the same overrides the tools themselves do.
export function sessionRoots(env = process.env, home = os.homedir()) {
  return {
    "claude-code": path.join(env.CLAUDE_CONFIG_DIR || path.join(home, ".claude"), "projects"),
    codex: path.join(env.CODEX_HOME || path.join(home, ".codex"), "sessions"),
  }
}

// Where every tool discovery reads keeps its sessions: Claude Code's and Codex's, and Copilot CLI's
// (COPILOT_HOME moves ~/.copilot, as @github/copilot-sdk's README says).
export function toolRoots(env = process.env, home = os.homedir()) {
  return {
    ...sessionRoots(env, home),
    "copilot-cli": path.join(env.COPILOT_HOME || path.join(home, ".copilot"), "session-state"),
    [GEMINI]: path.join(env.GEMINI_CLI_HOME || home, ".gemini", "tmp"),
    // Cursor reads no variable that moves ~/.cursor, so neither does ghost.
    [CURSOR]: path.join(home, ".cursor", "projects"),
  }
}

// A session's id from its file name: Claude Code names the file after the session, Codex ends the rollout's
// name with it.
export function idOfFile(file) {
  return path.basename(file).match(UUID)?.[1]?.toLowerCase() ?? null
}

export const refOf = (tool, id) => `${tool}:${id}`
export function parseRef(text) {
  const cursor = /^cursor:(.+)$/i.exec(String(text ?? "").trim())
  if (cursor) return cursorId(cursor[1]) ? { tool: CURSOR, id: cursorId(cursor[1]) } : null
  const match = /^(claude-code|codex|copilot-cli|gemini-cli):([0-9a-f-]{36})$/i.exec(String(text ?? "").trim())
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

// The candidate files: names and stats only, links not followed. `tally` counts every file looked at and why
// one is not a session of its own. Claude Code's subagents (<project>/<session>/subagents/agent-*.jsonl) go
// to `children`, under their session's id.
function claudeFiles(root, tally, children) {
  const found = []
  for (const project of entries(root)) {
    if (!project.isDirectory()) continue
    for (const entry of entries(path.join(root, project.name))) {
      const file = path.join(root, project.name, entry.name)
      if (entry.isDirectory() && idOfFile(`${entry.name}.jsonl`)) {
        for (const agent of entries(path.join(file, "subagents"))) {
          if (!agent.isFile() || !agent.name.endsWith(".jsonl")) continue
          const child = path.join(file, "subagents", agent.name)
          const stat = statOf(child)
          tally.files++
          if (!stat) {
            tally.skipped.empty++
            continue
          }
          const parent = entry.name.toLowerCase()
          if (!children.has(parent)) children.set(parent, [])
          children.get(parent).push({ tool: "claude-code", file: child, id: agent.name.slice(0, -6), parent, mtimeMs: stat.mtimeMs, size: stat.size })
        }
        continue
      }
      if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue
      tally.files++
      if (!idOfFile(entry.name)) {
        tally.skipped.name++
        continue
      }
      const stat = statOf(file)
      if (stat) found.push({ tool: "claude-code", file, id: idOfFile(entry.name), mtimeMs: stat.mtimeMs, size: stat.size, ino: stat.ino })
      else tally.skipped.empty++
    }
  }
  return found
}

function codexFiles(root, tally, depth = 0, found = []) {
  for (const entry of entries(root)) {
    const file = path.join(root, entry.name)
    if (entry.isDirectory() && depth < 4) codexFiles(file, tally, depth + 1, found)
    else if (entry.isFile() && /^rollout-.*\.jsonl$/.test(entry.name)) {
      tally.files++
      if (!idOfFile(entry.name)) {
        tally.skipped.name++
        continue
      }
      const stat = statOf(file)
      if (stat) found.push({ tool: "codex", file, id: idOfFile(entry.name), mtimeMs: stat.mtimeMs, size: stat.size, ino: stat.ino })
      else tally.skipped.empty++
    }
  }
  return found
}

// Copilot CLI: one folder per session, named by its id, holding the session's events.jsonl. No link is
// followed: not a .copilot (or COPILOT_HOME) folder that is a link, a session-state folder that is itself a link, a session folder that is one, or an events.jsonl
// that is one (counted as `linked`). A file that is missing is simply not there yet; one that cannot be
// looked at (permissions, an I/O error) is counted as `unreadable`, never taken for missing.
function copilotFiles(root, tally) {
  const found = []
  if (lstatOf(path.dirname(root), tally)?.isSymbolicLink()) {
    tally.skipped.linked = (tally.skipped.linked ?? 0) + 1
    return found
  }
  const top = lstatOf(root, tally)
  if (!top) return found
  if (top.isSymbolicLink()) {
    tally.skipped.linked = (tally.skipped.linked ?? 0) + 1
    return found
  }
  for (const entry of entries(root)) {
    if (entry.isSymbolicLink()) tally.skipped.linked = (tally.skipped.linked ?? 0) + 1
    if (!entry.isDirectory()) continue
    const file = path.join(root, entry.name, "events.jsonl")
    const stat = lstatOf(file, tally)
    if (!stat) continue
    if (!stat.isFile()) {
      if (stat.isSymbolicLink()) tally.skipped.linked = (tally.skipped.linked ?? 0) + 1
      continue
    }
    tally.files++
    if (!UUID_NAME.test(entry.name)) {
      tally.skipped.name++
      continue
    }
    if (stat.size > 0) found.push({ tool: "copilot-cli", file, id: entry.name.toLowerCase(), mtimeMs: stat.mtimeMs, size: stat.size, ino: stat.ino })
    else tally.skipped.empty++
  }
  return found
}

// Only the main chat files, one directory below tmp. The short filename ID
// can collide, and a migrated .jsonl can coexist with its .json predecessor.
// Links are not followed: a .gemini folder, its tmp folder, a project, its chats folder or a chat file that
// is one is counted as `linked`. Nothing else in a project folder is opened (not its .project_root).
function geminiFiles(root, tally, probe) {
  const found = new Map()
  const linked = () => (tally.skipped.linked = (tally.skipped.linked ?? 0) + 1)
  if (lstatOf(path.dirname(root), tally)?.isSymbolicLink()) return (linked(), [])
  const top = lstatOf(root, tally)
  if (!top?.isDirectory()) return (top?.isSymbolicLink() && linked(), [])
  for (const project of entries(root)) {
    if (project.isSymbolicLink()) linked()
    if (!project.isDirectory()) continue
    const chats = path.join(root, project.name, "chats")
    const folder = lstatOf(chats, tally)
    if (!folder?.isDirectory()) {
      if (folder?.isSymbolicLink()) linked()
      continue
    }
    for (const entry of entries(chats)) {
      if (entry.isSymbolicLink() && GEMINI_FILE.test(entry.name)) linked()
      if (!entry.isFile() || !GEMINI_FILE.test(entry.name)) continue
      const file = path.join(chats, entry.name)
      const stat = lstatOf(file, tally)
      if (!stat?.isFile()) continue
      tally.files++
      if (!stat.size) {
        tally.skipped.empty++
        continue
      }
      let header
      try {
        header = probe(file, stat)
      } catch {
        tally.skipped.unreadable = (tally.skipped.unreadable ?? 0) + 1
        continue
      }
      if (!UUID_NAME.test(header?.sessionId ?? "") || header.kind === "subagent") {
        tally.skipped.name++
        continue
      }
      const id = header.sessionId.toLowerCase()
      const prior = found.get(id)
      if (!prior || stat.mtimeMs > prior.mtimeMs || (stat.mtimeMs === prior.mtimeMs && file.endsWith(".jsonl"))) {
        found.set(id, { tool: GEMINI, file, id, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs, size: stat.size, ino: stat.ino })
      }
    }
  }
  return [...found.values()].sort((a, b) => b.mtimeMs - a.mtimeMs)
}

// Cursor: <project>/agent-transcripts/<id>.jsonl, or <id>/<id>.jsonl. Links are not followed (the .cursor
// folder, the projects folder, a project, its agent-transcripts folder, a session folder or a transcript that
// is one is counted as `linked`). Should both layouts hold one id, the newer file is the session; ids are
// cursor.js's cursorId.
function cursorFiles(root, tally) {
  const found = new Map()
  const linked = () => (tally.skipped.linked = (tally.skipped.linked ?? 0) + 1)
  if (lstatOf(path.dirname(root), tally)?.isSymbolicLink()) return (linked(), [])
  const top = lstatOf(root, tally)
  if (!top) return []
  if (!top.isDirectory()) return (top.isSymbolicLink() && linked(), [])
  const add = (file, id) => {
    const stat = lstatOf(file, tally)
    if (!stat) return
    if (!stat.isFile()) return void (stat.isSymbolicLink() && linked())
    tally.files++
    const key = cursorId(id)
    if (!key) return void tally.skipped.name++
    if (!stat.size) return void tally.skipped.empty++
    const prior = found.get(key)
    if (!prior || stat.mtimeMs > prior.mtimeMs) found.set(key, { tool: CURSOR, file, id: key, mtimeMs: stat.mtimeMs, size: stat.size, ino: stat.ino })
  }
  for (const project of entries(root)) {
    if (project.isSymbolicLink()) linked()
    if (!project.isDirectory()) continue
    const dir = path.join(root, project.name, "agent-transcripts")
    const stat = lstatOf(dir, tally)
    if (!stat?.isDirectory()) {
      if (stat?.isSymbolicLink()) linked()
      continue
    }
    for (const entry of entries(dir)) {
      if (entry.isSymbolicLink()) linked()
      else if (entry.isDirectory()) add(path.join(dir, entry.name, `${entry.name}.jsonl`), entry.name)
      else if (entry.isFile() && entry.name.endsWith(".jsonl")) add(path.join(dir, entry.name), entry.name.slice(0, -6))
    }
  }
  return [...found.values()].sort((a, b) => b.mtimeMs - a.mtimeMs)
}

// A path's own stat, links not followed: null when it is not there (ENOENT, ENOTDIR); any other failure is
// counted in the tally as `unreadable` and also gives null.
function lstatOf(file, tally) {
  try {
    return fs.lstatSync(file)
  } catch (error) {
    if (error.code !== "ENOENT" && error.code !== "ENOTDIR") tally.skipped.unreadable = (tally.skipped.unreadable ?? 0) + 1
    return null
  }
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

// A Codex subagent thread names its parent near the top of its first record: the parent's id, or "?" when
// it says it is one without naming the parent.
function codexParent(file) {
  let head
  try {
    head = readRange(file, 0, DISCOVER_LIMITS.probe)
  } catch {
    return null
  }
  const named = /"parent_thread_id"\s*:\s*"([0-9a-f-]{36})"/i.exec(head)?.[1]
  if (named) return named.toLowerCase()
  return /"source"\s*:\s*\{\s*"subagent"/.test(head) ? "?" : null
}

const oneLine = (text, max = DISCOVER_LIMITS.first) => {
  const line = String(text ?? "").replace(/\s+/g, " ").trim()
  if (!line) return null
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

function copilotDetails(head, tail) {
  let folder = null
  let first = null
  for (const record of head) {
    const data = record.data ?? {}
    if (record.type === "session.start" || record.type === "session.resume") folder ??= data.context?.cwd ?? null
    else if (record.type === "user.message" && !record.agentId && first === null) first = typedLine(data.content)
    if (folder && first !== null) break
  }
  for (const record of tail) if (record.type === "session.resume") folder ??= record.data?.context?.cwd ?? null
  return { folder, first }
}

// Cursor's transcript names no folder (its project folder's name is a lossy spelling of the path).
function cursorDetails(head) {
  for (const record of head) {
    const message = cursorMessage(record)
    if (message?.role === "user") {
      const first = typedLine(message.text)
      if (first !== null) return { folder: null, first }
    }
  }
  return { folder: null, first: null }
}

// The last activity: the newest timestamp in the file's tail, else the file's own time.
function lastActivity(tail, mtimeMs) {
  for (let i = tail.length - 1; i >= 0; i--) {
    const at = Date.parse(tail[i].timestamp ?? "")
    if (Number.isFinite(at)) return new Date(at).toISOString()
  }
  return new Date(mtimeMs).toISOString()
}

// Sessions by tool: Claude Code and Codex always, the other tools when this computer has any of theirs.
function countsOf(all) {
  const counts = { "claude-code": 0, codex: 0 }
  for (const candidate of all) counts[candidate.tool] = (counts[candidate.tool] ?? 0) + 1
  return counts
}

// One discovery per process: rows are kept by file, size and time, so a listing asked for often (a desktop
// app polling the control socket) reads only the files that changed.
export function createDiscovery({ env = process.env, home = os.homedir() } = {}) {
  const probes = new Map() // file -> { key, subagent }
  const rows = new Map() // file -> { key, row }
  const key = (candidate) => `${candidate.ino}:${candidate.size}:${candidate.mtimeMs}:${candidate.ctimeMs}`

  const geminiHeaders = new Map()
  const probeGemini = (file, stat) => {
    const stamp = `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`
    const cached = geminiHeaders.get(file)
    if (cached?.stamp === stamp) return cached.header
    const { sessionId, kind } = geminiHeader(readRange(file, 0, Math.min(stat.size, DISCOVER_LIMITS.probe))) ?? {}
    const header = { sessionId, kind }
    geminiHeaders.set(file, { stamp, header })
    return header
  }

  const parentOf = (candidate) => {
    if (candidate.tool !== "codex") return null
    const seen = probes.get(candidate.file)
    if (seen?.key === key(candidate)) return seen.parent
    const parent = codexParent(candidate.file)
    probes.set(candidate.file, { key: key(candidate), parent })
    return parent
  }

  // Every session, newest first, and every subagent transcript under its session ({ ref -> [child] }).
  // Codex's subagent threads are found by a look at their first 8 KB (kept by file, size and time, so each
  // file is looked at once); one whose session is not on this computer is listed on its own, marked, so
  // nothing found goes unlisted. At most `files` sessions per tool, newest first.
  const candidates = () => {
    const roots = toolRoots(env, home)
    const tallies = {}
    const children = new Map()
    const all = []
    const tally = (tool) => (tallies[tool] = { files: 0, listed: 0, subagents: 0, skipped: { empty: 0, name: 0, over_cap: 0 } })
    const claudeKids = new Map()
    const claude = claudeFiles(roots["claude-code"], tally("claude-code"), claudeKids).sort((a, b) => b.mtimeMs - a.mtimeMs)
    const codex = codexFiles(roots.codex, tally("codex")).sort((a, b) => b.mtimeMs - a.mtimeMs)
    const codexKids = new Map()
    const codexTop = []
    for (const candidate of codex) {
      const parent = parentOf(candidate)
      if (!parent) codexTop.push(candidate)
      else {
        if (!codexKids.has(parent)) codexKids.set(parent, [])
        codexKids.get(parent).push({ ...candidate, parent })
      }
    }
    const codexIds = new Set(codexTop.map((candidate) => candidate.id))
    for (const [parent, kids] of codexKids) if (!codexIds.has(parent)) for (const kid of kids) codexTop.push({ ...kid, orphan: true })
    const copilot = copilotFiles(roots["copilot-cli"], tally("copilot-cli")).sort((a, b) => b.mtimeMs - a.mtimeMs)
    const gemini = geminiFiles(roots[GEMINI], tally(GEMINI), probeGemini)
    const cursor = cursorFiles(roots[CURSOR], tally(CURSOR))
    for (const [tool, list, kids] of [["claude-code", claude, claudeKids], ["codex", codexTop.sort((a, b) => b.mtimeMs - a.mtimeMs), codexKids], ["copilot-cli", copilot, new Map()], [GEMINI, gemini, new Map()], [CURSOR, cursor, new Map()]]) {
      const listed = list.slice(0, DISCOVER_LIMITS.files)
      tallies[tool].skipped.over_cap = list.length - listed.length
      tallies[tool].listed = listed.length
      const ids = new Set(listed.map((candidate) => candidate.id))
      for (const [parent, group] of kids) {
        if (!ids.has(parent)) continue
        tallies[tool].subagents += group.length
        children.set(refOf(tool, parent), group.sort((a, b) => b.mtimeMs - a.mtimeMs))
      }
      if (tool === "claude-code") for (const [parent, group] of kids) if (!ids.has(parent)) tallies[tool].skipped.orphan_subagent = (tallies[tool].skipped.orphan_subagent ?? 0) + group.length
      all.push(...listed)
    }
    return { roots, all: all.sort((a, b) => b.mtimeMs - a.mtimeMs), children, tallies }
  }

  const describe = (candidate) => {
    const cached = rows.get(candidate.file)
    if (cached?.key === key(candidate)) return cached.row
    const headLength = Math.min(candidate.size, DISCOVER_LIMITS.head)
    const prefix = readRange(candidate.file, 0, headLength)
    if (candidate.tool === GEMINI) {
      const details = geminiPreview(prefix, headLength === candidate.size, geminiHeader(prefix) ?? {})
      const first = details.messages?.find((message) => message?.type === "user" && geminiText(message.content).trim())
      const row = {
        ref: refOf(GEMINI, candidate.id), tool: GEMINI, id: candidate.id, folder: null,
        updated: new Date(candidate.mtimeMs).toISOString(), first: oneLine(geminiText(first?.content)), file: candidate.file,
      }
      rows.set(candidate.file, { key: key(candidate), row })
      return row
    }
    const head = records(prefix, { cutEnd: headLength < candidate.size })
    const tailStart = Math.max(headLength, candidate.size - DISCOVER_LIMITS.tail)
    const tail = tailStart < candidate.size ? records(readRange(candidate.file, tailStart, candidate.size - tailStart), { cutStart: true }) : head
    const details = candidate.tool === "claude-code" ? claudeDetails(head, tail) : candidate.tool === "codex" ? codexDetails(head, tail) : candidate.tool === CURSOR ? cursorDetails(head) : copilotDetails(head, tail)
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
    // The same pass with the subagent transcripts by session and the counts: { all, children, tallies }.
    scanAll: () => candidates(),
    // A subagent transcript's last word: its final answer, masked and cut, from the last 64 KB only.
    outcome(child) {
      const start = Math.max(0, child.size - DISCOVER_LIMITS.tail)
      const tail = records(readRange(child.file, start, child.size - start), { cutStart: start > 0 })
      for (let i = tail.length - 1; i >= 0; i--) {
        const record = tail[i]
        const text =
          record.type === "assistant" ? textOf(record.message?.content) : record.type === "response_item" && record.payload?.type === "message" && record.payload.role === "assistant" ? (record.payload.content ?? []).map((part) => part.text ?? "").join("\n") : ""
        if (text.trim()) return { at: record.timestamp ?? null, text: oneLine(text, 200) }
      }
      return null
    },
    roots: () => toolRoots(env, home),
    // One file's row: folder, last activity and masked first line, from its head and tail only.
    describe,
    // { sessions, total, counts, offset, next_offset, roots }
    list({ limit = DISCOVER_LIMITS.page, offset = 0, tool = null } = {}) {
      const size = Math.max(1, Math.min(Number.isInteger(limit) ? limit : DISCOVER_LIMITS.page, DISCOVER_LIMITS.maxPage))
      const start = Math.max(0, Number.isInteger(offset) ? offset : 0)
      const { roots, all, tallies } = candidates()
      const counts = countsOf(all)
      const chosen = tool ? all.filter((candidate) => candidate.tool === tool) : all
      const sessions = []
      for (const candidate of chosen.slice(start, start + size)) {
        try {
          sessions.push(describe(candidate))
        } catch {}
      }
      const next = start + size < chosen.length ? start + size : null
      return { sessions, total: chosen.length, counts, tallies, offset: start, next_offset: next, roots }
    },
    // The file of one session by its ref ("codex:<id>"), only from the places discovery reads.
    find(ref) {
      const parsed = typeof ref === "string" ? parseRef(ref) : ref
      if (!parsed) return null
      const candidate = candidates().all.find((entry) => entry.tool === parsed.tool && entry.id === parsed.id)
      return candidate ? describe(candidate) : null
    },
    // How many there are, by tool, with no session file read (Codex's first 8 KB aside): sessions, and the
    // subagent transcripts under them.
    counts() {
      const { all, tallies } = candidates()
      return { ...countsOf(all), subagents: { "claude-code": tallies["claude-code"].subagents, codex: tallies.codex.subagents } }
    },
  }
}

// One line for `ghost setup`.
export function foundLine(counts) {
  const parts = FOUND_TOOLS.map((tool) => [tool, counts[tool] ?? 0]).filter(([, n]) => n).map(([tool, n]) => `${n} ${TOOL_NAMES[tool]} ${n === 1 ? "session" : "sessions"}`)
  // The wording `ghost setup` has always printed when there are none, of any tool.
  if (!parts.length) return "No Claude Code or Codex sessions found on this computer."
  const kids = (counts.subagents?.["claude-code"] ?? 0) + (counts.subagents?.codex ?? 0)
  const under = kids ? ` (and ${kids} subagent ${kids === 1 ? "transcript" : "transcripts"} under them)` : ""
  const listed = parts.length > 2 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts.join(" and ")
  return `Found ${listed}${under} on this computer; ghost lists them with its own and keeps them current while it runs.`
}
