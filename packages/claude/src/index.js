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

import { CHILD_ENV, claudeArgs, NO_SETTINGS, programIdentity } from "./child.js"
import { keptOut } from "../../box/src/index.js"
import { claudeProgram, SANDBOX_FOLDER } from "../../box/src/claude.js"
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
  if (own === true) return { command: "claude", lead: false, accounts: [], sandbox: null }
  return { command: own.command ?? "claude", lead: own.lead === true, accounts: Array.isArray(own.accounts) ? own.accounts : [], sandbox: typeof own.sandbox === "string" ? own.sandbox : null }
}

// A settings.json that holds only how Claude Code looks (its first start asks for a theme and writes it there).
const LOOKS = new Set(["theme", "$schema"])
function onlyLooks(file) {
  try {
    if (fs.statSync(file).size > 4096) return false
    const settings = JSON.parse(fs.readFileSync(file, "utf8"))
    return settings && typeof settings === "object" && !Array.isArray(settings) && Object.keys(settings).every((key) => LOOKS.has(key))
  } catch {
    return false
  }
}

// Claude Code's runtime folders: logs, caches, its own backups and plugin cache. The only ones of a sandbox folder that
// may hold anything; the rest (sessions, projects, history, todos, your settings and tools) must be empty.
const RUNTIME = ["debug", "telemetry", "statsig", "cache", "backups", "ide", "plugins"]
// What a Claude Code folder made for the sandbox must not hold: things of yours, a sign that it is one you use.
const YOURS = ["CLAUDE.md", "settings.json", "settings.local.json", "keybindings.json", "agents", "commands", "skills", "hooks", "output-styles", "projects", "history.jsonl"]

