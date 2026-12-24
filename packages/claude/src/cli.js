// `ghost setup --claude [--lead | --no-lead] [--account FOLDER | --no-account FOLDER] [--sandbox-account FOLDER |
// --no-sandbox-account]` and `--no-claude`: connects your own signed-in Claude Code, adds or drops another Claude Code
// folder you signed in to (one more plan for the CC: rungs to take turns on), names the folder signed in to for
// `ghost --sandbox` alone, or lets go of it. Nothing is saved unless the program itself says it is signed in.
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { accountFolder, childEnv, claudeConfig, claudeStatus, foldersOverlap, LEAD_CHAIN, plannedFolder, repositoryAround, sandboxFolderWhy, trustedClaude, validateClaude } from "./index.js"

const USAGE = "usage: ghost setup --claude [--lead | --no-lead] [--account FOLDER | --no-account FOLDER] [--sandbox-sign-in [FOLDER] | --sandbox-account FOLDER | --no-sandbox-account] | --no-claude"

// `--sandbox-sign-in [FOLDER]`: the sign-in for ghost --sandbox, made here. Claude Code is started in FOLDER (by
// default ~/.claude-sandbox, made if it isn't there) from an empty working folder, with none of your ANTHROPIC_* or
// CLAUDE* settings; you type /login there, sign in, and quit. What signing in leaves that the sandbox's folder must
// not hold, history.jsonl and projects/, is taken out again, and nothing else. -> null, or why it didn't work.
// config: ghost.json, for the folder's rules. The folder is made (empty) and checked against them before Claude Code is
// started there; the program is one the sandbox would take (trustedClaude).
// program: the program trustedClaude chose (setup finds it before anything else).
export function sandboxSignIn(folder, { env = process.env, program, config = {}, start = (file, options) => spawnSync(file, [], { ...options, stdio: "inherit" }), log = () => {} } = {}) {
  const at = plannedFolder(folder, env)
  if (!at) return `${folder} is not a plain folder name`
  const file = program
  // Every rule but the sign-in, before anything is made there or started: on a folder that isn't there, on the
  // empty folder it would be.
  const early = sandboxFolderWhy(folder, config, env, { allowUnsigned: true, allowMissing: true })
  if (early) return early
  if (!fs.existsSync(at)) {
    // The folder alone is made, in a folder that is there: nothing above it.
    if (!fs.existsSync(path.dirname(at))) return `${path.dirname(at)} isn't there; make it first, or name a folder in one that is`
    fs.mkdirSync(at, { mode: 0o700 })
    const fresh = sandboxFolderWhy(folder, config, env, { allowUnsigned: true })
    if (fresh) {
      fs.rmdirSync(at)
      return fresh
    }
  }
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-sign-in-"))
  try {
    log(`Claude Code starts now in ${folder}. Type /login, sign in with your Claude account, then quit (/exit).`)
    start(file, { cwd: empty, env: { ...childEnv(env), CLAUDE_CONFIG_DIR: at } })
  } finally {
    fs.rmSync(empty, { recursive: true, force: true })
  }
  for (const name of ["history.jsonl", "projects"]) {
    const entry = fs.lstatSync(path.join(at, name), { throwIfNoEntry: false })
    if (entry && !entry.isSymbolicLink()) fs.rmSync(path.join(at, name), { recursive: entry.isDirectory(), force: true })
  }
  return null
}

