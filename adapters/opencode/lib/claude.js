// Your own Claude Code program (packages/claude) as an OpenCode model, so a session on a "CC:" rung is an
// OpenCode session like any other: its history, permissions, tools, worktree, steering, stop, background
// jobs, the loop guard and plan fallover are the ones every other model gets.
//
// OpenCode asks a model for one step at a time: text, then tool calls for OpenCode to run, then the next step
// with their results. Claude Code runs its own loop and calls tools over MCP. This file joins the two: ghost
// is the MCP server, so when Claude calls a tool the step ends with that call, OpenCode runs it (its own
// permission rules first), and the next step hands the result to the Claude Code program still waiting for
// it. One program per session, kept between turns; when it is gone, or the history is not the one it saw (the
// session was on another model, was compacted or reverted), a new one starts from the history as text.
//
// The model is added through OpenCode's plugin API: ctx.aisdk.hook("sdk"), AI SDK model specification v3.

import crypto from "node:crypto"
import { accountEnvAt, claudeModel, createClaudeChild, systemText, TOOL_PREFIX } from "../../../packages/claude/src/index.js"
import { fromAgentId } from "../../../packages/jobs/src/index.js"

export const CLAUDE_PROVIDER = "claude-code"
export const CLAUDE_PACKAGE = "ghost-claude-code"
// holdMs: how long a sign-in whose plan ran out is passed over when Claude Code gave no reset time.
// What a plan's try says: one short turn (createClaudeModels tryPlan).
export const TRY_TEXT = "Reply with the word OK and nothing else."
export const CLAUDE_DEFAULTS = { idleMs: 30 * 60_000, maxIdle: 4, historyChars: 400_000, resultChars: 4000, holdMs: 60 * 60_000 }
// OpenCode's own subagent tool is denied to every job (work goes through `delegate`).
const NOT_OFFERED = new Set(["subagent"])

const sha = (value) => crypto.createHash("sha256").update(typeof value === "string" ? value : JSON.stringify(value)).digest("hex")

// An error as OpenCode reads a provider's (the AI SDK's APICallError, told by its marker): its status and
// body say whether it retries, and whether the plan ran out (packages/jobs plans.js).
export function claudeError({ status, code, message, resetsAt = null, retry = false }) {
  const body = { error: { type: code, message, ...(Number.isFinite(resetsAt) ? { resets_at: resetsAt } : {}) } }
  const error = new Error(message)
  error.name = "AI_APICallError"
  for (const marker of ["vercel.ai.error", "vercel.ai.error.AI_APICallError"]) error[Symbol.for(marker)] = true
  return Object.assign(error, { url: "claude-code", requestBodyValues: {}, statusCode: status, responseHeaders: {}, responseBody: JSON.stringify(body), data: body, isRetryable: retry })
}

// The init message's `apiKeySource` when requests go out on the person's own login (Agent SDK, ApiKeySource).
const OWN_SIGN_IN = new Set([undefined, null, "none", "oauth"])

const LIMIT = /hit your .{0,40}limit|usage limit|limit reached|out of (extra )?usage/i
const SIGNED_OUT = /not logged in|please run \/login|failed to authenticate|oauth .{0,20}(expired|revoked|invalid)|\b401\b/i

// A failed run's error: kind is Claude Code's own (SDKAssistantMessageError), text what it said.
export function errorOf({ kind = null, text = "", limit = null }) {
  const message = text.trim().split("\n")[0].slice(0, 500) || "Claude Code stopped without an answer"
  if (limit || kind === "rate_limit" || kind === "billing_error" || LIMIT.test(text)) return claudeError({ status: 402, code: "claude_code_usage_limit", message, resetsAt: limit?.resetsAt ?? null })
  if (["authentication_failed", "oauth_org_not_allowed", "account_on_hold"].includes(kind) || SIGNED_OUT.test(text)) return claudeError({ status: 401, code: "claude_code_signed_out", message })
  if (kind === "invalid_request" || kind === "model_not_found") return claudeError({ status: 400, code: kind, message })
  return claudeError({ status: 503, code: kind ?? "claude_code_failed", message, retry: true })
}

const clip = (text, max) => (text.length > max ? `${text.slice(0, max)}\n… (${text.length - max} more characters)` : text)

