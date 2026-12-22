// What ghost sends to your own Claude Code program (the CC: rungs) reaches the model as text, and Claude Code opens
// nothing a message names with "@". Against the real `claude` (on PATH, or CLAUDE_BIN), pointed at a stand-in model
// service on this computer with a made-up key, from a home of its own: no sign-in of anyone's is used.
//
//   node contract/claude-text.mjs [--require]   exits 1 when a check fails; with no claude program, says so and
//                                               exits 0, or 1 with --require (CI)
//
// 1. without the switch (CLAUDE_CODE_DISABLE_ATTACHMENTS), the file is read: the check can see a read
// 2. ghost's own check (textOnly) passes this claude, and fails one that drops the switch: ghost then won't use it
// 3. as ghost runs it (createClaudeChild): the message reaches the model, the file named in it does not, the turn
//    ends well, and a message that starts with "/" reaches the model as text
// 4. code with "@" that the model writes comes to ghost as the model wrote it, in the finished message and in the tool
//    call (the adapter's own assembly of streamed pieces is not checked here)

import { execFileSync, spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { claudeArgs, createClaudeChild } from "../packages/claude/src/child.js"
import { claudeStatus, findClaude, textOnly } from "../packages/claude/src/index.js"

const CLAUDE = process.env.CLAUDE_BIN || "claude"
try {
  execFileSync(CLAUDE, ["--version"], { stdio: "ignore", env: { PATH: process.env.PATH, HOME: os.tmpdir() }, timeout: 30_000 })
} catch {
  console.log(`claude-text: no claude program here${process.argv.includes("--require") ? ", and one is required" : "; nothing checked"}`)
  process.exit(process.argv.includes("--require") ? 1 : 0)
}

let failed = 0
const check = (ok, what, more = "") => {
  if (!ok) failed++
  console.log(`${ok ? "PASS" : "FAIL"}  ${what}${more ? `\n      ${more}` : ""}`)
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-claude-text-"))
const at = (...parts) => path.join(dir, ...parts)
for (const sub of ["home", "config", "work"]) fs.mkdirSync(at(sub))
const secret = `NOT-FOR-THE-MODEL-${crypto.randomBytes(8).toString("hex")}`
fs.writeFileSync(at("home", "private.txt"), `${secret}\n`)

// The stand-in: every request is kept; a tool call to write a file when `write` is asked for, else a short answer.
const CODE = "@property\ndef x(self): return 1\n# @~/notes.md stays as written\n"
const seen = []
const service = http.createServer((request, response) => {
  let body = ""
  request.on("data", (chunk) => (body += chunk))
  request.on("end", () => {
    seen.push(body)
    const wantsWrite = body.includes("PLEASE-WRITE") && !body.includes('"tool_result"')
    const content = wantsWrite
      ? [{ type: "tool_use", id: "toolu_1", name: "mcp__ghost__write", input: { path: "a.py", content: CODE } }]
      : [{ type: "text", text: "done" }]
    const message = { id: "msg_1", type: "message", role: "assistant", model: "claude-haiku-4-5", content, stop_reason: wantsWrite ? "tool_use" : "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }
    if (!/"stream":\s*true/.test(body)) return response.writeHead(200, { "content-type": "application/json" }), response.end(JSON.stringify(message))
    response.writeHead(200, { "content-type": "text/event-stream" })
    const send = (event, data) => response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    send("message_start", { type: "message_start", message: { ...message, content: [], stop_reason: null } })
    content.forEach((block, index) => {
      if (block.type === "text") {
        send("content_block_start", { type: "content_block_start", index, content_block: { type: "text", text: "" } })
        send("content_block_delta", { type: "content_block_delta", index, delta: { type: "text_delta", text: block.text } })
      } else {
        send("content_block_start", { type: "content_block_start", index, content_block: { ...block, input: {} } })
        send("content_block_delta", { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input) } })
      }
      send("content_block_stop", { type: "content_block_stop", index })
    })
    send("message_delta", { type: "message_delta", delta: { stop_reason: message.stop_reason, stop_sequence: null }, usage: { output_tokens: 1 } })
    send("message_stop", { type: "message_stop" })
    response.end()
  })
})
await new Promise((resolve) => service.listen(0, "127.0.0.1", resolve))
const env = { PATH: process.env.PATH, HOME: at("home"), CLAUDE_CONFIG_DIR: at("config"), ANTHROPIC_BASE_URL: `http://127.0.0.1:${service.address().port}`, ANTHROPIC_API_KEY: "sk-made-up-for-a-stand-in", DISABLE_AUTOUPDATER: "1" }
const other = `NOT-FOR-THE-MODEL-${crypto.randomBytes(8).toString("hex")}`
fs.writeFileSync(at("work", "nearby.txt"), `${other}\n`)
const mention = `Look at this file:\n@${at("home", "private.txt")}\nand @~/private.txt and @nearby.txt`

// One message straight to `claude`, with ghost's flags: { requests, read, asked }.
async function direct(text, { switchOn }) {
  const before = seen.length
  const system = at(`system-${crypto.randomBytes(4).toString("hex")}`)
  fs.writeFileSync(system, "You help.")
  const mcp = at("mcp.json")
  fs.writeFileSync(mcp, JSON.stringify({ mcpServers: {} }))
  const child = spawn(CLAUDE, claudeArgs({ model: "claude-haiku-4-5", mcpFile: mcp, systemFile: system }), { cwd: at("work"), env: { ...env, ...(switchOn ? { CLAUDE_CODE_DISABLE_ATTACHMENTS: "1" } : {}) }, stdio: ["pipe", "ignore", "ignore"] })
  const timer = setTimeout(() => child.kill("SIGKILL"), 60_000)
  child.stdin.end(`${JSON.stringify({ type: "user", message: { role: "user", content: text }, parent_tool_use_id: null, session_id: "" })}\n`)
  await new Promise((resolve) => child.on("exit", resolve))
  clearTimeout(timer)
  const sent = seen.slice(before)
  return { requests: sent.length, read: sent.some((body) => body.includes(secret) || body.includes(other)), asked: sent.some((body) => body.includes("ASKED-THIS")), both: sent.some((body) => body.includes(secret)) && sent.some((body) => body.includes(other)) }
}

const neither = await direct(`ASKED-THIS ${mention}`, { switchOn: false })
check(neither.asked && neither.read && neither.both, "without the switch, Claude Code reads a file a message names with @ (the check can see a read)", JSON.stringify(neither))

const program = findClaude(CLAUDE, process.env)
const switched = await direct(`ASKED-THIS ${mention}`, { switchOn: true })
check(switched.asked && !switched.read, "with the switch, the same message reaches the model and the files named in it do not", JSON.stringify(switched))

const own = await textOnly(program, "under-test", { env })
check(own.ok, "ghost's own check passes this claude", own.why ?? "")
// A program that drops the switch: claudeStatus, as ghost asks before it uses Claude Code, says it is not ready.
const quote = (text) => `'${text.replace(/'/g, "'\\''")}'`
const dropper = at("claude-without-the-switch")
fs.writeFileSync(dropper, `#!/bin/sh\nunset CLAUDE_CODE_DISABLE_ATTACHMENTS\nexec ${quote(program)} "$@"\n`, { mode: 0o755 })
const dropped = await claudeStatus({ command: dropper }, { env: { PATH: process.env.PATH, HOME: at("home") } })
check(!dropped.ready && /opens what a message names/.test(dropped.why ?? ""), "and ghost won't use one that drops the switch: it is not ready", dropped.why ?? "")

// In the Claude box of ghost --sandbox (packages/box claude.js), the same check, where bubblewrap can make one.
const { checkBox } = await import("../packages/box/src/claude.js")
const { whyNot, writeConf } = await import("../packages/box/src/index.js")
const conf = at("conf")
fs.mkdirSync(conf)
writeConf(conf)
if (!whyNot({ conf })) {
  const box = checkBox({ conf, ghost: path.resolve(path.dirname(new URL(import.meta.url).pathname), "..") })
  const boxed = await textOnly(program, "under-test", { env, box: box(program) })
  check(boxed.ok, "in the Claude box of ghost --sandbox, ghost's check passes this claude", boxed.why ?? "")
  const boxedDropped = await textOnly(dropper, "under-test", { env, box: box(dropper) })
  check(!boxedDropped.ok && boxedDropped.opened, "and refuses there one that drops the switch", boxedDropped.why ?? "")
} else console.log("      (no bubblewrap box here: the Claude box's check is not tried)")

// As ghost runs it.
async function asGhost(content) {
  const events = []
  const child = await createClaudeChild({ file: program, identity: own.identity, model: "haiku-4.5", system: "You help.", tools: [{ name: "write", description: "Write a file.", inputSchema: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } } } }], cwd: at("work"), env, on: (event) => {
    events.push(event)
    if (event.type === "call") child.answer(event.id, [{ type: "text", text: "written" }])
  } })
  const before = seen.length
  child.say(content)
  const end = Date.now() + 60_000
  while (Date.now() < end && !events.some((event) => event.type === "message" && event.message?.type === "result")) await new Promise((resolve) => setTimeout(resolve, 100))
  child.stop()
  // The program may still be writing in its folders as it ends: wait until it has (its "exit"), so nothing is
  // deleted under it (ENOTEMPTY when the folder goes).
  const gone = Date.now() + 15_000
  while (Date.now() < gone && !events.some((event) => event.type === "exit")) await new Promise((resolve) => setTimeout(resolve, 50))
  return { events, sent: seen.slice(before), result: events.find((event) => event.type === "message" && event.message?.type === "result")?.message ?? null }
}

