// ghost and your Bromigos account. Off unless ghost.json has "account" (or GHOST_STORE_URL is set) and you
// are signed in; ghost works the same without either.
//
// ghost.json: { "account": { "store": "https://sessions.example.org", "shareTitles": false, "transcripts": false } }
//   store        your company's session store, the one BRODEC reads (the same address as `url` in
//                bromigos ghosts.toml). GHOST_STORE_URL overrides it.
//   shareTitles  send each session's title too (off: ids and state only).
//   transcripts  send each session's words too (what you typed and what ghost answered), read back only by
//                your own account, so you can continue the session on another of your computers
//                (`ghost continue`, continue.js). Off: they stay on this computer.
// The sign-in: `ghost login` (signin.js), kept until `ghost logout`; BROMIGOS_TOKEN where ghost runs (a
// personal access token with ghosts:send) stands in for it, used alone.

import os from "node:os"
import path from "node:path"
import { currentToken, keptSignIn } from "./signin.js"
import { companyResolver } from "../../transfer/src/mirror.js"
import { defaultStateDir, machineId, syncOnce, watchSync } from "./sync.js"

export * from "./sync.js"
export * from "./continue.js"
export * from "./signin.js"

// ghost.json's path, as bin/ghost.mjs has it; the sign-in is kept beside it.
export const configFileOf = (env = process.env, home = os.homedir()) => path.join(env.XDG_CONFIG_HOME || path.join(home, ".config"), "ghost-shift", "ghost.json")

const trim = (url) => (url || "").trim().replace(/\/+$/, "")
const URL_RE = /^https?:\/\/[^\s/?#@]+(\/[^\s?#]*)?$/

// ghost.json's "account", checked: { store, shareTitles } or null when it is off (the default).
export function accountConfig(config, { env = process.env, where = "ghost.json" } = {}) {
  const saved = config?.account
  if (saved !== undefined && saved !== null && saved !== false) {
    if (typeof saved !== "object" || Array.isArray(saved)) throw new Error(`${where}: "account" is an object, { "store", "shareTitles", "transcripts" }, or false`)
    const unknown = Object.keys(saved).filter((key) => !["store", "shareTitles", "transcripts"].includes(key))
    if (unknown.length) throw new Error(`${where}: "account" has no "${unknown[0]}" (it takes store, shareTitles and transcripts)`)
    if (saved.transcripts !== undefined && typeof saved.transcripts !== "boolean") throw new Error(`${where}: "account.transcripts" is true or false`)
    if (saved.store !== undefined && !URL_RE.test(saved.store ?? "")) throw new Error(`${where}: "account.store" is your session store's http(s) address, such as https://sessions.example.org`)
    if (saved.shareTitles !== undefined && typeof saved.shareTitles !== "boolean") throw new Error(`${where}: "account.shareTitles" is true or false`)
  }
  const fromEnv = trim(env.GHOST_STORE_URL)
  if (fromEnv && !URL_RE.test(fromEnv)) throw new Error("GHOST_STORE_URL is your session store's http(s) address")
  const store = fromEnv || trim(saved?.store)
  if (!store || saved === false) return null
  return { store, shareTitles: saved?.shareTitles === true, transcripts: saved?.transcripts === true }
}

// The access token to send, or null when not signed in: BROMIGOS_TOKEN, else the kept sign-in, refreshed.
export async function accessToken({ env = process.env, configFile = configFileOf(env), fetchImpl = fetch, now } = {}) {
  const kept = keptSignIn({ configFile, env })
  const got = await currentToken({ kept, lockFile: path.join(path.dirname(configFile), "sign-in.lock"), env, fetchImpl, ...(now ? { now } : {}) })
  return got.token
}

// The sync for one ghost process, from the plugin's options ({ events, account, company, companyFolders }).
export function createAccountSync(options, { env = process.env, fetchImpl = fetch, configFile, token = () => accessToken({ env, fetchImpl, ...(configFile ? { configFile } : {}) }) } = {}) {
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
      transcripts: account.transcripts === true,
      fetchImpl,
    })
  return { pass, watch: (more = {}) => watchSync({ pass, ...more }) }
}
