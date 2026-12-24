// Your own Claude Code as a child engine: found, asked whether it is signed in, never enabled by itself.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { JOBS, resolve, validateRegistry } from "../../jobs/src/index.js"
import { boxEnds, claudeArgs } from "../src/child.js"
import { childEnv, claudeBehindLead, claudeConfig, claudeModel, claudeStatus, createClaudeChild, findClaude, LEAD_CHAIN, systemText, validateClaude, withLead } from "../src/index.js"
import { claudeProvider } from "../src/opencode.js"
import { tempDir } from "../../../test/temp.js"
import { requireSealed } from "../../../test/sealed.js"

// It starts and signals processes: only in CI or a pid namespace of its own.
requireSealed(import.meta.url)

const FAKE = fileURLToPath(new URL("./fake-claude.mjs", import.meta.url))
const env = (more = {}) => ({ PATH: process.env.PATH, ...more })

test("off until ghost.json connects it; a bad setting is refused", () => {
  assert.equal(claudeConfig({}), null)
  assert.equal(claudeConfig({ claude: false }), null)
  assert.deepEqual(claudeConfig({ claude: true }), { command: "claude", lead: false, accounts: [], sandbox: null })
  assert.deepEqual(claudeConfig({ claude: { command: "/opt/claude" } }), { command: "/opt/claude", lead: false, accounts: [], sandbox: null })
  assert.deepEqual(claudeConfig({ claude: { accounts: ["~/.claude-work"] } }).accounts, ["~/.claude-work"])
  for (const good of [undefined, true, false, {}, { command: "claude" }, { accounts: [] }, { accounts: ["~/.claude-work", "/srv/claude-2"] }]) assert.deepEqual(validateClaude(good), [])
  for (const bad of ["yes", [], { token: "x" }, { command: "" }, { apiKey: true }, { lead: 1 }, { accounts: "~/.c" }, { accounts: ["relative"] }, { accounts: ["~/.a", "~/.a"] }, { accounts: [""] }]) assert.equal(validateClaude(bad).length, 1)
})

