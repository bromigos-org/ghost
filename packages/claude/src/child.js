// One running Claude Code program for one session: started unmodified through its documented flags, spoken
// to in stream-json both ways, with ghost's tools as its only tools.
//
//   claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages
//     --tools ""                      none of its own tools: every action is one of ghost's, so it passes the
//                                     host's permission rules, runs in the session's folder and is recorded
//                                     like any other model's
//     --mcp-config <file> --strict-mcp-config --allowedTools mcp__ghost   those tools, through bridge.mjs,
//                                     and no other MCP server
//     --model <name>                  one version, named whole; no --fallback-model, so nothing else is picked
//     --setting-sources ""            not your Claude Code settings, hooks or CLAUDE.md (the session's
//                                     instructions come from the host); your organisation's managed ones apply
//     --system-prompt-file <file>     the job's own instructions
//     --no-session-persistence        the host keeps the session, so none lands in your Claude Code's list
//     --disable-slash-commands        a message that starts with "/" is a message
//
// Events, through `on(event)`: { type: "message", message } for each line of its output, { type: "call", id, name,
// input, toolUse } for each tool call it makes (answered with `answer`), { type: "exit", code, signal, stderr }.

import { spawn } from "node:child_process"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { claudeModel } from "../../jobs/src/registry.js"

export const SERVER = "ghost"
export const TOOL_PREFIX = `mcp__${SERVER}__`
const BRIDGE = fileURLToPath(new URL("./bridge.mjs", import.meta.url))
// Claude Code cuts a tool's description at 2 KB; a longer one goes into the instructions whole.
export const DESCRIPTION_MAX = 2000
const STDERR_MAX = 4000
// No settings file, yours or a project's: one could hold a token, an address, an API key helper, a fallback model
// or hooks. Its own `auth status` is asked the same way, so it answers for the sign-in the child will use.
export const NO_SETTINGS = ["--setting-sources", ""]

const CHILD_ENV = {
  // The host runs long work in the background itself (its shell tool, ghost's monitor).
  CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1",
  CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS: "0",
  // A call may wait for a person's yes: no idle limit in practice (about 11 days).
  CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT: "1000000000",
  MCP_TOOL_TIMEOUT: "1000000000",
  MAX_MCP_OUTPUT_TOKENS: "200000",
  ENABLE_TOOL_SEARCH: "false",
  DISABLE_AUTOUPDATER: "1",
  // Memory and instructions are the host's.
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
  // No attachments: a user message that names a file or folder with "@" is sent as it is, and Claude Code reads
  // nothing for it (plainMentions below is the fallback, for a version where this has no effect).
  CLAUDE_CODE_DISABLE_ATTACHMENTS: "1",
}

// Claude Code reads the file or folder a user message names with "@" (`@~/notes.md`) and adds it to the message
// itself, past every permission rule of the host's, and takes a message that starts with "/" for a command. Text
// ghost sends comes from the session (and from files its tools read), so in each user message every "@" before a
// character gets a zero-width space after it, wherever it stands, and a "/" at the start gets one before it: the
// model reads the same words, and Claude Code opens and runs nothing. What comes back (its text, its tool calls) has
// those spaces taken out again (plainBack), so code the model writes keeps its "@".
const ZWSP = "\u200b"
export const plainMention = (text) => text.replace(/@(?=[^\s\u200b])/g, `@${ZWSP}`).replace(/^(\s*)\//, `$1${ZWSP}/`)
export const plainBack = (text) => text.replace(/@\u200b/g, "@").replace(/^(\s*)\u200b\//, "$1/")
export function plainBackDeep(value) {
  if (typeof value === "string") return plainBack(value)
  if (Array.isArray(value)) return value.map(plainBackDeep)
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, plainBackDeep(item)]))
  return value
}
export function plainMentions(content) {
  if (typeof content === "string") return plainMention(content)
  if (!Array.isArray(content)) return content
  return content.map((block) => (block?.type === "text" && typeof block.text === "string" ? { ...block, text: plainMention(block.text) } : block))
}

export function claudeArgs({ model, mcpFile, systemFile }) {
  return [
    "-p",
    "--input-format", "stream-json",
    "--output-format", "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--model", model,
    "--tools", "",
    "--mcp-config", mcpFile,
    "--strict-mcp-config",
    "--allowedTools", `mcp__${SERVER}`,
    ...NO_SETTINGS,
    "--system-prompt-file", systemFile,
    "--no-session-persistence",
    "--disable-slash-commands",
  ]
}

// The instructions with how the tools are named and the descriptions too long for a tool's own.
export function systemText(system, tools) {
  const long = tools.filter((tool) => (tool.description ?? "").length > DESCRIPTION_MAX)
  return [
    system,
    `Your tools are named ${TOOL_PREFIX}<tool> here: where these instructions say the shell tool, it is ${TOOL_PREFIX}shell.`,
    ...long.map((tool) => `# The ${TOOL_PREFIX}${tool.name} tool\n\n${tool.description}`),
  ]
    .filter(Boolean)
    .join("\n\n")
}

const mcpTool = (tool) => ({
  name: tool.name,
  description: (tool.description ?? "").length > DESCRIPTION_MAX ? `${tool.description.slice(0, 1500)}\n… (the whole description is in your instructions)` : (tool.description ?? ""),
  inputSchema: tool.inputSchema?.type === "object" ? tool.inputSchema : { type: "object", ...(tool.inputSchema ?? {}) },
  _meta: { "anthropic/maxResultSizeChars": 500_000, "anthropic/alwaysLoad": true },
})

