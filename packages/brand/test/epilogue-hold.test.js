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

// Puts `puts` on stream.write as OpenCode 2.4.5's renderer does after a plugin's setup: FIXTURE.renderer.puts, seen in
// the real binary by `node contract/epilogue.mjs` ("first" is the write the plugin found there, "other" another one).
function replayPuts(stream, first, puts, other) {
  for (const put of puts) stream.write = put === "first" ? first : other
}

test("OpenCode 2.4.5's renderer putting the plugin's first write back, as recorded, leaves the hold in place", async () => {
  assert.deepEqual(FIXTURE.renderer.puts, ["first", "first"], "the recording says what the real renderer put")
  // A plain wrapper is what the real renderer's puts undo: its epilogue reaches the terminal.
  const plain = sink()
  const found = plain.stream.write
  const wrapped = []
  plain.stream.write = (chunk, ...rest) => (epilogueOf(chunk) ? (wrapped.push(chunk), true) : found.call(plain.stream, chunk, ...rest))
  replayPuts(plain.stream, found, FIXTURE.renderer.puts)
  plain.stream.write(FIXTURE.short.written)
  assert.deepEqual([wrapped.length, plain.seen.length], [0, 1], "a plain wrapper is gone after the recorded puts")
  // The hold stays: the epilogue written after the same puts is held, and the writes around it go through.
  const { stream, seen } = sink()
  const first = stream.write
  const held = []
  holdEpilogue(stream, (found) => held.push(found.session))
  replayPuts(stream, first, FIXTURE.renderer.puts)
  stream.write(FIXTURE.short.written)
  await new Promise((resolve) => stream.write("bye\n", resolve))
  assert.deepEqual(seen, ["bye\n"])
  assert.deepEqual(held, [SESSION])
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
