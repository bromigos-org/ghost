// `ghost ticket` and `ghost tickets`: file a ticket from the command line, set up the ticket service, and
// show where this folder's tickets go.

import fs from "node:fs"
import readline from "node:readline/promises"
import { HEADINGS, PERSON_FIELDS } from "./style.js"
import { describeResult, fileTicket } from "./index.js"
import { folderRemote, loadCompanies, rememberPlace, rememberedPlace, resolvePlace } from "./places.js"
import { readKey, setupTickets, ticketsConfig } from "./service.js"

const FLAGS = {
  "--what": "what",
  "--why": "why",
  "--accept": "if_accepted",
  "--decline": "if_declined",
  "--risk": "risk",
  "--done-when": "done_when",
  "--files": "files",
  "--evidence": "evidence",
  "--start": "start",
  "--not-in-scope": "not_in_scope",
  "--kind": "kind",
  "--size": "size",
  "--project": "project",
}
const SWITCHES = new Set(["--ready", "--dry-run", "--json"])

export const TICKET_USAGE = `usage: ghost ticket "<title>" [--what ..] [--why ..] [--accept ..] [--decline ..] [--risk ..]
                    [--done-when ..] [--files a,b] [--evidence ..] [--kind fix] [--size N]
                    [--project ID | company/ID] [--ready] [--dry-run] [--json] [--from <file.json>]
At a terminal, ghost asks for each section you left out. --ready hands it to the company's ghosts.`

export const TICKETS_USAGE = `usage: ghost tickets setup --url <ticket service> --companies <map.json> [--key-stdin] [--store keyring|file]
       ghost tickets where [folder]`

function parse(args, { valued, switches }) {
  const out = { rest: [], flags: {}, on: new Set() }
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (switches.has(arg)) out.on.add(arg)
    else if (valued.includes(arg)) {
      const value = args[++i]
      if (value === undefined || value.startsWith("--")) throw new Error(`${arg} needs a value`)
      out.flags[arg] = value
    } else if (arg.startsWith("--")) throw new Error(`unknown option ${arg}`)
    else out.rest.push(arg)
  }
  return out
}

const list = (text) =>
  String(text)
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)

async function promptMissing(fields, { input, output }) {
  const rl = readline.createInterface({ input, output })
  try {
    for (const key of [...PERSON_FIELDS, "done_when", "kind"]) {
      if (String(fields[key] ?? "").trim()) continue
      const label = key === "done_when" ? "Done when (one check someone can run or read)" : key === "kind" ? "Kind (fix, feature, test, docs, ...)" : HEADINGS[key]
      fields[key] = (await rl.question(`${label}: `)).trim()
    }
  } finally {
    rl.close()
  }
  return fields
}

async function askPlace(options, why, { input, output }) {
  const rl = readline.createInterface({ input, output })
  try {
    output.write(`Which project does this go to? ${why}.\n`)
    options.forEach((option, i) => output.write(`  ${i + 1}. ${option.label}\n`))
    for (;;) {
      const answer = Number.parseInt((await rl.question(`Number (1-${options.length}): `)).trim(), 10)
      if (answer >= 1 && answer <= options.length) return options[answer - 1]
    }
  } finally {
    rl.close()
  }
}

