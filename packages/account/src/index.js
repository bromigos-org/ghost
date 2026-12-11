// ghost and your Bromigos account. Off unless ghost.json has "account" (or GHOST_STORE_URL is set) and you
// are signed in; ghost works the same without either.
//
// ghost.json: { "account": { "store": "https://sessions.example.org", "shareTitles": false } }
//   store        your company's session store, the one BRODEC reads (the same address as `url` in
//                bromigos ghosts.toml). GHOST_STORE_URL overrides it.
//   shareTitles  send each session's title too (off: ids and state only).
// The sign-in: BROMIGOS_TOKEN where ghost runs (a personal access token with ghosts:send), used alone.

import path from "node:path"
import { companyResolver } from "../../transfer/src/mirror.js"
import { defaultStateDir, machineId, syncOnce, watchSync } from "./sync.js"

export * from "./sync.js"

const trim = (url) => (url || "").trim().replace(/\/+$/, "")
const URL_RE = /^https?:\/\/[^\s/?#@]+(\/[^\s?#]*)?$/

// ghost.json's "account", checked: { store, shareTitles } or null when it is off (the default).
export function accountConfig(config, { env = process.env, where = "ghost.json" } = {}) {
  const saved = config?.account
  if (saved !== undefined && saved !== null && saved !== false) {
    if (typeof saved !== "object" || Array.isArray(saved)) throw new Error(`${where}: "account" is an object, { "store", "shareTitles" }, or false`)
    const unknown = Object.keys(saved).filter((key) => !["store", "shareTitles"].includes(key))
    if (unknown.length) throw new Error(`${where}: "account" has no "${unknown[0]}" (it takes store and shareTitles)`)
    if (saved.store !== undefined && !URL_RE.test(saved.store ?? "")) throw new Error(`${where}: "account.store" is your session store's http(s) address, such as https://sessions.example.org`)
    if (saved.shareTitles !== undefined && typeof saved.shareTitles !== "boolean") throw new Error(`${where}: "account.shareTitles" is true or false`)
  }
  const fromEnv = trim(env.GHOST_STORE_URL)
  if (fromEnv && !URL_RE.test(fromEnv)) throw new Error("GHOST_STORE_URL is your session store's http(s) address")
  const store = fromEnv || trim(saved?.store)
  if (!store || saved === false) return null
  return { store, shareTitles: saved?.shareTitles === true }
}

// The access token to send, or null when not signed in.
export async function accessToken({ env = process.env } = {}) {
  const pasted = (env.BROMIGOS_TOKEN || "").trim()
  return pasted || null
}

// The sync for one ghost process, from the plugin's options ({ events, account, company, companyFolders }).
export function createAccountSync(options, { env = process.env, fetchImpl = fetch, token = () => accessToken({ env }) } = {}) {
  const account = options.account
  if (!account?.store || !options.events) return null
  const stateDir = path.dirname(options.events)
  const companyOf = companyResolver({ company: options.company ?? null, folders: options.companyFolders ?? {}, env })
  let machine = null
  const pass = () =>
    syncOnce({
      eventsDir: options.events,
      cursorFile: path.join(stateDir, "account-sync.json"),
      store: account.store,
      token,
      machine: (machine ??= machineId({ stateDir: stateDir || defaultStateDir(env) })),
      companyOf,
      shareTitles: account.shareTitles === true,
      fetchImpl,
    })
  return { pass, watch: (more = {}) => watchSync({ pass, ...more }) }
}
