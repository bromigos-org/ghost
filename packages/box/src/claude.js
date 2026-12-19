// Your own Claude Code (the CC: rungs) for `ghost --sandbox`. Claude Code runs outside the session's box, in a box of
// its own (the Claude box), so that its sign-in never enters the session's box and ghost never reads it:
//
//   session box: OpenCode and the adapter (adapters/opencode/lib/claude.js) with claudeClient() as its way to start
//     a program: it sends what a turn is made of (text, pictures, the tools, the model, which of your sign-ins) over
//     a Unix socket, and gets back Claude Code's messages and tool calls. Tools still run here, under its rules.
//   outside: startClaudeRelay() checks each of those and builds every line Claude Code reads itself (createClaudeChild
//     in packages/claude, with the same rules as without the sandbox). Nothing the session box sends reaches Claude
//     Code as it was sent: no control request, no settings, no MCP server, no hook. What comes back is read, only the
//     kinds of message the adapter uses pass, and anything shaped like a Claude sign-in token is taken out.
//   Claude box: the `claude` program, read-only; the one sign-in folder of the account the session is on, of which
//     only the sign-in files are seen (the rest is hidden); an empty home and work folder; ghost's MCP bridge, which
//     leads to the relay; and a network that reaches only Anthropic's API and sign-in hosts (CLAUDE_HOSTS), through a
//     proxy of ghost's. The same hardening as the session box (boxArgs). One Claude box per session.
//
// Two sessions on the same account refresh its sign-in as two Claude Code programs outside a sandbox would, under
// Claude Code's own locks in that folder.

import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { createClaudeChild } from "../../claude/src/child.js"
import { claudeModel } from "../../jobs/src/registry.js"
import { BOX, boxArgs, keptOut, PORT } from "./index.js"
import { hostList, startOutside } from "./outside.js"

// Where Claude Code 2.1.353 goes with a claude.ai sign-in: the API, and its sign-in host for a refresh. Recorded
// through a proxy that answered nothing; anything else is refused, and said outside.
export const CLAUDE_HOSTS = ["api.anthropic.com:443", "platform.claude.com:443"]
// What Claude Code needs of a sign-in folder; every other thing in it is hidden in the Claude box.
const SIGN_IN_FILES = new Set([".credentials.json", ".claude.json"])
// Folders Claude Code writes into as it runs: given to it empty, so nothing of it lands in your folder.
const SCRATCH = ["debug", "telemetry", "sessions", "projects", "plans", "plugins", "backups", "shell-snapshots", "todos", "file-history", "statsig", "ide"]
const IN_BOX = { signIn: "/run/claude-sign-in", child: "/run/ghost-cc", work: "/home/ghost/work" }
// The kinds of Claude Code's message the adapter reads (adapters/opencode/lib/claude.js hear()); nothing else passes.
const PASSED = new Set(["system", "rate_limit_event", "stream_event", "assistant", "result"])
const TOKEN = /sk-ant-(?:oat|ort|api|sid|admin)\d{2}-[A-Za-z0-9_-]{20,}/g
const TOKEN_KEYS = /^(access_?token|refresh_?token|id_?token|api_?key|authorization)$/i
const MOST_LINE = 48 << 20

// Anything shaped like a Claude sign-in token, and the value of any key that names one, taken out.
export function scrub(value) {
  if (typeof value === "string") return value.replace(TOKEN, "[removed]")
  if (Array.isArray(value)) return value.map(scrub)
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, TOKEN_KEYS.test(key) && typeof item === "string" ? "[removed]" : scrub(item)]))
  return value
}

