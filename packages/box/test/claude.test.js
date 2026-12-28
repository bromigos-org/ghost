// Claude Code for `ghost --sandbox` (src/claude.js): the Claude box, the relay outside, and the client in the
// session box. With stand-in programs only: the fake claude of packages/claude, and a probe that says what it sees.
import assert from "node:assert/strict"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { createClaudeChild, programIdentity } from "../../claude/src/child.js"
import { CLAUDE_HOSTS, claudeClient, claudeProgram, messageOut, programChain, scrub, signInBinds, startClaudeRelay, streamScrubber } from "../src/claude.js"
import { BOX, whyNot, writeConf } from "../src/index.js"
import { hostAllowed, hostList } from "../src/outside.js"
import { requireSealed } from "../../../test/sealed.js"

// It starts and signals processes: only in CI or a pid namespace of its own.
requireSealed(import.meta.url)

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..")
// In a private namespace (sealed tests) this is the session's own /tmp; elsewhere the machine's.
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
// The fake claude as one program file run by the box's node, with `vars` set in it.
const FAKE = fs.readFileSync(path.join(ROOT, "packages/claude/test/fake-claude.mjs"), "utf8").replace(/^#!.*\n/, "")
const fakeProgram = (vars = {}) => `#!/opt/node/node\n${Object.entries(vars).map(([name, value]) => `process.env.${name} = ${JSON.stringify(value)}\n`).join("")}${FAKE}`
// Made-up tokens, put together so that they are not written whole here.
const shaped = (kind) => ["sk", "ant", `${kind}01`, "MADEUPMADEUPMADEUPMADEUPMADEUP"].join("-")
const TOKEN = shaped("oat")

test("tokens shaped like a Claude sign-in, and the values of keys that name one, are taken out of what comes back", () => {
  assert.deepEqual(scrub({ text: `here ${TOKEN} and sk-ant-ort01-${"x".repeat(24)}`, accessToken: "anything", deep: [{ refresh_token: "r", api_key: "k", other: "kept" }], n: 3 }), { text: "here [removed] and [removed]", accessToken: "[removed]", deep: [{ refresh_token: "[removed]", api_key: "[removed]", other: "kept" }], n: 3 })
  assert.equal(scrub("sk-ant-oat01-short"), "sk-ant-oat01-short", "only whole token shapes")
})

test("a token split across streamed pieces is taken out too; what goes back is rebuilt from the fields the adapter reads", () => {
  const token = "sk-ant-oat01-" + "A".repeat(40)
  for (const cut of [1, 2, 3, 7, 12, 13, 20, 30]) {
    const stream = streamScrubber()
    const text = `before ${token} after`
    const parts = [text.slice(0, 7 + cut), text.slice(7 + cut, 7 + cut + 9), text.slice(7 + cut + 9)]
    const out = parts.map((part) => stream.push("0", part)).join("") + stream.flush("0")
    assert.equal(out, "before [removed] after", `cut at ${cut}`)
  }
  const stream = streamScrubber()
  const pieces = [
    messageOut({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "key: sk-ant-o" } } }, stream),
    messageOut({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "at01-" + "B".repeat(30) } } }, stream),
    messageOut({ type: "stream_event", event: { type: "content_block_stop", index: 0 } }, stream),
  ].flat()
  const said = pieces.map((one) => one.event.delta?.text ?? "").join("")
  assert.equal(said, "key: [removed]")
  assert.equal(pieces.at(-1).event.type, "content_block_stop")
  // Only the fields the adapter reads, and nothing it doesn't.
  assert.deepEqual(messageOut({ type: "result", subtype: "success", is_error: false, result: "done", usage: { input_tokens: 3, note: "x" }, permission_denials: ["/work/x/.ssh"], session_id: "s" }), { type: "result", subtype: "success", is_error: false, result: "done", errors: undefined, usage: { input_tokens: 3 } })
  assert.deepEqual(messageOut({ type: "system", subtype: "init", model: "claude-haiku-4-5", apiKeySource: "none", cwd: `${BOX.home}/work`, tools: ["x"], mcp_servers: [{ name: "ghost" }] }), { type: "system", subtype: "init", model: "claude-haiku-4-5", fallback_model: undefined, apiKeySource: "none" })
  assert.equal(messageOut({ type: "control_request", request: {} }), null)
})

