// Your own Claude Code (the CC: rungs) for `ghost --sandbox`. Claude Code runs outside the session's box, in a box of
// its own (the Claude box), so that its sign-in never enters the session's box and ghost never reads it:
//
//   session box: OpenCode and the adapter (adapters/opencode/lib/claude.js) with claudeClient() as its way to start
//     a program: it sends what a turn is made of (text, pictures, the tools, the model, which of your sign-ins) over
//     a Unix socket, and gets back Claude Code's messages and tool calls. Tools still run here, under its rules.
//   outside: startClaudeRelay() checks each of those and builds every line Claude Code reads itself (createClaudeChild
//     in packages/claude, with the same rules as without the sandbox). Nothing the session box sends reaches Claude
//     Code as it was sent: no control request, no settings, no MCP server, no hook. What comes back is rebuilt from the
//     fields the adapter reads, and anything shaped like a Claude sign-in token is taken out, in streamed text too.
//   Claude box: the `claude` program's own files, read-only; of the sign-in folder of the session's account, only its
//     sign-in file (the rest hidden, its settings file replaced by an empty one); an empty home and work folder; node
//     and ghost's two small programs there (the network's end and the MCP bridge); and a network that reaches only
//     Anthropic's API and sign-in hosts (CLAUDE_HOSTS), through a proxy of ghost's. The session box's hardening.
//
// What keeps the sign-in from the model is that Claude Code adds no file to a message (CLAUDE_CODE_DISABLE_ATTACHMENTS,
// checked before use by packages/claude textOnly, here in the same box as a session's); taking token shapes out of
// what comes back is a second line, not the first. The sign-in folder is bound whole and writable because Claude Code
// locks and rewrites its sign-in there when it refreshes it, as it does outside a sandbox: two sessions on one account
// refresh under Claude Code's own locks. A name Claude Code adds to that folder that the box did not hide is said in
// ghost's log when the box ends, so that the list here can follow Claude Code.

import { spawn } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { createClaudeChild, picture, programIdentity, userContent } from "../../claude/src/child.js"
import { claudeModel } from "../../jobs/src/registry.js"
import { automaticMounts, BOX, boxArgs, keptOut, PORT, signInExposed } from "./index.js"
import { hostList, startOutside } from "./outside.js"

// Where Claude Code 2.1.353 goes with a claude.ai sign-in: the API, and its sign-in host for a refresh. Recorded
// through a proxy that answered nothing; anything else is refused, and said outside.
export const CLAUDE_HOSTS = ["api.anthropic.com:443", "platform.claude.com:443"]
// Of a sign-in folder, what the Claude box sees as it is: the sign-in file, and the locks Claude Code takes on it.
const SIGN_IN_FILE = ".credentials.json"
const LOCKS = new Set([".oauth_refresh.lock", ".storage-write.lock", ".credentials.json.lock"])
// Folders Claude Code writes into as it runs: given to it empty, so nothing of it lands in your folder.
const SCRATCH = ["debug", "telemetry", "sessions", "projects", "plans", "plugins", "backups", "shell-snapshots", "todos", "file-history", "statsig", "ide", "cache", "agents", "commands", "skills", "hooks", "output-styles"]
// Files of yours Claude Code keeps there, hidden even when they are not there yet (an empty file in their place).
const HIDDEN_FILES = ["history.jsonl", "settings.json", "settings.local.json", "CLAUDE.md", "keybindings.json"]
// What a sign-in folder made for the sandbox may hold: the sign-in, its locks, Claude Code's settings file and its
// backups, and what the Claude box leaves where it hides things (empty). packages/claude sandboxFolderWhy.
export const SANDBOX_FOLDER = { signIn: SIGN_IN_FILE, locks: [...LOCKS], scratch: SCRATCH, hidden: HIDDEN_FILES }
const IN_BOX = { signIn: "/run/claude-sign-in", child: "/run/ghost-cc", work: `${BOX.home}/work`, inside: `${BOX.ghost}/packages/box/src/inside.mjs`, bridge: `${BOX.ghost}/packages/claude/src/bridge.mjs` }
const TOKEN = /sk-ant-(?:oat|ort|api|sid|admin)\d{2}-[A-Za-z0-9_-]{20,}/g
// The end of a text that may be the start of a token, held back until the text goes on.
const TOKEN_START = /(?:s|sk|sk-|sk-a|sk-an|sk-ant|sk-ant-[A-Za-z0-9_-]*)$/
const TOKEN_KEYS = /^(access_?token|refresh_?token|id_?token|api_?key|authorization)$/i
// Limits of the relay: lines from the session box before and after "start", lines waiting, how long a start may take,
// and how long a Claude box may live (a tool call may wait for a person, so a long time).
// Bytes: of one line before and after "start", and of all lines waiting; a turn must hear from Claude Code in turnMs.
const LIMITS = { before: 1 << 20, line: 32 << 20, waiting: 64, waitingBytes: 48 << 20, startMs: 120_000, turnMs: 15 * 60_000, lifeMs: 24 * 3600_000 }

