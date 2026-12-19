// Your own Claude Code program as a child engine, for the "CC:<model>" rungs of a job's chain.
//
// What ghost does: runs the `claude` program you installed, exactly as Anthropic published it, through its
// documented non-interactive mode (code.claude.com/docs/en/headless). You sign in to it yourself, with its
// own /login, on your own plan. What ghost never does: read, copy, keep or pass on Claude Code's sign-in; offer a
// Claude sign-in of its own; or send your plan's usage through a gateway. Whether it is signed in comes from
// its own `claude auth status`.
//
// Whose sign-in: the one you made on this computer with Claude Code's own /login, and nothing else. A token, key,
// address, cloud provider or configuration folder in the environment (every ANTHROPIC_* and CLAUDE* variable),
// and an API key helper or address in a settings file, yours or a repository's, never reach it.
//
// More than one plan: ghost.json "claude": { "accounts": ["~/.claude-work"] } names more Claude Code folders, each one
// you signed in to yourself with /login (`CLAUDE_CONFIG_DIR=~/.claude-work claude`, then /login). They come after
// your usual sign-in, in that order: when one plan runs out, the next one takes the session, and the CC: rungs fall
// to the rest of the chain only when every one is out. Each is checked like the first (`claude auth status`
// with that folder): a token or key there is refused the same way. The folder is the only variable ghost sets.
//
// Which model: Opus 5.5 and smaller (packages/jobs registry.js claudeModel); anything else is refused here too.
//
// Off until you connect it: `ghost setup --claude`, ghost.json "claude": true (or { "command", "lead" }). Code goes only to the models you
// connect, and a `claude` on PATH is not yet a yes.

import { execFile, spawn } from "node:child_process"
import crypto from "node:crypto"
import http from "node:http"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import { CHILD_ENV, claudeArgs, NO_SETTINGS } from "./child.js"
import { isKeyName } from "../../keys/src/index.js"

export { createClaudeChild, systemText, TOOL_PREFIX } from "./child.js"
export { claudeModel } from "../../jobs/src/registry.js"

export const CLAUDE_ENGINE = "claude-code"
// Flags the engine needs: --system-prompt-file with --tools "" and stream-json both ways.
export const MIN_VERSION = "2.1.0"
// The sign-ins `claude auth status` names (cli-reference, authMethod). Only a claude.ai login is your own plan's.
const METHOD_WORDS = { api_key: "an API key", api_key_helper: "an API key helper", oauth_token: "a token", third_party: "a cloud provider" }

// ghost.json "claude" -> null (off) or { command, lead, accounts } (accounts: your other Claude Code folders).
export function claudeConfig(config = {}) {
  const own = config.claude
  if (own === undefined || own === null || own === false) return null
  if (own === true) return { command: "claude", lead: false, accounts: [] }
  return { command: own.command ?? "claude", lead: own.lead === true, accounts: Array.isArray(own.accounts) ? own.accounts : [] }
}

// An account's folder on disk, always absolute: "~/" is your home folder (HOME, else the system's idea of it).
// A folder that exists is named by its real path, so a link to it is the same sign-in.
// The real path is asked of the system (realpath(3), not Node's own, which takes ".." before links), so ".." is
// taken after links, as the file system takes it.
export function accountFolder(folder, env = process.env) {
  const written = folder.startsWith("~/") ? `${env.HOME || os.homedir()}/${folder.slice(2)}` : folder
  try {
    return fs.realpathSync.native(written)
  } catch {
    // Not there (yet): a path with ".." is kept as written, so it can never turn into another, existing folder.
    return written.split(/[\\/]/).includes("..") ? written : path.resolve(written)
  }
}

// The environment for one of your sign-ins: childEnv's, plus the account's own folder (null: your usual one).
export function accountEnv(env = process.env, folder = null) {
  return accountEnvAt(env, folder ? accountFolder(folder, env) : null)
}

