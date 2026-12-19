// Claude Code for `ghost --sandbox` (src/claude.js): the Claude box, the relay outside, and the client in the
// session box. With stand-in programs only: the fake claude of packages/claude, and a probe that says what it sees.
import assert from "node:assert/strict"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { programIdentity } from "../../claude/src/child.js"
import { CLAUDE_HOSTS, claudeClient, claudeProgram, scrub, signInBinds, startClaudeRelay } from "../src/claude.js"
import { whyNot, writeConf } from "../src/index.js"
import { hostAllowed, hostList } from "../src/outside.js"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..")
const temp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-cc-box-"))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}
function boxHere() {
  if (process.platform !== "linux") return false
  const conf = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-box-"))
  try {
    writeConf(conf)
    return !whyNot({ conf })
  } finally {
    fs.rmSync(conf, { recursive: true, force: true })
  }
}
const canBox = boxHere()
const TOKEN = "sk-ant-oat01-MADEUPMADEUPMADEUPMADEUPMADEUP"

test("tokens shaped like a Claude sign-in, and the values of keys that name one, are taken out of what comes back", () => {
  assert.deepEqual(scrub({ text: `here ${TOKEN} and sk-ant-ort01-${"x".repeat(24)}`, accessToken: "anything", deep: [{ refresh_token: "r", api_key: "k", other: "kept" }], n: 3 }), { text: "here [removed] and [removed]", accessToken: "[removed]", deep: [{ refresh_token: "[removed]", api_key: "[removed]", other: "kept" }], n: 3 })
  assert.equal(scrub("sk-ant-oat01-short"), "sk-ant-oat01-short", "only whole token shapes")
})

test("the Claude box reaches only Anthropic's API and sign-in hosts", () => {
  const list = hostList(CLAUDE_HOSTS)
  assert.ok(hostAllowed(list, "api.anthropic.com", 443))
  assert.ok(hostAllowed(list, "platform.claude.com", 443))
  for (const [host, port] of [["api.anthropic.com", 80], ["claude.ai", 443], ["example.com", 443], ["evil.api.anthropic.com", 443], ["api.anthropic.com.evil.example", 443]]) assert.ok(!hostAllowed(list, host, port), `${host}:${port}`)
})

test("the program: a script that starts another brings that one's folder; a sign-in folder shows only its sign-in files", (t) => {
  const dir = temp(t)
  const install = path.join(dir, "lib", "node_modules", "@anthropic-ai", "claude-code", "bin")
  fs.mkdirSync(install, { recursive: true })
  fs.writeFileSync(path.join(install, "claude"), "binary", { mode: 0o755 })
  const script = path.join(dir, "wrapper", "claude")
  fs.mkdirSync(path.dirname(script))
  fs.writeFileSync(script, `#!/bin/sh\nexport DISABLE_UPDATES=1\nexec ${path.join(install, "claude")} "$@"\n`, { mode: 0o755 })
  // The script alone (its folder is not Claude Code's), and the folder Claude Code was installed in.
  assert.deepEqual(claudeProgram(script, { home: path.join(dir, "home") }), { command: script, binds: [["--ro-bind", script, script], ["--ro-bind", path.join(dir, "lib", "node_modules", "@anthropic-ai", "claude-code"), path.join(dir, "lib", "node_modules", "@anthropic-ai", "claude-code")]] })
  // A folder only named like it is not an install: the file alone.
  const named = path.join(dir, "my-claude-things")
  fs.mkdirSync(named)
  fs.writeFileSync(path.join(named, "claude"), "binary", { mode: 0o755 })
  assert.deepEqual(claudeProgram(path.join(named, "claude"), { home: path.join(dir, "home") }).binds, [["--ro-bind", path.join(named, "claude"), path.join(named, "claude")]])
  // Never a folder that is your home, holds it, or holds keys: then the file alone.
  const inHome = path.join(dir, "home", "claude", "bin")
  fs.mkdirSync(inHome, { recursive: true })
  fs.writeFileSync(path.join(inHome, "claude"), "binary", { mode: 0o755 })
  assert.deepEqual(claudeProgram(path.join(inHome, "claude"), { home: path.join(dir, "home", "claude") }).binds, [["--ro-bind", path.join(inHome, "claude"), path.join(inHome, "claude")]])
  const keys = path.join(dir, "home", ".config", "claude-tools")
  fs.mkdirSync(keys, { recursive: true })
  fs.writeFileSync(path.join(keys, "claude"), "binary", { mode: 0o755 })
  assert.deepEqual(claudeProgram(path.join(keys, "claude"), { home: path.join(dir, "home") }).binds, [["--ro-bind", path.join(keys, "claude"), path.join(keys, "claude")]])
  const folder = path.join(dir, "sign-in")
  fs.mkdirSync(path.join(folder, "projects"), { recursive: true })
  for (const name of [".credentials.json", ".claude.json", "history.jsonl", "settings.json", ".oauth_refresh.lock"]) fs.writeFileSync(path.join(folder, name), "x")
  const binds = signInBinds(folder)
  assert.deepEqual(binds[0], ["--bind", folder, "/run/claude-sign-in"])
  const hidden = binds.slice(1).map((bind) => bind.at(-1).split("/").pop())
  for (const name of ["history.jsonl", "settings.json", "projects", "debug", "sessions"]) assert.ok(hidden.includes(name), name)
  for (const name of [".credentials.json", ".claude.json", ".oauth_refresh.lock"]) assert.ok(!hidden.includes(name), name)
})

