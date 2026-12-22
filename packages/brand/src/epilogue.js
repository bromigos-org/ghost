// What is left on the terminal when a session ends. OpenCode prints its own epilogue as it exits (its wordmark, the
// session's title and "Continue  opencode -s <id>"), and no option or plugin hook turns it off. So ghost's TUI plugin
// notes which session was on screen when OpenCode quit (GHOST_EXIT_NOTE), and ghost, back at the shell, takes
// OpenCode's lines away again and says how to go on with ghost: `ghost -s <session>`, `ghost -c`.
//
// Only for an OpenCode whose epilogue ghost knows line by line (EPILOGUES): for any other it leaves the terminal as
// it is, since taking away lines it did not see printed would take away yours.

// OpenCode 2.4.5 (its Ki/Nl): the wordmark's 4 rows, a blank line, "  Session   <title>", "  Continue  opencode -s
// <id>", a blank line; each printed line may wrap at the terminal's width.
export const EPILOGUES = {
  "2.4.5": { logoRows: 4, label: 10 },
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
  if (!known || typeof session !== "string" || !SESSION.test(session) || !(columns >= LOGO_COLUMNS) || CONTROL.test(title ?? "") || UNSURE.test(title ?? "")) return null
  const line = (label, value) => `  ${label.padEnd(known.label, " ")}${value}`
  return known.logoRows + 1 + rowsOf(line("Session", title ?? ""), columns) + rowsOf(line("Continue", `opencode -s ${session}`), columns) + 1
}

// The terminal codes that take those rows away: up that many rows, to the line's start, and clear to the end.
export const eraseRows = (rows) => (rows > 0 ? `\x1b[${rows}A\r\x1b[J` : "")

// An OpenCode session's id, as it prints it in "opencode -s <id>".
export const SESSION = /^ses_[A-Za-z0-9]{20,40}$/

// What ghost does as it gets the terminal back: { erase, title, session } or null to leave it as it is. Only after
// OpenCode quit on its own (exit code 0: a crash or a signal may have printed nothing), with a note this run's
// plugin wrote, for an epilogue ghost can count.
export function afterExit({ note, code, columns }) {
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
    return { version: note.version, session: note.session, title: note.title ?? "" }
  } catch {
    return null
  }
}
