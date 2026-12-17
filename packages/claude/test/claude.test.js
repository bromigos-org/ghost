// Your own Claude Code as a child engine: found, asked whether it is signed in, never enabled by itself.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { JOBS, resolve, validateRegistry } from "../../jobs/src/index.js"
import { claudeArgs } from "../src/child.js"
import { childEnv, claudeConfig, claudeModel, claudeStatus, createClaudeChild, findClaude, LEAD_CHAIN, systemText, validateClaude, withLead } from "../src/index.js"
import { claudeProvider } from "../src/opencode.js"
import { tempDir } from "../../../test/temp.js"

const FAKE = fileURLToPath(new URL("./fake-claude.mjs", import.meta.url))
const env = (more = {}) => ({ PATH: process.env.PATH, ...more })

test("off until ghost.json connects it; a bad setting is refused", () => {
  assert.equal(claudeConfig({}), null)
  assert.equal(claudeConfig({ claude: false }), null)
  assert.deepEqual(claudeConfig({ claude: true }), { command: "claude", lead: false })
  assert.deepEqual(claudeConfig({ claude: { command: "/opt/claude" } }), { command: "/opt/claude", lead: false })
  for (const good of [undefined, true, false, {}, { command: "claude" }]) assert.deepEqual(validateClaude(good), [])
  for (const bad of ["yes", [], { token: "x" }, { command: "" }, { apiKey: true }, { lead: 1 }]) assert.equal(validateClaude(bad).length, 1)
})

test("only a claude.ai login made on this computer counts: no API key, helper, token or cloud provider", async () => {
  assert.match((await claudeStatus({ command: "no-such-claude" }, { env: env() })).why, /there is no no-such-claude program/)
  const status = (more) => claudeStatus({ command: FAKE }, { env: env(more) })
  assert.deepEqual(await status({}), { ready: true, file: FAKE, version: "2.1.350", method: "claude.ai", why: null })
  for (const [method, words] of [["api_key", /an API key/], ["api_key_helper", /an API key helper/], ["oauth_token", /a token/], ["third_party", /a cloud provider/]]) {
    const found = await status({ FAKE_CLAUDE_AUTH: method })
    assert.equal(found.ready, false, method)
    assert.match(found.why, words)
  }
  assert.match((await status({ FAKE_CLAUDE_PROVIDER: "bedrock" })).why, /another provider/)
  assert.match((await status({ FAKE_CLAUDE_AUTH: "none" })).why, /not signed in: run claude and sign in there/)
  assert.match((await status({ FAKE_CLAUDE_VERSION: "1.0.90" })).why, /too old/)
})

// What could hand the child someone else's sign-in, another address, a provider, a model or a settings folder.
const LEAKS = {
  CLAUDE_CODE_OAUTH_TOKEN: "pool", CLAUDE_CODE_OAUTH_REFRESH_TOKEN: "pool", ANTHROPIC_AUTH_TOKEN: "pool", ANTHROPIC_API_KEY: "pool", ANTHROPIC_BASE_URL: "http://127.0.0.1:1",
  ANTHROPIC_CUSTOM_HEADERS: "x: y", ANTHROPIC_PROFILE: "pool", ANTHROPIC_MODEL: "claude-fable-5-2", ANTHROPIC_DEFAULT_OPUS_MODEL: "claude-fable-5-2",
  CLAUDE_CODE_USE_BEDROCK: "1", CLAUDE_CODE_USE_VERTEX: "1", CLAUDE_CODE_USE_FOUNDRY: "1", CLAUDE_CONFIG_DIR: "/pool", CLAUDECODE: "1",
}

test("the child never gets a token, address, provider, model or settings folder from the environment", async () => {
  assert.deepEqual(childEnv({ HOME: "/h", PATH: "/bin", GHOST_GATEWAY_KEY: "k", GHOST_SERVER_DESK_KEY: "k", OPENCODE_DB: "x", ...LEAKS }), { HOME: "/h", PATH: "/bin" })
  // `auth status` is asked the same way, with no settings file, so it answers for the sign-in the child will use.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-claude-"))
  const log = path.join(dir, "log")
  const found = await claudeStatus({ command: FAKE }, { env: env({ FAKE_CLAUDE_LOG: log, FAKE_CLAUDE_AUTH: "none", ...LEAKS }) })
  assert.match(found.why, /CLAUDE_CODE_OAUTH_TOKEN, ANTHROPIC_AUTH_TOKEN, ANTHROPIC_API_KEY, CLAUDE_CONFIG_DIR in the environment are not used: ghost uses only your own sign-in/)
  const { asked, env: names } = JSON.parse(fs.readFileSync(log, "utf8"))
  assert.deepEqual(asked, ["--setting-sources", "", "auth", "status"])
  assert.deepEqual(names.filter((name) => name in LEAKS), [])
  fs.rmSync(dir, { recursive: true })
})