test("the Claude box reaches only Anthropic's API and sign-in hosts", () => {
  const list = hostList(CLAUDE_HOSTS)
  assert.ok(hostAllowed(list, "api.anthropic.com", 443))
  assert.ok(hostAllowed(list, "platform.claude.com", 443))
  for (const [host, port] of [["api.anthropic.com", 80], ["claude.ai", 443], ["example.com", 443], ["evil.api.anthropic.com", 443], ["api.anthropic.com.evil.example", 443]]) assert.ok(!hostAllowed(list, host, port), `${host}:${port}`)
})

// The Claude box is Linux only (bubblewrap): its paths are Linux paths.
const linuxOnly = { skip: process.platform !== "linux" && "the Claude box is Linux only" }

test("the program: a script that starts another brings that one's folder; a sign-in folder shows only its sign-in files", linuxOnly, (t) => {
  const dir = temp(t)
  const install = path.join(dir, "lib", "node_modules", "@anthropic-ai", "claude-code", "bin")
  fs.mkdirSync(install, { recursive: true })
  fs.writeFileSync(path.join(install, "claude"), "binary", { mode: 0o755 })
  fs.writeFileSync(path.join(install, "..", "package.json"), "{}")
  const script = path.join(dir, "wrapper", "claude")
  fs.mkdirSync(path.dirname(script))
  fs.writeFileSync(script, `#!/bin/sh\nexport DISABLE_UPDATES=1\nexec ${path.join(install, "claude")} "$@"\n`, { mode: 0o755 })
  // The script alone (its folder is not Claude Code's), and the folder Claude Code was installed in.
  const found = claudeProgram(script, { home: path.join(dir, "home") })
  assert.deepEqual(found.files, [script, path.join(install, "claude")], "both program files, for the identity")
  assert.deepEqual({ command: found.command, binds: found.binds }, { command: script, binds: [["--ro-bind", script, script], ["--ro-bind", path.join(dir, "lib", "node_modules", "@anthropic-ai", "claude-code"), path.join(dir, "lib", "node_modules", "@anthropic-ai", "claude-code")]] })
  // A folder only named like it is not an install: the file alone.
  const named = path.join(dir, "my-claude-things")
  fs.mkdirSync(named)
  fs.writeFileSync(path.join(named, "claude"), "binary", { mode: 0o755 })
  assert.deepEqual(claudeProgram(path.join(named, "claude"), { home: path.join(dir, "home") }).binds, [["--ro-bind", path.join(named, "claude"), path.join(named, "claude")]])
  // A script that starts a link to the program (as npm's bin/claude is): the link's name is the program in the box.
  // The link is in the system's /tmp, one of the box's own places, even where that is not os.tmpdir() (TMPDIR).
  const inTmp = fs.mkdtempSync("/tmp/ghost-cc-box-")
  t.after(() => fs.rmSync(inTmp, { recursive: true, force: true }))
  const link = path.join(inTmp, "claude")
  fs.symlinkSync(path.join(install, "claude"), link)
  const viaLink = path.join(dir, "wrapper", "via-link")
  fs.writeFileSync(viaLink, `#!/bin/sh\nexec '${link}' "$@"\n`, { mode: 0o755 })
  // That name is in /tmp: it is not laid over the box's own places.
  assert.ok(!claudeProgram(viaLink, { home: path.join(dir, "home") }).binds.some(([, , at]) => at === link))
  // Elsewhere it is.
  const outside = fs.mkdtempSync(path.join(ROOT, ".claude-link-test-"))
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }))
  const linkOut = path.join(outside, "claude")
  fs.symlinkSync(path.join(install, "claude"), linkOut)
  fs.writeFileSync(viaLink, `#!/bin/sh\nexec '${linkOut}' "$@"\n`, { mode: 0o755 })
  assert.deepEqual(claudeProgram(viaLink, { home: path.join(dir, "home") }).binds.at(-1), ["--ro-bind", path.join(install, "claude"), linkOut])
  // A name that is not plain (with ".." or ".") is not bound; nor a program in one of your Claude plan folders.
  // The spelling as the script has it, not tidied up: with "." and with "..".
  for (const spelled of [`${outside}/./claude`, `${outside}/../${path.basename(outside)}/claude`, `${outside}//claude`]) {
    fs.writeFileSync(viaLink, `#!/bin/sh\nexec '${spelled}' "$@"\n`, { mode: 0o755 })
    assert.ok(!claudeProgram(viaLink, { home: path.join(dir, "home") }).binds.some(([, , at]) => at === spelled), spelled)
  }
  assert.throws(() => claudeProgram(path.join(install, "claude"), { home: path.join(dir, "home"), extra: [["your Claude Code sign-ins", [path.join(dir, "lib")]]] }), /keeps out/)
  // Never a folder that is your home, holds it, or holds keys: then the file alone.
  const inHome = path.join(dir, "home", "claude", "bin")
  fs.mkdirSync(inHome, { recursive: true })
  fs.writeFileSync(path.join(inHome, "claude"), "binary", { mode: 0o755 })
  assert.deepEqual(claudeProgram(path.join(inHome, "claude"), { home: path.join(dir, "home", "claude") }).binds, [["--ro-bind", path.join(inHome, "claude"), path.join(inHome, "claude")]])
  const keys = path.join(dir, "home", ".config", "claude-tools")
  fs.mkdirSync(keys, { recursive: true })
  fs.writeFileSync(path.join(keys, "claude"), "binary", { mode: 0o755 })
  assert.throws(() => claudeProgram(path.join(keys, "claude"), { home: path.join(dir, "home") }), /a folder the sandbox keeps out/)
  const folder = path.join(dir, "sign-in")
  fs.mkdirSync(path.join(folder, "projects"), { recursive: true })
  for (const name of [".credentials.json", ".claude.json", "history.jsonl", "settings.json", ".oauth_refresh.lock"]) fs.writeFileSync(path.join(folder, name), "x")
  const binds = signInBinds(folder, { settings: path.join(dir, "empty.json") })
  assert.deepEqual(binds[0], ["--bind", folder, "/run/claude-sign-in"])
  const hidden = binds.slice(1).map((bind) => bind.at(-1).split("/").pop())
  for (const name of ["history.jsonl", "settings.json", "projects", "debug", "sessions", ".claude.json"]) assert.ok(hidden.includes(name), name)
  for (const name of [".credentials.json", ".oauth_refresh.lock"]) assert.ok(!hidden.includes(name), name)
  assert.deepEqual(binds.find((bind) => bind.at(-1).endsWith("/.claude.json")), ["--bind", path.join(dir, "empty.json"), "/run/claude-sign-in/.claude.json"], "its settings file is an empty one of the box's own")
  assert.throws(() => signInBinds(path.join(dir, "wrapper"), { settings: "x" }), /no sign-in file/)
})

