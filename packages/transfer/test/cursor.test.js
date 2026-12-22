// Cursor sessions: its agent's transcripts are found, listed in sessions.list, mirrored and imported like the
// other tools' (synthetic homes only).
//
// The shape is Cursor's agent transcript as cursor-history 0.19.1 (MIT, npm, read 2026-12-22) parses it:
// dist/core/store-stack/transcript.js `mapLine` takes a line only when it is an object whose role is "user"
// or "assistant" and whose message.content is a list; a "system" line is ignored, { type: "error" } is an
// error, any other role is skipped; `extractContent` keeps { type: "text", text } (a string) and
// { type: "tool_use", name } (a string name, `input` its arguments). dist/core/store-stack/discover.js:469-520
// finds <project>/agent-transcripts/<id>.jsonl and <id>/<id>.jsonl, and merge.js:18-21 unwraps a prompt
// wrapped whole in <user_query>. The transcript holds no times, results or model.
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { createEventLog, jsonlSink } from "../../session/src/index.js"
import { createControl } from "../../control/src/protocol.js"
import { controlPaths, request, startControlServer } from "../../control/src/socket.js"
import { createDiscovery, createMirror, detectTool, foundLine, parseRef, readSession, toolRoots, watchMirror } from "../src/index.js"
import { cursorMessage } from "../src/cursor.js"
import { transfer } from "../src/cli.js"
import { GH_TOKEN, OPENAI_KEY, jsonl } from "./fixtures.js"
import { tempDir } from "../../../test/temp.js"

const tmp = () => tempDir("cursor-")
const shortTmp = () => tempDir("gs-", os.tmpdir().length < 40 ? os.tmpdir() : "/tmp")

const ID = "1f2e3d4c-5b6a-4789-8abc-0123456789ab"
const NESTED_ID = "9a8b7c6d-5e4f-4321-8fed-cba987654321"
const user = (text) => ({ role: "user", message: { content: [{ type: "text", text }] } })
const assistant = (...content) => ({ role: "assistant", message: { content } })
const text = (value) => ({ type: "text", text: value })
const toolUse = (name, input) => ({ type: "tool_use", name, input })

function transcript({ first = "Fix the flaky login test" } = {}) {
  return [
    { role: "system", message: { content: [text("You are Cursor's agent.")] } },
    user(`<user_query>\n${first}\n</user_query>`),
    assistant(text("Looking at the test."), toolUse("run_terminal_cmd", { command: `npm test -- login`, token: GH_TOKEN })),
    { type: "error", message: "rate limited" },
    assistant(text("The login waits 100ms; I made it wait on the page.")),
    user("Thanks"),
  ]
}

// Cursor's home with one transcript in each layout; returns the files.
function cursorHome(home, { first } = {}) {
  const projects = path.join(home, ".cursor", "projects")
  const flat = jsonl(path.join(projects, "work-api", "agent-transcripts", `${ID}.jsonl`), transcript({ first }))
  const nested = jsonl(path.join(projects, "work-site", "agent-transcripts", NESTED_ID, `${NESTED_ID}.jsonl`), [user("Rename the header"), assistant(text("Done."))])
  fs.utimesSync(nested, new Date("2026-12-20T10:00:00Z"), new Date("2026-12-20T10:00:00Z"))
  fs.utimesSync(flat, new Date("2026-12-21T10:00:00Z"), new Date("2026-12-21T10:00:00Z"))
  return { flat, nested }
}

test("discovery lists Cursor transcripts in both layouts, newest first, with a masked first line and no folder", () => {
  const home = tmp()
  cursorHome(home, { first: `deploy with ${OPENAI_KEY}` })
  // Not sessions: a transcript whose name is no id, an empty one, Cursor's databases and settings.
  const dir = path.join(home, ".cursor", "projects", "work-api", "agent-transcripts")
  fs.writeFileSync(path.join(dir, "notes.jsonl"), JSON.stringify(user("x")) + "\n")
  fs.writeFileSync(path.join(dir, "0a0b0c0d-0000-4000-8000-000000000000.jsonl"), "")
  fs.mkdirSync(path.join(home, ".cursor", "chats", "abc", ID), { recursive: true })
  fs.writeFileSync(path.join(home, ".cursor", "chats", "abc", ID, "store.db"), "SQLite format 3\0")
  const opened = []
  const { openSync } = fs
  fs.openSync = (file, ...rest) => (opened.push(String(file)), openSync(file, ...rest))
  let listed
  try {
    listed = createDiscovery({ env: {}, home }).list()
  } finally {
    fs.openSync = openSync
  }
  assert.deepEqual(listed.sessions.map((row) => [row.ref, row.folder]), [[`cursor:${ID}`, null], [`cursor:${NESTED_ID}`, null]])
  assert.ok(!listed.sessions[0].first.includes(OPENAI_KEY), "masked")
  assert.equal(listed.sessions[1].first, "Rename the header")
  assert.equal(listed.counts.cursor, 2)
  assert.deepEqual(listed.tallies.cursor.skipped, { empty: 1, name: 1, over_cap: 0 })
  assert.ok(opened.every((file) => file.includes("agent-transcripts")), opened.join("\n"))
  assert.match(foundLine(listed.counts), /2 Cursor sessions/)
  assert.deepEqual(parseRef(`cursor:${ID.toUpperCase()}`), { tool: "cursor", id: ID })
  assert.equal(toolRoots({}, home).cursor, path.join(home, ".cursor", "projects"))
})