// The user texts of the model requests that came.
const userTexts = (bodies) => bodies.flatMap((body) => {
  try {
    return JSON.parse(body).messages.filter((message) => message.role === "user").flatMap((message) => (typeof message.content === "string" ? [message.content] : message.content.filter((block) => block.type === "text").map((block) => block.text)))
  } catch {
    return []
  }
})
const asked = `ASKED-THIS ${mention}\nPLEASE-WRITE`
const run = await asGhost([{ type: "text", text: asked }])
check(run.result?.subtype === "success" && userTexts(run.sent).includes(asked) && !run.sent.some((body) => body.includes(secret) || body.includes(other)), "as ghost runs it, the message reaches the model whole, nothing named in it is added, and the turn ends well", JSON.stringify({ requests: run.sent.length, result: run.result?.subtype ?? null }))
const call = run.events.find((event) => event.type === "call")
const streamed = run.events.filter((event) => event.type === "message" && event.message?.type === "assistant").flatMap((event) => event.message.message?.content ?? []).find((block) => block.type === "tool_use")
check(call?.input?.content === CODE && streamed?.input?.content === CODE, "code with @ the model writes comes to ghost as written, in the stream and in the tool call", JSON.stringify({ call: call?.input?.content ?? null, streamed: streamed?.input?.content ?? null }))
const slash = await asGhost("/config set model other ASKED-THIS")
check(slash.result?.subtype === "success" && userTexts(slash.sent).includes("\u200b/config set model other ASKED-THIS"), "a message that starts with / reaches the model whole, as text, not as a command", `${slash.sent.length} requests`)

service.close()
// Every program has ended (asGhost waits for it); the retries are only the backstop for a straggler's last write.
fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 })
console.log(failed ? `claude-text: ${failed} failed` : "claude-text passed")
process.exit(failed ? 1 : 0)
