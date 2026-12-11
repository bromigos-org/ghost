import assert from "node:assert/strict"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { createEventLog, jsonlSink } from "../../session/src/index.js"
import { companyResolver } from "../../transfer/src/mirror.js"
import { accountConfig, batches, createAccountSync, machineId, sessionUuid, storeEvents, syncOnce, MAX_BATCH } from "../src/index.js"
import { syncCommand } from "../src/cli.js"

// The store's own rules for a device's events (agents sessions/sessions.py and agentlib/sessionids.py):
// the anchor, the interactive key, and the registration's endpoint.
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
const MACHINE = "[A-Za-z0-9][A-Za-z0-9._-]{0,63}"
const ANCHOR_RE = new RegExp(`^ghost:${MACHINE}/${UUID}$`)
const KEY_RE = new RegExp(`^(?:claude|codex|ghost)/${MACHINE}/${UUID}/[a-z0-9][a-z0-9._-]{0,40}$`)
const PANE_RE = /^[A-Za-z0-9%][A-Za-z0-9._:%-]{0,63}$/
const TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/

// A stand-in for the session store's people's port: POST /v1/t/<company>/own/append with a person's token.
// Like the store, it puts the token's account on every event, lets the first account own an anchor, keeps
// one event per key, and is 404 for a company the account is not a member of.
async function fakeStore({ accounts = { "tok-ana": "acct-ana", "tok-bo": "acct-bo" }, members = { acme: ["acct-ana", "acct-bo"] } } = {}) {
  const sessions = new Map() // anchor -> { company, opened_by, events: [] }
  const keys = new Set()
  const requests = []
  const server = http.createServer((req, res) => {
    let body = ""
    req.on("data", (chunk) => (body += chunk))
    req.on("end", () => {
      const reply = (status, value) => {
        res.writeHead(status, { "content-type": "application/json" })
        res.end(JSON.stringify(value))
      }
      const sub = accounts[(req.headers.authorization ?? "").replace(/^Bearer /, "")]
      requests.push({ url: req.url, sub })
      if (!sub) return reply(401, { error: { code: "unauthorized", message: "unauthorized" } })
      const match = /^\/v1\/t\/([a-z0-9-]+)\/own\/append$/.exec(req.url)
      if (req.method !== "POST" || !match) return reply(404, { error: { code: "not_found", message: "not found" } })
      if (!(members[match[1]] ?? []).includes(sub)) return reply(404, { error: { code: "not_found", message: "not found" } })
      const batch = JSON.parse(body)
      assert.equal(batch.schema, 1)
      assert.ok(batch.events.length >= 1 && batch.events.length <= 50)
      assert.ok(Buffer.byteLength(body) <= 64 * 1024)
      const receipts = batch.events.map((event) => {
        const anchor = event.session.anchor
        assert.match(anchor, ANCHOR_RE)
        assert.match(event.source.key, KEY_RE)
        assert.equal(event.source.key.split("/").slice(0, 3).join("/"), `ghost/${anchor.slice("ghost:".length)}`, "the key names its own session")
        assert.match(event.occurred_at, TIME_RE)
        assert.equal(event.session.kind, "interactive")
        if (!event.session.share_titles) assert.equal(event.session.title, undefined, "no task text without share_titles")
        if (event.type === "session.registered") {
          assert.equal(event.payload.engine, "ghost")
          assert.equal(event.payload.engine_session, anchor.split("/").at(-1))
          assert.match(event.payload.endpoint.pane_id, PANE_RE)
        }
        const kept = sessions.get(anchor)
        if (kept && kept.opened_by !== sub) return { status: "refused", reason: "anchor_not_yours" }
        if (keys.has(event.source.key)) return { status: "duplicate", session_id: `ses_${anchor}` }
        keys.add(event.source.key)
        const session = kept ?? { company: match[1], opened_by: sub, title: null, events: [] }
        if (event.session.title) session.title = event.session.title
        session.events.push({ type: event.type, payload: event.payload, actor: { kind: "person", id: sub } })
        sessions.set(anchor, session)
        return { status: "appended", session_id: `ses_${anchor}` }
      })
      reply(200, { receipts })
    })
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  return { url: `http://127.0.0.1:${server.address().port}`, sessions, requests, close: () => new Promise((resolve) => server.close(resolve)) }
}

function place() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-account-"))
  const events = path.join(root, "sessions")
  const log = createEventLog({ sinks: [jsonlSink(events)] })
  return { root, events, log, cursorFile: path.join(root, "account-sync.json"), work: path.join(root, "work", "acme") }
}

const companyOf = (work) => companyResolver({ folders: { [work]: "acme" }, env: {} })

test("a ghost session written in the local log lands in the session store under the account that signed in (brodec#711)", async () => {
  const store = await fakeStore()
  const { events, log, cursorFile, work } = place()
  try {
    await log.emit("ses_01JGHOSTSESSION", "session.started", { folder: work, title: "Fix the billing page", job: "lead" })
    await log.emit("ses_01JGHOSTSESSION", "state.changed", { state: "working" })
    await log.emit("ses_01JGHOSTSESSION", "message.user", { text: "never leaves this computer" })
    const pass = () => syncOnce({ eventsDir: events, cursorFile, store: store.url, token: () => "tok-ana", machine: "m0123456789abcdef0123", companyOf: companyOf(work) })
    const first = await pass()
    assert.deepEqual([first.sent, first.sessions, first.error], [2, 1, null])
    const anchor = `ghost:m0123456789abcdef0123/${sessionUuid("ses_01JGHOSTSESSION")}`
    const kept = store.sessions.get(anchor)
    assert.ok(kept, "the session is in the store")
    assert.equal(kept.company, "acme")
    assert.equal(kept.opened_by, "acct-ana", "under the account the token names")
    assert.deepEqual(kept.events.map((event) => event.type), ["session.registered", "state.changed"])
    assert.deepEqual(kept.events[1].payload, { lane: "working", plain: "Working in ghost." })
    assert.equal(kept.title, null, "the title stays on the computer")
    assert.ok(!JSON.stringify(kept).includes("never leaves"), "what was said never goes up")

    // Nothing new: nothing sent. More work: only that.
    assert.equal((await pass()).sent, 0)
    const asked = store.requests.length
    await pass()
    assert.equal(store.requests.length, asked, "an unchanged log costs no request")
    await log.emit("ses_01JGHOSTSESSION", "state.changed", { state: "blocked" })
    await log.emit("ses_01JGHOSTSESSION", "state.changed", { state: "done" })
    assert.equal((await pass()).sent, 2)
    assert.deepEqual(kept.events.map((event) => event.payload.lane ?? null), [null, "working", "needs_you", "done"], "the lanes BRODEC's boards group by")

    // Another account cannot write to it: the store refuses, and ghost stops sending it.
    fs.rmSync(cursorFile)
    const theirs = await syncOnce({ eventsDir: events, cursorFile, store: store.url, token: () => "tok-bo", machine: "m0123456789abcdef0123", companyOf: companyOf(work) })
    assert.ok(theirs.refused.every((refused) => refused.reason === "anchor_not_yours") && theirs.refused.length > 0)
    assert.equal(kept.opened_by, "acct-ana")
  } finally {
    await store.close()
  }
})

test("signed out, unreachable or not a member: nothing is lost, the next pass sends it", async () => {
  const store = await fakeStore({ members: { acme: ["acct-ana"] } })
  const { events, log, cursorFile, work } = place()
  try {
    await log.emit("ses_a", "session.started", { folder: work })
    const base = { eventsDir: events, cursorFile, machine: "mabc", companyOf: companyOf(work) }
    assert.equal((await syncOnce({ ...base, store: store.url, token: () => null })).error, "signed_out")
    assert.equal((await syncOnce({ ...base, store: store.url, token: () => "tok-stale" })).error, "signed_out")
    assert.equal((await syncOnce({ ...base, store: store.url, token: () => "tok-bo" })).error, "not_a_member")
    assert.equal((await syncOnce({ ...base, store: "http://127.0.0.1:9", token: () => "tok-ana" })).error, "unreachable")
    assert.equal(store.sessions.size, 0)
    const sent = await syncOnce({ ...base, store: store.url, token: () => "tok-ana" })
    assert.deepEqual([sent.sent, sent.error], [1, null])
    assert.equal([...store.sessions.values()][0].opened_by, "acct-ana")
  } finally {
    await store.close()
  }
})

test("mirrored Claude Code and Codex sessions and personal ones stay on this computer; titles only when shared", async () => {
  const store = await fakeStore()
  const { root, events, log, cursorFile, work } = place()
  try {
    await log.emit("mirror_claude-code_x", "session.started", { folder: work, mirror: { from: "claude-code", ref: "claude-code:x" } })
    await log.emit("ses_personal", "session.started", { folder: path.join(root, "elsewhere") })
    await log.emit("ses_shared", "session.started", { folder: work, title: "Fix the billing page" })
    const result = await syncOnce({ eventsDir: events, cursorFile, store: store.url, token: () => "tok-ana", machine: "mabc", companyOf: companyOf(work), shareTitles: true })
    assert.deepEqual([result.sent, result.sessions, result.skipped], [1, 1, 1])
    const [only] = [...store.sessions.values()]
    assert.equal(only.title, "Fix the billing page")
  } finally {
    await store.close()
  }
})

test("the store's shapes: one uuid per session, keys that name their session, batches under the store's caps", () => {
  assert.equal(sessionUuid("ses_x"), sessionUuid("ses_x"))
  assert.notEqual(sessionUuid("ses_x"), sessionUuid("ses_y"))
  assert.match(sessionUuid("ses_x"), new RegExp(`^${UUID}$`))
  const started = { session: "ses_x/with:odd_chars", seq: 1, at: "2026-12-11T10:00:00.123Z", type: "session.started", data: {} }
  const many = [started, ...Array.from({ length: 120 }, (_, i) => ({ session: started.session, seq: i + 2, at: started.at, type: "state.changed", data: { state: "working" } }))]
  const out = storeEvents(many, { started, machine: "mabc" })
  assert.equal(out.length, 121)
  assert.match(out[0].payload.endpoint.pane_id, PANE_RE)
  for (const event of out) assert.match(event.source.key, KEY_RE)
  assert.equal(new Set(out.map((event) => event.source.key)).size, out.length)
  const split = batches(out)
  assert.deepEqual(split.map((batch) => batch.length), [MAX_BATCH, MAX_BATCH, 21])
  assert.deepEqual(storeEvents([started], { started: { ...started, data: { mirror: {} } }, machine: "mabc" }), [])
})

test("this computer's id is a hash of its machine id, or one made once and kept", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-machine-"))
  const file = path.join(root, "machine-id")
  fs.writeFileSync(file, "0123456789abcdef0123456789abcdef\n")
  const id = machineId({ file, stateDir: root })
  assert.match(id, /^m[0-9a-f]{20}$/)
  assert.ok(!id.includes("0123456789abcdef"))
  const made = machineId({ file: path.join(root, "none"), stateDir: root })
  assert.equal(machineId({ file: path.join(root, "none"), stateDir: root }), made)
})

