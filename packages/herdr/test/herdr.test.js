// ghost in Herdr's list (src/index.js, src/watch.js), against a stand-in for Herdr's socket.
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import fs from "node:fs"
import net from "node:net"
import path from "node:path"
import { test } from "node:test"
import { tempDir } from "../../../test/temp.js"
import { createEventLog, jsonlSink } from "../../session/src/index.js"
import { createPane, followNote, paneHere, showInHerdr, shown, watchSession } from "../src/index.js"

const until = async (what, ms = 8000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 20))) if (what()) return
  assert.fail(`waited ${ms} ms for ${what}`)
}

// Keeps what a pane is told, as Herdr does: a number not above the last one of that kind and source counts for nothing.
async function standIn(t, { answer = () => ({ type: "ok" }) } = {}) {
  const dir = tempDir("gh-")
  const at = { socket: path.join(dir, "h.sock"), pane: "w1:p1", tab: null, workspace: null }
  const got = []
  const panes = {}
  const last = {}
  const server = net.createServer((socket) => {
    socket.on("error", () => {})
    socket.once("data", (chunk) => {
      const { id, method, params } = JSON.parse(String(chunk))
      got.push({ method, params })
      const said = answer(method)
      if (said === null) return // never answers
      socket.end(`${JSON.stringify(said.error ? { id, error: said.error } : { id, result: said })}\n`)
      const kind = `${params.pane_id} ${method === "pane.report_metadata"}`
      if (said.error || params.seq <= (last[kind] ?? 0)) return
      last[kind] = params.seq
      if (method === "pane.release_agent") delete panes[params.pane_id]
      else panes[params.pane_id] = { ...panes[params.pane_id], ...params }
    })
  })
  await new Promise((resolve) => server.listen(at.socket, resolve))
  t.after(() => server.close())
  return { at, got, panes, events: path.join(dir, "sessions"), dir }
}

test("only the terminal Herdr shows is a pane: not one in tmux, whose variables are those of another", () => {
  const env = { HERDR_ENV: "1", HERDR_SOCKET_PATH: "/x", HERDR_PANE_ID: "w1:p2", HERDR_TAB_ID: "w1:t1" }
  assert.deepEqual(paneHere(env), { socket: "/x", pane: "w1:p2", tab: "w1:t1", workspace: null })
  for (const other of [{ TMUX: "/tmp/tmux" }, { STY: "1.x" }, { ZELLIJ: "0" }, { HERDR_ENV: "" }, { HERDR_PANE_ID: "" }, { HERDR_SOCKET_PATH: "" }]) assert.equal(paneHere({ ...env, ...other }), null)
  assert.equal(paneHere({}), null)
})

test("the name has the title, never the session's id; helpers are a count", () => {
  const { report, names } = shown({ state: "working", title: "Fix\u001b[31m the\nlogin", helpers: 2, session: "ses_abc" })
  assert.equal(names.display_agent, "ghost · Fix [31m the login")
  assert.equal(report.message, "2 helpers working")
  assert.deepEqual(names.state_labels, { working: "working · 2 helpers" })
  assert.equal(report.agent_session_id, "ses_abc")
  assert.doesNotMatch(JSON.stringify(names), /ses_/)
  assert.equal(shown({ title: "x".repeat(200) }).names.display_agent.length, 80)
  assert.equal(shown({ title: "Lead: tidy" }, "VECTOR · Lead").names.display_agent, "VECTOR · Lead")
  assert.equal(shown().names.display_agent, "ghost")
  assert.equal(shown({ state: "blocked", helpers: 1 }).report.message, "Waits for your answer")
})

