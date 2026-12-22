// A mirrored session continued natively (imported into OpenCode's own list, lib/mirror.js `materialize`) is
// registered under the id OpenCode's import answers with, and the adapter finds it again by that id.
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { materialize, startMirror } from "../lib/mirror.js"
import { nativeSessionId } from "../lib/native.js"
import { createEventLog, jsonlSink } from "../../../packages/session/src/index.js"
import { sessionHome } from "../../../packages/transfer/test/fixtures.js"
import { tempDir } from "../../../test/temp.js"

// OpenCode's import route as ghost's importer sees it (lib/native.js `createImporter`, the import method):
// POST /api/experimental/session/import takes { info, messages, location }, refuses a body without them (400) and
// a session id it has already (409), and answers with the session it made; `import` returns that session's id
// (`result.data.id`), and that answer is the one to keep. OpenCode 2.4.5 keeps the id it is given
// (docs/upstream/opencode-plugin-session-import.md); `ownIds` stands for an OpenCode that answers with an id of
// its own, so the test shows which id the adapter keeps.
function fakeOpenCode({ ownIds = false } = {}) {
  const sessions = new Map()
  const asked = new Set()
  let clock = 1000
  let made = 0
  return {
    sessions,
    importer: {
      async import(body) {
        if (!body?.info?.id || !Array.isArray(body.messages) || !body.location?.directory) throw new Error("import refused (400): info, messages and location are required")
        if (body.info.parentID && !sessions.has(body.info.parentID)) throw new Error(`import refused (400): no parent session ${body.info.parentID}`)
        if (asked.has(body.info.id)) return { created: false, session: body.info.id }
        asked.add(body.info.id)
        const id = ownIds ? `ses_oc${String(++made).padStart(24, "0")}` : body.info.id
        sessions.set(id, { ...body.info, id, time: { ...body.info.time, updated: ++clock }, messages: body.messages })
        return { created: true, session: id, updated: clock }
      },
      async remove(id) {
        sessions.delete(id)
        return true
      },
    },
    engine: {
      nativeSpec: ({ sourceModel }) => ({ agent: "ghost-lead", model: { providerID: "gateway", id: "m" }, permissions: [{ permission: "edit", pattern: "*", action: "ask" }], sourceModel, metadata: { job: "lead", mode: "ask" } }),
      sessionInfo: async (id) => sessions.get(id) ?? null,
      retitle: async (id, title) => void Object.assign(sessions.get(id), { title, time: { updated: ++clock } }),
    },
  }
}

async function mirrored() {
  const home = tempDir("tui-native-id-")
  const work = path.join(home, "work")
  fs.mkdirSync(work, { recursive: true })
  sessionHome(home, { claude: 1, codex: 0, cwdOf: () => work })
  const events = path.join(home, "state", "ghost-shift", "sessions")
  const mirror = startMirror({ options: { events }, log: createEventLog({ sinks: [jsonlSink(events)] }), env: {}, home })
  await mirror.sync()
  return mirror
}

for (const ownIds of [false, true]) {
  test(`continuing a mirrored session natively registers the id OpenCode's import returned and finds the session by it (${ownIds ? "an id of OpenCode's own" : "the id asked for"})`, async () => {
    const mirror = await mirrored()
    const oc = fakeOpenCode({ ownIds })
    const ref = mirror.list()[0].ref
    const first = await materialize({ mirror, engine: oc.engine, importer: oc.importer })
    assert.equal(first.created, 1)
    const [returned] = [...oc.sessions.values()].filter((entry) => !entry.parentID).map((entry) => entry.id)
    if (ownIds) assert.notEqual(returned, nativeSessionId(ref), "OpenCode answered with an id of its own")
    else assert.equal(returned, nativeSessionId(ref))

    // Registered under the returned id, and looked up by it.
    assert.equal(mirror.get(ref).native.session, returned)
    assert.equal(mirror.get(ref).native.stamp, oc.sessions.get(returned).time.updated)
    assert.deepEqual(mirror.sourceOf(returned)?.ref, ref)
    assert.equal((await oc.engine.sessionInfo(returned))?.metadata.ghostShift.mirror, ref)
    assert.equal(await mirror.pending(returned), null, "its history is in it already")
    // Its subagent sessions hang under the session OpenCode made.
    const child = [...oc.sessions.values()].find((entry) => entry.parentID)
    assert.equal(child?.parentID, returned)

    // The next pass finds it by that id: kept, not dismissed and not made again.
    assert.deepEqual(await materialize({ mirror, engine: oc.engine, importer: oc.importer }), { created: 0, refreshed: 0, retitled: 0, skipped: 0, children: 0 })
    assert.equal(mirror.get(ref).native.dismissed, undefined)
    assert.equal(mirror.get(ref).native.session, returned)
  })
}