// The same for a folder already resolved (`accountFolder`), used as it is: the one that was checked.
export function accountEnvAt(env = process.env, dir = null) {
  return dir ? { ...childEnv(env), CLAUDE_CONFIG_DIR: dir } : childEnv(env)
}

// The Lead's chain with "lead": true: your Claude plan, then ChatGPT's, then Copilot's, then your own model.
export const LEAD_CHAIN = ["CC:opus-5.5", "chatgpt-main", "chatgpt-previous", "copilot-claude-main", "local"]

// ghost.json as the chains are read from it: with "lead": true the Lead gets LEAD_CHAIN, unless you wrote its
// chain yourself (`fallover.chains.lead`).
export function withLead(config = {}) {
  if (!claudeConfig(config)?.lead || config.fallover?.chains?.lead) return config
  const fallover = config.fallover === false ? { enabled: false } : (config.fallover ?? {})
  return { ...config, fallover: { ...fallover, chains: { ...(fallover.chains ?? {}), lead: LEAD_CHAIN } } }
}

// Problems with ghost.json's "claude" ([] when sound).
export function validateClaude(own) {
  const shape = '"claude" is true, false or { "command": "claude", "lead": false, "accounts": ["~/.claude-work"] }'
  if (own === undefined || own === null || typeof own === "boolean") return []
  if (typeof own !== "object" || Array.isArray(own)) return [shape]
  const folder = (v) => typeof v === "string" && (v.startsWith("/") || v.startsWith("~/")) && v.length > 2
  const accounts = (v) => Array.isArray(v) && v.every(folder) && new Set(v).size === v.length
  const known = { command: (v) => typeof v === "string" && v.trim() !== "", lead: (v) => typeof v === "boolean", accounts }
  return Object.entries(own).some(([key, value]) => !known[key]?.(value)) ? [shape] : []
}

// The program on disk: a path as it is, a name from PATH. null when there is none.
export function findClaude(command = "claude", env = process.env) {
  const runs = (file) => {
    try {
      fs.accessSync(file, fs.constants.X_OK)
      return fs.statSync(file).isFile()
    } catch {
      return false
    }
  }
  if (command.includes("/")) {
    const file = command.startsWith("~/") ? path.join(env.HOME ?? "", command.slice(2)) : path.resolve(command)
    return runs(file) ? file : null
  }
  for (const dir of (env.PATH ?? "").split(path.delimiter)) if (dir && runs(path.join(dir, command))) return path.join(dir, command)
  return null
}

// The environment the child gets: yours, without any variable that could give it a sign-in, an address, a
// provider, a model or a settings folder (all of ANTHROPIC_* and CLAUDE*), and without ghost's and OpenCode's own
// (gateway and server keys among them).
export function childEnv(env = process.env) {
  const out = {}
  for (const [name, value] of Object.entries(env)) {
    if (/^(ANTHROPIC_|CLAUDE|GHOST_|OPENCODE)/i.test(name) || isKeyName(name)) continue
    out[name] = value
  }
  return out
}

const run = (file, args, env, timeout) =>
  new Promise((resolve) => execFile(file, args, { env, timeout, encoding: "utf8" }, (error, stdout) => resolve({ code: error ? (typeof error.code === "number" ? error.code : 1) : 0, stdout: stdout ?? "" })))

const older = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number))
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0)
  return false
}

