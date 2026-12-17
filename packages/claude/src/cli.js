// `ghost setup --claude [--lead | --no-lead]` and `--no-claude`: connects your own signed-in Claude Code, or lets go of
// it. Nothing is saved unless the program itself says it is signed in.
import { claudeConfig, claudeStatus, LEAD_CHAIN } from "./index.js"

const USAGE = "usage: ghost setup --claude [--lead | --no-lead] | --no-claude"

export async function claudeSetup(args, { readConfig, writeConfig, env = process.env, log = (line) => console.log(line), error = (line) => console.error(line) }) {
  const known = ["--claude", "--no-claude", "--lead", "--no-lead"]
  const off = args.includes("--no-claude")
  if (args.some((arg) => !known.includes(arg)) || (off && args.length > 1) || (args.includes("--lead") && args.includes("--no-lead"))) return error(USAGE), 2
  const { claude: before, ...rest } = readConfig()
  if (off) {
    writeConfig(rest)
    log("ghost no longer uses your Claude Code. You are still signed in to it.")
    return 0
  }
  const now = claudeConfig({ claude: before }) ?? claudeConfig({ claude: true })
  const status = await claudeStatus(now, { env })
  if (!status.ready) return error(`ghost: not connected: ${status.why}.`), 1
  const lead = args.includes("--lead") || (now.lead && !args.includes("--no-lead"))
  const own = { ...(before && typeof before === "object" ? before : {}) }
  delete own.lead
  if (lead) own.lead = true
  writeConfig({ ...rest, claude: Object.keys(own).length ? own : true })
  log(`Claude Code ${status.version} is signed in. The jobs' CC: rungs run on it from the next ghost you start, and count against your plan.`)
  if (lead) log(rest.fallover?.chains?.lead ? "The Lead keeps the chain you wrote in ghost.json (fallover.chains.lead)." : `The Lead runs on it too, then on ${LEAD_CHAIN.slice(1).join(", ")} when your plan runs out.`)
  else log("The Lead stays on its own chain; ghost setup --claude --lead puts it on Claude too.")
  log("ghost doctor --models shows every job's model.")
  return 0
}