test("discovery and the watcher never follow a link in Cursor's folders", async () => {
  const home = tmp()
  const elsewhere = tmp()
  cursorHome(elsewhere)
  const projects = path.join(home, ".cursor", "projects")
  fs.mkdirSync(path.join(projects, "real", "agent-transcripts"), { recursive: true })
  // A linked project, a linked agent-transcripts folder, a linked session folder and a linked transcript.
  fs.symlinkSync(path.join(elsewhere, ".cursor", "projects", "work-api"), path.join(projects, "linked-project"))
  fs.mkdirSync(path.join(projects, "other"))
  fs.symlinkSync(path.join(elsewhere, ".cursor", "projects", "work-api", "agent-transcripts"), path.join(projects, "other", "agent-transcripts"))
  const own = path.join(projects, "real", "agent-transcripts")
  fs.symlinkSync(path.join(elsewhere, ".cursor", "projects", "work-site", "agent-transcripts", NESTED_ID), path.join(own, NESTED_ID))
  fs.symlinkSync(path.join(elsewhere, ".cursor", "projects", "work-api", "agent-transcripts", `${ID}.jsonl`), path.join(own, `${ID}.jsonl`))
  const listed = createDiscovery({ env: {}, home }).list()
  assert.deepEqual(listed.sessions, [])
  assert.equal(listed.tallies.cursor.skipped.linked, 4)

  // A projects folder that is itself a link is refused, by discovery and by the watcher.
  const linkedHome = tmp()
  fs.mkdirSync(path.join(linkedHome, ".cursor"))
  fs.symlinkSync(path.join(elsewhere, ".cursor", "projects"), path.join(linkedHome, ".cursor", "projects"))
  assert.deepEqual(createDiscovery({ env: {}, home: linkedHome }).list().sessions, [])
  const state = tmp()
  const eventsDir = path.join(state, "sessions")
  const mirror = createMirror({ root: path.join(state, "mirrors"), discovery: createDiscovery({ env: {}, home: linkedHome }), log: createEventLog({ sinks: [jsonlSink(eventsDir)] }), eventsDir })
  const roots = toolRoots({}, linkedHome)
  const watch = watchMirror(mirror, { roots, intervalMs: 60_000, debounceMs: 50 })
  try {
    await watch.first
    assert.ok(!watch.watching().some((dir) => dir === roots.cursor || dir.startsWith(`${roots.cursor}${path.sep}`)), watch.watching().join("\n"))
  } finally {
    await watch.stop()
    await mirror.flush()
  }

  // The watcher does watch a real projects folder, its projects, their transcripts and session folders.
  const realHome = tmp()
  cursorHome(realHome)
  const realState = tmp()
  const realMirror = createMirror({ root: path.join(realState, "mirrors"), discovery: createDiscovery({ env: {}, home: realHome }), log: createEventLog({ sinks: [jsonlSink(path.join(realState, "sessions"))] }), eventsDir: path.join(realState, "sessions") })
  const realRoots = toolRoots({}, realHome)
  const realWatch = watchMirror(realMirror, { roots: realRoots, intervalMs: 60_000, debounceMs: 50 })
  try {
    await realWatch.first
    const watching = realWatch.watching()
    for (const dir of [realRoots.cursor, path.join(realRoots.cursor, "work-api", "agent-transcripts"), path.join(realRoots.cursor, "work-site", "agent-transcripts", NESTED_ID)]) assert.ok(watching.includes(dir), dir)
  } finally {
    await realWatch.stop()
    await realMirror.flush()
  }
})

test("the Cursor reader: the person's words without the wrapper, the answers, tool calls; no system lines or errors", () => {
  const home = tmp()
  const { flat, nested } = cursorHome(home)
  assert.equal(detectTool(flat), "cursor")
  const read = readSession(flat)
  assert.deepEqual(read.source, { tool: "cursor", id: ID, cwd: null, version: null, model: null, started: null })
  assert.deepEqual(read.turns.map((turn) => [turn.role, turn.text, turn.tools.map((entry) => [entry.call, entry.name, entry.output])]), [
    ["user", "Fix the flaky login test", []],
    ["assistant", "Looking at the test.", [["cursor-1", "run_terminal_cmd", null]]],
    ["assistant", "The login waits 100ms; I made it wait on the page.", []],
    ["user", "Thanks", []],
  ])
  assert.equal(readSession(nested, "cursor").source.id, NESTED_ID)
})

