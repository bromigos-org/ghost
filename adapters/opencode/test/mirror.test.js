// The TUI's /continue commands for the Claude Code and Codex sessions ghost mirrors (synthetic homes only).
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { commandName, continueCommands, startMirror } from "../lib/mirror.js"
import { createEventLog, jsonlSink } from "../../../packages/session/src/index.js"
import { OPENAI_KEY, sessionHome } from "../../../packages/transfer/test/fixtures.js"

test("/continue lists the mirrored sessions; running one forks it here in ASK mode, then brings newer turns in", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "tui-mirror-"))
  const files = sessionHome(home, { claude: 1, codex: 25, firstLine: (tool, i) => (tool === "codex" && i === 0 ? `use ${OPENAI_KEY}` : `${tool} task ${i}`) })
  const events = path.join(home, "state", "ghost-shift", "sessions")
  const mirror = startMirror({ options: { events, companyFolders: { "/work/app-0": "acme" } }, log: createEventLog({ sinks: [jsonlSink(events)] }), env: {}, home })
  await mirror.sync()
  const acts = []
  const engine = { startSession: async (spec) => (acts.push(["start", spec]), { session: `ses_${acts.length}` }), steer: async (steer) => void acts.push(["steer", steer]) }
  const commands = continueCommands({ mirror, engine, folder: "/work/here", home })
  assert.equal(commands.length, 20, "the newest 20")
  assert.deepEqual(commands.slice(0, 2).map((command) => command.name), ["continue/claude-00000001", "continue/codex-00000001"])
  assert.match(commands[0].description, /^Claude Code · \/work\/site-0 · \d{4}-\d\d-\d\d \d\d:\d\d · claude-code task 0 · personal$/)
  assert.match(commands[1].description, /^Codex · \/work\/app-0 · .* · use \[secret\] · acme$/)
  assert.ok(commands.every((command) => !command.description.includes(OPENAI_KEY)))

  await commands[1].execute({ sessionID: "ses_tui", prompt: { text: "" } })
  assert.deepEqual([acts[0][1].mode, acts[0][1].hardDenies, acts[0][1].folder], ["ask", "deny", "/work/here"])
  assert.ok(!acts[0][1].text.includes(OPENAI_KEY))
  await assert.rejects(commands[1].execute({ prompt: { text: "" } }), /already continued as session ses_1 and up to date/)
  assert.equal(acts.length, 1)

  fs.appendFileSync(files.codex[0], `${JSON.stringify({ timestamp: "2026-12-06T19:00:00.000Z", type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "one more thing" }] } })}\n`)
  await mirror.sync()
  const again = continueCommands({ mirror, engine, folder: "/work/here", home })
  const codex = again.find((command) => command.name === "continue/codex-00000001")
  assert.match(codex.description, /Codex added 1 turn since you continued here: run to bring them in$/)
  await codex.execute({ prompt: { text: "" } })
  assert.equal(acts[1][0], "steer")
  assert.ok(acts[1][1].text.includes("one more thing"))
  await codex.execute({ prompt: { text: "new" } })
  assert.equal(acts[2][0], "start", "\"new\" forks again")
  assert.equal(commandName({ tool: "codex", id: "0193f0a0-0000-7000-8000-0000000000ab" }), "continue/codex-000000ab")
})
