// Sessions cut off when the ghost that ran them ended in the middle of a turn (lib/cutoff.js).
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { createCutOff } from "../lib/cutoff.js"
import { foldSession, listSessions } from "../../../packages/control/src/index.js"
import { createEventLog, jsonlSink, readJsonl } from "../../../packages/session/src/index.js"

const setup = (t, live = []) => {
  const events = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-cutoff-"))
  t.after(() => fs.rmSync(events, { recursive: true, force: true }))
  const write = async (session, socket, ...more) => {
    const log = createEventLog({ sinks: [jsonlSink(events)] })
    await log.emit(session, "session.started", { job: "builder", engine: { name: "opencode", version: "2.4.5", pid: 1, socket } })
    for (const [type, data] of more) await log.emit(session, type, data)
  }
  const row = (session) => listSessions(events).find((entry) => entry.session === session)
  const asked = []
  const cutOff = (options = {}) => createCutOff({ events, own: () => "/own.sock", live: async (socket) => (asked.push(socket), live.includes(socket)), ...options })
  return { events, write, row, cutOff, asked }
}
const working = ["state.changed", { state: "working" }]

test("a session left working by a ghost that is gone says it was cut off, once", async (t) => {
  const { events, write, row, cutOff } = setup(t)
  await write("ses_a", "/gone.sock", working, ["question.asked", { request_id: "q1", title: "Up or down?" }], ["permission.asked", { request_id: "p1", summary: "npm test", category: "shell", options: [] }], ["state.changed", { state: "blocked" }])
  assert.equal(row("ses_a").pending.questions.length, 1)
  const told = []
  const looker = cutOff({ onCut: (cut) => told.push(...cut) })
  assert.deepEqual(await looker.look(), ["ses_a"])
  assert.deepEqual(told, ["ses_a"])
  const [run, state] = readJsonl(path.join(events, "ses_a.jsonl")).slice(-2)
  assert.deepEqual([run.type, run.data, run.actor], ["run.ended", { outcome: "interrupted", reason: "cut_off" }, "ghost"])
  assert.deepEqual([state.type, state.data.state, state.seq], ["state.changed", "idle", 7])
  assert.match(state.data.why, /cut off/)
  assert.deepEqual([row("ses_a").state, row("ses_a").pending], ["idle", { permissions: [], questions: [] }], "what it asked can't be answered any more")
  assert.deepEqual(await looker.look(), [], "said once")
})

test("one that still runs, here or in another ghost, one that ended, and a mirrored one are left alone", async (t) => {
  const { events, write, row, cutOff } = setup(t, ["/other.sock"])
  await write("ses_here", "/own.sock", working)
  await write("ses_other", "/other.sock", working)
  await write("ses_done", "/gone.sock", working, ["state.changed", { state: "idle" }])
  await write("ses_nosocket", null, working)
  const log = createEventLog({ sinks: [jsonlSink(events)] })
  await log.emit("mirror_x", "session.started", { job: "lead", mirror: { from: "claude", ref: "x" }, engine: { name: "claude", socket: "/gone.sock" } })
  await log.emit("mirror_x", "state.changed", { state: "working" })
  assert.deepEqual(await cutOff().look(), [])
  for (const session of ["ses_here", "ses_other", "ses_nosocket", "mirror_x"]) assert.equal(row(session).state, "working", session)
})

test("another ghost that took it over while this one looked keeps it, and its numbers go on after the other's", async (t) => {
  const { events, write, cutOff } = setup(t)
  await write("ses_a", "/gone.sock", working)
  const taken = cutOff({ live: async () => (await write("ses_a", "/other.sock"), false) })
  assert.deepEqual(await taken.look(), [])
  // The other one is gone too, a few events later: this ghost's next look marks it, with the next number.
  await write("ses_a", "/gone2.sock", working)
  assert.deepEqual(await cutOff().look(), ["ses_a"])
  const seqs = readJsonl(path.join(events, "ses_a.jsonl")).map((event) => event.seq)
  assert.deepEqual(seqs, seqs.map((_, index) => index + 1))
})

test("a ghost that no longer holds the control socket writes nothing, and an unchanged record is read once", async (t) => {
  const { write, row, cutOff, asked } = setup(t, ["/live.sock"])
  await write("ses_a", "/gone.sock", working)
  assert.deepEqual(await cutOff({ may: () => false }).look(), [])
  assert.equal(row("ses_a").state, "working")
  const looker = cutOff()
  assert.deepEqual(await Promise.all([looker.look(), looker.look()]), [["ses_a"], ["ses_a"]], "two looks at once are one")
  asked.length = 0
  await looker.look()
  assert.deepEqual(asked, [])
  assert.deepEqual(await createCutOff({ events: "/nowhere/at/all" }).look(), [])
})

test("a run cut off clears what it asked; any other end leaves it to its own answer", () => {
  const ev = (seq, type, data) => ({ session: "ses_1", seq, at: "2026-12-24T00:00:00.000Z", type, actor: "ghost", data })
  const base = [ev(1, "session.started", { job: "lead" }), ev(2, "question.asked", { request_id: "q1", title: "?" })]
  assert.equal(foldSession([...base, ev(3, "run.ended", { outcome: "interrupted", reason: "user" })]).pending.questions.length, 1)
  assert.equal(foldSession([...base, ev(3, "run.ended", { outcome: "interrupted", reason: "cut_off" })]).pending.questions.length, 0)
})
