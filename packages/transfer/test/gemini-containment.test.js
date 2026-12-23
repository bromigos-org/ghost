// Gemini CLI sessions, older JSON snapshots and newer JSONL logs, listed and imported; and discovery that keeps
// inside the session folders it is configured to read (no link followed, no .project_root opened). The same for
// a linked .copilot folder. Synthetic homes only, in Gemini CLI's own shape: gemini-cli.test.js says where it is
// from (@google/gemini-cli-core 0.74.1's chatRecordingTypes and chatRecordingService).
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { createEventLog, jsonlSink } from "../../session/src/index.js"
import { createControl } from "../../control/src/protocol.js"
import { controlPaths, request, startControlServer } from "../../control/src/socket.js"
import { createDiscovery, createMirror, toolRoots, watchMirror } from "../src/index.js"
import { transfer } from "../src/cli.js"
import { GH_TOKEN, OPENAI_KEY } from "./fixtures.js"
import { COPILOT_ID, copilotSession } from "./more-tools-fixtures.js"
import { tempDir } from "../../../test/temp.js"

// A Unix socket's path is at most 107 bytes.
const tmp = () => tempDir("g137-", "/tmp")
const at = "2026-12-18T15:00:00.000Z"
const LEGACY = "11223344-5566-4778-8899-aabbccddeeff"
const CURRENT = "aabbccdd-0102-4030-8040-998877665544"
const header = (sessionId) => ({ sessionId, projectHash: "project", startTime: at, lastUpdated: at, kind: "main" })
const message = (id, type, content) => ({ id, type, timestamp: at, content })
const turns = (first) => [
  message("one", "user", [{ text: `${first} with ${OPENAI_KEY}` }]),
  message("two", "gemini", `Done; the token ${GH_TOKEN} was not used`),
]
const legacyText = JSON.stringify({ ...header(LEGACY), messages: turns("Review the legacy snapshot") }, null, 2)
const currentText = [header(CURRENT), ...turns("Review the current log")].map((record) => JSON.stringify(record)).join("\n") + "\n"

// A Gemini CLI home under `home`: one project holding a legacy snapshot and a current log, and the
// .project_root file Gemini CLI writes beside its chats.
function geminiHome(home) {
  const project = path.join(home, ".gemini", "tmp", "sample-project")
  const chats = path.join(project, "chats")
  fs.mkdirSync(chats, { recursive: true })
  fs.writeFileSync(path.join(project, ".project_root"), "/work/sample\n")
  const legacy = path.join(chats, "session-2026-12-18T15-00-11223344.json")
  const current = path.join(chats, "session-2026-12-18T15-05-aabbccdd.jsonl")
  fs.writeFileSync(legacy, legacyText)
  fs.writeFileSync(current, currentText)
  return { project, chats, legacy, current }
}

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

test("sessions.list lists a legacy Gemini CLI snapshot next to a current log, and ghost import imports both scrubbed", async () => {
  const home = tmp()
  const { legacy, current } = geminiHome(home)
  const eventsDir = path.join(home, "events")
  const mirror = createMirror({ root: path.join(home, "mirrors"), discovery: createDiscovery({ env: {}, home }), log: createEventLog({ sinks: [jsonlSink(eventsDir)] }), eventsDir })
  await mirror.sync()
  const paths = controlPaths({ XDG_RUNTIME_DIR: home })
  const server = await startControlServer({ paths, control: createControl({ engine: {}, eventsDir, version: "test", mirror }) })
  try {
    const { result } = await request(paths.control, "sessions.list")
    const rows = result.sessions.map((row) => [row.mirror.ref, row.title]).sort()
    assert.equal(rows.length, 2, JSON.stringify(rows))
    assert.deepEqual(rows.map(([ref]) => ref), [`gemini-cli:${LEGACY}`, `gemini-cli:${CURRENT}`])
    assert.match(rows[0][1], /^Review the legacy snapshot/)
    assert.match(rows[1][1], /^Review the current log/)
    for (const [, title] of rows) assert.ok(!title.includes(OPENAI_KEY), "the listed first line is masked")
  } finally {
    await server.close()
    await mirror.flush()
  }

  const stateHome = tmp()
  const lines = []
  const errors = []
  const started = []
  const env = { stateHome, cwd: home, home, company: "acme", log: (line) => lines.push(line), error: (line) => errors.push(line), startSession: async (params) => (started.push(params), { session: `ses_${started.length}` }) }
  assert.equal(await transfer("import", [legacy], env), 0, errors.join("\n"))
  assert.equal(await transfer("import", [current], env), 0, errors.join("\n"))
  assert.match(started[0].title, /^Imported from Gemini CLI: Review the legacy snapshot/)
  assert.match(started[1].title, /^Imported from Gemini CLI: Review the current log/)
  const dir = path.join(stateHome, "ghost-shift", "bundles", "acme")
  const saved = fs.readdirSync(dir).map((name) => fs.readFileSync(path.join(dir, name), "utf8")).join("\n")
  const sent = started.map((params) => params.text).join("\n")
  for (const text of [saved, sent]) assert.ok(!text.includes(OPENAI_KEY) && !text.includes(GH_TOKEN), "scrubbed")
})