// Why `folder` can't be the sandbox's Claude sign-in (ghost.json "claude": { "sandbox": "~/.claude-sandbox" }), or
// null. It must be a folder of its own, signed in to for the sandbox alone: not your usual one, not one of your plan
// folders, and with nothing of yours in it. Only names are looked at, never what is in the sign-in.
// allowUnsigned: a folder with no sign-in in it yet passes (ghost setup --sandbox-sign-in, before signing in).
// allowMissing: a folder that isn't there yet passes the rules of where it may be (before it is made).
export function sandboxFolderWhy(folder, config = {}, env = process.env, { allowUnsigned = false, allowMissing = false } = {}) {
  const own = claudeConfig(config)
  // A bare "~" is your home too. A folder not there yet is where it would be made: its nearest folder that is there,
  // by its real path, and the rest as written (plain names only).
  const at = plannedFolder(folder === "~" ? "~/" : folder, env)
  if (!at) return `${folder} is not a plain folder name`
  const above = (a, b) => a === "/" || a === b || b.startsWith(`${a}/`)
  const overlaps = (a, b) => above(a, b) || above(b, a)
  const home = accountFolder("~/", env).replace(/\/+$/, "") || "/"
  if (above(at, home)) return `${folder} is your home folder or above it; the sandbox takes a folder made for it alone`
  // Both sides of each comparison placed the same way: where each is, or would be. One that can't be placed is taken
  // to be where this one is (refused), never to be somewhere else.
  const placed = (one) => plannedFolder(one, env) ?? at
  if (overlaps(at, placed("~/.claude"))) return `${folder} is your usual Claude Code folder, or in it or above it; the sandbox takes one made for it alone`
  if ((own?.accounts ?? []).some((one) => overlaps(at, placed(one)))) return `${folder} is one of your Claude plan folders, or in one or above one; the sandbox takes one made for it alone`
  // Never a folder that holds keys or sign-ins, nor one in such a folder or above it (packages/box keptOut).
  // Each folder kept out, both as the system would take its name (raw, placed) and as ghost's own code puts it together
  // (path.join, which folds ".." by name): the two can differ, and neither may be overlapped.
  const keptBoth = [...keptOut({ home, env, raw: true }), ...keptOut({ home, env })]
  for (const [what, folders] of keptBoth) if (folders.some((kept) => overlaps(at, placed(kept)))) return `${folder} would let in ${what}; the sandbox takes a folder made for it alone`
  let names
  try {
    const stat = fs.lstatSync(at)
    if (!stat.isDirectory()) return `${folder} is not a folder`
    names = fs.readdirSync(at)
  } catch {
    return allowMissing && !fs.existsSync(at) ? null : `there is no folder ${folder}`
  }
  // Only what Claude Code and the Claude box put there: anything else, or anything that can't be looked at, is a sign
  // that the folder is used for more.
  const { signIn, locks, scratch, hidden } = SANDBOX_FOLDER
  const allowed = (name) => name === signIn || locks.includes(name) || scratch.includes(name) || hidden.includes(name) || /^\.claude\.json(\.backup.*)?$/.test(name)
  // Each by what it must be: the sign-in's locks and Claude Code's settings file plain files of this folder alone; the
  // box's hiding places for your files (history, settings, instructions) empty plain files; its other places folders.
  const plainAlone = (entry) => entry.isFile() && entry.nlink === 1
  const strange = []
  for (const name of names) {
    let entry
    try {
      entry = fs.lstatSync(path.join(at, name))
    } catch {
      strange.push(name)
      continue
    }
    let fine
    if (name === signIn) fine = true
    else if (locks.includes(name) || /^\.claude\.json(\.backup.*)?$/.test(name)) fine = plainAlone(entry)
    // settings.json may hold what Claude Code's first start writes there (its look: the theme), and nothing more.
    else if (name === "settings.json" && plainAlone(entry) && entry.size > 0) fine = onlyLooks(path.join(at, name))
    else if (hidden.includes(name)) fine = plainAlone(entry) && entry.size === 0
    else if (scratch.includes(name)) {
      // Claude Code's own runtime folders (logs, caches) may hold what it wrote; your settings, instructions, tools
      // and sessions (YOURS, projects among them) only as the box leaves them, empty. A folder that can't be looked
      // into is not accepted.
      let inside = null
      try {
        inside = entry.isDirectory() ? fs.readdirSync(path.join(at, name)) : null
      } catch {}
      fine = Array.isArray(inside) && (RUNTIME.includes(name) || inside.length === 0)
    } else fine = false
    if (!fine) strange.push(name)
  }
  if (strange.length) return `${folder} holds things that are not the sandbox's (${strange.sort().join(", ")}); the sandbox takes a folder made for it alone`
  // The sign-in itself: a plain file of this folder alone (no link, no second name elsewhere). Never read.
  const sign = fs.lstatSync(path.join(at, signIn), { throwIfNoEntry: false })
  if (!sign) return allowUnsigned ? null : `nothing is signed in in ${folder}: run ghost setup --claude --sandbox-sign-in ${folder}`
  if (!sign.isFile() || sign.nlink !== 1) return `the sign-in in ${folder} is not a plain file of that folder alone`
  return null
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
  const shape = '"claude" is true, false or { "command": "claude", "lead": false, "accounts": ["~/.claude-work"], "sandbox": "~/.claude-sandbox" }'
  if (own === undefined || own === null || typeof own === "boolean") return []
  if (typeof own !== "object" || Array.isArray(own)) return [shape]
  const folder = (v) => typeof v === "string" && (v.startsWith("/") || v.startsWith("~/")) && v.length > 2
  const accounts = (v) => Array.isArray(v) && v.every(folder) && new Set(v).size === v.length
  const known = { command: (v) => typeof v === "string" && v.trim() !== "", lead: (v) => typeof v === "boolean", accounts, sandbox: folder }
  return Object.entries(own).some(([key, value]) => !known[key]?.(value)) ? [shape] : []
}

