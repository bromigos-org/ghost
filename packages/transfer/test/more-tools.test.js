// Copilot CLI sessions: found, read, mirrored and imported like Claude Code's and Codex's (synthetic homes
// only, in Copilot CLI's own shape: more-tools-fixtures.js says where the shape is from).
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { createEventLog, jsonlSink } from "../../session/src/index.js"
import { listSessions } from "../../control/src/store.js"
import { createControl } from "../../control/src/protocol.js"
import { controlPaths, request, startControlServer } from "../../control/src/socket.js"
import { companyResolver, createDiscovery, createMirror, detectTool, foundLine, mirrorSessionId, parseRef, readSession, toolRoots, watchMirror } from "../src/index.js"
import { transfer } from "../src/cli.js"
import { GH_TOKEN, OPENAI_KEY, sessionHome } from "./fixtures.js"
import { COPILOT_ID, copilotSession } from "./more-tools-fixtures.js"
import { tempDir } from "../../../test/temp.js"

const tmp = () => tempDir("more-tools-")
// A Unix socket's path is at most 107 bytes.
const shortTmp = () => tempDir("gs-", os.tmpdir().length < 40 ? os.tmpdir() : "/tmp")

// Every file discovery opens while `run` runs.
function opened(run) {
  const files = []
  const { openSync, readFileSync } = fs
  fs.openSync = (file, ...rest) => (files.push(String(file)), openSync(file, ...rest))
  fs.readFileSync = (file, ...rest) => (files.push(String(file)), readFileSync(file, ...rest))
  try {
    return { result: run(), files }
  } finally {
    fs.openSync = openSync
    fs.readFileSync = readFileSync
  }
}

test("discovery lists Copilot CLI sessions with folder, last activity and a masked first line", () => {
  const home = tmp()
  sessionHome(home, { claude: 1, codex: 0 })
  copilotSession(path.join(home, ".copilot"), { first: `deploy with ${OPENAI_KEY}` })
  const listed = createDiscovery({ env: {}, home }).list()
  assert.deepEqual(listed.counts, { "claude-code": 1, codex: 0, "copilot-cli": 1 })
  const copilot = listed.sessions.find((row) => row.tool === "copilot-cli")
  assert.deepEqual([copilot.ref, copilot.folder, copilot.first, copilot.updated], [`copilot-cli:${COPILOT_ID}`, "/work/api", "deploy with [secret]", "2026-12-06T18:00:00.000Z"])
  assert.deepEqual(parseRef(copilot.ref), { tool: "copilot-cli", id: COPILOT_ID })
  assert.equal(parseRef("copilot-cli:not-a-uuid"), null)
  assert.equal(parseRef("copilot-cli:../../config.json"), null)
  assert.equal(foundLine(createDiscovery({ env: {}, home }).counts()), "Found 1 Claude Code session and 1 Copilot CLI session (and 1 subagent transcript under them) on this computer; ghost lists them with its own and keeps them current while it runs.")
  assert.equal(createDiscovery({ env: {}, home }).find(`copilot-cli:${COPILOT_ID}`).folder, "/work/api")
})

test("discovery looks in COPILOT_HOME when set and never opens Copilot CLI's settings or sign-ins", () => {
  const home = tmp()
  const elsewhere = tmp()
  const env = { COPILOT_HOME: path.join(elsewhere, "copilot") }
  copilotSession(env.COPILOT_HOME)
  assert.equal(toolRoots(env, home)["copilot-cli"], path.join(elsewhere, "copilot", "session-state"))
  assert.equal(createDiscovery({ env: {}, home }).list().total, 0)
  const { result, files } = opened(() => createDiscovery({ env, home }).list())
  assert.equal(result.total, 1)
  assert.ok(files.length > 0)
  assert.ok(files.every((file) => file.endsWith(`${COPILOT_ID}/events.jsonl`)), files.join("\n"))
})

