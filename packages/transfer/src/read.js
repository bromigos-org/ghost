// Readers: one coding tool's saved session in, one plain history out. They read only a session file (the one
// the person names, or one ghost keeps in step, mirror.js), or ghost's own event log; never a tool's
// settings, sign-ins or credential stores. A reader takes records one at a time, so a session that grows
// is read on from where the last read stopped.
//
// History: { source: { tool, id, cwd, version, model, started }, turns: [{ role, text, at, tools }] }
//   role   "user" or "assistant"
//   tools  on assistant turns: [{ call, name, input, output, ok }] (input and output as text)
// Hidden reasoning (Claude's thinking, Codex's encrypted reasoning) is skipped: it is the vendor's and it
// never transfers. The brief covers that gap.

import fs from "node:fs"
import path from "node:path"
import { CURSOR, cursorMessage } from "./cursor.js"
import { GEMINI, geminiHeader, geminiMetadata, geminiReplay, geminiText } from "./gemini.js"
import { readEvents } from "../../session/src/index.js"

export const TOOLS = ["claude-code", "codex", "copilot-cli", GEMINI, CURSOR, "ghost"]

// A session file's records from byte `start` to `end` (default: its size), read in 8 MB pieces so a file of
// any size works. Only whole lines count: a last line still being written is left for the next read.
// Snapshot replay can opt in to a final valid JSON record without a newline.
// `onRecord(record, offset)`: where its line starts. Returns the byte offset just past the last whole line,
// where a later read carries on.
const CHUNK = 8 * 1024 * 1024
export function readRecords(file, onRecord, { start = 0, end = null, finalLine = false } = {}) {
  const fd = fs.openSync(file, "r")
  try {
    const stop = end ?? fs.fstatSync(fd).size
    let at = start
    let done = start
    let carry = Buffer.alloc(0)
    while (at < stop) {
      const buffer = Buffer.alloc(Math.min(CHUNK, stop - at))
      const read = fs.readSync(fd, buffer, 0, buffer.length, at)
      if (!read) break
      at += read
      let data = carry.length ? Buffer.concat([carry, buffer.subarray(0, read)]) : buffer.subarray(0, read)
      let from = 0
      let newline
      while ((newline = data.indexOf(10, from)) !== -1) {
        const line = data.toString("utf8", from, newline)
        const offset = done + from
        from = newline + 1
        if (!line.trim()) continue
        let record
        try {
          record = JSON.parse(line)
        } catch {
          continue
        }
        onRecord(record, offset)
      }
      done += from
      carry = Buffer.from(data.subarray(from))
    }
    if (finalLine && carry.length) {
      let record
      try {
        record = JSON.parse(carry.toString("utf8"))
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error
        return done
      }
      onRecord(record, done)
      done += carry.length
    }
    return done
  } finally {
    fs.closeSync(fd)
  }
}

const asText = (value) => (typeof value === "string" ? value : value == null ? "" : JSON.stringify(value))

// A history being built; `seed` carries on from turns read before (a tool result can answer a call made in
// an earlier read).
function history(tool, seed = []) {
  const turns = seed.map((turn) => ({ ...turn, tools: turn.tools.map((t) => ({ ...t })) }))
  const calls = new Map()
  for (const turn of turns) for (const entry of turn.tools) if (entry.output == null) calls.set(entry.call, entry)
  return {
    turns,
    user(text, at) {
      if (text.trim()) turns.push({ role: "user", text, at: at ?? null, tools: [] })
    },
    assistant(text, at) {
      const last = turns.at(-1)
      if (last?.role === "assistant" && !last.tools.length && text) last.text = [last.text, text].filter(Boolean).join("\n\n")
      else if (last?.role === "assistant" && !text) return last
      else turns.push({ role: "assistant", text, at: at ?? null, tools: [] })
      return turns.at(-1)
    },
    call(call, name, input, at) {
      const turn = turns.at(-1)?.role === "assistant" ? turns.at(-1) : this.assistant("", at) ?? turns.at(-1)
      const entry = { call, name, input: asText(input), output: null, ok: null }
      turn.tools.push(entry)
      calls.set(call, entry)
    },
    result(call, output, ok = true) {
      const entry = calls.get(call)
      if (entry) Object.assign(entry, { output: asText(output), ok })
    },
    done: (source) => ({ source: { tool, ...source }, turns }),
    // Drops the turns between the first `head` and the latest `tail` (reading a very long session without
    // holding all of it); returns how many went.
    prune(head, tail) {
      const over = turns.length - (head + tail)
      if (over <= 0) return 0
      for (const turn of turns.splice(head, over)) for (const entry of turn.tools) calls.delete(entry.call)
      return over
    },
  }
}

