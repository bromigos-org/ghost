import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { createEventLog, jsonlSink } from "../../session/src/index.js"
import { createControl } from "../src/index.js"
import { createDiscovery, createMirror, companyResolver, mirrorSessionId } from "../../transfer/src/index.js"
import { sessionHome } from "../../transfer/test/fixtures.js"
import { tempDir } from "../../../test/temp.js"

// An engine that starts sessions and takes steers but writes nothing to the event log itself and has no
// `track`: what the control socket must cope with on its own. Like the real engines, it owns (runs) the
// sessions it started, and refuses a steer for a session it does not run (adapters/opencode/lib/engine.js
// steers only through its own hub; packages/control/src/protocol.js routes others away or answers not_found).
function quietEngine() {
  const acts = []
  const mine = new Set()
  return {
    acts,
    info: () => ({ name: "quiet", version: "1" }),
    owns: async (session) => mine.has(session),
    startSession: async (spec) => {
      acts.push(["start", spec])
      mine.add("ses_cont")
      return { session: "ses_cont" }
    },
    steer: async (steer) => {
      if (!mine.has(steer.session)) throw Object.assign(new Error(`no session ${steer.session}`), { code: "not_found" })
      acts.push(["steer", steer])
    },
  }
}

test("a continued mirrored session is in sessions.list and events.read, events.follow and steer find it", async () => {
  const runtime = tempDir("gs-", os.tmpdir().length < 40 ? os.tmpdir() : "/tmp")
  try {
    const home = path.join(runtime, "home")
    sessionHome(home, { claude: 1, codex: 0 })
    const eventsDir = path.join(runtime, "state", "sessions")
    const log = createEventLog({ sinks: [jsonlSink(eventsDir)] })
    const mirror = createMirror({ root: path.join(runtime, "state", "mirrors"), discovery: createDiscovery({ env: {}, home }), companyOf: companyResolver({ company: "acme", env: {} }), log, eventsDir })
    await mirror.sync()
    const engine = quietEngine()
    const control = createControl({ engine, eventsDir, version: "t", mirror, log })
    const call = (method, params) => control.handle({ id: 1, method, params })

    const source = (await call("sessions.list")).result.sessions.find((row) => row.mirror)
    assert.equal(source.session, mirrorSessionId("claude-code", "6f0c0000-0000-4000-8000-000000000001"))

    const opened = (await call("sessions.continue", { session: source.session, folder: runtime })).result
    assert.deepEqual([opened.session, opened.continued, opened.mode], ["ses_cont", true, "ask"])

    // Listed at once, as ghost's own session in ASK mode, saying which mirrored session it continues.
    const row = (await call("sessions.list")).result.sessions.find((entry) => entry.session === opened.session)
    assert.ok(row, "the session sessions.continue answered with is in sessions.list")
    assert.deepEqual([row.job, row.mode, row.folder, row.mirror], ["lead", "ask", runtime, undefined])
    assert.equal(row.continues?.ref, source.mirror.ref)
    assert.match(row.title, /^Continued from Claude Code/)

    const page = await call("events.read", { session: opened.session })
    assert.equal(page.ok, true, JSON.stringify(page))
    assert.deepEqual(page.result.events.map((event) => event.type), ["session.started"])

    const pushed = []
    const stop = new AbortController()
    const followed = await control.handle({ id: 2, method: "events.follow", params: { session: opened.session } }, { push: (line) => pushed.push(line), signal: stop.signal })
    stop.abort()
    assert.equal(followed.ok, true, JSON.stringify(followed))
    assert.deepEqual(pushed.map((line) => line.event.type), ["session.started"])

    const steered = await call("steer", { session: opened.session, kind: "message", text: "carry on" })
    assert.equal(steered.ok, true, JSON.stringify(steered))
    const [, steer] = engine.acts.find(([kind]) => kind === "steer")
    assert.deepEqual([steer.session, steer.text, steer.from], ["ses_cont", "carry on", "remote"])

    // Continued again, it answers with the same session, still one row and one stream start.
    assert.deepEqual((await call("sessions.continue", { session: source.session, folder: runtime })).result, { session: "ses_cont", continued: false, behind: null })
    assert.equal((await call("sessions.list")).result.sessions.filter((entry) => entry.session === "ses_cont").length, 1)
    assert.deepEqual((await call("events.read", { session: "ses_cont" })).result.events.map((event) => event.type), ["session.started"])
  } finally {
    fs.rmSync(runtime, { recursive: true, force: true })
  }
})

test("an engine that starts the stream itself gets no second session.started from the control", async () => {
  const runtime = tempDir("gs-", os.tmpdir().length < 40 ? os.tmpdir() : "/tmp")
  try {
    const home = path.join(runtime, "home")
    sessionHome(home, { claude: 1, codex: 0 })
    const eventsDir = path.join(runtime, "state", "sessions")
    const log = createEventLog({ sinks: [jsonlSink(eventsDir)] })
    const mirror = createMirror({ root: path.join(runtime, "state", "mirrors"), discovery: createDiscovery({ env: {}, home }), companyOf: companyResolver({ company: "acme", env: {} }), log, eventsDir })
    await mirror.sync()
    // Like the OpenCode engine (adapters/opencode/lib/translate.js `track`): it writes its own session.started,
    // once per session it knows (`ensure` keeps them in `known`), never again for the same one.
    const tracked = []
    const known = new Set()
    const engine = {
      ...quietEngine(),
      track: async (session) => {
        tracked.push(session)
        if (known.has(session)) return
        known.add(session)
        await log.emit(session, "session.started", { job: "lead", engine: { name: "tracking" } }, { actor: "engine" })
      },
    }
    const control = createControl({ engine, eventsDir, version: "t", mirror, log })
    const call = async (method, params) => (await control.handle({ id: 1, method, params })).result
    const source = (await call("sessions.list")).sessions.find((row) => row.mirror)
    const opened = await call("sessions.continue", { session: source.session, folder: runtime })
    assert.deepEqual(tracked, [opened.session], "the control hands the new session to the engine's track")
    const starts = async () => (await call("events.read", { session: opened.session })).events.map((event) => [event.type, event.actor])
    // The engine's own start, and none from the control (actor "ghost"): the control writes one only when
    // the stream is still missing after track. A control that wrote its start whatever track did would leave
    // [engine, ghost] here and fail this.
    assert.deepEqual(await starts(), [["session.started", "engine"]])
    assert.ok((await call("sessions.list")).sessions.some((row) => row.session === opened.session && row.continues?.ref === source.mirror.ref))
    // Continued again: track runs again, the stream already exists, and there is still exactly one start.
    assert.equal((await call("sessions.continue", { session: source.session, folder: runtime })).session, opened.session)
    assert.deepEqual(tracked, [opened.session, opened.session])
    assert.deepEqual(await starts(), [["session.started", "engine"]])
  } finally {
    fs.rmSync(runtime, { recursive: true, force: true })
  }
})
