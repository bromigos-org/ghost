// Signing in to your Bromigos account from ghost: the same account BRODEC and bromigOS sign in to, so your
// ghost sessions are yours in BRODEC. The device authorization grant (RFC 8628) against the account
// service's OpenID Connect issuer, with bromigOS's own public client: `ghost login` prints a page and a code,
// you approve on any device, and ghost keeps the sign-in.
//
// Kept signed in until you sign out: the refresh token is kept (the login keyring through secret-tool, else
// sign-in.json beside ghost.json, 0600), and each access token is refreshed before it runs out. The account
// service rotates refresh tokens, so the new one is kept before the access token is used, under a lock so
// two ghost processes never spend the same one. A refresh the service refuses (the sign-in was revoked) is
// the only thing that signs ghost out; a network that is down only waits for the next try.
//
// BROMIGOS_TOKEN where ghost runs (a personal access token) stands in for the kept sign-in and is used alone,
// never refreshed, as bromigOS does.

import { spawnSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"

export const ISSUER = "https://auth.bromigos.org"
export const CLIENT_ID = "bromigos-cli"
// Your sessions (ghosts:send) and your company's Dossiers (lab:read, ghosts:send); never ghosts:answer or
// ghosts:share: ghost does not answer your ghosts' questions or share outside the company.
export const SCOPES = ["openid", "offline_access", "profile", "email", "lab:read", "ghosts:send"]
const IDENTITY_SCOPES = ["openid", "offline_access", "profile", "email"]
export const KEYRING = { service: "ghost", account: "bromigos" }
export const REFRESH_EARLY_MS = 60_000
const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code"

const trim = (url) => (url || "").trim().replace(/\/+$/, "")
export const issuerOf = (env = process.env) => trim(env.BROMIGOS_AUTH_URL) || ISSUER
export const clientOf = (env = process.env) => (env.BROMIGOS_CLIENT_ID || "").trim() || CLIENT_ID

export class SignInError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

// The issuer's endpoints, from its discovery document, else the usual paths.
export async function endpoints(issuer, { fetchImpl = fetch } = {}) {
  const fallback = { device: `${issuer}/oauth2/device/auth`, token: `${issuer}/oauth2/token`, userinfo: `${issuer}/userinfo`, revoke: `${issuer}/oauth2/revoke` }
  try {
    const answer = await fetchImpl(`${issuer}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(15_000) })
    if (!answer.ok) return fallback
    const doc = await answer.json()
    return {
      device: doc.device_authorization_endpoint || fallback.device,
      token: doc.token_endpoint || fallback.token,
      userinfo: doc.userinfo_endpoint || fallback.userinfo,
      revoke: doc.revocation_endpoint || fallback.revoke,
    }
  } catch {
    return fallback
  }
}

async function form(url, fields, { fetchImpl = fetch, timeoutMs = 20_000 } = {}) {
  let answer
  try {
    answer = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams(fields).toString(),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (error) {
    throw new SignInError("unreachable", `the account service at ${new URL(url).host} did not answer (${error.cause?.code ?? error.name})`)
  }
  const body = await answer.json().catch(() => ({}))
  return { status: answer.status, ok: answer.ok, body }
}

// ------------------------------------------------------------------ where the sign-in is kept

export const hasSecretTool = (env) => (env.PATH || "").split(path.delimiter).some((dir) => dir && fs.existsSync(path.join(dir, "secret-tool")))
export const signInFile = (configFile) => path.join(path.dirname(configFile), "sign-in.json")

// { read(), write(record), remove(), where } for "keyring" or "file".
export function keptSignIn({ configFile, store = null, env = process.env }) {
  const file = signInFile(configFile)
  const keyring = store === "keyring" || (store === null && !fs.existsSync(file) && hasSecretTool(env))
  if (keyring) {
    const attrs = ["service", KEYRING.service, "account", KEYRING.account]
    return {
      where: "keyring",
      read() {
        const result = spawnSync("secret-tool", ["lookup", ...attrs], { encoding: "utf8", env, timeout: 15_000 })
        try {
          return result.status === 0 && result.stdout.trim() ? JSON.parse(result.stdout) : null
        } catch {
          return null
        }
      },
      write(record) {
        const result = spawnSync("secret-tool", ["store", "--label", "ghost: Bromigos sign-in", ...attrs], { input: JSON.stringify(record), encoding: "utf8", env, timeout: 30_000 })
        if (result.status !== 0) throw new SignInError("not_kept", `the login keyring did not take the sign-in (${(result.stderr || "").trim() || `secret-tool exit ${result.status}`}); try --store file`)
      },
      remove() {
        const result = spawnSync("secret-tool", ["clear", ...attrs], { encoding: "utf8", env, timeout: 15_000 })
        return result.status === 0
      },
    }
  }
  return {
    where: "file",
    read() {
      try {
        return JSON.parse(fs.readFileSync(file, "utf8"))
      } catch {
        return null
      }
    },
    write(record) {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
      fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(record)}\n`, { mode: 0o600 })
      fs.renameSync(`${file}.tmp`, file)
    },
    remove() {
      fs.rmSync(file, { force: true })
    },
  }
}

