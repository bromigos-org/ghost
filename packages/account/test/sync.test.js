import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { createEventLog, jsonlSink } from "../../session/src/index.js"
import { companyResolver } from "../../transfer/src/mirror.js"
import { accountConfig, batches, createAccountSync, machineId, sessionUuid, storeEvents, syncOnce, MAX_BATCH } from "../src/index.js"
import { syncCommand } from "../src/cli.js"
import { fakeStore, KEY_RE, PANE_RE, UUID } from "./fakes.mjs"
import { tempDir } from "../../../test/temp.js"

function place() {
  const root = tempDir("ghost-account-")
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
  const root = tempDir("ghost-machine-")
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
  assert.deepEqual(accountConfig({ account: { store: "https://s.example.org/" } }, { env: {} }), { store: "https://s.example.org", shareTitles: false, transcripts: false, history: false, messages: false, messagesFromMembers: false, localMessages: false })
  assert.deepEqual(accountConfig({}, { env: { GHOST_STORE_URL: "https://t.example.org" } }), { store: "https://t.example.org", shareTitles: false, transcripts: false, history: false, messages: false, messagesFromMembers: false, localMessages: false })
  assert.throws(() => accountConfig({ account: { store: "https://x", history: "yes" } }, { env: {} }), /account.history" is true or false/)
  assert.throws(() => accountConfig({ account: { store: "ftp://x" } }, { env: {} }), /account.store/)
  assert.throws(() => accountConfig({ account: { store: "https://user:pw@x" } }, { env: {} }), /account.store/)
  assert.throws(() => accountConfig({ account: { url: "https://x" } }, { env: {} }), /has no "url"/)
  assert.throws(() => accountConfig({ account: { store: "https://x", shareTitles: "yes" } }, { env: {} }), /shareTitles/)
  assert.throws(() => accountConfig({ account: { store: "https://x", messages: "yes" } }, { env: {} }), /account.messages" is true or false/)
  assert.throws(() => accountConfig({ account: { store: "https://x", localMessages: "all" } }, { env: {} }), /account.localMessages" is true or false/)
  assert.throws(() => accountConfig({ account: { store: "https://x", messagesFromMembers: 1 } }, { env: {} }), /account.messagesFromMembers" is true or false/)
})

test("ghost sync sends now and says what it did; the plugin's sync is off without a store", async () => {
  const store = await fakeStore()
  const stateHome = tempDir("ghost-state-")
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