test("a session's record says what it does: at work, waiting for the person, helpers", async (t) => {
  const { events } = await standIn(t)
  const log = createEventLog({ sinks: [jsonlSink(events)] })
  await log.emit("ses_a", "session.started", { title: "Fix the login" })
  await log.emit("ses_a", "state.changed", { state: "working" })
  const views = []
  const watch = watchSession({ dir: events, onChange: (view) => views.push(view) })
  t.after(() => watch.stop())
  watch.follow("ses_a")
  assert.deepEqual(views.at(-1), { state: "working", title: "Fix the login", helpers: 0 })
  const now = async (session, type, data, view) => {
    await log.emit(session, type, data)
    await until(() => views.at(-1).state === view.state && views.at(-1).helpers === view.helpers)
  }
  await log.emit("ses_a", "job.delegated", { child: "ses_h1", job: "scout" })
  await now("ses_h1", "state.changed", { state: "working" }, { state: "working", helpers: 1 })
  await log.emit("ses_h1", "job.delegated", { child: "ses_h2", job: "scout" })
  await now("ses_h2", "state.changed", { state: "working" }, { state: "working", helpers: 2 })
  await now("ses_h2", "permission.asked", { request_id: "per_1" }, { state: "blocked", helpers: 2 })
  await now("ses_h2", "permission.answered", { request_id: "per_1" }, { state: "working", helpers: 2 })
  await log.emit("ses_h2", "state.changed", { state: "idle" })
  await log.emit("ses_h1", "state.changed", { state: "idle" })
  await now("ses_a", "state.changed", { state: "idle" }, { state: "idle", helpers: 0 })
  await now("ses_a", "question.asked", { request_id: "frm_1" }, { state: "blocked", helpers: 0 })
  await now("ses_a", "run.ended", { outcome: "interrupted", reason: "cut_off" }, { state: "idle", helpers: 0 })
  watch.follow(null)
  assert.deepEqual(views.at(-1), { state: "idle", title: "", helpers: 0 })
  watch.follow("ses_new")
  await log.emit("ses_new", "session.started", { title: "New" })
  await until(() => views.at(-1).title === "New")
})

test("in the list from the start, by its title and state, and gone at its end", async (t) => {
  const { at, got, panes, events, dir } = await standIn(t)
  const log = createEventLog({ sinks: [jsonlSink(events)] })
  await log.emit("ses_a", "session.started", { title: "first words" })
  const line = showInHerdr({ at, events, session: "ses_a" })
  await until(() => panes[at.pane]?.display_agent === "ghost · first words")
  assert.equal(got[0].method, "pane.report_agent")
  assert.deepEqual([panes[at.pane].agent, panes[at.pane].state], ["ghost", "idle"])
  // The screen says what it shows in a file.
  const file = path.join(dir, "note.json")
  fs.writeFileSync(file, JSON.stringify({ session: null }))
  const off = followNote(file, JSON.parse, (session, title) => line.on(session, title), { opened: "ses_a" })
  await new Promise((resolve) => setTimeout(resolve, 900))
  assert.equal(panes[at.pane].display_agent, "ghost · first words", "the home screen it passes on the way there")
  fs.writeFileSync(file, JSON.stringify({ session: "ses_a", title: "Fix the login" }))
  await until(() => panes[at.pane].display_agent === "ghost · Fix the login")
  await log.emit("ses_a", "state.changed", { state: "working" })
  await until(() => panes[at.pane].state === "working")
  fs.writeFileSync(file, JSON.stringify({ session: null }))
  await until(() => panes[at.pane].display_agent === "ghost" && panes[at.pane].state === "idle")
  off()
  await line.end()
  assert.deepEqual(panes, {})
  const count = got.length
  line.on("ses_a", "late")
  await new Promise((resolve) => setTimeout(resolve, 400))
  assert.equal(got.length, count, "nothing after the end")
})

test("a permission answered at once doesn't show as waiting", async (t) => {
  const { at, got } = await standIn(t)
  const pane = createPane({ at, settleMs: 60 })
  for (const state of ["working", "blocked", "working"]) pane.show({ state })
  await until(() => got.length === 2)
  assert.deepEqual(got.map(({ params }) => params.state), ["working", undefined])
  pane.show({ state: "working" })
  await pane.release()
  assert.deepEqual(got.map(({ method }) => method).slice(2), ["pane.release_agent"], "nothing is sent twice")
})

