import assert from "node:assert/strict"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { createEventLog, jsonlSink } from "../../session/src/index.js"
import { createControl, listSessions } from "../../control/src/index.js"
import { bundleText, handoffKey, handoffPayload, HANDOFF_DOMAIN, keyFingerprint, keyFromSeed, makeBundle, makeHandoff, readCodex, readGhost, signHandoff, verifyHandoff } from "../src/index.js"
import { codexFixture, GH_TOKEN, OPENAI_KEY } from "./fixtures.js"

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "handoff-"))
const NOW = "2026-12-16T20:00:00.000Z"
// RFC 8032, section 7.1, test 1: a known seed, its public key, and its signature of the empty message.
const RFC_SEED = "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"
const RFC_PUBLIC = "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a"
const RFC_SIG = "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b"

test("a key from a seed is the RFC's, and its fingerprint is the first 16 hex digits of its SHA-256", () => {
  const key = keyFromSeed(Buffer.from(RFC_SEED, "hex"))
  assert.equal(key.key, `ed25519:${Buffer.from(RFC_PUBLIC, "hex").toString("base64")}`)
  assert.equal(crypto.sign(null, Buffer.alloc(0), key.privateKey).toString("hex"), RFC_SIG)
  const digest = crypto.createHash("sha256").update(Buffer.from(RFC_PUBLIC, "hex")).digest("hex").slice(0, 16)
  assert.equal(key.fingerprint, digest.match(/.{4}/g).join(" "))
  assert.equal(keyFingerprint("not a key"), "")
})

test("this machine's key is made once, private to this user, and the same key after that", () => {
  const dir = path.join(tmp(), "handoff")
  assert.equal(handoffKey(dir, { create: false }), null)
  const first = handoffKey(dir)
  assert.equal(fs.statSync(path.join(dir, "key.pem")).mode & 0o777, 0o600)
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700)
  assert.equal(handoffKey(dir).key, first.key)
  assert.match(first.key, /^ed25519:[A-Za-z0-9+/]{43}=$/)
})

test("a hand-off: signed over the domain and the payload's bytes, with the brief, the newest turns, no secret and no path", () => {
  const bundle = makeBundle(readCodex(codexFixture(tmp())), { company: "acme" })
  const key = keyFromSeed(Buffer.alloc(32, 7))
  const made = makeHandoff(bundle, { session: "ses_1", title: "Health check", key, now: () => NOW })
  const { content, payload } = made
  assert.deepEqual(Object.keys(content), ["version", "company", "payload", "key", "sig"])
  assert.equal(content.company, "acme")
  assert.match(content.sig, /^ed25519:[A-Za-z0-9+/]{86}==$/)
  assert.ok(crypto.verify(null, Buffer.concat([Buffer.from(HANDOFF_DOMAIN), Buffer.from(content.payload)]), crypto.createPublicKey(key.privateKey), Buffer.from(content.sig.slice(8), "base64")))
  assert.deepEqual(JSON.parse(content.payload), payload)
  assert.match(payload.id, /^hnd_[0-9a-f-]{36}$/)
  assert.equal(payload.schema, "ghost-shift.handoff/1")
  assert.deepEqual([payload.session, payload.title, payload.made_at], ["ses_1", "Health check", NOW])
  assert.equal(payload.source.folder, "app", "the folder's name only, never its path")
  assert.ok(!content.payload.includes("/work/app"))
  assert.deepEqual(payload.bundle, { id: bundle.id, sha256: crypto.createHash("sha256").update(bundleText(bundle)).digest("hex"), steps: 3 })
  assert.match(payload.brief.goal, /^Add a health check/)
  assert.deepEqual(payload.brief.prs, ["https://github.com/acme/app/pull/42"])
  assert.deepEqual(payload.history.map((turn) => [turn.role, turn.tools]), [["user", 0], ["assistant", 2], ["assistant", 0]])
  assert.ok(!content.payload.includes(OPENAI_KEY) && !content.payload.includes(GH_TOKEN))
  assert.equal(verifyHandoff(content, { keys: [key.key], now: Date.parse(NOW) }).id, payload.id)
})

test("the lead's checks: a changed payload, another key, an unpinned key or an old hand-off are refused", () => {
  const bundle = makeBundle(readCodex(codexFixture(tmp())), { company: "acme" })
  const key = keyFromSeed(Buffer.alloc(32, 7))
  const { content } = makeHandoff(bundle, { session: "ses_1", key, now: () => NOW })
  const at = Date.parse(NOW)
  const code = (value, options) => {
    try {
      verifyHandoff(value, { now: at, ...options })
      return "ok"
    } catch (error) {
      return error.code
    }
  }
  assert.equal(code(content), "ok")
  assert.equal(code({ ...content, payload: content.payload.replace("health check", "health checks") }), "signature")
  assert.equal(code({ ...content, key: keyFromSeed(Buffer.alloc(32, 8)).key }), "signature")
  assert.equal(code(content, { keys: [keyFromSeed(Buffer.alloc(32, 8)).key] }), "not_pinned")
  assert.equal(code({ ...content, company: "other" }), "payload")
  assert.equal(code(content, { now: at + 25 * 3600 * 1000 }), "stale")
  assert.equal(code({ ...content, version: 2 }), "shape")
})

