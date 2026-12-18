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
// Which model: Opus 5.5 and smaller (packages/jobs registry.js claudeModel); anything else is refused here too.
//
// Off until you connect it: `ghost setup --claude`, ghost.json "claude": true (or { "command", "lead" }). Code goes only to the models you
// connect, and a `claude` on PATH is not yet a yes.

import { execFile } from "node:child_process"
import fs from "node:fs"
import path from "node:path"

import { NO_SETTINGS } from "./child.js"
import { isKeyName } from "../../keys/src/index.js"

export { createClaudeChild, systemText, TOOL_PREFIX } from "./child.js"
export { claudeModel } from "../../jobs/src/registry.js"

export const CLAUDE_ENGINE = "claude-code"
// Flags the engine needs: --system-prompt-file with --tools "" and stream-json both ways.
export const MIN_VERSION = "2.1.0"
// The sign-ins `claude auth status` names (cli-reference, authMethod). Only a claude.ai login is your own plan's.
const METHOD_WORDS = { api_key: "an API key", api_key_helper: "an API key helper", oauth_token: "a token", third_party: "a cloud provider" }

// ghost.json "claude" -> null (off) or { command, lead }.
export function claudeConfig(config = {}) {
  const own = config.claude
  if (own === undefined || own === null || own === false) return null
  if (own === true) return { command: "claude", lead: false }
  return { command: own.command ?? "claude", lead: own.lead === true }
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
  const shape = '"claude" is true, false or { "command": "claude", "lead": false }'
  if (own === undefined || own === null || typeof own === "boolean") return []
  if (typeof own !== "object" || Array.isArray(own)) return [shape]
  const known = { command: (v) => typeof v === "string" && v.trim() !== "", lead: (v) => typeof v === "boolean" }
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
// { ready, file, version, method, why } (why: plain words when it is not ready).
export async function claudeStatus({ command = "claude" } = {}, { env = process.env, timeoutMs = 10_000 } = {}) {
  const file = findClaude(command, env)
  const none = { ready: false, file, version: null, method: null }
  if (!file) return { ...none, why: `there is no ${command} program here: install Claude Code, then run it once and sign in (/login)` }
  const own = childEnv(env)
  const [versionRun, statusRun] = await Promise.all([run(file, ["--version"], own, timeoutMs), run(file, [...NO_SETTINGS, "auth", "status"], own, timeoutMs)])
  const version = versionRun.stdout.match(/\d+\.\d+\.\d+/)?.[0] ?? null
  if (!version) return { ...none, why: `${file} did not say its version` }
  if (older(version, MIN_VERSION)) return { ...none, version, why: `Claude Code ${version} is too old (needs ${MIN_VERSION} or later): run claude update` }
  let status
  try {
    status = JSON.parse(statusRun.stdout)
  } catch {
    return { ...none, version, why: "claude auth status gave no answer ghost can read" }
  }
  const method = typeof status.authMethod === "string" ? status.authMethod : null
  const ignored = ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY", "CLAUDE_CONFIG_DIR"].filter((name) => env[name])
  const note = ignored.length ? ` (${ignored.join(", ")} in the environment ${ignored.length === 1 ? "is" : "are"} not used: ghost uses only your own sign-in on this computer)` : ""
  if (!status.loggedIn) return { ...none, version, method, why: `Claude Code is not signed in: run claude and sign in there (/login)${note}` }
  if (method !== "claude.ai" || status.apiProvider !== "firstParty" || status.apiKeySource)
    return { ...none, version, method, why: `Claude Code is signed in with ${status.apiProvider === "firstParty" ? (METHOD_WORDS[method] ?? "something else") : "another provider"}, not with your own Claude plan: run claude and sign in there (/login)${note}` }
  return { ready: true, file, version, method, why: null }
}