test("a Herdr that is gone, refuses or never answers costs a moment and no error", async (t) => {
  const missing = createPane({ at: { socket: "/nonexistent/h.sock", pane: "w1:p1" } })
  missing.show({ state: "idle" }, { now: true })
  const start = Date.now()
  await missing.release()
  assert.ok(Date.now() - start < 400)
  const mute = await standIn(t, { answer: () => null })
  const pane = createPane({ at: mute.at })
  const from = Date.now()
  await pane.release()
  assert.ok(Date.now() - from < 2000)
  const no = await standIn(t, { answer: () => ({ error: { code: "pane_not_found", message: "no" } }) })
  const refused = createPane({ at: no.at })
  refused.show({ state: "idle" }, { now: true })
  await refused.release()
})

test("two terminals on one session each have their line, and one that closes takes only its own", async (t) => {
  const { at, panes, events } = await standIn(t)
  const log = createEventLog({ sinks: [jsonlSink(events)] })
  await log.emit("ses_lead", "session.started", { title: "t" })
  const lines = ["w1:p1", "w2:p1"].map((pane) => showInHerdr({ at: { ...at, pane }, events, session: "ses_lead", label: "VECTOR · Lead" }))
  await until(() => Object.values(panes).filter((pane) => pane.display_agent === "VECTOR · Lead").length === 2)
  await lines[0].end()
  assert.deepEqual(Object.keys(panes), ["w2:p1"])
  await lines[1].end()
})

test("a ghost that is killed is taken out of the list all the same", async (t) => {
  const { at, panes, events } = await standIn(t)
  const code = `import { showInHerdr } from ${JSON.stringify(new URL("../src/index.js", import.meta.url).href)}; showInHerdr({ at: ${JSON.stringify(at)}, events: ${JSON.stringify(events)} }); setInterval(() => {}, 1000)`
  const child = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: "ignore" })
  await until(() => panes[at.pane]?.display_agent)
  child.kill("SIGKILL")
  await until(() => !panes[at.pane])
})

// The command itself, on a terminal (`script`), as `bromigos lead` runs it.
const terminal = process.platform === "linux" && spawnSync("script", ["--version"]).status === 0
test("ghost pane: the list has the session while the command runs, with one setting to turn it off", { skip: !terminal && "needs util-linux's script" }, async (t) => {
  const { at, got, panes, dir } = await standIn(t)
  const log = createEventLog({ sinks: [jsonlSink(path.join(dir, "state", "ghost-shift", "sessions"))] })
  await log.emit("ses_lead", "session.started", { title: "t" })
  const env = { PATH: process.env.PATH, HOME: dir, SHELL: "/bin/sh", XDG_CONFIG_HOME: path.join(dir, "cfg"), XDG_STATE_HOME: path.join(dir, "state"), HERDR_ENV: "1", HERDR_SOCKET_PATH: at.socket, HERDR_PANE_ID: at.pane }
  const ghost = path.join(import.meta.dirname, "..", "..", "..", "bin", "ghost.mjs")
  const run = (line, more = {}) => {
    const child = spawn("script", ["-qec", `"${process.execPath}" "${ghost}" ${line}`, "/dev/null"], { env: { ...env, ...more }, stdio: ["pipe", "ignore", "ignore"] })
    return new Promise((resolve) => child.on("exit", resolve))
  }
  const held = path.join(dir, "held")
  const ended = run(`pane --session ses_lead --label "VECTOR · Lead" -- sh -c 'while [ ! -e "${held}" ]; do sleep 0.05; done; exit 7'`)
  await until(() => panes[at.pane]?.display_agent === "VECTOR · Lead")
  await log.emit("ses_lead", "state.changed", { state: "working" })
  await until(() => panes[at.pane].state === "working")
  fs.writeFileSync(held, "")
  assert.equal(await ended, 7, "the command's own end")
  assert.deepEqual(panes, {})
  const count = got.length
  assert.equal(await run("pane --session ses_lead -- true", { TMUX: "/tmp/x" }), 0)
  fs.mkdirSync(path.join(dir, "cfg", "ghost-shift"), { recursive: true })
  fs.writeFileSync(path.join(dir, "cfg", "ghost-shift", "ghost.json"), JSON.stringify({ herdr: false }))
  assert.equal(await run("pane --session ses_lead -- true"), 0)
  assert.equal(got.length, count, "nothing was sent")
  assert.equal(await run("pane -- true"), 2)
  assert.equal(await run("pane --session ses_lead -- /no/such/command"), 127)
})
