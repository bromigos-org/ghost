import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { recordingFor } from "../recording.mjs"

function fixtures(...versions) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "recording-"))
  for (const version of versions) fs.writeFileSync(path.join(dir, `opencode-${version}-epilogue.json`), "{}\n")
  return dir
}

test("a version with its own recording is checked against it", (t) => {
  const dir = fixtures("2.4.5", "2.6.7")
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  assert.deepEqual(recordingFor(dir, "2.6.7", "2.4.5"), { file: path.join(dir, "opencode-2.6.7-epilogue.json"), version: "2.6.7" })
})

test("a version with no recording (the nightly, a new latest) is checked against the pin's", (t) => {
  const dir = fixtures("2.4.5")
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  assert.deepEqual(recordingFor(dir, "0.0.0-dev-1607", "2.4.5"), { file: path.join(dir, "opencode-2.4.5-epilogue.json"), version: "2.4.5" })
})

test("with no recording for the version nor the pin, it says so by name", (t) => {
  const dir = fixtures()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  assert.throws(() => recordingFor(dir, "2.6.7", "2.4.5"), /no recording of OpenCode's epilogue for 2\.6\.7 nor for the pin 2\.4\.5/)
})

test("in the repository, the nightly is held to the pinned OpenCode's own recording of every case", () => {
  const hosts = JSON.parse(fs.readFileSync(new URL("../hosts.json", import.meta.url), "utf8"))
  const dir = fileURLToPath(new URL("../../packages/brand/test/fixtures/", import.meta.url))
  // A nightly version, as `npm view @opencode/cli@dev version` names it, never has a recording of its own.
  const nightly = "0.0.0-dev-1607"
  assert.equal(fs.existsSync(path.join(dir, `opencode-${nightly}-epilogue.json`)), false)
  const against = recordingFor(dir, nightly, hosts.pin)
  assert.deepEqual(against, { file: path.join(dir, `opencode-${hosts.pin}-epilogue.json`), version: hosts.pin })
  // The file it names is a real recording of the pin: the cases contract/epilogue.mjs compares, each with OpenCode's exit line.
  const recording = JSON.parse(fs.readFileSync(against.file, "utf8"))
  assert.equal(recording.source.opencode, `opencode v${hosts.pin}`)
  for (const name of ["short", "long", "dash"]) assert.ok(recording[name].written.includes(`opencode -s ${recording[name].session}`), name)
  assert.ok(Array.isArray(recording.renderer.puts))
})
