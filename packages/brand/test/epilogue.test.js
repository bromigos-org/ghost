// Taking OpenCode's own exit lines away (packages/brand/src/epilogue.js): exactly the rows its known epilogue took,
// wrapped lines included, and nothing at all for an OpenCode ghost doesn't know or with no session on screen.
import assert from "node:assert/strict"
import { test } from "node:test"
import { afterExit, epilogueRows, eraseRows, readNote, widthOf } from "../src/epilogue.js"

const SESSION = "ses_d6425e6a2ffej87uco5I7y8Xh3"

test("OpenCode 2.4.5's epilogue: wordmark, blank, Session, Continue, blank: 8 rows on a wide terminal", () => {
  assert.equal(epilogueRows({ version: "2.4.5", session: SESSION, title: "Coordinator handoff", columns: 120 }), 8)
  assert.equal(eraseRows(8), "\x1b[8A\r\x1b[J")
})

test("a title or a session id wider than the terminal wraps, and counts its rows", () => {
  // "  Session   " is 12 columns, so a 50-character title is 62: two rows at 42 columns (and the 54-column Continue line two).
  assert.equal(epilogueRows({ version: "2.4.5", session: SESSION, title: "x".repeat(50), columns: 42 }), 4 + 1 + 2 + 2 + 1)
  assert.equal(widthOf("漢字"), 4)
  assert.equal(epilogueRows({ version: "2.4.5", session: SESSION, title: "漢".repeat(30), columns: 60 }), 4 + 1 + 2 + 1 + 1)
})

test("nothing is taken away for another OpenCode, no session, or no terminal width", () => {
  assert.equal(epilogueRows({ version: "2.5.0", session: SESSION, title: "x", columns: 120 }), null)
  assert.equal(epilogueRows({ version: "2.4.5", session: "", title: "x", columns: 120 }), null)
  assert.equal(epilogueRows({ version: "2.4.5", session: SESSION, title: "x", columns: undefined }), null)
  assert.equal(eraseRows(null), "")
})

test("the TUI's note: a session id of the expected shape, a short title; anything else is no note", () => {
  assert.deepEqual(readNote(JSON.stringify({ version: "2.4.5", session: SESSION, title: "T" })), { version: "2.4.5", session: SESSION, title: "T" })
  assert.equal(readNote("not json"), null)
  assert.equal(readNote(JSON.stringify({ version: "2.4.5", session: "ses_x; rm -rf ~", title: "T" })), null)
  assert.equal(readNote(JSON.stringify({ version: "2.4.5", session: "--help", title: "T" })), null)
  assert.equal(readNote(JSON.stringify({ version: "2.4.5", session: SESSION, title: "y".repeat(500) })).title.length, 500)
  assert.equal(readNote(JSON.stringify({ version: "2.4.5", session: SESSION, title: "y".repeat(1001) })), null)
  // Another run's note (its nonce, or none) is not this run's.
  assert.equal(readNote(JSON.stringify({ version: "2.4.5", session: SESSION, title: "T", nonce: "old" }), "new"), null)
  assert.equal(readNote(JSON.stringify({ version: "2.4.5", session: SESSION, title: "T" }), "new"), null)
  assert.equal(readNote(JSON.stringify({ version: "2.4.5", session: SESSION, title: "T", nonce: "new" }), "new").title, "T")
})

test("only after OpenCode quit on its own, with a note, and an epilogue ghost can count", () => {
  const note = { version: "2.4.5", session: SESSION, title: "Coordinator handoff" }
  assert.deepEqual(afterExit({ note, code: 0, columns: 120 }), { erase: "\x1b[8A\r\x1b[J", title: "Coordinator handoff", session: SESSION })
  assert.equal(afterExit({ note, code: 1, columns: 120 }), null, "a crash may have printed nothing")
  assert.equal(afterExit({ note, code: null, columns: 120 }), null, "a signal")
  assert.equal(afterExit({ note: null, code: 0, columns: 120 }), null, "no session was on screen")
  assert.equal(afterExit({ note, code: 0, columns: 40 }), null, "the wordmark wraps below 41 columns")
  assert.equal(afterExit({ note: { ...note, title: "evil\x1b[2J" }, code: 0, columns: 120 }), null, "a title with control characters")
  assert.equal(widthOf("e\u0301"), 1, "a combining mark takes no column")
  assert.equal(widthOf("a\u200db"), 2)
})

test("every combining mark and invisible format character takes no column; a long title ending in a control is refused whole", () => {
  assert.equal(widthOf("a\u05bfb"), 2)
  assert.equal(widthOf("a\u2060b"), 2)
  const note = readNote(JSON.stringify({ version: "2.4.5", session: SESSION, title: `${"x".repeat(200)}\r` }))
  assert.equal(afterExit({ note, code: 0, columns: 120 }), null)
})

test("a title whose width terminals disagree on (emoji and their modifiers) is not counted; the home screen's note is no session", () => {
  const note = (title) => ({ version: "2.4.5", session: SESSION, title })
  assert.equal(afterExit({ note: note(`${"x".repeat(65)}👍🏽`), code: 0, columns: 80 }), null)
  assert.equal(afterExit({ note: note("ship it ✔"), code: 0, columns: 80 }), null)
  assert.equal(readNote(JSON.stringify({ version: "2.4.5", session: null, nonce: "n" }), "n"), null)
})

test("decomposed Hangul and other text terminals draw differently is not counted; precomposed CJK is", () => {
  const note = (title) => ({ version: "2.4.5", session: SESSION, title })
  assert.equal(afterExit({ note: note(`${"x".repeat(66)}${"가".normalize("NFD")}`), code: 0, columns: 80 }), null)
  assert.ok(afterExit({ note: note("가나다 漢字 cafe"), code: 0, columns: 80 }))
  // Accented, Greek or Cyrillic letters are drawn two wide on terminals set for East Asian text: not counted.
  assert.equal(afterExit({ note: note("café"), code: 0, columns: 80 }), null)
  assert.equal(afterExit({ note: note("α".repeat(35)), code: 0, columns: 80 }), null)
})

test("a wide character that doesn't fit the last column wraps whole; CJK punctuation is not counted", () => {
  const note = (title) => ({ version: "2.4.5", session: SESSION, title })
  // "  Session   " (12) + 35 ideographs (70) at 41 columns: 41 = 12 + 14×2 + 1 left, so rows hold 14, 20, 1 → 3.
  assert.equal(epilogueRows({ ...note("漢".repeat(35)), columns: 41 }), 4 + 1 + 3 + 2 + 1)
  assert.equal(afterExit({ note: note(`${"x".repeat(67)}\u303f`), code: 0, columns: 80 }), null)
})
