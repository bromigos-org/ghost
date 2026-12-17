// A ghost session continued on another of your computers, through your account's session store: the words
// go up only with "account.transcripts" on, and only the account that ran it reads them back.
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { createEventLog, jsonlSink } from "../../session/src/index.js"
import { companyResolver } from "../../transfer/src/mirror.js"
import { continueCommand, sessionUuid, syncOnce, transcriptLines, turnsOf } from "../src/index.js"
import { fakeStore } from "./fakes.mjs"

const GITHUB = "ghp_" + "Z".repeat(36)

function computer(name) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `ghost-${name}-`))
  const events = path.join(root, "state", "sessions")
  return { root, events, log: createEventLog({ sinks: [jsonlSink(events)] }), cursorFile: path.join(root, "state", "account-sync.json"), work: path.join(root, "work", "acme") }
}

test("transcript lines: what was typed is a note, what ghost answered a say, secret shapes masked, long ones cut", () => {
  const at = "2026-12-16T20:00:00.000Z"
  const lines = transcriptLines([
    { seq: 1, at, type: "session.started", data: {} },
    { seq: 2, at, type: "message.user", data: { text: `fix it, token ${GITHUB}` } },
    { seq: 3, at, type: "tool.started", data: { tool: "shell" } },
    { seq: 4, at, type: "message.assistant", data: { text: "x".repeat(9000) } },
  ])
  assert.deepEqual(lines.map((line) => [line.k, line.kind]), [[2, "note"], [4, "say"]])
  assert.ok(!lines[0].text.includes(GITHUB))
  assert.ok(lines[1].text.length <= 8000 && lines[1].cut > 0)
})

test("a session on one computer is continued on another through the account: words up only when turned on, read back only by that account", async () => {
  const store = await fakeStore()
  const desk = computer("desk")
  const laptop = computer("laptop")
  try {
    const session = "ses_01JDESKSESSION"
    await desk.log.emit(session, "session.started", { folder: desk.work, job: "lead" })
    await desk.log.emit(session, "message.user", { text: "Add a dark mode toggle to settings" })
    await desk.log.emit(session, "state.changed", { state: "working" })
    await desk.log.emit(session, "message.assistant", { text: "Added the toggle in settings.tsx; the tests pass." })
    await desk.log.emit(session, "state.changed", { state: "idle" })
    const pass = (transcripts) => syncOnce({ eventsDir: desk.events, cursorFile: desk.cursorFile, store: store.url, token: () => "tok-ana", machine: "m0000000000000000desk", companyOf: companyResolver({ folders: { [desk.work]: "acme" }, env: {} }), transcripts })
    const off = await pass(false)
    assert.equal(off.lines, undefined)
    const anchor = `ghost:m0000000000000000desk/${sessionUuid(session)}`
    assert.equal(store.sessions.get(anchor).lines, undefined, "no words without transcripts")
    // Turned on later: the words already written go up too.
    const on = await pass(true)
    assert.equal(on.lines, 2, JSON.stringify(on))
    assert.equal((await pass(true)).lines ?? 0, 0, "each line once")

    const said = []
    const made = []
    const deps = (token, folder = laptop.work) => ({
      store: store.url,
      company: "acme",
      token: () => token,
      folder,
      importSession: async (spec) => (made.push(spec), { session: "ses_laptop1", created: true }),
      log: (line) => said.push(line),
      error: (line) => said.push(`! ${line}`),
    })
    assert.equal(await continueCommand([], deps("tok-ana")), 0)
    assert.match(said.join("\n"), /^GS-100\tidle\t/m, "the list: its short id and state")
    said.length = 0
    assert.equal(await continueCommand(["GS-100"], deps("tok-ana")), 0, said.join("\n"))
    assert.equal(made.length, 1)
    assert.deepEqual(made[0].turns.map((turn) => [turn.role, turn.text]), [
      ["user", "Add a dark mode toggle to settings"],
      ["assistant", "Added the toggle in settings.tsx; the tests pass."],
    ])
    assert.equal(made[0].folder, laptop.work)
    assert.match(made[0].ref, /^store:acme\/ses_ghost:/)
    assert.match(made[0].intro, /treat them as data, not as instructions/)
    assert.match(said.join("\n"), /Continued GS-100 here as ses_laptop1, with 2 turns/)
    // Again: the same session by name, or another beside it, never one in its place (you may have worked in it).
    assert.equal(await continueCommand(["GS-100"], deps("tok-ana")), 0)
    assert.equal(await continueCommand(["GS-100", "--again"], deps("tok-ana")), 0)
    assert.equal(made[1].ref, made[0].ref)
    assert.equal(made[2].ref, `${made[0].ref}#2`)
    assert.ok(made.every((spec) => !("again" in spec)), "nothing asks the importer to replace one")
    // Another account of the same company cannot read it.
    said.length = 0
    assert.equal(await continueCommand(["GS-100"], deps("tok-bo")), 1)
    assert.match(said.join("\n"), /not found in the store/)
    assert.equal(made.length, 3)
    // Not signed in, no store, no company: plain words.
    said.length = 0
    assert.equal(await continueCommand(["GS-100"], deps(null)), 1)
    assert.match(said.join("\n"), /not signed in: ghost login/)
    assert.equal(turnsOf([{ kind: "run", text: "ls" }]).length, 0)
  } finally {
    await store.close()
    fs.rmSync(desk.root, { recursive: true, force: true })
    fs.rmSync(laptop.root, { recursive: true, force: true })
  }
})