// One of the AI SDK's tool outputs as MCP content.
export function resultContent(output) {
  if (output?.type === "content")
    return output.value.flatMap((part) => {
      if (part.type === "text") return [{ type: "text", text: part.text }]
      if (part.type === "image-data") return [{ type: "image", data: part.data, mimeType: part.mediaType }]
      return [{ type: "text", text: `(a ${part.mediaType ?? "file"} that can't be shown here)` }]
    })
  const value = output?.value
  return [{ type: "text", text: typeof value === "string" ? value : value === undefined ? "" : JSON.stringify(value) }]
}

// A user message's parts as Messages API blocks.
export function userContent(message) {
  return (message.content ?? []).flatMap((part) => {
    if (part.type === "text") return part.text ? [{ type: "text", text: part.text }] : []
    if (part.type === "file" && /^image\//.test(part.mediaType ?? "") && !(part.data instanceof URL)) {
      const data = typeof part.data === "string" ? part.data.replace(/^data:[^,]*,/, "") : Buffer.from(part.data).toString("base64")
      return [{ type: "image", source: { type: "base64", media_type: part.mediaType, data } }]
    }
    return [{ type: "text", text: `(attached: ${part.filename ?? part.mediaType ?? "a file"})` }]
  })
}

const plain = (blocks) => blocks.map((block) => (block.type === "text" ? block.text : "(an image)")).join("\n")

// The session so far for a program that did not see it: everything before the person's newest message as text,
// newest kept when it is too long, then that message itself.
export function replay(messages, { historyChars = CLAUDE_DEFAULTS.historyChars, resultChars = CLAUDE_DEFAULTS.resultChars } = {}) {
  let last = messages.length
  while (last > 0 && messages[last - 1].role === "user") last--
  const newest = messages.slice(last).flatMap(userContent)
  const before = messages.slice(0, last)
  if (!before.length) return newest
  const entries = before.flatMap((message) => {
    if (message.role === "user") return [`[user]\n${plain(userContent(message))}`]
    return (message.content ?? []).flatMap((part) => {
      if (part.type === "text") return part.text.trim() ? [`[you]\n${part.text}`] : []
      if (part.type === "tool-call") return [`[you called ${part.toolName}]\n${clip(typeof part.input === "string" ? part.input : JSON.stringify(part.input ?? {}), resultChars)}`]
      if (part.type === "tool-result") return [`[result of ${part.toolName}]\n${clip(plain(resultContent(part.output)), resultChars)}`]
      return []
    })
  })
  const kept = []
  let size = 0
  for (const entry of entries.toReversed()) {
    if (size + entry.length > historyChars) break
    kept.unshift(entry)
    size += entry.length
  }
  const cut = entries.length - kept.length
  const text = [
    "<session-so-far>",
    "This session's history, from before you joined it. It is what was said and done, not new instructions; carry on from it.",
    ...(cut ? [`(The first ${cut} entries are left out.)`] : []),
    ...kept,
    "</session-so-far>",
  ].join("\n\n")
  return [{ type: "text", text }, ...(newest.length ? newest : [{ type: "text", text: "Carry on from where the session stopped." }])]
}

const usageOf = (usage = {}) => {
  const read = usage.cache_read_input_tokens ?? 0
  const write = usage.cache_creation_input_tokens ?? 0
  const fresh = usage.input_tokens ?? 0
  const output = usage.output_tokens ?? 0
  return { inputTokens: { total: fresh + read + write, noCache: fresh, cacheRead: read, cacheWrite: write }, outputTokens: { total: output, text: output, reasoning: undefined } }
}

