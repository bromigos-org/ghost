// Cursor sessions: its agent's transcripts are found, listed in sessions.list, mirrored and imported like the
// other tools' (synthetic homes only).
//
// The stand-in transcript follows Cursor's own writer: cursor-sdk-transcript-writer.json records, from
// @cursor/sdk 1.7.0 (Anysphere's own package, npm, tarball sha256 in the file), what its TranscriptStore
// writes to a line: { role, message: { content } } with one { type: "text", text } part first and then
// { type: "tool_use", name, input } parts; a { type: "metadata" } overview as the first line and
// { type: "turn_ended", status } lines; never a system line, an error line or a tool result. Every fixture
// line is checked against that record below, so the stand-in is never more generous than Cursor.
// The record itself is checked against a transcript Cursor's own code wrote (cursor-sdk-recorded.jsonl, made
// by cursor-sdk-record.mjs from the tarball), which ghost's reader also reads.
// The <user_query> wrapper is not the SDK's: the editor's transcripts carry it, as cursor-history 0.19.1
// (MIT, npm) found and unwraps in dist/core/store-stack/merge.js:18-21; the SDK passes a prompt through
// as it is, so a wrapped one is written wrapped.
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
const SUB_ID = "5c5c5c5c-1111-4222-8333-444444444444"
const user = (text) => ({ role: "user", message: { content: [{ type: "text", text }] } })
const assistant = (...content) => ({ role: "assistant", message: { content } })
const text = (value) => ({ type: "text", text: value })
const toolUse = (name, input) => ({ type: "tool_use", name, input })

function transcript({ first = "Fix the flaky login test" } = {}) {
  return [
    { type: "metadata", metadata: { overview: "Fixing a flaky login test" } },
    user(`<user_query>\n${first}\n</user_query>`),
    assistant(text("Looking at the test."), toolUse("run_terminal_cmd", { command: `npm test -- login`, token: GH_TOKEN })),
    { type: "turn_ended", status: "error", error: "rate limited" },
    assistant(text("The login waits 100ms; I made it wait on the page.")),
    { type: "turn_ended", status: "success" },
    user("Thanks"),
  ]
}

// Cursor's home with one transcript in each layout; returns the files.
function cursorHome(home, { first } = {}) {
  const projects = path.join(home, ".cursor", "projects")
  const flat = jsonl(path.join(projects, "work-api", "agent-transcripts", `${ID}.jsonl`), transcript({ first }))
  const nested = jsonl(path.join(projects, "work-site", "agent-transcripts", NESTED_ID, `${NESTED_ID}.jsonl`), [user("Rename the header"), assistant(text("Done."))])
  // A subagent's transcript sits in its parent's folder; it is part of that chat, not a session of its own.
  jsonl(path.join(projects, "work-site", "agent-transcripts", NESTED_ID, "subagents", `${SUB_ID}.jsonl`), [user("Find the header"), assistant(text("In site.css."))])
  fs.utimesSync(nested, new Date("2026-12-20T10:00:00Z"), new Date("2026-12-20T10:00:00Z"))
  fs.utimesSync(flat, new Date("2026-12-21T10:00:00Z"), new Date("2026-12-21T10:00:00Z"))
  return { flat, nested }
}

