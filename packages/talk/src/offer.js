// `ghost mcp serve --add`: Claude Code and Codex get ghost as an MCP server for this user, each by its own command
// (`claude mcp add`, `codex mcp add`), so ghost writes in no other program's settings itself. `--once` (a package or a
// setup) adds it one time and never again: a person who took it out keeps it out. `--remove` takes it out.

import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { withoutKeys } from "../../keys/src/index.js"
import { runtimeEnv } from "./serve.js"

export const SERVER = "ghost"
const ARGS = ["mcp", "serve"]
// Codex hands a server few variables; those that say where ghost's own folders are go into its entry when they are set, the
// runtime folder only when it isn't the one ghost finds without (serve.js runtimeEnv).
const passed = (env) => {
  const usual = runtimeEnv({}).XDG_RUNTIME_DIR
  return ["XDG_STATE_HOME", "XDG_CONFIG_HOME", "CODEX_HOME", "XDG_RUNTIME_DIR"].filter((name) => env[name] && !(name === "XDG_RUNTIME_DIR" && env[name] === usual))
}

export function offers({ env = process.env, home = os.homedir(), ghost, run = (command, args) => spawnSync(command, args, { encoding: "utf8", env: withoutKeys(env), cwd: home, timeout: 60_000 }) }) {
  const isOurs = (entry) => entry && [entry.command, ...(entry.args ?? [])].slice(-2).join(" ") === ARGS.join(" ")
  const settled = (result, what) => {
    if (result.error || result.status !== 0) throw new Error(`${what}: ${result.error?.message ?? (`${result.stderr}`.trim().split("\n").at(-1) || `exit ${result.status}`)}`)
  }
  return [
    {
      tool: "Claude Code",
      command: "claude",
      // Read, never written: `claude mcp get` would start every server to ask it.
      entry() {
        const file = env.CLAUDE_CONFIG_DIR ? path.join(env.CLAUDE_CONFIG_DIR, ".claude.json") : path.join(home, ".claude.json")
        try {
          return JSON.parse(fs.readFileSync(file, "utf8")).mcpServers?.[SERVER] ?? null
        } catch {
          return null
        }
      },
      add: () => settled(run("claude", ["mcp", "add", "--scope", "user", SERVER, "--", ghost, ...ARGS]), "claude mcp add"),
      remove: () => settled(run("claude", ["mcp", "remove", "--scope", "user", SERVER]), "claude mcp remove"),
    },
    {
      tool: "Codex",
      command: "codex",
      entry() {
        const found = run("codex", ["mcp", "get", SERVER, "--json"])
        try {
          const entry = JSON.parse(found.stdout)
          return entry.transport ?? entry
        } catch {
          return null
        }
      },
      add: () => settled(run("codex", ["mcp", "add", SERVER, ...passed(env).flatMap((name) => ["--env", `${name}=${env[name]}`]), "--", ghost, ...ARGS]), "codex mcp add"),
      remove: () => settled(run("codex", ["mcp", "remove", SERVER]), "codex mcp remove"),
    },
  ].map((one) => ({ ...one, isOurs }))
}

const onPath = (command, env) => (env.PATH ?? "").split(path.delimiter).some((dir) => dir && fs.statSync(path.join(dir, command), { throwIfNoEntry: false })?.isFile())

export function offerCommand(args, { env = process.env, stateDir, ghost, log = console.log, error = console.error, home, run }) {
  const known = new Set(["--add", "--once", "--remove"])
  const unknown = args.find((arg) => !known.has(arg))
  if (unknown || args.includes("--add") === args.includes("--remove") || (args.includes("--once") && !args.includes("--add"))) {
    error("usage: ghost mcp serve [--add [--once] | --remove]")
    return 2
  }
  const file = path.join(stateDir, "offered.json")
  let offered = {}
  try {
    offered = JSON.parse(fs.readFileSync(file, "utf8"))
  } catch {}
  let failed = 0
  for (const one of offers({ env, home, ghost, run })) {
    if (!onPath(one.command, env)) {
      if (!args.includes("--once")) log(`${one.tool} isn't installed here.`)
      continue
    }
    const entry = one.entry()
    try {
      if (args.includes("--remove")) {
        if (!entry || !one.isOurs(entry)) log(`${one.tool} has no server of ghost's.`)
        else {
          one.remove()
          log(`${one.tool} no longer has ghost's tools.`)
        }
        offered[one.command] = new Date().toISOString()
        continue
      }
      if (entry) log(one.isOurs(entry) ? `${one.tool} has ghost's tools.` : `${one.tool} has another server named "${SERVER}"; it stays as it is.`)
      else if (args.includes("--once") && offered[one.command]) log(`${one.tool} doesn't have ghost's tools: they were taken out. \`ghost mcp serve --add\` puts them back.`)
      else {
        one.add()
        log(`${one.tool} has ghost's tools from its next session on.`)
      }
      offered[one.command] ??= new Date().toISOString()
    } catch (problem) {
      failed++
      error(`ghost: ${one.tool}: ${problem.message}`)
    }
  }
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  fs.writeFileSync(file, `${JSON.stringify(offered)}\n`, { mode: 0o600 })
  return failed ? 1 : 0
}
