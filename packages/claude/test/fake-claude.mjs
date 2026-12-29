#!/usr/bin/env node
// A stand-in for the `claude` program: the documented non-interactive mode (code.claude.com/docs/en/headless and
// the Agent SDK's message types) as far as ghost uses it, with no model and no sign-in. Shapes checked against
// Claude Code 2.1.350.
//
// What it does is in the person's message, when its newest part is FAKE:[...] (or a brief whose check is): a list of steps,
//   { "text": "..." }                    streamed text
//   { "call": [{ "name", "input" }] }    one message with these tool calls; each result's text is then known as
//                                        $1, $2 ... to later "text" steps
//   { "limit": 1790000000 }              the plan's usage limit, with its reset time; with "account": a folder (or
//                                        "default"), only when it runs with that CLAUDE_CONFIG_DIR (else skipped)
//   { "error": "authentication_failed", "text": "..." } | { "exit": 3 } | { "hang": true }
// A message with no FAKE: is answered "HEARD <message>". FAKE_CLAUDE_LOG gets its argv and every message.
// FAKE_CLAUDE_SIGNED_OUT: folders (comma-separated; "default" for none) whose `auth status` says signed out.
import { spawn } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import readline from "node:readline"

const argv = process.argv.slice(2)
const log = (entry) => process.env.FAKE_CLAUDE_LOG && fs.appendFileSync(process.env.FAKE_CLAUDE_LOG, `${JSON.stringify({ pid: process.pid, ...entry })}\n`)
const say = (message) => process.stdout.write(`${JSON.stringify({ ...message, session_id: "fake", uuid: crypto.randomUUID() })}\n`)
const flag = (name) => argv[argv.indexOf(name) + 1]

// FAKE_CLAUDE_IN_BOX=1: it answers only as in a Claude box: home, work folder and sign-in folder where the box has
// them, and for `auth status` a sign-in there; anywhere else it says nothing.
const BOX_HOME = ["", "home", "ghost"].join("/")
const inBox = () => process.env.HOME === BOX_HOME && process.cwd() === `${BOX_HOME}/work` && process.env.CLAUDE_CONFIG_DIR === "/run/claude-sign-in"
if (process.env.FAKE_CLAUDE_IN_BOX === "1" && (argv[0] === "--version" || argv.includes("auth"))) {
  if (!inBox()) process.exit(3)
  // Its version is asked with no sign-in there.
  if (argv[0] === "--version" && fs.existsSync("/run/claude-sign-in/.credentials.json")) process.exit(4)
  if (argv.includes("auth") && !fs.existsSync("/run/claude-sign-in/.credentials.json")) {
    console.log(JSON.stringify({ loggedIn: false, authMethod: "none", apiProvider: "firstParty" }))
    process.exit(1)
  }
}
if (argv[0] === "--version") {
  console.log(`${process.env.FAKE_CLAUDE_VERSION ?? "2.1.350"} (Claude Code)`)
  process.exit(0)
}
if (argv.includes("auth")) {
  const out = (process.env.FAKE_CLAUDE_SIGNED_OUT ?? "").split(",").includes(process.env.CLAUDE_CONFIG_DIR ?? "default")
  const method = out ? "none" : (process.env.FAKE_CLAUDE_AUTH ?? "claude.ai")
  log({ asked: argv, env: Object.keys(process.env), account: process.env.CLAUDE_CONFIG_DIR ?? null })
  console.log(JSON.stringify({ loggedIn: method !== "none", authMethod: method, apiProvider: process.env.FAKE_CLAUDE_PROVIDER ?? "firstParty", apiKeySource: method === "api_key" ? "ANTHROPIC_API_KEY" : null }))
  process.exit(method === "none" ? 1 : 0)
}