// Claude Code: ~/.claude/projects/<folder>/<session>.jsonl, one record per line; the conversation is the
// "user" and "assistant" records' `message` (Anthropic Messages shape). Side chains (its own subagents),
// thinking blocks, and its own notes and slash-command wrappers are left out.
// `sidechain: true` reads a subagent's own transcript, whose records are all side-chain ones.
export function claudeCodeReader({ seed = [], meta: known = {}, sidechain = false } = {}) {
  const h = history("claude-code", seed)
  let meta = { ...known }
  return {
    push(record) {
      if ((record.type !== "user" && record.type !== "assistant") || (record.isSidechain && !sidechain)) return
      // Claude Code's own notes (isMeta) and its slash-command wrappers are not the person's words.
      if (record.isMeta || (record.type === "user" && typeof record.message?.content === "string" && /^\s*<(command-name|command-message|local-command-stdout|local-command-stderr)>/.test(record.message.content))) return
      meta = { id: meta.id ?? record.sessionId, cwd: record.cwd ?? meta.cwd, version: record.version ?? meta.version, started: meta.started ?? record.timestamp ?? null, model: record.message?.model ?? meta.model }
      const content = record.message?.content
      const blocks = typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content : []
      for (const block of blocks) {
        if (block.type === "text" && record.type === "user") h.user(block.text ?? "", record.timestamp)
        else if (block.type === "text") h.assistant(block.text ?? "", record.timestamp)
        else if (block.type === "tool_use") h.call(block.id, block.name, block.input, record.timestamp)
        else if (block.type === "tool_result") {
          const out = Array.isArray(block.content) ? block.content.map((part) => part.text ?? "").join("\n") : block.content
          h.result(block.tool_use_id, out, !block.is_error)
        }
      }
    },
    done: () => h.done({ id: meta.id ?? null, cwd: meta.cwd ?? null, version: meta.version ?? null, model: meta.model ?? null, started: meta.started ?? null }),
    prune: (head, tail) => h.prune(head, tail),
  }
}