test("no Fable on Claude Code: not in any job's chain, not from a chain of your own, not by name", async () => {
  const chains = JOBS.flatMap((job) => [job.chain, ...Object.values(job.lanes ?? {}), ...Object.values(job.byWriterFamily ?? {})]).flat()
  assert.ok(chains.includes("CC:opus-5.5"))
  assert.deepEqual(chains.filter((rung) => rung.startsWith("CC:") && !claudeModel(rung.slice(3))), [])
  assert.deepEqual(chains.filter((rung) => /fable/i.test(rung)), [])
  assert.match(validateRegistry([{ ...JOBS[1], chain: ["CC:fable-5.2"] }]).join(), /CC:fable-5\.2 is not a model ghost runs on Claude Code/)
  const own = { planner: ["CC:fable-5.2", "CC:opus", "CC:opus-5.5"] }
  const picked = resolve("planner", { engines: new Set(["claude-code"]), chains: own })
  assert.equal(picked.model, "opus-5.5")
  assert.deepEqual(picked.skipped.map((skip) => skip.rung), ["CC:fable-5.2", "CC:opus"])
  assert.ok(Object.keys(claudeProvider({ ready: true }, own)["claude-code"].models).every((id) => claudeModel(id)))
  await assert.rejects(createClaudeChild({ file: FAKE, model: "claude-fable-5-2", system: "", tools: [], on() {} }), /Opus 5\.5 and smaller only/)
  assert.ok(!claudeArgs({ model: "claude-opus-5-5", mcpFile: "m", systemFile: "s" }).some((arg) => /fallback/.test(arg)))
})

test("the Lead runs on Claude only when you say so, and never over a chain you wrote", () => {
  assert.ok(LEAD_CHAIN.every((rung) => !rung.startsWith("CC:") || claudeModel(rung.slice(3))))
  for (const config of [{}, { claude: true }, { claude: false, fallover: {} }]) assert.equal(withLead(config), config)
  assert.deepEqual(withLead({ claude: { lead: true }, fallover: { holdMs: 5, chains: { scout: ["local"] } } }).fallover, { holdMs: 5, chains: { scout: ["local"], lead: LEAD_CHAIN } })
  assert.deepEqual(withLead({ claude: { lead: true }, fallover: false }).fallover, { enabled: false, chains: { lead: LEAD_CHAIN } })
  const own = { claude: { lead: true }, fallover: { chains: { lead: ["local"] } } }
  assert.equal(withLead(own), own)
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

test("a rung's model is Claude Code's own name for it, by version: Opus up to 5.5, Sonnet and Haiku", () => {
  assert.equal(claudeModel("opus-5.5"), "claude-opus-5-5")
  assert.equal(claudeModel("claude-opus-5-5"), "claude-opus-5-5")
  assert.equal(claudeModel("sonnet-5"), "claude-sonnet-5")
  assert.equal(claudeModel("claude-haiku-4-5-20251001"), "claude-haiku-4-5-20251001")
  for (const no of ["fable-5.2", "claude-fable-5-2", "FABLE-5", "opus-5.6", "opus-6", "opus", "best", "default", "opusplan", "sonnet[1m]", "chatgpt-main", "", undefined]) assert.equal(claudeModel(no), null, String(no))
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

test("ghost ending before the program has takes the program's folder with it", () => {
  const base = tempDir("cc-exit-")
  const child = fileURLToPath(new URL("../src/child.js", import.meta.url))
  // stop() only asks: this process is gone before the program's end could be seen.
  const ends = `
    import fs from "node:fs"
    import { createClaudeChild } from ${JSON.stringify(child)}
    const program = await createClaudeChild({ file: ${JSON.stringify(FAKE)}, model: "opus-5.5", system: "s", tools: [], env: { PATH: process.env.PATH, XDG_RUNTIME_DIR: ${JSON.stringify(base)} }, on: () => {} })
    console.log(fs.readdirSync(${JSON.stringify(base)}).length)
    program.stop()
    process.exit(0)`
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", ends], { encoding: "utf8", timeout: 30_000 })
  assert.equal(run.status, 0, run.stderr)
  assert.equal(run.stdout.trim(), "1", "the folder was there while it ran")
  assert.deepEqual(fs.readdirSync(base), [])
})
