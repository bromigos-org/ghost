// Your own ghost coordinates as you do: its Lead starts, steers, stops and queues your builders, signed by this
// computer's key (the owner's decision of 21 December 2026; the session store's docs/sessions.md, "From the owner's
// ghost").
//
// `ghost login` makes this computer an Ed25519 key (its private half stays here, in <state>/ghost-owner/key.pem, this
// user only) and registers the public half for your account in each company you own
// (`POST /v1/t/<company>/own/ghost-owner-keys`). While ghost runs, its own code, never the model, signs each builder
// call its Lead makes to your companies' tools (`bromigos` MCP: start_builder, steer_builder, stop_builder, queue_pr),
// and the tools send the signature to the store as the header Ghost-Owner. The store takes it as your ask.
//
// The signature is Ed25519 over OWNER_DOMAIN followed by the payload's UTF-8 bytes, exactly as sent:
//   { v: 1, sub, company, op, key, machine, session, turn, iat, exp, jti, and card, kind, builder, pr as the call has them }
//   and `on` on a start or a steer the Lead makes while it works on somebody else's message: `<session|vector|ghost|script>:<name>`.
// sent as `<base64url(payload)>.<base64url(signature)>`.
//
// What this trusts: anything that can drive your ghost session, or run as you on this computer (where the key is),
// can start builders in your name. You chose that, so ghost can coordinate without a step of yours. What still holds:
// only your registered keys count, each call once and for two minutes, at most your companies' starts an hour, and
// builders never merge. Remove this computer's key in BRODEC's devices list to stop it.

import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { handoffKey } from "../../transfer/src/handoff.js"

export const OWNER_DOMAIN = "bromigos.ghost-owner:v1\n"
// The same, for what the person ordered themselves in their session (said.js).
export const ACT_DOMAIN = "bromigos.ghost-owner-act:v1\n"
export const OWNER_LIFE_S = 120
// Your companies' tools that ask for a builder, and the op each asks the store for.
export const BUILDER_OPS = { start_builder: "start", steer_builder: "steer", stop_builder: "stop", queue_pr: "queue_pr" }
// What the Lead may ask for by its own judgement, on somebody else's message.
const OWN_OPS = new Set(["start", "steer"])
const ASK_FIELDS = ["card", "kind", "builder", "pr"]
const COMPANY = /^[a-z0-9][a-z0-9-]{0,62}$/
const SUB = /^[!-~]{1,128}$/
const REF = /^[A-Za-z0-9_.:-]{1,80}$/
const KEY = /^[A-Za-z0-9._:/-]{8,120}$/
const WORD = /^[\x21-\x7e]{1,255}$/
const ON = /^(session|vector|ghost|script):[\p{L}\p{N}][\p{L}\p{N} ._·-]{0,39}$/u

const b64url = (bytes) => Buffer.from(bytes).toString("base64url")

export const ownerKeyDir = (stateDir) => path.join(stateDir, "ghost-owner")

// This computer's key for your ghost's builder calls: made on first use, the same key after that.
// { privateKey, key: "ed25519:<base64>", fingerprint }; with create: false, null when there is none yet.
export const ownerKey = (stateDir, { create = true } = {}) => handoffKey(ownerKeyDir(stateDir), { create })

// Whose builders this computer's key asks for: your account id, kept beside the key when `ghost login` registered it
// (<state>/ghost-owner/account.json, this user only). Not a secret: it lets ghost sign without reading your keyring.
// Keeping and forgetting it take one lock across ghost processes, so a login's registration that comes back late
// checks the sign-in and writes in one step, and a logout's forgetting never lands in between.
// The lock names its holder (`<pid> <token>`) and only the holder's own token lets it go. It is never taken over: a
// lock left by a ghost that died stays until you remove it (the error says where), and keeping waits; forgetting
// goes ahead without it. The lock only orders a login and a logout: what makes ghost sign is ownerSigner's check that
// the sign-in kept here still names the account.
function locked(stateDir, fn, { waitMs = 10_000, onTimeout = null } = {}) {
  const dir = ownerKeyDir(stateDir)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const lock = path.join(dir, "account.lock")
  const mine = `${process.pid} ${crypto.randomBytes(9).toString("hex")}`
  const until = Date.now() + waitMs
  for (;;) {
    try {
      fs.writeFileSync(lock, mine, { flag: "wx", mode: 0o600 })
      break
    } catch (failure) {
      if (failure.code !== "EEXIST") throw failure
      if (Date.now() > until) {
        if (onTimeout) return onTimeout()
        throw new Error(`another ghost is changing which account this computer signs for (if none is running, remove ${lock})`)
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25)
    }
  }
  try {
    return fn()
  } finally {
    try {
      if (fs.readFileSync(lock, "utf8") === mine) fs.rmSync(lock, { force: true })
    } catch {}
  }
}

