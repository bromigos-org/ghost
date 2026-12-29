// Your company in ghost's sidebar and Tickets view, read from your company's session store with the sign-in
// ghost already keeps (`ghost login`, scope lab:read). Its reads on the store's people's port:
//   GET <store>/v1/stats?companies=<company>&days=7&bucket=day     how work flows, the writers' room
//   GET <store>/v1/command?companies=<company>&days=7&done_limit=1  the open cards, who moves each next
//   GET <store>/v1/plans?companies=<company>                       every subscription's use, Copilot's credits too
//   GET <store>/v1/t/<company>/vector                              what VECTOR did and why, where the lab runs it
// once a minute (the store keeps each answer a minute per person, so reading faster gains nothing). Off
// unless ghost.json has "account" and the session's folder belongs to a company (companyFolders, GHOST_COMPANY,
// "company"); a personal folder shows nothing. When the store can't be reached or won't take the sign-in, the
// view says "company view unavailable" and why, keeps the last answer it had (marked as old), and never
// holds up anything else: every read is in the background, with a time limit.
//
// The sign-in is only read here, never refreshed: the keyring through `secret-tool` run in the background
// (never a synchronous call on the screen's thread), else sign-in.json. ghost's own sync, which runs wherever
// `account` is on, keeps it fresh; a token that has run out waits for that, and the last answer stays. It is
// read again on every pass, so `ghost logout` or another account takes effect within a minute.

import { spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { accountConfig, configFileOf } from "../../account/src/index.js"
import { KEYRING, signInFile } from "../../account/src/signin.js"
import { companyResolver, PERSONAL } from "../../transfer/src/mirror.js"
import { companyView, ticketsView } from "./view.js"

export * from "./view.js"
export * from "./open.js"
export * from "./work.js"
export * from "./trail.js"
export * from "./workfeed.js"
export * from "./fleet.js"
export * from "./maze.js"
export * from "./faces.js"
export * from "./nextturn.js"
export * from "./stagelines.js"
export * from "./holds.js"
export * from "./throughput.js"
export * from "./evaluate.js"
export * from "./bars.js"
export * from "./wrap.js"
export * from "./room.js"

export const REFRESH_MS = 60_000
export const TIMEOUT_MS = 15_000
export const VECTOR_TIMEOUT_MS = 2_500 // VECTOR's record: the rest of the view never waits longer for it
const COMPANY_RE = /^[a-z0-9][a-z0-9-]{0,62}$/

// ghost.json as it is now ({} when missing or unreadable: the view is then off, never an error on screen).
export function readConfig(file) {
  try {
    const config = JSON.parse(fs.readFileSync(file, "utf8"))
    return config && typeof config === "object" && !Array.isArray(config) ? config : {}
  } catch {
    return {}
  }
}

// Where a folder's company view comes from: { store, company } or null when it is off.
export function placeOf({ config, folder, env = process.env }) {
  let account
  try {
    account = accountConfig(config, { env })
  } catch {
    return null
  }
  if (!account?.store) return null
  const company = companyResolver({ company: config.company ?? null, folders: config.companyFolders ?? {}, env })(folder)
  if (!company || company === PERSONAL || !COMPANY_RE.test(company)) return null
  return { store: account.store, company }
}

// The kept sign-in's access token, read without blocking: { token, who } or { token: null, why, who }. `who` is
// the account it is (the sign-in's subject; for a pasted token, a digest of it), so an answer one account read is
// never shown to another.
export async function readToken({ configFile, env = process.env, now = Date.now(), timeoutMs = 15_000, run = runQuietly } = {}) {
  // ghost started with BROMIGOS_TOKEN, which only its sync plugin holds: say so rather than read another sign-in.
  if (env.GHOST_ACCOUNT_PASTED === "1" && !(env.BROMIGOS_TOKEN || "").trim()) return { token: null, why: "pasted", who: null }
  const pasted = (env.BROMIGOS_TOKEN || "").trim()
  if (pasted) return { token: pasted, who: `token:${crypto.createHash("sha256").update(pasted).digest("hex").slice(0, 16)}` }
  let saved = null
  const file = signInFile(configFile)
  if (fs.existsSync(file)) {
    try {
      saved = JSON.parse(await fs.promises.readFile(file, "utf8"))
    } catch {}
  } else if (onPath("secret-tool", env)) {
    const out = await run("secret-tool", ["lookup", "service", KEYRING.service, "account", KEYRING.account], { env, timeoutMs })
    try {
      saved = out ? JSON.parse(out) : null
    } catch {}
  }
  if (!saved?.access_token) return { token: null, why: "signed_out", who: null }
  // A subject is unique only within its issuer: both name the account.
  const who = saved.sub ? `${saved.issuer ?? ""}#${saved.sub}` : `token:${crypto.createHash("sha256").update(String(saved.refresh_token ?? saved.access_token)).digest("hex").slice(0, 16)}`
  if (!(saved.expires_at > now + 5_000)) return { token: null, why: "expired", who }
  return { token: saved.access_token, who }
}

const onPath = (name, env) => (env.PATH || "").split(path.delimiter).some((dir) => dir && fs.existsSync(path.join(dir, name)))

// A program's standard output, or null; in the background, ended at the time limit.
function runQuietly(program, args, { env, timeoutMs }) {
  return new Promise((resolve) => {
    let out = ""
    let child
    try {
      child = spawn(program, args, { env, stdio: ["ignore", "pipe", "ignore"] })
    } catch {
      return resolve(null)
    }
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs)
    timer.unref?.()
    child.stdout.on("data", (chunk) => (out += chunk))
    child.on("error", () => resolve(null))
    child.on("close", (code) => {
      clearTimeout(timer)
      resolve(code === 0 ? out.trim() : null)
    })
  })
}

