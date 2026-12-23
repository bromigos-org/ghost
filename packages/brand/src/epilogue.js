// What is left on the terminal when a session ends. OpenCode prints its own epilogue as it exits (its wordmark, the
// session's title and "Continue  opencode -s <id>"), and no option or plugin hook turns it off. It writes it in one
// process.stdout.write, once its renderer is gone, from the same process ghost's TUI plugin runs in. So the plugin
// holds that one write back (holdEpilogue) and notes the session it named (GHOST_EXIT_NOTE, `held`), and ghost, back
// at the shell, says how to go on with ghost: `ghost -s <session>`, `ghost -c`. Nothing of OpenCode's reaches the
// terminal, whatever the title holds.
//
// When the plugin did not hold it (it did not load, or an OpenCode writes its epilogue another way), ghost takes the
// lines away afterwards, only for an OpenCode whose epilogue it knows line by line (EPILOGUES): for any other it
// leaves the terminal as it is, since taking away lines it did not see printed would take away yours.

// OpenCode 2.4.5 (its Ki/Nl): the wordmark's 4 rows, a blank line, "  Session   <title>", "  Continue  opencode -s
// <id>", a blank line; each printed line may wrap at the terminal's width. A title is cut at 50 characters.
export const EPILOGUES = {
  "2.4.5": { logoRows: 4, label: 10, cut: 50 },
}

// Columns a line takes: wide characters (CJK, most emoji) two, marks that combine and invisible format characters
// (joiners, U+2060 and the like) none, the rest one.
const ZERO = /[\p{M}\p{Cf}]/u
export function widthOf(text) {
  let width = 0
  for (const char of String(text)) {
    const code = char.codePointAt(0)
    if (ZERO.test(char)) continue
    width += code >= 0x1100 && (code <= 0x115f || (code >= 0x2e80 && code <= 0xa4cf) || (code >= 0xac00 && code <= 0xd7a3) || (code >= 0xf900 && code <= 0xfaff) || (code >= 0xfe30 && code <= 0xfe4f) || (code >= 0xff00 && code <= 0xff60) || (code >= 0xffe0 && code <= 0xffe6) || (code >= 0x1f300 && code <= 0x1faff) || (code >= 0x20000 && code <= 0x3fffd)) ? 2 : 1
  }
  return width
}
// Rows a line takes as a terminal wraps it: a two-column character that doesn't fit in the one column left goes
// to the next row whole.
function rowsOf(text, columns) {
  let rows = 1
  let used = 0
  for (const char of String(text)) {
    const width = widthOf(char)
    if (!width) continue
    if (used + width > columns) {
      rows++
      used = 0
    }
    used += width
  }
  return rows
}

// Its wordmark's widest row ("  " + 19 + " " + 19): narrower than this, the wordmark wraps and ghost can't be sure.
const LOGO_COLUMNS = 41
// Anything that moves the cursor or changes the terminal: a title holding one can't be counted, or printed. And
// characters whose width terminals disagree on (emoji, their modifiers and joiners, symbols that may draw wide): a
// title holding one can't be counted for sure either.
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/
// Counted only from what every terminal draws alike: plain ASCII one column each, and the precomposed CJK
// ideographs, kana letters and Hangul syllables two. Anything else (accented and Greek or Cyrillic letters, which a
// terminal set for East Asian text draws two wide; emoji; combining or decomposed marks; symbols) makes the title
// one ghost can't be sure of, and the terminal is left as it is.
const SURE = /^[\u0020-\u007e\u3041-\u3096\u30a1-\u30fa\u4e00-\u9fff\uac00-\ud7a3\uff01-\uff60]*$/
const UNSURE = { test: (text) => !SURE.test(text) }

// How many rows OpenCode's epilogue took, or null when ghost can't be sure: an OpenCode it doesn't know, no session,
// a terminal too narrow for the wordmark, or a title with control characters in it.
export function epilogueRows({ version, session, title, columns }) {
  const known = EPILOGUES[version]
  // The title as OpenCode prints it: past `cut` characters, the first cut - 1 and "…" (2.4.5's cb(title, 50)).
  const shown = String(title ?? "").length > known?.cut ? `${String(title).slice(0, known.cut - 1)}\u2026` : (title ?? "")
  if (!known || typeof session !== "string" || !SESSION.test(session) || !(columns >= LOGO_COLUMNS) || CONTROL.test(shown) || UNSURE.test(shown)) return null
  const line = (label, value) => `  ${label.padEnd(known.label, " ")}${value}`
  return known.logoRows + 1 + rowsOf(line("Session", shown), columns) + rowsOf(line("Continue", `opencode -s ${session}`), columns) + 1
}

// The terminal codes that take those rows away: up that many rows, to the line's start, and clear to the end.
export const eraseRows = (rows) => (rows > 0 ? `\x1b[${rows}A\r\x1b[J` : "")

// An OpenCode session's id, as it prints it in "opencode -s <id>".
export const SESSION = /^ses_[A-Za-z0-9]{20,40}$/