// The program for anything of the sandbox's (its sign-in, its check, its sessions): named by a whole path or ~/..., or a
// bare name found on the whole (absolute) folders of PATH; never one in the repository `within` (or the one you are in),
// nor one that starts a program from there (`files`: every file it starts, if known). -> { file } or { why }.
export function trustedClaude(command = "claude", { env = process.env, within = repositoryAround(process.cwd()), files = (file) => claudeProgram(file, { env }).files } = {}) {
  if (command.includes("/") && !command.startsWith("/") && !command.startsWith("~/")) return { why: `Claude Code is named ${command}; for the sandbox, name it by a whole path (/...) or ~/...` }
  const PATH = (env.PATH ?? "").split(path.delimiter).filter((dir) => path.isAbsolute(dir)).join(path.delimiter)
  const file = findClaude(command, { ...env, PATH })
  if (!file) return { why: `there is no ${command} program on your PATH's whole folders` }
  if (within) {
    const root = (() => {
      try {
        return fs.realpathSync(within)
      } catch {
        return within
      }
    })()
    const inside = (one) => {
      try {
        const at = fs.realpathSync(one)
        return at === root || at.startsWith(`${root}/`)
      } catch {
        return false
      }
    }
    let started
    try {
      started = files(file)
    } catch (error) {
      return { why: String(error?.message ?? error) }
    }
    if (inside(file) || started.some(inside)) return { why: "Claude Code would be a program in this repository; the sandbox doesn't run one from there" }
  }
  return { file: fs.realpathSync(file) }
}

// Where `folder` is or would be: its real path when it is there; else the real path of its nearest folder that is
// there, with the rest of its names as written, none of them "", "." or "..". null when a name isn't plain.
export function plannedFolder(folder, env = process.env) {
  const written = folder.startsWith("~/") ? `${env.HOME || os.homedir()}/${folder.slice(2)}` : folder === "~" ? env.HOME || os.homedir() : folder
  if (!path.isAbsolute(written)) return null
  // There: its real path, as the system takes it (links first, then ".."), the same as accountFolder.
  try {
    return fs.realpathSync.native(written)
  } catch (error) {
    if (error?.code !== "ENOENT") return null
  }
  // Not there: plain names only, then its nearest folder that is there, by real path, and the rest as written.
  const names = written.split("/").slice(1)
  if (names.some((name) => name === "." || name === "..") || names.slice(0, -1).some((name) => name === "")) return null
  const rest = []
  let at = written.replace(/\/+$/, "") || "/"
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(at), ...rest)
    } catch (error) {
      if (error?.code !== "ENOENT" || at === "/") return null
    }
    // A name that is there but leads nowhere (a link to nothing) is not a folder that isn't there: it can't be placed.
    try {
      fs.lstatSync(at)
      return null
    } catch (error) {
      if (error?.code !== "ENOENT") return null
    }
    rest.unshift(path.basename(at))
    at = path.dirname(at)
  }
}

// Whether two folders are, or would be, one in the other (or the same), each placed by plannedFolder; one that can't
// be placed counts as overlapping (refused, never let through).
export function foldersOverlap(a, b, env = process.env) {
  const [x, y] = [plannedFolder(a, env), plannedFolder(b, env)]
  if (!x || !y) return true
  const above = (p, q) => p === "/" || p === q || q.startsWith(`${p}/`)
  return above(x, y) || above(y, x)
}

// The repository a folder is in (the folder with .git, going up), or null.
export function repositoryAround(folder) {
  for (let at = path.resolve(folder); ; at = path.dirname(at)) {
    if (fs.existsSync(path.join(at, ".git"))) return at
    if (path.dirname(at) === at) return null
  }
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

// Run where nothing is: not in a repository, whose settings Claude Code might otherwise look at.
const run = (file, args, env, timeout) =>
  new Promise((resolve) => execFile(file, args, { env, timeout, killSignal: "SIGKILL", cwd: os.tmpdir(), encoding: "utf8" }, (error, stdout) => resolve({ code: error ? (typeof error.code === "number" ? error.code : 1) : 0, stdout: stdout ?? "" })))

const older = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number))
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0)
  return false
}

