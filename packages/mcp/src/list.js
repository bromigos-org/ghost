// Reads an MCP server's tool list once, for `ghost mcp trust`: the names and annotations, nothing else.
// The server is started or called the way OpenCode would (its command and environment, or its URL and
// headers, with {env:NAME} filled from this environment), asked for tools/list, and left. It opens with the
// initialize handshake, which servers of every revision still answer (2026-07-28 keeps it for compatibility).
// A remote server that wants an OAuth sign-in is not signed in to here: list its read-only tools by hand.

import { spawn } from "node:child_process"

const VERSION = "2025-11-25"
const CLIENT = { name: "ghost", version: "1" }
const fill = (text, env) => String(text).replace(/\{env:([^}]+)\}/g, (_, name) => env[name] ?? "")
const fillAll = (map, env) => Object.fromEntries(Object.entries(map ?? {}).map(([k, v]) => [k, fill(v, env)]))

async function pages(request) {
  const init = await request("initialize", { protocolVersion: VERSION, capabilities: {}, clientInfo: CLIENT })
  if (!init?.capabilities?.tools) return []
  await request("notifications/initialized")
  const tools = []
  let cursor
  for (let page = 0; page < 50; page++) {
    const result = await request("tools/list", cursor ? { cursor } : {})
    tools.push(...(result?.tools ?? []))
    cursor = result?.nextCursor
    if (!cursor) break
  }
  return tools
}

function stdio(server, { env, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const [command, ...args] = server.command
    const child = spawn(command, args, { cwd: server.cwd, env: { ...env, ...fillAll(server.environment, env) }, stdio: ["pipe", "pipe", "ignore"] })
    const waiting = new Map()
    let id = 0
    let buffer = ""
    const done = (fn, value) => {
      clearTimeout(timer)
      child.kill()
      fn(value)
    }
    const timer = setTimeout(() => done(reject, new Error(`no answer in ${timeoutMs / 1000} s`)), timeoutMs)
    child.on("error", (error) => done(reject, new Error(`could not start ${command}: ${error.message}`)))
    child.on("exit", (code) => waiting.size && done(reject, new Error(`the server stopped (exit ${code})`)))
    child.stdout.on("data", (chunk) => {
      buffer += chunk
      let at
      while ((at = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, at).trim()
        buffer = buffer.slice(at + 1)
        if (!line) continue
        let message
        try {
          message = JSON.parse(line)
        } catch {
          continue
        }
        const pending = waiting.get(message.id)
        if (!pending) continue
        waiting.delete(message.id)
        if (message.error) pending.reject(new Error(message.error.message ?? "error"))
        else pending.resolve(message.result)
      }
    })
    const request = (method, params) => {
      if (method.startsWith("notifications/")) {
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method })}\n`)
        return Promise.resolve()
      }
      const call = ++id
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: call, method, params })}\n`)
      return new Promise((res, rej) => waiting.set(call, { resolve: res, reject: rej }))
    }
    pages(request).then((tools) => done(resolve, tools), (error) => done(reject, error))
  })
}

// One JSON-RPC answer from a Streamable HTTP body: plain JSON, or the matching message of an SSE stream.
function answerOf(text, type, id) {
  const messages = type.includes("text/event-stream")
    ? text.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => { try { return JSON.parse(line.slice(5)) } catch { return null } })
    : [JSON.parse(text)]
  return messages.flat().find((message) => message && message.id === id)
}

async function http(server, { env, timeoutMs, fetchFn }) {
  const headers = { "content-type": "application/json", accept: "application/json, text/event-stream", ...fillAll(server.headers, env) }
  let id = 0
  const signal = AbortSignal.timeout(timeoutMs)
  const request = async (method, params) => {
    const notification = method.startsWith("notifications/")
    const call = notification ? undefined : ++id
    const response = await fetchFn(server.url, { method: "POST", headers, signal, body: JSON.stringify({ jsonrpc: "2.0", ...(notification ? {} : { id: call }), method, ...(params ? { params } : {}) }) })
    if (response.status === 401 || response.status === 403)
      throw new Error("it wants a sign-in; ghost does not sign in here, so name its read-only tools yourself with --read-only")
    if (!response.ok) throw new Error(`${method}: HTTP ${response.status}`)
    const session = response.headers.get("mcp-session-id")
    if (session) headers["mcp-session-id"] = session
    if (method === "initialize") headers["mcp-protocol-version"] = VERSION
    if (notification) return undefined
    const message = answerOf(await response.text(), response.headers.get("content-type") ?? "", call)
    if (!message) throw new Error(`${method}: no answer`)
    if (message.error) throw new Error(message.error.message ?? "error")
    return message.result
  }
  return pages(request)
}

// [{ name, annotations }] of a ghost.json server entry.
export async function listTools(server, { env = process.env, timeoutMs = 20_000, fetchFn = fetch } = {}) {
  const tools = server.type === "local" ? await stdio(server, { env, timeoutMs }) : await http(server, { env, timeoutMs, fetchFn })
  return tools.filter((tool) => typeof tool?.name === "string").map((tool) => ({ name: tool.name, annotations: tool.annotations ?? {} }))
}
