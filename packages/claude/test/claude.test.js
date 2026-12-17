// Your own Claude Code as a child engine: found, asked whether it is signed in, never enabled by itself.
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { childEnv, claudeConfig, claudeModel, claudeStatus, findClaude, systemText, validateClaude } from "../src/index.js"
import { claudeProvider } from "../src/opencode.js"

const FAKE = fileURLToPath(new URL("./fake-claude.mjs", import.meta.url))
const env = (more = {}) => ({ PATH: process.env.PATH, ...more })

test("off until ghost.json connects it; a bad setting is refused", () => {
  assert.equal(claudeConfig({}), null)
  assert.equal(claudeConfig({ claude: false }), null)
  assert.deepEqual(claudeConfig({ claude: true }), { command: "claude", apiKey: false })
  assert.deepEqual(claudeConfig({ claude: { command: "/opt/claude", apiKey: true } }), { command: "/opt/claude", apiKey: true })
  for (const good of [undefined, true, false, {}, { command: "claude" }]) assert.deepEqual(validateClaude(good), [])
  for (const bad of ["yes", [], { token: "x" }, { command: "" }, { apiKey: "yes" }]) assert.equal(validateClaude(bad).length, 1)
})

test("whether it can run comes from its own answers: absent, signed out, an API key, a plan, too old", async () => {
  assert.match((await claudeStatus({ command: "no-such-claude" }, { env: env() })).why, /there is no no-such-claude program/)
  const status = (more, config = {}) => claudeStatus({ command: FAKE, ...config }, { env: env(more) })
  assert.deepEqual(await status({}), { ready: true, file: FAKE, version: "2.1.350", method: "claude.ai", why: null })
  const out = await status({ FAKE_CLAUDE_AUTH: "none" })
  assert.equal(out.ready, false)
  assert.match(out.why, /not signed in: run claude and sign in there/)
  const key = await status({ FAKE_CLAUDE_AUTH: "api_key" })
  assert.equal(key.ready, false)
  assert.match(key.why, /an API key, which is billed for what it uses/)
  assert.equal((await status({ FAKE_CLAUDE_AUTH: "api_key" }, { apiKey: true })).ready, true)
  assert.match((await status({ FAKE_CLAUDE_VERSION: "1.0.90" })).why, /too old/)
})

test("the program is found on PATH or by its path", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-claude-"))
  fs.symlinkSync(FAKE, path.join(dir, "claude"))
  fs.writeFileSync(path.join(dir, "notes"), "x")
  assert.equal(findClaude("claude", { PATH: dir }), path.join(dir, "claude"))
  assert.equal(findClaude("notes", { PATH: dir }), null, "not a program")
  assert.equal(findClaude("~/claude", { HOME: dir }), path.join(dir, "claude"))
  fs.rmSync(dir, { recursive: true })
})

test("the child gets your environment without ghost's keys or a parent Claude Code session's marks", () => {
  assert.deepEqual(childEnv({ HOME: "/h", PATH: "/bin", GHOST_GATEWAY_KEY: "k", GHOST_SERVER_DESK_KEY: "k", OPENCODE_DB: "x", CLAUDECODE: "1", CLAUDE_CONFIG_DIR: "/c" }), { HOME: "/h", PATH: "/bin", CLAUDE_CONFIG_DIR: "/c" })
})

test("a rung's model is Claude Code's own name for it", () => {
  assert.equal(claudeModel("opus-5.5"), "claude-opus-5-5")
  assert.equal(claudeModel("fable-5.2"), "claude-fable-5-2")
  assert.equal(claudeModel("opus"), "opus")
})

test("a tool description too long for Claude Code goes into the instructions whole", () => {
  const long = "x".repeat(3000)
  const text = systemText("You are the Lead.", [{ name: "execute", description: long }, { name: "read", description: "Reads." }])
  assert.ok(text.startsWith("You are the Lead.") && text.includes("# The mcp__ghost__execute tool") && text.includes(long))
  assert.ok(!text.includes("# The mcp__ghost__read tool"))
})

test("OpenCode gets the models the CC: rungs name, only when the engine is ready", () => {
  assert.deepEqual(claudeProvider(null), {})
  assert.deepEqual(claudeProvider({ ready: false }), {})
  const { "claude-code": provider } = claudeProvider({ ready: true }, { scout: ["CC:haiku-4.5", "local"] })
  assert.ok("opus-5.5" in provider.models && "haiku-4.5" in provider.models)
  assert.equal(provider.settings, undefined, "no URL and no key")
})