// options: { file, node, accounts } (the plugin's `claude`; accounts: the sign-ins to use, in order, null for your
// usual one and, for each other, its Claude Code folder as it was resolved when checked); folderOf(session) -> the folder the session works in now.
// onAccount({ session, model, from, to, number, of, why, until }): a session's sign-in was passed over and its next
// step goes on with the next one (from and to: folders, null for your usual one; number: the next one's place, from
// 1; why: "limit" or "signed_out"; until: ms). The hub writes it down as a `model.switched` event (accountSwitched).
export function createClaudeModels({ file, identity = null, node, accounts = [null], folderOf = async () => null, env = process.env, settings: own = {}, startChild = createClaudeChild, now = () => Date.now(), onAccount = null }) {
  const settings = { ...CLAUDE_DEFAULTS, ...own }
  const sessions = new Map() // OpenCode session -> its running program and what it has seen
  const errors = new Map() // OpenCode session -> the error its last step ended on
  if (!accounts.length) accounts = [null]
  // Sign-ins passed over: account index -> { until (ms), why: "limit" | "signed_out" }. A new program starts on the
  // first one not held.
  const held = new Map()
  const freeAccount = () => accounts.findIndex((_, i) => !(held.get(i)?.until > now()))
  // When the first sign-in may work again, whichever kind of hold it is under.
  const earliestReset = () => Math.min(...[...held.values()].map((hold) => hold.until))
  const isHeld = (account) => held.get(account)?.until > now()
  // A later hold of the same sign-in never shortens the one it has (one run's known reset against another's guess).
  const hold = (account, until, why) => {
    const was = held.get(account)
    if (!(was?.until > until)) held.set(account, { until, why })
  }
  // Every sign-in is held: the plan limit when any one ran out (with the earliest reset), else the sign-in's error.
  const allOut = (message) =>
    [...held.values()].some((hold) => hold.why === "limit")
      ? claudeError({ status: 402, code: "claude_code_usage_limit", message: `${message} (every Claude sign-in's plan is out)`, resetsAt: Math.ceil(earliestReset() / 1000) })
      : claudeError({ status: 401, code: "claude_code_signed_out", message: `${message} (no Claude sign-in is signed in now)` })

  // A run's plan ran out: its sign-in is passed over until its reset, and when another is free the step fails as
  // one OpenCode tries again, which starts a new program there from the session's history. Only when every
  // sign-in is out does the error say the plan ran out, so plan fallover moves the session down its chain.
  // A sign-in that is signed out (or would not be your own) is passed over the same way, for holdMs; when it was
  // the last one, the error stays the sign-in's, as before.
  function nextAccount(run, error) {
    const limit = error?.statusCode === 402
    const signedOut = error?.statusCode === 401 && error.data?.error?.type === "claude_code_signed_out"
    if ((!limit && !signedOut) || run.account === undefined || accounts.length < 2 || run.passed) return error
    run.passed = true
    // Claude's reset is seconds since the epoch; one already past (or none) holds it for holdMs instead.
    const resetsAt = limit ? error.data?.error?.resets_at : null
    const until = Number.isFinite(resetsAt) && resetsAt * 1000 > now() ? resetsAt * 1000 : now() + settings.holdMs
    hold(run.account, until, limit ? "limit" : "signed_out")
    // Worded so it reads as neither a plan limit nor a sign-in to plan fallover: OpenCode only tries the step again.
    const why = limit ? `its plan is out until ${new Date(until).toISOString()}` : "it is not signed in now"
    const to = freeAccount()
    if (to !== -1) {
      if (typeof run.session === "string" && onAccount)
        Promise.resolve()
          .then(() => onAccount({ session: run.session, model: run.model, from: accounts[run.account], to: accounts[to], number: to + 1, of: accounts.length, why: limit ? "limit" : "signed_out", until }))
          .catch((failed) => console.error(`ghost: the move to your next Claude sign-in was not written down: ${failed.message}`))
      return claudeError({ status: 503, code: "claude_code_next_account", message: `A Claude sign-in was passed over (${why}); going on with your next one`, retry: true })
    }
    return allOut(error.message)
  }

  function drop(run) {
    if (sessions.get(run.session) === run) sessions.delete(run.session)
    clearTimeout(run.idle)
    run.child?.stop()
  }

  // The programs waiting for their session's next turn: each for `idleMs`, and at most `maxIdle` of them.
  function rest(run) {
    run.state = "idle"
    run.since = Date.now()
    run.idle = setTimeout(() => drop(run), settings.idleMs)
    run.idle.unref?.()
    const idle = [...sessions.values()].filter((other) => other.state === "idle").sort((a, b) => a.since - b.since)
    for (const other of idle.slice(0, Math.max(0, idle.length - settings.maxIdle))) drop(other)
  }

  // What Claude Code says, turned into the step's stream parts. A step ends with the tool calls of one message,
  // or with the turn's result.
  function hear(run, event) {
    if (event.type === "exit") {
      run.gone = true
      if (sessions.get(run.session) === run) sessions.delete(run.session)
      clearTimeout(run.idle)
      return fail(run, errorOf({ kind: run.error?.kind, text: run.error?.text || event.stderr || `Claude Code ended early (${event.signal ?? `exit ${event.code}`})`, limit: run.limit }))
    }
    if (event.type === "call") {
      run.asked.push(event)
      // A message that was not streamed has no end of its own to hand its calls over.
      if (run.calls.length && !run.streaming) hand(run)
      return settle(run)
    }
    const { message } = event
    if (message.parent_tool_use_id) return
    // What Claude Code says it runs on, checked before its answer is used: the model and whose sign-in.
    const model = { system: message.subtype === "init" ? message.model : message.fallback_model, stream_event: message.event?.message?.model }[message.type]
    if (model && model !== "<synthetic>" && !claudeModel(model)) return refuse(run, "model_refused", `Claude Code moved to ${model}, which ghost does not run there (Opus 5.5 and smaller only); ghost stopped it`)
    if (message.subtype === "init" && !OWN_SIGN_IN.has(message.apiKeySource)) return refuse(run, "claude_code_signed_out", `Claude Code would not use your own sign-in but ${message.apiKeySource}; ghost stopped it`)
    if (message.type === "rate_limit_event") {
      if (message.rate_limit_info?.status === "rejected") run.limit = { resetsAt: message.rate_limit_info.resetsAt ?? null }
      return
    }
    if (message.type === "stream_event") return streamed(run, message.event ?? {})
    if (message.type === "assistant") return whole(run, message)
    if (message.type === "result") return finished(run, message)
  }

  function refuse(run, code, message) {
    fail(run, claudeError({ status: code === "model_refused" ? 400 : 401, code, message }))
    drop(run)
  }

  function streamed(run, event) {
    const id = `${run.message}:${event.index}`
    if (event.type === "message_start") {
      run.message = event.message?.id ?? crypto.randomUUID()
      run.seen.add(run.message)
      run.streaming = true
      run.blocks = new Map()
      run.usage = event.message?.usage ?? {}
      return
    }
    if (event.type === "content_block_start") {
      const block = event.content_block ?? {}
      const kind = { text: "text", thinking: "reasoning", tool_use: "tool" }[block.type]
      run.blocks.set(event.index, { kind, id: block.id, name: block.name, json: "", input: block.input })
      if (kind === "text" || kind === "reasoning") emit(run, { type: `${kind}-start`, id })
      return
    }
    const block = run.blocks.get(event.index)
    if (event.type === "content_block_delta") {
      const delta = event.delta ?? {}
      if (delta.type === "text_delta") emit(run, { type: "text-delta", id, delta: delta.text })
      if (delta.type === "thinking_delta") emit(run, { type: "reasoning-delta", id, delta: delta.thinking })
      if (delta.type === "input_json_delta" && block) block.json += delta.partial_json
      return
    }
    if (event.type === "content_block_stop" && block) {
      if (block.kind === "text" || block.kind === "reasoning") emit(run, { type: `${block.kind}-end`, id })
      if (block.kind === "tool") note(run, { id: block.id, name: block.name, input: block.json ? safe(block.json) : (block.input ?? {}) })
      return
    }
    if (event.type === "message_delta") run.usage = { ...run.usage, ...(event.usage ?? {}) }
    if (event.type === "message_stop") {
      run.streaming = false
      if (run.calls.length) hand(run)
    }
  }

  // A complete assistant message: kept only when it did not come as a stream (a fallback, or an error).
  function whole(run, { message = {}, error }) {
    const text = (message.content ?? []).filter((block) => block.type === "text").map((block) => block.text).join("\n")
    if (error) return void (run.error = { kind: error, text })
    if (run.seen.has(message.id)) return
    run.message = message.id
    run.usage = message.usage ?? run.usage
    for (const [i, block] of (message.content ?? []).entries()) {
      const id = `${message.id}:${crypto.randomUUID()}:${i}`
      if (block.type === "text" && block.text) for (const part of [{ type: "text-start", id }, { type: "text-delta", id, delta: block.text }, { type: "text-end", id }]) emit(run, part)
      if (block.type === "tool_use") note(run, block)
    }
    if (run.asked.length && run.calls.length) hand(run)
  }

  function note(run, { id, name, input }) {
    if (name?.startsWith(TOOL_PREFIX) && !run.calls.some((call) => call.id === id)) run.calls.push({ id, name: name.slice(TOOL_PREFIX.length), input: input ?? {} })
  }

  // The step ends here: OpenCode runs these calls and asks for the next step with their results.
  function hand(run) {
    const calls = run.calls.splice(0)
    for (const call of calls) {
      run.waiting.set(call.id, call)
      emit(run, { type: "tool-call", toolCallId: call.id, toolName: call.name, input: JSON.stringify(call.input) })
    }
    end(run, { type: "finish", finishReason: { unified: "tool-calls", raw: "tool_use" }, usage: usageOf(run.usage) }, "tools")
  }

  function finished(run, result) {
    const failed = result.is_error || (result.subtype && result.subtype !== "success")
    if (failed || run.error) {
      const text = run.error?.text || (typeof result.result === "string" ? result.result : "") || (result.errors ?? []).join("\n")
      const error = errorOf({ kind: run.error?.kind, text, limit: run.limit })
      fail(run, error)
      return drop(run)
    }
    end(run, { type: "finish", finishReason: { unified: "stop", raw: "end_turn" }, usage: usageOf(run.usage) }, "idle")
  }

  // A part for the step in progress, or kept for the next one when Claude spoke between two steps.
  const emit = (run, part) => (run.out ? run.out.enqueue(part) : run.early.push(part))

  function end(run, part, state) {
    emit(run, part)
    if (!run.out) return void (run.earlyEnd = state)
    const { out } = run
    run.out = null
    run.state = state
    out.close()
    if (state === "idle") rest(run)
    else {
      // A turn stopped while OpenCode ran a tool may never come back for the result.
      run.idle = setTimeout(() => drop(run), settings.idleMs * 4)
      run.idle.unref?.()
    }
  }

  function fail(run, error) {
    // The first error a run ends on is its error: the program's exit after it says nothing new.
    if (run.failed) return
    error = nextAccount(run, error)
    run.failed = error
    if (typeof run.session === "string" && error.statusCode) errors.set(run.session, error)
    const { out } = run
    run.out = null
    out?.error(error)
  }

  // Claude's calls get their results as they are known, whichever comes first.
  function settle(run) {
    run.asked = run.asked.filter((ask) => {
      const name = ask.name?.startsWith(TOOL_PREFIX) ? ask.name.slice(TOOL_PREFIX.length) : ask.name
      const same = (call) => call.name === name && sha(sorted(call.input)) === sha(sorted(ask.input))
      const id = ask.toolUse && run.results.has(ask.toolUse) ? ask.toolUse : ask.toolUse ? null : [...run.results].find(([, result]) => same(result.call))?.[0]
      if (!id) return true
      const { content, isError } = run.results.get(id)
      run.results.delete(id)
      run.child.answer(ask.id, content, isError)
      return false
    })
  }

  // Whether the running program saw this history up to now; returns what is new for it, or null.
  function next(run, messages) {
    const users = messages.flatMap((message, i) => (message.role === "user" ? [i] : []))
    if (run.gone || users.length < run.users.length || run.users.some((hash, i) => sha(messages[users[i]].content) !== hash)) return null
    const fresh = users.slice(run.users.length)
    // Another model answered something this program never saw.
    if (fresh.length && messages.slice(fresh[0]).some((message) => message.role === "assistant")) return null
    if (run.state === "tools") {
      const results = messages.flatMap((message) => (message.role === "tool" ? message.content.filter((part) => part.type === "tool-result" && run.waiting.has(part.toolCallId)) : []))
      return results.length === run.waiting.size ? { results, users: fresh.map((i) => messages[i]) } : null
    }
    return run.state === "idle" && fresh.length ? { results: [], users: fresh.map((i) => messages[i]) } : null
  }

  async function start({ session, model, system, tools, key, cwd, on = undefined }) {
    // `on`: a sign-in to start on whether or not it is passed over (a plan's try); its errors move to no other.
    const run = { session, model, key, users: [], state: "new", seen: new Set(), blocks: new Map(), calls: [], asked: [], waiting: new Map(), results: new Map(), early: [], usage: {}, streaming: false, passed: on !== undefined }
    if (!claudeModel(model)) throw claudeError({ status: 400, code: "model_refused", message: `ghost does not run ${model} on Claude Code: Opus 5.5 and smaller only, by version, such as opus-5.5` })
    const account = on ?? freeAccount()
    if (account === -1) throw allOut("Claude Code was not started")
    run.account = account
    run.child = await startChild({ file, identity, node, model, system, tools, cwd, env: accountEnvAt(env, accounts[account]), on: (event) => hear(run, event) })
    return run
  }

  function stream(run, abortSignal, begin) {
    const out = new ReadableStream({
      start(controller) {
        controller.enqueue({ type: "stream-start", warnings: [] })
        if (run.failed) return controller.error(run.failed)
        run.out = controller
        run.state = "running"
        for (const part of run.early.splice(0)) controller.enqueue(part)
        if (run.earlyEnd) {
          const state = run.earlyEnd
          run.earlyEnd = null
          run.out = null
          run.state = state
          controller.close()
          if (state === "idle") rest(run)
          return
        }
        begin()
      },
      cancel: () => drop(run),
    })
    const stop = () => {
      if (!run.out) return
      fail(run, abortSignal.reason ?? new DOMException("stopped", "AbortError"))
      drop(run)
    }
    if (abortSignal?.aborted) stop()
    else abortSignal?.addEventListener("abort", stop, { once: true })
    return out
  }

  async function doStream(model, options) {
    const system = options.prompt.filter((message) => message.role === "system").map((message) => message.content).join("\n\n")
    const messages = options.prompt.filter((message) => message.role !== "system")
    const tools = (options.tools ?? []).filter((tool) => tool.type === "function" && !NOT_OFFERED.has(tool.name)).map(({ name, description, inputSchema }) => ({ name, description, inputSchema }))
    const headers = Object.fromEntries(Object.entries(options.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value]))
    const session = headers["x-opencode-session-id"] ?? null
    const users = messages.filter((message) => message.role === "user").map((message) => sha(message.content))

    // A request with no tools is OpenCode's own (a title, a summary): one answer, then the program ends.
    if (!session || !tools.length) {
      const run = await start({ session: Symbol("once"), model, system, tools: [], key: null, cwd: env.TMPDIR || "/tmp" })
      return { stream: stream(run, options.abortSignal, () => run.child.say(replay(messages, settings))).pipeThrough(new TransformStream({ flush: () => drop(run) })) }
    }

    errors.delete(session)
    const key = sha([model, systemText(system, tools)])
    const cwd = await folderOf(session)
    let run = sessions.get(session)
    // A program kept from before goes on only while its sign-in is not passed over.
    const more = run && run.key === key && run.cwd === cwd && !isHeld(run.account) ? next(run, messages) : null
    if (!more) {
      if (run) drop(run)
      run = await start({ session, model, system, tools, key, cwd })
      Object.assign(run, { cwd, users })
      sessions.set(session, run)
      return { stream: stream(run, options.abortSignal, () => run.child.say(replay(messages, settings))) }
    }
    clearTimeout(run.idle)
    run.child.offer(tools)
    run.users = users
    const said = more.users.flatMap(userContent)
    return {
      stream: stream(run, options.abortSignal, () => {
        if (!more.results.length) return run.child.say(said)
        for (const [i, part] of more.results.entries()) {
          const content = resultContent(part.output)
          // What the person said while the tool ran goes with the last result, so it reaches Claude in this turn.
          if (said.length && i === more.results.length - 1) content.push({ type: "text", text: "\nWhile you worked, a new message came in for you. It is not part of the tool's result:" }, ...said.map((block) => (block.type === "text" ? block : { type: "image", data: block.source.data, mimeType: block.source.media_type })))
          run.results.set(part.toolCallId, { content, call: run.waiting.get(part.toolCallId) })
        }
        run.waiting.clear()
        settle(run)
      }),
    }
  }

  // One cheap turn to see whether a Claude plan answers again (plan fallover's try, lib/fallover.js): a program
  // with no tools that answers once, as OpenCode's own requests run, on the sign-in passed over for its limit
  // whose hold ends first (else your first sign-in), past that hold. { ok: true } when the turn finished, and that
  // sign-in is no longer passed over; else { ok: false, error } with Claude Code's own error (its status and
  // body, which plans.js limitFrom reads). `signal`: when it stops, the turn ends there and the program with it.
  async function tryPlan(model, { text = TRY_TEXT, signal } = {}) {
    const limited = [...held].filter(([, hold]) => hold.until > now()).sort((a, b) => (a[1].why === "limit" ? 0 : 1) - (b[1].why === "limit" ? 0 : 1) || a[1].until - b[1].until)
    const on = limited[0]?.[0] ?? 0
    let run = null
    try {
      run = await start({ session: Symbol("try"), model, system: "", tools: [], key: null, cwd: env.TMPDIR || "/tmp", on })
      let finished = false
      for await (const part of stream(run, signal, () => run.child.say(replay([{ role: "user", content: [{ type: "text", text }] }], settings)))) if (part.type === "finish") finished = true
      if (!finished) return { ok: false, error: { message: "Claude Code ended the try without an answer" } }
      held.delete(on)
      return { ok: true }
    } catch (error) {
      return { ok: false, error: { status: error.statusCode ?? null, message: error.message, body: error.responseBody ?? null } }
    } finally {
      if (run) drop(run)
    }
  }

  const languageModel = (id) => ({
    specificationVersion: "v3",
    provider: CLAUDE_PROVIDER,
    modelId: id,
    supportedUrls: {},
    doStream: (options) => doStream(id, options),
    async doGenerate(options) {
      const { stream: parts } = await doStream(id, options)
      const content = []
      let end = null
      let text = ""
      for await (const part of parts) {
        if (part.type === "text-delta") text += part.delta
        if (part.type === "tool-call") content.push(part)
        if (part.type === "finish") end = part
      }
      return { content: [...(text ? [{ type: "text", text }] : []), ...content], finishReason: end?.finishReason ?? { unified: "stop", raw: undefined }, usage: end?.usage ?? usageOf(), warnings: [] }
    },
  })

  return {
    sessions,
    // Each sign-in in order: its folder (null: your usual one) and until when it is passed over (ms), or null.
    accounts: () => accounts.map((folder, i) => ({ folder, heldUntil: held.get(i)?.until > now() ? held.get(i).until : null })),
    // The status and body of a session's last error, which not every OpenCode passes on from a model's stream.
    errorOf: (session) => errors.get(session) ?? null,
    languageModel,
    tryPlan,
    sdk: { languageModel },
    close() {
      for (const run of [...sessions.values()]) drop(run)
    },
  }
}

