// The ticket service a ghost sends its tickets to: an HTTP service that holds the tracker's credentials and
// files the item, so no tracker token is ever on this machine or in a model's reach. ghost.json keeps its
// URL and the company map's path; the key that opens it is kept like the gateway's key (the login keyring,
// or a 0600 file beside ghost.json), never in ghost.json. GHOST_TICKETS_KEY overrides it.
//
// The protocol, ghost-shift.tickets/1 (docs/tickets.md has it whole):
//   GET  <url>/v1/ghost/hello     -> 200 { schema: 1, protocol, companies: [ids] }
//   POST <url>/v1/ghost/tickets   { schema: 1, company, project, key, title, text, ready, origin: { repo } }
//                                 -> 200 { result: created | present | refused, ref, url, why }
// with `Authorization: Bearer <key>`. A ticket's key is its identity: sending the same key again files
// nothing (`present`).

import { spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"

export const PROTOCOL = "ghost-shift.tickets/1"
export const KEYRING = { service: "ghost", account: "tickets" }
const trim = (url) => (url || "").trim().replace(/\/+$/, "")

export function keyFilePath(configFile) {
  return path.join(path.dirname(configFile), "tickets.key")
}

const hasSecretTool = (env) => (env.PATH || "").split(path.delimiter).some((dir) => dir && fs.existsSync(path.join(dir, "secret-tool")))

// ghost.json's "tickets", checked: { url, companies, key } or null when tickets are off (the default).
export function ticketsConfig(config, configFile) {
  const saved = config?.tickets
  if (saved === undefined || saved === null || saved === false) return null
  const where = configFile ?? "ghost.json"
  if (typeof saved !== "object" || Array.isArray(saved)) throw new Error(`${where}: "tickets" is an object, { "url", "companies" }, or false`)
  const unknown = Object.keys(saved).filter((key) => !["url", "companies", "key"].includes(key))
  if (unknown.length) throw new Error(`${where}: "tickets" has no "${unknown[0]}" (it takes url, companies and key)`)
  if (!/^https?:\/\/[^\s/]+/.test(saved.url ?? "")) throw new Error(`${where}: "tickets.url" is the ticket service's http(s) URL`)
  if (typeof saved.companies !== "string" || !saved.companies) throw new Error(`${where}: "tickets.companies" is the path of your company map`)
  if (saved.key !== undefined && !["keyring", "file"].includes(saved.key)) throw new Error(`${where}: "tickets.key" is keyring or file`)
  const companies = path.isAbsolute(saved.companies) ? saved.companies : path.resolve(path.dirname(where), saved.companies)
  return { url: trim(saved.url), companies, key: saved.key ?? null }
}

export function readKey(tickets, { configFile, env = process.env } = {}) {
  if (env.GHOST_TICKETS_KEY) return { key: env.GHOST_TICKETS_KEY, from: "environment" }
  if (tickets?.key === "keyring" && hasSecretTool(env)) {
    const result = spawnSync("secret-tool", ["lookup", "service", KEYRING.service, "account", KEYRING.account, "url", tickets.url], { encoding: "utf8", env, timeout: 15_000 })
    const key = result.status === 0 ? result.stdout.trim() : ""
    return key ? { key, from: "keyring" } : { key: "", from: null, missing: "keyring" }
  }
  if (tickets?.key === "file" && configFile) {
    try {
      const key = fs.readFileSync(keyFilePath(configFile), "utf8").trim()
      if (key) return { key, from: "file" }
    } catch {}
    return { key: "", from: null, missing: "file" }
  }
  return { key: "", from: null }
}

function writeKey(url, key, store, { configFile, env }) {
  if (store === "keyring") {
    const result = spawnSync("secret-tool", ["store", "--label", `ghost ticket service key (${url})`, "service", KEYRING.service, "account", KEYRING.account, "url", url], { input: key, encoding: "utf8", env, timeout: 30_000 })
    if (result.status !== 0) throw new Error(`the login keyring did not take the key (${(result.stderr || "").trim() || `secret-tool exit ${result.status}`}); try --store file`)
    fs.rmSync(keyFilePath(configFile), { force: true })
  } else {
    const file = keyFilePath(configFile)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(`${file}.tmp`, `${key}\n`, { mode: 0o600 })
    fs.chmodSync(`${file}.tmp`, 0o600)
    fs.renameSync(`${file}.tmp`, file)
  }
}

async function call(url, key, route, { method = "GET", body, fetchImpl = fetch, timeoutMs = 20_000 } = {}) {
  let response
  try {
    response = await fetchImpl(`${url}${route}`, {
      method,
      headers: { authorization: `Bearer ${key}`, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (error) {
    return { ok: false, error: `the ticket service did not answer at ${url} (${error.cause?.code ?? error.message})` }
  }
  let data = null
  try {
    data = await response.json()
  } catch {}
  if (response.status === 401 || response.status === 403) return { ok: false, status: response.status, error: `the ticket service refused the key (HTTP ${response.status})` }
  if (!response.ok) return { ok: false, status: response.status, error: `the ticket service answered HTTP ${response.status}${data?.why ? `: ${data.why}` : ""}` }
  return { ok: true, data }
}

export async function hello(url, key, options) {
  const answer = await call(trim(url), key, "/v1/ghost/hello", options)
  if (!answer.ok) return answer
  if (answer.data?.protocol !== PROTOCOL) return { ok: false, error: `${url} is not a ghost ticket service (it does not speak ${PROTOCOL})` }
  return { ok: true, companies: Array.isArray(answer.data.companies) ? answer.data.companies : [] }
}

// `ghost tickets setup`: check the service answers with this key and the map reads, then keep the URL and
// the map's path in ghost.json and the key in the keyring or a 0600 file. Nothing is saved on a refusal.
export async function setupTickets({ url, key, companies, store, configFile, readConfig, writeConfig, loadMap, env = process.env, fetchImpl }) {
  url = trim(url)
  if (!/^https?:\/\/[^\s/]+/.test(url)) throw new Error(`--url needs the ticket service's http(s) URL (got ${JSON.stringify(url)})`)
  if (!key) throw new Error("no key given: pipe it in with --key-stdin, or type it when asked")
  if (/\s/.test(key)) throw new Error("the key has a space or a line break in it; give the key alone")
  store = store || (hasSecretTool(env) ? "keyring" : "file")
  if (!["keyring", "file"].includes(store)) throw new Error(`--store is keyring or file, not ${store}`)
  companies = path.resolve(companies ?? "")
  const map = loadMap(companies)
  const answer = await hello(url, key, { fetchImpl })
  if (!answer.ok) throw new Error(`${answer.error}; nothing was saved`)
  const unknown = map.map((company) => company.id).filter((id) => answer.companies.length && !answer.companies.includes(id))
  writeKey(url, key, store, { configFile, env })
  writeConfig({ ...readConfig(), tickets: { url, companies, key: store } })
  return { url, companies, store, served: answer.companies, unknown }
}

export async function sendTicket({ url, key, ticket, fetchImpl }) {
  const answer = await call(trim(url), key, "/v1/ghost/tickets", { method: "POST", body: { schema: 1, ...ticket }, fetchImpl })
  if (!answer.ok) return { result: "failed", why: answer.error }
  const data = answer.data ?? {}
  if (!["created", "present", "refused"].includes(data.result)) return { result: "failed", why: "the ticket service gave no result" }
  return { result: data.result, ref: typeof data.ref === "string" ? data.ref : null, url: typeof data.url === "string" ? data.url : null, why: typeof data.why === "string" ? data.why : null }
}