// What ghost does as it gets the terminal back: { erase, title, session } or null to leave it as it is. Only after
// OpenCode quit on its own (exit code 0: a crash or a signal may have printed nothing), with a note this run's
// plugin wrote, for an epilogue ghost can count.
// A note the plugin wrote as it held the epilogue back needs nothing taken away, whatever the title or the terminal.
export function afterExit({ note, code, columns }) {
  if (note?.held) return { erase: "", title: plainTitle(note.title), session: note.session }
  if (code !== 0 || !note) return null
  const rows = epilogueRows({ ...note, columns })
  return rows ? { erase: eraseRows(rows), title: note.title, session: note.session } : null
}

// The note the TUI plugin keeps: { version, session, title } while a session is on screen, null otherwise.
// `nonce`: the one ghost gave this run (GHOST_EXIT_NONCE); a note without it is another run's, never trusted.
export function readNote(text, nonce = null) {
  try {
    const note = JSON.parse(text)
    if (!note || typeof note !== "object") return null
    if (typeof note.version !== "string" || typeof note.session !== "string" || !SESSION.test(note.session)) return null
    if (nonce !== null && note.nonce !== nonce) return null
    // The whole title, as OpenCode prints it: checked whole (control characters, width), never cut first.
    if (note.title !== undefined && (typeof note.title !== "string" || note.title.length > 1000)) return null
    return { version: note.version, session: note.session, title: note.title ?? "", ...(note.held === true ? { held: true } : {}) }
  } catch {
    return null
  }
}

// A title as ghost prints it: nothing in it that moves the cursor or changes the terminal.
export const plainTitle = (title) => String(title ?? "").replace(/[\u0000-\u001f\u007f-\u009f]/g, "")

// OpenCode's epilogue, recognised from what it writes (OpenCode 2.4.5's Ki and Nl; the fixture
// test/fixtures/opencode-2.4.5-epilogue.json is rebuilt from that code): colour codes only, nothing that moves the
// cursor (which every frame of its renderer has); its wordmark's rows, drawn in block glyphs; a blank line; and then
// "  Session   <title>" with "  Continue  opencode -s <id>", or "  Run opencode to use <version>" after an update,
// or both; each followed by a blank line. Returns { session, title } (session null for an update alone), or null
// for anything else, which is left to reach the terminal.
const COLOUR = /\x1b\[[0-9;]*m/g
const DRAWN = /^[ █▀▄]*[█▀▄][ █▀▄]*$/
const SESSION_LINE = /^ {2}Session {3}(.*)$/
const CONTINUE_LINE = /^ {2}Continue {2}opencode -s (ses_[A-Za-z0-9]{20,40})$/
const UPDATE_LINE = /^ {2}Run opencode to use \S+$/
export function epilogueOf(chunk) {
  if (typeof chunk !== "string" || chunk.length > 20000 || !chunk.endsWith("\n") || !chunk.includes("opencode")) return null
  const text = chunk.replace(COLOUR, "")
  if (/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/.test(text)) return null
  const lines = text.split("\n")
  let at = 0
  while (at < lines.length && DRAWN.test(lines[at])) at++
  if (at < 3 || at > 6 || lines[at++] !== "") return null
  let found = null
  if (UPDATE_LINE.test(lines[at] ?? "") && lines[at + 1] === "") {
    found = { session: null, title: "" }
    at += 2
  }
  const title = SESSION_LINE.exec(lines[at] ?? "")
  const session = CONTINUE_LINE.exec(lines[at + 1] ?? "")
  if (title && session && lines[at + 2] === "") {
    found = { session: session[1], title: title[1] }
    at += 3
  }
  // What is left is the newline OpenCode adds after the epilogue: nothing more.
  return found && at === lines.length - 1 && lines[at] === "" ? found : null
}

// Holds OpenCode's epilogue back from `stream` (process.stdout): every other write goes through as it was. `onHeld`
// gets { session, title } once it is held; if it throws, the epilogue is still held (ghost's own `ghost -c` line
// stays). Once per stream; returns whether this call put the hold in place.
//
// OpenCode's renderer puts a write of its own on the stream while the TUI runs and puts back the one it found as it
// shuts down, before the epilogue is written: a plain wrapper would be gone by then (seen with OpenCode 2.4.5). So
// `write` becomes a property that always gives the hold, and what is put on it becomes the write the hold passes to.
const HOLD = Symbol.for("ghost.epilogue.hold")
export function holdEpilogue(stream, onHeld) {
  if (!stream || typeof stream.write !== "function" || stream[HOLD]) return false
  const first = stream.write
  let inner = first
  const hold = function (chunk, ...rest) {
    const found = epilogueOf(chunk)
    if (!found) return inner.call(this, chunk, ...rest)
    try {
      onHeld?.(found)
    } catch {}
    // As a write that went through would: its callback is called, and there is room for more.
    const done = rest.find((arg) => typeof arg === "function")
    if (done) queueMicrotask(() => done())
    return true
  }
  try {
    Object.defineProperty(stream, "write", {
      configurable: true,
      enumerable: true,
      get: () => hold,
      // Putting the hold itself back (one who kept it) means the write it was holding for at first.
      set: (fn) => {
        if (typeof fn === "function") inner = fn === hold ? first : fn
      },
    })
  } catch {
    return false
  }
  stream[HOLD] = true
  return true
}
