// `ghost evaluate`: how your company's ghosts and machines did over the last day and week.
//   ghost evaluate [--company C]          draws it here
//   ghost evaluate --json                 the store's numbers, as they came
//   ghost evaluate --save                 also keeps it as a page of your company, one version a save
//
// It reads your company's session store with your own sign-in and asks no model anything.

import { accountConfig, accessToken } from "../../account/src/index.js"
import { DossierError, storeCall } from "../../account/src/dossiers.js"
import { painter, terminal } from "../../brand/src/index.js"
import { saveEvaluation } from "./evaluate-page.js"
import { evaluationLines, evaluationOf, evaluationTimes, readEvaluation } from "./evaluate.js"
import { wrapLines } from "./wrap.js"
import { companyHere } from "../../transfer/src/mirror.js"

export const EVALUATE_USAGE = "usage: ghost evaluate [--company C] [--json] [--save]"
const COMPANY_RE = /^[a-z0-9][a-z0-9-]{0,62}$/

function parse(args) {
  const out = { json: false, save: false, company: null }
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--json") out.json = true
    else if (args[i] === "--save") out.save = true
    else if (args[i] === "--company" && args[i + 1]) out.company = args[++i]
    else return null
  }
  return out
}

const NO_STORE = [
  "ghost evaluate says how a company's ghosts and machines did, from the company's session store. None is set on this",
  "computer, so there is nothing to read. What ghost can say about this computer alone: which of your models answer now",
  "(ghost doctor --models --check) and what your own sessions used (ghost stats).",
].join("\n")

export async function evaluateCommand(args, { config, configFile, env = process.env, folder = process.cwd(), fetchImpl = fetch, token, term = terminal(), zone, log = console.log, error = console.error }) {
  const got = parse(args)
  if (!got) return error(EVALUATE_USAGE), 2
  const account = accountConfig(config, { env, where: configFile })
  if (!account?.store) return error(`${NO_STORE}\n\nWith a company: ghost login, then in ${configFile}  "account": { "store": "https://sessions.example.org" }`), 2
  const company = got.company ?? companyHere(config, { env, folder })
  if (!COMPANY_RE.test(company ?? "")) return error('ghost: name the company: --company <name>, or ghost.json "company"'), 2
  const bearer = await (token ? token() : accessToken({ env, configFile, fetchImpl }))
  if (!bearer) return error("ghost: not signed in to your Bromigos account: run ghost login"), 3
  try {
    const answer = await readEvaluation({ company, get: (path) => storeCall({ store: account.store, token: bearer, fetchImpl, path }) })
    if (answer.unavailable) throw new DossierError("not_found", answer.unavailable)
    if (!evaluationOf(answer, company)) throw new DossierError("not_found", `the store has no company ${company} that your sign-in may read`)
    if (got.json) log(JSON.stringify(answer, null, 2))
    else log(evaluationLines({ answer, company, columns: term.columns ?? 80, unicode: term.unicode, paint: painter(term), wrap: wrapLines, ...evaluationTimes(zone) }).join("\n"))
    if (!got.save) return 0
    const saved = await saveEvaluation({ answer, company, save: (body) => storeCall({ store: account.store, token: bearer, fetchImpl, method: "POST", path: `/v1/t/${company}/pages`, body }) })
    // Beside --json the numbers stay alone on the output.
    ;(got.json ? error : log)(saved ? `${got.json ? "" : "\n"}Saved as your company's page "How the system is doing", version ${saved.version}.` : "Nothing to save: the store has nothing of this company yet.")
    return 0
  } catch (failure) {
    if (!(failure instanceof DossierError)) throw failure
    error(`ghost: ${failure.message}`)
    return { bad_request: 2, signed_out: 3, refused: 3, not_found: 3, conflict: 4, unreachable: 4 }[failure.code] ?? 1
  }
}