// The `claude` program and what the Claude box needs to run it: { command, binds }. Only Claude Code's own files: the
// program file, and the folder it was installed in when that is an install of Claude Code's (/opt/claude-code,
// .../node_modules/@anthropic-ai/claude-code, ~/.local/share/claude/versions), never your home, a folder above it, or
// one that holds keys or sign-ins. A script that starts another program (`exec /opt/claude-code/bin/claude "$@"`) brings that one the same way.
export function claudeProgram(file, { home = os.homedir(), env = process.env } = {}) {
  const command = fs.realpathSync(file)
  const realHome = (() => {
    try {
      return fs.realpathSync(home)
    } catch {
      return home
    }
  })()
  const system = (at) => ["/usr/", "/bin/", "/sbin/", "/lib/", "/lib64/"].some((top) => at.startsWith(top))
  const overlaps = (a, b) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`)
  const kept = keptOut({ home, env }).flatMap(([, folders]) => folders)
  const installOf = (binary) => {
    const folder = path.basename(path.dirname(binary)) === "bin" ? path.dirname(path.dirname(binary)) : path.dirname(binary)
    // An install of Claude Code's own: a folder named for it under /opt or /usr/local, its npm package, or its own
    // installer's versions folder.
    const install = (/^\/(opt|usr\/local)\/[^/]*claude[^/]*$/i.test(folder) || /\/node_modules\/@anthropic-ai\/claude-code$/.test(folder) || /\/\.local\/share\/claude\/versions$/.test(folder))
    const own = install && !overlaps(folder, realHome) && !kept.some((one) => overlaps(folder, one))
    return own ? folder : binary
  }
  const binds = []
  const bring = (binary) => {
    if (system(binary)) return
    const what = installOf(binary)
    if (!binds.some(([, at]) => at === what)) binds.push(["--ro-bind", what, what])
  }
  // A script that starts another, which may be a script too: three steps at most.
  const seen = new Set()
  const follow = (binary, depth) => {
    if (seen.has(binary) || depth > 3) return
    seen.add(binary)
    bring(binary)
    let head = ""
    try {
      head = fs.readFileSync(binary, { encoding: "latin1" }).slice(0, 4096)
    } catch {}
    if (!head.startsWith("#!")) return
    for (const [, target] of head.matchAll(/\bexec\s+["']?(\/[^\s"']+)/g)) {
      try {
        follow(fs.realpathSync(target), depth + 1)
      } catch {}
    }
  }
  follow(command, 0)
  return { command, binds }
}

// The sign-in folder in the Claude box: all of it bound (Claude Code locks and rewrites its files there), with each
// thing in it but the sign-in files hidden, and the folders it writes into given empty.
export function signInBinds(folder) {
  const binds = [["--bind", folder, IN_BOX.signIn]]
  const names = new Set([...fs.readdirSync(folder), ...SCRATCH])
  for (const name of [...names].sort()) {
    if (SIGN_IN_FILES.has(name) || /\.lock$/.test(name)) continue
    let stat = null
    try {
      stat = fs.lstatSync(path.join(folder, name))
    } catch {}
    if (!stat || stat.isDirectory()) binds.push(["--tmpfs", path.posix.join(IN_BOX.signIn, name)])
    else binds.push(["--ro-bind", "/dev/null", path.posix.join(IN_BOX.signIn, name)])
  }
  return binds
}

// The box createClaudeChild starts the program in (its `box` option), for one session on one sign-in folder.
export function claudeBox({ bwrap = "bwrap", conf, program, folder, way, node = path.dirname(process.execPath), ghost }) {
  return {
    paths: () => ({ dir: IN_BOX.child, node: `${BOX.node}/node`, bridge: `${BOX.ghost}/packages/claude/src/bridge.mjs` }),
    command: ({ args, env, dir }) => {
      // Of the environment, only Claude Code's own switches: none of yours.
      const own = ownSwitches(env)
      const boxEnv = { ...own, HOME: BOX.home, CLAUDE_CONFIG_DIR: IN_BOX.signIn, HTTPS_PROXY: `http://127.0.0.1:${PORT}`, HTTP_PROXY: `http://127.0.0.1:${PORT}`, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_AUTOUPDATER: "1" }
      const binds = [["--ro-bind", node, BOX.node], ["--ro-bind", ghost, BOX.ghost], ["--bind", dir, IN_BOX.child], ...program.binds, ...signInBinds(folder), ["--dir", BOX.home], ["--dir", IN_BOX.work]]
      return {
        command: bwrap,
        args: [...boxArgs({ conf, network: way, binds, env: boxEnv }), "--chdir", IN_BOX.work, "--", `${BOX.node}/node`, `${BOX.ghost}/packages/box/src/inside.mjs`, BOX.way, String(PORT), "here", program.command, ...args],
        env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
      }
    },
  }
}

