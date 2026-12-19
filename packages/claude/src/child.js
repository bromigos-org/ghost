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

export const CHILD_ENV = {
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
  // nothing for it. claudeStatus checks that the program honours this (textOnly in index.js).
  CLAUDE_CODE_DISABLE_ATTACHMENTS: "1",
}

// What a user message to Claude Code may carry: text, and pictures as data. (Tool results go back through answer(), as
// MCP results; with the switch, Claude Code adds nothing for an "@" in those either, and it was seen not to without.) Its text reaches the model as it is: with
// CLAUDE_CODE_DISABLE_ATTACHMENTS Claude Code opens nothing a message names with "@", and claudeStatus (index.js)
// checks that the installed program honours it before ghost uses it (textOnly). A message that starts with "/" would
// be taken for a command and not reach the model, so a zero-width space goes in front of that "/" (nothing comes back
// that needs it taken out: it is the start of a message ghost sends).
const ZWSP = "\u200b"
export const asText = (text) => text.replace(/^(\s*)\//, `$1${ZWSP}/`)
// A picture as the Messages API takes one: a kind it reads, in base64, at most 20 MB of it.
export const PICTURE_KINDS = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"])
export const picture = (kind, data) => PICTURE_KINDS.has(kind) && typeof data === "string" && data.length <= 28_000_000 && data.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(data)
export function userContent(content) {
  if (typeof content === "string") return asText(content)
  if (!Array.isArray(content)) throw new Error("a message to Claude Code is text or a list of blocks")
  // The "/" that matters is the start of the first text with something in it.
  const first = content.findIndex((block) => block?.type === "text" && typeof block.text === "string" && block.text.trim())
  return content.map((block, index) => {
    if (block?.type === "text" && typeof block.text === "string") return { type: "text", text: index === first ? asText(block.text) : block.text }
    if (block?.type === "image" && block.source?.type === "base64" && picture(block.source.media_type, block.source.data)) return { type: "image", source: { type: "base64", media_type: block.source.media_type, data: block.source.data } }
    throw new Error(`a message to Claude Code carries text and pictures only, not ${String(block?.type ?? typeof block).slice(0, 40)}`)
  })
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

// Resolves at once when a write went through, else when the stream takes more or ends.
const drained = (stream, wrote) => (wrote !== false || !stream ? Promise.resolve() : new Promise((resolve) => {
  const done = () => (stream.off("drain", done), stream.off("close", done), stream.off("error", done), resolve())
  stream.on("drain", done)
  stream.on("close", done)
  stream.on("error", done)
}))

// A line longer than this is dropped, whole: nothing Claude Code or the bridge says needs more.
const MOST_LINE = 64 << 20
function lines(stream, onLine) {
  let rest = ""
  let dropping = false
  stream.setEncoding("utf8")
  stream.on("data", (chunk) => {
    const parts = (rest + chunk).split("\n")
    rest = parts.pop()
    for (const part of parts) {
      if (!dropping && part.length <= MOST_LINE && part.trim()) onLine(part)
      dropping = false
    }
    if (rest.length > MOST_LINE) (rest = ""), (dropping = true)
  })
  stream.on("end", () => {
    if (!dropping && rest.trim()) onLine(rest)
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
// The program file as it is on disk: its real path, device, inode, size and modification time; null when it isn't there.
export function programIdentity(file) {
  try {
    const real = fs.realpathSync(file)
    const stat = fs.statSync(real)
    return [real, stat.dev, stat.ino, stat.size, stat.mtimeMs].join("\0")
  } catch {
    return null
  }
}

// identity: the program as claudeStatus checked it (programIdentity), required: a program that was not checked, or
// is no longer that file (updated, replaced, relinked), is not started.
// box: for `ghost --sandbox`, the box the program runs in (packages/box claude.js claudeBox): paths() says where this
// child's folder (its MCP socket and settings), node and the bridge are inside it, and command({ file, args, env, dir })
// gives what to start instead of the program itself.
export async function createClaudeChild({ file, identity = null, node = process.execPath, model: asked, system, tools, cwd, env = {}, on, box = null }) {
  const model = claudeModel(asked)
  if (!model) throw Object.assign(new Error(`ghost does not run ${asked} on Claude Code: Opus 5.5 and smaller only, by version, such as opus-5.5`), { code: "model_refused" })
  if (typeof identity !== "string") throw Object.assign(new Error("ghost starts only a Claude Code it has checked (ghost doctor --models checks it)"), { code: "program_unchecked" })
  if (programIdentity(file) !== identity) throw Object.assign(new Error("Claude Code changed since ghost checked it: start the session again, and ghost checks it again"), { code: "program_changed" })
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

  // A write the bridge can't take yet stops its requests being handled, and read, until it can: requests already read
  // wait their turn (backpressure on the MCP side too). Two reasons to hold the bridge, each let go on its own:
  // `full` (it can't take our replies) and `held` (whoever reads what the program says can't take more).
  const holds = { full: false, held: false }
  const waitingRequests = []
  const settle = () => {
    if (!pipe) return
    while (!holds.full && !holds.held && waitingRequests.length) rpc(waitingRequests.shift())
    if (holds.full || holds.held) pipe.pause()
    else pipe.resume()
  }
  const reply = (message) => {
    if (!pipe) return true
    const wrote = pipe.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`)
    if (wrote === false && !holds.full) {
      holds.full = true
      pipe.pause()
      pipe.once("drain", () => ((holds.full = false), settle()))
    }
    return wrote
  }
  function rpc(message) {
    const { id, method, params } = message ?? {}
    if (method === "initialize") return reply({ id, result: { protocolVersion: params?.protocolVersion ?? "2025-06-18", capabilities: { tools: { listChanged: true } }, serverInfo: { name: SERVER, version: "1" } } })
    if (method === "tools/list") return reply({ id, result: { tools: offered.map(mcpTool) } })
    if (method === "tools/call") return on({ type: "call", id, name: params?.name, input: params?.arguments ?? {}, toolUse: params?._meta?.["claudecode/toolUseId"] ?? null })
    if (method === "ping") return reply({ id, result: {} })
    if (id !== undefined && method) reply({ id, error: { code: -32601, message: `no method ${method}` } })
  }
  const server = net.createServer((socket) => {
    pipe = socket
    socket.on("error", () => {})
    lines(socket, (line) => {
      waitingRequests.push(parse(line))
      if (waitingRequests.length > 256) return socket.destroy()
      settle()
    })
  })
  const cleanup = () => {
    server.close()
    pipe?.destroy()
    fs.rmSync(dir, { recursive: true, force: true })
    inUse.delete(dir)
    if (!inUse.size) process.off("exit", removeAll)
  }
  let child
  // Anything that fails before the program runs takes this child's folder and listener with it.
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject)
      server.listen(at("s"), resolve)
    })
    const inBox = box ? box.paths({ dir, node, bridge: BRIDGE }) : null
    const there = inBox ?? { dir, node, bridge: BRIDGE }
    const thereAt = (name) => path.join(there.dir, name)
    write("mcp.json", JSON.stringify({ mcpServers: { [SERVER]: { type: "stdio", command: there.node, args: [there.bridge, thereAt("s")], alwaysLoad: true } } }))
    write("system.md", systemText(system, tools))
    const args = claudeArgs({ model, mcpFile: thereAt("mcp.json"), systemFile: thereAt("system.md") })
    const run = box ? box.command({ file, args, env: { ...env, ...CHILD_ENV }, dir }) : { command: file, args, env: { ...env, ...CHILD_ENV }, cwd: cwd ?? undefined }
    child = spawn(run.command, run.args, { cwd: run.cwd, env: run.env, stdio: ["pipe", "pipe", "pipe"] })
  } catch (error) {
    cleanup()
    throw error
  }
  let stderr = ""
  const ended = (code, signal, message = "") => {
    if (closed) return
    closed = true
    cleanup()
    on({ type: "exit", code, signal, stderr: (message || stderr).trim() })
  }
  child.stdin.on("error", () => {})
  lines(child.stdout, (line) => {
    const message = parse(line)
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
    // Each resolves when what it wrote has gone, or waits until the program takes more (backpressure).
    say: (content) => drained(child.stdin, child.stdin.write(`${JSON.stringify({ type: "user", message: { role: "user", content: userContent(content) }, parent_tool_use_id: null, session_id: "" })}\n`)),
    answer: (id, content, isError = false) => drained(pipe, reply({ id, result: { content, ...(isError ? { isError: true } : {}) } })),
    // What the program says, held while its reader cannot take more.
    pause: () => (child.stdout.pause(), (holds.held = true), settle()),
    resume: () => (child.stdout.resume(), (holds.held = false), settle()),
    offer(next) {
      if (JSON.stringify(next) === JSON.stringify(offered)) return Promise.resolve()
      offered = next
      return drained(pipe, reply({ method: "notifications/tools/list_changed" }))
    },
    stop() {
      if (closed) return
      child.stdin.end()
      // A Claude box (packages/box claude.js) keeps nothing to put away, and bubblewrap does not pass SIGTERM on to
      // what runs in it: it is ended at once. The program itself gets a moment to end on its own.
      if (box) return void child.kill("SIGKILL")
      child.kill("SIGTERM")
      setTimeout(() => child.kill("SIGKILL"), 5000).unref()
    },
  }
}