test("discovery never follows a link out of Copilot CLI's session folders", () => {
  const home = tmp()
  const outside = tmp()
  const copilotHome = path.join(home, ".copilot")
  copilotSession(copilotHome)
  // A sign-in file outside, shaped like a session so only the link check keeps it out.
  const secret = path.join(outside, "hosts.json")
  fs.writeFileSync(secret, `${JSON.stringify({ id: "e1", parentId: null, timestamp: "2026-12-06T18:00:00.000Z", type: "user.message", data: { content: "NEVER-READ" } })}\n`)
  const linkedFile = "3c1d0000-0000-4000-8000-0000000000aa"
  fs.mkdirSync(path.join(copilotHome, "session-state", linkedFile))
  fs.symlinkSync(secret, path.join(copilotHome, "session-state", linkedFile, "events.jsonl"))
  // A session folder that is itself a link to a folder outside.
  const linkedDir = "3c1d0000-0000-4000-8000-0000000000bb"
  fs.mkdirSync(path.join(outside, "dir"))
  fs.copyFileSync(secret, path.join(outside, "dir", "events.jsonl"))
  fs.symlinkSync(path.join(outside, "dir"), path.join(copilotHome, "session-state", linkedDir))
  const { result, files } = opened(() => createDiscovery({ env: {}, home }).list())
  assert.deepEqual(result.sessions.map((row) => row.ref), [`copilot-cli:${COPILOT_ID}`])
  assert.ok(!files.some((file) => file.includes(linkedFile) || file.includes(linkedDir) || file.startsWith(outside)), files.join("\n"))
  assert.ok(!JSON.stringify(result).includes("NEVER-READ"))
})

test("the Copilot CLI reader: the person's words, the answers, tool calls with their results; no subagent events or reasoning", () => {
  const home = tmp()
  const file = copilotSession(path.join(home, ".copilot"))
  assert.equal(detectTool(file), "copilot-cli")
  const history = readSession(file)
  assert.deepEqual(history.source, { tool: "copilot-cli", id: COPILOT_ID, cwd: "/work/api", version: "1.0.129", model: "gpt-6.2-sol", started: "2026-12-06T18:00:00.000Z" })
  assert.deepEqual(history.turns.map((turn) => [turn.role, turn.text, turn.tools.map((tool) => [tool.name, tool.ok, tool.output])]), [
    ["user", "Fix the flaky login test", []],
    ["assistant", "Running the test to see it fail.", [["bash", true, "1 failing: login waits 100ms"], ["edit", false, "error: file changed on disk"]]],
    ["assistant", `Fixed: the test now waits for the page. Your key ${OPENAI_KEY} was not needed.`, []],
  ])
  const text = JSON.stringify(history)
  assert.ok(!text.includes("SUBAGENT") && !text.includes("HIDDEN-REASONING"))
})

test("the mirror keeps a Copilot CLI session as a session of its own, scrubbed, and reads only what it grew", async () => {
  const home = tmp()
  const file = copilotSession(path.join(home, ".copilot"))
  const state = tmp()
  const eventsDir = path.join(state, "sessions")
  const log = createEventLog({ sinks: [jsonlSink(eventsDir)] })
  let clock = Date.parse("2026-12-07T00:00:00Z")
  const mirror = createMirror({ root: path.join(state, "mirrors"), discovery: createDiscovery({ env: {}, home }), companyOf: companyResolver({ env: {}, home }), log, eventsDir, now: () => (clock += 60_000) })
  assert.equal((await mirror.sync()).found, 1)
  const row = listSessions(eventsDir).find((entry) => entry.session === mirrorSessionId("copilot-cli", COPILOT_ID))
  assert.deepEqual([row.title, row.folder, row.mirror.from], ["Fix the flaky login test", "/work/api", "copilot-cli"])
  const kept = mirror.history(`copilot-cli:${COPILOT_ID}`)
  assert.equal(kept.total, 3)
  assert.ok(!JSON.stringify(kept).includes(OPENAI_KEY) && !JSON.stringify(kept).includes(GH_TOKEN), "scrubbed when kept")
  const at = "2026-12-06T19:00:00.000Z"
  fs.appendFileSync(file, `${JSON.stringify({ id: "ev-99", parentId: "ev-10", timestamp: at, type: "user.message", data: { content: "Thanks" } })}\n`)
  assert.equal((await mirror.sync()).grew, 1)
  const after = mirror.history(`copilot-cli:${COPILOT_ID}`)
  assert.equal(after.total, 4)
  assert.equal(after.turns.at(-1).text, "Thanks")
  await mirror.flush()
})

test("ghost ctl sessions.list, over the control socket, answers with the Copilot CLI session the mirror found", async () => {
  const home = tmp()
  copilotSession(path.join(home, ".copilot"))
  const runtime = shortTmp()
  const eventsDir = path.join(runtime, "events")
  const log = createEventLog({ sinks: [jsonlSink(eventsDir)] })
  const mirror = createMirror({ root: path.join(runtime, "mirrors"), discovery: createDiscovery({ env: {}, home }), companyOf: companyResolver({ env: {}, home }), log, eventsDir })
  await mirror.sync()
  const paths = controlPaths({ XDG_RUNTIME_DIR: runtime })
  const server = await startControlServer({ paths, control: createControl({ engine: {}, eventsDir, version: "t", mirror }) })
  try {
    const answer = await request(paths.control, "sessions.list")
    const rows = answer.result.sessions.filter((entry) => entry.mirror)
    assert.deepEqual(rows.map((entry) => [entry.mirror.from, entry.title, entry.folder]), [["copilot-cli", "Fix the flaky login test", "/work/api"]])
  } finally {
    await server.close()
    await mirror.flush()
  }
})