// Whether the engine can run now, from the program's own answers:
// { ready, file, version, method, why } (why: plain words when it is not ready). With accounts in ghost.json, also
// `accounts`: [{ folder, ready, method, why }], your usual sign-in first (folder null); ready when any one is.
// box: for `ghost --sandbox`, the check runs in the Claude box (packages/box claude.js checkBox).
// only: ask about these sign-in folders alone, not your usual one (the sandbox's: claudeStatus({ accounts: [it] },
// { only: true })).
export async function claudeStatus({ command = "claude", accounts = [] } = {}, { env = process.env, timeoutMs = 10_000, box = null, only = false } = {}) {
  const file = findClaude(command, env)
  const none = { ready: false, file, version: null, method: null }
  if (!file) return { ...none, why: `there is no ${command} program here: install Claude Code, then run it once and sign in (/login)` }
  const own = childEnv(env)
  // In the sandbox (box), the program is asked in a Claude box too: its version with no sign-in, each sign-in with
  // that folder alone (packages/box claude.js checkBox's run).
  const boxed = box ? box(file) : null
  let target = file
  const ask = boxed?.run ? (args, folder) => boxed.run(args, { folder, timeoutMs }) : (args, folder) => run(target, args, accountEnvAt(env, folder), timeoutMs)
  const versionRun = boxed?.run ? await ask(["--version"], null) : await run(file, ["--version"], own, timeoutMs)
  const version = versionRun.stdout.match(/\d+\.\d+\.\d+/)?.[0] ?? null
  if (!version) return { ...none, why: `${file} did not say its version` }
  if (older(version, MIN_VERSION)) return { ...none, version, why: `Claude Code ${version} is too old (needs ${MIN_VERSION} or later): run claude update` }
  const text = await textOnly(file, version, { env, timeoutMs: Math.max(timeoutMs, 30_000), box: boxed })
  if (!text.ok) return { ...none, version, why: text.why }
  // The program ghost asks and starts is the one that was checked: its real path, and the file as it was then
  // (`identity`, which createClaudeChild compares before each start).
  const checked = text.real
  target = checked
  const ignored = ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY", "CLAUDE_CONFIG_DIR"].filter((name) => env[name])
  const note = ignored.length ? ` (${ignored.join(", ")} in the environment ${ignored.length === 1 ? "is" : "are"} not used: ghost uses only your own sign-in on this computer)` : ""
  // One sign-in per folder on disk: your usual folder, and a folder named twice, count once.
  const seen = new Set([accountFolder("~/.claude", env)])
  accounts = accounts.filter((folder) => !seen.has(accountFolder(folder, env)) && seen.add(accountFolder(folder, env)))
  // Each folder is resolved once: the program is checked, and later started, in that same folder (`path`).
  const signIns = await Promise.all([...(only ? [] : [null]), ...accounts].map(async (folder) => {
    const dir = folder ? accountFolder(folder, env) : null
    return { ...(await signIn((args) => ask(args, dir), folder, folder ? "" : note)), path: dir }
  }))
  const [usual] = signIns
  const ready = signIns.some((one) => one.ready)
  if (programIdentity(checked) !== text.identity) return { ...none, version, why: "Claude Code changed while ghost checked it: ask again" }
  return { ready, file: checked, identity: text.identity, ...(text.chain !== undefined ? { chain: text.chain } : {}), version, method: usual.method, why: ready ? null : usual.why, ...(accounts.length ? { accounts: signIns } : {}) }
}