function lines(stream, onLine) {
  let rest = ""
  stream.setEncoding("utf8")
  stream.on("data", (chunk) => {
    const parts = (rest + chunk).split("\n")
    rest = parts.pop()
    for (const part of parts) if (part.trim()) onLine(part)
  })
  stream.on("end", () => {
    if (rest.trim()) onLine(rest)
    rest = ""
  })
}

const parse = (line) => {
  try {
    return JSON.parse(line)
  } catch {
    return null
  }
}

// The folders of a ghost that was killed before it could clean up.
function sweep(base) {
  for (const name of fs.readdirSync(base)) {
    const pid = Number(name.match(/^ghost-cc-(\d+)-/)?.[1])
    if (!pid || pid === process.pid) continue
    try {
      process.kill(pid, 0)
    } catch (error) {
      if (error.code === "ESRCH") fs.rmSync(path.join(base, name), { recursive: true, force: true })
    }
  }
}

// The folders in use now. A ghost that ends before its program has (stop() only asks) removes them as it goes.
const inUse = new Set()
function removeAll() {
  for (const dir of inUse) fs.rmSync(dir, { recursive: true, force: true })
}

// tools: [{ name, description, inputSchema }]. node: the Node that runs bridge.mjs.
// Throws for a model ghost never runs on Claude Code, whoever asked for it.
export async function createClaudeChild({ file, node = process.execPath, model: asked, system, tools, cwd, env = {}, on }) {
  const model = claudeModel(asked)
  if (!model) throw Object.assign(new Error(`ghost does not run ${asked} on Claude Code: Opus 5.5 and smaller only, by version, such as opus-5.5`), { code: "model_refused" })
  const base = env.XDG_RUNTIME_DIR && fs.existsSync(env.XDG_RUNTIME_DIR) ? env.XDG_RUNTIME_DIR : os.tmpdir()
  sweep(base)
  const dir = fs.mkdtempSync(path.join(base, `ghost-cc-${process.pid}-`))
  if (!inUse.size) process.once("exit", removeAll)
  inUse.add(dir)
  const at = (name) => path.join(dir, name)
  const write = (name, text) => (fs.writeFileSync(at(name), text, { mode: 0o600 }), at(name))
  let offered = tools
  let pipe = null // the bridge's connection
  let closed = false

  const reply = (message) => pipe?.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`)
  function rpc(message) {
    const { id, method, params } = message ?? {}
    if (method === "initialize") return reply({ id, result: { protocolVersion: params?.protocolVersion ?? "2025-06-18", capabilities: { tools: { listChanged: true } }, serverInfo: { name: SERVER, version: "1" } } })
    if (method === "tools/list") return reply({ id, result: { tools: offered.map(mcpTool) } })
    if (method === "tools/call") return on({ type: "call", id, name: params?.name, input: plainBackDeep(params?.arguments ?? {}), toolUse: params?._meta?.["claudecode/toolUseId"] ?? null })
    if (method === "ping") return reply({ id, result: {} })
    if (id !== undefined && method) reply({ id, error: { code: -32601, message: `no method ${method}` } })
  }
  const server = net.createServer((socket) => {
    pipe = socket
    socket.on("error", () => {})
    lines(socket, (line) => rpc(parse(line)))
  })
  const cleanup = () => {
    server.close()
    pipe?.destroy()
    fs.rmSync(dir, { recursive: true, force: true })
    inUse.delete(dir)
    if (!inUse.size) process.off("exit", removeAll)
  }
  await new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(at("s"), resolve)
  })

  const mcpFile = write("mcp.json", JSON.stringify({ mcpServers: { [SERVER]: { type: "stdio", command: node, args: [BRIDGE, at("s")], alwaysLoad: true } } }))
  const systemFile = write("system.md", systemText(system, tools))
  const child = spawn(file, claudeArgs({ model, mcpFile, systemFile }), { cwd: cwd ?? undefined, env: { ...env, ...CHILD_ENV }, stdio: ["pipe", "pipe", "pipe"] })
  let stderr = ""
  const ended = (code, signal, message = "") => {
    if (closed) return
    closed = true
    cleanup()
    on({ type: "exit", code, signal, stderr: (message || stderr).trim() })
  }
  child.stdin.on("error", () => {})
  lines(child.stdout, (line) => {
    const message = plainBackDeep(parse(line))
    if (message) on({ type: "message", message })
  })
  child.stderr.setEncoding("utf8")
  child.stderr.on("data", (chunk) => (stderr = (stderr + chunk).slice(-STDERR_MAX)))
  child.on("error", (error) => ended(127, null, error.message))
  child.on("close", (code, signal) => ended(code, signal))

  return {
    pid: child.pid,
    alive: () => !closed,
    // content: the Messages API's user content blocks.
    say: (content) => child.stdin.write(`${JSON.stringify({ type: "user", message: { role: "user", content: plainMentions(content) }, parent_tool_use_id: null, session_id: "" })}\n`),
    answer: (id, content, isError = false) => reply({ id, result: { content, ...(isError ? { isError: true } : {}) } }),
    offer(next) {
      if (JSON.stringify(next) === JSON.stringify(offered)) return
      offered = next
      reply({ method: "notifications/tools/list_changed" })
    },
    stop() {
      if (closed) return
      child.stdin.end()
      child.kill("SIGTERM")
      setTimeout(() => child.kill("SIGKILL"), 5000).unref()
    },
  }
}
