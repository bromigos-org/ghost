import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { createEventLog, jsonlSink } from "../../session/src/index.js"
import { companyResolver } from "../../transfer/src/mirror.js"
import { anchorOf, parseAnchor, sessionUuid, storeEvents, syncOnce } from "../src/index.js"
import { ANCHOR_RE, fakeStore } from "./fakes.mjs"
import { tempDir } from "../../../test/temp.js"

// The store's rule for a ghost session's anchor (agents sessions/sessions.py and agentlib/sessionids.py,
// mirrored by the stand-in store's ANCHOR_RE in fakes.mjs): ghost:<machine>/<uuid>, the machine 1 to 64 of
// [A-Za-z0-9._-] starting with a letter or digit, the uuid lowercase 8-4-4-4-12 hex.
const MACHINE = "m0123456789abcdef0123"
const UUID = "0193f0a0-1c2d-8e3f-9a4b-5c6d7e8f9a0b"

test("a valid ghost anchor parses into its engine, machine and session", () => {
  assert.deepEqual(parseAnchor(`ghost:${MACHINE}/${UUID}`), { engine: "ghost", machine: MACHINE, session: UUID })
  assert.deepEqual(parseAnchor(`ghost:desk.home_2-b/${UUID}`), { engine: "ghost", machine: "desk.home_2-b", session: UUID })
  assert.deepEqual(parseAnchor(`ghost:${"a".repeat(64)}/${UUID}`)?.machine, "a".repeat(64))
  // The anchor ghost makes for one of its sessions parses back to that session's uuid on that machine.
  const made = anchorOf("ses_01JGHOSTSESSION", MACHINE)
  assert.deepEqual(parseAnchor(made), { engine: "ghost", machine: MACHINE, session: sessionUuid("ses_01JGHOSTSESSION") })
})

test("parseAnchor agrees with the store's anchor rule on every case", () => {
  for (const anchor of [`ghost:${MACHINE}/${UUID}`, ...MALFORMED.filter((value) => typeof value === "string")]) {
    assert.equal(parseAnchor(anchor) !== null, ANCHOR_RE.test(anchor), anchor)
  }
})

const MALFORMED = [
  `${MACHINE}/${UUID}`, // no scheme
  `claude:${MACHINE}/${UUID}`, // not a ghost session
  `Ghost:${MACHINE}/${UUID}`,
  `ghost:/${UUID}`, // no machine
  `ghost:.hidden/${UUID}`, // machine starts with a dot
  `ghost:-m/${UUID}`,
  `ghost:${"a".repeat(65)}/${UUID}`, // machine too long
  `ghost:my desk/${UUID}`, // space
  `ghost:m:1/${UUID}`,
  `ghost:${MACHINE}`, // no session
  `ghost:${MACHINE}/`,
  `ghost:${MACHINE}/${UUID.toUpperCase()}`,
  `ghost:${MACHINE}/${UUID.slice(0, -1)}`,
  `ghost:${MACHINE}/${UUID}0`,
  `ghost:${MACHINE}/ses_01JGHOSTSESSION`,
  `ghost:${MACHINE}/x/${UUID}`, // extra path
  `ghost:${MACHINE}/${UUID}/x`,
  ` ghost:${MACHINE}/${UUID}`,
  `ghost:${MACHINE}/${UUID}\n`,
  "",
  null,
  undefined,
  42,
  { anchor: `ghost:${MACHINE}/${UUID}` },
]

test("malformed anchors are rejected", () => {
  for (const anchor of MALFORMED) assert.equal(parseAnchor(anchor), null, JSON.stringify(anchor))
})

test("malformed: no store event is built on an anchor the store would refuse", () => {
  const started = { seq: 1, session: "ses_01JGHOSTSESSION", type: "session.started", at: "2026-12-18T10:00:00.000Z", data: { title: "Fix the billing page" } }
  const changed = { seq: 2, session: "ses_01JGHOSTSESSION", type: "state.changed", at: "2026-12-18T10:00:01.000Z", data: { state: "working" } }
  for (const machine of ["", "my desk", ".hidden", "a".repeat(65), "m/1", null]) {
    assert.deepEqual(storeEvents([started, changed], { started, machine }), [], String(machine))
  }
  assert.equal(storeEvents([started, changed], { started, machine: MACHINE }).length, 2)
})

// Ids, state and (only with shareTitles) a title: the keys a ghost session's events may carry.
const SESSION_KEYS = ["anchor", "capabilities", "kind", "origin"]
const EVENT_KEYS = ["actor", "class", "occurred_at", "payload", "session", "source", "type"]

