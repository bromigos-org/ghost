// `ghost import`, `ghost export` and `ghost bundles`.
//
// ghost finds the Claude Code and Codex sessions in their usual folders by itself and keeps them current
// (mirror.js); `ghost import` is for a session file kept anywhere else.
//
//   ghost import <session file> --company <name> [--from claude-code|codex] [--to ghost|claude-code|codex]
//                [--folder <dir>] [--ask <text>] [--again]
//       Reads a Claude Code or Codex session file, saves a scrubbed bundle for the company, and opens it in
//       the target: a new ghost session in ASK mode (default; needs a running ghost), or a session Claude
//       Code or Codex resumes. A session this company already imported into that target is not imported
//       again; --again does.
//   ghost export <ghost session id | bundle id> --company <name> --to claude-code|codex [--folder <dir>]
//       The same out of ghost: its own event log (or a saved bundle) to a session the other tool resumes.
//   ghost bundles --company <name>       the company's saved bundles
//
// --codex-provider <id> names the model provider your Codex uses, when it is not "openai": Codex resumes a
// session only on the provider it started with.
//
// The company also comes from GHOST_COMPANY. Bundles live in $XDG_STATE_HOME/ghost-shift/bundles/<company>/.

import os from "node:os"
import path from "node:path"
import { bundleStore, leftoverSecrets, makeBundle } from "./bundle.js"
import { TOOL_NAMES } from "./discover.js"
import { openSession } from "./open.js"
import { readGhost, TOOLS } from "./read.js"
import { toClaudeCode, toCodex } from "./write.js"

export function parseArgs(args) {
  const positional = []
  const flags = {}
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith("--")) flags[args[i].slice(2)] = args[i + 1]?.startsWith("--") || args[i + 1] === undefined ? true : args[++i]
    else positional.push(args[i])
  }
  return { positional, flags }
}

const OUT = { "claude-code": toClaudeCode, codex: toCodex }
const BOOLEAN = new Set(["again"])

// env: { stateHome, cwd, company, startSession(params) -> { session }, log, error, home? }
export async function transfer(command, args, env) {
  const { positional, flags } = parseArgs(args)
  // Flags that take no value must not swallow the next word ("--again x.jsonl" is a flag and a file).
  for (const name of BOOLEAN) {
    if (typeof flags[name] === "string") {
      positional.push(flags[name])
      flags[name] = true
    }
  }
  const company = flags.company ?? env.company
  const store = bundleStore(path.join(env.stateHome, "ghost-shift", "bundles"))
  const fail = (message) => (env.error(`ghost: ${message}`), 2)
  const named = company && company !== true
  // Paths under the home folder are shown as ~/..., shorter and with no user name in a shared screenshot.
  const home = env.home ?? os.homedir()
  const shown = (file) => (home && (file === home || file.startsWith(`${home}${path.sep}`)) ? `~${file.slice(home.length)}` : file)

  if (command === "import" && !positional[0])
    return fail("ghost finds your Claude Code and Codex sessions by itself and keeps them current: the newest are in the TUI's /sessions, and all of them in `ghost ctl sessions.list`. `ghost import <file>` is for a session file kept anywhere else.")
  if (!named) return fail("name the company (--company or GHOST_COMPANY); each company's sessions stay separate")

  if (command === "bundles") {
    for (const id of store.list(company)) env.log(id)
    return 0
  }

  const target = flags.to ?? (command === "import" ? "ghost" : null)
  const folder = path.resolve(flags.folder && flags.folder !== true ? flags.folder : env.cwd)
  if (!positional[0]) return fail(`usage: ghost ${command} <session or bundle id> --company <name> --to <tool>`)
  if (!["ghost", ...Object.keys(OUT)].includes(target)) return fail(`--to is ${command === "import" ? "ghost, " : ""}claude-code or codex`)

  if (command === "import") {
    if (flags.from && !TOOLS.includes(flags.from)) return fail(`--from is ${TOOLS.join(", ")}`)
    const tool = flags.from && flags.from !== true ? flags.from : undefined
    return importFile({ file: path.resolve(positional[0]), tool, target, folder, company, store, flags, env, shown })
  }
  if (command !== "export") return fail(`unknown command ${command}`)

  const bundle = positional[0].startsWith("bnd_")
    ? store.load(company, positional[0])
    : makeBundle(readGhost(path.join(env.stateHome, "ghost-shift", "sessions"), positional[0]), { company })
  if (target === "ghost") return fail("export goes to claude-code or codex")
  const left = leftoverSecrets(bundle)
  if (left.length) return fail(`not written: ${left.join("; ")}`)
  const saved = store.save(bundle)
  env.log(`bundle ${bundle.id} (${bundle.trajectory.steps.length} steps from ${bundle.source.tool}) saved to ${shown(saved)}`)
  const written = OUT[target](bundle, { cwd: folder, ...(typeof flags["codex-provider"] === "string" ? { modelProvider: flags["codex-provider"] } : {}) })
  env.log(`${shown(written.file)}\nresume with: cd ${shown(folder)} && ${written.resume}`)
  return 0
}

async function importFile({ file, tool, target, folder, company, store, flags, env, shown }) {
  let opened
  try {
    opened = await openSession({
      file,
      tool,
      company,
      store,
      to: target,
      folder,
      ask: flags.ask && flags.ask !== true ? flags.ask : undefined,
      again: flags.again === true,
      codexProvider: typeof flags["codex-provider"] === "string" ? flags["codex-provider"] : undefined,
      startSession: env.startSession,
    })
  } catch (error) {
    if (error.code === "secret_left") return env.error(`ghost: ${error.message}`), 2
    throw error
  }
  if (opened.already) {
    const where = `${target === "ghost" ? "ghost" : TOOL_NAMES[target]} session ${opened.already.session}`
    env.log(`already imported into ${where} (bundle ${opened.already.bundle}); --again imports it once more`)
    return 0
  }
  const { bundle, saved } = opened
  env.log(`bundle ${bundle.id} (${bundle.trajectory.steps.length} steps from ${bundle.source.tool}) saved to ${shown(saved)}`)
  if (target === "ghost") env.log(`ghost session ${opened.started.session} started in ASK mode with the brief and the history`)
  else env.log(`${shown(opened.written.file)}\nresume with: cd ${shown(folder)} && ${opened.written.resume}`)
  return 0
}