// Logout leaves a line here (<state>/ghost-owner/signed-out: when, as a login mark's time part): no login made before it
// is kept or signs again, whatever comes back late or whatever store still holds it.
const signedOutFile = (stateDir) => path.join(ownerKeyDir(stateDir), "signed-out")
// The last logout's time; "" for none; null when it can't be read (then nothing is kept or signs).
const signedOutAt = (stateDir) => {
  try {
    const raw = fs.readFileSync(signedOutFile(stateDir), "utf8")
    return /^\d{15}\n?$/.test(raw) ? raw.slice(0, 15) : null
  } catch (failure) {
    return failure.code === "ENOENT" ? "" : null
  }
}
// A login made strictly after the last logout: its time part (the 15 digits before the dash) is later, so one made in
// the logout's own millisecond is not.
const afterLogout = (stateDir, login) => {
  const at = signedOutAt(stateDir)
  return Boolean(login) && at !== null && /^\d{15}-/.test(login) && login.slice(0, 15) > at
}

export function markSignedOut(stateDir, now = () => Date.now()) {
  return locked(stateDir, () => {
    const file = signedOutFile(stateDir)
    fs.writeFileSync(`${file}.tmp`, `${String(Math.floor(now())).padStart(15, "0")}\n`, { mode: 0o600 })
    fs.renameSync(`${file}.tmp`, file)
  })
}

// Keeps `sub` (and `login`, the mark of the login that registered the key) as the account this computer signs for,
// only if `stillSignedIn()` says so under the lock and the login came after the last logout: true if kept.
export function keepOwnerAccount(stateDir, sub, stillSignedIn = () => true, login = null) {
  return locked(stateDir, () => {
    if (!stillSignedIn() || (login && !afterLogout(stateDir, login))) return false
    const file = path.join(ownerKeyDir(stateDir), "account.json")
    fs.writeFileSync(`${file}.tmp`, `${JSON.stringify({ sub, ...(login ? { login } : {}) })}\n`, { mode: 0o600 })
    fs.renameSync(`${file}.tmp`, file)
    return true
  })
}

// Forgetting never fails closed: with the lock held too long by a live ghost, the account is forgotten anyway.
// Which registration to forget, by the login mark it was kept for (marks sort by when the login was made):
//   nothing given: whatever is there;
//   olderThan (and orSame): one kept for an older login (or that same one), or for none; never a newer login's;
//   onlyLogin: null: only one kept for no login (a sign-in from before marks never had a registration kept).
export function forgetOwnerAccount(stateDir, { waitMs, onlyLogin, olderThan = null, orSame = false } = {}) {
  const file = path.join(ownerKeyDir(stateDir), "account.json")
  const forget = () => {
    if (onlyLogin !== undefined || olderThan) {
      let kept = null
      try {
        kept = JSON.parse(fs.readFileSync(file, "utf8"))
      } catch {}
      const mark = kept?.login ?? null
      const goes = olderThan ? mark === null || mark < olderThan || (orSame && mark === olderThan) : mark === onlyLogin
      if (!goes) return
    }
    fs.rmSync(file, { force: true })
  }
  return locked(stateDir, forget, { ...(waitMs === undefined ? {} : { waitMs }), onTimeout: forget })
}

// { key, sub } for signing, or null when this computer has no key or no registered account, or (with `signedIn`, a
// function that reads the sign-in kept here as { sub, login }) when that sign-in is gone, names someone else, or is
// another login than the one that registered the key: a logout or any login since stops the signing, whatever is
// left in account.json, until that login registers the key again.
export function ownerSigner(stateDir, { signedIn = null } = {}) {
  try {
    const kept = JSON.parse(fs.readFileSync(path.join(ownerKeyDir(stateDir), "account.json"), "utf8"))
    const sub = kept?.sub
    const key = ownerKey(stateDir, { create: false })
    if (!key || !SUB.test(sub ?? "")) return null
    if (!signedIn) return { key, sub }
    const now = signedIn()
    return now?.sub === sub && Boolean(kept.login) && now.login === kept.login && afterLogout(stateDir, kept.login) ? { key, sub } : null
  } catch {
    return null
  }
}

// A fresh key for a call that names none, so ghost can sign the key the tools will send.
export const newAskKey = () => `ghost-${crypto.randomBytes(15).toString("base64url")}`

