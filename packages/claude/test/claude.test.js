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
  assert.deepEqual(claudeConfig({ claude: true }), { command: "claude", lead: false, accounts: [] })
  assert.deepEqual(claudeConfig({ claude: { command: "/opt/claude" } }), { command: "/opt/claude", lead: false, accounts: [] })
  assert.deepEqual(claudeConfig({ claude: { accounts: ["~/.claude-work"] } }).accounts, ["~/.claude-work"])
  for (const good of [undefined, true, false, {}, { command: "claude" }, { accounts: [] }, { accounts: ["~/.claude-work", "/srv/claude-2"] }]) assert.deepEqual(validateClaude(good), [])
  for (const bad of ["yes", [], { token: "x" }, { command: "" }, { apiKey: true }, { lead: 1 }, { accounts: "~/.c" }, { accounts: ["relative"] }, { accounts: ["~/.a", "~/.a"] }, { accounts: [""] }]) assert.equal(validateClaude(bad).length, 1)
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

test("more Claude sign-ins: each checked on its own folder, your usual one first; ready when any one is", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-claude-"))
  try {
    const log = path.join(dir, "log")
    const accounts = ["~/.claude-work", "/srv/claude-3"]
    const found = await claudeStatus({ command: FAKE, accounts }, { env: env({ HOME: "/h", FAKE_CLAUDE_LOG: log, FAKE_CLAUDE_SIGNED_OUT: "/srv/claude-3", CLAUDE_CONFIG_DIR: "/pool" }) })
    assert.equal(found.ready, true)
    assert.deepEqual(found.accounts.map((one) => [one.folder, one.ready]), [[null, true], ["~/.claude-work", true], ["/srv/claude-3", false]])
    assert.deepEqual(found.accounts.map((one) => one.path), [null, "/h/.claude-work", "/srv/claude-3"], "resolved once, started there")
    assert.match(found.accounts[2].why, /not signed in in \/srv\/claude-3: run CLAUDE_CONFIG_DIR=\/srv\/claude-3 claude and sign in there/)
    const asked = fs.readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line)).map((entry) => entry.account).sort()
    assert.deepEqual(asked, ["/h/.claude-work", "/srv/claude-3", null].sort(), "only ghost.json's folders reach it; the environment's never")
    // Your usual sign-in out, another in: still ready, and the doctor-facing why is empty.
    const other = await claudeStatus({ command: FAKE, accounts }, { env: env({ HOME: "/h", FAKE_CLAUDE_SIGNED_OUT: "default" }) })
    assert.deepEqual([other.ready, other.why, other.accounts[0].ready], [true, null, false])
    // A token or a cloud provider in an account folder is refused the same way.
    const keyed = await claudeStatus({ command: FAKE, accounts: ["/srv/k"] }, { env: env({ FAKE_CLAUDE_AUTH: "api_key" }) })
    assert.deepEqual(keyed.accounts.map((one) => one.ready), [false, false])
    assert.match(keyed.accounts[1].why, /in \/srv\/k is signed in with an API key, not with your own Claude plan/)
    // The same folder twice, or your usual folder, counts once.
    const twice = await claudeStatus({ command: FAKE, accounts: ["~/.w", "/h/.w", "~/.claude"] }, { env: env({ HOME: "/h" }) })
    assert.deepEqual(twice.accounts.map((one) => one.folder), [null, "~/.w"])
    // Without accounts in ghost.json, the answer is as it always was.
    assert.equal("accounts" in (await claudeStatus({ command: FAKE }, { env: env() })), false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("ghost setup --claude --account adds a folder only when it is signed in; --no-account drops one", async () => {
  let saved = { claude: true, models: { local: "x" } }
  const lines = []
  const io = { readConfig: () => saved, writeConfig: (next) => (saved = next), env: env({ HOME: "/h", FAKE_CLAUDE_SIGNED_OUT: "/srv/out" }), log: (line) => lines.push(line), error: (line) => lines.push(`E ${line}`) }
  const { claudeSetup } = await import("../src/cli.js")
  saved = { claude: { command: FAKE }, models: { local: "x" } }
  assert.equal(await claudeSetup(["--claude", "--account", "~/.claude-work"], io), 0)
  assert.deepEqual(saved, { claude: { command: FAKE, accounts: ["~/.claude-work"] }, models: { local: "x" } })
  assert.ok(lines.some((line) => /take turns on 2 Claude sign-ins, in this order: your usual sign-in, ~\/.claude-work/.test(line)))
  assert.equal(await claudeSetup(["--claude", "--account", "/srv/out"], io), 1)
  assert.match(lines.at(-1), /^E ghost: \/srv\/out not added: Claude Code is not signed in in \/srv\/out/)
  assert.deepEqual(saved.claude.accounts, ["~/.claude-work"], "nothing saved")
  assert.equal(await claudeSetup(["--claude", "--account", "relative"], io), 2)
  assert.equal(await claudeSetup(["--claude", "--no-account", "~/.claude-work"], io), 0)
  assert.deepEqual(saved.claude, { command: FAKE })
})

test("account folders: ~/ is your home even without HOME; the setup command compares folders on disk, takes one at a time, and drops one with nothing signed in", async () => {
  const { accountFolder, accountEnv } = await import("../src/index.js")
  assert.equal(accountFolder("~/.claude-work", {}), path.join(os.homedir(), ".claude-work"))
  assert.equal(accountFolder("/srv/c/./c2", {}), "/srv/c/c2")
  assert.equal(accountFolder("/srv/c/../c2", {}), "/srv/c/../c2", "not there: .. kept as written")
  assert.deepEqual(accountEnv({ PATH: "/bin", HOME: "/h", CLAUDE_CONFIG_DIR: "/pool", ANTHROPIC_API_KEY: "k" }, "~/.w"), { PATH: "/bin", HOME: "/h", CLAUDE_CONFIG_DIR: "/h/.w" })
  const { claudeSetup } = await import("../src/cli.js")
  let saved = { claude: { command: FAKE, accounts: ["~/.claude-work"] } }
  const lines = []
  const io = (more = {}) => ({ readConfig: () => saved, writeConfig: (next) => (saved = next), env: env({ HOME: "/h", ...more }), log: (line) => lines.push(line), error: (line) => lines.push(`E ${line}`) })
  assert.equal(await claudeSetup(["--claude", "--account", "/h/.claude-work"], io()), 0)
  assert.deepEqual(saved.claude.accounts, ["~/.claude-work"], "the same folder by its full path is not added twice")
  assert.equal(await claudeSetup(["--claude", "--account", "~/.a", "--account", "~/.b"], io()), 2)
  assert.equal(await claudeSetup(["--claude", "--account", "/x"], io()), 2, "only a folder ghost.json takes")
  assert.equal(await claudeSetup(["--claude", "--account", "/h/.claude"], io()), 1, "your usual folder is not another sign-in")
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-claude-dots-"))
  try {
    fs.mkdirSync(path.join(tree, "real", "deep"), { recursive: true })
    fs.symlinkSync(path.join(tree, "real", "deep"), path.join(tree, "link"))
    // link/.. is real/ on disk; taken before the link it would be the tree itself.
    assert.equal(accountFolder(path.join(tree, "link") + "/..", {}), fs.realpathSync(path.join(tree, "real")), "\"..\" after links, as the file system takes it")
    assert.equal(accountFolder(`${tree}/missing/../real`, {}), `${tree}/missing/../real`, "a missing folder's .. never lands on another folder")
  } finally {
    fs.rmSync(tree, { recursive: true, force: true })
  }
  saved = { claude: { command: FAKE, accounts: ["~/.claude-work", "~/.out"] } }
  assert.equal(await claudeSetup(["--claude", "--account", "/h/.out"], io({ FAKE_CLAUDE_SIGNED_OUT: "/h/.out" })), 1, "an alias of a signed-out one is checked too")
  saved = { claude: { command: FAKE, accounts: ["~/.claude-work"] } }
  const real = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-claude-acct-"))
  try {
    fs.symlinkSync(real, `${real}-link`)
    assert.equal(accountFolder(`${real}-link`, {}), fs.realpathSync(real), "a link is the same sign-in")
  } finally {
    fs.rmSync(`${real}-link`, { force: true })
    fs.rmSync(real, { recursive: true, force: true })
  }
  assert.equal(await claudeSetup(["--claude", "--no-account", "~/.nope"], io()), 1)
  assert.match(lines.at(-1), /is not one of your Claude sign-ins/)
  assert.equal(await claudeSetup(["--claude", "--no-account", "/h/.claude-work"], io({ FAKE_CLAUDE_AUTH: "none" })), 0, "no working sign-in needed to drop one")
  assert.deepEqual(saved.claude, { command: FAKE })
  assert.match(lines.join("\n"), /None of your Claude sign-ins works now/)
})

test("text ghost sends to Claude Code names no file and runs no command, and what comes back is as the model wrote it", async () => {
  const { plainMentions, plainMention, plainBack, plainBackDeep } = await import("../src/child.js")
  const Z = "\u200b"
  assert.equal(plainMention("see @~/.ssh/id_ed25519 and x@/etc/passwd, (@a) @\"b c\""), `see @${Z}~/.ssh/id_ed25519 and x@${Z}/etc/passwd, (@${Z}a) @${Z}"b c"`)
  assert.equal(plainMention("@start\n@next line"), `@${Z}start\n@${Z}next line`)
  assert.equal(plainMention("an @ alone, and @"), "an @ alone, and @", "an @ before a space or the end names nothing")
  assert.equal(plainMention(`@${Z}already`), `@${Z}already`, "not twice")
  assert.equal(plainMention("/config set model x"), `${Z}/config set model x`)
  assert.equal(plainMention("  /add-dir /"), `  ${Z}/add-dir /`)
  assert.equal(plainMention("a/b and /c"), "a/b and /c", "only a / that starts the message")
  assert.deepEqual(plainMentions([{ type: "text", text: "@x" }, { type: "image", source: { data: "@x" } }, { type: "tool_result", content: "@x" }]), [{ type: "text", text: `@${Z}x` }, { type: "image", source: { data: "@x" } }, { type: "tool_result", content: "@x" }])
  for (const text of ["@property\ndef x(): pass", "/usr/bin @ten @@twice", "@Override public void run()", "  /x @y"]) assert.equal(plainBack(plainMention(text)), text, text)
  assert.deepEqual(plainBackDeep({ path: "a.py", edits: [{ new: `@${Z}property` }], n: 1 }), { path: "a.py", edits: [{ new: "@property" }], n: 1 })
})

test("every message to Claude Code goes through the one gate", () => {
  const source = fs.readFileSync(new URL("../src/child.js", import.meta.url), "utf8")
  const writes = source.match(/stdin\.write\(/g) ?? []
  assert.equal(writes.length, 1, "one place writes to Claude Code's input")
  assert.match(source, /say: \(content\) => child\.stdin\.write\(`\$\{JSON\.stringify\(\{ type: "user", message: \{ role: "user", content: plainMentions\(content\) \}/)
  assert.match(source, /CLAUDE_CODE_DISABLE_ATTACHMENTS: "1"/)
  for (const other of ["../src/bridge.mjs", "../src/index.js", "../src/cli.js", "../src/opencode.js", "../../../adapters/opencode/lib/claude.js"]) assert.doesNotMatch(fs.readFileSync(new URL(other, import.meta.url), "utf8"), /stdin\.write\(|stdin\.end\(\S/, other)
})