// Whether the engine can run now, from the program's own answers:
// { ready, file, version, method, why } (why: plain words when it is not ready). With accounts in ghost.json, also
// `accounts`: [{ folder, ready, method, why }], your usual sign-in first (folder null); ready when any one is.
export async function claudeStatus({ command = "claude", accounts = [] } = {}, { env = process.env, timeoutMs = 10_000 } = {}) {
  const file = findClaude(command, env)
  const none = { ready: false, file, version: null, method: null }
  if (!file) return { ...none, why: `there is no ${command} program here: install Claude Code, then run it once and sign in (/login)` }
  const own = childEnv(env)
  const versionRun = await run(file, ["--version"], own, timeoutMs)
  const version = versionRun.stdout.match(/\d+\.\d+\.\d+/)?.[0] ?? null
  if (!version) return { ...none, why: `${file} did not say its version` }
  if (older(version, MIN_VERSION)) return { ...none, version, why: `Claude Code ${version} is too old (needs ${MIN_VERSION} or later): run claude update` }
  const text = await textOnly(file, version, { env })
  if (!text.ok) return { ...none, version, why: text.why }
  const ignored = ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY", "CLAUDE_CONFIG_DIR"].filter((name) => env[name])
  const note = ignored.length ? ` (${ignored.join(", ")} in the environment ${ignored.length === 1 ? "is" : "are"} not used: ghost uses only your own sign-in on this computer)` : ""
  // One sign-in per folder on disk: your usual folder, and a folder named twice, count once.
  const seen = new Set([accountFolder("~/.claude", env)])
  accounts = accounts.filter((folder) => !seen.has(accountFolder(folder, env)) && seen.add(accountFolder(folder, env)))
  // Each folder is resolved once: the program is checked, and later started, in that same folder (`path`).
  const signIns = await Promise.all([null, ...accounts].map(async (folder) => {
    const dir = folder ? accountFolder(folder, env) : null
    return { ...(await signIn(file, accountEnvAt(env, dir), folder, timeoutMs, folder ? "" : note)), path: dir }
  }))
  const [usual] = signIns
  const ready = signIns.some((one) => one.ready)
  return { ready, file, version, method: usual.method, why: ready ? null : usual.why, ...(accounts.length ? { accounts: signIns } : {}) }
}

// One sign-in, from `claude auth status` with its environment: { folder, ready, method, why }.
async function signIn(file, env, folder, timeoutMs, note = "") {
  const statusRun = await run(file, [...NO_SETTINGS, "auth", "status"], env, timeoutMs)
  const where = folder ? `CLAUDE_CONFIG_DIR=${folder} claude` : "claude"
  let status
  try {
    status = JSON.parse(statusRun.stdout)
  } catch {
    return { folder, ready: false, method: null, why: `${where} auth status gave no answer ghost can read` }
  }
  const method = typeof status.authMethod === "string" ? status.authMethod : null
  if (!status.loggedIn) return { folder, ready: false, method, why: `Claude Code is not signed in${folder ? ` in ${folder}` : ""}: run ${where} and sign in there (/login)${note}` }
  if (method !== "claude.ai" || status.apiProvider !== "firstParty" || status.apiKeySource)
    return { folder, ready: false, method, why: `Claude Code${folder ? ` in ${folder}` : ""} is signed in with ${status.apiProvider === "firstParty" ? (METHOD_WORDS[method] ?? "something else") : "another provider"}, not with your own Claude plan: run ${where} and sign in there (/login)${note}` }
  return { folder, ready: true, method, why: null }
}

// Whether this Claude Code keeps a message to text: told to (CHILD_ENV's CLAUDE_CODE_DISABLE_ATTACHMENTS), it must
// not open a file or folder a message names with "@" and add it to what goes to the model. Checked as ghost starts
// it, against a stand-in model service on this computer with a made-up key and a home of its own, so no sign-in is
// used and nothing leaves the computer: { ok, why }. Every form of "@" seen to open something is tried: at the start,
// after a space or a new line, an absolute, "~/", relative or quoted path, a folder, in a message given as text and
// as a text block. Not ok when anything named reaches the service, or when the messages don't (it can't be told):
// ghost then doesn't use it. The check runs with an API key, real use with your claude.ai sign-in; that the switch
// works the same for both is Claude Code's, which the check can't see.
// Once per program file as it is on disk (path, version, size, modification time), so one replaced is checked again.
const textChecked = new Map()
export async function textOnly(file, version, { env = process.env, timeoutMs = 30_000 } = {}) {
  let stamp = ""
  try {
    const stat = fs.statSync(fs.realpathSync(file))
    stamp = `${stat.size}:${stat.mtimeMs}`
  } catch {}
  const key = `${file}\0${version}\0${stamp}`
  if (!textChecked.has(key)) textChecked.set(key, checkText(file, { env, timeoutMs }))
  const result = await textChecked.get(key)
  if (!result.ok && !result.opened) textChecked.delete(key)
  return result
}