// The Ghost-Owner value for one builder call, or null when the call can't be signed (no company, a word the store
// would not take): then it goes unsigned, and the store says why it is not your ask. `on`: whose message the Lead works on
// when it isn't yours; only a start or a steer is signed then, and the store records that the Lead decided it, not you. It
// takes such a steer only for a builder the Lead started that way itself, by its own record of the start.
export function signOwnerCall({ key, sub, company, op, args, session, turn, on = null, now = () => Date.now(), jti = crypto.randomBytes(18).toString("base64url") }) {
  if (!key?.privateKey || !SUB.test(sub ?? "") || !COMPANY.test(company ?? "") || !REF.test(session ?? "") || !REF.test(turn ?? "")) return null
  if (!KEY.test(args?.key ?? "") || (on !== null && (!OWN_OPS.has(op) || !ON.test(on)))) return null
  const iat = Math.floor(now() / 1000)
  const payload = { v: 1, sub, company, op, key: args.key, machine: key.key, session, turn, iat, exp: iat + OWNER_LIFE_S, jti }
  for (const field of ASK_FIELDS) {
    if (args[field] === undefined || args[field] === null) continue
    if (typeof args[field] !== "string" || !WORD.test(args[field])) return null
    payload[field] = args[field]
  }
  if (on !== null) payload.on = on
  return sealed(OWNER_DOMAIN, payload, key)
}

function sealed(domain, payload, key) {
  const text = Buffer.from(JSON.stringify(payload), "utf8")
  const sig = crypto.sign(null, Buffer.concat([Buffer.from(domain), text]), key.privateKey)
  return `${b64url(text)}.${b64url(sig)}`
}

// The key of an act of the person's own, as those routes take it.
export const newActKey = () => crypto.randomBytes(16).toString("hex")

// The Ghost-Owner value for one act the person ordered themselves (said.js), or null when it can't be signed. `text` is
// what goes along with it, exactly as sent: their own words.
export function signOwnerAct({ key, sub, company, op, actKey, target, word, text = "", session, turn, now = () => Date.now(), jti = crypto.randomBytes(18).toString("base64url") }) {
  if (!key?.privateKey || !SUB.test(sub ?? "") || !COMPANY.test(company ?? "") || !REF.test(session ?? "") || !REF.test(turn ?? "") || !/^[0-9a-f]{32}$/.test(actKey ?? "")) return null
  const iat = Math.floor(now() / 1000)
  const text_sha256 = crypto.createHash("sha256").update(text, "utf8").digest("hex")
  return sealed(ACT_DOMAIN, { v: 1, sub, company, op, key: actKey, machine: key.key, session, turn, iat, exp: iat + OWNER_LIFE_S, jti, target, word, text_sha256 }, key)
}

async function call(url, { token, method = "GET", body, fetchImpl = fetch, timeoutMs = 15_000 } = {}) {
  try {
    const answer = await fetchImpl(url, {
      method,
      redirect: "error",
      headers: { accept: "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    })
    return { status: answer.status, body: await answer.json().catch(() => null) }
  } catch (error) {
    return { status: 0, body: null, why: error?.cause?.code ?? error?.cause?.message ?? error?.message ?? "no answer" }
  }
}

// A certificate no CA here vouches for: adding the lab's CA mends it. Expired, or for another name: it doesn't.
const UNTRUSTED = new Set(["UNABLE_TO_VERIFY_LEAF_SIGNATURE", "SELF_SIGNED_CERT_IN_CHAIN", "DEPTH_ZERO_SELF_SIGNED_CERT", "UNABLE_TO_GET_ISSUER_CERT", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY"])
const CERTIFICATE = /^(CERT_|ERR_TLS_CERT)/
export function unreached(why) {
  if (UNTRUSTED.has(why)) return `this computer doesn't trust the session store's certificate (${why}): install your lab's CA on this computer, or put it in ghost.json (ghost setup), then run ghost login again`
  if (CERTIFICATE.test(why ?? "")) return `the session store's certificate is wrong (${why}): expired, or made for another name; the lab has to mend it`
  return `the session store did not answer (${why ?? "no answer"})`
}

// Registers this computer's key for your account in each company you own: [{ company, status }], status
// "registered", "kept", "full", "taken", "not_owner" or "failed". { error } when the store did not say which
// companies are yours.
export async function registerOwnerKey({ store, token, key, name, fetchImpl = fetch }) {
  const me = await call(`${store}/v1/me`, { token, fetchImpl })
  if (me.status !== 200) return { error: me.status ? `the session store answered ${me.status}` : unreached(me.why), companies: [] }
  const owned = (Array.isArray(me.body?.tenants) ? me.body.tenants : []).filter((tenant) => tenant?.role === "owner" && COMPANY.test(tenant.slug ?? "")).map((tenant) => tenant.slug)
  const companies = []
  for (const company of owned) {
    const answer = await call(`${store}/v1/t/${encodeURIComponent(company)}/own/ghost-owner-keys`, { token, method: "POST", body: { key: key.key, name }, fetchImpl })
    const status =
      answer.status === 200
        ? (answer.body?.status ?? "registered")
        : answer.status === 409
          ? answer.body?.error?.code === "taken" ? "taken" : "full"
          : answer.status === 403
            ? "not_owner"
            : answer.status
              ? `failed (${answer.status})`
              : `failed: ${unreached(answer.why)}`
    companies.push({ company, status })
  }
  return { companies }
}