// One refresh at a time across ghost processes: a lock file beside the sign-in, taken over after STALE_LOCK_MS, longer
// than a refresh can take (discovery 15 s, the token call 20 s, the keyring's read 15 s and write 30 s). Signing in and
// signing out take it too, so no refresh on its way writes an older sign-in back over theirs.
const STALE_LOCK_MS = 120_000
const REVOKED_WORDS = "the account service no longer takes this sign-in: run ghost login"
async function withLock(lockFile, fn, { waitMs = 20_000 } = {}) {
  const until = Date.now() + waitMs
  fs.mkdirSync(path.dirname(lockFile), { recursive: true, mode: 0o700 })
  for (;;) {
    try {
      fs.closeSync(fs.openSync(lockFile, "wx", 0o600))
      break
    } catch (error) {
      if (error.code !== "EEXIST") throw error
      try {
        if (Date.now() - fs.statSync(lockFile).mtimeMs > STALE_LOCK_MS) fs.rmSync(lockFile, { force: true })
      } catch {}
      if (Date.now() > until) throw new SignInError("busy", "another ghost is refreshing the sign-in")
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }
  try {
    return await fn()
  } finally {
    fs.rmSync(lockFile, { force: true })
  }
}

// ------------------------------------------------------------------ signing in, refreshing, signing out

const record = (tokens, { issuer, clientId, who, how, now }) => ({
  schema: 1,
  issuer,
  client_id: clientId,
  access_token: tokens.access_token,
  refresh_token: tokens.refresh_token ?? null,
  expires_at: now() + Math.max(0, Number(tokens.expires_in) || 3600) * 1000,
  scope: tokens.scope ?? null,
  sub: who?.sub ?? null,
  name: who?.preferred_username || who?.name || who?.email || null,
  how,
})

async function userinfo(url, token, fetchImpl) {
  try {
    const answer = await fetchImpl(url, { headers: { authorization: `Bearer ${token}`, accept: "application/json" }, signal: AbortSignal.timeout(15_000) })
    return answer.ok ? await answer.json() : null
  } catch {
    return null
  }
}

// The device flow. `show({ url, code, complete, expiresIn })` tells the person where to go; it never opens a
// browser itself. Answers the kept record.
// A login's mark: when it was made (milliseconds, zero-padded so marks sort as text) and a random part.
// Never two alike, and never one older than the last made in this process (the same millisecond counts on).
let lastMark = 0
export const loginMark = (now = () => Date.now()) => {
  lastMark = Math.max(Math.floor(now()), lastMark + 1)
  return `${String(lastMark).padStart(15, "0")}-${crypto.randomBytes(9).toString("base64url")}`
}

// One sign-in, in one store: run as signIn's afterWrite, the other store's older sign-in goes under the lock the write
// holds, so nothing reads it first (a file) or finds it again after a logout (the keyring). False when the keyring
// would not clear (locked, or no secret service); what was kept for that older login signs nothing anyway, since a
// newer login drops it.
export const keepInOneStore = ({ kept, configFile, env = process.env }) => () => {
  if (kept.where === "keyring") {
    fs.rmSync(signInFile(configFile), { force: true })
    return true
  }
  return hasSecretTool(env) ? keptSignIn({ configFile, store: "keyring", env }).remove() !== false : true
}

// `afterWrite`: run under the same lock right after the new sign-in is kept (login moves it between stores there).
export async function signIn({ kept, lockFile = null, afterWrite = () => {}, env = process.env, fetchImpl = fetch, show, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), now = () => Date.now() }) {
  const issuer = issuerOf(env)
  const clientId = clientOf(env)
  const where = await endpoints(issuer, { fetchImpl })
  let scopes = SCOPES
  let started = await form(where.device, { client_id: clientId, scope: scopes.join(" ") }, { fetchImpl })
  if (!started.ok && started.body?.error === "invalid_scope") {
    scopes = IDENTITY_SCOPES
    started = await form(where.device, { client_id: clientId, scope: scopes.join(" ") }, { fetchImpl })
  }
  if (!started.ok || !started.body?.device_code) throw new SignInError("refused", `the account service did not start a sign-in (${started.body?.error_description || started.body?.error || started.status})`)
  const flow = started.body
  show({ url: flow.verification_uri, code: flow.user_code, complete: flow.verification_uri_complete ?? null, expiresIn: flow.expires_in ?? null, narrow: scopes !== SCOPES })
  let interval = Math.max(1, Number(flow.interval) || 5) * 1000
  const until = now() + Math.max(60, Number(flow.expires_in) || 600) * 1000
  for (;;) {
    await sleep(interval)
    if (now() > until) throw new SignInError("expired", "the code ran out before it was approved: run ghost login again")
    const polled = await form(where.token, { grant_type: DEVICE_GRANT, device_code: flow.device_code, client_id: clientId }, { fetchImpl })
    if (polled.ok && polled.body?.access_token) {
      const who = await userinfo(where.userinfo, polled.body.access_token, fetchImpl)
      // `login`: this sign-in's own mark, kept through its refreshes and new at each login, ordered by when it was made
      // (ghost's builder key is kept only for the login that registered it, and a newer login drops an older one's).
      const kept_ = record(polled.body, { issuer, clientId, who, how: "device", now })
      // The mark is made under the lock, so logins kept one after another get marks in that order.
      const keep = () => {
        kept_.login = loginMark(now)
        kept.write(kept_)
        afterWrite()
      }
      if (lockFile) await withLock(lockFile, keep, { waitMs: STALE_LOCK_MS + 10_000 })
      else keep()
      return kept_
    }
    const error = polled.body?.error
    if (error === "authorization_pending") continue
    if (error === "slow_down") {
      interval += 5000
      continue
    }
    if (error === "access_denied") throw new SignInError("denied", "the sign-in was declined")
    if (error === "expired_token") throw new SignInError("expired", "the code ran out before it was approved: run ghost login again")
    throw new SignInError("refused", `the account service refused the sign-in (${polled.body?.error_description || error || polled.status})`)
  }
}

