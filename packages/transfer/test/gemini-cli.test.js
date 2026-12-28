import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { createOpenCodeEngine } from "../../../adapters/opencode/lib/engine.js"
import { tempDir } from "../../../test/temp.js"
import { createEventLog, jsonlSink } from "../../session/src/index.js"
import { createControl } from "../../control/src/protocol.js"
import { controlPaths, request, startControlServer } from "../../control/src/socket.js"
import { createDiscovery, createMirror, readSession } from "../src/index.js"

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

test("ghost import detects a Gemini CLI snapshot and starts a ghost session in ASK mode", async (t) => {
  const { file, home } = fixture("json", JSON.stringify({ ...header, messages: initial }, null, 2))
  const project = fs.realpathSync(home)
  const untrusted = path.join(project, "untrusted")
  fs.mkdirSync(untrusted)
  fs.writeFileSync(path.join(untrusted, "opencode.json"), JSON.stringify({ plugins: ["./local-plugin.js"] }))
  const previous = { GHOST_PROJECT_ROOT: process.env.GHOST_PROJECT_ROOT, XDG_STATE_HOME: process.env.XDG_STATE_HOME }
  Object.assign(process.env, { GHOST_PROJECT_ROOT: project, XDG_STATE_HOME: home })
  t.after(() => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  })

  const created = []
  const prompts = []
  const engine = createOpenCodeEngine({
    hub: {
      provider: "sample",
      live: () => new Map([["lead", { model: "sample-model" }]]),
      translator: { rules: new Map(), expectMessage() {} },
      // Record the host calls after the real control and engine checks.
      ctx: () => ({
        session: {
          async create(spec) {
            created.push(spec)
            return { id: "ses_sample" }
          },
          async synthetic(spec) {
            prompts.push(spec)
          },
        },
      }),
    },
  })
  const paths = controlPaths({ XDG_RUNTIME_DIR: home })
  const eventsDir = path.join(home, "events")
  const server = await startControlServer({ paths, control: createControl({ engine, eventsDir, version: "test" }) })
  t.after(() => server.close())

  const ghost = fileURLToPath(new URL("../../../bin/ghost.mjs", import.meta.url))
  const env = {
    HOME: home, XDG_RUNTIME_DIR: home, XDG_STATE_HOME: home,
    XDG_CONFIG_HOME: path.join(home, "config"), XDG_DATA_HOME: path.join(home, "data"),
  }
  const runImport = (...args) => promisify(execFile)(process.execPath, [ghost, "import", file, "--company", "sample", ...args], { cwd: project, env })

  await assert.rejects(runImport("--folder", path.join(project, "missing")), { code: 1, stderr: /no folder / })
  await assert.rejects(runImport("--folder", untrusted), { code: 1, stderr: /has settings of its own that nobody has allowed/ })
  assert.equal(created.length, 0)
  await runImport()
  await runImport("--from", "gemini-cli")
  assert.equal(created.length, 1)
  assert.equal(created[0].location.directory, project)
  assert.equal(created[0].metadata.ghostShift.job, "lead")
  assert.equal(created[0].metadata.ghostShift.mode, "ask")
  assert.equal(created[0].title, "Imported from Gemini CLI: Review the changes")
  assert.equal(prompts.length, 1)
  assert.match(prompts[0].text, /Original answer/)
  assert.deepEqual(prompts[0].metadata.ghostShift.from, { kind: "session", name: "Gemini CLI" }, "its history is that tool's words, not the person's")
  assert.doesNotMatch(prompts[0].text, /Private reasoning|Unpublished deliberation/)
  assert.equal(readSession(file).source.id, id)
})