// Anything shaped like a Claude sign-in token, and the value of any key that names one, taken out; keys too.
export function scrub(value) {
  if (typeof value === "string") return value.replace(TOKEN, "[removed]")
  if (Array.isArray(value)) return value.map(scrub)
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [scrub(key), TOKEN_KEYS.test(key) && typeof item === "string" ? "[removed]" : scrub(item)]))
  return value
}

// Streamed text, scrubbed across its pieces: a piece's end that may be the start of a token waits for the next.
// { push(key, text) -> text to send now, flush(key) -> what was held }
export function streamScrubber() {
  const held = new Map()
  const inputs = new Map()
  return {
    json(key, piece) {
      const sofar = (inputs.get(key) ?? "") + piece
      inputs.set(key, sofar.length > 4 << 20 ? "\u0000too long" : sofar)
    },
    jsonDone(key) {
      const whole = inputs.get(key)
      inputs.delete(key)
      if (whole === undefined) return ""
      try {
        return JSON.stringify(scrub(JSON.parse(whole)))
      } catch {
        return "{}"
      }
    },
    push(key, text) {
      const all = (held.get(key) ?? "") + text
      const tail = TOKEN_START.exec(all)
      const keep = tail && tail[0].length <= 400 ? tail[0] : ""
      held.set(key, keep)
      return scrub(all.slice(0, all.length - keep.length))
    },
    flush(key) {
      const rest = held.get(key) ?? ""
      held.delete(key)
      return scrub(rest)
    },
  }
}

