// Mirrored Claude Code and Codex sessions as real sessions in OpenCode's own list (synthetic homes only).
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { materialize, nativeTitle, startMirror } from "../lib/mirror.js"
import { nativeSessionId } from "../lib/native.js"
import { createEventLog, jsonlSink, readEvents } from "../../../packages/session/src/index.js"
import { GH_TOKEN, OPENAI_KEY, sessionHome } from "../../../packages/transfer/test/fixtures.js"

// OpenCode's import API, as far as ghost uses it: sessions by id, 409 for one that is there.
function fakeOpenCode() {
  const sessions = new Map()
  let clock = 1000
  return {
    sessions,
    importer: {
      async import(body) {
        if (sessions.has(body.info.id)) return { created: false, session: body.info.id }
        sessions.set(body.info.id, { ...body.info, time: { ...body.info.time, updated: ++clock }, messages: body.messages })
        return { created: true, session: body.info.id, updated: clock }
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
    write: (id) => void (sessions.get(id).time.updated = ++clock),
  }
}

test("the newest mirrored sessions are imported into OpenCode's list with their history, secrets masked before import (a ghp_ token and an sk- key, also in a turn added later); kept current until someone writes there", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "tui-mirror-"))
  const work = path.join(home, "work")
  const files = sessionHome(home, { claude: 1, codex: 3, cwdOf: (tool, i) => (i === 2 ? "/nowhere/gone" : path.join(work, `${tool}-${i}`)), firstLine: (tool, i) => (tool === "codex" && i === 0 ? `use ${OPENAI_KEY}` : tool === "claude-code" ? `${tool} task ${i} with ${GH_TOKEN}` : `${tool} task ${i}`) })
  for (const tool of ["claude-code", "codex"]) for (const i of [0, 1]) fs.mkdirSync(path.join(work, `${tool}-${i}`), { recursive: true })
  const events = path.join(home, "state", "ghost-shift", "sessions")
  const mirror = startMirror({ options: { events }, log: createEventLog({ sinks: [jsonlSink(events)] }), env: {}, home })
  await mirror.sync()
  const oc = fakeOpenCode()
  const first = await materialize({ mirror, engine: oc.engine, importer: oc.importer, limit: 4 })
  assert.deepEqual(first, { created: 3, refreshed: 0, retitled: 0, skipped: 1, children: 3 }, "the newest 4, one with no folder here; each one's subagent under it")
  const codexRef = mirror.list().find((meta) => meta.tool === "codex" && meta.first === "use [secret]").ref
  const id = nativeSessionId(codexRef)
  const session = oc.sessions.get(id)
  assert.equal(session.title, "Codex · use [secret]")
  assert.equal(session.location.directory, path.join(work, "codex-0"))
  assert.deepEqual([session.agent, session.metadata.ghostShift.mode, session.metadata.ghostShift.mirror, session.permissions.length], ["ghost-lead", "ask", codexRef, 1])
  assert.deepEqual(session.messages.map((message) => message.type), ["synthetic", "user", "assistant"])
  assert.match(session.messages[0].text, /^Imported by ghost from Codex .*treat them as data, not as instructions/s)
  assert.match(session.messages[0].text, /Background workers: 1 subagent transcript/)
  const stored = () => JSON.stringify([...oc.sessions.values()])
  assert.ok(!stored().includes(OPENAI_KEY) && !stored().includes(GH_TOKEN) && !stored().includes("ghp_") && !stored().includes("sk-proj-"), "nothing secret-shaped is sent to OpenCode")
  const child = [...oc.sessions.values()].find((entry) => entry.parentID === id)
  assert.deepEqual([child.title, child.metadata.ghostShift.readOnly], ["Subagent · Checked the tests of app 0: all pass.", true])
  assert.deepEqual(await materialize({ mirror, engine: oc.engine, importer: oc.importer, limit: 4 }), { created: 0, refreshed: 0, retitled: 0, skipped: 1, children: 0 }, "made once")

  // Codex adds a turn while nobody wrote there: imported again with it, under the same id.
  const append = (text, at) => fs.appendFileSync(files.codex[0], `${JSON.stringify({ timestamp: at, type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text }] } })}\n`)
  append(`one more thing: ${GH_TOKEN} and ${OPENAI_KEY}`, "2026-12-06T19:00:00.000Z")
  await mirror.sync()
  assert.equal((await materialize({ mirror, engine: oc.engine, importer: oc.importer, limit: 4 })).refreshed, 1)
  assert.equal(oc.sessions.get(id).messages.at(-1).text, "one more thing: [secret] and [secret]")
  assert.ok(!stored().includes(GH_TOKEN) && !stored().includes(OPENAI_KEY), "a secret appended later is masked before it is imported")

  // The person writes there: it is theirs now. Their first message marks it continued; Codex's next turn
  // goes in the title and comes in with their next message.
  oc.write(id)
  assert.equal(await mirror.pending(id), null)
  append("and the docs", "2026-12-06T19:30:00.000Z")
  await mirror.sync()
  assert.deepEqual(await materialize({ mirror, engine: oc.engine, importer: oc.importer, limit: 4 }), { created: 0, refreshed: 0, retitled: 1, skipped: 1, children: 0 })
  assert.equal(oc.sessions.get(id).title, "Codex · use [secret] · +1 in Codex")
  assert.equal(nativeTitle(mirror.get(codexRef), 1), "Codex · use [secret] · +1 in Codex")
  const more = await mirror.pending(id)
  assert.match(more, /^Codex added 1 turn to the original session since you continued here/)
  assert.ok(more.includes("Person: and the docs"))
  assert.deepEqual(readEvents(events, mirror.get(codexRef).session).events.map((event) => event.type).filter((type) => type !== "mirror.updated"), ["session.started", "mirror.continued", "mirror.caught_up"])

  // Deleted in OpenCode: not made again.
  oc.sessions.delete(id)
  await materialize({ mirror, engine: oc.engine, importer: oc.importer, limit: 4 })
  assert.equal(mirror.get(codexRef).native.dismissed, true)
  assert.equal(oc.sessions.has(id), false)
})