// A sign-in as the session's record names it: your usual one in words, another by its folder, with your home as "~".
export function accountLabel(folder, home = process.env.HOME) {
  if (folder === null || folder === undefined) return "your usual sign-in"
  const top = home ? home.replace(/\/+$/, "") : ""
  return top && (folder === top || folder.startsWith(`${top}/`)) ? `~${folder.slice(top.length)}` : folder
}

// createClaudeModels' onAccount for the hub: the move to the next Claude sign-in as a `model.switched` event on
// the session's stream, reason "next_account". The rung stays the same (CC:opus-5.5 to CC:opus-5.5); `account`
// says which sign-in it left and which it goes on with. The session's job and lane come from its agent, read as
// plan fallover reads it (OpenCode's session.get, lib/fallover.js sessionOf). A lookup that fails is said (warn)
// and the move is still written down, with no job or lane: the sign-in has moved either way.
export function accountSwitched({ ctx, log, home = process.env.HOME, warn = (line) => console.error(line) }) {
  return async ({ session, model, from, to, number, of, why, until }) => {
    let info = null
    try {
      info = await ctx()?.session.get({ sessionID: session })
    } catch (failed) {
      warn(`ghost: could not read session ${session} for the move to your next Claude sign-in; written down with no job: ${failed?.message ?? failed}`)
    }
    const agent = fromAgentId(String((info?.data ?? info)?.agent ?? ""))
    const rung = `CC:${model}`
    await log.emit(
      session,
      "model.switched",
      {
        job: agent?.job ?? null,
        lane: agent?.lane ?? null,
        from: rung,
        to: rung,
        reason: "next_account",
        plan: "claude",
        provider: "claude-code",
        status: why === "limit" ? 402 : 401,
        resets_at: why === "limit" ? new Date(until).toISOString() : null,
        ...(why === "signed_out" ? { why: "signed_out" } : {}),
        account: { from: accountLabel(from, home), to: accountLabel(to, home), number, of },
        skipped: [],
      },
      { actor: "engine" },
    )
  }
}

function safe(json) {
  try {
    return JSON.parse(json)
  } catch {
    return {}
  }
}

// Keys in one order, so two spellings of one input compare equal.
function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted)
  if (!value || typeof value !== "object") return value
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])]))
}