// A person's computer for the relay: a home with things of theirs, one sign-in folder, a stand-in program.
function computer(t, program) {
  const dir = temp(t)
  const at = (...parts) => path.join(dir, ...parts)
  for (const sub of ["conf", "home/.ssh", "sign-in/projects", "bin"]) fs.mkdirSync(at(sub), { recursive: true })
  writeConf(at("conf"))
  fs.writeFileSync(at("home", ".ssh", "id_test"), "PERSONS-OWN-KEY")
  fs.writeFileSync(at("sign-in", ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: TOKEN, refreshToken: shaped("ort"), expiresAt: Date.now() + 3_600_000 } }))
  fs.writeFileSync(at("sign-in", "history.jsonl"), "PERSONS-OTHER-WORK")
  fs.writeFileSync(at("sign-in", "projects", "p.jsonl"), "PERSONS-OTHER-WORK")
  const file = at("bin", "claude")
  fs.writeFileSync(file, program, { mode: 0o755 })
  return { dir, at, claude: { file, identity: programIdentity(file), chain: programChain(claudeProgram(file)), folders: [at("sign-in")] } }
}

async function relayFor(t, pc, more = {}) {
  const socket = pc.at("relay")
  const relay = await startClaudeRelay({ file: socket, claude: pc.claude, conf: pc.at("conf"), ghost: ROOT, ...more })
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
  const pc = computer(t, fakeProgram())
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
    Promise.all([connect("example.com:443"), connect("127.0.0.1:22"), connect("api.anthropic.com:443")]).then(([web, local, api]) => {
      report.example = web; report.loopback = local; report.api = api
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
  pc.claude.chain = programChain(claudeProgram(pc.claude.file))
  // No host allowed at all here: none means none, Anthropic's too.
  const socket = await relayFor(t, pc, { hosts: [] })
  const one = session(socket)
  await one.start()
  await one.waitFor((event) => event.type === "exit")
  const messages = one.events.filter((event) => event.type === "message").map((event) => event.message)
  assert.deepEqual(messages.map((message) => message.type), ["assistant", "result"], "a control request does not pass")
  const text = messages[0].message.content[0].text
  assert.ok(!text.includes(TOKEN) && text.endsWith("[removed]"), "a token shape is taken out")
  assert.equal(messages[1].accessToken, undefined, "what goes back is rebuilt from the fields the adapter reads")
  const report = JSON.parse(text.slice("REPORT ".length, text.lastIndexOf(" ")))
  assert.equal(report.credentials, true, "the sign-in file is there for the program")
  assert.ok(!report.history && Array.isArray(report.projects) && !report.projects.length, "the rest of the sign-in folder is hidden")
  assert.equal(report.personsKey, null, "nothing else of yours")
  assert.deepEqual(report.home, ["work"], "an empty home, with the empty work folder")
  assert.equal(report.cwd, `${BOX.home}/work`)
  assert.deepEqual([report.example, report.loopback, report.api], [403, 403, 403], "with no host allowed, none is reached")
  for (const name of report.env) assert.match(name, /^(CLAUDE_CODE_|DISABLE_|ENABLE_TOOL_SEARCH$|MCP_TOOL_TIMEOUT$|MAX_MCP_OUTPUT_TOKENS$|HOME$|PATH$|LANG$|GIT_CONFIG_|CLAUDE_CONFIG_DIR$|HTTPS?_PROXY$|PWD$|SHLVL$|_$)/, name)
})

test("the relay builds what Claude Code reads: a raw line, a control request, another sign-in or a tool result as a message are refused", { skip: !canBox && "no bubblewrap box here" }, async (t) => {
  const pc = computer(t, fakeProgram())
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
  assert.match(await raw([start, JSON.stringify({ op: "answer", id: 1, content: [{ type: "resource", resource: { uri: "file:///etc/passwd" } }] })]), /"refused".*no call is waiting/s)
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
    fs.writeFileSync(file, fakeProgram(vars), { mode: 0o755 })
    return file
  }
  const keeps = program("keeps", {})
  assert.equal((await textOnly(keeps, "2.1.350", { box: box(keeps) })).ok, true)
  const opens = program("opens", { FAKE_CLAUDE_EXPANDS: "1" })
  const refused = await textOnly(opens, "2.1.350", { box: box(opens) })
  assert.equal(refused.opened, true, refused.why)
  assert.match(refused.why, /absolute, home, relative, quoted, folder/)
  const silent = program("silent", { FAKE_CLAUDE_ASKS_NOTHING: "1" })
  assert.deepEqual([(await textOnly(silent, "2.1.350", { box: box(silent) })).ok], [false])
})

