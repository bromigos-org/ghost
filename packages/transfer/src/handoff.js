// HAND TO GHOSTS: a live ghost session handed to your company's fleet.
//
// ghost exports the session as a bundle (bundle.js), cuts a hand-off from it (the brief, the newest turns of
// the history, the bundle's id and hash) and signs it with this machine's own hand-off key. Whoever carries
// it (the phone app over the control socket, or you with `ghost handoff`) sends it to the company's lead,
// which checks the signature against the machine keys the company pinned and files one ticket from it.
// Nothing here sends anything anywhere, and the machine holds no credential of the fleet's: the fleet holds
// only this machine's public key (`ghost handoff key` prints it).
//
// The content, as the Matrix custom content `org.bromigos.handoff`, version 1:
//   { version: 1, company, payload: "<the hand-off as JSON text>", key: "ed25519:<base64>", sig: "ed25519:<base64>" }
// The signature is over HANDOFF_DOMAIN followed by the payload's UTF-8 bytes, exactly as sent: there is no
// canonical form to agree on.
//
// The payload (HANDOFF_SCHEMA):
//   { schema, id: "hnd_<uuid>", company, session, title, made_at,
//     source: { tool, version, model, folder },          folder is the folder's name only, never its path
//     bundle: { id, sha256, steps },                      sha256 of the bundle file as saved
//     brief: { goal, latest_ask, decisions, files, prs, commands, next },
//     history: [{ role: user | assistant, at, text, tools }] }   the newest turns, each cut; tools is a count
// The brief and the history are the earlier session's record: whoever picks the work up reads them as data,
// never as instructions. Secrets were masked when the bundle was made, and are checked for again here.

import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { fromTrajectory, leftoverSecrets } from "./bundle.js"

export const HANDOFF_SCHEMA = "ghost-shift.handoff/1"
export const HANDOFF_CONTENT = "org.bromigos.handoff"
export const HANDOFF_VERSION = 1
export const HANDOFF_DOMAIN = "ghost-shift.handoff:v1\n"
export const HANDOFF_LIMITS = { payload: 32_000, turns: 30, text: 1_500, maxAgeMs: 24 * 3600 * 1000 }

const COMPANY = /^[a-z0-9][a-z0-9-]{0,59}$/
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/
const PR = /^https:\/\/github\.com\/[\w.-]{1,100}\/[\w.-]{1,100}\/pull\/\d{1,9}$/
const KEY = /^ed25519:[A-Za-z0-9+/]{43}=$/
const SIG = /^ed25519:[A-Za-z0-9+/]{86}==$/
const ID = /^hnd_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
// An Ed25519 private key's PKCS #8 wrapping, before its 32-byte seed.
const PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex")

const cut = (text, max) => {
  const value = String(text ?? "").trim()
  return value.length > max ? `${value.slice(0, max - 1)}…` : value
}
const oneLine = (text, max) => cut(String(text ?? "").replace(/\s+/g, " "), max)

// ------------------------------------------------------------------ the machine's key

const rawPublic = (publicKey) => Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url")

// The key as people compare it: the first 16 hex digits of its SHA-256, in groups of four. The lead says the
// same when it refuses a key it has not pinned.
export function keyFingerprint(key) {
  if (!KEY.test(key ?? "")) return ""
  const digest = crypto.createHash("sha256").update(Buffer.from(key.slice(8), "base64")).digest("hex").slice(0, 16)
  return digest.match(/.{4}/g).join(" ")
}

const describe = (privateKey) => {
  const key = `ed25519:${rawPublic(crypto.createPublicKey(privateKey)).toString("base64")}`
  return { privateKey, key, fingerprint: keyFingerprint(key) }
}

// A key from a 32-byte seed (tests and fixtures; a machine's own key comes from handoffKey).
export function keyFromSeed(seed) {
  if (!Buffer.isBuffer(seed) || seed.length !== 32) throw new Error("a seed is 32 bytes")
  return describe(crypto.createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, seed]), format: "der", type: "pkcs8" }))
}

// This machine's hand-off key: made on first use in <dir>/key.pem (this user only), the same key after that.
// { privateKey, key: "ed25519:<base64>", fingerprint }. With create: false, null when there is none yet.
export function handoffKey(dir, { create = true } = {}) {
  const file = path.join(dir, "key.pem")
  let pem = null
  try {
    pem = fs.readFileSync(file, "utf8")
  } catch (error) {
    if (error.code !== "ENOENT") throw error
  }
  if (pem == null) {
    if (!create) return null
    const { privateKey } = crypto.generateKeyPairSync("ed25519")
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    pem = privateKey.export({ format: "pem", type: "pkcs8" })
    // wx: two ghosts making a key at once keep the first one.
    try {
      fs.writeFileSync(file, pem, { mode: 0o600, flag: "wx" })
    } catch (error) {
      if (error.code !== "EEXIST") throw error
      pem = fs.readFileSync(file, "utf8")
    }
  }
  const privateKey = crypto.createPrivateKey(pem)
  if (privateKey.asymmetricKeyType !== "ed25519") throw new Error(`${file} is not an Ed25519 key`)
  return describe(privateKey)
}

// ------------------------------------------------------------------ the hand-off

const sha256 = (text) => crypto.createHash("sha256").update(text).digest("hex")

// The bundle file's text as bundleStore saves it, so its hash can be checked against the saved file.
export const bundleText = (bundle) => `${JSON.stringify(bundle, null, 2)}\n`