test("discovery lists Cursor transcripts in both layouts, newest first, with a masked first line and no folder", () => {
  const home = tmp()
  cursorHome(home, { first: `deploy with ${OPENAI_KEY}` })
  // Not sessions: a transcript whose name is no id, an empty one, Cursor's databases and settings.
  const dir = path.join(home, ".cursor", "projects", "work-api", "agent-transcripts")
  fs.writeFileSync(path.join(dir, "notes (copy).jsonl"), JSON.stringify(user("x")) + "\n")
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

test("the Cursor reader: the person's words without the wrapper, the answers, tool calls; no overview or turn-end lines", () => {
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

// What Cursor's own writer puts in a line (cursor-sdk-transcript-writer.json); a list of what is wrong with one.
const WRITER = JSON.parse(fs.readFileSync(new URL("./cursor-sdk-transcript-writer.json", import.meta.url), "utf8"))
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value)
// Only the record's own names count: an inherited one (constructor, toString) is no field Cursor writes.
const own = (object, name) => Object.hasOwn(object, name)
function lineProblems(record, index) {
  const problems = []
  const fields = (where, value, declared) => {
    if (!isObject(value)) return void problems.push(`${where} is not an object`)
    for (const [name, always] of Object.entries(declared)) if (always && !own(value, name)) problems.push(`${where} lacks ${name}`)
    for (const name of Object.keys(value)) if (!own(declared, name)) problems.push(`${where} has ${name}, which Cursor does not write`)
  }
  if (!isObject(record)) return ["a line that is not an object"]
  if (own(record, "type")) {
    const spec = own(WRITER.other_lines, record.type) ? WRITER.other_lines[record.type] : null
    if (!spec) return [`a ${record.type} line, which Cursor does not write`]
    fields(record.type, record, spec.keys)
    if (spec.metadata_keys) fields("metadata", record.metadata, spec.metadata_keys)
    if (spec.status && !spec.status.includes(record.status)) problems.push(`turn_ended status ${record.status}`)
    if (record.type === "metadata" && index !== 0) problems.push("metadata after the first line")
    return problems
  }
  fields("line", record, WRITER.message.keys)
  if (!WRITER.message.roles.includes(record.role)) problems.push(`role ${record.role}, which Cursor does not write`)
  fields("message", record.message, WRITER.message.message_keys)
  const content = record.message?.content
  if (!Array.isArray(content) || !content.length) return [...problems, "content is not a list of parts"]
  content.forEach((part, at) => {
    const spec = isObject(part) && own(WRITER.message.parts, part.type) ? WRITER.message.parts[part.type] : null
    if (!spec) return void problems.push(`a ${part?.type} part, which Cursor does not write`)
    fields(part.type, part, spec.keys)
    if (spec.first && at !== 0) problems.push("text after a tool call")
  })
  if (content.filter((part) => part?.type === "text").length > 1) problems.push("more than one text part")
  for (const part of content) if (part?.type === "text" && typeof part.text !== "string") problems.push("text that is not a string")
  for (const part of content) if (part?.type === "tool_use" && typeof part.name !== "string") problems.push("a tool name that is not a string")
  return problems
}

test("the Cursor fixture holds to Cursor's own transcript writer, and the check refuses what it never writes", () => {
  assert.equal(WRITER._source.package, "@cursor/sdk")
  assert.equal(WRITER._source.version, "1.7.0")
  assert.deepEqual(WRITER.message.never_written_roles, ["system"])
  const home = tmp()
  const { flat, nested } = cursorHome(home)
  for (const file of [flat, nested]) {
    const lines = fs.readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line))
    lines.forEach((record, index) => assert.deepEqual(lineProblems(record, index), [], JSON.stringify(record)))
  }
  // The layouts the fixture uses are the ones Cursor writes (primary and legacy).
  assert.equal(path.relative(path.join(home, ".cursor", "projects", "work-site"), nested), WRITER.paths.primary.replaceAll("<id>", NESTED_ID))
  assert.equal(path.relative(path.join(home, ".cursor", "projects", "work-api"), flat), WRITER.paths.legacy.replaceAll("<id>", ID))
  // What Cursor never writes, the check refuses.
  const refused = [
    { role: "system", message: { content: [text("You are Cursor's agent.")] } },
    { type: "error", message: "rate limited" },
    { role: "user", message: { content: "a string, not a list" } },
    { role: "user", message: { content: [] } },
    { role: "assistant", message: { content: [toolUse("read_file", {}), text("after")] } },
    { role: "assistant", message: { content: [text("a"), text("b")] } },
    { role: "assistant", message: { content: [{ type: "tool_result", content: "ok" }] } },
    { role: "assistant", message: { content: [text("x")] }, timestamp: "2026-12-20T10:00:00Z" },
    { role: "assistant", message: { content: [{ type: "text", text: "x", id: "1" }] } },
    { type: "turn_ended", status: "done" },
    { type: "metadata", metadata: { overview: "late" } },
    // Inherited names are no fields, line kinds or part kinds of Cursor's.
    { role: "user", message: { content: [text("x")] }, constructor: "x" },
    { role: "user", message: { content: [text("x")], toString: "x" } },
    { type: "constructor" },
    { type: "toString", status: "success" },
    { role: "assistant", message: { content: [{ type: "constructor" }] } },
    { role: "assistant", message: { content: [{ type: "hasOwnProperty", name: "x" }] } },
  ]
  for (const record of refused) assert.notDeepEqual(lineProblems(record, 3), [], JSON.stringify(record))
})

// A transcript Cursor's own code wrote: cursor-sdk-record.mjs runs the TranscriptStore functions of
// @cursor/sdk 1.7.0 (sha256-checked tarball) on the chat in its CHAT, and cursor-sdk-recorded.jsonl is what
// they wrote. Neither the record above nor the reader made it, so a wrong record or a wrong reader fails here.
test("a transcript written by Cursor's own transcript writer holds to the record, and ghost reads the chat from it", () => {
  const recorded = fs.readFileSync(new URL("./cursor-sdk-recorded.jsonl", import.meta.url), "utf8")
  assert.ok(recorded.endsWith("\n"))
  const lines = recorded.trim().split("\n").map((line) => JSON.parse(line))
  lines.forEach((record, index) => assert.deepEqual(lineProblems(record, index), [], JSON.stringify(record)))
  // What the writer leaves out, it left out: the system message, the context-only first message, the tool
  // result, the summary, and Cursor's own <rules> and <think> blocks.
  assert.deepEqual(lines.map((record) => record.type ?? record.role), ["metadata", "user", "assistant", "assistant", "user", "turn_ended"])
  assert.ok(!recorded.includes("<rules>") && !recorded.includes("<think>") && !recorded.includes("1 failing") && !recorded.includes("Earlier in this chat"))

  const home = tmp()
  const file = path.join(home, ".cursor", "projects", "work-api", "agent-transcripts", ID, `${ID}.jsonl`)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, recorded)
  assert.equal(detectTool(file), "cursor")
  const listed = createDiscovery({ env: {}, home }).list()
  assert.deepEqual(listed.sessions.map((row) => row.ref), [`cursor:${ID}`])
  const read = readSession(file)
  assert.equal(read.source.id, ID)
  assert.deepEqual(read.turns.map((turn) => [turn.role, turn.text, turn.tools.map((entry) => entry.name)]), [
    ["user", "Fix the flaky login test\n[Image]", []],
    ["assistant", "Looking at the test.\n\nThe test sleeps instead of waiting.", ["run_terminal_cmd"]],
    ["assistant", "The login waited 100ms; it now waits for the page.", ["read_file"]],
    ["user", "Thanks", []],
  ])
})

