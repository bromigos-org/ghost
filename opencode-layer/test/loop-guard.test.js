import assert from "node:assert/strict"
import { test } from "node:test"
import plugin from "../server.js"
import { inputKey } from "../lib/loop-guard.js"
import { resolveOptions } from "../lib/options.js"
import { MARK } from "../lib/util.js"
import { fakeHost, tempDir, textOf, ToolError } from "./fake-host.js"

async function rig(options = {}) {
  const notices = []
  const host = fakeHost({ directory: tempDir(), options })
  const write = process.stderr.write
  process.stderr.write = (text) => (String(text).startsWith("opencode-layer:") ? notices.push(String(text).trim()) : write.call(process.stderr, text))
  try {
    await plugin.setup(host.ctx)
  } finally {
    process.stderr.write = write
  }
  const quiet = async (fn) => {
    process.stderr.write = (text) => (String(text).startsWith("opencode-layer:") ? notices.push(String(text).trim()) : write.call(process.stderr, text))
    try {
      return await fn()
    } finally {
      process.stderr.write = write
    }
  }
  const shell = (command = "npm test") => quiet(() => host.call("shell", { command }, () => ({ output: "ok", content: "ok" })))
  return { host, notices, shell, quiet }
}

test("by default the first confirmed loop ends the run: the third same call is refused, later calls too, and the session is interrupted", async () => {
  const { host, notices, shell } = await rig()
  assert.equal((await shell()).status, "completed")
  assert.equal((await shell()).status, "completed")
  const third = await shell()
  assert.equal(third.status, "rejected")
  assert.match(third.error.message, /^\[opencode-layer\] This run is stopped: it made the same shell call with the same input 3 times in a row/)
  assert.deepEqual(host.interrupted, ["ses_1"])
  const other = await shell("ls")
  assert.equal(other.status, "rejected", "nothing more runs in a stopped session")
  assert.deepEqual(notices, ["opencode-layer: loop guard (stop_first) stopped the run: it made the same shell call with the same input 3 times in a row."])
  // A run it stopped is not started again by the todo reminder.
  assert.equal(await host.idle(), false)
  // Another session is not touched.
  assert.equal((await host.call("shell", { command: "npm test" }, () => ({ content: "ok" }), { sessionID: "ses_2" })).status, "completed")
})

test("the same failure three times in a row stops the run, with the reason before the error", async () => {
  const { host, quiet } = await rig()
  // Different input each time, so it is the failure that repeats, not the call.
  const failing = (file) => quiet(() => host.call("read", { path: file }, () => { throw new ToolError({ message: "ENOENT: no such file" }) }))
  await failing("a.js")
  await failing("b.js")
  const last = await failing("c.js")
  assert.equal(last.status, "error")
  assert.match(last.error.message, new RegExp(`^\\${MARK} This run is stopped: it hit the same read failure 3 times in a row[\\s\\S]*ENOENT: no such file$`))
  assert.deepEqual(host.interrupted, ["ses_1"])
})

test("different input is not a loop; key order does not make a call different", async () => {
  const { host, shell } = await rig()
  for (const command of ["a", "b", "c", "a", "b"]) assert.equal((await shell(command)).status, "completed")
  assert.deepEqual(host.interrupted, [])
  assert.equal(inputKey({ b: 1, a: [{ d: 2, c: 3 }] }), inputKey({ a: [{ c: 3, d: 2 }], b: 1 }))
})

test("redirect mode: the first loop gets the note and runs, the next one ends the run; off and false leave loops alone", async () => {
  const r = await rig({ loopGuard: { mode: "redirect" } })
  await r.shell()
  await r.shell()
  const third = await r.shell()
  assert.equal(third.status, "completed")
  assert.match(textOf(third.result), /\[opencode-layer\] ghost: you have made the same shell call with the same input 3 times in a row/)
  for (let i = 0; i < 2; i++) assert.equal((await r.shell()).status, "completed")
  assert.equal((await r.shell()).status, "rejected")
  assert.deepEqual(r.host.interrupted, ["ses_1"])
  for (const options of [{ loopGuard: { mode: "off" } }, { loopGuard: false }]) {
    const quiet = await rig(options)
    for (let i = 0; i < 7; i++) assert.equal((await quiet.shell()).status, "completed")
    assert.deepEqual(quiet.host.interrupted, [])
  }
  assert.equal(resolveOptions({}).loopGuard.mode, "stop_first")
  assert.equal(resolveOptions({ loopGuard: { mode: "sometimes" } }).loopGuard.mode, "stop_first", "an unknown mode is the default")
  assert.equal(resolveOptions({ loopGuard: { mode: "off" } }).loopGuard.enabled, false)
})

test("five runs in a row with no tool use end the run; a tool call in between resets the count", async () => {
  const { host, shell, quiet } = await rig()
  for (let i = 0; i < 4; i++) await quiet(() => host.idle())
  await shell("ls")
  // The run that used the tool ends first; five more with none are the loop.
  for (let i = 0; i < 5; i++) await quiet(() => host.idle())
  assert.deepEqual(host.interrupted, [])
  await quiet(() => host.idle())
  assert.deepEqual(host.interrupted, ["ses_1"])
  assert.equal((await shell("ls")).status, "rejected")
})
