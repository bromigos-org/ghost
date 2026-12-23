// Holding OpenCode's own exit lines back (packages/brand/src/epilogue.js epilogueOf, holdEpilogue), so that after a
// session only ghost's banner and `ghost -s <session>` / `ghost -c` are on the terminal. The epilogues below are
// OpenCode 2.4.5's own bytes, recorded from its unmodified binary by `node contract/epilogue.mjs --record` (the
// fixture's "source" says which package, its integrity, when and how); `node contract/epilogue.mjs` checks the real
// binary still writes exactly them, and that the hold takes them away there too.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { Writable } from "node:stream"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { afterExit, epilogueOf, epilogueRows, holdEpilogue, plainTitle, readNote } from "../src/epilogue.js"
import { tempDir } from "../../../test/temp.js"

const here = path.dirname(fileURLToPath(import.meta.url))
const FIXTURE = JSON.parse(fs.readFileSync(path.join(here, "fixtures", "opencode-2.4.5-epilogue.json"), "utf8"))
const SESSION = FIXTURE.short.session
// The long title as OpenCode printed it: 49 characters and "…" (the recording holds exactly this).
const LONG_SHOWN = `${FIXTURE.long.title.slice(0, 49)}…`

// A real Writable, gathering what reaches it.
function sink() {
  const seen = []
  const stream = new Writable({ write(chunk, _encoding, done) { seen.push(String(chunk)); done() } })
  return { stream, seen }
}

test("OpenCode 2.4.5's epilogue is recognised, with the session and the title it named, whatever the title holds", () => {
  assert.deepEqual(epilogueOf(FIXTURE.short.written), { session: SESSION, title: "Coordinator handoff" })
  // A title over 50 characters, cut by OpenCode with "…", and one with an em dash: the row counter refused both.
  assert.equal(FIXTURE.long.title.length > 50 && FIXTURE.long.written.includes(LONG_SHOWN), true)
  assert.deepEqual(epilogueOf(FIXTURE.long.written), { session: FIXTURE.long.session, title: LONG_SHOWN })
  assert.deepEqual(epilogueOf(FIXTURE.dash.written), { session: FIXTURE.dash.session, title: "Exit banner — ghost only" })
})