test("the relay: a few Claude boxes at a time and a minute, and answers only to calls Claude Code made, once each", { skip: !canBox && "no bubblewrap box here", timeout: 120_000 }, async (t) => {
  const pc = computer(t, fakeProgram())
  const notes = []
  // No wall clock (ghost#192): the minute is a clock of the test's own that does not move, and a place is known to be
  // free when the real Claude box's own end has reached the relay (the relay frees it there), not after polling. The
  // timeout only turns a box that never ends into a failure, not a hang.
  const clock = 1_000_000
  const ended = []
  const makeChild = (options) => {
    let said
    ended.push(new Promise((resolve) => (said = resolve)))
    return createClaudeChild({ ...options, on: (event) => (options.on(event), event.type === "exit" && said(event)) })
  }
  const socket = await relayFor(t, pc, { most: 1, perMinute: 2, now: () => clock, makeChild, note: (line) => notes.push(line) })
  const first = session(socket)
  const child = await first.start()
  await assert.rejects(session(socket).start(), /1 Claude Code (connections|programs running) already/)
  // The relay calls makeChild for each Claude box it makes, and only then: a refused start makes none.
  assert.equal(ended.length, 1, "the refused start made no Claude box")
  // A call, answered twice, and an answer to a call never made: the second and the third are refused.
  child.say([{ type: "text", text: `FAKE:${JSON.stringify([{ call: [{ name: "shell", input: { command: "ls" } }] }, { text: "SAW $1" }])}` }])
  const call = await first.waitFor((event) => event.type === "call")
  child.answer(call.id, [{ type: "text", text: "a.txt" }])
  await first.waitFor((event) => event.type === "message" && event.message.type === "result")
  const raw = (lines) => new Promise((resolve) => {
    const said = []
    const client = net.connect(socket, () => client.write(lines.map((line) => `${line}\n`).join("")))
    client.setEncoding("utf8")
    client.on("data", (chunk) => said.push(chunk))
    client.on("close", () => resolve(said.join("")))
    client.on("error", () => resolve(said.join("")))
    setTimeout(() => client.destroy(), 20_000).unref()
  })
  child.answer(call.id, [{ type: "text", text: "again" }])
  await first.waitFor((event) => event.type === "exit")
  // The first box's session is gone: one more may start once its program has ended (the relay ended the session and
  // the session's socket closed before the program it stopped had ended: the place is kept until then, by design).
  await ended[0]
  const start = JSON.stringify({ op: "start", model: "haiku-4.5", system: "s", tools: [], account: 0 })
  const second = await raw([start, JSON.stringify({ op: "answer", id: 99, content: [{ type: "text", text: "x" }] })])
  assert.match(second, /"started".*no call is waiting with that id/s)
  // A program keeps its place until it has ended: once the second has, the minute's limit holds (the clock has not
  // moved, so both starts are in the minute).
  assert.equal(ended.length, 2, "the relay made a box for the second start, and only one")
  await ended[1]
  assert.match(await raw([start]), /2 Claude Code programs in a minute already/)
  assert.equal(ended.length, 2, "no third Claude box made")
  assert.ok(first.events.some((event) => event.type === "exit"), "the box that answered twice was ended")
})