async function checkText(file, { env, timeoutMs }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-claude-text-"))
  const at = (...parts) => path.join(dir, ...parts)
  const mark = () => `ghost-check-${crypto.randomBytes(12).toString("hex")}`
  const named = { absolute: mark(), home: mark(), relative: mark(), quoted: mark(), folder: mark() }
  const asked = [mark(), mark()]
  const bodies = []
  const service = http.createServer((request, response) => {
    let body = ""
    request.setEncoding("utf8")
    request.on("data", (chunk) => (body = (body + chunk).slice(-4_000_000)))
    request.on("end", () => {
      bodies.push(body)
      response.writeHead(400, { "content-type": "application/json" })
      response.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "ghost's check of Claude Code" } }))
    })
  })
  try {
    for (const sub of ["home", "home/folder", "config", "work"]) fs.mkdirSync(at(sub), { mode: 0o700 })
    fs.writeFileSync(at("home", "absolute.txt"), `${named.absolute}\n`)
    fs.writeFileSync(at("home", "home.txt"), `${named.home}\n`)
    fs.writeFileSync(at("work", "relative.txt"), `${named.relative}\n`)
    fs.writeFileSync(at("home", "with space.txt"), `${named.quoted}\n`)
    fs.writeFileSync(at("home", "folder", `${named.folder}.txt`), "\n")
    fs.writeFileSync(at("system.txt"), "Answer briefly.")
    fs.writeFileSync(at("mcp.json"), JSON.stringify({ mcpServers: {} }))
    await new Promise((resolve, reject) => (service.once("error", reject), service.listen(0, "127.0.0.1", resolve)))
    const own = { PATH: env.PATH ?? "/usr/bin:/bin", HOME: at("home"), CLAUDE_CONFIG_DIR: at("config"), ANTHROPIC_BASE_URL: `http://127.0.0.1:${service.address().port}`, ANTHROPIC_API_KEY: "sk-made-up-for-ghost-s-check", DISABLE_AUTOUPDATER: "1", ...CHILD_ENV }
    const child = spawn(file, claudeArgs({ model: "claude-haiku-4-5", mcpFile: at("mcp.json"), systemFile: at("system.txt") }), { cwd: at("work"), env: own, stdio: ["pipe", "ignore", "ignore"] })
    const ended = new Promise((resolve) => (child.on("exit", resolve), child.on("error", resolve)))
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs)
    child.stdin.on("error", () => {})
    const text = (ask) => `@${at("home", "absolute.txt")}\n${ask}\n@~/home.txt and @relative.txt, @"${at("home", "with space.txt")}" and @${at("home", "folder")}`
    const message = (content) => `${JSON.stringify({ type: "user", message: { role: "user", content }, parent_tool_use_id: null, session_id: "" })}\n`
    child.stdin.end(message(text(asked[0])) + message([{ type: "text", text: text(asked[1]) }]))
    await ended
    clearTimeout(timer)
    const opened = Object.entries(named).filter(([, marker]) => bodies.some((body) => body.includes(marker))).map(([form]) => form)
    if (opened.length) return { ok: false, opened: true, why: `this Claude Code opens what a message names with @ (${opened.join(", ")}), even when told not to, so ghost doesn't use it: run claude update` }
    if (!asked.every((marker) => bodies.some((body) => body.includes(marker)))) return { ok: false, opened: false, why: "ghost could not check that this Claude Code keeps a message to text (its messages did not reach a stand-in service), so it doesn't use it" }
    return { ok: true, opened: false, why: null }
  } catch (error) {
    return { ok: false, opened: false, why: `ghost could not check this Claude Code (${String(error?.code ?? error?.message ?? error).slice(0, 80)}), so it doesn't use it` }
  } finally {
    service.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}
