import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { tempDir } from "../../../test/temp.js"
import { createEventLog, jsonlSink } from "../../session/src/index.js"
import { createControl } from "../../control/src/protocol.js"
import { controlPaths, request, startControlServer } from "../../control/src/socket.js"
import { createDiscovery, createMirror, readSession } from "../src/index.js"
import { transfer } from "../src/cli.js"

// Synthetic files follow @google/gemini-cli-core 0.74.1, inspected 2026-12-20.
// dist/src/services/chatRecordingTypes.d.ts defines snapshots and log records.
// dist/src/services/chatRecordingService.js:221 drops the target and its suffix,
// and :661-681 names the files with a short ID while the header holds the full ID.
// https://www.npmjs.com/package/@google/gemini-cli-core/v/0.74.1
const id = "aabbccdd-0102-4030-8040-998877665544"
const at = "2026-12-18T15:00:00.000Z"
const header = { sessionId: id, projectHash: "project", startTime: at, lastUpdated: at, kind: "main" }
const message = (id, type, content) => ({ id, type, timestamp: at, content })
const initial = [
  message("one", "user", [{ text: "Review the changes" }]),
  { ...message("two", "gemini", "Original answer"), model: "gemini-example", thoughts: [{ subject: "Private reasoning", description: "Unpublished deliberation", timestamp: at }] },
  message("three", "user", "Abandoned prompt"),
]
const logs = (...records) => records.map((record) => JSON.stringify(record)).join("\n") + "\n"

function fixture(ext, data) {
  const home = tempDir("g142-", "/tmp")
  const chats = path.join(home, ".gemini", "tmp", "sample-project", "chats")
  fs.mkdirSync(chats, { recursive: true })
  const file = path.join(chats, `session-2026-12-18T15-00-aabbccdd.${ext}`)
  fs.writeFileSync(file, data)
  const eventsDir = path.join(home, "events")
  const log = createEventLog({ sinks: [jsonlSink(eventsDir)] })
  const mirror = createMirror({ root: path.join(home, "mirrors"), discovery: createDiscovery({ env: {}, home }), log, eventsDir })
  return { home, file, mirror }
}

test("sessions.list reports a Gemini CLI mirror under its full session ID", async () => {
  const { home, mirror, file } = fixture("jsonl", logs(header, ...initial))
  fs.writeFileSync(path.join(path.dirname(file), "unrelated.json"), JSON.stringify({ ...header, messages: initial }))
  const broken = path.join(path.dirname(file), "session-2026-12-18T15-01-aabbccdd.jsonl")
  fs.writeFileSync(broken, logs({ sessionId: id }, ...initial))
  await mirror.sync()
  const paths = controlPaths({ XDG_RUNTIME_DIR: home })
  const eventsDir = path.join(home, "events")
  const server = await startControlServer({ paths, control: createControl({ engine: {}, eventsDir, version: "test", mirror }) })
  try {
    const { result } = await request(paths.control, "sessions.list")
    assert.deepEqual(result.sessions.map((row) => [row.mirror.from, row.mirror.ref, row.title]),
      [["gemini-cli", `gemini-cli:${id}`, "Review the changes"]])
  } finally {
    await server.close()
  }
})

test("a Gemini CLI log rewind and patches replace the cached history", async () => {
  const { file, mirror } = fixture("jsonl", logs(header, ...initial))
  const ref = `gemini-cli:${id}`
  await mirror.sync()
  assert.equal(mirror.history(ref)?.turns.at(-1)?.text, "Abandoned prompt")
  fs.appendFileSync(file, logs(
    { $rewindTo: "three" },
    { $patch: { updates: [{ id: "two", content: [{ text: "Revised answer" }] }] } },
    message("four", "user", "Continue here"),
    { $set: { lastUpdated: "2026-12-18T15:05:00.000Z" } },
  ))
  await mirror.sync()
  assert.deepEqual(mirror.history(ref).turns.map((turn) => turn.text), ["Review the changes", "Revised answer", "Continue here"])
})

test("a Gemini CLI snapshot rewind in place drops the old answer and rewound prompt", async () => {
  const snapshot = (messages) => JSON.stringify({ ...header, messages }, null, 2)
  const { file, mirror } = fixture("json", snapshot(initial))
  const ref = `gemini-cli:${id}`
  await mirror.sync()
  assert.equal(mirror.history(ref)?.turns.length, 3)
  const before = fs.statSync(file)
  fs.writeFileSync(file, snapshot([initial[0], message("two", "gemini", "A longer replacement answer after the user backed up in the conversation")]).padEnd(before.size))
  fs.utimesSync(file, before.atime, before.mtime)
  await mirror.sync()
  assert.deepEqual(mirror.history(ref).turns.map((turn) => turn.text), ["Review the changes", "A longer replacement answer after the user backed up in the conversation"])
})

test("ghost import detects a Gemini CLI snapshot and starts a ghost session in ASK mode", async () => {
  const { file, home } = fixture("json", JSON.stringify({ ...header, messages: initial }, null, 2))
  const started = []
  const env = {
    stateHome: home, cwd: home, home, company: "sample", log() {}, error: assert.fail,
    // The CLI injects this boundary. The production session.start checks folder, job and mode
    // before sending the request to its engine (packages/control/src/protocol.js:199).
    async startSession(params) {
      assert.ok(fs.statSync(params.folder).isDirectory())
      assert.equal(params.job, "lead")
      assert.equal(params.mode, "ask")
      started.push(params)
      return { session: "ses_sample" }
    },
  }
  assert.equal(await transfer("import", [file], env), 0)
  assert.equal(await transfer("import", [file, "--from", "gemini-cli"], env), 0)
  assert.equal(started.length, 1)
  assert.equal(started[0].title, "Imported from Gemini CLI: Review the changes")
  assert.match(started[0].text, /Original answer/)
  assert.doesNotMatch(started[0].text, /Private reasoning|Unpublished deliberation/)
  assert.equal(readSession(file).source.id, id)
})