test("the relay: a session gone while its box is being made leaves nothing behind; a long line before start, or a call to a tool never offered, ends it", linuxOnly, async (t) => {
  const pc = computer(t, fakeProgram())
  const stopped = []
  const socket = pc.at("relay")
  const relay = await startClaudeRelay({ file: socket, claude: pc.claude, conf: pc.at("conf"), ghost: ROOT, hosts: [], makeChild: async ({ on }) => {
    await new Promise((resolve) => setTimeout(resolve, 300))
    setTimeout(() => on({ type: "call", id: 1, name: "not-offered", input: {} }), 50)
    return { say() {}, answer() {}, offer() {}, stop: () => stopped.push("stop") }
  } })
  t.after(() => relay.close())
  const nets = () => fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith("ghost-claude-net-")).length
  const before = nets()
  const gone = net.connect(socket, () => gone.write(`${JSON.stringify({ op: "start", model: "haiku-4.5", system: "s", tools: [], account: 0 })}\n`))
  gone.on("error", () => {})
  setTimeout(() => gone.destroy(), 100)
  await new Promise((resolve) => setTimeout(resolve, 700))
  assert.deepEqual(stopped, ["stop"], "the program that came late was stopped")
  assert.equal(nets(), before, "and its network folder is gone")
  const raw = (text) => new Promise((resolve) => {
    const said = []
    const client = net.connect(socket, () => client.write(text))
    client.setEncoding("utf8")
    client.on("data", (chunk) => said.push(chunk))
    client.on("close", () => resolve(said.join("")))
    client.on("error", () => resolve(said.join("")))
    setTimeout(() => client.destroy(), 5000)
  })
  assert.match(await raw("x".repeat(2 << 20)), /a message too long/)
  assert.match(await raw(`${JSON.stringify({ op: "start", model: "haiku-4.5", system: "s", tools: [{ name: "shell" }], account: 0 })}\n`), /"started".*a tool it was not offered/s)
})

