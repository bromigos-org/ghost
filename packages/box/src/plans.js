// Plans connected with `ghost setup accounts` (a ChatGPT sign-in, GitHub Copilot), for `ghost --sandbox`. Their
// tokens are in OpenCode's database (ghost.db), outside the box, and only the sender (outside.js) puts one on a
// request. ghost never refreshes a token itself: when one is about to expire, it runs the same OpenCode the person
// uses, outside the box, from an empty folder and with no settings or plugins of anyone's, and OpenCode refreshes it
// as it always does (under its own lock, writing the new token to ghost.db). ghost then reads ghost.db again.

import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { withoutKeys } from "../../keys/src/index.js"

const MARGIN_MS = 5 * 60_000
const REFRESH_EVERY_MS = 60_000
const REFRESH_TIMEOUT_MS = 60_000

// Copilot's public API hosts. Another (GitHub Enterprise) only when it is the one stored with the sign-in.
export const COPILOT_HOSTS = new Set(["api.githubcopilot.com", "api.business.githubcopilot.com", "api.enterprise.githubcopilot.com"])
const host = (value) => String(value).toLowerCase().replace(/\.$/, "")

// The active sign-in of `id` in ghost.db, read-only, or null.
export async function activeSignIn(file, id) {
  if (!fs.existsSync(file)) return null
  const { DatabaseSync } = await import("node:sqlite")
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const row = db.prepare("SELECT value FROM credential WHERE active = 1 AND integration_id = ? ORDER BY time_updated DESC").get(id)
    return row ? JSON.parse(row.value) : null
  } catch {
    return null
  } finally {
    db.close()
  }
}

// Where a Copilot sign-in's requests go: its stored endpoint, over https, when that is one of Copilot's public hosts
// or the Enterprise host the sign-in was made for. -> { url } or { why }.
export function copilotEndpoint(metadata = {}) {
  const enterprise = typeof metadata.enterpriseUrl === "string" && metadata.enterpriseUrl ? host(metadata.enterpriseUrl.replace(/^https?:\/\//, "").replace(/\/.*$/, "")) : null
  const stored = typeof metadata.apiEndpoint === "string" && metadata.apiEndpoint ? metadata.apiEndpoint : enterprise ? `https://copilot-api.${enterprise}` : "https://api.githubcopilot.com"
  let url
  try {
    url = new URL(stored)
  } catch {
    return { why: "its endpoint isn't an address" }
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return { why: "its endpoint isn't a plain https address" }
  const name = host(url.hostname)
  if (!COPILOT_HOSTS.has(name) && !(enterprise && name === `copilot-api.${enterprise}`)) return { why: `its endpoint (${name}) is not Copilot's, nor the Enterprise one it was made for` }
  return { url: `https://${name}${url.pathname.replace(/\/+$/, "")}` }
}

// Runs OpenCode outside the box to refresh `provider`'s sign-in, as the person's own OpenCode would: an empty
// folder, settings and plugins of no one's, ghost.db the only thing it is given. -> true when it ended well.
export function refreshWithOpenCode({ binary, db, provider, env = process.env, timeoutMs = REFRESH_TIMEOUT_MS }) {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-refresh-"))
  fs.writeFileSync(path.join(empty, "opencode.json"), "{}\n")
  const settings = { ...withoutKeys(env), OPENCODE_DB: db, OPENCODE_CONFIG: path.join(empty, "opencode.json"), XDG_CONFIG_HOME: empty, OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_PROJECT_CONFIG: "1", OPENCODE_CONFIG_PROJECT_DISABLE: "1", OPENCODE_DISABLE_FILEWATCHER: "1" }
  return new Promise((resolve) => {
    const child = spawn(binary, ["models", provider, "--standalone"], { cwd: empty, env: settings, stdio: "ignore" })
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs)
    const done = (ok) => (clearTimeout(timer), fs.rmSync(empty, { recursive: true, force: true }), resolve(ok))
    child.on("error", () => done(false))
    child.on("exit", (code) => done(code === 0))
  })
}

// The token of a plan's sign-in, fresh: `() => Promise<{ token, secrets }>`; `secrets` are every value of the sign-in
// the sender must take out of what comes back. A token that would expire within five minutes is refreshed first,
// at most once a minute; when that fails, it throws, and the request gets no token at all.
export function planToken({ db, id, provider = id, use = (value) => value.access, binary, refresh = refreshWithOpenCode, now = Date.now, read = activeSignIn }) {
  let last = 0
  let running = null
  const fresh = (value) => value?.type === "oauth" && (value.expires === 0 || value.expires - now() > MARGIN_MS)
  return async () => {
    let value = await read(db, id)
    if (!fresh(value)) {
      if (!running && now() - last >= REFRESH_EVERY_MS) {
        last = now()
        running = refresh({ binary, db, provider }).finally(() => (running = null))
      }
      if (running) await running
      value = await read(db, id)
      if (!fresh(value)) throw new Error("the plan's sign-in has expired and could not be refreshed; sign in again with ghost setup accounts")
    }
    const token = use(value)
    if (!token) throw new Error("the plan's sign-in has no token")
    return { token, secrets: [value.access, value.refresh].filter((secret) => typeof secret === "string" && secret.length >= 8) }
  }
}
