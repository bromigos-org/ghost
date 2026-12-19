// Plans connected with `ghost setup accounts` (a ChatGPT sign-in, GitHub Copilot), for `ghost --sandbox`. Their
// tokens are in OpenCode's database (ghost.db), outside the box, and only the sender (outside.js) puts one on a
// request. ghost never refreshes a token itself: when one is about to expire, it starts the same OpenCode the person
// uses, outside the box, with only ghost's refresher plugin (packages/box/src/refresher), which asks OpenCode for the
// sign-in; OpenCode refreshes it by its own code, under its own lock, and writes it to ghost.db. ghost then reads
// ghost.db again.
//
// What OpenCode 2.4.5 does with each (packages/core/src/plugin/provider/):
// - ChatGPT (chatgpt.ts): a sign-in by "token sharing" (method chatgpt-token-sharing) gets a token for the OpenAI API
//   itself: `const resource = "https://api.openai.com/v1"` is the resource it asks auth.openai.com for, and the
//   provider's `baseURL: resource`. The token expires and is refreshed with a rotating refresh token.
// - Copilot (github-copilot.ts): the device sign-in stores the GitHub token as both `access` and `refresh`, with
//   `expires: 0`, and the account's API endpoint (`endpoints.api` of GitHub's answer) as `metadata.apiEndpoint`;
//   requests carry `access` (model-resolver.ts: `tokenSettings(specifier, credential.access)`).

import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const MARGIN_MS = 5 * 60_000
const REFRESH_EVERY_MS = 60_000
const REFRESH_TIMEOUT_MS = 60_000
const REFRESHER = fileURLToPath(new URL("./refresher", import.meta.url))

// Each plan: its integration in OpenCode, the sign-in method it must have, and whether its token expires.
export const PLANS = {
  openai: { method: "chatgpt-token-sharing", expires: true },
  "github-copilot": { method: "device", expires: false },
}

// Copilot's own API hosts, as GitHub's sign-in answer names them (endpoints.api). Another (GitHub Enterprise) only
// when it is copilot-api.<the Enterprise host the sign-in was made for>.
export const COPILOT_HOSTS = new Set(["api.githubcopilot.com", "api.individual.githubcopilot.com", "api.business.githubcopilot.com", "api.enterprise.githubcopilot.com"])

// The host of a plain https address (no user, port, path, query or fragment), lower case, no trailing dot; or null.
function plainHost(value, { bare = false } = {}) {
  if (typeof value !== "string" || !value) return null
  let url
  try {
    url = new URL(bare && !/^[a-z][a-z0-9+.-]*:/i.test(value) ? `https://${value}` : value)
  } catch {
    return null
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.search || url.hash || !["", "/"].includes(url.pathname)) return null
  return url.hostname.toLowerCase().replace(/\.$/, "") || null
}

// Where a Copilot sign-in's requests go: its stored endpoint when that is one of Copilot's hosts or the Enterprise
// one it was made for, else Copilot's public host. -> { url } or { why }.
export function copilotEndpoint(metadata = {}) {
  let enterprise = null
  if (metadata.enterpriseUrl !== undefined) {
    enterprise = plainHost(metadata.enterpriseUrl, { bare: true })
    if (!enterprise) return { why: "its Enterprise address isn't a plain https host" }
  }
  const stored = metadata.apiEndpoint !== undefined ? metadata.apiEndpoint : enterprise ? `https://copilot-api.${enterprise}` : "https://api.githubcopilot.com"
  const name = plainHost(stored)
  if (!name) return { why: "its endpoint isn't a plain https address" }
  if (!COPILOT_HOSTS.has(name) && !(enterprise && name === `copilot-api.${enterprise}`)) return { why: `its endpoint (${name}) is not Copilot's, nor the Enterprise one it was made for` }
  return { url: `https://${name}` }
}

// The active sign-in of `integration` in ghost.db, read-only: { id, value } or null.
export async function activeSignIn(file, integration) {
  return await query(file, "SELECT id, value, active FROM credential WHERE active = 1 AND integration_id = ? ORDER BY time_updated DESC", integration)
}

// The sign-in `id`, read-only: { id, value, active } or null.
export async function signIn(file, id) {
  return await query(file, "SELECT id, value, active FROM credential WHERE id = ?", id)
}

async function query(file, sql, arg) {
  if (!fs.existsSync(file)) return null
  const { DatabaseSync } = await import("node:sqlite")
  let db
  try {
    db = new DatabaseSync(file, { readOnly: true })
    const row = db.prepare(sql).get(arg)
    return row ? { id: row.id, value: JSON.parse(row.value), active: row.active === 1 } : null
  } catch {
    return null
  } finally {
    db?.close()
  }
}

// Whether `value` is a sign-in of `plan`'s kind.
// A token is visible ASCII only: no spaces, no control characters.
const word = (value) => typeof value === "string" && /^[\x21-\x7e]+$/.test(value)
export const isPlan = (plan, value) => value?.type === "oauth" && value.methodID === PLANS[plan]?.method && word(value.access) && word(value.refresh) && Number.isInteger(value.expires) && (PLANS[plan].expires ? value.expires > 0 : value.expires >= 0)