test("the Cursor fixture holds to the transcript shape, and the reader refuses what Cursor's transcript does not hold as a message", () => {
  for (const record of transcript()) {
    if (record.type === "error" || record.role === "system") continue
    assert.ok(cursorMessage(record), JSON.stringify(record))
    for (const part of record.message.content) assert.ok((part.type === "text" && typeof part.text === "string") || (part.type === "tool_use" && typeof part.name === "string"), JSON.stringify(part))
  }
  assert.equal(cursorMessage({ type: "error", message: "rate limited" }), null)
  assert.equal(cursorMessage({ role: "system", message: { content: [text("x")] } }), null)
  assert.equal(cursorMessage({ role: "tool", message: { content: [text("x")] } }), null)
  assert.equal(cursorMessage({ role: "user", message: { content: "a string, not a list" } }), null)
  assert.equal(cursorMessage({ role: "user" }), null)
  assert.equal(cursorMessage([user("x")]), null)
  assert.deepEqual(cursorMessage(assistant({ type: "tool_use", input: {} }, { type: "text", text: 7 }, { type: "image" })), { role: "assistant", text: "", tools: [] })
  // A wrapper only counts when it holds the whole prompt.
  assert.equal(cursorMessage(user("see <user_query>x</user_query> here")).text, "see <user_query>x</user_query> here")
})

test("ghost ctl sessions.list answers with the Cursor session the mirror found, and its history is scrubbed and grows", async () => {
  const home = tmp()
  const { flat } = cursorHome(home)
  const runtime = shortTmp()
  const eventsDir = path.join(runtime, "events")
  const log = createEventLog({ sinks: [jsonlSink(eventsDir)] })
  const mirror = createMirror({ root: path.join(runtime, "mirrors"), discovery: createDiscovery({ env: {}, home }), log, eventsDir })
  await mirror.sync()
  const paths = controlPaths({ XDG_RUNTIME_DIR: runtime })
  const server = await startControlServer({ paths, control: createControl({ engine: {}, eventsDir, version: "t", mirror }) })
  try {
    const { result } = await request(paths.control, "sessions.list")
    const rows = result.sessions.filter((entry) => entry.mirror)
    assert.deepEqual(rows.map((entry) => [entry.mirror.from, entry.mirror.ref, entry.title]), [
      ["cursor", `cursor:${ID}`, "Fix the flaky login test"],
      ["cursor", `cursor:${NESTED_ID}`, "Rename the header"],
    ])
  } finally {
    await server.close()
  }
  const history = mirror.history(`cursor:${ID}`)
  assert.equal(history.source.id, ID)
  assert.ok(!JSON.stringify(history).includes(GH_TOKEN), "scrubbed")
  fs.appendFileSync(flat, JSON.stringify(assistant(text("One more thing."), toolUse("edit_file", { target_file: "a.js" }))) + "\n")
  await mirror.sync()
  const after = mirror.history(`cursor:${ID}`)
  assert.equal(after.turns.at(-1).text, "One more thing.")
  assert.deepEqual(after.turns.at(-1).tools.map((entry) => entry.call), ["cursor-2"])
  // Continued in ghost, in the folder the person names (the transcript names none): ASK mode, scrubbed.
  const started = []
  const forked = await mirror.fork(`cursor:${ID}`, { folder: "/work/api", startSession: async (params) => (started.push(params), { session: "ses_cursor" }) })
  assert.equal(forked.session, "ses_cursor")
  assert.equal(started[0].folder, "/work/api")
  assert.match(started[0].text, /Fix the flaky login test/)
  assert.ok(!started[0].text.includes(GH_TOKEN), "scrubbed")
  await mirror.flush()
})

test("ghost import brings in a Cursor transcript, scrubbed, once", async () => {
  const home = tmp()
  const { flat } = cursorHome(tmp(), { first: `deploy with ${OPENAI_KEY}` })
  const stateHome = tmp()
  const lines = []
  const errors = []
  const started = []
  const env = { stateHome, cwd: home, home, company: "acme", log: (line) => lines.push(line), error: (line) => errors.push(line), startSession: async (params) => (started.push(params), { session: `ses_${started.length}` }) }
  assert.equal(await transfer("import", [flat], env), 0, errors.join("\n"))
  assert.equal(started.length, 1)
  assert.match(started[0].title, /^Imported from Cursor: /)
  assert.equal(started[0].mode, "ask")
  assert.equal(await transfer("import", [flat, "--from", "cursor"], env), 0, errors.join("\n"))
  assert.match(lines.at(-1), /already imported into ghost session ses_1/)
  assert.equal(started.length, 1)
  const dir = path.join(stateHome, "ghost-shift", "bundles", "acme")
  const saved = fs.readdirSync(dir).map((name) => fs.readFileSync(path.join(dir, name), "utf8")).join("\n")
  const sent = started.map((params) => params.text).join("\n")
  for (const value of [saved, sent]) assert.ok(!value.includes(OPENAI_KEY) && !value.includes(GH_TOKEN), "scrubbed")
  assert.match(sent, /The login waits 100ms/)
  assert.ok(!sent.includes("<user_query>") && !sent.includes("You are Cursor's agent"))
})
