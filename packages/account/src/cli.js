// `ghost sync`: one pass of your ghost sessions to your company's session store now, and what it did.
// While ghost runs it syncs by itself; this is for a check, or after the store was down.

import path from "node:path"
import { accountConfig, createAccountSync } from "./index.js"

export const SYNC_USAGE = "usage: ghost sync [--json]"

export async function syncCommand(args, { config, configFile, stateHome, env = process.env, fetchImpl = fetch, token, log = console.log, error = console.error }) {
  const unknown = args.filter((arg) => arg !== "--json")
  if (unknown.length) {
    error(SYNC_USAGE)
    return 2
  }
  const account = accountConfig(config, { env, where: configFile })
  if (!account) {
    error(`ghost sync: no session store set. Put it in ${configFile}:\n\n  "account": { "store": "https://sessions.example.org" }\n\nUse your own lab's address (the url in bromigos ghosts.toml).`)
    return 2
  }
  const sync = createAccountSync(
    { events: path.join(stateHome, "ghost-shift", "sessions"), account, company: config.company ?? null, companyFolders: config.companyFolders ?? {} },
    { env, fetchImpl, ...(token ? { token } : {}) },
  )
  const result = await sync.pass()
  if (args.includes("--json")) log(JSON.stringify(result))
  else if (result.error === "signed_out" && !result.message) error("ghost sync: not signed in to your Bromigos account (set BROMIGOS_TOKEN)")
  else if (result.message) error(`ghost sync: ${result.message}`)
  else {
    const host = new URL(account.store).host
    log(`Sent ${result.sent} new event${result.sent === 1 ? "" : "s"} of ${result.sessions} session${result.sessions === 1 ? "" : "s"} to ${host}.`)
    if (result.skipped) log(`${result.skipped} session${result.skipped === 1 ? " belongs" : "s belong"} to no company of your account here (ghost.json "companyFolders" or "company" says which), so stayed on this computer.`)
    for (const refused of result.refused) log(`The store refused an event of ${refused.session}: ${refused.reason ?? "no reason given"}.`)
  }
  return result.error ? (result.error === "unreachable" ? 4 : 3) : 0
}