// ghost's check that it keeps a message to text (packages/claude textOnly): no ghost server, a stand-in model service.
// Like the real program, it adds a file the message names with "@" unless CLAUDE_CODE_DISABLE_ATTACHMENTS is set;
// FAKE_CLAUDE_EXPANDS=1 plays a version that adds it anyway.
if (!JSON.parse(fs.readFileSync(flag("--mcp-config"), "utf8")).mcpServers.ghost) {
  const expands = !process.env.CLAUDE_CODE_DISABLE_ATTACHMENTS || process.env.FAKE_CLAUDE_EXPANDS === "1"
  for await (const line of readline.createInterface({ input: process.stdin })) {
    const content = JSON.parse(line).message.content
    let text = typeof content === "string" ? content : content.filter((block) => block.type === "text").map((block) => block.text).join("\n")
    if (expands)
      for (const [, quoted, plain] of text.matchAll(/(?:^|\s)@(?:"([^"]+)"|(\S+))/g)) {
        const at = path.resolve((quoted ?? plain).replace(/^~\//, `${process.env.HOME}/`).replace(/[,.]$/, ""))
        try {
          text += `\n${fs.statSync(at).isDirectory() ? fs.readdirSync(at).join("\n") : fs.readFileSync(at, "utf8")}`
        } catch {}
      }
    if (process.env.FAKE_CLAUDE_ASKS_NOTHING !== "1") await fetch(`${process.env.ANTHROPIC_BASE_URL}/v1/messages`, { method: "POST", body: JSON.stringify({ messages: [{ role: "user", content: text }] }) }).catch(() => {})
  }
  process.exit(1)
}
const config = JSON.parse(fs.readFileSync(flag("--mcp-config"), "utf8")).mcpServers.ghost
log({ argv, cwd: process.cwd(), env: Object.keys(process.env), account: process.env.CLAUDE_CONFIG_DIR ?? null, system: fs.readFileSync(flag("--system-prompt-file"), "utf8") })
const server = spawn(config.command, config.args, { stdio: ["pipe", "pipe", "inherit"] })
const waiting = new Map()
let nextId = 0
readline.createInterface({ input: server.stdout }).on("line", (line) => {
  const message = JSON.parse(line)
  if (message.id !== undefined) waiting.get(message.id)?.(message.result ?? { error: message.error })
  else log({ notified: message.method })
})
const rpc = (method, params) =>
  new Promise((resolve) => {
    const id = nextId++
    waiting.set(id, resolve)
    server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`)
  })
const ready = rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fake", version: "0" } })
  .then(() => rpc("tools/list", {}))
  .then((listed) => (log({ tools: listed.tools }), say({ type: "system", subtype: "init", model: process.env.FAKE_CLAUDE_MODEL ?? flag("--model"), apiKeySource: process.env.FAKE_CLAUDE_KEY_SOURCE ?? "none", tools: listed.tools.map((tool) => `mcp__ghost__${tool.name}`) })))

const usage = { input_tokens: 10, cache_read_input_tokens: 5, cache_creation_input_tokens: 2, output_tokens: 3 }
// One API message: its stream events, and each block again as an `assistant` message when it is complete.
function speak(blocks, stop) {
  const id = `msg_${crypto.randomUUID()}`
  const event = (value) => say({ type: "stream_event", parent_tool_use_id: null, event: value })
  event({ type: "message_start", message: { id, role: "assistant", model: process.env.FAKE_CLAUDE_ANSWERS_AS ?? flag("--model"), content: [], usage } })
  blocks.forEach((block, index) => {
    event({ type: "content_block_start", index, content_block: block.type === "text" ? { type: "text", text: "" } : { ...block, input: {} } })
    if (block.type === "text") for (const part of block.text.match(/[\s\S]{1,5}/g) ?? []) event({ type: "content_block_delta", index, delta: { type: "text_delta", text: part } })
    else event({ type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input) } })
    say({ type: "assistant", parent_tool_use_id: null, message: { id, role: "assistant", content: [block], usage } })
    event({ type: "content_block_stop", index })
  })
  event({ type: "message_delta", delta: { stop_reason: stop }, usage: { output_tokens: 7 } })
  event({ type: "message_stop" })
}
function failed(error, text, limit) {
  if (limit) say({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: limit } })
  say({ type: "assistant", parent_tool_use_id: null, error, message: { id: crypto.randomUUID(), role: "assistant", content: [{ type: "text", text }] } })
  say({ type: "result", subtype: "success", is_error: true, result: text })
}

async function turn(text, newest) {
  const at = newest.startsWith("FAKE:") || newest.includes("\nCheck: FAKE:") ? text.lastIndexOf("FAKE:") : -1
  const steps = at === -1 ? [{ text: `HEARD ${text}` }] : JSON.parse(text.slice(at + 5).split("\n")[0])
  const results = []
  for (const step of steps) {
    if (step.limit && step.account && step.account !== (process.env.CLAUDE_CONFIG_DIR ?? "default")) continue
    if (step.limit) return failed("rate_limit", "You've hit your session limit · resets 3:45pm", step.limit)
    if (step.error) return failed(step.error, step.text ?? step.error)
    if (step.exit) return process.exit(step.exit)
    if (step.hang) return
    if (step.text) speak([{ type: "text", text: step.text.replace(/\$(\d)/g, (_, n) => results[n - 1] ?? "") }], "end_turn")
    if (step.call) {
      const calls = step.call.map((call) => ({ type: "tool_use", id: `toolu_${crypto.randomUUID()}`, name: `mcp__ghost__${call.name}`, input: call.input }))
      speak(calls, "tool_use")
      for (const call of calls) {
        const result = await rpc("tools/call", { name: call.name.slice("mcp__ghost__".length), arguments: call.input, ...(process.env.FAKE_CLAUDE_NO_META ? {} : { _meta: { "claudecode/toolUseId": call.id } }) })
        results.push((result.content ?? []).map((part) => part.text ?? part.type).join(""))
      }
      log({ results })
    }
  }
  say({ type: "result", subtype: "success", is_error: false, result: "", usage })
}

let chain = ready
readline
  .createInterface({ input: process.stdin })
  .on("line", (line) => {
    const { message } = JSON.parse(line)
    log({ heard: message.content })
    const text = message.content.map((block) => block.text ?? "").join("\n")
    chain = chain.then(() => turn(text, message.content.at(-1)?.text ?? ""))
  })
  .on("close", () => void chain.then(() => (server.kill(), process.exit(0))))