// A person's computer for the relay: a home with things of theirs, one sign-in folder, a stand-in program.
function computer(t, program) {
  const dir = temp(t)
  const at = (...parts) => path.join(dir, ...parts)
  for (const sub of ["conf", "home/.ssh", "sign-in/projects", "bin"]) fs.mkdirSync(at(sub), { recursive: true })
  writeConf(at("conf"))
  fs.writeFileSync(at("home", ".ssh", "id_test"), "PERSONS-OWN-KEY")
  fs.writeFileSync(at("sign-in", ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: TOKEN, refreshToken: "sk-ant-ort01-MADEUPMADEUPMADEUPMADEUPMADEUP", expiresAt: Date.now() + 3_600_000 } }))
  fs.writeFileSync(at("sign-in", "history.jsonl"), "PERSONS-OTHER-WORK")
  fs.writeFileSync(at("sign-in", "projects", "p.jsonl"), "PERSONS-OTHER-WORK")
  const file = at("bin", "claude")
  fs.writeFileSync(file, program, { mode: 0o755 })
  return { dir, at, claude: { file, identity: programIdentity(file), folders: [at("sign-in")] } }
}

async function relayFor(t, pc) {
  const socket = pc.at("relay")
  const relay = await startClaudeRelay({ file: socket, claude: pc.claude, conf: pc.at("conf"), ghost: ROOT })
  t.after(() => relay.close())
  return socket
}

function session(socket, { model = "haiku-4.5", account = 0, tools = [{ name: "shell", description: "Run a command.", inputSchema: { type: "object", properties: { command: { type: "string" } } } }] } = {}) {
  const events = []
  const waitFor = async (check, ms = 30_000) => {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 50))) {
      const found = events.find(check)
      if (found) return found
    }
    throw new Error(`waited for nothing: ${JSON.stringify(events.slice(-5)).slice(0, 600)}`)
  }
  const start = () => claudeClient(socket)({ model, system: "You help.", tools, account, on: (event) => events.push(event) })
  return { events, waitFor, start }
}