test("ghost import brings in a Copilot CLI session file, scrubbed, once", async () => {
  const home = tmp()
  const file = copilotSession(path.join(tmp(), "handoffs"))
  const stateHome = tmp()
  const lines = []
  const errors = []
  const started = []
  const env = { stateHome, cwd: home, home, company: "acme", log: (line) => lines.push(line), error: (line) => errors.push(line), startSession: async (params) => (started.push(params), { session: `ses_${started.length}` }) }
  assert.equal(await transfer("import", [file], env), 0, errors.join("\n"))
  assert.deepEqual(started.map((params) => params.title), ["Imported from Copilot CLI: Fix the flaky login test"])
  assert.equal(await transfer("import", [file, "--from", "copilot-cli"], env), 0, errors.join("\n"))
  assert.match(lines.at(-1), /already imported into ghost session ses_1/)
  assert.equal(started.length, 1)
  const dir = path.join(stateHome, "ghost-shift", "bundles", "acme")
  const saved = fs.readdirSync(dir).map((name) => fs.readFileSync(path.join(dir, name), "utf8")).join("\n")
  const sent = started.map((params) => params.text).join("\n")
  for (const text of [saved, sent]) assert.ok(!text.includes(OPENAI_KEY) && !text.includes(GH_TOKEN), "scrubbed")
  assert.match(sent, /1 failing: login waits 100ms/)
})

// The fixture against Copilot CLI's own types: copilot-sdk-session-events.json records, from
// @github/copilot-sdk 1.0.34's generated session-events.d.ts, each field of the events the reader uses and
// whether it is required. Every fixture event must carry the required fields and nothing the types do not
// declare, so the stand-in is never more generous than what Copilot CLI writes.
const SDK = JSON.parse(fs.readFileSync(new URL("./copilot-sdk-session-events.json", import.meta.url), "utf8"))
const NESTED = { context: "WorkingDirectoryContext", toolRequests: "AssistantMessageToolRequest", result: "ToolExecutionCompleteResult", error: "ToolExecutionCompleteError" }

function shapeProblems(event) {
  const problems = []
  const fields = (where, value, declared) => {
    for (const [name, required] of Object.entries(declared)) if (required && !(name in value)) problems.push(`${where} lacks ${name}`)
    for (const name of Object.keys(value)) if (!(name in declared)) problems.push(`${where} has ${name}, which the types do not declare`)
  }
  const spec = SDK.events[event.type]
  if (!spec) return [`${event.type} is not an event type the reader uses`]
  const { type, data, ...envelope } = event
  fields(event.type, envelope, spec.envelope)
  if (!data || typeof data !== "object") return [...problems, `${event.type} has no data`]
  fields(`${event.type} data`, data, spec.data)
  for (const [name, iface] of Object.entries(NESTED)) {
    if (!(name in data) || !(name in spec.data)) continue
    for (const value of Array.isArray(data[name]) ? data[name] : [data[name]]) fields(`${event.type} data.${name}`, value, SDK.nested[iface])
  }
  return problems
}