// The first bytes of a file, read as such.
function headOf(file) {
  let fd
  try {
    fd = fs.openSync(file, "r")
    const buffer = Buffer.alloc(4096)
    return buffer.subarray(0, fs.readSync(fd, buffer, 0, 4096, 0)).toString("latin1")
  } catch {
    return ""
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
}
const regularProgram = (file) => {
  try {
    const stat = fs.statSync(file)
    return stat.isFile() && (stat.mode & 0o111) !== 0
  } catch {
    return false
  }
}

// The `claude` program and what the Claude box needs to run it: { command, files, binds }. Only Claude Code's own
// files: each program file (a script that starts another, `exec /opt/claude-code/bin/claude "$@"`, brings that one, a
// few steps deep), and only for the npm package @anthropic-ai/claude-code the folder it was installed in; never your home or a folder above it, nor one that holds keys or sign-ins. A
// program in such a place is refused. `files`: every program file, for the identity the session is held to.
// extra: more [what, folders] kept out, as keptOut takes (your Claude plan folders and the sandbox's own, ghost.json).
export function claudeProgram(file, { home = os.homedir(), env = process.env, extra = [] } = {}) {
  const command = fs.realpathSync(file)
  const realHome = (() => {
    try {
      return fs.realpathSync(home)
    } catch {
      return home
    }
  })()
  const system = (at) => ["/usr/", "/bin/", "/sbin/", "/lib/", "/lib64/"].some((top) => at.startsWith(top))
  const above = (a, b) => a === b || b.startsWith(`${a}/`)
  const overlaps = (a, b) => above(a, b) || above(b, a)
  const kept = keptOut({ home, env, extra }).flatMap(([, folders]) => folders)
  const refused = (at) => above(at, realHome) || kept.some((one) => overlaps(at, one))
  const installOf = (binary) => {
    const folder = path.basename(path.dirname(binary)) === "bin" ? path.dirname(path.dirname(binary)) : path.dirname(binary)
    // Only the npm package needs its folder (its program is a script beside its own files); any other install is
    // the program file alone.
    const install = /\/node_modules\/@anthropic-ai\/claude-code$/.test(folder) && fs.existsSync(path.join(folder, "package.json"))
    return install && !refused(folder) ? folder : null
  }
  const binds = []
  const files = []
  const bring = (binary) => {
    files.push(binary)
    if (refused(binary)) throw new Error(`Claude Code at ${binary} is in a folder the sandbox keeps out`)
    if (system(binary)) return
    const what = installOf(binary) ?? binary
    if (!binds.some(([, at]) => at === what || binary.startsWith(`${at}/`))) binds.push(["--ro-bind", what, what])
  }
  const follow = (binary, depth) => {
    if (files.includes(binary) || depth > 3 || !regularProgram(binary)) return
    bring(binary)
    const head = headOf(binary)
    if (!head.startsWith("#!")) return
    // Only a line that is an exec of an absolute path, not a comment.
    for (const [, target] of head.matchAll(/^\s*exec\s+["']?(\/[^\s"']+)/gm)) {
      let real
      try {
        real = fs.realpathSync(target)
      } catch {
        continue
      }
      follow(real, depth + 1)
      // The script starts it by the name it wrote (often a link, as npm makes): that name is there in the box too,
      // as the program itself.
      // Only a plain, whole name (no "..", ".", doubled or trailing "/"), and never over the box's own places.
      const canonical = path.posix.normalize(target) === target && !target.endsWith("/") && !/(^|\/)\.\.?(\/|$)/.test(target)
      const boxOwn = !canonical || ["/run", "/tmp", BOX.ghost, BOX.node, BOX.host, BOX.home, "/etc", "/proc", "/dev"].some((own) => target === own || target.startsWith(`${own}/`))
      if (target !== real && files.includes(real) && !system(target) && !refused(target) && !boxOwn && !binds.some(([, , at]) => at === target)) binds.push(["--ro-bind", real, target])
    }
  }
  if (!regularProgram(command)) throw new Error(`${command} is not a program`)
  follow(command, 0)
  return { command, files, binds }
}

// The identity a session's Claude Code is held to: every file of the program as it is on disk.
export const programChain = (program) => program.files.map((file) => programIdentity(file)).join("\n")

// The sign-in folder in the Claude box: all of it bound (Claude Code locks and rewrites its sign-in there), with each
// thing in it but the sign-in file and its locks hidden, its settings file (.claude.json: your projects, servers and
// such) given as an empty one of the box's own, and the folders it writes into given empty.
export function signInBinds(folder, { settings }) {
  const sign = path.join(folder, SIGN_IN_FILE)
  const stat = fs.lstatSync(sign, { throwIfNoEntry: false })
  if (!stat?.isFile()) throw new Error(`there is no sign-in file in ${folder}`)
  const binds = [["--bind", folder, IN_BOX.signIn]]
  const names = new Set([...fs.readdirSync(folder), ...SCRATCH, ...HIDDEN_FILES, ".claude.json"])
  for (const name of [...names].sort()) {
    const entry = fs.lstatSync(path.join(folder, name), { throwIfNoEntry: false })
    // A lock is seen only as what it is, a plain file; anything else by that name is hidden like the rest.
    if (name === SIGN_IN_FILE || (LOCKS.has(name) && (!entry || entry.isFile()))) continue
    const at = path.posix.join(IN_BOX.signIn, name)
    if (name === ".claude.json") {
      binds.push(["--bind", settings, at])
      continue
    }
    binds.push(entry ? (entry.isDirectory() ? ["--tmpfs", at] : ["--ro-bind", "/dev/null", at]) : HIDDEN_FILES.includes(name) ? ["--ro-bind", "/dev/null", at] : ["--tmpfs", at])
  }
  return binds
}

// Of an environment, only Claude Code's own switches: none of yours.
const ownSwitches = (env) => Object.fromEntries(Object.entries(env).filter(([name]) => /^(CLAUDE_CODE_|DISABLE_|ENABLE_TOOL_SEARCH$|MCP_TOOL_TIMEOUT$|MAX_MCP_OUTPUT_TOKENS$)/.test(name)))

// The one way a Claude box is made, for a session and for the check: { command, args, env }.
function claudeBoxRun({ bwrap, conf, program, way, binds, env, args, ghost, node, info = false }) {
  const own = [["--ro-bind", node, `${BOX.node}/node`], ["--ro-bind", path.join(ghost, "packages/box/src/inside.mjs"), IN_BOX.inside], ["--ro-bind", path.join(ghost, "packages/claude/src/bridge.mjs"), IN_BOX.bridge]]
  return {
    command: bwrap,
    // A session's box (`info`): bubblewrap says on descriptor 3 the pid of the box's own first process (its
    // "child-pid"), so a stop can end the whole box, not only bubblewrap (packages/claude child.js), which opens it.
    ...(info ? { infoFd: 3 } : {}),
    args: [...(info ? ["--info-fd", "3"] : []), ...boxArgs({ conf, network: way, binds: [...own, ...program.binds, ...binds], env: { ...ownSwitches(env), PATH: `${BOX.node}:/usr/local/bin:/usr/bin:/bin`, HOME: BOX.home, CLAUDE_CONFIG_DIR: IN_BOX.signIn, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_AUTOUPDATER: "1", ...env.box } }), "--chdir", IN_BOX.work, "--", `${BOX.node}/node`, IN_BOX.inside, BOX.way, String(PORT), "here", program.command, ...args],
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
  }
}

// The box createClaudeChild starts the program in (its `box` option), for one session on one sign-in folder.
// recheck: () => why or null, asked again right before the sign-in folder is bound (the folder still the one checked).
export function claudeBox({ bwrap = "bwrap", conf, program, folder, way, settings, ghost, node = fs.realpathSync(process.execPath), recheck = () => null }) {
  return {
    paths: () => ({ dir: IN_BOX.child, node: `${BOX.node}/node`, bridge: IN_BOX.bridge }),
    command: ({ args, env, dir }) => {
      const why = recheck()
      if (why) throw new Error(`the sandbox's sign-in folder changed: ${why}`)
      return claudeBoxRun({ bwrap, conf, program, way, ghost, node, args, info: true, binds: [["--bind", dir, IN_BOX.child], ...signInBinds(folder, { settings }), ["--dir", BOX.home], ["--dir", IN_BOX.work]], env: { ...env, box: { HTTPS_PROXY: `http://127.0.0.1:${PORT}`, HTTP_PROXY: `http://127.0.0.1:${PORT}` } } })
    },
  }
}

// The check of packages/claude (textOnly) in the Claude box, as a session's would be: made the same way
// (claudeBoxRun), with the check's own folders in the places of a session's (a made-up sign-in, none of yours) and
// its stand-in model service where the box's network leads. For claudeStatus's `box` option: (file) -> box.
export function checkBox({ bwrap = "bwrap", conf, ghost, node = fs.realpathSync(process.execPath), extra = [] }) {
  return (file) => {
    // The program as it is checked: its files' identity goes with the result (`chain`), for the relay to hold to.
    const program = claudeProgram(file, { extra })
    return Object.assign(boxFor(program), { chain: programChain(program), run: (args, options) => askInBox(program, args, options) })
  }
  // One question to the program (its version, `auth status`) in a Claude box: with no sign-in, or with `folder` alone,
  // as a session would have it; no network but the box's own way out, which answers nothing. -> { code, stdout }
  async function askInBox(program, args, { folder = null, timeoutMs = 10_000 } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-claude-ask-"))
    const way = path.join(dir, "net")
    for (const sub of ["net", "config", "child"]) fs.mkdirSync(path.join(dir, sub), { mode: 0o700 })
    const settings = path.join(dir, "settings.json")
    fs.writeFileSync(settings, "{}\n", { mode: 0o600 })
    const nothing = http.createServer((request, response) => (request.url === "/hold" ? response.writeHead(200).flushHeaders() : (response.writeHead(403), response.end())))
    try {
      await new Promise((resolve, reject) => (nothing.once("error", reject), nothing.listen(path.join(way, "s"), resolve)))
      const binds = [["--bind", path.join(dir, "child"), IN_BOX.child], ...(folder ? signInBinds(folder, { settings }) : [["--bind", path.join(dir, "config"), IN_BOX.signIn]]), ["--dir", BOX.home], ["--dir", IN_BOX.work]]
      const run = claudeBoxRun({ bwrap, conf, program, way, ghost, node, args, binds, env: { box: {} } })
      return await new Promise((resolve) => {
        let stdout = ""
        const child = spawn(run.command, run.args, { env: run.env, stdio: ["ignore", "pipe", "ignore"] })
        const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs)
        child.stdout.setEncoding("utf8")
        child.stdout.on("data", (chunk) => (stdout = (stdout + chunk).slice(0, 1 << 20)))
        child.on("error", () => (clearTimeout(timer), resolve({ code: 127, stdout })))
        child.on("close", (code) => (clearTimeout(timer), resolve({ code: code ?? 1, stdout })))
      })
    } finally {
      nothing.closeAllConnections?.()
      nothing.close()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
  function boxFor(program) {
    return ({ dir }) => {
      const way = path.join(dir, "net")
      fs.mkdirSync(way, { mode: 0o700 })
      return {
      listen: path.join(way, "s"),
      baseUrl: `http://127.0.0.1:${PORT}`,
      places: { home: BOX.home, work: IN_BOX.work, config: IN_BOX.signIn, settings: IN_BOX.child },
      start: ({ args, env }) => claudeBoxRun({ bwrap, conf, program, way, ghost, node, args, binds: [["--bind", dir, IN_BOX.child], ["--bind", path.join(dir, "config"), IN_BOX.signIn], ["--bind", path.join(dir, "home"), BOX.home], ["--bind", path.join(dir, "work"), IN_BOX.work]], env: { ...env, box: { ANTHROPIC_BASE_URL: env.ANTHROPIC_BASE_URL, ANTHROPIC_API_KEY: env.ANTHROPIC_API_KEY } } }),
    }
    }
  }
}

// What the session box may send, checked. Each returns the value to use or throws.
// A refusal the session box may be told as it is; any other error is told only as "could not".
class Refusal extends Error {}
const fail = (why) => {
  throw new Refusal(why)
}
const depthOf = (value, depth = 0) => (depth > 32 ? depth : value && typeof value === "object" ? Math.max(depth, ...Object.values(value).map((item) => depthOf(item, depth + 1))) : depth)
function toolsOf(tools) {
  if (!Array.isArray(tools) || tools.length > 200) fail("tools: a list of at most 200")
  return tools.map((tool) => {
    if (typeof tool?.name !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(tool.name)) fail("a tool's name")
    const description = typeof tool.description === "string" ? tool.description.slice(0, 20_000) : ""
    const inputSchema = tool.inputSchema ?? { type: "object" }
    if (!inputSchema || typeof inputSchema !== "object" || Array.isArray(inputSchema) || inputSchema.type !== "object") fail("a tool's input schema is an object schema")
    if (JSON.stringify(inputSchema).length > 64_000 || depthOf(inputSchema) > 24) fail("a tool's input schema is too big")
    return { name: tool.name, description, inputSchema }
  })
}
function resultOf(content) {
  if (!Array.isArray(content) || content.length > 100) fail("a tool result: a list of blocks")
  return content.map((block) => {
    if (block?.type === "text" && typeof block.text === "string") return { type: "text", text: block.text }
    if (block?.type === "image" && picture(block.mimeType, block.data)) return { type: "image", data: block.data, mimeType: block.mimeType }
    return fail("a tool result carries text and pictures only")
  })
}

// What goes back to the session box: rebuilt from the fields the adapter reads (hear(), streamed(), whole(),
// finished() in adapters/opencode/lib/claude.js), short and scrubbed.
const word = (value, most = 200) => (typeof value === "string" ? scrub(value).slice(0, most) : undefined)
const USAGE = ["input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"]
const counts = (usage) => (usage && typeof usage === "object" ? Object.fromEntries(USAGE.filter((name) => typeof usage[name] === "number").map((name) => [name, usage[name]])) : undefined)
const callId = (id) => (Number.isInteger(id) || (typeof id === "string" && /^[A-Za-z0-9_.:-]{1,120}$/.test(id)) ? id : null)
function blockOut(block) {
  if (block?.type === "text") return { type: "text", text: scrub(String(block.text ?? "")) }
  if (block?.type === "thinking") return { type: "thinking", thinking: scrub(String(block.thinking ?? "")) }
  if (block?.type === "tool_use") return { type: "tool_use", id: word(block.id), name: word(block.name), input: scrub(block.input ?? {}) }
  return { type: word(block?.type, 40) }
}
export function messageOut(message, stream) {
  const parent = message.parent_tool_use_id ? word(message.parent_tool_use_id) : null
  if (message.type === "system") return { type: "system", subtype: word(message.subtype, 40), model: word(message.model), fallback_model: word(message.fallback_model), apiKeySource: word(message.apiKeySource, 40) }
  if (message.type === "rate_limit_event") return { type: "rate_limit_event", rate_limit_info: { status: word(message.rate_limit_info?.status, 40), resetsAt: typeof message.rate_limit_info?.resetsAt === "number" ? message.rate_limit_info.resetsAt : undefined } }
  if (message.type === "assistant") {
    const inner = message.message ?? {}
    return { type: "assistant", parent_tool_use_id: parent, error: word(message.error, 80), message: { id: word(inner.id), model: word(inner.model), usage: counts(inner.usage), content: Array.isArray(inner.content) ? inner.content.slice(0, 500).map(blockOut) : [] } }
  }
  if (message.type === "result") return { type: "result", subtype: word(message.subtype, 40), is_error: message.is_error === true, result: word(message.result, 20_000), errors: Array.isArray(message.errors) ? message.errors.slice(0, 20).map((one) => word(one, 2000)) : undefined, usage: counts(message.usage) }
  if (message.type === "stream_event") {
    const event = message.event ?? {}
    const index = Number.isInteger(event.index) ? event.index : undefined
    const out = { type: word(event.type, 40), index, usage: counts(event.usage) }
    if (event.message) out.message = { id: word(event.message.id), model: word(event.message.model), usage: counts(event.message.usage) }
    if (event.content_block) out.content_block = blockOut(event.content_block)
    if (event.delta) {
      const delta = event.delta
      const key = `${index}`
      out.delta = { type: word(delta.type, 40), stop_reason: word(delta.stop_reason, 40) }
      if (typeof delta.text === "string") out.delta.text = stream.push(key, delta.text)
      if (typeof delta.thinking === "string") out.delta.thinking = stream.push(`${key}:thinking`, delta.thinking)
      // A tool's input is held until its block ends, then read as JSON, scrubbed as such, and sent once.
      if (typeof delta.partial_json === "string") {
        stream.json(key, delta.partial_json)
        out.delta.partial_json = ""
      }
    }
    // A block's end sends what its last piece held back, as one more piece before it.
    if (event.type === "content_block_stop") {
      const rest = { text: stream.flush(`${index}`), thinking: stream.flush(`${index}:thinking`), partial_json: stream.jsonDone(`${index}`) }
      const before = Object.entries(rest).filter(([, text]) => text).map(([kind, text]) => ({ type: "stream_event", parent_tool_use_id: parent, event: { type: "content_block_delta", index, delta: { type: { text: "text_delta", thinking: "thinking_delta", partial_json: "input_json_delta" }[kind], [kind]: text } } }))
      return [...before, { type: "stream_event", parent_tool_use_id: parent, event: out }]
    }
    return { type: "stream_event", parent_tool_use_id: parent, event: out }
  }
  return null
}

// The relay, outside: one Claude box per connection from the session box. claude: { file, identity, folders }, as
// claudeStatus found them (folders: each sign-in's folder, your usual one first). At most `most` connections and
// Claude boxes at once, and `perMinute` started in a minute: each starts Claude Code on your sign-in. `hosts`: where
// the Claude boxes may go (CLAUDE_HOSTS; a check of the relay itself gives none). Returns { close }.
export async function startClaudeRelay({ file, claude, conf, ghost, bwrap = "bwrap", note = () => {}, makeChild = createClaudeChild, most = 3, perMinute = 6, hosts = CLAUDE_HOSTS, limits = LIMITS, now = Date.now }) {
  const program = claudeProgram(claude.file, { extra: claude.kept ?? [] })
  // Held to the program as the check in the Claude box found it (claude.chain, from claudeStatus with checkBox):
  // every file of it. A status without it was not checked there, and is not used.
  const chain = programChain(program)
  if (typeof claude.chain !== "string") throw new Error("Claude Code was not checked in the Claude box")
  if (claude.chain !== chain) throw new Error("Claude Code changed since ghost checked it")
  // No Claude sign-in folder of yours is in what a Claude box gets from the computer, or in the program's files.
  const exposed = signInExposed([...claude.folders, ...(claude.kept ?? []).flatMap(([, folders]) => folders)], [...automaticMounts(), ...program.binds.map((bind) => bind[1])])
  if (exposed) throw new Error(`a Claude sign-in folder (${exposed}) is in what a Claude box would get`)
  // The program's files never bring a sign-in folder with them.
  const near = (a, b) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`)
  if (program.binds.some(([, at]) => claude.folders.some((folder) => near(at, fs.realpathSync(folder))))) throw new Error("Claude Code is installed in or above a sign-in folder; the sandbox does not use it")
  // No host at all is none, not any (hostList takes an empty list for "no list").
  const allowed = hosts.length ? hostList(hosts) : [{ name: "invalid.", port: 1 }]
  const live = new Set()
  const running = new Set()
  const starts = []
  const turnedAway = new Set()
  const server = net.createServer((socket) => {
    if (live.size >= most) {
      turnedAway.add(socket)
      socket.on("error", () => socket.destroy())
      socket.on("close", () => turnedAway.delete(socket))
      socket.end(`${JSON.stringify({ ev: "refused", why: `this session has ${most} Claude Code connections already` })}\n`)
      return setTimeout(() => socket.destroy(), 1000).unref()
    }
    live.add(socket)
    const state = { child: null, network: null, folder: null, before: null, settings: null, ended: false }
    let heard = false
    let held = ""
    let waiting = 0
    let waitingBytes = 0
    let queue = Promise.resolve()
    // A turn under way must hear from Claude Code in time; waiting for a tool's answer or for the next message is not
    // a turn under way.
    let turn = null
    let turnActive = false
    const laterSays = []
    let laterBytes = 0
    const turnOn = () => {
      clearTimeout(turn)
      turn = setTimeout(() => (open.size ? null : end("Claude Code stopped answering")), limits.turnMs)
      turn.unref()
    }
    const turnOff = () => clearTimeout(turn)
    const open = new Set()
    const offered = new Set()
    const stream = streamScrubber()
    // What Claude Code says waits while the session box can't take more.
    const send = (value) => {
      if (socket.destroyed) return
      if (!socket.write(`${JSON.stringify(value)}\n`)) state.child?.pause()
    }
    socket.on("drain", () => state.child?.resume())
    const life = setTimeout(() => end("lived its longest"), limits.lifeMs)
    life.unref()
    // A connection that never starts, or a program that says nothing once started, gives its place back.
    const idle = setTimeout(() => !state.child && end("no start in time"), limits.startMs)
    idle.unref()
    const end = (why = null) => {
      if (state.ended) return
      state.ended = true
      clearTimeout(life)
      clearTimeout(idle)
      turnOff()
      if (why) send({ ev: "refused", why })
      state.child?.stop()
      state.network?.close()
      if (state.network) fs.rmSync(state.network.dir, { recursive: true, force: true })
      // A program not yet ended keeps its place until it has (its exit frees it); one never started frees it now,
      // and one being made frees it when it has been made and stopped (start()).
      if (!state.child && !state.making) running.delete(socket)
      live.delete(socket)
      socket.destroy()
      // Anything Claude Code made in the sign-in folder that the box did not hide is said, so the list can follow.
      if (state.folder && state.before) {
        try {
          const added = fs.readdirSync(state.folder).filter((name) => !state.before.has(name) && name !== SIGN_IN_FILE && !LOCKS.has(name) && !SCRATCH.includes(name) && !HIDDEN_FILES.includes(name) && name !== ".claude.json")
          if (added.length) note(`Claude Code made ${added.join(", ")} in ${state.folder}, which the Claude box did not hide`)
        } catch {}
      }
    }
    socket.setEncoding("utf8")
    socket.on("error", () => end())
    socket.on("close", () => end())
    socket.on("data", (chunk) => {
      held += chunk
      if (Buffer.byteLength(held) > (state.child ? limits.line : limits.before)) return end("a message too long")
      let at
      while ((at = held.indexOf("\n")) >= 0) {
        const line = held.slice(0, at)
        held = held.slice(at + 1)
        // One at a time, in order: a message after "start" waits for the box to be made. Not too many waiting, nor
        // too many bytes: past half of either, the session box is not read until they have gone.
        const size = Buffer.byteLength(line)
        if (++waiting > limits.waiting || (waitingBytes += size) + laterBytes > limits.waitingBytes) return end("too much waiting")
        if (waiting > limits.waiting / 2 || waitingBytes > limits.waitingBytes / 2) socket.pause()
        queue = queue
          .then(() => (state.ended ? undefined : hear(line, size)))
          .catch((error) => {
            if (!(error instanceof Refusal)) note(`the Claude box could not go on: ${scrub(String(error?.message ?? error)).slice(0, 300)}`)
            end(error instanceof Refusal ? error.message.slice(0, 200) : "the Claude box could not go on")
          })
          .finally(() => {
            waiting--
            waitingBytes -= size
            if (waiting <= limits.waiting / 2 && waitingBytes <= limits.waitingBytes / 2 && !state.ended) socket.resume()
          })
      }
    })
    async function hear(line, lineSize = 0) {
      let ask
      try {
        ask = JSON.parse(line)
      } catch {
        return fail("not a message")
      }
      if (ask?.op === "start") return start(ask)
      if (!state.child) fail("not started")
      if (ask?.op === "say") {
        let content
        try {
          content = userContent(ask.content)
        } catch (error) {
          fail(error.message)
        }
        // A message starts a turn. One sent while a turn is under way waits for its result, and starts the next.
        if (turnActive) {
          // Counted with what waits to be read: until it goes to Claude Code, it is waiting.
          const size = Buffer.byteLength(JSON.stringify(content))
          // This line's bytes move from what waits to be read to what waits for a turn: counted once.
          if (laterSays.length >= 16 || waitingBytes - lineSize + laterBytes + size > limits.waitingBytes) fail("too many messages waiting for Claude Code")
          laterSays.push({ content, size })
          laterBytes += size
          return
        }
        turnActive = true
        turnOn()
        return state.child.say(content)
      }
      if (ask?.op === "answer") {
        if (!open.has(ask.id)) fail("no call is waiting with that id")
        const content = resultOf(ask.content)
        open.delete(ask.id)
        // Waiting for a tool's answer did not count; the turn goes on from here.
        if (turnActive) turnOn()
        return state.child.answer(ask.id, content, ask.isError === true)
      }
      if (ask?.op === "offer") {
        const tools = toolsOf(ask.tools)
        offered.clear()
        for (const tool of tools) offered.add(tool.name)
        return state.child.offer(tools)
      }
      if (ask?.op === "stop") return end()
      return fail("not a message the relay takes")
    }
    async function start(ask) {
      if (state.child || state.network) fail("started already")
      if (!claudeModel(ask.model)) fail("that model is not run on Claude Code")
      if (!Number.isInteger(ask.account) || ask.account < 0 || ask.account >= claude.folders.length) fail("no such sign-in")
      if (typeof ask.system !== "string" || ask.system.length > 1_000_000) fail("the instructions")
      const tools = toolsOf(ask.tools)
      for (const tool of tools) offered.add(tool.name)
      if (running.size >= most) fail(`this session has ${most} Claude Code programs running already`)
      while (starts.length && now() - starts[0] > 60_000) starts.shift()
      if (starts.length >= perMinute) fail(`this session started ${perMinute} Claude Code programs in a minute already`)
      if (programChain(claudeProgram(claude.file, { extra: claude.kept ?? [] })) !== chain) fail("Claude Code changed since ghost checked it: start the session again")
      // The sign-in folder too, as it was checked: the same folder, still one made for the sandbox alone.
      const folderWhy = claude.recheck?.()
      if (folderWhy) {
        note(`the Claude box was not started: ${folderWhy}`)
        fail("the sandbox's Claude sign-in folder changed since ghost checked it: start the session again")
      }
      starts.push(now())
      running.add(socket)
      const deadline = setTimeout(() => end("Claude Code did not start in time"), limits.startMs)
      try {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-claude-net-"))
        state.network = { dir, close: () => {} }
        const network = await startOutside({ file: path.join(dir, "s"), routes: {}, hosts: allowed, note: (why) => note(`the Claude box: ${why}`) })
        // Each await may find the session gone: what came late is let go at once.
        if (state.ended) return network.close()
        state.network = { dir, close: () => network.close() }
        state.folder = claude.folders[ask.account]
        state.before = new Set(fs.readdirSync(state.folder))
        state.settings = path.join(dir, "settings.json")
        fs.writeFileSync(state.settings, "{}\n", { mode: 0o600 })
        const box = claudeBox({ bwrap, conf, program, folder: state.folder, way: dir, settings: state.settings, ghost, recheck: () => claude.recheck?.() ?? null })
        state.making = true
        const child = await makeChild({
          file: claude.file,
          identity: claude.identity,
          model: ask.model,
          system: ask.system,
          tools,
          env: {},
          box,
          on: (event) => {
            if (event.type === "message") {
              const kind = event.message?.type
              // Started is when it says it is (its init message); a turn goes on with what it says of it, and ends
              // with its result.
              if (kind === "system" && event.message.subtype === "init") heard = true
              if (kind === "result") {
                turnActive = false
                turnOff()
                if (laterSays.length) {
                  const next = laterSays.shift()
                  laterBytes -= next.size
                  turnActive = true
                  turnOn()
                  state.child.say(next.content)
                }
              }
              else if (turnActive && (kind === "stream_event" || kind === "assistant")) turnOn()
              const out = event.message && typeof event.message === "object" ? messageOut(event.message, stream) : null
              for (const message of [out].flat()) if (message) send({ ev: "message", message })
              return
            }
            if (event.type === "call") {
              if (!offered.has(event.name)) return end("Claude Code called a tool it was not offered")
              if (callId(event.id) === null || (typeof event.id === "string" && scrub(event.id) !== event.id)) return end("Claude Code called a tool with a strange id")
              open.add(event.id)
              return send({ ev: "call", id: event.id, name: event.name, input: scrub(event.input ?? {}), toolUse: word(event.toolUse) ?? null })
            }
            // Why it ended is said outside; the session box is told it ended.
            if (event.type === "exit") {
              // Its place is free when it has ended, not before. What it said on stderr is for ghost's log only,
              // and only that it ended: a cut piece of it could hold part of a token.
              running.delete(socket)
              if (event.leftover) note("a Claude box was let go 2 s after bubblewrap ended, without Claude Code seen to end: it may still be running")
              if (event.code) note(`Claude Code in a Claude box ended with ${event.code ?? event.signal}`)
              send({ ev: "exit", code: Number.isInteger(event.code) ? event.code : null, signal: word(event.signal, 20) ?? null, stderr: "" })
              return end()
            }
          },
        })
        state.making = false
        if (state.ended) {
          // Made after the session went: stopped, and its place is freed when it has ended (or now, if it never ran).
          state.child = child
          child.stop()
          if (!child.alive?.()) running.delete(socket)
          return
        }
        state.child = child
        send({ ev: "started" })
        // Started is when it speaks: one that says nothing in time is ended.
        const quiet = setTimeout(() => !heard && end("Claude Code did not start in time"), limits.startMs)
        quiet.unref()
      } catch (error) {
        // A start that failed frees its place.
        state.making = false
        if (!state.child) running.delete(socket)
        throw error
      } finally {
        clearTimeout(deadline)
      }
    }
  })
  await new Promise((resolve, reject) => (server.once("error", reject), server.listen(file, resolve)))
  return {
    close: () => {
      for (const socket of [...live, ...turnedAway]) socket.destroy()
      server.close()
    },
  }
}

// Inside the session box: a startChild for the adapter that asks the relay. Same shape as createClaudeChild's.
export function claudeClient(file) {
  return async ({ model, system, tools, on, account = 0 }) => {
    const socket = net.connect(file)
    let closed = false
    let held = ""
    const send = (value) => !socket.destroyed && socket.write(`${JSON.stringify(value)}\n`)
    const started = new Promise((resolve, reject) => {
      socket.setEncoding("utf8")
      socket.on("error", (error) => reject(error))
      socket.on("data", (chunk) => {
        held += chunk
        let at
        while ((at = held.indexOf("\n")) >= 0) {
          let event
          try {
            event = JSON.parse(held.slice(0, at))
          } catch {
            event = null
          }
          held = held.slice(at + 1)
          if (event?.ev === "started") resolve()
          else if (event?.ev === "refused") reject(new Error(`the Claude box refused: ${event.why}`))
          else if (event?.ev === "message") on({ type: "message", message: event.message })
          else if (event?.ev === "call") on({ type: "call", id: event.id, name: event.name, input: event.input, toolUse: event.toolUse })
          else if (event?.ev === "exit") (closed = true), on({ type: "exit", code: event.code, signal: event.signal, stderr: event.stderr })
        }
      })
      socket.on("close", () => {
        if (!closed) (closed = true), on({ type: "exit", code: 1, signal: null, stderr: "the Claude box closed" })
        reject(new Error("the Claude box closed"))
      })
    })
    send({ op: "start", model, system, tools, account })
    await started
    return {
      pid: null,
      alive: () => !closed,
      say: (content) => send({ op: "say", content }),
      answer: (id, content, isError = false) => send({ op: "answer", id, content, isError }),
      offer: (next) => send({ op: "offer", tools: next }),
      stop: () => (send({ op: "stop" }), socket.end()),
    }
  }
}