export class CompanyError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

export async function get({ store, token, route, fetchImpl = fetch, timeoutMs = TIMEOUT_MS }) {
  let answer
  try {
    answer = await fetchImpl(`${store}${route}`, { headers: { authorization: `Bearer ${token}`, accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) })
  } catch (error) {
    throw new CompanyError("unreachable", `the session store did not answer (${error.cause?.code ?? error.name})`)
  }
  if (answer.status === 401) throw new CompanyError("signed_out", "the store did not take your sign-in: run ghost login")
  if (answer.status === 403) throw new CompanyError("refused", "your sign-in may not read this company: ghost login asks for lab:read")
  if (answer.status === 404) throw new CompanyError("not_found", "the session store has no such thing")
  if (!answer.ok) throw new CompanyError("unreachable", `the session store answered ${answer.status}`)
  try {
    return await answer.json()
  } catch {
    throw new CompanyError("unreachable", "the session store's answer was not JSON")
  }
}

// One read of every answer: { stats, command, plans, vector }, or a CompanyError.
export async function readCompany({ store, token, company, fetchImpl = fetch, timeoutMs = TIMEOUT_MS }) {
  const q = `companies=${encodeURIComponent(company)}&days=7`
  const [stats, command, plans, vector] = await Promise.allSettled([
    get({ store, token, route: `/v1/stats?${q}&bucket=day`, fetchImpl, timeoutMs }),
    get({ store, token, route: `/v1/command?${q}&done_limit=1`, fetchImpl, timeoutMs }),
    // Every subscription, Copilot included (a store without the route answers 404: the statistics' accounts then).
    get({ store, token, route: `/v1/plans?companies=${encodeURIComponent(company)}`, fetchImpl, timeoutMs }).catch((error) => (error.code === "not_found" ? null : Promise.reject(error))),
    // VECTOR's record is an extra: without it (an older store, one that fails here or is slow) the rest still shows.
    get({ store, token, route: `/v1/t/${encodeURIComponent(company)}/vector`, fetchImpl, timeoutMs: Math.min(timeoutMs, VECTOR_TIMEOUT_MS) }).catch(() => null),
  ])
  // A refused sign-in says more than a store that is away: it wins, whichever answered first.
  const failed = [stats, command, plans].filter((one) => one.status === "rejected").map((one) => one.reason)
  if (failed.length) throw failed.find((error) => ["signed_out", "refused"].includes(error.code)) ?? failed[0]
  return { stats: stats.value, command: command.value, plans: plans.value, vector: vector.value }
}

// The view for one folder, refreshed every `every` ms while anyone listens:
//   { state: "off" }                                  no account, or a personal folder: show nothing
//   { state: "loading", company }                     the first read is on its way
//   { state: "ok", company, view, tickets, at }       `at`: when the store answered
//   { state: "unavailable", company, why, code, view?, tickets?, at? }   the last good answer, if any, stays
// ghost.json: the path ghost was started with (GHOST_USER_CONFIG, set for OpenCode), else where it would be.
export const userConfigFile = (env = process.env) => (path.isAbsolute(env.GHOST_USER_CONFIG ?? "") ? env.GHOST_USER_CONFIG : configFileOf(env))