// The settings OpenCode gets when it refreshes, outside the box: nothing of the person's but the folders where
// OpenCode keeps its database, locks (state) and caches, so the lock is the one the person's own OpenCode takes. A new
// empty folder is its home, its config folder and where it runs; its only settings and plugin are ghost's refresher.
export function refreshEnv({ db, done, integration, credential, folder, env = process.env, also = [] }) {
  const home = env.HOME || os.homedir()
  const kept = Object.fromEntries(["PATH", "LANG", "LC_ALL", "TZ", "HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "NO_PROXY", "no_proxy", "SSL_CERT_FILE", "SSL_CERT_DIR", "NODE_EXTRA_CA_CERTS"].filter((name) => typeof env[name] === "string").map((name) => [name, env[name]]))
  return {
    ...kept,
    HOME: folder,
    XDG_CONFIG_HOME: folder,
    XDG_DATA_HOME: env.XDG_DATA_HOME || path.join(home, ".local", "share"),
    XDG_STATE_HOME: env.XDG_STATE_HOME || path.join(home, ".local", "state"),
    XDG_CACHE_HOME: env.XDG_CACHE_HOME || path.join(home, ".cache"),
    OPENCODE_DB: db,
    OPENCODE_CONFIG: path.join(folder, "opencode.json"),
    OPENCODE_CONFIG_CONTENT: JSON.stringify({ update: "disable", share: "disabled", plugins: [...also, { package: REFRESHER, options: { integration, credential, done } }] }),
    OPENCODE_DISABLE_AUTOUPDATE: "1",
    OPENCODE_DISABLE_PROJECT_CONFIG: "1",
  }
}

// Has OpenCode refresh `integration`'s sign-in, outside the box. -> true when OpenCode says it is fresh.
// `also`: plugins loaded before the refresher, for the contract check only (a stand-in sign-in method); ghost passes none.
export function refreshWithOpenCode({ binary, db, integration, credential, env = process.env, timeoutMs = REFRESH_TIMEOUT_MS, under = path.dirname(db), also = [] }) {
  return new Promise((resolve) => {
    let child
    let folder = null
    let settled = false
    // Settles once, whatever happens; a folder that can't be cleared counts as a failed refresh.
    const finish = (ok) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        if (folder) fs.rmSync(folder, { recursive: true, force: true })
      } catch {
        ok = false
      }
      resolve(ok)
    }
    const timer = setTimeout(() => (child?.kill("SIGKILL"), finish(false)), timeoutMs)
    let done
    try {
      folder = fs.mkdtempSync(path.join(under, ".refresh-"))
      done = path.join(folder, "done")
      fs.writeFileSync(path.join(folder, "opencode.json"), "{}\n")
      child = spawn(binary, ["models", "--standalone"], { cwd: folder, env: refreshEnv({ db, done, integration, credential, folder, env, also }), stdio: "ignore" })
    } catch {
      return finish(false)
    }
    child.on("error", () => finish(false))
    // Fresh only when OpenCode ended well and the refresher said so.
    child.on("exit", (code, signal) => {
      let said = ""
      try {
        said = fs.readFileSync(done, "utf8")
      } catch {}
      finish(code === 0 && signal === null && said === "ok")
    })
  })
}

// The token of the plan's sign-in `credential`, chosen when the session started: `() => Promise<{ token, secrets }>`.
// `secrets` are every value of the sign-in, for the sender to take out of what comes back. The same sign-in only:
// when another becomes the active one, or (Copilot) its endpoint is no longer the one the session started with, it
// throws. A token about to expire is refreshed first, at most once a minute; when that fails, it throws.
export function planToken({ db, plan, credential, endpoint = null, binary, refresh = refreshWithOpenCode, now = Date.now, read = signIn }) {
  let last = -Infinity
  let running = null
  const fresh = (value) => value.expires === 0 || value.expires - now() > MARGIN_MS
  const current = async () => {
    const row = await read(db, credential)
    if (!row?.active || !isPlan(plan, row.value)) throw new Error("the plan's sign-in changed since the session started; start it again")
    if (endpoint && copilotEndpoint(row.value.metadata ?? {}).url !== endpoint) throw new Error("the plan's endpoint changed since the session started; start it again")
    return row.value
  }
  return async () => {
    let value = await current()
    if (!fresh(value)) {
      if (!running && now() - last >= REFRESH_EVERY_MS) {
        last = now()
        running = Promise.resolve(refresh({ binary, db, integration: plan, credential })).catch(() => false).finally(() => (running = null))
      }
      const ok = running ? await running : false
      value = await current()
      if (!ok || !fresh(value)) throw new Error("the plan's sign-in has expired and could not be refreshed; sign in again with ghost setup accounts")
    }
    return { token: value.access, secrets: [...new Set([value.access, value.refresh].filter((secret) => typeof secret === "string" && secret.length > 0))] }
  }
}