test("a CC: turn in the Claude box: messages, a tool call answered from the session box, and the end", { skip: !canBox && "no bubblewrap box here" }, async (t) => {
  // The fake claude, run by the box's own node: it calls the session's tool over the bridge, then says the result.
  const pc = computer(t, `#!/bin/sh\nexec /opt/node/node /opt/ghost/packages/claude/test/fake-claude.mjs "$@"\n`)
  const socket = await relayFor(t, pc)
  const one = session(socket)
  const child = await one.start()
  child.say([{ type: "text", text: `FAKE:${JSON.stringify([{ call: [{ name: "shell", input: { command: "ls" } }] }, { text: "SAW $1" }])}` }])
  const call = await one.waitFor((event) => event.type === "call")
  assert.equal(call.name, "shell")
  assert.deepEqual(call.input, { command: "ls" })
  child.answer(call.id, [{ type: "text", text: "a.txt" }])
  await one.waitFor((event) => event.type === "message" && event.message.type === "result")
  const said = one.events.filter((event) => event.type === "message" && event.message.type === "assistant").flatMap((event) => event.message.message.content).filter((block) => block.type === "text").map((block) => block.text).join("")
  assert.match(said, /SAW a\.txt/)
  child.stop()
})

test("in the Claude box the program sees its sign-in files and nothing else of yours, and reaches no other host", { skip: !canBox && "no bubblewrap box here" }, async (t) => {
  // A probe in place of claude: it reports what it can see, and prints a token shape, which must not come back.
  const probe = `
    const fs = require("node:fs"), http = require("node:http")
    const tryRead = (file) => { try { return fs.readFileSync(file, "utf8") } catch { return null } }
    const list = (dir) => { try { return fs.readdirSync(dir) } catch { return null } }
    const report = { env: Object.keys(process.env).sort(), home: list(process.env.HOME), signIn: list(process.env.CLAUDE_CONFIG_DIR), credentials: tryRead(process.env.CLAUDE_CONFIG_DIR + "/.credentials.json") !== null, history: tryRead(process.env.CLAUDE_CONFIG_DIR + "/history.jsonl"), projects: list(process.env.CLAUDE_CONFIG_DIR + "/projects"), personsKey: tryRead(${JSON.stringify("PERSONS_HOME")} + "/.ssh/id_test"), cwd: process.cwd() }
    const proxy = new URL(process.env.HTTPS_PROXY)
    const connect = (target) => new Promise((resolve) => { const ask = http.request({ host: proxy.hostname, port: proxy.port, method: "CONNECT", path: target }); ask.on("connect", (answer, socket) => (socket.destroy(), resolve(answer.statusCode))); ask.on("error", () => resolve("error")); ask.end() })
    Promise.all([connect("example.com:443"), connect("127.0.0.1:22")]).then(([web, local]) => {
      report.example = web; report.local = local
      const say = (message) => process.stdout.write(JSON.stringify(message) + "\\n")
      say({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "REPORT " + JSON.stringify(report) + " ${TOKEN}" }] } })
      say({ type: "control_request", request: { subtype: "anything" } })
      say({ type: "result", subtype: "success", result: "done", accessToken: "leak" })
      process.exit(0)
    })`
  const pc = computer(t, "")
  // The program file alone comes into the box: the probe is it.
  fs.writeFileSync(pc.claude.file, `#!/opt/node/node\n${probe.replace("PERSONS_HOME", pc.at("home"))}`)
  pc.claude.identity = programIdentity(pc.claude.file)
  const socket = await relayFor(t, pc)
  const one = session(socket)
  await one.start()
  await one.waitFor((event) => event.type === "exit")
  const messages = one.events.filter((event) => event.type === "message").map((event) => event.message)
  assert.deepEqual(messages.map((message) => message.type), ["assistant", "result"], "a control request does not pass")
  const text = messages[0].message.content[0].text
  assert.ok(!text.includes(TOKEN) && text.endsWith("[removed]"), "a token shape is taken out")
  assert.equal(messages[1].accessToken, "[removed]")
  const report = JSON.parse(text.slice("REPORT ".length, text.lastIndexOf(" ")))
  assert.equal(report.credentials, true, "the sign-in file is there for the program")
  assert.ok(!report.history && Array.isArray(report.projects) && !report.projects.length, "the rest of the sign-in folder is hidden")
  assert.equal(report.personsKey, null, "nothing else of yours")
  assert.deepEqual(report.home, ["work"], "an empty home, with the empty work folder")
  assert.equal(report.cwd, "/home/ghost/work")
  assert.deepEqual([report.example, report.local], [403, 403], "no host but Anthropic's")
  for (const name of report.env) assert.match(name, /^(CLAUDE_CODE_|DISABLE_|ENABLE_TOOL_SEARCH$|MCP_TOOL_TIMEOUT$|MAX_MCP_OUTPUT_TOKENS$|HOME$|PATH$|LANG$|GIT_CONFIG_|CLAUDE_CONFIG_DIR$|HTTPS?_PROXY$|PWD$|SHLVL$|_$)/, name)
})