export function createCompanyFeed({ folder, env = process.env, configFile = userConfigFile(env), fetchImpl = fetch, every = REFRESH_MS, now = () => Date.now(), token = readToken } = {}) {
  const listeners = new Set()
  let current = { state: "loading" }
  let timer = null
  let running = null
  // Each change of place starts a new generation; a read from an older one never reaches the screen.
  let generation = 0
  const set = (next) => {
    current = next
    for (const listener of listeners) listener(current)
  }
  function refresh() {
    if (running) return running
    const mine = generation
    // Nothing reaches the screen for a place that is no longer this folder's: ghost.json is read again before
    // every word, and a read for a place that moved ends there, with a fresh one for the new place.
    const moved = () => {
      generation++
      setTimeout(() => void (listeners.size && refresh()), 0)
    }
    const here = (next) => {
      const there = placeOf({ config: readConfig(configFile), folder, env })
      return next.state === "off" ? !there : there?.store === next.store && there?.company === next.company
    }
    const settle = (next) => {
      if (mine !== generation) return
      if (!here(next)) return moved()
      set(next)
    }
    const work = (async () => {
      const place = placeOf({ config: readConfig(configFile), folder, env })
      if (!place) return settle({ state: "off" })
      // Another store or company: what was shown goes at once, before anything is read.
      if (current.store !== place.store || current.company !== place.company) settle({ state: "loading", ...place, who: null })
      const got = await token({ configFile, env, now: now() })
      // The place moved while the sign-in was read: this read is over before anything is sent anywhere.
      if (mine !== generation) return
      // The last answer stays only for the same store, company and account, and only while the store is away or
      // the sign-in is being renewed: a sign-in the store refuses, or another account, shows nothing of it.
      const same = current.store === place.store && current.company === place.company && current.who === got.who
      const last = same && current.view ? { view: current.view, tickets: current.tickets, at: current.at } : {}
      if (!same) settle({ state: "loading", ...place, who: got.who })
      try {
        if (!got.token) {
          if (got.why === "expired") throw new CompanyError("renewing", "your sign-in is being renewed: ghost tries again in a minute")
          throw new CompanyError("signed_out", got.why === "pasted" ? "ghost runs on BROMIGOS_TOKEN here: run ghost login to see your company" : "not signed in: run ghost login")
        }
        // A listener may have stopped looking while it was told the place is loading, or ghost.json may have
        // moved the folder to another store or company while the sign-in was read: check both once more, and
        // send nothing for a place that is no longer this folder's (the next read is for the new one).
        if (mine !== generation) return
        if (!here(place)) return moved()
        const { stats, command, plans, vector } = await readCompany({ store: place.store, token: got.token, company: place.company, fetchImpl })
        const at = new Date(now()).toISOString()
        settle({ state: "ok", ...place, who: got.who, view: companyView({ stats, command, plans, vector, company: place.company, now: now() }), tickets: ticketsView(command, place.company), at })
      } catch (error) {
        const code = error.code ?? "unreachable"
        settle({ state: "unavailable", ...place, who: got.who, code, why: error.message, ...(["unreachable", "renewing"].includes(code) ? last : {}) })
      }
    })().finally(() => {
      if (running === work) running = null
    })
    running = work
    return work
  }
  return {
    get: () => current,
    refresh,
    subscribe(listener) {
      // Nobody was looking: nothing kept from before is shown (the account, the company or the store may have
      // changed since), and a read still on its way from then is dropped. A fresh read starts now.
      const cold = !listeners.size
      listeners.add(listener)
      const place = placeOf({ config: readConfig(configFile), folder, env })
      const moved = !place ? current.state !== "off" : current.store !== place.store || current.company !== place.company
      if (cold || moved) {
        generation++
        running = null
        set(place ? { state: "loading", ...place, who: null } : { state: "off" })
      } else listener(current)
      if (moved && timer) void refresh()
      if (!timer) {
        void refresh()
        timer = setInterval(() => void refresh(), every)
        timer.unref?.()
      }
      return () => {
        listeners.delete(listener)
        if (!listeners.size) {
          // Nobody looks now: a read on its way sends nothing more and shows nothing.
          generation++
          running = null
          if (timer) clearInterval(timer)
          timer = null
        }
      }
    },
  }
}