// `ghost ticket ...`: returns the exit code.
export async function ticketCommand(args, { cwd, config, configFile, env = process.env, input = process.stdin, output = process.stdout, log = console.log, error = console.error, who }) {
  let parsed
  try {
    parsed = parse(args, { valued: [...Object.keys(FLAGS), "--from"], switches: SWITCHES })
  } catch (problem) {
    error(`ghost: ${problem.message}\n${TICKET_USAGE}`)
    return 2
  }
  const fields = parsed.flags["--from"] ? JSON.parse(fs.readFileSync(parsed.flags["--from"], "utf8")) : {}
  if (parsed.rest.length > 1) {
    error(`ghost: put the title in quotes, as one argument\n${TICKET_USAGE}`)
    return 2
  }
  if (parsed.rest[0]) fields.title = parsed.rest[0]
  if (!fields.title) {
    error(TICKET_USAGE)
    return 2
  }
  for (const [flag, key] of Object.entries(FLAGS)) {
    if (!(flag in parsed.flags)) continue
    const value = parsed.flags[flag]
    fields[key] = key === "files" || key === "evidence" ? list(value) : key === "size" ? Number.parseInt(value, 10) : value
  }
  const tickets = ticketsConfig(config, configFile)
  if (!tickets) {
    error("ghost: tickets are off. Set up a ticket service first: ghost tickets setup --url <url> --companies <map.json> (docs/tickets.md)")
    return 1
  }
  const interactive = Boolean(input.isTTY) && !parsed.on.has("--json")
  if (interactive) await promptMissing(fields, { input, output })
  const { key } = readKey(tickets, { configFile, env })
  const common = { folder: cwd, who, config: tickets, key, ready: parsed.on.has("--ready"), dryRun: parsed.on.has("--dry-run") }
  let outcome = await fileTicket({ ...common, fields })
  if (outcome.result === "ask" && interactive) {
    const chosen = await askPlace(outcome.options, outcome.why, { input, output })
    rememberPlace(cwd, chosen)
    outcome = await fileTicket({ ...common, fields: { ...fields, project: `${chosen.company}/${chosen.project}` } })
  }
  if (parsed.on.has("--json")) log(JSON.stringify(outcome, null, 2))
  else if (outcome.result === "ask") error(`ghost: ${outcome.why}. Say where with --project: ${outcome.options.map((o) => `${o.company}/${o.project} (${o.label})`).join(", ")}`)
  else log(describeResult(outcome))
  return ["created", "present", "preview"].includes(outcome.result) ? 0 : 1
}

// `ghost tickets setup|where`: returns the exit code.
export async function ticketsCommand(args, { cwd, config, configFile, readConfig, writeConfig, readKeyText, env = process.env, log = console.log, error = console.error }) {
  const [sub, ...rest] = args
  if (sub === "setup") {
    let parsed
    try {
      parsed = parse(rest, { valued: ["--url", "--companies", "--store"], switches: new Set(["--key-stdin"]) })
    } catch (problem) {
      error(`ghost: ${problem.message}\n${TICKETS_USAGE}`)
      return 2
    }
    if (!parsed.flags["--url"] || !parsed.flags["--companies"]) {
      error(TICKETS_USAGE)
      return 2
    }
    const key = (await readKeyText({ stdin: parsed.on.has("--key-stdin"), url: parsed.flags["--url"] })).trim()
    const saved = await setupTickets({ url: parsed.flags["--url"], key, companies: parsed.flags["--companies"], store: parsed.flags["--store"], configFile, readConfig, writeConfig, loadMap: loadCompanies, env })
    log(`ticket service: ${saved.url} answers${saved.served.length ? `, for ${saved.served.join(", ")}` : ""}`)
    if (saved.unknown.length) log(`note: your map has companies the service does not serve: ${saved.unknown.join(", ")}`)
    log(`saved: the URL and the map's path in ghost.json; ${saved.store === "keyring" ? "the key in your login keyring" : "the key in tickets.key beside it (only you can read it)"}`)
    return 0
  }
  if (sub === "where") {
    const tickets = ticketsConfig(config, configFile)
    if (!tickets) {
      log("tickets are off: ghost.json has no \"tickets\"")
      return 0
    }
    const folder = rest[0] ?? cwd
    const remote = folderRemote(folder)
    const found = resolvePlace({ companies: loadCompanies(tickets.companies), remote, remembered: rememberedPlace(folder) })
    if (found.place) log(`${found.place.label} (${found.place.how})`)
    else log(`not settled: ${found.why}. ghost asks the first time a ticket is filed here. Options: ${found.ask.map((o) => o.label).join("; ")}`)
    return 0
  }
  error(TICKETS_USAGE)
  return 2
}