test("the relay builds what Claude Code reads: a raw line, a control request, another sign-in or a tool result as a message are refused", { skip: !canBox && "no bubblewrap box here" }, async (t) => {
  const pc = computer(t, `#!/bin/sh\nexec /opt/node/node /opt/ghost/packages/claude/test/fake-claude.mjs "$@"\n`)
  const socket = await relayFor(t, pc)
  const raw = (lines) => new Promise((resolve) => {
    const said = []
    const client = net.connect(socket, () => client.write(lines.map((line) => `${line}\n`).join("")))
    client.setEncoding("utf8")
    client.on("data", (chunk) => said.push(chunk))
    client.on("close", () => resolve(said.join("")))
    client.on("error", () => resolve(said.join("")))
    setTimeout(() => client.destroy(), 20_000)
  })
  const start = JSON.stringify({ op: "start", model: "haiku-4.5", system: "s", tools: [], account: 0 })
  assert.match(await raw([JSON.stringify({ type: "user", message: { role: "user", content: "hi" } })]), /"refused".*not started/)
  assert.match(await raw([JSON.stringify({ type: "control_request", request: { subtype: "initialize", hooks: {} } })]), /"refused"/)
  assert.match(await raw([JSON.stringify({ op: "start", model: "haiku-4.5", system: "s", tools: [], account: 1 })]), /no such sign-in/)
  assert.match(await raw([JSON.stringify({ op: "start", model: "fable-5", system: "s", tools: [], account: 0 })]), /not run on Claude Code/)
  assert.match(await raw([start, JSON.stringify({ type: "control_request", request: { subtype: "set_permission_mode" } })]), /"started".*"refused".*not a message the relay takes/s)
  assert.match(await raw([start, JSON.stringify({ op: "say", content: [{ type: "tool_result", tool_use_id: "x", content: "y" }] })]), /"refused".*text and pictures only/s)
  assert.match(await raw([start, JSON.stringify({ op: "answer", id: 1, content: [{ type: "resource", resource: { uri: "file:///etc/passwd" } }] })]), /"refused".*text and pictures only/s)
  assert.match(await raw([JSON.stringify({ op: "start", model: "haiku-4.5", system: "s", tools: [{ name: "bad name!" }], account: 0 })]), /a tool's name/)
})

test("the check that Claude Code keeps a message to text runs in the Claude box too, and fails closed there", { skip: !canBox && "no bubblewrap box here" }, async (t) => {
  const { textOnly } = await import("../../claude/src/index.js")
  const { checkBox } = await import("../src/claude.js")
  const dir = temp(t)
  writeConf(dir)
  const box = checkBox({ conf: dir, ghost: ROOT })
  const program = (name, vars) => {
    const file = path.join(dir, name)
    fs.writeFileSync(file, `#!/bin/sh\n${vars} exec /opt/node/node /opt/ghost/packages/claude/test/fake-claude.mjs "$@"\n`, { mode: 0o755 })
    return file
  }
  const keeps = program("keeps", "")
  assert.equal((await textOnly(keeps, "2.1.350", { box: box(keeps) })).ok, true)
  const opens = program("opens", "FAKE_CLAUDE_EXPANDS=1")
  const refused = await textOnly(opens, "2.1.350", { box: box(opens) })
  assert.equal(refused.opened, true, refused.why)
  assert.match(refused.why, /absolute, home, relative, quoted, folder/)
  const silent = program("silent", "FAKE_CLAUDE_ASKS_NOTHING=1")
  assert.deepEqual([(await textOnly(silent, "2.1.350", { box: box(silent) })).ok], [false])
})
