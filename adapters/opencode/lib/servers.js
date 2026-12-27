// Which OpenCode provider each server is, for the adapter. One server (the gateway, provider "lab") unless
// ghost.json names more: then ghost hands the plugin `servers`, { "<name>": { provider, url, keyEnv } }, the
// gateway's own entry included when it is set up. A model on a named server is "server/model" everywhere in
// the core (packages/jobs routing.js `qualify`); OpenCode is told the provider and the bare id. A model your
// own Claude Code runs is "CC:<model>" in the core and the provider "claude-code" in OpenCode (lib/claude.js).

import { DEFAULT_SERVER, pickId, qualify, splitServer } from "../../../packages/jobs/src/index.js"
import { CLAUDE_PROVIDER } from "./claude.js"
import { keyFor } from "../../../packages/keys/src/index.js"

export function serverMap(options = {}, provider = options.provider ?? "lab") {
  const servers = options.servers && typeof options.servers === "object" && !Array.isArray(options.servers) ? options.servers : null
  const names = servers ? Object.keys(servers).filter((name) => name !== DEFAULT_SERVER) : []
  const providerOf = (server) => (!server || server === DEFAULT_SERVER ? provider : (servers?.[server]?.provider ?? `ghost-${server}`))
  const serverOfProvider = (providerID) => {
    if (!servers || !providerID || providerID === provider) return DEFAULT_SERVER
    return Object.entries(servers).find(([, entry]) => entry?.provider === providerID)?.[0] ?? DEFAULT_SERVER
  }
  return {
    // Named servers are set: a server that stops answering is a reason to move (lib/fallover.js).
    on: names.length > 0,
    names,
    info: (server) => servers?.[server] ?? null,
    providers: () => [...new Set([...(servers && !servers[DEFAULT_SERVER] ? [] : [DEFAULT_SERVER]), ...names])].map((server) => ({ server, provider: providerOf(server) })),
    providerOf,
    // OpenCode's { providerID, id } for a resolved row or a "server/model" id.
    ref: (row) => ({ providerID: row.engine === "claude-code" ? CLAUDE_PROVIDER : providerOf(row.server), id: row.model }),
    refOf(id) {
      if (id.startsWith("CC:")) return { providerID: CLAUDE_PROVIDER, id: id.slice(3) }
      const { server, model } = splitServer(id, names)
      return { providerID: providerOf(server), id: model }
    },
    // The core's id for OpenCode's { providerID, id }.
    idOf: (model) => (!model?.id ? null : model.providerID === CLAUDE_PROVIDER ? `CC:${model.id}` : qualify(serverOfProvider(model.providerID), model.id)),
    idOfRow: (row) => (row?.model ? pickId(row) : null),
  }
}

// Whether a server answers: its /models, with the key ghost holds for it. Any
// answer below 500 counts (a 401 is a server that is up and wants a key).
export async function probeServer(entry, { env = null, timeoutMs = 5000 } = {}) {
  // An account has no address to ask: its next turn says whether it answers.
  if (entry?.account) return true
  if (!entry?.url) return false
  const key = entry.keyEnv ? (env ? env[entry.keyEnv] : keyFor(entry.keyEnv, entry.url)) : ""
  try {
    const response = await fetch(`${entry.url.replace(/\/+$/, "")}/models`, { headers: key && key !== "none" ? { authorization: `Bearer ${key}` } : {}, redirect: "manual", signal: AbortSignal.timeout(timeoutMs) })
    await response.body?.cancel().catch(() => {})
    return response.status < 500
  } catch {
    return false
  }
}

// One cheap call on a model of a server, to see whether its plan answers again (packages/jobs plans.js
// tryOut): an OpenAI-compatible chat completion of one token, POST <url>/chat/completions with { model,
// messages, max_tokens } (OpenAI's Chat Completions API, https://platform.openai.com/docs/api-reference/chat/create,
// read 2026-12-27; the gateway, LiteLLM, and Ollama serve the same). { ok: true } only on a 2xx whose body is a
// chat completion (`object` "chat.completion" with at least one well-formed choice); otherwise { ok: false, error } with the
// answer's status and body, as limitFrom reads them. A body that could not be read whole is a failed try, never
// an answer. An account has no address to call: null (lib/fallover.js tries it through OpenCode instead).
// A choice of a chat completion as the API returns it (https://platform.openai.com/docs/api-reference/chat/object,
// read 2026-12-27): { index, message, finish_reason }. The message is the assistant's, its content a string or
// null; tool_calls, when there, a non-empty list of { id, type: "function", function: { name, arguments } }, and
// content null only beside them. finish_reason is one of the API's: stop, length, tool_calls, content_filter,
// function_call (deprecated).
const FINISH = new Set(["stop", "length", "tool_calls", "content_filter", "function_call"])
export const isToolCall = (call) => Boolean(call) && typeof call === "object" && typeof call.id === "string" && call.id !== "" && call.type === "function" && typeof call.function?.name === "string" && call.function.name !== "" && typeof call.function.arguments === "string"
export function isChoice(choice) {
  if (!choice || typeof choice !== "object" || !Number.isInteger(choice.index) || !FINISH.has(choice.finish_reason)) return false
  const message = choice.message
  if (!message || typeof message !== "object" || message.role !== "assistant") return false
  if ("tool_calls" in message && message.tool_calls !== undefined && !(Array.isArray(message.tool_calls) && message.tool_calls.length > 0 && message.tool_calls.every(isToolCall))) return false
  if (typeof message.content === "string") return true
  return message.content === null && Array.isArray(message.tool_calls)
}

export async function tryModel(entry, model, { env = null, timeoutMs = 15_000 } = {}) {
  if (!entry?.url || entry.account || !model) return null
  const key = entry.keyEnv ? (env ? env[entry.keyEnv] : keyFor(entry.keyEnv, entry.url)) : ""
  const headers = { "content-type": "application/json", ...(key && key !== "none" ? { authorization: `Bearer ${key}` } : {}) }
  const body = JSON.stringify({ model, messages: [{ role: "user", content: "ok" }], max_tokens: 1 })
  let response
  let text
  try {
    response = await fetch(`${entry.url.replace(/\/+$/, "")}/chat/completions`, { method: "POST", headers, body, redirect: "manual", signal: AbortSignal.timeout(timeoutMs) })
    text = await response.text()
  } catch (error) {
    return { ok: false, error: { ...(response ? { status: response.status } : {}), message: response ? `the answer could not be read: ${error.message}` : error.message, code: error.cause?.code } }
  }
  let data = null
  try {
    data = JSON.parse(text)
  } catch {}
  if (response.status >= 200 && response.status < 300) {
    if (data?.object === "chat.completion" && Array.isArray(data.choices) && data.choices.some(isChoice)) return { ok: true }
    return { ok: false, error: { status: response.status, message: "the answer was not a chat completion", body: text } }
  }
  return { ok: false, error: { status: response.status, message: data?.error?.message || `HTTP ${response.status}`, body: text } }
}
