// `npm test` fails when a test leaves something in the temp folder, and tempDir() leaves nothing.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, it } from "node:test"
import { tempDir } from "./temp.js"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")

// Runs one small test file through scripts/test.mjs, in a temp root of its own.
function suite(body, args = []) {
  const root = tempDir("tg-")
  const file = path.join(root, "one.test.mjs")
  fs.writeFileSync(file, `import fs from "node:fs"\nimport os from "node:os"\nimport path from "node:path"\nimport { test } from "node:test"\nimport { tempDir } from ${JSON.stringify(path.join(ROOT, "test", "temp.js"))}\n${body}\n`)
  const temp = path.join(root, "t")
  fs.mkdirSync(temp)
  // Whoever runs it, should the runner not give the tests a home of their own: a folder of this test's, never the real one.
  const somebody = path.join(root, "somebody")
  fs.mkdirSync(somebody)
  const env = { ...process.env, TMPDIR: temp, HOME: somebody, USERPROFILE: somebody, XDG_CONFIG_HOME: path.join(somebody, ".config"), XDG_DATA_HOME: path.join(somebody, ".local", "share"), XDG_STATE_HOME: path.join(somebody, ".local", "state") }
  // Set by the runner this test is in; with it, node would not run another one.
  delete env.NODE_TEST_CONTEXT
  const result = spawnSync(process.execPath, [path.join(ROOT, "scripts", "test.mjs"), ...args, file], { env, cwd: ROOT, encoding: "utf8", timeout: 60_000 })
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, left: fs.readdirSync(temp), theirs: fs.readdirSync(somebody) }
}

describe("npm test's temp folder", () => {
  it("passes a test that leaves nothing, and tempDir() folders are gone after it", () => {
    const run = suite(`test("ok", () => fs.writeFileSync(path.join(tempDir("kept-"), "a.txt"), "a"))`)
    assert.equal(run.status, 0, run.stdout + run.stderr)
    assert.match(run.stdout, /pass 1/)
    assert.deepEqual(run.left, [])
  })

  it("fails a passing test that leaves a folder, names it, and removes it", () => {
    const run = suite(`test("leaks", () => fs.writeFileSync(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "leaky-")), "a.txt"), "a"))`)
    assert.equal(run.status, 1)
    assert.match(run.stdout, /pass 1/)
    assert.match(run.stderr, /left 1 thing in their temp folder:\n {2}leaky-\w{6} \(a\.txt\)/)
    assert.deepEqual(run.left, [], "nothing stays, leak or not")
  })

  it("gives the tests a home of their own, and names what one wrote there", () => {
    const run = suite(`test("forgets its folder", () => fs.writeFileSync(path.join(os.homedir(), "settings.json"), process.env.XDG_CONFIG_HOME))`)
    assert.equal(run.status, 1)
    assert.match(run.stderr, /left 1 thing in their temp folder:\n {2}home \(settings\.json\)/)
    assert.deepEqual([run.left, run.theirs], [[], []], "nothing stays, and nothing reached the home of whoever runs it")
  })

  it("keeps node's own failure, cleans up after a failing test, and passes node its arguments", () => {
    const failing = suite(`test("bad", () => { tempDir("bad-"); throw new Error("no") })`)
    assert.equal(failing.status, 1)
    assert.doesNotMatch(failing.stderr, /temp folder/)
    const picked = suite(`test("one", () => {})\ntest("two", () => { throw new Error("not asked for") })`, ["--test-name-pattern=one"])
    assert.equal(picked.status, 0, picked.stdout)
  })
})
