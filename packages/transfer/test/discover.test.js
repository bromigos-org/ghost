// Finding this computer's Claude Code and Codex sessions: in synthetic homes only, never the tester's own.
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { createDiscovery, DISCOVER_LIMITS, foundLine, parseRef, sessionRoots } from "../src/index.js"
import { transfer } from "../src/cli.js"
import { GH_TOKEN, jsonl, OPENAI_KEY, sessionHome } from "./fixtures.js"

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "discover-"))

test("lists both tools' sessions, newest first, with folder, last activity and the first line typed; subagents left out", () => {
  const home = tmp()
  sessionHome(home, { claude: 2, codex: 2 })
  const listed = createDiscovery({ env: {}, home }).list()
  assert.deepEqual(listed.counts, { "claude-code": 2, codex: 2 })
  assert.equal(listed.total, 4)
  assert.equal(listed.next_offset, null)
  const rows = listed.sessions
  assert.deepEqual(
    rows.map((row) => [row.tool, row.folder, row.first]),
    [
      ["claude-code", "/work/site-0", "claude-code task 0"],
      ["codex", "/work/app-0", "codex task 0"],
      ["claude-code", "/work/site-1", "claude-code task 1"],
      ["codex", "/work/app-1", "codex task 1"],
    ],
  )
  assert.equal(rows[0].ref, "claude-code:6f0c0000-0000-4000-8000-000000000001")
  assert.equal(rows[0].updated, "2026-12-06T18:00:00.000Z", "the last record's time")
  assert.ok(rows.every((row) => !JSON.stringify(row).includes("SUBAGENT")))
  assert.deepEqual(parseRef(rows[1].ref), { tool: "codex", id: "0193f0a0-0000-7000-8000-000000000001" })
  assert.equal(foundLine(listed.counts), "Found 2 Claude Code sessions and 2 Codex sessions on this computer; ghost lists them with its own and keeps them current while it runs.")
  assert.match(foundLine({ "claude-code": 1, codex: 0 }), /^Found 1 Claude Code session on this computer;/)
  assert.equal(foundLine({}), "No Claude Code or Codex sessions found on this computer.")
})

test("a secret in a first line is masked, and a long line is cut", () => {
  const home = tmp()
  sessionHome(home, { claude: 1, codex: 1, firstLine: (tool) => (tool === "codex" ? `deploy it, my key is ${OPENAI_KEY} and token=${GH_TOKEN}` : `${"long ".repeat(100)}end`) })
  const [claude, codex] = createDiscovery({ env: {}, home }).list().sessions
  assert.equal(codex.first, "deploy it, my key is [secret] and token=[secret]")
  assert.ok(!JSON.stringify(codex).includes(OPENAI_KEY) && !JSON.stringify(codex).includes(GH_TOKEN))
  assert.equal(claude.first.length, DISCOVER_LIMITS.first)
  assert.ok(claude.first.endsWith("…"))
})

test("pages: 20 by default, next_offset to the next page, the limit capped", () => {
  const home = tmp()
  sessionHome(home, { claude: 25, codex: 0 })
  const found = createDiscovery({ env: {}, home })
  const first = found.list()
  assert.equal(first.sessions.length, 20)
  assert.equal(first.total, 25)
  assert.equal(first.next_offset, 20)
  const second = found.list({ offset: first.next_offset })
  assert.equal(second.sessions.length, 5)
  assert.equal(second.next_offset, null)
  assert.equal(second.sessions.at(-1).first, "claude-code task 24", "oldest last")
  assert.equal(new Set([...first.sessions, ...second.sessions].map((row) => row.ref)).size, 25)
  assert.equal(found.list({ limit: 10_000 }).sessions.length, 25)
  assert.equal(found.list({ limit: 3, offset: 2 }).sessions.map((row) => row.first).join(), "claude-code task 2,claude-code task 3,claude-code task 4")
})

test("CLAUDE_CONFIG_DIR and CODEX_HOME are where it looks when set", () => {
  const home = tmp()
  sessionHome(home, { claude: 1, codex: 1, firstLine: (tool) => `default ${tool}` })
  const elsewhere = tmp()
  const env = { CLAUDE_CONFIG_DIR: path.join(elsewhere, "claude"), CODEX_HOME: path.join(elsewhere, "codex") }
  sessionHome(home, { claude: 2, codex: 3, claudeDir: env.CLAUDE_CONFIG_DIR, codexHome: env.CODEX_HOME, firstLine: (tool) => `moved ${tool}` })
  assert.deepEqual(sessionRoots(env, home), { "claude-code": path.join(elsewhere, "claude", "projects"), codex: path.join(elsewhere, "codex", "sessions") })
  const listed = createDiscovery({ env, home }).list()
  assert.deepEqual(listed.counts, { "claude-code": 2, codex: 3 })
  assert.ok(listed.sessions.every((row) => row.first.startsWith("moved ")))
  assert.deepEqual(createDiscovery({ env: {}, home }).counts(), { "claude-code": 1, codex: 1, subagents: { "claude-code": 1, codex: 1 } })
})

