// OpenCode 2's public event stream (ctx.event.subscribe) in, the core's session events (v1) out.
// It also keeps what the control socket needs to check a remote answer: the permission requests and
// questions still waiting, with the options ghost offered for each, and each session's own rules.
//
// Event shapes are OpenCode 2.4's public ones (permission.asked/replied, form.created/replied/cancelled,
// session.created/permissions/inbox.enqueued/execution.*/text.ended/tool.*). Reasoning events are never read,
// so a model's thinking never reaches the stream.

import crypto from "node:crypto"
import { fromAgentId, traitsOf } from "../../../packages/jobs/src/index.js"
import { redact, redactDeep, TEXT_LIMITS } from "../../../packages/session/src/index.js"
import { describePermission } from "../../../packages/control/src/index.js"
import { isHardDeny } from "./permissions.js"
import { automationOf, sentBy } from "./senders.js"

export const SUBSCRIBED = [
  "session.created",
  "session.permissions",
  "session.inbox.enqueued",
  "session.inbox.delivered",
  "session.inbox.cancelled",
  "session.execution.started",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
  "session.text.ended",
  "session.tool.input.started",
  "session.tool.called",
  "session.tool.success",
  "session.tool.failed",
  "permission.asked",
  "permission.replied",
  "form.created",
  "form.replied",
  "form.cancelled",
  "session.shell.started",
  "session.shell.ended",
  "session.synthetic",
]

const EDIT_TOOLS = new Set(["write", "edit", "patch", "multiedit", "apply_patch"])
const SHELL_TOOLS = new Set(["shell", "bash"])

// Commands that are tests, builds or lint, for check.finished.
const CHECKS = [
  ["test", /\b(npm|pnpm|yarn|bun)\s+(run\s+)?test\b|\bnode\s+--test\b|\bpytest\b|\bpython3?\s+-m\s+(pytest|unittest)\b|\bcargo\s+(test|nextest)\b|\bgo\s+test\b|\bmake\s+(test|check)\b|\bvitest\b|\bjest\b|\bctest\b|\bmvn\s+test\b|\bgradlew?\s+test\b/],
  ["build", /\b(npm|pnpm|yarn|bun)\s+(run\s+)?build\b|\bcargo\s+build\b|\bgo\s+build\b|\bmake\b(?!\s+(test|check))|\btsc\b|\bmvn\s+(package|install)\b|\bgradlew?\s+build\b/],
  ["lint", /\b(npm|pnpm|yarn|bun)\s+(run\s+)?lint\b|\beslint\b|\bruff\b|\bclippy\b|\bflake8\b|\bshellcheck\b|\bprettier\s+--check\b|\bbiome\s+(check|lint)\b/],
]
export const checkKind = (command) => CHECKS.find(([, pattern]) => pattern.test(command ?? ""))?.[0] ?? null

const textOf = (content) =>
  Array.isArray(content) ? content.map((part) => (typeof part === "string" ? part : part?.text ?? "")).filter(Boolean).join("\n") : String(content ?? "")

// Store measurements only. A missing or non-text answer is not empty text.
function textBytes(content) {
  if (typeof content === "string") return Buffer.byteLength(content)
  if (Array.isArray(content) && content.every((part) => typeof part === "string" || typeof part?.text === "string")) return Buffer.byteLength(textOf(content))
}

function nestedMeasurement(call) {
  const tool = call?.tool
  const start = call?.time?.start
  const end = call?.time?.end
  return {
    tool: typeof tool === "string" && /^[\w.-]{1,160}$/.test(tool) ? tool : undefined,
    key: call?.input == null ? undefined : inputKey(call.input, tool),
    ok: call?.status === "completed" ? true : ["failed", "error"].includes(call?.status) ? false : undefined,
    bytes: textBytes(call?.output),
    duration_ms: Number.isFinite(start) && Number.isFinite(end) ? end - start : undefined,
  }
}

function summarizeInput(tool, input = {}) {
  if (SHELL_TOOLS.has(tool)) return input.command ?? ""
  if (input.path ?? input.filePath ?? input.file) return String(input.path ?? input.filePath ?? input.file)
  if (typeof input.patchText === "string") return changedFiles(input).join(", ")
  if (input.pattern) return `${input.pattern}${input.path ? ` in ${input.path}` : ""}`
  if (input.url) return String(input.url)
  if (input.job && input.goal) return `${input.job}: ${input.goal}`
  return JSON.stringify(input)
}