test("the relay holds the program to what was checked, and a start that fails leaves no folder behind", { skip: !canBox && "no bubblewrap box here" }, async (t) => {
  const pc = computer(t, fakeProgram())
  await assert.rejects(startClaudeRelay({ file: pc.at("r1"), claude: { ...pc.claude, chain: "something else" }, conf: pc.at("conf"), ghost: ROOT }), /changed since ghost checked it/)
  const { chain, ...unchecked } = pc.claude
  await assert.rejects(startClaudeRelay({ file: pc.at("r2"), claude: unchecked, conf: pc.at("conf"), ghost: ROOT }), /not checked in the Claude box/)
  // A sign-in folder with no sign-in in it: the start is refused, and nothing of the child is left.
  fs.rmSync(pc.at("sign-in", ".credentials.json"))
  const notes = []
  const socket = await relayFor(t, pc, { note: (line) => notes.push(line) })
  const ours = () => fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith(`ghost-cc-${process.pid}-`)).length
  const before = ours()
  await assert.rejects(session(socket).start(), /could not go on/)
  assert.equal(ours(), before)
  assert.ok(notes.some((line) => /no sign-in file/.test(line)), "why is said outside, not to the session box")
})

test("the relay: a turn that hears nothing from Claude Code in time ends it; too many bytes waiting end the session", async (t) => {
  const pc = computer(t, fakeProgram())
  const quick = { before: 1 << 20, line: 1 << 20, waiting: 64, waitingBytes: 4096, startMs: 5000, turnMs: 300, lifeMs: 60_000 }
  const socket = pc.at("relay")
  let slow = null
  let answering = false
  const heard = []
  const relay = await startClaudeRelay({ file: socket, claude: pc.claude, conf: pc.at("conf"), ghost: ROOT, hosts: [], limits: quick, makeChild: async ({ on }) => {
    setTimeout(() => on({ type: "message", message: { type: "system", subtype: "init", model: "claude-haiku-4-5" } }), 10)
    // When `answering`, it answers its first message at once, and nothing after.
    return { say: (content) => {
      if (answering) {
        heard.push(content)
        if (heard.length === 1) setTimeout(() => (heard.push("result"), on({ type: "message", message: { type: "result", subtype: "success", result: "one" } })), 20)
      }
      return slow ? slow : Promise.resolve()
    }, answer: () => Promise.resolve(), offer: () => Promise.resolve(), stop() {}, pause() {}, resume() {}, alive: () => true }
  } })
  t.after(() => relay.close())
  const raw = (lines, ms = 3000) => new Promise((resolve) => {
    const said = []
    const client = net.connect(socket, () => client.write(lines.map((line) => `${line}\n`).join("")))
    client.setEncoding("utf8")
    client.on("data", (chunk) => said.push(chunk))
    client.on("close", () => resolve(said.join("")))
    client.on("error", () => resolve(said.join("")))
    setTimeout(() => client.destroy(), ms)
  })
  const start = JSON.stringify({ op: "start", model: "haiku-4.5", system: "s", tools: [], account: 0 })
  assert.match(await raw([start, JSON.stringify({ op: "say", content: "hi" })]), /stopped answering/)
  // A second message while a turn is under way waits for its result and starts the next turn, which has its own
  // deadline: a program that answers the first and then says nothing more is ended all the same.
  answering = true
  const started = Date.now()
  const two = await raw([start, JSON.stringify({ op: "say", content: "first" }), JSON.stringify({ op: "say", content: "second" })], 5000)
  assert.match(two, /"result".*stopped answering/s)
  assert.deepEqual(heard, ["first", "result", "second"], "the second went to Claude Code only after the first's result")
  assert.ok(Date.now() - started < 3000)
  answering = false
  // Claude Code takes nothing more: the messages wait, and past the bytes allowed the session ends.
  slow = new Promise(() => {})
  const said = JSON.stringify({ op: "say", content: "x".repeat(1000) })
  assert.match(await raw([start, said, said, said, said, said, said]), /too much waiting/)
})