test("reads only session files, and only their head and tail; never a tool's settings or sign-ins", () => {
  const home = tmp()
  const files = sessionHome(home, { claude: 1, codex: 1 })
  // A long session: 3 MB of turns between the first line and the last.
  const big = files.codex[0]
  const records = fs.readFileSync(big, "utf8").trim().split("\n").map((line) => JSON.parse(line))
  const middle = Array.from({ length: 3000 }, (_, i) => ({ timestamp: "2026-12-06T17:30:00.000Z", type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: `MIDDLE ${i} ${"x".repeat(1000)}` }] } }))
  jsonl(big, [...records.slice(0, -1), ...middle, { ...records.at(-1), timestamp: "2026-12-06T18:05:00.000Z" }])
  const opened = []
  let bytes = 0
  const { openSync, readSync, readFileSync } = fs
  fs.openSync = (file, ...rest) => (opened.push(String(file)), openSync(file, ...rest))
  fs.readSync = (...args) => {
    const n = readSync(...args)
    bytes += n
    return n
  }
  fs.readFileSync = (file, ...rest) => (opened.push(String(file)), readFileSync(file, ...rest))
  let listed
  try {
    listed = createDiscovery({ env: {}, home }).list()
  } finally {
    Object.assign(fs, { openSync, readSync, readFileSync })
  }
  assert.ok(opened.length > 0)
  assert.ok(opened.every((file) => file.endsWith(".jsonl") && (file.includes(`${path.sep}projects${path.sep}`) || file.includes(`${path.sep}sessions${path.sep}`))), opened.join("\n"))
  assert.ok(!opened.some((file) => /settings|credentials|auth|config|history/.test(path.basename(file))))
  assert.ok(fs.statSync(big).size > 3_000_000)
  assert.ok(bytes < 2 * (DISCOVER_LIMITS.head + DISCOVER_LIMITS.tail) + 4 * DISCOVER_LIMITS.probe, `${bytes} bytes read`)
  const codex = listed.sessions.find((row) => row.tool === "codex")
  assert.equal(codex.first, "codex task 0")
  assert.equal(codex.updated, "2026-12-06T18:05:00.000Z", "the last activity, from the tail")
  // Asked again with nothing changed, it reads nothing but Codex's subagent probe... not even that.
  bytes = 0
  const again = createDiscovery({ env: {}, home })
  again.list()
  fs.readSync = (...args) => {
    const n = readSync(...args)
    bytes += n
    return n
  }
  try {
    again.list()
  } finally {
    fs.readSync = readSync
  }
  assert.equal(bytes, 0, "a second listing reads no unchanged file")
})

test("ghost import names a file; with none it says the sessions are found by itself; the same file twice is imported once", async () => {
  const home = tmp()
  const files = sessionHome(home, { claude: 0, codex: 1 })
  const stateHome = tmp()
  const lines = []
  const errors = []
  const started = []
  const env = { stateHome, cwd: home, home, company: "acme", log: (line) => lines.push(line), error: (line) => errors.push(line), startSession: async (params) => (started.push(params), { session: `ses_${started.length}` }) }
  assert.equal(await transfer("import", [], env), 2)
  assert.match(errors.at(-1), /finds your Claude Code and Codex sessions by itself/)
  assert.equal(await transfer("import", [files.codex[0]], env), 0)
  assert.equal(started[0].title, "Imported from Codex: codex task 0")
  assert.equal(await transfer("import", [files.codex[0]], env), 0)
  assert.match(lines.at(-1), /already imported into ghost session ses_1/)
  assert.equal(started.length, 1)
  assert.equal(await transfer("import", [files.codex[0], "--again"], env), 0)
  assert.equal(started.length, 2)
  assert.equal(fs.readdirSync(path.join(stateHome, "ghost-shift", "bundles", "acme")).length, 2)
})

test("the cap counts sessions, not Codex's subagent threads, so newer subagent files never crowd them out", () => {
  const home = tmp()
  sessionHome(home, { claude: 0, codex: 3 }) // each with a subagent thread written after it
  const saved = DISCOVER_LIMITS.files
  DISCOVER_LIMITS.files = 2
  try {
    const listed = createDiscovery({ env: {}, home }).list()
    assert.deepEqual(listed.sessions.map((row) => row.first), ["codex task 0", "codex task 1"])
  } finally {
    DISCOVER_LIMITS.files = saved
  }
})