// What tells one call from another for the loop guard: the whole input, keys in order; for a shell, without its words
// about itself (description, title). A read of lines 100-200 and one of 300-400 of the same file are two calls, though
// their summary is the same path; the same shell command with another description is the same call; three tickets with
// different titles are three calls. Kept as an HMAC under a key of
// this process's own, so the record can't be used to check a guess at what the input held (a masked secret).
const SAYS_ITSELF = new Set(["description", "title"])
const KEYED = crypto.randomBytes(32)
export function inputKey(input = {}, tool = null) {
  const words = SHELL_TOOLS.has(tool)
  const sorted = (value, top) =>
    Array.isArray(value)
      ? value.map((entry) => sorted(entry, false))
      : value && typeof value === "object"
        ? Object.fromEntries(Object.keys(value).filter((key) => !(top && words && SAYS_ITSELF.has(key))).sort().map((key) => [key, sorted(value[key], false)]))
        : value
  let text
  try {
    text = JSON.stringify(sorted(input ?? null, true))
  } catch {
    text = String(input)
  }
  return crypto.createHmac("sha256", KEYED).update(text ?? "").digest("hex").slice(0, 16)
}

function changedFiles(input = {}) {
  const files = []
  for (const key of ["path", "filePath", "file"]) if (typeof input[key] === "string") files.push(input[key])
  if (typeof input.patchText === "string") {
    for (const match of input.patchText.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)) files.push(match[1].trim())
    for (const match of input.patchText.matchAll(/^\*\*\* Move to: (.+)$/gm)) files.push(match[1].trim())
  }
  return [...new Set(files)]
}

function exitCode(data) {
  const meta = data.metadata ?? {}
  for (const value of [meta.exit, meta.exitCode, meta.exit_code]) if (typeof value === "number") return value
  const match = textOf(data.content).match(/exit(?:ed with)? code:?\s*(-?\d+)/i)
  return match ? Number(match[1]) : null
}

// The shell id of a shell call that returned while its command still runs in the background (OpenCode 2.4.5:
// metadata { shellID, status: "running" }), else null. A finished call has no shellID.
export function backgroundShell(data) {
  const meta = data.metadata ?? {}
  if (typeof meta.shellID === "string" && (meta.status === undefined || meta.status === "running")) return meta.shellID
  const match = textOf(data.content).match(/moved to the background \(shell ID: (sh_[A-Za-z0-9]+)\)|started in the background \(shell ID: (sh_[A-Za-z0-9]+)\)/)
  return match ? match[1] ?? match[2] : null
}