// repository: the repository whose programs are never run for the sandbox (the one you are in, by default).
export async function claudeSetup(args, { readConfig, writeConfig, env = process.env, log = (line) => console.log(line), error = (line) => console.error(line), startClaude, repository = repositoryAround(process.cwd()) }) {
  const flags = []
  let add = null
  let drop = null
  let sandbox
  let signIn = false
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--sandbox-sign-in") {
      const given = args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : null
      const folder = given ?? "~/.claude-sandbox"
      if (validateClaude({ sandbox: folder }).length || sandbox !== undefined) return error(`${USAGE}\n(FOLDER is a folder for the sandbox's own Claude sign-in, such as ~/.claude-sandbox)`), 2
      // Signed in once every argument is read and checked (below).
      signIn = true
      sandbox = folder
      if (given) i++
    } else if (args[i] === "--sandbox-account") {
      const folder = args[i + 1]
      if (!folder || folder.startsWith("--") || validateClaude({ sandbox: folder }).length || sandbox !== undefined) return error(`${USAGE}\n(FOLDER is a Claude Code folder you signed in to for the sandbox alone, such as ~/.claude-sandbox)`), 2
      sandbox = folder
      i++
    } else if (args[i] === "--no-sandbox-account") {
      if (sandbox !== undefined) return error(USAGE), 2
      sandbox = null
    } else if (args[i] === "--account" || args[i] === "--no-account") {
      const folder = args[i + 1]
      if (!folder || folder.startsWith("--") || validateClaude({ accounts: [folder] }).length) return error(`${USAGE}\n(FOLDER is a Claude Code folder you signed in to, such as ~/.claude-work)`), 2
      if ((args[i] === "--account" ? add : drop) !== null) return error(`${USAGE}\n(one --account or --no-account at a time)`), 2
      if (args[i] === "--account") add = folder
      else drop = folder
      i++
    } else flags.push(args[i])
  }
  const known = ["--claude", "--no-claude", "--lead", "--no-lead"]
  const off = flags.includes("--no-claude")
  if (flags.some((arg) => !known.includes(arg)) || (off && (args.length > 1)) || (flags.includes("--lead") && flags.includes("--no-lead")) || (add && drop)) return error(USAGE), 2
  const { claude: before, ...rest } = readConfig()
  if (off) {
    writeConfig(rest)
    log("ghost no longer uses your Claude Code. You are still signed in to it.")
    return 0
  }
  const now = claudeConfig({ claude: before }) ?? claudeConfig({ claude: true })
  // Folders are compared where they are on disk, so ~/.claude-work and its full path are one sign-in.
  const same = (a, b) => accountFolder(a, env) === accountFolder(b, env)
  if (add && same(add, "~/.claude")) return error(`ghost: ${add} is your usual Claude Code folder, which ghost uses already.`), 1
  if (drop && !now.accounts.some((folder) => same(folder, drop))) return error(`ghost: ${drop} is not one of your Claude sign-ins.`), 1
  let accounts = now.accounts.filter((folder) => !(drop && same(folder, drop)))
  if (add && !accounts.some((folder) => same(folder, add))) accounts = [...accounts, add]
  // The sandbox's folder and the plan folders never overlap: checked first, before any sign-in is asked about.
  const keptSandbox = sandbox === undefined && before && typeof before === "object" && typeof before.sandbox === "string" ? before.sandbox : null
  if (keptSandbox && add && foldersOverlap(add, keptSandbox, env)) return error(`ghost: ${add} not added: it is the sandbox's sign-in folder, or in it or above it.`), 1
  const proposed = { claude: { ...(before && typeof before === "object" ? before : {}), accounts } }
  // For the sandbox, the program is one it would take (trustedClaude), found before anything is run, and only that
  // program is asked anything; a change of the sandbox's sign-in alone asks nothing of your other sign-ins.
  const sandboxOnly = sandbox !== undefined && !add && !drop
  let program = now.command
  if (sandbox !== undefined) {
    const chosen = trustedClaude(now.command, { env, within: repository })
    if (chosen.why) return error(`ghost: not set: ${chosen.why}.`), 1
    program = chosen.file
  }
  if (sandbox) {
    const why = sandboxFolderWhy(sandbox, proposed, env, { allowUnsigned: signIn, allowMissing: signIn })
    if (why) return error(`ghost: not set: ${why}.`), 1
  }
  if (signIn) {
    const failed = sandboxSignIn(sandbox, { env, program, config: proposed, log, ...(startClaude ? { start: startClaude } : {}) })
    if (failed) return error(`ghost: not set: ${failed}.`), 1
    const why = sandboxFolderWhy(sandbox, proposed, env)
    if (why) return error(`ghost: not set: ${why}.`), 1
  }
  const status = sandboxOnly ? { ready: true, version: null, accounts: null, why: null, quiet: true } : await claudeStatus({ ...now, command: program, accounts }, { env })
  // Dropping one needs no sign-in to be working, and setting or dropping the sandbox's needs only its own (below);
  // anything else does.
  if (!status.ready && !(drop && !add)) return error(`ghost: not connected: ${status.why}.`), 1
  // A folder being added must be signed in itself; the ones already there are kept even when one is signed out now.
  const added = add ? status.accounts?.find((one) => one.folder && same(one.folder, add)) : null
  if (added && !added.ready) return error(`ghost: ${add} not added: ${added.why}.`), 1
  // The sandbox's own sign-in: signed in to there.
  if (sandbox) {
    const checked = await claudeStatus({ ...now, command: program, accounts: [sandbox] }, { env, only: true })
    const signedIn = checked.accounts?.find((one) => one.folder && same(one.folder, sandbox))
    if (!signedIn?.ready) return error(`ghost: not set: ${signedIn?.why ?? checked.why}.`), 1
  }
  const lead = flags.includes("--lead") || (now.lead && !flags.includes("--no-lead"))
  const own = { ...(before && typeof before === "object" ? before : {}) }
  delete own.lead
  delete own.accounts
  if (lead) own.lead = true
  if (accounts.length) own.accounts = accounts
  if (sandbox !== undefined) delete own.sandbox
  if (sandbox) own.sandbox = sandbox
  writeConfig({ ...rest, claude: Object.keys(own).length ? own : true })
  if (status.quiet) {
    // A change of the sandbox's sign-in alone says only that.
  } else if (status.ready) log(`Claude Code ${status.version} is signed in. The jobs' CC: rungs run on it from the next ghost you start, and count against your plan.`)
  else log(`None of your Claude sign-ins works now (${status.why}): the CC: rungs are skipped until one does.`)
  if (accounts.length && status.accounts) {
    const signed = status.accounts.filter((one) => one.ready).map((one) => one.folder ?? "your usual sign-in")
    log(`They take turns on ${signed.length} Claude sign-ins, in this order: ${signed.join(", ")}. When one plan runs out, the next one carries on.`)
    for (const one of status.accounts.filter((one) => !one.ready)) log(`Not signed in now, so passed over: ${one.folder ?? "your usual sign-in"} (${one.why}).`)
  }
  if (drop) log(`${drop} is no longer used.`)
  if (sandbox) log(`ghost --sandbox runs the CC: rungs on the sign-in in ${sandbox}, in a box of their own. It is a second sign-in of your Claude account, for the sandbox alone: sign it out at claude.ai (Settings, sessions) if you stop using it.`)
  if (sandbox === null) log("ghost --sandbox no longer runs the CC: rungs; they fall to the rest of each chain there.")
  if (lead) log(rest.fallover?.chains?.lead ? "The Lead keeps the chain you wrote in ghost.json (fallover.chains.lead)." : `The Lead runs on it too, then on ${LEAD_CHAIN.slice(1).join(", ")} when your plan runs out.`)
  else log(rest.fallover?.chains?.lead ? "The Lead keeps the chain you wrote in ghost.json (fallover.chains.lead)." : "The Lead keeps its own model and goes to Claude when that plan runs out; --lead puts it on Claude first.")
  log("ghost doctor --models shows every job's model.")
  return 0
}