// Codex: ~/.codex/sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl. `session_meta` names the session; the
// conversation is the `response_item` records (OpenAI Responses items: message, function_call and
// custom_tool_call with their outputs). Encrypted reasoning and Codex's own instructions (its context
// blocks, and the AGENTS.md it adds as a user message) are left out.
export function codexReader({ seed = [], meta: known = {} } = {}) {
  const h = history("codex", seed)
  let meta = { ...known }
  return {
    push(record) {
      const item = record.payload ?? {}
      if (record.type === "session_meta") meta = { ...meta, id: item.id ?? item.session_id, cwd: item.cwd, version: item.cli_version, started: item.timestamp ?? record.timestamp }
      else if (record.type === "turn_context" && item.model) meta.model = item.model
      if (record.type !== "response_item") return
      if (item.type === "message") {
        const text = (item.content ?? []).map((part) => part.text ?? "").join("\n")
        if (item.role === "user" && !/^(<(environment_context|user_instructions|permissions)|# AGENTS\.md instructions)/.test(text.trim())) h.user(text, record.timestamp)
        else if (item.role === "assistant") h.assistant(text, record.timestamp)
      } else if (item.type === "function_call" || item.type === "custom_tool_call" || item.type === "local_shell_call") {
        h.call(item.call_id, item.name ?? "shell", item.arguments ?? item.input ?? item.action, record.timestamp)
      } else if (item.type === "function_call_output" || item.type === "custom_tool_call_output") {
        const out = typeof item.output === "object" && item.output ? (item.output.content ?? item.output.output ?? item.output) : item.output
        h.result(item.call_id, out)
      }
    },
    done: () => h.done({ id: meta.id ?? null, cwd: meta.cwd ?? null, version: meta.version ?? null, model: meta.model ?? null, started: meta.started ?? null }),
    prune: (head, tail) => h.prune(head, tail),
  }
}

// Copilot CLI: <COPILOT_HOME or ~/.copilot>/session-state/<id>/events.jsonl, one event per line:
// { type, data, id, parentId, timestamp } (the event types of @github/copilot-sdk's generated
// session-events.d.ts). The conversation is user.message, assistant.message (its toolRequests are the
// calls) and tool.execution_complete (the results). Events of its subagents (they carry an agentId, or a
// parentToolCallId) and its reasoning are left out.
export function copilotCliReader({ seed = [], meta: known = {} } = {}) {
  const h = history("copilot-cli", seed)
  let meta = { ...known }
  const calls = new Set(seed.flatMap((turn) => turn.tools.map((entry) => entry.call)))
  const call = (id, name, input, at) => {
    if (!id || calls.has(id)) return
    calls.add(id)
    h.call(id, name ?? "tool", input, at)
  }
  return {
    push(record) {
      const data = record?.data
      if (!data || typeof data !== "object") return
      // A subagent's events (they carry an agentId, or a parentToolCallId) say nothing of the session itself.
      if (record.agentId || data.parentToolCallId) return
      if (record.type === "session.start" || record.type === "session.resume") {
        meta = { ...meta, id: meta.id ?? data.sessionId, cwd: data.context?.cwd ?? meta.cwd, version: data.copilotVersion ?? meta.version, started: meta.started ?? data.startTime ?? record.timestamp ?? null, model: data.selectedModel ?? meta.model }
        return
      }
      if (record.type === "session.model_change" && data.newModel) meta.model = data.newModel
      if (record.type === "user.message") h.user(String(data.content ?? ""), record.timestamp)
      else if (record.type === "assistant.message") {
        if (data.model) meta.model = data.model
        if (typeof data.content === "string" && data.content.trim()) h.assistant(data.content, record.timestamp)
        for (const request of Array.isArray(data.toolRequests) ? data.toolRequests : []) call(request.toolCallId, request.name, request.arguments, record.timestamp)
      } else if (record.type === "tool.execution_start") call(data.toolCallId, data.toolName, data.arguments, record.timestamp)
      else if (record.type === "tool.execution_complete") h.result(data.toolCallId, data.success ? (data.result?.content ?? "") : `error: ${data.error?.message ?? data.result?.content ?? ""}`, Boolean(data.success))
    },
    done: () => h.done({ id: meta.id ?? null, cwd: meta.cwd ?? null, version: meta.version ?? null, model: meta.model ?? null, started: meta.started ?? null }),
    prune: (head, tail) => h.prune(head, tail),
  }
}

// Cursor: <~/.cursor>/projects/<project>/agent-transcripts/<id>.jsonl (cursor.js has the shape). The
// conversation is its user and assistant lines: text, and tool_use parts as calls. The transcript keeps no
// results, times, ids or model, so calls have no output and are named by their place in the session
// (`cursor-1`, `cursor-2`...); the overview and turn-end lines are left out, and so is the <user_query> wrapper.
export function cursorReader({ seed = [], meta: known = {} } = {}) {
  const h = history(CURSOR, seed)
  const meta = { ...known }
  // Carries on past the highest number already given (a kept history may have dropped turns in its middle).
  let calls = Math.max(0, ...seed.flatMap((turn) => turn.tools.map((entry) => Number(/^cursor-(\d+)$/.exec(entry.call)?.[1] ?? 0))))
  return {
    push(record) {
      const message = cursorMessage(record)
      if (!message) return
      if (message.role === "user") return h.user(message.text, null)
      if (message.text.trim()) h.assistant(message.text, null)
      for (const tool of message.tools) h.call(`cursor-${++calls}`, tool.name, tool.input ?? null, null)
    },
    done: () => h.done({ id: meta.id ?? null, cwd: meta.cwd ?? null, version: null, model: null, started: null }),
    prune: (head, tail) => h.prune(head, tail),
  }
}

export const READERS = { "claude-code": claudeCodeReader, codex: codexReader, "copilot-cli": copilotCliReader, [CURSOR]: cursorReader }

export function readClaudeCode(file) {
  const reader = claudeCodeReader()
  readRecords(file, (record) => reader.push(record))
  return reader.done()
}

export function readCodex(file) {
  const reader = codexReader()
  readRecords(file, (record) => reader.push(record))
  return reader.done()
}

export function readCopilotCli(file) {
  const reader = copilotCliReader()
  readRecords(file, (record) => reader.push(record))
  return reader.done()
}

// A Cursor transcript names no session: its id is the file's name (<id>.jsonl).
export function readCursor(file) {
  const id = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i.exec(path.basename(file))?.[1]?.toLowerCase() ?? null
  const reader = cursorReader({ meta: { id } })
  readRecords(file, (record) => reader.push(record))
  return reader.done()
}

// Open the current conversation as a unit. Legacy snapshots are replaced in
// place, and a newer log record can modify any earlier message.
export function readGeminiCli(file) {
  let conversation
  if (path.extname(file) === ".json") {
    conversation = JSON.parse(fs.readFileSync(file, "utf8"))
  } else {
    const replay = geminiReplay()
    readRecords(file, replay.push, { finalLine: true })
    conversation = replay.done()
  }
  if (!geminiMetadata(conversation) || !Array.isArray(conversation.messages)) throw new Error(`invalid Gemini CLI session: ${file}`)
  const h = history(GEMINI)
  let model = null
  for (const message of conversation.messages) {
    const text = geminiText(message?.content)
    if (message?.type === "user") h.user(text, message.timestamp)
    else if (message?.type === "gemini") {
      model = message.model ?? model
      if (text.trim()) h.assistant(text, message.timestamp)
      for (const call of Array.isArray(message.toolCalls) ? message.toolCalls : []) {
        if (!call?.id || !call.name) continue
        h.call(call.id, call.name, call.args, call.timestamp ?? message.timestamp)
        if (call.result != null) h.result(call.id, call.result, call.status === "success")
      }
    }
  }
  return h.done({ id: conversation.sessionId, cwd: null, version: null, model, started: conversation.startTime ?? null })
}

// ghost (OpenCode with the ghost jobs): its own session event log, never OpenCode's database.
export function readGhost(eventsDir, session) {
  const h = history("ghost")
  const { events } = readEvents(eventsDir, session, { limit: Number.MAX_SAFE_INTEGER })
  const started = events.find((event) => event.type === "session.started")?.data ?? {}
  for (const event of events) {
    if (event.type === "message.user") h.user(event.data.text ?? "", event.at)
    else if (event.type === "message.assistant") h.assistant(event.data.text ?? "", event.at)
    else if (event.type === "tool.started") h.call(event.data.call, event.data.tool, event.data.summary ?? "", event.at)
    else if (event.type === "tool.finished") h.result(event.data.call, event.data.ok ? (event.data.summary ?? "") : `error: ${event.data.error ?? ""}`, Boolean(event.data.ok))
  }
  return h.done({ id: session, cwd: started.folder ?? null, version: started.engine?.version ?? null, model: started.model ?? null, started: events[0]?.at ?? null })
}

// Which tool wrote a session file, from its first records.
export function detectTool(file) {
  const first = []
  const fd = fs.openSync(file, "r")
  let head
  try {
    const buffer = Buffer.alloc(1024 * 1024)
    head = buffer.subarray(0, fs.readSync(fd, buffer, 0, buffer.length, 0)).toString("utf8")
  } finally {
    fs.closeSync(fd)
  }
  if (geminiHeader(head)) return GEMINI
  for (const line of head.split("\n").slice(0, 40)) {
    try {
      first.push(JSON.parse(line))
    } catch {}
  }
  for (const record of first.slice(0, 20)) {
    if (record.type === "session_meta" || record.type === "response_item") return "codex"
    if ((record.type === "user" || record.type === "assistant") && record.sessionId) return "claude-code"
    if (/^(session|user|assistant|tool)\./.test(record.type ?? "") && record.data && typeof record.data === "object" && typeof record.id === "string") return "copilot-cli"
  }
  // Cursor's lines carry a role and no type of their own (its metadata and turn_ended lines have one).
  if (first.slice(0, 20).some((record) => record?.type === undefined && cursorMessage(record))) return CURSOR
  return null
}

export function readSession(file, tool = detectTool(file)) {
  if (tool === "claude-code") return readClaudeCode(file)
  if (tool === "codex") return readCodex(file)
  if (tool === "copilot-cli") return readCopilotCli(file)
  if (tool === GEMINI) return readGeminiCli(file)
  if (tool === CURSOR) return readCursor(file)
  throw new Error(`can't tell which tool wrote ${file}; name it (${TOOLS.join(", ")})`)
}