// What only Claude Code's own switches are, of an environment: none of yours.
const ownSwitches = (env) => Object.fromEntries(Object.entries(env).filter(([name]) => /^(CLAUDE_CODE_|DISABLE_|ENABLE_TOOL_SEARCH$|MCP_TOOL_TIMEOUT$|MAX_MCP_OUTPUT_TOKENS$)/.test(name)))

// The check of packages/claude (textOnly) in the Claude box, as a session's would be: the same box, binds and
// switches, with the check's own folders in the places of a session's (a made-up sign-in, no sign-in of yours) and its
// stand-in model service where the box's network leads. For claudeStatus's `box` option: (file) -> box.
export function checkBox({ bwrap = "bwrap", conf, ghost, node = path.dirname(process.execPath) }) {
  return (file) => ({ dir, env }) => {
    const program = claudeProgram(file)
    const way = path.join(dir, "net")
    fs.mkdirSync(way, { mode: 0o700 })
    return {
      listen: path.join(way, "s"),
      baseUrl: `http://127.0.0.1:${PORT}`,
      places: { home: BOX.home, work: IN_BOX.work, config: IN_BOX.signIn, settings: IN_BOX.child },
      start: ({ args, env: given }) => {
        const boxEnv = { ...ownSwitches(given), HOME: BOX.home, CLAUDE_CONFIG_DIR: IN_BOX.signIn, ANTHROPIC_BASE_URL: given.ANTHROPIC_BASE_URL, ANTHROPIC_API_KEY: given.ANTHROPIC_API_KEY, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_AUTOUPDATER: "1" }
        const binds = [["--ro-bind", node, BOX.node], ["--ro-bind", ghost, BOX.ghost], ["--bind", dir, IN_BOX.child], ...program.binds, ["--bind", path.join(dir, "config"), IN_BOX.signIn], ["--bind", path.join(dir, "home"), BOX.home], ["--bind", path.join(dir, "work"), IN_BOX.work]]
        return { command: bwrap, args: [...boxArgs({ conf, network: way, binds, env: boxEnv }), "--chdir", IN_BOX.work, "--", `${BOX.node}/node`, `${BOX.ghost}/packages/box/src/inside.mjs`, BOX.way, String(PORT), "here", program.command, ...args], env: { PATH: process.env.PATH ?? "/usr/bin:/bin" } }
      },
    }
  }
}

// What the session box may send, checked. Each returns the value to use or throws.
const fail = (why) => {
  throw new Error(why)
}
function toolsOf(tools) {
  if (!Array.isArray(tools) || tools.length > 200) fail("tools: a list of at most 200")
  return tools.map((tool) => {
    if (typeof tool?.name !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(tool.name)) fail("a tool's name")
    const description = typeof tool.description === "string" ? tool.description.slice(0, 20_000) : ""
    const inputSchema = tool.inputSchema && typeof tool.inputSchema === "object" && !Array.isArray(tool.inputSchema) ? tool.inputSchema : { type: "object" }
    if (JSON.stringify(inputSchema).length > 64_000) fail("a tool's input schema is too long")
    return { name: tool.name, description, inputSchema }
  })
}
function resultOf(content) {
  if (!Array.isArray(content) || content.length > 100) fail("a tool result: a list of blocks")
  return content.map((block) => {
    if (block?.type === "text" && typeof block.text === "string") return { type: "text", text: block.text }
    if (block?.type === "image" && typeof block.data === "string" && typeof block.mimeType === "string" && /^image\/[a-z0-9.+-]{1,40}$/.test(block.mimeType)) return { type: "image", data: block.data, mimeType: block.mimeType }
    return fail("a tool result carries text and pictures only")
  })
}

