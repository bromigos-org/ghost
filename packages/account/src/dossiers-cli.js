// `ghost dossiers` and `ghost dossier`: your company's Dossiers from the terminal, with your Bromigos sign-in.
//   ghost dossiers [WORDS] [--company C] [--json]          the shelf, pinned first; WORDS narrow it
//   ghost dossier open <id|words> [--company C] [--json]    one, as plain text
//   ghost dossier write --title "…" [FILE|-] [--company C]  a new one, for the company's members
//   ghost dossier write <id|words> [FILE|-] [--company C]   the next version of one: ghost's note in it

import fs from "node:fs"
import { accountConfig, accessToken } from "./index.js"
import { DossierError, listDossiers, openDossier, writeDossier } from "./dossiers.js"
import { companyHere } from "../../transfer/src/mirror.js"

export const DOSSIER_USAGE = [
  "usage: ghost dossiers [WORDS] [--company C] [--json]",
  "       ghost dossier open <id|words> [--company C] [--json]",
  "       ghost dossier write (--title \"…\" | <id|words>) [FILE|-] [--company C] [--json]",
].join("\n")

function parse(args) {
  const out = { rest: [], json: false, company: null, title: null }
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--json") out.json = true
    else if (args[i] === "--company") out.company = args[++i] ?? ""
    else if (args[i] === "--title") out.title = args[++i] ?? ""
    else if (args[i].startsWith("--")) return null
    else out.rest.push(args[i])
  }
  return out
}

export async function dossierCommand(command, args, { config, configFile, env = process.env, folder = process.cwd(), fetchImpl = fetch, token, readStdin = () => fs.readFileSync(0, "utf8"), log = console.log, error = console.error }) {
  const got = parse(args)
  const verb = command === "dossiers" ? "list" : got?.rest.shift()
  if (!got || !["list", "open", "write"].includes(verb) || (verb === "open" && got.rest.length !== 1)) {
    error(DOSSIER_USAGE)
    return 2
  }
  const account = accountConfig(config, { env, where: configFile })
  if (!account) {
    error(`ghost: no session store set. Put it in ${configFile}:\n\n  "account": { "store": "https://sessions.example.org" }`)
    return 2
  }
  const company = got.company ?? companyHere(config, { env, folder })
  const bearer = await (token ? token() : accessToken({ env, configFile, fetchImpl }))
  if (!bearer) {
    error("ghost: not signed in to your Bromigos account: run ghost login")
    return 3
  }
  const base = { store: account.store, token: bearer, company, fetchImpl }
  try {
    if (verb === "list") {
      const pages = await listDossiers({ ...base, words: got.rest.join(" ") })
      if (got.json) log(JSON.stringify({ company, dossiers: pages }))
      else if (!pages.length) log(`${company} has no Dossiers${got.rest.length ? " that match" : ""} yet.`)
      else for (const page of pages) log(`${page.pinned ? "*" : " "} ${page.title}  (${page.page_id}, version ${page.version}, ${String(page.updated_at ?? "").slice(0, 10)})`)
      return 0
    }
    if (verb === "open") {
      const page = await openDossier({ ...base, ref: got.rest[0] })
      log(got.json ? JSON.stringify(page) : page.text)
      return 0
    }
    const ref = got.title === null ? got.rest.shift() : null
    if (got.title === null && !ref) {
      error(DOSSIER_USAGE)
      return 2
    }
    const from = got.rest[0] ?? "-"
    const text = from === "-" ? readStdin() : fs.readFileSync(from, "utf8")
    const saved = await writeDossier({ ...base, title: got.title, ref, text })
    if (got.json) log(JSON.stringify(saved))
    else log(`${saved.status === "duplicate" ? "Already saved" : "Saved"}: ${saved.page_id}, version ${saved.version}. It's on ${company}'s Dossiers in BRODEC.${saved.screened ? ` The store took out ${saved.screened}.` : ""}`)
    return 0
  } catch (failure) {
    if (!(failure instanceof DossierError)) throw failure
    error(`ghost: ${failure.message}`)
    return { bad_request: 2, signed_out: 3, refused: 3, not_found: 3, conflict: 4, unreachable: 4 }[failure.code] ?? 1
  }
}