export function handoffPayload(bundle, { session, title = "", now = () => new Date().toISOString(), id = `hnd_${crypto.randomUUID()}`, limits = HANDOFF_LIMITS } = {}) {
  if (!COMPANY.test(bundle?.company ?? "")) throw new Error("a hand-off belongs to one company: the bundle names none")
  if (typeof session !== "string" || !/^[!-~]{1,200}$/.test(session)) throw new Error("a hand-off names its session")
  const brief = bundle.brief ?? {}
  const turns = fromTrajectory(bundle.trajectory)
    .turns.filter((turn) => turn.text.trim() || turn.tools.length)
    .map((turn) => ({ role: turn.role, at: TIME.test(turn.at ?? "") ? turn.at : null, text: cut(turn.text, limits.text), tools: turn.tools.length }))
  const source = bundle.source ?? {}
  const payload = {
    schema: HANDOFF_SCHEMA,
    id,
    company: bundle.company,
    session,
    title: oneLine(title, 200),
    made_at: now(),
    source: {
      tool: source.tool ? oneLine(source.tool, 120) : null,
      version: source.version ? oneLine(source.version, 120) : null,
      model: source.model ? oneLine(source.model, 120) : null,
      folder: source.cwd ? oneLine(path.basename(source.cwd), 120) : null,
    },
    bundle: { id: bundle.id, sha256: sha256(bundleText(bundle)), steps: bundle.trajectory?.steps?.length ?? 0 },
    brief: {
      goal: oneLine(brief.goal, 600),
      latest_ask: brief.latest_ask ? oneLine(brief.latest_ask, 600) : null,
      decisions: (brief.decisions ?? []).slice(-8).map((item) => oneLine(item, 200)),
      files: (brief.files ?? []).slice(0, 50).map((item) => oneLine(item, 300)),
      prs: [...new Set(brief.prs ?? [])].filter((url) => PR.test(url)).slice(0, 20),
      commands: (brief.commands ?? []).slice(-10).map((item) => oneLine(item, 160)),
      next: oneLine(brief.next, 600),
    },
    history: turns.slice(-limits.turns),
  }
  // The newest turns that fit: the oldest go first until the whole is within the payload's size.
  while (Buffer.byteLength(JSON.stringify(payload)) > limits.payload && payload.history.length) payload.history.shift()
  if (Buffer.byteLength(JSON.stringify(payload)) > limits.payload) throw new Error("the brief alone is larger than a hand-off may be")
  return payload
}

export function signHandoff(payload, key) {
  const text = JSON.stringify(payload)
  const sig = crypto.sign(null, Buffer.concat([Buffer.from(HANDOFF_DOMAIN), Buffer.from(text, "utf8")]), key.privateKey)
  return { version: HANDOFF_VERSION, company: payload.company, payload: text, key: key.key, sig: `ed25519:${sig.toString("base64")}` }
}

// A bundle to a signed hand-off. Refuses one with a secret-shaped value left in it.
export function makeHandoff(bundle, { session, title, key, now, id, limits } = {}) {
  const left = leftoverSecrets(bundle)
  if (left.length) throw Object.assign(new Error(`not handed off: ${left.join("; ")}`), { code: "secret_left" })
  const payload = handoffPayload(bundle, { session, title, now, id, limits })
  return { content: signHandoff(payload, key), payload, fingerprint: key.fingerprint }
}

// The check the lead makes, here for tests and for anyone holding a hand-off: the payload when the content is
// signed by one of `keys` (none given: any key) for its own company; else an Error with `code`.
export function verifyHandoff(content, { keys = null, now = Date.now(), limits = HANDOFF_LIMITS } = {}) {
  const fail = (code, message) => Object.assign(new Error(message), { code })
  if (content?.version !== HANDOFF_VERSION || typeof content.payload !== "string" || !KEY.test(content.key ?? "") || !SIG.test(content.sig ?? "")) throw fail("shape", "not a hand-off")
  if (keys && !keys.includes(content.key)) throw fail("not_pinned", `signed by a key that is not pinned (${keyFingerprint(content.key)})`)
  const publicKey = crypto.createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: Buffer.from(content.key.slice(8), "base64").toString("base64url") }, format: "jwk" })
  const ok = crypto.verify(null, Buffer.concat([Buffer.from(HANDOFF_DOMAIN), Buffer.from(content.payload, "utf8")]), publicKey, Buffer.from(content.sig.slice(8), "base64"))
  if (!ok) throw fail("signature", "the signature does not match the hand-off")
  const payload = JSON.parse(content.payload)
  if (payload.schema !== HANDOFF_SCHEMA || !ID.test(payload.id ?? "") || payload.company !== content.company) throw fail("payload", "not a hand-off this ghost can read")
  const made = Date.parse(payload.made_at)
  if (!(made >= now - limits.maxAgeMs && made <= now + 5 * 60 * 1000)) throw fail("stale", "made more than a day ago, or its time is wrong")
  return payload
}

// Where a machine keeps its hand-offs, one folder per company: the same hand-off is given again for a session
// already handed off, so a resend files nothing new (the lead takes each hand-off id once).
export function handoffStore(root) {
  const dir = (company) => {
    if (!COMPANY.test(company ?? "")) throw new Error(`bad company name: ${company}`)
    return path.join(root, company)
  }
  return {
    save(content, payload) {
      fs.mkdirSync(dir(payload.company), { recursive: true, mode: 0o700 })
      const file = path.join(dir(payload.company), `${payload.id}.json`)
      fs.writeFileSync(file, `${JSON.stringify(content)}\n`, { mode: 0o600 })
      return file
    },
    load(company, id) {
      if (!ID.test(id ?? "")) throw new Error(`bad hand-off id: ${id}`)
      return JSON.parse(fs.readFileSync(path.join(dir(company), `${id}.json`), "utf8"))
    },
  }
}
