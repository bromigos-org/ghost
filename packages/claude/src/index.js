// Your own Claude Code program as a child engine, for the "CC:<model>" rungs of a job's chain.
//
// What ghost does: runs the `claude` program you installed, exactly as Anthropic published it, through its
// documented non-interactive mode (code.claude.com/docs/en/headless). You sign in to it yourself, with its
// own /login, on your own plan. What ghost never does: read, copy, keep or pass on Claude Code's sign-in; offer a
// Claude sign-in of its own; or send your plan's usage through a gateway. Whether it is signed in comes from
// its own `claude auth status`.
//
// Off until you connect it: ghost.json "claude": true (or { "command", "apiKey" }). Code goes only to the models
// you connect, and a `claude` on PATH is not yet a yes.

import { execFile } from "node:child_process"
import fs from "node:fs"
import path from "node:path"

export { createClaudeChild, systemText, TOOL_PREFIX } from "./child.js"

export const CLAUDE_ENGINE = "claude-code"
// Flags the engine needs: --system-prompt-file with --tools "" and stream-json both ways.
export const MIN_VERSION = "2.1.0"
// The sign-ins `claude auth status` names (cli-reference, authMethod). Only the first two spend a Claude plan.
const PLAN_METHODS = new Set(["claude.ai", "oauth_token"])
const METHOD_WORDS = { api_key: "an API key", api_key_helper: "an API key helper", third_party: "a cloud provider" }

// ghost.json "claude" -> null (off) or { command, apiKey }.
export function claudeConfig(config = {}) {
  const own = config.claude
  if (own === undefined || own === null || own === false) return null
  if (own === true) return { command: "claude", apiKey: false }
  return { command: own.command ?? "claude", apiKey: own.apiKey === true }
}

// Problems with ghost.json's "claude" ([] when sound).
export function validateClaude(own) {
  const shape = '"claude" is true, false or { "command": "claude", "apiKey": false }'
  if (own === undefined || own === null || typeof own === "boolean") return []
  if (typeof own !== "object" || Array.isArray(own)) return [shape]
  const known = { command: (v) => typeof v === "string" && v.trim() !== "", apiKey: (v) => typeof v === "boolean" }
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

// The environment the child gets: yours, without ghost's and OpenCode's own variables (gateway and server
// keys among them) and without the marks of a Claude Code session ghost itself may have been started from.
export function childEnv(env = process.env) {
  const out = {}
  for (const [name, value] of Object.entries(env)) {
    if (/^(GHOST_|OPENCODE)/.test(name) || ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_SSE_PORT", "LITELLM_API_KEY"].includes(name)) continue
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
export async function claudeStatus({ command = "claude", apiKey = false } = {}, { env = process.env, timeoutMs = 10_000 } = {}) {
  const file = findClaude(command, env)
  const none = { ready: false, file, version: null, method: null }
  if (!file) return { ...none, why: `there is no ${command} program here: install Claude Code, then run it once and sign in` }
  const own = childEnv(env)
  const [versionRun, statusRun] = await Promise.all([run(file, ["--version"], own, timeoutMs), run(file, ["auth", "status"], own, timeoutMs)])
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
  if (!status.loggedIn) return { ...none, version, method, why: "Claude Code is not signed in: run claude and sign in there (/login)" }
  if (!PLAN_METHODS.has(method) && !apiKey)
    return { ...none, version, method, why: `Claude Code is signed in with ${METHOD_WORDS[method] ?? method ?? "something else"}, which is billed for what it uses, not a Claude plan; "claude": { "apiKey": true } in ghost.json uses it anyway` }
  return { ready: true, file, version, method, why: null }
}

// "opus-5.5" (a CC: rung's model) -> Claude Code's own model name. An alias ("opus") or a full name stays.
export function claudeModel(model) {
  return /^(opus|sonnet|haiku|fable)-\d/.test(model) ? `claude-${model.replaceAll(".", "-")}` : model
}