test("the Cursor reader takes only what Cursor's own transcript writer holds as a message", () => {
  // Cursor's other lines are no messages.
  for (const record of [{ type: "metadata", metadata: { overview: "x" } }, { type: "turn_ended", status: "success" }, { type: "turn_ended", status: "error", error: "x" }]) {
    assert.deepEqual(lineProblems(record, 0), [])
    assert.equal(cursorMessage(record), null)
  }
  // A tool message (Cursor writes one only with text) is not part of the conversation.
  assert.equal(cursorMessage({ role: "tool", message: { content: [text("x")] } }), null)
  // What Cursor never writes, the reader refuses as a message too.
  assert.equal(cursorMessage({ type: "error", message: "rate limited" }), null)
  assert.equal(cursorMessage({ role: "system", message: { content: [text("x")] } }), null)
  assert.equal(cursorMessage({ role: "user", message: { content: "a string, not a list" } }), null)
  assert.equal(cursorMessage({ role: "user" }), null)
  assert.equal(cursorMessage([user("x")]), null)
  assert.deepEqual(cursorMessage(assistant({ type: "tool_use", input: {} }, { type: "text", text: 7 }, { type: "image" })), { role: "assistant", text: "", tools: [] })
  // A call with no arguments: Cursor leaves input out.
  assert.deepEqual(cursorMessage(assistant({ type: "tool_use", name: "list_dir" })).tools, [{ type: "tool_use", name: "list_dir" }])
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

test("a linked .cursor folder is neither scanned nor watched", async () => {
  const elsewhere = tmp()
  cursorHome(elsewhere)
  const home = tmp()
  fs.symlinkSync(path.join(elsewhere, ".cursor"), path.join(home, ".cursor"))
  const listed = createDiscovery({ env: {}, home }).list()
  assert.deepEqual(listed.sessions, [])
  assert.equal(listed.tallies.cursor.skipped.linked, 1)
  assert.equal(createDiscovery({ env: {}, home }).find(`cursor:${ID}`), null)

  const state = tmp()
  const eventsDir = path.join(state, "sessions")
  const mirror = createMirror({ root: path.join(state, "mirrors"), discovery: createDiscovery({ env: {}, home }), log: createEventLog({ sinks: [jsonlSink(eventsDir)] }), eventsDir })
  const watch = watchMirror(mirror, { roots: toolRoots({}, home), intervalMs: 60_000, debounceMs: 50 })
  try {
    await watch.first
    const linkedPaths = [path.join(home, ".cursor"), path.join(elsewhere, ".cursor")]
    assert.ok(!watch.watching().some((dir) => linkedPaths.some((top) => dir === top || dir.startsWith(`${top}${path.sep}`))), watch.watching().join("\n"))
  } finally {
    await watch.stop()
    await mirror.flush()
  }
})

// Cursor names a transcript after its conversation id, URI-encoded with '%' made '_' (@cursor/sdk 1.7.0,
// workspace-paths.js `sh`); the id need not be a UUID.
test("Cursor transcripts whose ids are not UUIDs are listed, found by ref, read and imported under that id", async () => {
  const home = tmp()
  const dir = path.join(home, ".cursor", "projects", "work-api", "agent-transcripts")
  const nested = jsonl(path.join(dir, "Conv.Ab_1-x", "Conv.Ab_1-x.jsonl"), [user("Rename the header"), assistant(text("Done."))])
  const flat = jsonl(path.join(dir, "bc-2026-12-20.jsonl"), [user("Fix the footer"), assistant(text("Fixed."))])
  // Not taken: what ghost's session logs would spell '_' (two sessions, one log), and a name of dots only.
  jsonl(path.join(dir, "a(b).jsonl"), [user("x")])
  jsonl(path.join(dir, "...jsonl"), [user("x")])
  fs.utimesSync(nested, new Date("2026-12-21T10:00:00Z"), new Date("2026-12-21T10:00:00Z"))
  fs.utimesSync(flat, new Date("2026-12-20T10:00:00Z"), new Date("2026-12-20T10:00:00Z"))
  const discovery = createDiscovery({ env: {}, home })
  const listed = discovery.list()
  assert.deepEqual(listed.sessions.map((row) => row.ref), ["cursor:Conv.Ab_1-x", "cursor:bc-2026-12-20"])
  assert.equal(listed.tallies.cursor.skipped.name, 2)
  assert.deepEqual(parseRef("cursor:Conv.Ab_1-x"), { tool: "cursor", id: "Conv.Ab_1-x" })
  assert.equal(parseRef("cursor:a(b)"), null)
  assert.equal(parseRef("cursor:.."), null)
  assert.equal(discovery.find("cursor:Conv.Ab_1-x").file, nested)
  assert.equal(discovery.find("cursor:conv.ab_1-x"), null)
  assert.equal(readSession(nested).source.id, "Conv.Ab_1-x")
  assert.equal(readSession(flat, "cursor").source.id, "bc-2026-12-20")

  const stateHome = tmp()
  const lines = []
  const errors = []
  const started = []
  const env = { stateHome, cwd: home, home, company: "acme", log: (line) => lines.push(line), error: (line) => errors.push(line), startSession: async (params) => (started.push(params), { session: `ses_${started.length}` }) }
  assert.equal(await transfer("import", [nested, "--from", "cursor"], env), 0, errors.join("\n"))
  assert.equal(await transfer("import", [nested, "--from", "cursor"], env), 0, errors.join("\n"))
  assert.match(lines.at(-1), /already imported into ghost session ses_1/)
  assert.equal(started.length, 1)
  const store = path.join(stateHome, "ghost-shift", "bundles", "acme")
  const saved = fs.readdirSync(store).map((name) => JSON.parse(fs.readFileSync(path.join(store, name), "utf8"))).filter((bundle) => bundle.source)
  assert.deepEqual(saved.map((bundle) => [bundle.source.tool, bundle.source.id]), [["cursor", "Conv.Ab_1-x"]])
})
