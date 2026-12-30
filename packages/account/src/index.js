// ghost and your Bromigos account. Off unless ghost.json has "account" (or GHOST_STORE_URL is set) and you
// are signed in; ghost works the same without either.
//
// ghost.json: { "account": { "store": "https://sessions.example.org", "shareTitles": false, "transcripts": false, "history": false } }
//   store        your company's session store, the one BRODEC reads (the same address as `url` in
//                bromigos ghosts.toml). GHOST_STORE_URL overrides it.
//   shareTitles  send each session's title too (off: ids and state only).
//   transcripts  send each session's words too (what you typed and what ghost answered), read back only by
//                your own account, so you can continue the session on another of your computers
//                (`ghost continue`, continue.js). Off: they stay on this computer.
//   history      send whole sessions, the words included: ghost's, and the Claude Code and Codex ones of your
//                companies' folders, with their tool calls and subagents (history.js), read back only by your
//                own account. A choice of its own: `transcripts` never turns it on.
//   messages     your company's ghosts and VECTOR can write to your ghost sessions, and get the answer (packages/talk
//                lab.js). Off unless true: an answer is words of a session, and the company reads it
//   messagesFromMembers  the company's other people can too. Off unless true, and no set-up turns it on: their
//                questions use your plan, and are answered from your files
// The sign-in: `ghost login` (signin.js), kept until `ghost logout`; BROMIGOS_TOKEN where ghost runs (a
// personal access token with ghosts:send) stands in for it, used alone.

import os from "node:os"
import path from "node:path"
import { currentToken, keptSignIn } from "./signin.js"
import { companyResolver } from "../../transfer/src/mirror.js"
import { keepsHistory, syncHistory, watchHistory } from "./history.js"
import { createDiscovery } from "../../transfer/src/discover.js"
import { defaultStateDir, machineId, syncOnce, watchSync } from "./sync.js"

export * from "./sync.js"
export * from "./continue.js"
export * from "./history.js"
export * from "./pull.js"
export * from "./signin.js"

// ghost.json's path, as bin/ghost.mjs has it; the sign-in is kept beside it.
export const configFileOf = (env = process.env, home = os.homedir()) => path.join(env.XDG_CONFIG_HOME || path.join(home, ".config"), "ghost-shift", "ghost.json")

const trim = (url) => (url || "").trim().replace(/\/+$/, "")
const URL_RE = /^https?:\/\/[^\s/?#@]+(\/[^\s?#]*)?$/

// ghost.json's "account", checked: { store, shareTitles } or null when it is off (the default).
export function accountConfig(config, { env = process.env, where = "ghost.json" } = {}) {
  const saved = config?.account
  if (saved !== undefined && saved !== null && saved !== false) {
    if (typeof saved !== "object" || Array.isArray(saved)) throw new Error(`${where}: "account" is an object, { "store", "shareTitles", "transcripts", "history", "messages", "messagesFromMembers", "localMessages" }, or false`)
    const unknown = Object.keys(saved).filter((key) => !["store", "shareTitles", "transcripts", "history", "messages", "messagesFromMembers", "localMessages"].includes(key))
    if (unknown.length) throw new Error(`${where}: "account" has no "${unknown[0]}" (it takes store, shareTitles, transcripts, history, messages, messagesFromMembers and localMessages)`)
    if (saved.transcripts !== undefined && typeof saved.transcripts !== "boolean") throw new Error(`${where}: "account.transcripts" is true or false`)
    if (saved.history !== undefined && typeof saved.history !== "boolean") throw new Error(`${where}: "account.history" is true or false`)
    if (saved.messages !== undefined && typeof saved.messages !== "boolean") throw new Error(`${where}: "account.messages" is true or false`)
    if (saved.localMessages !== undefined && typeof saved.localMessages !== "boolean") throw new Error(`${where}: "account.localMessages" is true or false`)
    if (saved.messagesFromMembers !== undefined && typeof saved.messagesFromMembers !== "boolean") throw new Error(`${where}: "account.messagesFromMembers" is true or false`)
    if (saved.store !== undefined && !URL_RE.test(saved.store ?? "")) throw new Error(`${where}: "account.store" is your session store's http(s) address, such as https://sessions.example.org`)
    if (saved.shareTitles !== undefined && typeof saved.shareTitles !== "boolean") throw new Error(`${where}: "account.shareTitles" is true or false`)
  }
  const fromEnv = trim(env.GHOST_STORE_URL)
  if (fromEnv && !URL_RE.test(fromEnv)) throw new Error("GHOST_STORE_URL is your session store's http(s) address")
  const store = fromEnv || trim(saved?.store)
  if (!store || saved === false) return null
  return { store, shareTitles: saved?.shareTitles === true, transcripts: saved?.transcripts === true, history: saved?.history === true, messages: saved?.messages === true, messagesFromMembers: saved?.messagesFromMembers === true, localMessages: saved?.localMessages === true }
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
  const here = () => (machine ??= machineId({ stateDir: stateDir || defaultStateDir(env) }))
  const pass = () =>
    syncOnce({
      eventsDir: options.events,
      cursorFile: path.join(stateDir, "account-sync.json"),
      store: account.store,
      token,
      machine: here(),
      companyOf,
      shareTitles: account.shareTitles === true,
      // `history` has the words in it: alone they go up only to a store that takes no whole histories.
      messages: account.messages === true,
      transcripts: account.history === true ? !keepsHistory(stateDir, account.store) : account.transcripts === true,
      fetchImpl,
    })
  // The whole history, in this process: `ghost sync`. While ghost runs, the watch starts that as its own process.
  // Null unless "history" itself is on: agreeing to send words is not agreeing to this.
  const history = account.history !== true ? null : (more = {}) =>
    syncHistory({ eventsDir: options.events, stateDir, store: account.store, token, machine: here(), companyOf, discovery: env.GHOST_MIRROR === "off" || options.mirror === false ? null : createDiscovery({ env }), fetchImpl, ...more })
  const watch = ({ whole: wholeOptions = {}, ...more } = {}) => {
    const events = watchSync({ pass, ...more })
    const whole = history ? watchHistory({ active: more.active, env, onError: more.onError, ...wholeOptions }) : null
    return { ...events, stop: async () => (whole?.stop(), events.stop()) }
  }
  return { pass, history, stateDir, watch, machine: here, companyOf, token }
}