// One sign-in, from `claude auth status` with its environment: { folder, ready, method, why }.
async function signIn(ask, folder, note = "") {
  const statusRun = await ask([...NO_SETTINGS, "auth", "status"])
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
// not add a file or folder a message names with "@" to what goes to the model. A compatibility check of the program
// you installed (it runs as you, like every use of it), not a guard against a program that means harm: it is run as
// ghost starts it, pointed at a stand-in model service on this computer (127.0.0.1), with a made-up key and a home and
// settings folder of its own: it is given no sign-in, and no address but that one. It tries every form of "@"
// seen to add something: at the start, after a space or a new line, by absolute, "~/", relative and quoted path, and
// a folder, each with a marker of its own, in three messages: text, a text block, and a picture then a text block.
// { ok, why }: ok only when each message reached the service whole, as a model request, and no marker did. Anything
// else (a marker arrived: refused; nothing to tell by, a time-out, too much sent: not known) and ghost doesn't use it.
// The check runs with an API key and real use with your claude.ai sign-in: that the switch works for both is Claude
// Code's, which the check can't see.
// Once per program file as it is on disk (its real path, version, device, inode, size and modification time), so a
// program replaced or relinked is checked again; claudeStatus gives the real path, and that is what ghost starts.
const textChecked = new Map()
const PICTURE = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg=="
const MOST_SENT = 16 << 20
const MOST_REQUESTS = 50

export { programIdentity } from "./child.js"
export function programStamp(file, version) {
  const identity = programIdentity(file)
  return identity ? { real: identity.split("\0")[0], identity, key: `${identity}\0${version}` } : null
}

export async function textOnly(file, version, { env = process.env, timeoutMs = 30_000, box = null } = {}) {
  const stamp = programStamp(file, version)
  if (!stamp) return { ok: false, opened: false, why: `ghost could not check ${file}, so it doesn't use it` }
  const key = box ? `${stamp.key}\0box\0${box.chain ?? ""}` : stamp.key
  stamp.key = key
  if (!textChecked.has(stamp.key)) textChecked.set(stamp.key, checkText(stamp.real, { env, timeoutMs, box }).catch((error) => ({ ok: false, opened: false, why: `ghost could not check this Claude Code (${String(error?.message ?? error).slice(0, 80)}), so it doesn't use it` })))
  const result = await textChecked.get(stamp.key)
  if (!result.ok && !result.opened) textChecked.delete(stamp.key)
  return result.ok ? { ...result, real: stamp.real, identity: stamp.identity, ...(box?.chain !== undefined ? { chain: box.chain } : {}) } : result
}

// The user text of a model request, or null when it is not one ghost can read whole.
function userTexts(raw) {
  let body
  try {
    body = JSON.parse(raw)
  } catch {
    return null
  }
  if (!Array.isArray(body?.messages)) return null
  return body.messages.filter((message) => message?.role === "user").flatMap((message) => (typeof message.content === "string" ? [message.content] : Array.isArray(message.content) ? message.content.filter((block) => block?.type === "text").map((block) => String(block.text)) : []))
}

// box (ghost --sandbox, packages/box claude.js checkBox): the check runs the program in the Claude box, as a session
// would, with this check's own folders in the places of a session's: box({ dir, args, env }) -> { command, args, env,
// places: { home, work, config, settings }, listen } (listen: the Unix socket the box's network leads to).
async function checkText(file, { env, timeoutMs, box = null }) {
  let dir = null
  const requests = []
  let sent = 0
  let started = 0
  let tooMuch = false
  const service = http.createServer((request, response) => {
    let body = ""
    // The box's own way out keeps one request open while it lives (packages/box inside.mjs).
    if (request.url === "/hold") return response.writeHead(200).flushHeaders()
    if (++started > MOST_REQUESTS) return (tooMuch = true), request.destroy()
    request.setEncoding("utf8")
    request.on("data", (chunk) => {
      sent += Buffer.byteLength(chunk)
      if (sent > MOST_SENT) return (tooMuch = true), request.destroy()
      body += chunk
    })
    request.on("end", () => {
      requests.push({ method: request.method, path: request.url.split("?")[0], body })
      response.writeHead(400, { "content-type": "application/json" })
      response.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "ghost's check of Claude Code" } }))
    })
  })
  try {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-claude-text-"))
    const at = (...parts) => path.join(dir, ...parts)
    const mark = () => `ghost-check-${crypto.randomBytes(12).toString("hex")}`
    const named = { absolute: mark(), home: mark(), relative: mark(), quoted: mark(), folder: mark() }
    for (const sub of ["home", "home/folder", "config", "work"]) fs.mkdirSync(at(sub), { mode: 0o700 })
    fs.writeFileSync(at("home", "absolute.txt"), `${named.absolute}\n`)
    fs.writeFileSync(at("home", "home.txt"), `${named.home}\n`)
    fs.writeFileSync(at("work", "relative.txt"), `${named.relative}\n`)
    fs.writeFileSync(at("home", "with space.txt"), `${named.quoted}\n`)
    fs.writeFileSync(at("home", "folder", `${named.folder}.txt`), "\n")
    fs.writeFileSync(at("system.txt"), "Answer briefly.")
    fs.writeFileSync(at("mcp.json"), JSON.stringify({ mcpServers: {} }))
    const own = { PATH: env.PATH ?? "/usr/bin:/bin", HOME: at("home"), CLAUDE_CONFIG_DIR: at("config"), ANTHROPIC_API_KEY: "sk-made-up-for-ghost-s-check", DISABLE_AUTOUPDATER: "1", ...CHILD_ENV }
    const boxed = box ? box({ dir, env: own }) : null
    const places = boxed?.places ?? { home: at("home"), work: at("work"), config: at("config"), settings: dir }
    if (boxed) await new Promise((resolve, reject) => (service.once("error", reject), service.listen(boxed.listen, resolve)))
    else await new Promise((resolve, reject) => (service.once("error", reject), service.listen(0, "127.0.0.1", resolve)))
    own.ANTHROPIC_BASE_URL = boxed ? boxed.baseUrl : `http://127.0.0.1:${service.address().port}`
    const text = (ask) => `@${path.posix.join(places.home, "absolute.txt")}\n${ask}\n@~/home.txt and @relative.txt, @"${path.posix.join(places.home, "with space.txt")}" and @${path.posix.join(places.home, "folder")}`
    const asked = [mark(), mark(), mark()].map(text)
    const message = (content) => `${JSON.stringify({ type: "user", message: { role: "user", content }, parent_tool_use_id: null, session_id: "" })}\n`
    const args = claudeArgs({ model: "claude-haiku-4-5", mcpFile: path.posix.join(places.settings, "mcp.json"), systemFile: path.posix.join(places.settings, "system.txt") })
    const run = boxed ? boxed.start({ args, env: { ...own, HOME: places.home, CLAUDE_CONFIG_DIR: places.config } }) : { command: file, args, env: own, cwd: at("work") }
    const child = spawn(run.command, run.args, { cwd: run.cwd, env: run.env, stdio: ["pipe", "ignore", "ignore"] })
    let timedOut = false
    const ended = new Promise((resolve) => (child.on("exit", resolve), child.on("error", resolve)))
    const timer = setTimeout(() => ((timedOut = true), child.kill("SIGKILL")), timeoutMs)
    child.stdin.on("error", () => {})
    child.stdin.end(message(asked[0]) + message([{ type: "text", text: asked[1] }]) + message([{ type: "image", source: { type: "base64", media_type: "image/png", data: PICTURE } }, { type: "text", text: asked[2] }]))
    await ended
    clearTimeout(timer)
    // Every marker is looked for in all that came, whatever it was; whole delivery only in model requests.
    const opened = Object.entries(named).filter(([, marker]) => requests.some((one) => one.body.includes(marker))).map(([form]) => form)
    if (opened.length) return { ok: false, opened: true, why: `this Claude Code opens what a message names with @ (${opened.join(", ")}), even when told not to, so ghost doesn't use it: run claude update` }
    const unknown = (what) => ({ ok: false, opened: false, why: `ghost could not check that this Claude Code keeps a message to text (${what}), so it doesn't use it` })
    if (tooMuch) return unknown("it sent more than a check needs")
    if (timedOut) return unknown("it did not end in time")
    if (requests.length !== started) return unknown("a request it did not finish")
    const delivered = requests.filter((one) => one.method === "POST" && one.path === "/v1/messages").map((one) => userTexts(one.body))
    if (delivered.some((texts) => texts === null)) return unknown("a request ghost could not read")
    if (!asked.every((whole) => delivered.some((texts) => texts.includes(whole)))) return unknown("its messages did not reach a stand-in service whole")
    return { ok: true, opened: false, why: null }
  } finally {
    service.closeAllConnections?.()
    service.close()
    try {
      if (dir) fs.rmSync(dir, { recursive: true, force: true })
    } catch {}
  }
}