test("a tool's streamed input goes back whole, read as JSON and scrubbed as such, when its block ends", () => {
  const stream = streamScrubber()
  const input = JSON.stringify({ command: "ls", note: { access_token: "x".repeat(30), other: `key ${shaped("api")}` } })
  const pieces = [input.slice(0, 10), input.slice(10, 40), input.slice(40)].map((piece) => messageOut({ type: "stream_event", event: { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: piece } } }, stream))
  assert.ok(pieces.every((one) => one.event.delta.partial_json === ""), "nothing of it goes before the block ends")
  const end = messageOut({ type: "stream_event", event: { type: "content_block_stop", index: 2 } }, stream)
  assert.equal(end.length, 2)
  assert.deepEqual(JSON.parse(end[0].event.delta.partial_json), { command: "ls", note: { access_token: "[removed]", other: "key [removed]" } })
  assert.equal(end[0].event.delta.type, "input_json_delta")
})

test("the relay: a sign-in folder that changed since it was checked starts nothing; messages waiting for a turn count against the bytes allowed", async (t) => {
  const pc = computer(t, fakeProgram())
  const socket = pc.at("relay")
  let why = null
  const quick = { before: 1 << 20, line: 1 << 20, waiting: 64, waitingBytes: 4096, startMs: 5000, turnMs: 60_000, lifeMs: 60_000 }
  const relay = await startClaudeRelay({ file: socket, claude: { ...pc.claude, recheck: () => why }, conf: pc.at("conf"), ghost: ROOT, hosts: [], limits: quick, makeChild: async ({ on }) => {
    setTimeout(() => on({ type: "message", message: { type: "system", subtype: "init", model: "claude-haiku-4-5" } }), 10)
    return { say: () => Promise.resolve(), answer: () => Promise.resolve(), offer: () => Promise.resolve(), stop() {}, pause() {}, resume() {}, alive: () => true }
  } })
  t.after(() => relay.close())
  const raw = (lines, ms = 3000) => new Promise((resolve) => {
    const said = []
    const client = net.connect(socket, () => client.write(lines.map((line) => `${line}\n`).join("")))
    client.setEncoding("utf8")
    client.on("data", (chunk) => said.push(chunk))
    client.on("close", () => resolve(said.join("")))
    client.on("error", () => resolve(said.join("")))
    setTimeout(() => client.destroy(), ms)
  })
  const start = JSON.stringify({ op: "start", model: "haiku-4.5", system: "s", tools: [], account: 0 })
  why = "the sandbox's sign-in folder changed"
  assert.match(await raw([start]), /sign-in folder changed since ghost checked it/)
  why = null
  // The first message starts a turn that never ends here; the ones after it wait, and past the bytes allowed the
  // session ends. An empty message waits like any other.
  const big = JSON.stringify({ op: "say", content: "x".repeat(1500) })
  assert.match(await raw([start, JSON.stringify({ op: "say", content: "" }), big, big, big, big]), /too many messages waiting for Claude Code|too much waiting/)
})

test("in the sandbox, Claude Code is asked its version and its sign-in in a Claude box too, with that sign-in alone", { skip: !canBox && "no bubblewrap box here" }, async (t) => {
  const { claudeStatus } = await import("../../claude/src/index.js")
  const { checkBox } = await import("../src/claude.js")
  const pc = computer(t, fakeProgram())
  // The fake answers its version and its sign-in only as in a Claude box (its home, work and sign-in folders there,
  // the sign-in in that folder): asked on the computer, it would say nothing, and the status would not be ready.
  fs.writeFileSync(pc.claude.file, fakeProgram({ FAKE_CLAUDE_IN_BOX: "1" }), { mode: 0o755 })
  const status = await claudeStatus({ command: pc.claude.file, accounts: [pc.at("sign-in")] }, { env: { PATH: process.env.PATH, HOME: pc.at("home") }, box: checkBox({ conf: pc.at("conf"), ghost: ROOT }), only: true })
  assert.equal(status.ready, true, status.why)
  assert.equal(status.accounts.length, 1, "the sandbox's sign-in alone, not your usual one")
  assert.equal(status.accounts[0].path, fs.realpathSync(pc.at("sign-in")))
  assert.equal(typeof status.chain, "string")
})
