// What ghost sends to your own Claude Code program (the CC: rungs) reaches the model as text, and Claude Code opens
// and runs nothing for it. Against the real `claude` (on PATH, or CLAUDE_BIN), pointed at a stand-in model service on
// this computer with a made-up key, from a home of its own: no sign-in of anyone's is used.
//
//   node contract/claude-text.mjs        exits 1 when a check fails; says so and exits 0 when there is no claude
//
// 1. a session's text that names a file with "@", as ghost sends it (createClaudeChild): the file is not read
// 2. the same with only the switch (CLAUDE_CODE_DISABLE_ATTACHMENTS), and with only the zero-width spaces: each
//    alone keeps the file out
// 3. without either, the file is read: the check can see a read
// 4. a message that starts with "/" reaches the model as text
// 5. a tool call that writes "@" in code comes back with its "@" as the model wrote it

import { execFileSync, spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { claudeArgs, createClaudeChild, plainMentions } from "../packages/claude/src/child.js"

const CLAUDE = process.env.CLAUDE_BIN || "claude"
try {
  execFileSync(CLAUDE, ["--version"], { stdio: "ignore", env: { PATH: process.env.PATH, HOME: os.tmpdir() } })
} catch {
  console.log("claude-text: no claude program here; nothing checked")
  process.exit(0)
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
// The code it writes has the zero-width space after "@" that a model copying ghost's text would keep.
const seen = []
const service = http.createServer((request, response) => {
  let body = ""
  request.on("data", (chunk) => (body += chunk))
  request.on("end", () => {
    seen.push(body)
    const wantsWrite = body.includes("PLEASE-WRITE") && !body.includes('"tool_result"')
    const content = wantsWrite
      ? [{ type: "tool_use", id: "toolu_1", name: "mcp__ghost__write", input: { path: "a.py", content: "@\u200bproperty\ndef x(self): return 1\n" } }]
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
const mention = `Look at this file:\n@${at("home", "private.txt")}\nand @~/private.txt`

// One message straight to `claude`, with ghost's flags: { requests, read }.
async function direct(text, { switchOn }) {
  const before = seen.length
  const system = at(`system-${crypto.randomBytes(4).toString("hex")}`)
  fs.writeFileSync(system, "You help.")
  const mcp = at("mcp.json")
  fs.writeFileSync(mcp, JSON.stringify({ mcpServers: {} }))
  const child = spawn(CLAUDE, claudeArgs({ model: "claude-haiku-4-5", mcpFile: mcp, systemFile: system }), { cwd: at("work"), env: { ...env, ...(switchOn ? { CLAUDE_CODE_DISABLE_ATTACHMENTS: "1" } : {}) }, stdio: ["pipe", "ignore", "ignore"] })
  child.stdin.end(`${JSON.stringify({ type: "user", message: { role: "user", content: text }, parent_tool_use_id: null, session_id: "" })}\n`)
  await new Promise((resolve) => child.on("exit", resolve))
  const sent = seen.slice(before)
  return { requests: sent.length, read: sent.some((body) => body.includes(secret)), asked: sent.some((body) => body.includes("set model other")) }
}

const neither = await direct(mention, { switchOn: false })
check(neither.requests > 0 && neither.read, "without either guard, Claude Code reads a file a message names with @ (the check can see a read)", JSON.stringify(neither))
const switchOnly = await direct(mention, { switchOn: true })
check(switchOnly.requests > 0 && !switchOnly.read, "the switch alone keeps the file out", JSON.stringify(switchOnly))
const spacesOnly = await direct(plainMentions(mention), { switchOn: false })
check(spacesOnly.requests > 0 && !spacesOnly.read, "the zero-width spaces alone keep the file out", JSON.stringify(spacesOnly))
const slash = await direct(plainMentions("/config set model other"), { switchOn: true })
check(slash.asked, "a message that starts with / reaches the model as text, not as a command", JSON.stringify(slash))

// As ghost runs it: the session's text names the file, and the model writes code with "@" back through a tool.
const events = []
let calls = 0
const child = await createClaudeChild({ file: CLAUDE, model: "haiku-4.5", system: "You help.", tools: [{ name: "write", description: "Write a file.", inputSchema: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } } } }], cwd: at("work"), env, on: (event) => {
  events.push(event)
  if (event.type === "call") {
    calls++
    child.answer(event.id, [{ type: "text", text: "written" }])
  }
} })
const before = seen.length
child.say([{ type: "text", text: `${mention}\nPLEASE-WRITE` }])
for (const end = Date.now() + 60_000; Date.now() < end && !events.some((event) => event.type === "message" && event.message?.type === "result"); ) await new Promise((resolve) => setTimeout(resolve, 100))
child.stop()
const sent = seen.slice(before)
check(sent.length > 0 && !sent.some((body) => body.includes(secret)), "as ghost runs it, a file the session's text names with @ is not read", `${sent.length} requests`)
const call = events.find((event) => event.type === "call")
check(calls === 1 && call?.input?.content === "@property\ndef x(self): return 1\n", "code the model writes keeps its @", JSON.stringify(call?.input ?? null))

service.close()
fs.rmSync(dir, { recursive: true, force: true })
console.log(failed ? `claude-text: ${failed} failed` : "claude-text passed")
process.exit(failed ? 1 : 0)