test("a long session keeps its newest turns within the size, and a bundle with a secret left is not handed off", () => {
  const turns = Array.from({ length: 80 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", text: `turn ${i} ${"x".repeat(1400)}`, at: NOW, tools: [] }))
  const bundle = makeBundle({ source: { tool: "ghost", cwd: "/work/big" }, turns }, { company: "acme" })
  const payload = handoffPayload(bundle, { session: "ses_big", now: () => NOW })
  assert.ok(Buffer.byteLength(JSON.stringify(payload)) <= 32_000)
  assert.ok(payload.history.length > 5 && payload.history.length <= 30)
  assert.match(payload.history.at(-1).text, /^turn 79 /)
  assert.ok(payload.history.every((turn) => turn.text.length <= 1_500))
  const leaky = { ...bundle, brief: { ...bundle.brief, next: `use ${GH_TOKEN}` } }
  assert.throws(() => makeHandoff(leaky, { session: "ses_big", key: keyFromSeed(Buffer.alloc(32, 7)) }), (error) => error.code === "secret_left")
  assert.throws(() => signHandoff(payload, {}), Error)
})

function engineFor(owned) {
  const acts = []
  return { acts, info: () => ({ name: "fake" }), owns: async (session) => session === owned, steer: async (steer) => void acts.push(steer) }
}

test("over the control socket: session.handoff signs, records handoff.made, stops the session; a resend gives the same hand-off; handoff.link links the ticket", async () => {
  const state = tmp()
  const eventsDir = path.join(state, "sessions")
  const log = createEventLog({ sinks: [jsonlSink(eventsDir)] })
  await log.emit("ses_live", "session.started", { job: "lead", folder: "/work/site", title: "Fix the footer" }, { actor: "engine" })
  await log.emit("ses_live", "message.user", { text: "Fix the footer link on the pricing page." }, { actor: "person" })
  await log.emit("ses_live", "message.assistant", { text: "I changed footer.html; the tests are next." }, { actor: "agent" })
  const engine = engineFor("ses_live")
  const control = createControl({ engine, eventsDir, log })
  const call = (method, params) => control.handle({ id: 1, method, params })

  assert.equal((await call("session.handoff", { session: "ses_live" })).error.code, "bad_request", "names the company")
  assert.equal((await call("session.handoff", { session: "ses_live", company: "Acme Co" })).error.code, "bad_request")
  assert.equal((await call("session.handoff", { session: "ses_none", company: "acme" })).error.code, "not_found")

  const made = await call("session.handoff", { session: "ses_live", company: "acme" })
  assert.equal(made.ok, true, JSON.stringify(made))
  const { handoff, id, fingerprint, stopped } = made.result
  assert.equal(stopped, true)
  assert.deepEqual(engine.acts.map((steer) => [steer.kind, steer.session, steer.from]), [["stop", "ses_live", "remote"]])
  const key = handoffKey(path.join(state, "handoff"), { create: false })
  assert.equal(handoff.key, key.key, "signed with this machine's key")
  assert.equal(fingerprint, key.fingerprint)
  const payload = verifyHandoff(handoff, { keys: [key.key] })
  assert.deepEqual([payload.id, payload.session, payload.title, payload.company], [id, "ses_live", "Fix the footer", "acme"])
  assert.match(payload.brief.goal, /^Fix the footer link/)
  assert.ok(fs.existsSync(path.join(state, "bundles", "acme", `${payload.bundle.id}.json`)), "the bundle is kept with the company's")
  assert.equal(crypto.createHash("sha256").update(fs.readFileSync(path.join(state, "bundles", "acme", `${payload.bundle.id}.json`))).digest("hex"), payload.bundle.sha256)
  const events = readGhost(eventsDir, "ses_live")
  assert.equal(events.turns.length, 2)
  const types = fs.readFileSync(path.join(eventsDir, "ses_live.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line))
  assert.deepEqual(types.slice(-2).map((event) => [event.type, event.actor]), [["handoff.made", "remote"], ["state.changed", "ghost"]])
  assert.deepEqual(types.at(-2).data, { to: "fleet", company: "acme", handoff: id, bundle: payload.bundle.id, fingerprint })
  assert.deepEqual(types.at(-1).data, { state: "done", why: "handed_off" })

  const again = await call("session.handoff", { session: "ses_live", company: "acme" })
  assert.deepEqual([again.result.id, again.result.again, again.result.handoff.sig], [id, true, handoff.sig], "the same hand-off, so the lead files it once")

  let row = listSessions(eventsDir).find((r) => r.session === "ses_live")
  assert.deepEqual([row.state, row.handed_off, row.handoff.id, row.handoff.ref], ["done", "fleet", id, null])
  assert.equal((await call("handoff.link", { session: "ses_live", handoff: id, ref: "acme-12" })).error.code, "bad_request")
  assert.equal((await call("handoff.link", { session: "ses_live", handoff: id, ref: "ACME-12", url: "http://plane/x" })).error.code, "bad_request")
  assert.equal((await call("handoff.link", { session: "ses_live", handoff: `hnd_${crypto.randomUUID()}`, ref: "ACME-12" })).error.code, "bad_request")
  const url = "https://tracker.example.org/acme/browse/ACME-12/"
  assert.deepEqual((await call("handoff.link", { session: "ses_live", handoff: id, ref: "ACME-12", url })).result, { linked: true })
  assert.deepEqual((await call("handoff.link", { session: "ses_live", handoff: id, ref: "ACME-12", url })).result, { linked: true, again: true })
  row = listSessions(eventsDir).find((r) => r.session === "ses_live")
  assert.deepEqual([row.handoff.ref, row.handoff.url], ["ACME-12", url], "the phone shows the session as handed off, with the ticket's link")
  const resent = await call("session.handoff", { session: "ses_live", company: "acme" })
  assert.deepEqual([resent.result.ref, resent.result.url], ["ACME-12", url])
})

test("a session no running ghost has is handed off from its log; a mirror is not; no event log is unavailable", async () => {
  const state = tmp()
  const eventsDir = path.join(state, "sessions")
  const log = createEventLog({ sinks: [jsonlSink(eventsDir)] })
  await log.emit("ses_old", "session.started", { job: "lead", folder: "/work/site" }, { actor: "engine" })
  await log.emit("ses_old", "message.user", { text: "Add a changelog." }, { actor: "person" })
  await log.emit("mirror_codex_x", "session.started", { folder: "/work/app", mirror: { from: "codex", ref: "codex:x", company: "acme" } }, { actor: "ghost" })
  const engine = engineFor(null)
  const forwarded = []
  const forward = async (session, method) => {
    forwarded.push([session, method])
    throw Object.assign(new Error("no running ghost"), { code: "not_found" })
  }
  const control = createControl({ engine, eventsDir, log, forward })
  const old = await control.handle({ id: 1, method: "session.handoff", params: { session: "ses_old", company: "acme" } })
  assert.deepEqual([old.ok, old.result.stopped], [true, false])
  assert.deepEqual(forwarded, [["ses_old", "session.handoff"]], "asked of the ghost that ran it first")
  assert.equal(engine.acts.length, 0)
  const mirrored = await control.handle({ id: 2, method: "session.handoff", params: { session: "mirror_codex_x", company: "acme" } })
  assert.equal(mirrored.error.code, "bad_request")
  const bare = createControl({ engine, eventsDir })
  assert.equal((await bare.handle({ id: 3, method: "session.handoff", params: { session: "ses_old", company: "acme" } })).error.code, "unavailable")
})

test("ghost handoff: the key to pin, and a session's hand-off printed or written for whoever sends it", async () => {
  const { handoffCommand } = await import("../src/cli.js")
  const stateHome = tmp()
  const out = []
  const err = []
  const calls = []
  const result = { handoff: { version: 1, company: "acme", payload: "{}", key: "k", sig: "s" }, id: "hnd_x", fingerprint: "ab12 cd34 ef56 7890", stopped: true }
  const env = { stateHome, log: (line) => out.push(line), error: (line) => err.push(line), call: async (method, params) => (calls.push([method, params]), { ok: true, result }) }
  assert.equal(await handoffCommand(["key"], env), 0)
  assert.equal(out[0], handoffKey(path.join(stateHome, "ghost-shift", "handoff")).key)
  assert.match(out[1], /^fingerprint [0-9a-f]{4} [0-9a-f]{4} [0-9a-f]{4} [0-9a-f]{4}$/)
  out.length = 0
  assert.equal(await handoffCommand(["ses_1"], env), 2, "names the company")
  assert.equal(await handoffCommand(["ses_1", "--company", "acme"], env), 0)
  assert.deepEqual(calls.at(-1), ["session.handoff", { session: "ses_1", company: "acme" }])
  assert.deepEqual(JSON.parse(out.at(-1)), result.handoff, "stdout is the hand-off alone")
  const file = path.join(stateHome, "h.json")
  assert.equal(await handoffCommand(["ses_1", "--company", "acme", "--out", file, "--again"], env), 0)
  assert.deepEqual(calls.at(-1)[1], { session: "ses_1", company: "acme", again: true })
  assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  assert.equal(await handoffCommand(["ses_1", "--company", "acme"], { ...env, call: async () => ({ ok: false, error: { message: "no session ses_1" } }) }), 2)
  assert.match(err.at(-1), /no session ses_1/)
})