// The relay, outside: one Claude box per connection from the session box. claude: { file, identity, folders }, as
// claudeStatus found them (folders: each sign-in's folder, your usual one first). Returns { close }.
export async function startClaudeRelay({ file, claude, conf, ghost, bwrap = "bwrap", note = () => {}, makeChild = createClaudeChild }) {
  const program = claudeProgram(claude.file)
  const live = new Set()
  const server = net.createServer((socket) => {
    let child = null
    let network = null
    let held = ""
    let queue = Promise.resolve()
    const send = (value) => !socket.destroyed && socket.write(`${JSON.stringify(value)}\n`)
    const end = () => {
      child?.stop()
      network?.close()
      if (network) fs.rmSync(network.dir, { recursive: true, force: true })
      live.delete(socket)
      socket.destroy()
    }
    live.add(socket)
    socket.setEncoding("utf8")
    socket.on("error", end)
    socket.on("close", end)
    socket.on("data", (chunk) => {
      held += chunk
      if (held.length > MOST_LINE) return send({ ev: "refused", why: "a message too long" }), end()
      let at
      while ((at = held.indexOf("\n")) >= 0) {
        const line = held.slice(0, at)
        held = held.slice(at + 1)
        // One at a time, in order: a message after "start" waits for the box to be made.
        queue = queue.then(() => (socket.destroyed ? undefined : hear(line))).catch((error) => (send({ ev: "refused", why: String(error?.message ?? error).slice(0, 200) }), end()))
      }
    })
    async function hear(line) {
      let ask
      try {
        ask = JSON.parse(line)
      } catch {
        return fail("not a message")
      }
      if (ask?.op === "start") {
        if (child) fail("started already")
        const model = claudeModel(ask.model)
        if (!model) fail("that model is not run on Claude Code")
        if (!Number.isInteger(ask.account) || ask.account < 0 || ask.account >= claude.folders.length) fail("no such sign-in")
        if (typeof ask.system !== "string" || ask.system.length > 1_000_000) fail("the instructions")
        const tools = toolsOf(ask.tools)
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-claude-net-"))
        network = await startOutside({ file: path.join(dir, "s"), routes: {}, hosts: hostList(CLAUDE_HOSTS), note: (why) => note(`the Claude box: ${why}`) })
        network.dir = dir
        const box = claudeBox({ bwrap, conf, program, folder: claude.folders[ask.account], way: dir, ghost })
        child = await makeChild({
          file: claude.file,
          identity: claude.identity,
          model: ask.model,
          system: ask.system,
          tools,
          env: {},
          box,
          on: (event) => {
            if (event.type === "message") return PASSED.has(event.message?.type) && send({ ev: "message", message: scrub(event.message) })
            if (event.type === "call") return send({ ev: "call", id: event.id, name: event.name, input: scrub(event.input), toolUse: event.toolUse })
            if (event.type === "exit") return send({ ev: "exit", code: event.code, signal: event.signal, stderr: scrub(String(event.stderr ?? "")).slice(-4000) }), end()
          },
        })
        return send({ ev: "started" })
      }
      if (!child) fail("not started")
      if (ask?.op === "say") return child.say(ask.content)
      if (ask?.op === "answer") {
        if (!(Number.isInteger(ask.id) || (typeof ask.id === "string" && ask.id.length < 200))) fail("a call's id")
        return child.answer(ask.id, resultOf(ask.content), ask.isError === true)
      }
      if (ask?.op === "offer") return child.offer(toolsOf(ask.tools))
      if (ask?.op === "stop") return end()
      return fail("not a message the relay takes")
    }
  })
  await new Promise((resolve, reject) => (server.once("error", reject), server.listen(file, resolve)))
  return {
    close: () => {
      for (const socket of live) socket.destroy()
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