test("ghost.json account: off by default, checked, GHOST_STORE_URL overrides", () => {
  assert.equal(accountConfig({}, { env: {} }), null)
  assert.equal(accountConfig({ account: false }, { env: { GHOST_STORE_URL: "https://s.example.org" } }), null)
  assert.deepEqual(accountConfig({ account: { store: "https://s.example.org/" } }, { env: {} }), { store: "https://s.example.org", shareTitles: false })
  assert.deepEqual(accountConfig({}, { env: { GHOST_STORE_URL: "https://t.example.org" } }), { store: "https://t.example.org", shareTitles: false })
  assert.throws(() => accountConfig({ account: { store: "ftp://x" } }, { env: {} }), /account.store/)
  assert.throws(() => accountConfig({ account: { store: "https://user:pw@x" } }, { env: {} }), /account.store/)
  assert.throws(() => accountConfig({ account: { url: "https://x" } }, { env: {} }), /has no "url"/)
  assert.throws(() => accountConfig({ account: { store: "https://x", shareTitles: "yes" } }, { env: {} }), /shareTitles/)
})

test("ghost sync sends now and says what it did; the plugin's sync is off without a store", async () => {
  const store = await fakeStore()
  const stateHome = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-state-"))
  const events = path.join(stateHome, "ghost-shift", "sessions")
  const log = createEventLog({ sinks: [jsonlSink(events)] })
  const work = path.join(stateHome, "work")
  try {
    await log.emit("ses_cli", "session.started", { folder: work })
    const lines = []
    const errors = []
    const config = { account: { store: store.url }, companyFolders: { [work]: "acme" } }
    const code = await syncCommand([], { config, configFile: "ghost.json", stateHome, env: {}, token: () => "tok-ana", log: (line) => lines.push(line), error: (line) => errors.push(line) })
    assert.equal(code, 0, errors.join("\n"))
    assert.match(lines[0], /^Sent 1 new event of 1 session to 127\.0\.0\.1:/)
    assert.equal([...store.sessions.values()][0].opened_by, "acct-ana")
    assert.equal(fs.statSync(path.join(stateHome, "ghost-shift", "account-sync.json")).mode & 0o777, 0o600)
    assert.equal(await syncCommand([], { config, configFile: "ghost.json", stateHome, env: {}, token: () => null, log: () => {}, error: () => {} }), 3, "signed out")
    assert.equal(await syncCommand(["--what"], { config, configFile: "ghost.json", stateHome, env: {}, log: () => {}, error: () => {} }), 2)
    assert.equal(await syncCommand([], { config: {}, configFile: "ghost.json", stateHome, env: {}, log: () => {}, error: () => {} }), 2)
    assert.equal(createAccountSync({ events }), null)
  } finally {
    await store.close()
  }
})