// The access token to send now, refreshed when it is about to run out; null when not signed in.
// { token, from: "environment" | "kept", name, sub } or { token: null, why }.
export async function currentToken({ kept, lockFile, env = process.env, fetchImpl = fetch, now = () => Date.now() }) {
  const pasted = (env.BROMIGOS_TOKEN || "").trim()
  if (pasted) return { token: pasted, from: "environment" }
  const saved = kept.read()
  if (!saved?.access_token) return { token: null, why: "signed_out" }
  if (saved.revoked) return { token: null, why: "revoked", message: REVOKED_WORDS }
  if (saved.expires_at - REFRESH_EARLY_MS > now() || !saved.refresh_token) {
    return saved.expires_at > now() ? { token: saved.access_token, from: "kept", name: saved.name, sub: saved.sub } : { token: null, why: "expired" }
  }
  return withLock(lockFile, async () => {
    // Another ghost may have refreshed it while this one waited.
    const again = kept.read()
    if (!again?.refresh_token) return { token: null, why: "signed_out" }
    if (again.revoked) return { token: null, why: "revoked", message: REVOKED_WORDS }
    if (again.expires_at - REFRESH_EARLY_MS > now()) return { token: again.access_token, from: "kept", name: again.name, sub: again.sub }
    const where = await endpoints(again.issuer || issuerOf(env), { fetchImpl })
    let answer
    try {
      answer = await form(where.token, { grant_type: "refresh_token", refresh_token: again.refresh_token, client_id: again.client_id || clientOf(env) }, { fetchImpl })
    } catch (error) {
      // Down for now: the sign-in stays; the next try refreshes.
      return { token: again.expires_at > now() ? again.access_token : null, why: "unreachable", message: error.message }
    }
    if (answer.ok && answer.body?.access_token) {
      const next = { ...again, ...record({ ...answer.body, refresh_token: answer.body.refresh_token ?? again.refresh_token }, { issuer: again.issuer, clientId: again.client_id, who: { sub: again.sub, preferred_username: again.name }, how: again.how, now }) }
      kept.write(next)
      return { token: next.access_token, from: "kept", name: next.name, sub: next.sub }
    }
    if (answer.body?.error === "invalid_grant") {
      // Kept as revoked, so nothing here takes it as a sign-in any more (your ghost's builder signature included).
      kept.write({ ...again, revoked: true })
      return { token: null, why: "revoked", message: REVOKED_WORDS }
    }
    return { token: again.expires_at > now() ? again.access_token : null, why: "unreachable", message: `the account service answered ${answer.status}` }
  })
}

// Sign out: tell the account service to forget the refresh token (not waited on for long), then forget it here.
// With `lockFile` (the refresh's lock), signing out waits for a refresh on its way, so none writes the sign-in back after.
export async function signOut({ kept, lockFile = null, env = process.env, fetchImpl = fetch }) {
  const out = async () => {
    const saved = kept.read()
    if (!saved) return { was: false }
    if (saved.refresh_token) {
      const where = await endpoints(saved.issuer || issuerOf(env), { fetchImpl })
      await form(where.revoke, { token: saved.refresh_token, token_type_hint: "refresh_token", client_id: saved.client_id || clientOf(env) }, { fetchImpl, timeoutMs: 5_000 }).catch(() => null)
    }
    const cleared = kept.remove() !== false
    return { was: true, name: saved.name, cleared }
  }
  return lockFile ? withLock(lockFile, out, { waitMs: STALE_LOCK_MS + 10_000 }) : out()
}