// sessionInfo(id) -> OpenCode's Session.Info, used when a session's first event is not session.created
// (plugins load per location, so the first session of a folder can be created before ghost listens).
export function createTranslator({ log, sessionInfo = async () => null, engine = () => ({}), onMessage = () => {} }) {
  const known = new Map() // session -> { job, ... }
  const states = new Map()
  const backgrounded = new Map() // shell id -> { session, command }: shell commands running in the background
  const ended = new Set() // shell ids whose background result was recorded (it may come by two routes)
  const toolNames = new Map()
  const toolInputs = new Map()
  const permissions = new Map() // request id -> { session, request, offered }
  const questions = new Map() // form id -> { session, sessions?, offered, values, machineOnly? }
  const calls = new Map() // tool call id -> { session, tool }, while the call runs
  const rules = new Map() // session -> the session's own permission rules
  const expected = new Map() // session -> [{ text, actor }]
  const answeredBy = new Map() // request id -> { actor, option }
  const lastText = new Map() // session -> the last text it answered with

  const emit = (session, type, data, actor = "engine") => log.emit(session, type, data, { actor })

  const notMessages = new Set() // the inbox ids of what is no message: a background result, a job's
  const taken = ({ sessionID, inboxID }, read) => (!inboxID || notMessages.delete(inboxID) ? null : emit(sessionID, "message.taken", { inbox: inboxID, read }))

  async function ensure(session, created) {
    if (known.has(session)) return known.get(session)
    const entry = { pending: 0 }
    known.set(session, entry)
    const info = created ?? (await sessionInfo(session).catch(() => null)) ?? {}
    const agent = info.agent ?? null
    const job = agent ? fromAgentId(String(agent)) : null
    const meta = info.metadata?.ghostShift ?? {}
    entry.job = job?.job ?? null
    if (Array.isArray(info.permissions)) rules.set(session, info.permissions)
    await emit(session, "session.started", {
      job: job?.job ?? null,
      lane: job?.lane ?? null,
      ...(meta.name ? { name: meta.name, topic: meta.topic ?? null } : {}),
      agent,
      model: info.model?.id ?? null,
      parent: info.parentID ?? null,
      folder: info.location?.directory ?? null,
      title: redact(info.title ?? "", TEXT_LIMITS.summary),
      mode: meta.mode ?? null,
      ...(meta.hardDenies === "ask" ? { hard_denies: "ask" } : {}),
      engine: engine(),
    })
    return entry
  }

  async function setState(session, state, why) {
    if (states.get(session) === state) return
    states.set(session, state)
    await emit(session, "state.changed", why ? { state, why } : { state }, "ghost")
  }

  const pendingIn = (session) => [...permissions.values(), ...questions.values()].some((item) => (item.sessions ?? [item.session]).includes(session))

  // An MCP server's question (elicitation) belongs to no session in OpenCode: its form is "global". It goes
  // to the sessions with a call to that server's tools running (<server>_<tool>), else to every working one.
  const mcpPrefix = (server) => `${String(server).replace(/[^a-zA-Z0-9_-]/g, "_")}_`
  function askedBy(server) {
    const prefix = mcpPrefix(server)
    const calling = [...new Set([...calls.values()].filter((call) => call.tool.startsWith(prefix)).map((call) => call.session))]
    if (calling.length) return calling
    return [...states].filter(([, state]) => state === "working").map(([session]) => session)
  }

  const handlers = {
    "session.created": async (data) => ensure(data.sessionID, data),
    "session.permissions": async (data) => void rules.set(data.sessionID, data.permissions ?? []),
    // A message waits in the session's inbox until the model gets it, or is taken back.
    "session.inbox.delivered": async (data) => taken(data, true),
    "session.inbox.cancelled": async (data) => taken(data, false),
    "session.inbox.enqueued": async (data) => {
      const item = data.item ?? {}
      const sent = item.type === "synthetic" ? sentBy(item.payload?.metadata) : null
      if (sent?.note && !sent.note.monitor) {
        const text = String(item.payload.text ?? "")
        onMessage({ session: data.sessionID, text, actor: "ghost" })
        return emit(data.sessionID, "message.user", { text: redact(text), ...(data.inboxID ? { inbox: data.inboxID } : {}) }, "ghost")
      }
      if (sent && !sent.note) {
        onMessage({ session: data.sessionID, text: sent.said, actor: "remote" })
        return emit(data.sessionID, "message.user", { text: redact(sent.said), by: sent.from.name, sender: sent.from.kind, ...(data.inboxID ? { inbox: data.inboxID } : {}) }, "remote")
      }
      const automation = ["user", "synthetic"].includes(item.type) ? automationOf({ id: data.inboxID, metadata: item.payload?.metadata }) : null
      if (automation) {
        const text = String(item.payload?.text ?? "")
        onMessage({ session: data.sessionID, text, actor: "engine" })
        return emit(data.sessionID, "message.user", { text: redact(text), by: automation.name, sender: automation.kind, ...(data.inboxID ? { inbox: data.inboxID } : {}) }, "engine")
      }
      if (item.type !== "user" && data.inboxID) notMessages.add(data.inboxID)
      if (item.type === "synthetic") return backgroundEnded(data.sessionID, item.payload ?? {})
      if (item.type !== "user") return
      const text = String(item.payload?.text ?? "")
      const waiting = expected.get(data.sessionID) ?? []
      // A session that stands for a mirrored one gets its new turns in front of the message (server.js, the prompt hook).
      const starts = waiting.findIndex((entry) => text.startsWith(entry.text))
      const index = starts >= 0 ? starts : waiting.findIndex((entry) => text.endsWith(entry.text))
      const { actor } = index >= 0 ? waiting.splice(index, 1)[0] : { actor: "person" }
      onMessage({ session: data.sessionID, text, actor })
      await emit(data.sessionID, "message.user", { text: redact(text), ...(data.inboxID ? { inbox: data.inboxID } : {}) }, actor)
    },
    "session.execution.started": async (data) => {
      await emit(data.sessionID, "run.started", {})
      await setState(data.sessionID, pendingIn(data.sessionID) ? "blocked" : "working")
    },
    "session.execution.succeeded": async (data) => {
      await emit(data.sessionID, "run.ended", { outcome: "succeeded" })
      await setState(data.sessionID, "idle")
    },
    "session.execution.failed": async (data) => {
      await emit(data.sessionID, "run.ended", { outcome: "failed", error: redact(data.error?.message ?? null, TEXT_LIMITS.detail) })
      await setState(data.sessionID, "idle", "failed")
    },
    "session.execution.interrupted": async (data) => {
      await emit(data.sessionID, "run.ended", { outcome: "interrupted", reason: data.reason ?? null })
      await setState(data.sessionID, "idle", "interrupted")
    },
    "session.text.ended": async (data) => {
      if (!String(data.text ?? "").trim()) return
      lastText.set(data.sessionID, String(data.text))
      await emit(data.sessionID, "message.assistant", { message: data.assistantMessageID ?? null, text: redact(data.text) }, "agent")
    },
    "session.tool.input.started": async (data) => void toolNames.set(data.id, data.name),
    "session.tool.called": async (data) => {
      const tool = toolNames.get(data.id) ?? data.name ?? "tool"
      toolInputs.set(data.id, data.input ?? {})
      calls.set(data.id, { session: data.sessionID, tool })
      // A destructive call (packages/jobs tools.js: an edit, a shell command that is not a plain search) is
      // marked in the record, so every one is logged where the session's reader sees it.
      const destructive = traitsOf(tool, SHELL_TOOLS.has(tool) ? String(data.input?.command ?? "") : undefined)?.destructive === true
      await emit(data.sessionID, "tool.started", { call: data.id, tool, summary: redact(summarizeInput(tool, data.input), TEXT_LIMITS.summary), key: data.input == null ? undefined : inputKey(data.input, tool), ...(destructive ? { destructive: true } : {}) }, "agent")
    },
    // A shell command OpenCode keeps running: one the model started in the background, or one that moved there.
    "session.shell.started": async (data) => {
      const shell = data.shell ?? {}
      await emit(data.sessionID, "shell.started", { shell: shell.id ?? null, command: redact(String(shell.command ?? ""), TEXT_LIMITS.summary), background: shell.metadata?.background === true }, "agent")
    },
    "session.shell.ended": async (data) => {
      const shell = data.shell ?? {}
      await emit(data.sessionID, "shell.ended", { shell: shell.id ?? null, command: redact(String(shell.command ?? ""), TEXT_LIMITS.summary), status: shell.status ?? null, exit_code: Number.isInteger(shell.exit) ? shell.exit : null }, "engine")
    },
    // OpenCode's background result: a shell command or a child session left running has ended, and its
    // session is woken with it (2.4.5 queues it as a synthetic item in the session's inbox).
    "session.synthetic": async (data) => backgroundEnded(data.sessionID, data),
    "session.tool.success": async (data) => finished(data, true),
    "session.tool.failed": async (data) => finished(data, false),
    "permission.asked": async (data) => {
      const tool = toolNames.get(data.source?.id) ?? data.action
      const command = SHELL_TOOLS.has(data.action) || SHELL_TOOLS.has(tool) ? String(data.metadata?.command ?? data.resources?.[0] ?? "") : undefined
      // An MCP or plugin tool names no resource: what it is called with says what for.
      const input = command === undefined && String(data.resources) === "*" && data.metadata?.input ? JSON.stringify(data.metadata.input) : undefined
      const request = { id: data.id, tool, action: data.action, resources: data.resources ?? [], command, input }
      const offered = describePermission(request, { rejectsOthers: true, redact, hardDeny: command !== undefined && isHardDeny(command) })
      permissions.set(data.id, { session: data.sessionID, request, offered })
      await emit(data.sessionID, "permission.asked", offered)
      await setState(data.sessionID, "blocked", "permission")
    },
    "permission.replied": async (data) => {
      const pending = permissions.get(data.requestID)
      permissions.delete(data.requestID)
      const by = answeredBy.get(data.requestID)
      answeredBy.delete(data.requestID)
      const option = by?.option ?? (data.reply === "reject" ? "deny" : data.reply)
      await emit(data.sessionID, "permission.answered", { request_id: data.requestID, option, reply: data.reply }, by?.actor ?? "person")
      if (pending && !pendingIn(data.sessionID)) await setState(data.sessionID, "working")
    },
    "form.created": async (data) => {
      const form = data.form ?? {}
      if (form.metadata?.kind === "mcp-elicitation") return elicitation(form)
      if (form.metadata?.kind !== "question") return
      const values = {}
      const asked = (form.fields ?? []).map((field) => {
        values[field.key] = Object.fromEntries((field.options ?? []).map((option) => [option.label ?? String(option.value), option.value ?? option.label]))
        return {
          key: field.key,
          header: redact(field.title ?? "", TEXT_LIMITS.summary),
          question: redact(field.description ?? "", TEXT_LIMITS.detail),
          options: (field.options ?? []).map((option) => redact(option.label ?? String(option.value), TEXT_LIMITS.summary)),
          multiple: field.type === "multiselect" || field.multiple === true,
          custom: field.custom === true,
        }
      })
      const offered = { request_id: form.id, title: redact(form.title ?? "Questions", TEXT_LIMITS.summary), questions: asked }
      questions.set(form.id, { session: form.sessionID, offered, values })
      await emit(form.sessionID, "question.asked", offered)
      await setState(form.sessionID, "blocked", "question")
    },
    "form.replied": async (data) => answeredQuestion(data, { answers: redactDeep(data.answer ?? {}, TEXT_LIMITS.detail) }),
    "form.cancelled": async (data) => answeredQuestion(data, { cancelled: true }),
  }

  // An MCP server asks the person something. Form mode: its fields as questions. URL mode: a page to open,
  // shown in full and never fetched by ghost (MCP 2026-07-28, elicitation). OpenCode's plugin API cannot answer
  // a "global" form, so it is answered at the machine, on OpenCode's own screen: answer_at says so.
  async function elicitation(form) {
    const server = String(form.metadata?.server ?? "an MCP server")
    const sessions = askedBy(server)
    if (!sessions.length) return
    const external = (form.fields ?? []).find((field) => field.type === "external")
    const asked = external
      ? []
      : (form.fields ?? []).map((field) => ({
          key: field.key,
          header: redact(field.title ?? field.key ?? "", TEXT_LIMITS.summary),
          question: redact(field.description ?? field.title ?? "", TEXT_LIMITS.detail),
          options: (field.options ?? []).map((option) => redact(option.label ?? String(option.value), TEXT_LIMITS.summary)),
          multiple: field.type === "multiselect",
          custom: !field.options?.length,
          ...(field.type && field.type !== "select" && field.type !== "multiselect" ? { type: field.type } : {}),
          ...(field.required ? { required: true } : {}),
        }))
    const offered = {
      request_id: form.id,
      title: redact(form.title ?? `${server} is requesting input`, TEXT_LIMITS.summary),
      questions: asked,
      source: { kind: "mcp", server: redact(server, TEXT_LIMITS.summary) },
      ...(form.metadata?.message ? { message: redact(String(form.metadata.message), TEXT_LIMITS.detail) } : {}),
      ...(external ? { url: redact(String(external.url ?? ""), TEXT_LIMITS.detail) } : {}),
      answer_at: "machine",
    }
    questions.set(form.id, { session: sessions[0], sessions, offered, values: {}, machineOnly: true })
    for (const session of sessions) {
      await emit(session, "question.asked", offered)
      await setState(session, "blocked", "question")
    }
  }

  async function answeredQuestion(data, extra) {
    const pending = questions.get(data.id)
    if (!pending) return
    questions.delete(data.id)
    const by = answeredBy.get(data.id)
    answeredBy.delete(data.id)
    for (const session of pending.sessions ?? [data.sessionID]) {
      await emit(session, "question.answered", { request_id: data.id, ...extra }, by?.actor ?? "person")
      if (!pendingIn(session)) await setState(session, "working")
    }
  }

  // A shell's background result ends its shell.started; a check (tests, a build) counts then.
  async function backgroundEnded(session, payload) {
    const meta = payload.metadata ?? {}
    if (meta.source !== "shell" || !meta.shellID || ended.has(meta.shellID)) return
    ended.add(meta.shellID)
    const started = backgrounded.get(meta.shellID)
    backgrounded.delete(meta.shellID)
    const command = started?.command ?? String(payload.description ?? "")
    const code = typeof meta.exit === "number" ? meta.exit : null
    await emit(session, "shell.ended", { shell: meta.shellID, command: redact(command, TEXT_LIMITS.summary), status: meta.state ?? null, exit_code: code }, "engine")
    const kind = checkKind(command)
    if (kind) await emit(session, "check.finished", { call: meta.shellID, kind, command: redact(command, TEXT_LIMITS.summary), ok: meta.state === "completed" && code === 0, exit_code: code })
  }

  async function finished(data, success) {
    const tool = toolNames.get(data.id) ?? calls.get(data.id)?.tool ?? "tool"
    const input = toolInputs.get(data.id) ?? {}
    toolNames.delete(data.id)
    toolInputs.delete(data.id)
    calls.delete(data.id)
    const output = textOf(data.content)
    const result = { call: data.id, tool, summary: redact(output, TEXT_LIMITS.output), bytes: textBytes(data.content) }
    if (tool === "execute" && Array.isArray(data.metadata?.toolCalls)) result.nested = data.metadata.toolCalls.map(nestedMeasurement)
    // A shell command still running in the background (the shell tool's background option, or moved there at
    // its time-out): it ends later, as OpenCode's background result (session.synthetic, below).
    const running = SHELL_TOOLS.has(tool) && success ? backgroundShell(data) : null
    if (running) {
      backgrounded.set(running, { session: data.sessionID, command: String(input.command ?? "") })
      await emit(data.sessionID, "tool.finished", { ...result, ok: true }, "engine")
      await emit(data.sessionID, "shell.started", { shell: running, command: redact(String(input.command ?? ""), TEXT_LIMITS.summary), background: true }, "agent")
      return
    }
    const code = SHELL_TOOLS.has(tool) ? exitCode(data) : null
    const ok = success && (code === null || code === 0)
    await emit(
      data.sessionID,
      "tool.finished",
      { ...result, ok, ...(success ? {} : { error: redact(data.error?.message ?? output ?? "failed", TEXT_LIMITS.detail) }) },
      "engine",
    )
    if (success && EDIT_TOOLS.has(tool)) {
      const files = changedFiles(input)
      if (files.length) await emit(data.sessionID, "diff.changed", { call: data.id, files: files.map((file) => redact(file, TEXT_LIMITS.summary)) })
    }
    const kind = SHELL_TOOLS.has(tool) ? checkKind(input.command) : null
    if (kind) await emit(data.sessionID, "check.finished", { call: data.id, kind, command: redact(input.command, TEXT_LIMITS.summary), ok, exit_code: code })
  }

  return {
    known,
    // A session this process will answer for from now on, though OpenCode has said nothing about it yet
    // (one ghost imported, such as a continued Claude Code session): its event stream starts here, so the
    // control socket finds it before its first run.
    track: (session) => ensure(session),
    lastText: (session) => lastText.get(session) ?? null,
    permissions,
    questions,
    rules,
    async handle(event) {
      const handler = handlers[event?.type]
      const data = event?.data ?? {}
      const session = data.sessionID ?? data.form?.sessionID
      if (!handler || !session) return
      if (event.type !== "session.created") await ensure(session)
      await handler(data)
    },
    // A message ghost or a remote client is about to send, so its message.user gets the right actor.
    expectMessage(session, text, actor) {
      if (!expected.has(session)) expected.set(session, [])
      expected.get(session).push({ text: String(text), actor })
    },
    answering(requestId, actor, option) {
      answeredBy.set(requestId, { actor, option })
    },
  }
}