test("what a ghost session sends holds only ids, state and an optional title", () => {
  const words = "the secret plan for the billing page"
  const started = { seq: 1, session: "ses_01JGHOSTSESSION", type: "session.started", at: "2026-12-18T10:00:00.000Z", data: { title: "Fix the billing page", folder: "/home/runner/work/acme", job: "lead" } }
  const log = [
    started,
    { seq: 2, type: "state.changed", at: "2026-12-18T10:00:01.000Z", data: { state: "working", detail: words } },
    { seq: 3, type: "message.user", at: "2026-12-18T10:00:02.000Z", data: { text: words } },
    { seq: 4, type: "message.assistant", at: "2026-12-18T10:00:03.000Z", data: { text: words } },
    { seq: 5, type: "tool.called", at: "2026-12-18T10:00:04.000Z", data: { name: "bash", input: words } },
    { seq: 6, type: "state.changed", at: "2026-12-18T10:00:05.000Z", data: { state: "blocked" } },
  ]
  for (const shareTitles of [false, true]) {
    const out = storeEvents(log, { started, machine: MACHINE, shareTitles })
    assert.deepEqual(out.map((event) => event.type), ["session.registered", "state.changed", "state.changed"])
    for (const event of out) {
      assert.deepEqual(Object.keys(event).sort(), EVENT_KEYS)
      assert.deepEqual(Object.keys(event.session).sort(), shareTitles ? [...SESSION_KEYS, "share_titles", "title"].sort() : SESSION_KEYS)
      assert.ok(parseAnchor(event.session.anchor), "every event names a valid anchor")
      assert.equal(event.session.kind, "interactive")
      const text = JSON.stringify(event)
      for (const kept of [words, "/home/runner/work/acme", "lead"]) assert.ok(!text.includes(kept), `${kept} stays on this computer`)
      assert.equal(text.includes("Fix the billing page"), shareTitles, "the title only with shareTitles")
    }
    const [registered, working, blocked] = out
    const { session } = parseAnchor(registered.session.anchor)
    assert.deepEqual(registered.payload, { engine: "ghost", engine_session: session, endpoint: { adapter: "ghost", machine_id: MACHINE, pane_id: "ses_01JGHOSTSESSION" } })
    assert.deepEqual(working.payload, { lane: "working", plain: "Working in ghost." })
    assert.deepEqual(blocked.payload, { lane: "needs_you", plain: "Needs you in ghost: a question or a permission." })
  }
})

test("malformed: a machine id that is not a string builds no store event and throws nothing", () => {
  const started = { seq: 1, session: "ses_01JGHOSTSESSION", type: "session.started", at: "2026-12-18T10:00:00.000Z", data: {} }
  for (const machine of [Symbol("m"), 42, undefined, { toString: () => MACHINE }]) {
    assert.deepEqual(storeEvents([started], { started, machine }), [], String(typeof machine))
  }
})

test("malformed: a sync pass posts nothing, events or words, on an anchor the store would refuse", async () => {
  const store = await fakeStore()
  const root = tempDir("ghost-anchor-")
  const events = path.join(root, "sessions")
  const work = path.join(root, "work", "acme")
  const log = createEventLog({ sinks: [jsonlSink(events)] })
  const posted = []
  const fetchImpl = (url, init) => {
    posted.push({ url, anchor: init?.body ? (JSON.parse(init.body).anchor ?? JSON.parse(init.body).events?.[0]?.session?.anchor) : null })
    return fetch(url, init)
  }
  try {
    await log.emit("ses_01JGHOSTSESSION", "session.started", { folder: work })
    await log.emit("ses_01JGHOSTSESSION", "message.user", { text: "words that must not go up on a bad anchor" })
    await log.emit("ses_01JGHOSTSESSION", "state.changed", { state: "working" })
    const pass = (machine) => syncOnce({ eventsDir: events, cursorFile: path.join(root, "cursor.json"), store: store.url, token: () => "tok-ana", machine, companyOf: companyResolver({ folders: { [work]: "acme" }, env: {} }), transcripts: true, fetchImpl })
    for (const machine of ["my desk", ".hidden", "a".repeat(65)]) {
      const result = await pass(machine)
      assert.equal(result.error, null)
      assert.equal(result.sent, 0)
      assert.deepEqual(posted, [], `nothing is posted for machine ${JSON.stringify(machine)}`)
    }
    // The same session with a valid machine id goes up, events and words, all on a valid anchor.
    const result = await pass(MACHINE)
    assert.deepEqual([result.sent, result.lines], [2, 1])
    assert.ok(posted.length >= 2 && posted.every((post) => parseAnchor(post.anchor)?.machine === MACHINE))
  } finally {
    await store.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})