test("anything else written to the terminal is not an epilogue", () => {
  const plain = FIXTURE.short.written.replace(/\x1b\[[0-9;]*m/g, "")
  // A frame of the renderer moves the cursor, even one that shows the same words (a message quoting them).
  assert.equal(epilogueOf(`\x1b[1;1H${FIXTURE.short.written}`), null)
  assert.equal(epilogueOf(FIXTURE.short.written.replace("\n\n  ", "\n\x1b[2K\n  ")), null)
  // The words without the wordmark, or with more after them.
  assert.equal(epilogueOf(plain.split("\n").slice(5).join("\n")), null)
  assert.equal(epilogueOf(`  Continue  opencode -s ${SESSION}\n`), null)
  assert.equal(epilogueOf(`${FIXTURE.short.written}more of yours\n`), null)
  // A session id not of OpenCode's shape, a Buffer, or no newline at the end.
  assert.equal(epilogueOf(FIXTURE.short.written.replace(SESSION, "ses_x; rm -rf ~")), null)
  assert.equal(epilogueOf(Buffer.from(FIXTURE.short.written)), null)
  assert.equal(epilogueOf(FIXTURE.short.written.trimEnd()), null)
  assert.equal(epilogueOf("hello\n"), null)
})

test("the hold takes only the epilogue away; every other write reaches the stream as it was", async () => {
  const { stream, seen } = sink()
  const held = []
  assert.equal(holdEpilogue(stream, (found) => held.push(found)), true)
  assert.equal(holdEpilogue(stream, () => held.push("again")), false, "one hold per stream")
  const frame = "\x1b[1;1Hthe screen\x1b[0m"
  await new Promise((resolve) => stream.write(frame, resolve))
  let called = false
  assert.equal(stream.write(FIXTURE.long.written, () => (called = true)), true)
  await new Promise((resolve) => stream.write("after\n", "utf8", resolve))
  assert.deepEqual(seen, [frame, "after\n"])
  assert.deepEqual(held, [{ session: FIXTURE.long.session, title: LONG_SHOWN }])
  assert.equal(called, true, "its callback is called as for a write that went through")
})

// OpenCode 2.4.5's TUI renderer is @opentui/core's CliRenderer (the same code is in the 2.4.5 binary). This stand-in
// keeps exactly what it does with stdout.write, from the published @opentui/core@0.9.13 (MIT,
// github.com/anomalyco/opentui packages/core; OpenCode 2.4.5 was published 2026-12-04, 0.9.13 is the last release
// before it; read 2026-12-23), package/chunk-bun-5vmtyez6.js:
//   20721  constructor: this.realStdoutWrite = stdout.write
//   20895  constructor: this.stdout.write = externalOutputMode === "capture-stdout" ? this.interceptStdoutWrite : this.realStdoutWrite
//   21238  set externalOutputMode: once destroyed, passthrough calls applyExternalOutputMode(mode) and nothing else
//   21267  applyExternalOutputMode: this.stdout.write = mode === "capture-stdout" ? this.interceptStdoutWrite : this.realStdoutWrite
//   23499  destroy: this._isDestroyed = true; then 23527 this.finalizeDestroy()
//   23601  finalizeDestroy: this.cleanupBeforeDestroy(), which at 23590 sets this.externalOutputMode = "passthrough"
//   23653  finalizeDestroy, after it: this.stdout.write = this.realStdoutWrite
// OpenCode makes its renderer before a TUI plugin's setup (the probe in contract/epilogue.mjs finds the write it puts
// back is the one the plugin found), so the hold goes on after the constructor, as here.
class Renderer {
  constructor(stdout, externalOutputMode = "passthrough") {
    this.stdout = stdout
    this.realStdoutWrite = stdout.write
    this.intercepted = []
    this.interceptStdoutWrite = (chunk) => (this.intercepted.push(String(chunk)), true)
    this._isDestroyed = false
    this.stdout.write = externalOutputMode === "capture-stdout" ? this.interceptStdoutWrite : this.realStdoutWrite
  }
  set externalOutputMode(mode) {
    if (this._isDestroyed) {
      if (mode === "passthrough") this.applyExternalOutputMode(mode)
      return
    }
    this.applyExternalOutputMode(mode)
  }
  applyExternalOutputMode(mode) {
    this.stdout.write = mode === "capture-stdout" ? this.interceptStdoutWrite : this.realStdoutWrite
  }
  destroy() {
    this._isDestroyed = true
    this.finalizeDestroy()
  }
  cleanupBeforeDestroy() {
    this.externalOutputMode = "passthrough"
  }
  finalizeDestroy() {
    this.cleanupBeforeDestroy()
    this.stdout.write = this.realStdoutWrite
  }
}

// What a renderer puts on stream.write from now on, watched through the property as contract/epilogue.mjs's probe
// plugin watches OpenCode's: "first" for the write found there, "other" for any other.
function watchPuts(stream) {
  const first = stream.write
  let current = first
  const puts = []
  Object.defineProperty(stream, "write", { configurable: true, enumerable: true, get: () => current, set: (fn) => (puts.push(fn === first ? "first" : "other"), (current = fn)) })
  return puts
}

test("the stand-in renderer puts on stdout what OpenCode 2.4.5's real one was recorded putting as it quits", () => {
  // FIXTURE.renderer.puts was recorded from the real binary by contract/epilogue.mjs's probe plugin; the stand-in,
  // watched the same way, must put the same writes in the same order, or the tests below prove nothing.
  const { stream } = sink()
  const renderer = new Renderer(stream)
  const puts = watchPuts(stream)
  renderer.destroy()
  assert.deepEqual(puts, FIXTURE.renderer.puts)
})

test("OpenCode 2.4.5's renderer putting back the write it found, as it quits, leaves the hold in place", async () => {
  // A plain wrapper is undone by the renderer's destroy: the epilogue written after it reaches the terminal.
  const plain = sink()
  const plainRenderer = new Renderer(plain.stream)
  const found = plain.stream.write
  const wrapped = []
  plain.stream.write = (chunk, ...rest) => (epilogueOf(chunk) ? (wrapped.push(chunk), true) : found.call(plain.stream, chunk, ...rest))
  plainRenderer.destroy()
  plain.stream.write(FIXTURE.short.written)
  assert.deepEqual([wrapped.length, plain.seen.length], [0, 1], "a plain wrapper is gone after the renderer's destroy")
  // The hold stays: a frame before goes through, the epilogue after destroy is held, and a write after it goes through.
  const { stream, seen } = sink()
  const renderer = new Renderer(stream)
  const held = []
  holdEpilogue(stream, (found) => held.push(found.session))
  await new Promise((resolve) => stream.write("\x1b[1;1Ha frame", resolve))
  renderer.destroy()
  stream.write(FIXTURE.short.written)
  await new Promise((resolve) => stream.write("bye\n", resolve))
  assert.deepEqual(seen, ["\x1b[1;1Ha frame", "bye\n"])
  assert.deepEqual(held, [SESSION])
})

test("a renderer made in capture-stdout mode: its intercept gets the frames, and after destroy the hold still holds", async () => {
  // Not what OpenCode 2.4.5 runs (the probe saw only the first write put back), but the same renderer's other mode.
  const { stream, seen } = sink()
  const renderer = new Renderer(stream, "capture-stdout")
  const held = []
  holdEpilogue(stream, (found) => held.push(found.session))
  stream.write("captured\n")
  assert.deepEqual(renderer.intercepted, ["captured\n"])
  renderer.destroy()
  stream.write(FIXTURE.dash.written)
  await new Promise((resolve) => stream.write("bye\n", resolve))
  assert.deepEqual(seen, ["bye\n"])
  assert.deepEqual(held, [FIXTURE.dash.session])
})

test("a write put on the stream that is not the first is what the hold passes everything else to", async () => {
  // Not what 2.4.5 put (see above): a renderer of another version might put a write of its own, then the first back.
  const { stream, seen } = sink()
  const own = stream.write
  const held = []
  holdEpilogue(stream, (found) => held.push(found.session))
  const kept = stream.write
  const frames = []
  stream.write = function (chunk) {
    frames.push(String(chunk))
    return true
  }
  stream.write("\x1b[2;1Ha frame\n")
  stream.write = own
  stream.write(FIXTURE.short.written)
  await new Promise((resolve) => stream.write("bye\n", resolve))
  assert.deepEqual(frames, ["\x1b[2;1Ha frame\n"])
  assert.deepEqual(seen, ["bye\n"])
  assert.deepEqual(held, [SESSION])
  // One who kept the hold itself and puts it back gets the stream's first write, never a loop.
  stream.write = kept
  await new Promise((resolve) => stream.write("again\n", resolve))
  assert.deepEqual(seen, ["bye\n", "again\n"])
})

test("a note that can't be written still keeps OpenCode's lines off the terminal", () => {
  const { stream, seen } = sink()
  holdEpilogue(stream, () => {
    throw new Error("no room")
  })
  stream.write(FIXTURE.short.written)
  assert.deepEqual(seen, [])
})

test("a held note becomes ghost's own lines: nothing to erase, for titles the row counter refused", () => {
  const note = (title, code = 0) => afterExit({ note: readNote(JSON.stringify({ version: "2.4.5", session: SESSION, title, nonce: "n", held: true }), "n"), code, columns: 80 })
  assert.deepEqual(note(LONG_SHOWN), { erase: "", title: LONG_SHOWN, session: SESSION })
  assert.deepEqual(note("Exit banner — ghost only"), { erase: "", title: "Exit banner — ghost only", session: SESSION })
  assert.deepEqual(note("ship it ✔ 👍🏽"), { erase: "", title: "ship it ✔ 👍🏽", session: SESSION })
  assert.equal(note("evil\x1b[2J\u009btitle").title, "evil[2Jtitle", "nothing that moves the cursor is printed")
  // Another OpenCode, any terminal width: what was held needs nothing taken away.
  assert.deepEqual(afterExit({ note: { version: "2.6.7", session: SESSION, title: "T", held: true }, code: 0, columns: undefined }), { erase: "", title: "T", session: SESSION })
  assert.equal(readNote(JSON.stringify({ version: "2.4.5", session: SESSION, title: "T", held: "yes" })).held, undefined)
  assert.equal(plainTitle(undefined), "")
})

test("in a process of its own, OpenCode's write to its stdout prints nothing and leaves ghost the note", () => {
  const dir = tempDir("ghost-hold-")
  const note = path.join(dir, "exit.json")
  const epilogue = path.join(here, "..", "src", "epilogue.js")
  const script = `
    import fs from "node:fs"
    const { holdEpilogue } = await import(${JSON.stringify(new URL(`file://${epilogue}`).href)})
    holdEpilogue(process.stdout, (found) => fs.writeFileSync(${JSON.stringify(note)}, JSON.stringify({ version: "2.4.5", ...found, nonce: "n", held: true })))
    process.stdout.write("before\\n")
    process.stdout.write(${JSON.stringify(FIXTURE.dash.written)} + "")
  `
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" })
  assert.equal(run.status, 0, run.stderr)
  assert.equal(run.stdout, "before\n")
  const back = afterExit({ note: readNote(fs.readFileSync(note, "utf8"), "n"), code: run.status, columns: 80 })
  assert.deepEqual(back, { erase: "", title: "Exit banner — ghost only", session: FIXTURE.dash.session })
})

test("the eraser counts the title as OpenCode prints it: one over 50 characters is cut with '…', which it can't be sure of", () => {
  // OpenCode 2.4.5 shows cb(title, 50): 49 characters and "…". Counting the whole title would take away rows it
  // never printed (a 150-character title is two rows at 120 columns; OpenCode printed one).
  const long = "x".repeat(150)
  assert.equal(epilogueRows({ version: "2.4.5", session: SESSION, title: long, columns: 120 }), null)
  assert.equal(epilogueRows({ version: "2.4.5", session: SESSION, title: "x".repeat(50), columns: 120 }), 8)
})