test("discovery never opens a Gemini CLI project's .project_root", () => {
  const home = tmp()
  const { project } = geminiHome(home)
  const { result, files } = opened(() => createDiscovery({ env: {}, home }).list())
  assert.equal(result.sessions.length, 2)
  assert.ok(!files.some((file) => path.basename(file) === ".project_root"), files.join("\n"))
  assert.ok(files.every((file) => file.startsWith(path.join(project, "chats") + path.sep)), files.join("\n"))
})

test("Gemini CLI discovery never follows a linked tmp, project, chats folder or chat file", () => {
  const elsewhere = tmp()
  const outside = geminiHome(elsewhere)
  const home = tmp()
  const tmpDir = path.join(home, ".gemini", "tmp")
  fs.mkdirSync(path.join(tmpDir, "own", "chats"), { recursive: true })
  fs.symlinkSync(outside.project, path.join(tmpDir, "linked-project"))
  fs.mkdirSync(path.join(tmpDir, "other"))
  fs.symlinkSync(outside.chats, path.join(tmpDir, "other", "chats"))
  fs.symlinkSync(outside.legacy, path.join(tmpDir, "own", "chats", path.basename(outside.legacy)))
  fs.symlinkSync(outside.current, path.join(tmpDir, "own", "chats", path.basename(outside.current)))
  const listed = createDiscovery({ env: {}, home }).list()
  assert.deepEqual(listed.sessions, [])
  assert.equal(listed.tallies["gemini-cli"].skipped.linked, 4)

  const linkedTmp = tmp()
  fs.mkdirSync(path.join(linkedTmp, ".gemini"))
  fs.symlinkSync(path.join(elsewhere, ".gemini", "tmp"), path.join(linkedTmp, ".gemini", "tmp"))
  const viaTmp = createDiscovery({ env: {}, home: linkedTmp }).list()
  assert.deepEqual(viaTmp.sessions, [])
  assert.equal(viaTmp.tallies["gemini-cli"].skipped.linked, 1)
})

// Discovery and the watcher, for a home whose `dot` folder is a link to the same folder in `elsewhere`.
async function linkedHolder(dot, tool, env = {}) {
  const elsewhere = tmp()
  if (dot === ".gemini") geminiHome(elsewhere)
  else copilotSession(path.join(elsewhere, dot))
  const home = tmp()
  fs.symlinkSync(path.join(elsewhere, dot), path.join(home, dot))
  const listed = createDiscovery({ env, home }).list()
  assert.deepEqual(listed.sessions, [])
  assert.equal(listed.tallies[tool].skipped.linked, 1)

  const state = tmp()
  const eventsDir = path.join(state, "sessions")
  const mirror = createMirror({ root: path.join(state, "mirrors"), discovery: createDiscovery({ env, home }), log: createEventLog({ sinks: [jsonlSink(eventsDir)] }), eventsDir })
  const watch = watchMirror(mirror, { roots: toolRoots(env, home), intervalMs: 60_000, debounceMs: 50 })
  try {
    await watch.first
    const linkedPaths = [path.join(home, dot), path.join(elsewhere, dot)]
    assert.ok(!watch.watching().some((dir) => linkedPaths.some((top) => dir === top || dir.startsWith(`${top}${path.sep}`))), watch.watching().join("\n"))
  } finally {
    await watch.stop()
    await mirror.flush()
  }
}

test("a linked .gemini folder is neither scanned nor watched", () => linkedHolder(".gemini", "gemini-cli"))

test("a linked .copilot folder is neither scanned nor watched", () => linkedHolder(".copilot", "copilot-cli"))

test("the Copilot CLI fixture still lists when its .copilot folder is a real folder", () => {
  const home = tmp()
  copilotSession(path.join(home, ".copilot"))
  assert.deepEqual(createDiscovery({ env: {}, home }).list().sessions.map((row) => row.id), [COPILOT_ID])
})