test("only a claude.ai login made on this computer counts: no API key, helper, token or cloud provider", async () => {
  assert.match((await claudeStatus({ command: "no-such-claude" }, { env: env() })).why, /there is no no-such-claude program/)
  const status = (more) => claudeStatus({ command: FAKE }, { env: env(more) })
  const { identity, ...rest } = await status({})
  assert.deepEqual(rest, { ready: true, file: FAKE, version: "2.1.350", method: "claude.ai", why: null })
  assert.equal(identity.split("\0")[0], FAKE)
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

test("the Lead runs on Claude first only when you say so, and never over a chain you wrote", () => {
  assert.ok(LEAD_CHAIN.every((rung) => !rung.startsWith("CC:") || claudeModel(rung.slice(3))))
  for (const config of [{}, { claude: true }, { claude: false, fallover: {} }]) assert.equal(withLead(config), config)
  assert.deepEqual(withLead({ claude: { lead: true }, fallover: { holdMs: 5, chains: { scout: ["local"] } } }).fallover, { holdMs: 5, chains: { scout: ["local"], lead: LEAD_CHAIN } })
  assert.deepEqual(withLead({ claude: { lead: true }, fallover: false }).fallover, { enabled: false, chains: { lead: LEAD_CHAIN } })
  const own = { claude: { lead: true }, fallover: { chains: { lead: ["local"] } } }
  assert.equal(withLead(own), own)
  assert.equal(LEAD_CHAIN.filter((rung) => rung.startsWith("chatgpt-")).length, 1, "one model of a plan: a second runs out with it")
})

test("a Lead on ChatGPT with no other plan behind it is told how Claude takes over, and nobody else is", () => {
  const chain = ["chatgpt-main", "CC:opus-5.5", "local"]
  const say = (more) => claudeBehindLead({ chain, model: "lab/chatgpt-main", ...more })
  assert.match(say(), /no other plan takes over.*: ghost setup --claude$/)
  assert.match(say({ user: { models: { "chatgpt-main": "gpt-6.2-sol" } }, model: "lab/gpt-6.2-sol" }), /ghost setup --claude$/)
  assert.match(say({ claude: { ready: false, why: "Claude Code is not signed in: run claude and sign in there (/login)" } }), /not signed in: run claude and sign in there/)
  const account = { models: { "chatgpt-main": "openai/gpt-6.2-sol" }, servers: { openai: { account: "openai" }, copilot: { account: "github-copilot" } } }
  assert.match(say({ user: account, model: "openai/gpt-6.2-sol", chain: [...chain, "openai/gpt-6.2-sol"] }), /ghost setup --claude$/)
  for (const [why, more] of Object.entries({
    "Claude is signed in": { claude: { ready: true } },
    "no model plays the Lead": { model: null },
    "it runs on your own model": { model: "lab/hive" },
    "the role is on a server of yours": { user: { models: { "chatgpt-main": "desk/qwen3:8b" }, servers: { desk: { url: "http://desk" } } }, model: "desk/qwen3:8b" },
    "you wrote a chain without Claude": { chain: ["chatgpt-main", "local"] },
    "Copilot takes over": { user: account, model: "openai/gpt-6.2-sol", chain: [...chain, "copilot/gpt-6.2-sol"] },
  })) assert.equal(say(more), null, why)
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
    import { createClaudeChild, programIdentity } from ${JSON.stringify(child)}
    const program = await createClaudeChild({ file: ${JSON.stringify(FAKE)}, identity: programIdentity(${JSON.stringify(FAKE)}), model: "opus-5.5", system: "s", tools: [], env: { PATH: process.env.PATH, XDG_RUNTIME_DIR: ${JSON.stringify(base)} }, on: () => {} })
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

test("a message to Claude Code: text and pictures only, and a leading / reaches the model as text", async () => {
  const { userContent, asText } = await import("../src/child.js")
  const Z = "\u200b"
  assert.equal(asText("/config set model x"), `${Z}/config set model x`)
  assert.equal(asText("  /add-dir /"), `  ${Z}/add-dir /`)
  assert.equal(asText("a/b and /c, @property and me@here"), "a/b and /c, @property and me@here", "everything else as it is")
  const picture = { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } }
  assert.deepEqual(userContent([{ type: "text", text: "/x" }, picture, { type: "text", text: "/y" }]), [{ type: "text", text: `${Z}/x` }, picture, { type: "text", text: "/y" }])
  assert.deepEqual(userContent([picture, { type: "text", text: "  " }, { type: "text", text: "/y" }]), [picture, { type: "text", text: "  " }, { type: "text", text: `${Z}/y` }], "the first text with something in it")
  for (const block of [{ type: "image", source: { type: "url", url: "file:///etc/passwd" } }, { type: "document", source: {} }, { type: "tool_result", content: "x" }, "text", null]) assert.throws(() => userContent([block]), /text and pictures only/)
  assert.throws(() => userContent({ type: "text" }), /text or a list/)
})

test("every message to Claude Code goes through the one gate, and the program is told to open nothing a message names", () => {
  const source = fs.readFileSync(new URL("../src/child.js", import.meta.url), "utf8")
  assert.equal((source.match(/stdin\.write\(/g) ?? []).length, 1, "one place writes to Claude Code's input")
  assert.match(source, /say: \(content\) => drained\(child\.stdin, child\.stdin\.write\(`\$\{JSON\.stringify\(\{ type: "user", message: \{ role: "user", content: userContent\(content\) \}/)
  assert.match(source, /CLAUDE_CODE_DISABLE_ATTACHMENTS: "1"/)
  assert.match(source, /env: \{ \.\.\.env, \.\.\.CHILD_ENV \}/, "and nothing the caller passes can turn that off")
  // The other writer is textOnly's check (index.js), which talks to a program of its own, with its own made-up text.
  const index = fs.readFileSync(new URL("../src/index.js", import.meta.url), "utf8")
  assert.equal((index.match(/stdin\.(write|end)\(\S/g) ?? []).length, 1)
  assert.match(index, /child\.stdin\.end\(message\(asked\[0\]\) \+ message\(\[\{ type: "text", text: asked\[1\] \}\]\) \+ message\(/)
  for (const other of ["../src/bridge.mjs", "../src/cli.js", "../src/opencode.js", "../../../adapters/opencode/lib/claude.js"]) assert.doesNotMatch(fs.readFileSync(new URL(other, import.meta.url), "utf8"), /stdin\.write\(|stdin\.end\(\S/, other)
})

test("Claude Code is used only when it keeps a message to text: checked once per program and version, with no sign-in", async (t) => {
  const { textOnly } = await import("../src/index.js")
  // The check gives the program a home and settings of its own, so each variant of the stand-in is its own program.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-claude-variants-"))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const variant = (name, vars) => {
    const file = path.join(dir, name)
    fs.writeFileSync(file, `#!/bin/sh\n${vars} exec "${process.execPath}" "${FAKE}" "$@"\n`, { mode: 0o755 })
    return file
  }
  const ok = await claudeStatus({ command: FAKE }, { env: env() })
  assert.equal(ok.ready, true, ok.why)
  const opens = await claudeStatus({ command: variant("opens", "FAKE_CLAUDE_EXPANDS=1") }, { env: env() })
  assert.equal(opens.ready, false)
  assert.match(opens.why, /opens what a message names with @ \(absolute, home, relative, quoted, folder\)/)
  const silent = await claudeStatus({ command: variant("silent", "FAKE_CLAUDE_ASKS_NOTHING=1") }, { env: env() })
  assert.equal(silent.ready, false)
  assert.match(silent.why, /could not check/)
  const later = variant("later", "")
  fs.writeFileSync(later, `#!/bin/sh\n[ -e "${path.join(dir, "fixed")}" ] || export FAKE_CLAUDE_ASKS_NOTHING=1\nexec "${process.execPath}" "${FAKE}" "$@"\n`)
  assert.equal((await textOnly(later, "2.1.350", { env: env() })).ok, false)
  fs.writeFileSync(path.join(dir, "fixed"), "")
  assert.equal((await textOnly(later, "2.1.350", { env: env() })).ok, true, "a check that could not tell is tried again")
  // The program ghost starts is the one checked, by its real path; one replaced under the same version is checked again.
  const link = path.join(dir, "linked")
  fs.symlinkSync(later, link)
  const linked = await claudeStatus({ command: link }, { env: env() })
  assert.equal(linked.file, fs.realpathSync(later))
  const swapped = variant("swapped", "")
  assert.equal((await textOnly(swapped, "2.1.350", { env: env() })).ok, true)
  fs.writeFileSync(swapped, `#!/bin/sh\nFAKE_CLAUDE_EXPANDS=1 exec "${process.execPath}" "${FAKE}" "$@"\n# replaced\n`)
  assert.equal((await textOnly(swapped, "2.1.350", { env: env() })).opened, true, "a program replaced in place is checked again")
  // Ready, then replaced before a session starts it: not started.
  const ready = variant("ready", "")
  const status = await claudeStatus({ command: ready }, { env: env() })
  assert.equal(status.ready, true, status.why)
  assert.equal(typeof status.identity, "string")
  await assert.rejects(createClaudeChild({ file: status.file, model: "haiku-4.5", system: "s", tools: [], env: env(), on: () => {} }), /only a Claude Code it has checked/, "not without the check's identity")
  fs.appendFileSync(ready, "# updated\n")
  await assert.rejects(createClaudeChild({ file: status.file, identity: status.identity, model: "haiku-4.5", system: "s", tools: [], env: env(), on: () => {} }), /changed since ghost checked it/)
  // A check that doesn't end in time is not known: not used, and tried again.
  const slow = variant("slow", "sleep 5;")
  const timed = await textOnly(slow, "2.1.350", { env: env(), timeoutMs: 300 })
  assert.deepEqual([timed.ok, timed.opened], [false, false])
  assert.match(timed.why, /did not end in time|did not reach/)
})

test("the MCP side under load: requests the program sends while ghost's replies can't go out wait their turn, and all are answered in order", async (t) => {
  const { createClaudeChild, programIdentity } = await import("../src/child.js")
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-mcp-load-"))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  // A program that asks for the tool list 40 times at once, reads nothing for a while, then reads every answer.
  const program = path.join(dir, "flood")
  fs.writeFileSync(program, `#!${process.execPath}
const fs = require("node:fs"), net = require("node:net")
const flag = (name) => process.argv[process.argv.indexOf(name) + 1]
const config = JSON.parse(fs.readFileSync(flag("--mcp-config"), "utf8")).mcpServers.ghost
const socket = net.connect(config.args[1])
socket.pause()
socket.on("connect", () => {
  for (let i = 0; i < 40; i++) socket.write(JSON.stringify({ jsonrpc: "2.0", id: i, method: "tools/list" }) + "\\n")
  setTimeout(() => {
    let text = "", ids = []
    socket.setEncoding("utf8")
    socket.on("data", (chunk) => {
      text += chunk
      let at
      while ((at = text.indexOf("\\n")) >= 0) { ids.push(JSON.parse(text.slice(0, at)).id); text = text.slice(at + 1) }
      if (ids.length === 40) { process.stdout.write(JSON.stringify({ type: "result", subtype: "success", result: ids.join(",") }) + "\\n"); process.exit(0) }
    })
    socket.resume()
  }, 500)
})
`, { mode: 0o755 })
  const tools = Array.from({ length: 50 }, (_, i) => ({ name: `tool${i}`, description: "d".repeat(19_000), inputSchema: { type: "object" } }))
  const seen = []
  const child = await createClaudeChild({ file: program, identity: programIdentity(program), model: "haiku-4.5", system: "s", tools, env: { PATH: process.env.PATH }, on: (event) => seen.push(event) })
  for (let i = 0; i < 300 && !seen.some((event) => event.type === "message"); i++) await new Promise((resolve) => setTimeout(resolve, 50))
  child.stop()
  const result = seen.find((event) => event.type === "message")?.message
  assert.equal(result?.result, Array.from({ length: 40 }, (_, i) => i).join(","))
})

test("the sandbox's Claude sign-in: a folder of its own, signed in, with nothing of yours in it; set and dropped with ghost setup", async (t) => {
  const { sandboxFolderWhy } = await import("../src/index.js")
  const { claudeSetup } = await import("../src/cli.js")
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-sandbox-sign-in-"))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const at = (...parts) => path.join(home, ...parts)
  for (const dir of [".claude", ".claude-work", ".claude-sandbox", "used", "empty"]) fs.mkdirSync(at(dir))
  for (const dir of [".claude", ".claude-work", ".claude-sandbox", "used"]) fs.writeFileSync(at(dir, ".credentials.json"), "{}")
  fs.writeFileSync(at("used", "CLAUDE.md"), "my notes")
  fs.mkdirSync(at("used", "skills", "mine"), { recursive: true })
  // The Claude box leaves empty ones where it hides such things: those are the sandbox's own.
  fs.writeFileSync(at(".claude-sandbox", "settings.json"), "")
  fs.mkdirSync(at(".claude-sandbox", "projects"))
  const e = { HOME: home, PATH: process.env.PATH }
  const config = { claude: { accounts: ["~/.claude-work"] } }
  assert.match(sandboxFolderWhy("~/.claude", config, e), /your usual Claude Code folder/)
  assert.match(sandboxFolderWhy(at(".claude-work"), config, e), /one of your Claude plan folders/)
  assert.match(sandboxFolderWhy("~/used", config, e), /holds things that are not the sandbox's \(CLAUDE.md, skills\)/)
  // Anything Claude Code and the box don't put there, a link, or a sign-in with a second name elsewhere.
  fs.mkdirSync(at("odd"))
  fs.writeFileSync(at("odd", ".credentials.json"), "{}")
  fs.writeFileSync(at("odd", "notes.txt"), "mine")
  assert.match(sandboxFolderWhy("~/odd", config, e), /not the sandbox's \(notes.txt\)/)
  fs.rmSync(at("odd", "notes.txt"))
  fs.symlinkSync(at(".ssh"), at("odd", "debug"))
  assert.match(sandboxFolderWhy("~/odd", config, e), /not the sandbox's \(debug\)/)
  fs.rmSync(at("odd", "debug"))
  fs.linkSync(at("odd", ".credentials.json"), at("second-name"))
  assert.match(sandboxFolderWhy("~/odd", config, e), /not a plain file of that folder alone/)
  fs.rmSync(at("second-name"))
  assert.equal(sandboxFolderWhy("~/odd", config, e), null)
  // Something appearing later under names the box gives it empty is a sign of use: refused, as is a folder that
  // can't be looked into. Claude Code's runtime folders may hold its own.
  for (const [name, make] of [["projects", () => fs.writeFileSync(at("odd", "projects", "p.jsonl"), "x")], ["history.jsonl", () => fs.writeFileSync(at("odd", "history.jsonl"), "x")], ["sessions", () => fs.writeFileSync(at("odd", "sessions", "s"), "x")]]) {
    fs.mkdirSync(at("odd", "projects"), { recursive: true })
    fs.mkdirSync(at("odd", "sessions"), { recursive: true })
    make()
    assert.match(sandboxFolderWhy("~/odd", config, e), new RegExp(`not the sandbox's \\(${name.replace(".", "\\.")}\\)`), name)
    fs.rmSync(at("odd", name), { recursive: true, force: true })
  }
  fs.mkdirSync(at("odd", "debug"))
  fs.writeFileSync(at("odd", "debug", "log.txt"), "Claude Code's own")
  assert.equal(sandboxFolderWhy("~/odd", config, e), null)
  if (process.getuid?.() !== 0) {
    fs.mkdirSync(at("odd", "todos"))
    fs.chmodSync(at("odd", "todos"), 0)
    assert.match(sandboxFolderWhy("~/odd", config, e), /not the sandbox's \(todos\)/)
    fs.chmodSync(at("odd", "todos"), 0o700)
  }
  assert.match(sandboxFolderWhy("~/empty", config, e), /nothing is signed in/)
  assert.match(sandboxFolderWhy("~/nowhere", config, e), /there is no folder/)
  assert.equal(sandboxFolderWhy("~/.claude-sandbox", config, e), null)
  // Never your home, a folder above it, one in or above your Claude folders, or one that holds keys.
  fs.mkdirSync(at(".ssh"))
  fs.writeFileSync(at(".ssh", ".credentials.json"), "{}")
  fs.mkdirSync(at(".claude", "inner"))
  fs.writeFileSync(at(".claude", "inner", ".credentials.json"), "{}")
  fs.writeFileSync(at(".credentials.json"), "{}")
  assert.match(sandboxFolderWhy("~/", config, e), /your home folder or above it/)
  assert.match(sandboxFolderWhy("~", config, e), /your home folder or above it/)
  assert.match(sandboxFolderWhy("/", config, e), /your home folder or above it/)
  assert.match(sandboxFolderWhy("~/.ssh", config, e), /would let in your SSH keys/)
  assert.match(sandboxFolderWhy("~/.claude/inner", config, e), /your usual Claude Code folder, or in it or above it/)
  let saved = { claude: { command: FAKE } }
  const lines = []
  // The stand-in program is in this repository: here the repository whose programs aren't run is another one.
  const io = { readConfig: () => saved, writeConfig: (next) => (saved = next), env: env({ HOME: home }), log: (line) => lines.push(line), error: (line) => lines.push(`E ${line}`), repository: home }
  assert.equal(await claudeSetup(["--claude", "--sandbox-account", "~/used"], io), 1)
  assert.match(lines.at(-1), /^E ghost: not set: ~\/used holds things that are not the sandbox's/)
  assert.equal(await claudeSetup(["--claude", "--sandbox-account", "~/.claude-sandbox"], io), 0)
  assert.deepEqual(saved, { claude: { command: FAKE, sandbox: "~/.claude-sandbox" } })
  assert.ok(lines.some((line) => /a second sign-in of your Claude account, for the sandbox alone: sign it out at claude.ai/.test(line)))
  // A plan folder can't be added where the sandbox's sign-in is.
  assert.equal(await claudeSetup(["--claude", "--account", "~/.claude-sandbox"], io), 1)
  assert.match(lines.at(-1), /^E ghost: ~\/.claude-sandbox not added: it is the sandbox's sign-in folder/)
  assert.equal(await claudeSetup(["--claude", "--no-sandbox-account"], io), 0)
  assert.deepEqual(saved, { claude: { command: FAKE } })
})

// ghost --sandbox, and so the sandbox's sign-in, is Linux only: this test's paths are Linux paths.
test("ghost setup --claude --sandbox-sign-in: Claude Code is started in the folder from an empty one; what signing in leaves that the folder may not hold is taken out, and nothing else", { skip: process.platform !== "linux" && "the sandbox is Linux only" }, async (t) => {
  const { claudeSetup } = await import("../src/cli.js")
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-sandbox-login-"))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  let started = null
  // As Claude Code's first start and a sign-in leave a folder (seen against a stand-in, not a real account): its
  // settings with a theme, a backup, its sign-in, and the /login typed and a session's folder.
  const startClaude = (file, options) => {
    started = { file, cwd: options.cwd, inCwd: fs.readdirSync(options.cwd), env: options.env }
    const at = (...parts) => path.join(options.env.CLAUDE_CONFIG_DIR, ...parts)
    fs.writeFileSync(at(".credentials.json"), "{}")
    fs.writeFileSync(at(".claude.json"), "{}")
    fs.writeFileSync(at("settings.json"), JSON.stringify({ theme: "dark" }))
    fs.mkdirSync(at("backups"))
    fs.writeFileSync(at("backups", ".claude.json.backup.1"), "{}")
    fs.writeFileSync(at("history.jsonl"), JSON.stringify({ display: "/login" }) + "\n")
    fs.mkdirSync(at("projects", "-tmp-x"), { recursive: true })
    fs.writeFileSync(at("projects", "-tmp-x", "s.jsonl"), "{}")
    return { status: 0 }
  }
  let saved = { claude: { command: FAKE } }
  const lines = []
  const io = { readConfig: () => saved, writeConfig: (next) => (saved = next), env: env({ HOME: home, ANTHROPIC_API_KEY: "kept-out", CLAUDE_CODE_OAUTH_TOKEN: "kept-out" }), log: (line) => lines.push(line), error: (line) => lines.push(`E ${line}`), startClaude, repository: home }
  assert.equal(await claudeSetup(["--claude", "--sandbox-sign-in"], io), 0, lines.join("\n"))
  assert.deepEqual(saved, { claude: { command: FAKE, sandbox: "~/.claude-sandbox" } })
  assert.deepEqual(started.inCwd, [], "started from an empty folder")
  assert.equal(started.env.CLAUDE_CONFIG_DIR, path.join(home, ".claude-sandbox"))
  assert.ok(!("ANTHROPIC_API_KEY" in started.env) && !("CLAUDE_CODE_OAUTH_TOKEN" in started.env), "none of your ANTHROPIC_* or CLAUDE* settings")
  assert.ok(!fs.existsSync(started.cwd), "the empty folder is gone")
  assert.deepEqual(fs.readdirSync(path.join(home, ".claude-sandbox")).sort(), [".claude.json", ".credentials.json", "backups", "settings.json"], "history.jsonl and projects/ out, nothing else")
  // A settings.json with more than the theme is a sign the folder is used for more.
  fs.writeFileSync(path.join(home, ".claude-sandbox", "settings.json"), JSON.stringify({ theme: "dark", hooks: {} }))
  assert.equal(await claudeSetup(["--claude", "--sandbox-account", "~/.claude-sandbox"], io), 1)
  assert.match(lines.at(-1), /not the sandbox's \(settings.json\)/)
  // Not your usual folder, nor one in a folder with keys that isn't there yet, before Claude Code is started there
  // or anything is made.
  fs.mkdirSync(path.join(home, ".claude"))
  started = null
  assert.equal(await claudeSetup(["--claude", "--sandbox-sign-in", "~/.claude"], io), 1)
  fs.mkdirSync(path.join(home, ".ssh"))
  assert.equal(await claudeSetup(["--claude", "--sandbox-sign-in", "~/.ssh/claude"], io), 1)
  assert.ok(!fs.existsSync(path.join(home, ".ssh", "claude")), "nothing was made there")
  assert.equal(started, null)
  // A folder of yours is refused as it is: its history and sessions stay.
  fs.mkdirSync(path.join(home, "mine", "projects", "p"), { recursive: true })
  fs.writeFileSync(path.join(home, "mine", "projects", "p", "s.jsonl"), "mine")
  fs.writeFileSync(path.join(home, "mine", "history.jsonl"), "mine")
  assert.equal(await claudeSetup(["--claude", "--sandbox-sign-in", "~/mine"], io), 1)
  assert.equal(started, null)
  assert.equal(fs.readFileSync(path.join(home, "mine", "history.jsonl"), "utf8"), "mine")
  assert.ok(fs.existsSync(path.join(home, "mine", "projects", "p", "s.jsonl")))
})

test("the program for anything of the sandbox's: a whole path or a bare name on PATH's whole folders, never one in the repository", async (t) => {
  const { trustedClaude } = await import("../src/index.js")
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-trusted-claude-"))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  for (const sub of ["repo/.git", "repo/bin", "bin"]) fs.mkdirSync(path.join(dir, sub), { recursive: true })
  for (const file of ["repo/bin/claude", "bin/claude"]) fs.writeFileSync(path.join(dir, file), "#!/bin/sh\n", { mode: 0o755 })
  const env = { HOME: dir, PATH: ["relative/bin", path.join(dir, "bin")].join(path.delimiter) }
  assert.match(trustedClaude("bin/claude", { env, within: path.join(dir, "repo") }).why, /whole path/)
  assert.deepEqual(trustedClaude("claude", { env, within: path.join(dir, "repo") }), { file: fs.realpathSync(path.join(dir, "bin/claude")) })
  assert.match(trustedClaude(path.join(dir, "repo/bin/claude"), { env, within: path.join(dir, "repo") }).why, /in this repository/)
  assert.match(trustedClaude("claude", { env: { ...env, PATH: path.join(dir, "repo/bin") }, within: path.join(dir, "repo") }).why, /in this repository/)
  assert.match(trustedClaude("claude", { env, within: path.join(dir, "repo"), files: () => [path.join(dir, "repo/bin/claude")] }).why, /in this repository/, "nor one that starts one from there")
  assert.match(trustedClaude("claude", { env: { ...env, PATH: "relative/bin" }, within: null }).why, /no claude program on your PATH's whole folders/)
})

test("sandbox setup runs no program it would not take, asks nothing of your other sign-ins, and makes nothing past a link", async (t) => {
  const { claudeSetup } = await import("../src/cli.js")
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-sandbox-setup-"))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  for (const sub of ["repo/.git", "repo/bin", ".ssh"]) fs.mkdirSync(path.join(home, sub), { recursive: true })
  // A claude in the repository you are in, which says when it is run.
  const ran = path.join(home, "ran")
  const inRepo = path.join(home, "repo/bin/claude")
  fs.writeFileSync(inRepo, `#!/bin/sh\ntouch ${JSON.stringify(ran)}\nexit 1\n`, { mode: 0o755 })
  let started = null
  const startClaude = (file) => ((started = file), { status: 0 })
  let saved = { claude: { command: inRepo } }
  const lines = []
  const io = (more = {}) => ({ readConfig: () => saved, writeConfig: (next) => (saved = next), env: env({ HOME: home }), log: (line) => lines.push(line), error: (line) => lines.push(`E ${line}`), startClaude, repository: path.join(home, "repo"), ...more })
  assert.equal(await claudeSetup(["--claude", "--sandbox-sign-in"], io()), 1)
  assert.match(lines.at(-1), /a program in this repository/)
  assert.equal(await claudeSetup(["--claude", "--sandbox-account", "~/.claude-sandbox"], io()), 1)
  assert.ok(!fs.existsSync(ran) && started === null, "never run, not even to ask its version")
  // Arguments are all read before anything happens: a bad one after it starts nothing.
  saved = { claude: { command: FAKE } }
  assert.equal(await claudeSetup(["--claude", "--sandbox-sign-in", "--no-such-flag"], io({ repository: home })), 2)
  assert.equal(started, null)
  // A folder through a link to a folder with keys, not there yet: refused, nothing made there.
  fs.symlinkSync(path.join(home, ".ssh"), path.join(home, "keys"))
  assert.equal(await claudeSetup(["--claude", "--sandbox-sign-in", "~/keys/claude"], io({ repository: null })), 1)
  assert.match(lines.at(-1), /would let in your SSH keys/)
  assert.ok(!fs.existsSync(path.join(home, ".ssh", "claude")))
  // Nothing above it is made either.
  assert.equal(await claudeSetup(["--claude", "--sandbox-sign-in", "~/new/deeper/claude"], io({ repository: null })), 1)
  assert.ok(!fs.existsSync(path.join(home, "new")))
  assert.equal(started, null)
})

test("folders are placed one way on both sides of each check: links first, then \"..\", and a folder not there by its nearest real one", async (t) => {
  const { plannedFolder, sandboxFolderWhy } = await import("../src/index.js")
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ghost-placed-")))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const e = { HOME: home, PATH: process.env.PATH }
  for (const sub of [".ssh/inner", "real-plans", "elsewhere"]) fs.mkdirSync(path.join(home, sub), { recursive: true })
  fs.symlinkSync(path.join(home, ".ssh", "inner"), path.join(home, "link"))
  // An existing path with a link and "..": as the system takes it (into ~/.ssh), not as written (~).
  assert.equal(plannedFolder("~/link/..", e), path.join(home, ".ssh"))
  fs.mkdirSync(path.join(home, ".ssh", ".claude-sandbox"))
  fs.writeFileSync(path.join(home, ".ssh", ".claude-sandbox", ".credentials.json"), "{}")
  assert.match(sandboxFolderWhy("~/link/../.claude-sandbox", {}, e), /would let in your SSH keys/)
  // Not there: plain names only.
  assert.equal(plannedFolder("~/elsewhere/../x", e), null)
  assert.equal(plannedFolder("~/elsewhere/./x", e), null)
  assert.equal(plannedFolder("~/elsewhere/new", e), path.join(home, "elsewhere", "new"))
  // A link to nothing is not a folder that isn't there: it can't be placed, so it is refused.
  fs.symlinkSync(path.join(home, ".ssh", "nowhere"), path.join(home, "dangling"))
  assert.equal(plannedFolder("~/dangling", e), null)
  assert.equal(plannedFolder("~/dangling/below", e), null)
  assert.match(sandboxFolderWhy("~/dangling", {}, e, { allowMissing: true, allowUnsigned: true }), /not a plain folder name/)
  // A folder kept out that isn't there, under a home reached by a link, is placed where it would be.
  fs.symlinkSync(home, path.join(path.dirname(home), `${path.basename(home)}-link`))
  t.after(() => fs.rmSync(path.join(path.dirname(home), `${path.basename(home)}-link`), { force: true }))
  const linkedHome = { HOME: path.join(path.dirname(home), `${path.basename(home)}-link`), PATH: process.env.PATH }
  assert.match(sandboxFolderWhy(path.join(home, ".aws", "x"), {}, linkedHome, { allowMissing: true, allowUnsigned: true }), /would let in your cloud and cluster sign-ins/)
  // A folder kept out named with ".." through a link (here XDG_DATA_HOME): placed as the system would, not by its
  // name; one that can't be placed counts against every sandbox folder.
  fs.mkdirSync(path.join(home, "data-real", "inner"), { recursive: true })
  fs.symlinkSync(path.join(home, "data-real", "inner"), path.join(home, "data-link"))
  const dataHome = { ...e, XDG_DATA_HOME: `${home}/data-link/..` }
  assert.match(sandboxFolderWhy(path.join(home, "data-real", "keyrings"), {}, dataHome, { allowMissing: true, allowUnsigned: true }), /would let in/)
  // Both places such a name can mean, when both are there: the system's (data-real/keyrings) and the one ghost's own
  // code makes of it by name (<home>/keyrings). Each is refused.
  fs.mkdirSync(path.join(home, "data-real", "keyrings"))
  fs.mkdirSync(path.join(home, "keyrings"))
  // ghost's own folder under that name is there too, so that it places and is not what refuses them.
  fs.mkdirSync(path.join(home, "data-real", "ghost-shift"))
  for (const both of [path.join(home, "data-real", "keyrings"), path.join(home, "keyrings")]) assert.match(sandboxFolderWhy(both, {}, dataHome, { allowMissing: true, allowUnsigned: true }), /would let in/, both)
  // A plan folder that isn't there yet, named through a link, still covers the sandbox's folder it would be.
  fs.symlinkSync(path.join(home, "real-plans"), path.join(home, "plans-link"))
  assert.match(sandboxFolderWhy("~/real-plans/work", { claude: { accounts: ["~/plans-link/work"] } }, e, { allowMissing: true, allowUnsigned: true }), /one of your Claude plan folders/)
  // A plan folder that can't be placed (not there, and not plain) is never taken to be somewhere else.
  assert.match(sandboxFolderWhy("~/real-plans/work", { claude: { accounts: ["~/plans-link/./work"] } }, e, { allowMissing: true, allowUnsigned: true }), /one of your Claude plan folders/)
  // Adding a plan where the sandbox's folder would be, named another way, is refused before anything is asked.
  const { claudeSetup } = await import("../src/cli.js")
  let saved = { claude: { command: FAKE, sandbox: "~/real-plans/work" } }
  const lines = []
  const io = { readConfig: () => saved, writeConfig: (next) => (saved = next), env: env({ HOME: home }), log: (line) => lines.push(line), error: (line) => lines.push(`E ${line}`), repository: null }
  assert.equal(await claudeSetup(["--claude", "--account", "~/plans-link/work"], io), 1)
  assert.match(lines.at(-1), /it is the sandbox's sign-in folder/)
})

// A process's start time (/proc stat field 22), or null.
function startOf(pid) {
  try {
    const raw = fs.readFileSync(`/proc/${pid}/stat`, "latin1")
    return Number(raw.slice(raw.lastIndexOf(")") + 2).split(" ")[19])
  } catch {
    return null
  }
}

// Whether a process has ended (gone, or a zombie not yet reaped), within `looks` × 50 ms.
async function ended(pid, looks = 40) {
  for (let i = 0; i < looks; i++) {
    let state = null
    try {
      const raw = fs.readFileSync(`/proc/${pid}/stat`, "latin1")
      state = raw.slice(raw.lastIndexOf(")") + 2).split(" ")[0]
    } catch {
      return true
    }
    if (state === "Z" || state === "X") return true
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return false
}

test("a stop ends a box whole, also what in it no longer follows bubblewrap, so the program's end is said and its place freed", { skip: process.platform !== "linux" && "Linux only" }, async () => {
  const base = tempDir("cc-box-stop-")
  const env = { PATH: process.env.PATH, XDG_RUNTIME_DIR: base }
  const status = await claudeStatus({ command: FAKE }, { env })
  assert.equal(status.ready, true, status.why)
  // A stand-in for bubblewrap: the box's first process runs in a session of its own (as a box set up when bubblewrap
  // was killed would be left), holds the program's output open, and bubblewrap names it on descriptor 3.
  const marker = path.join(base, "inner.pid")
  const box = {
    paths: (here) => here,
    command: ({ env: given }) => ({
      command: "/bin/sh",
      args: ["-c", `setsid sh -c 'echo $$ > "${marker}.part"; mv "${marker}.part" "${marker}"; exec sleep 60' & printf '{"child-pid": %s}\\n' $! >&3; exec 3>&-; wait`],
      env: given,
      infoFd: 3,
    }),
  }
  const events = []
  const child = await createClaudeChild({ file: status.file, identity: status.identity, model: "haiku-4.5", system: "s", tools: [], env, box, on: (event) => events.push(event) })
  for (let i = 0; i < 100 && !fs.existsSync(marker); i++) await new Promise((resolve) => setTimeout(resolve, 20))
  const inner = Number(fs.readFileSync(marker, "utf8"))
  assert.ok(Number.isInteger(inner) && inner > 1 && inner !== process.pid, `a pid of its own: ${inner}`)
  await new Promise((resolve) => setTimeout(resolve, 200))     // bubblewrap's word on descriptor 3 has been read
  child.stop()
  await new Promise((resolve) => setTimeout(resolve, 150))
  assert.equal(await ended(inner, 1), false, "not signalled at once: bubblewrap and its group first, the named process only if still needed")
  for (let i = 0; i < 100 && !events.some((event) => event.type === "exit"); i++) await new Promise((resolve) => setTimeout(resolve, 50))
  assert.ok(events.some((event) => event.type === "exit"), "its end was said: the relay frees its place")
  assert.ok(await ended(inner), "the box's first process was ended too, not left holding the output")
})

test("a box is ended only by signals that can't reach anything else: never pid 0 or 1, ghost or its group, a reused pid", () => {
  const sent = []
  // every pid has a start time that matches: only the pid rules can refuse the forbidden ones
  const starts = new Proxy({ 500: 7, 600: 9 }, { get: (known, pid) => known[pid] ?? 7 })
  const ends = (leader, inner, more = {}) =>
    boxEnds({ leader, inner: () => inner, start: (pid) => starts[pid], kill: (target, sig) => (sent.push([target, sig]), true), self: 100, group: () => 90, ...more })
  for (const pid of [0, 1, -5, 100, 90, 1.5, null, undefined]) {
    assert.equal(ends({ pid, start: 7 }, { pid, start: 7 }).group(), false, `group of ${pid}`)
    assert.equal(ends({ pid, start: 7 }, { pid, start: 7 }).inner(), false, `inner ${pid}`)
  }
  assert.deepEqual(sent, [], "none of those signalled")
  assert.equal(ends({ pid: 500, start: 8 }, null).group(), false, "the leader's start time changed: another process now")
  assert.equal(ends({ pid: 500, start: 7 }, null, { reaped: () => true }).group(), false, "bubblewrap reaped: its group isn't ours to name")
  assert.equal(ends({ pid: 500, start: 7 }, { pid: 600, start: 8 }).inner(), false, "the inner pid is another process now")
  assert.equal(ends({ pid: 500, start: 7 }, { pid: 600, start: null }).inner(), false, "no start time known: not signalled")
  assert.equal(boxEnds({ leader: { pid: 500, start: 7 }, inner: () => ({ pid: 600, start: 9 }), start: () => null, kill: () => true, self: 100, group: () => 90 }).inner(), false, "a start time that can't be read now: not signalled")
  assert.equal(ends({ pid: 500, start: 7 }, null).inner(), false, "bubblewrap named none")
  assert.deepEqual(sent, [])
  assert.equal(ends({ pid: 500, start: 7 }, { pid: 600, start: 9 }).group(), true)
  assert.equal(ends({ pid: 500, start: 7 }, { pid: 600, start: 9 }).inner(), true)
  assert.deepEqual(sent, [[-500, "SIGKILL"], [600, "SIGKILL"]], "the group bubblewrap leads, and the process it named")
})

test("with no word from bubblewrap (killed too early, an older one), its group and the 2 s release still free the place", { skip: process.platform !== "linux" && "Linux only" }, async () => {
  const base = tempDir("cc-box-noinfo-")
  const env = { PATH: process.env.PATH, XDG_RUNTIME_DIR: base }
  const status = await claudeStatus({ command: FAKE }, { env })
  assert.equal(status.ready, true, status.why)
  const run = async (script, { held = false } = {}) => {
    const marker = path.join(base, `${Math.random().toString(36).slice(2)}.pid`)
    const box = { paths: (here) => here, command: ({ env: given }) => ({ command: "/bin/sh", args: ["-c", script(marker)], env: given, infoFd: 3 }) }
    const events = []
    const child = await createClaudeChild({ file: status.file, identity: status.identity, model: "haiku-4.5", system: "s", tools: [], env, box, on: (event) => events.push(event) })
    for (let i = 0; i < 100 && !fs.existsSync(marker); i++) await new Promise((resolve) => setTimeout(resolve, 20))
    const holdBack = held
    const pid = Number(fs.readFileSync(marker, "utf8"))
    assert.ok(Number.isInteger(pid) && pid > 1 && pid !== process.pid, `a pid of its own: ${pid}`)
    if (holdBack) child.pause()      // ghost's reader can't take more just then (the relay's backpressure)
    child.stop()
    for (let i = 0; i < 160 && !events.some((event) => event.type === "exit"); i++) await new Promise((resolve) => setTimeout(resolve, 50))
    return { exit: events.find((event) => event.type === "exit"), held: pid, start: startOf(pid), letGo: child.streamsLetGo() }
  }
  // In bubblewrap's group (a box still being set up): ended with the group, its end said.
  const grouped = await run((marker) => `sh -c 'echo $$ > "${marker}.part"; mv "${marker}.part" "${marker}"; exec sleep 60' & wait`)
  assert.ok(grouped.exit, "its end was said")
  assert.equal(grouped.exit.leftover, undefined, "the program was seen to end")
  assert.ok(await ended(grouped.held), "the group's member was ended")
  // In a session of its own and never named, holding descriptor 3 too: the place is freed 2 s after bubblewrap ends,
  // said as a leftover.
  const away = await run((marker) => `setsid sh -c 'echo $$ > "${marker}.part"; mv "${marker}.part" "${marker}"; exec sleep 60' & wait`)
  assert.ok(away.exit, "its end was said")
  assert.equal(away.exit.leftover, true, "said as a leftover: the program may still be running")
  assert.equal(away.letGo, true, "its output and descriptor 3 were let go, though the leftover still holds them")
  // Held back by ghost when it was stopped: a stop reads the output again, so the place is still freed.
  const heldBack = await run((marker) => `setsid sh -c 'echo $$ > "${marker}.part"; mv "${marker}.part" "${marker}"; exec sleep 60' & wait`, { held: true })
  assert.equal(heldBack.exit?.leftover, true, "freed though its output was held back when it was stopped")
  // The test's own leftovers, named by their own markers, and only while each is still that process (its start time).
  for (const left of [away, heldBack]) {
    if (Number.isInteger(left.held) && left.held > 1 && left.held !== process.pid && left.start !== null && startOf(left.held) === left.start) {
      try {
        process.kill(left.held, "SIGKILL")
      } catch {}
    }
  }
})

test("while ghost holds a box's output back, the 2 s release waits, and counts its 2 s from when the output is read again", { skip: process.platform !== "linux" && "Linux only" }, async () => {
  const base = tempDir("cc-box-held-")
  const env = { PATH: process.env.PATH, XDG_RUNTIME_DIR: base }
  const status = await claudeStatus({ command: FAKE }, { env })
  assert.equal(status.ready, true, status.why)
  const marker = path.join(base, "holder.pid")
  // bubblewrap's stand-in leaves a holder of the output in a session of its own and ends by itself, unasked
  const box = { paths: (here) => here, command: ({ env: given }) => ({ command: "/bin/sh", args: ["-c", `setsid sh -c 'echo $$ > "${marker}.part"; mv "${marker}.part" "${marker}"; exec sleep 60' & sleep 0.3; exit 0`], env: given, infoFd: 3 }) }
  const events = []
  const child = await createClaudeChild({ file: status.file, identity: status.identity, model: "haiku-4.5", system: "s", tools: [], env, box, on: (event) => events.push({ ...event, at: Date.now() }) })
  child.pause()                                  // ghost's reader can't take more
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  try {
    await wait(3500)                             // bubblewrap ended long since; held back all along
    assert.equal(events.some((event) => event.type === "exit"), false, "never let go while held back")
    const resumed = Date.now()
    child.resume()
    for (let i = 0; i < 80 && !events.some((event) => event.type === "exit"); i++) await wait(50)
    const exit = events.find((event) => event.type === "exit")
    assert.equal(exit?.leftover, true, "then let go, said as a leftover")
    assert.ok(exit.at - resumed >= 2000, `2 s from the read, not from bubblewrap's end: ${exit.at - resumed} ms`)
  } finally {
    const pid = fs.existsSync(marker) ? Number(fs.readFileSync(marker, "utf8")) : 0
    let mine = false
    try {
      mine = fs.readFileSync(`/proc/${pid}/cmdline`, "latin1") === "sleep\u000060\u0000"   // still the test's own holder
    } catch {}
    if (mine && Number.isInteger(pid) && pid > 1 && pid !== process.pid) {
      try {
        process.kill(pid, "SIGKILL")
      } catch {}
    }
  }
})