test("the Copilot CLI fixture holds to @github/copilot-sdk's own event types, and the check refuses what they refuse", () => {
  assert.equal(SDK._source.version, "1.0.34")
  const home = tmp()
  const file = copilotSession(path.join(home, ".copilot"))
  const events = fs.readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line))
  assert.ok(events.length > 5)
  for (const event of events) assert.deepEqual(shapeProblems(event), [], JSON.stringify(event))
  // Envelope fields the types make required: id, parentId and timestamp.
  assert.deepEqual(Object.entries(SDK.events["user.message"].envelope).filter(([, required]) => required).map(([name]) => name).sort(), ["id", "parentId", "timestamp"])
  const start = events.find((event) => event.type === "session.start")
  const call = events.find((event) => event.type === "tool.execution_complete")
  const answer = events.find((event) => event.type === "assistant.message" && event.data.toolRequests)
  const without = (object, key) => Object.fromEntries(Object.entries(object).filter(([name]) => name !== key))
  assert.deepEqual(shapeProblems({ ...start, data: without(start.data, "sessionId") }), ["session.start data lacks sessionId"])
  assert.deepEqual(shapeProblems(without(call, "parentId")), ["tool.execution_complete lacks parentId"])
  assert.deepEqual(shapeProblems({ ...call, data: without(call.data, "toolCallId") }), ["tool.execution_complete data lacks toolCallId"])
  assert.deepEqual(shapeProblems({ ...call, data: { ...call.data, output: "x" } }), ["tool.execution_complete data has output, which the types do not declare"])
  assert.deepEqual(shapeProblems({ ...answer, data: { ...answer.data, toolRequests: [{ id: "c", name: "bash" }] } }), ["assistant.message data.toolRequests lacks toolCallId", "assistant.message data.toolRequests has id, which the types do not declare"])
  assert.deepEqual(shapeProblems({ ...start, data: { ...start.data, context: { dir: "/work" } } }), ["session.start data.context lacks cwd", "session.start data.context has dir, which the types do not declare"])
})

// Review round 2: a linked session-state folder, a subagent's model change, and a session file discovery
// cannot look at.

test("discovery and the watcher refuse a session-state folder that is itself a link", async () => {
  const home = tmp()
  const outside = tmp()
  // A real session, but in a folder outside, reached only through a linked session-state.
  copilotSession(path.join(outside, "elsewhere"))
  fs.mkdirSync(path.join(home, ".copilot"))
  fs.symlinkSync(path.join(outside, "elsewhere", "session-state"), path.join(home, ".copilot", "session-state"))
  const { result, files } = opened(() => createDiscovery({ env: {}, home }).list())
  assert.deepEqual(result.sessions, [])
  assert.equal(result.tallies["copilot-cli"].skipped.linked, 1, "counted, not silently empty")
  assert.ok(!files.some((file) => file.startsWith(outside)), files.join("\n"))
  const state = tmp()
  const eventsDir = path.join(state, "sessions")
  const log = createEventLog({ sinks: [jsonlSink(eventsDir)] })
  const mirror = createMirror({ root: path.join(state, "mirrors"), discovery: createDiscovery({ env: {}, home }), companyOf: companyResolver({ env: {}, home }), log, eventsDir })
  const roots = createDiscovery({ env: {}, home }).roots()
  const watch = watchMirror(mirror, { roots, intervalMs: 60_000, debounceMs: 50 })
  try {
    await watch.first
    assert.ok(!watch.watching().some((dir) => dir === roots["copilot-cli"] || dir.startsWith(`${roots["copilot-cli"]}${path.sep}`)), watch.watching().join("\n"))
  } finally {
    await watch.stop()
  }
})

test("a subagent's model change does not become the session's model", () => {
  const home = tmp()
  const file = copilotSession(path.join(home, ".copilot"))
  const at = "2026-12-06T18:05:00.000Z"
  fs.appendFileSync(file, `${JSON.stringify({ id: "ev-90", parentId: "ev-10", timestamp: at, type: "session.model_change", agentId: "agent-1", data: { newModel: "SUBAGENT-MODEL", previousModel: "claude-sonnet-5-5" } })}\n`)
  assert.equal(readSession(file).source.model, "gpt-6.2-sol")
})

test("a session file discovery cannot look at is counted as unreadable, not dropped as missing", () => {
  const home = tmp()
  copilotSession(path.join(home, ".copilot"))
  const second = "3c1d0000-0000-4000-8000-0000000000cc"
  copilotSession(path.join(home, ".copilot"), { id: second })
  const blocked = path.join(home, ".copilot", "session-state", second, "events.jsonl")
  const { lstatSync } = fs
  fs.lstatSync = (file, ...rest) => {
    if (String(file) === blocked) throw Object.assign(new Error(`EIO: i/o error, lstat '${file}'`), { code: "EIO" })
    return lstatSync(file, ...rest)
  }
  let listed
  try {
    listed = createDiscovery({ env: {}, home }).list()
  } finally {
    fs.lstatSync = lstatSync
  }
  assert.deepEqual(listed.sessions.map((row) => row.id), [COPILOT_ID])
  assert.equal(listed.tallies["copilot-cli"].skipped.unreadable, 1)
  // A session folder with no events.jsonl yet is not an error.
  fs.mkdirSync(path.join(home, ".copilot", "session-state", "3c1d0000-0000-4000-8000-0000000000dd"))
  assert.equal(createDiscovery({ env: {}, home }).list().tallies["copilot-cli"].skipped.unreadable ?? 0, 0)
})
