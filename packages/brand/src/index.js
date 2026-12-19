// ghost's look in one place, for the command line and the TUI plugin alike:
//   tokens.js  the colours (the Ghost UI's shared tokens, dark and light), copied from their one source
//   art.js     the ghost and its wordmark in four sizes, Unicode and ASCII, with colour maps
//   marks      each job's one-cell mark, its ASCII stand-in and its colour token
//   theme      the OpenCode theme ghost runs with, made from the tokens
//   paint      colour for ghost's own command-line text: truecolor, 256 or 16 colours, or none at all
// Levels (DRIFTGLASS): ghost's text is EMBER, colour and words only. The Lead's mark (VECTOR) alone uses
// the accent. A colour never carries meaning alone: every state also has its word or marker.

import { ART } from "./art.js"
import { contrast, SOURCES, TEXT_TOKENS, TOKENS, tokensFor } from "./tokens.js"

export { ART, contrast, SOURCES, TEXT_TOKENS, TOKENS, tokensFor }

// Each job's mark: one cell wide in common monospace fonts (no Nerd Font, no emoji), an ASCII stand-in,
// and its colour. Marks are who a job is, never its state: the colours are the three identity tokens
// (plan and design accentText, look and build info, check and keep ink2), and only the Lead uses the accent.
// Drawn by GPT-6.3 Astra; the tester's ✓ became ▷ and the architect's △ became ⌂, so no mark reads as a
// state (✓ = done) and no two look alike (△ and ∆).
export const MARKS = {
  lead: { glyph: "◆", ascii: "*", tone: "accent" },
  planner: { glyph: "≡", ascii: "=", tone: "accentText" },
  "plan-reviewer": { glyph: "⊙", ascii: "@", tone: "accentText" },
  architect: { glyph: "⌂", ascii: "A", tone: "accentText" },
  designer: { glyph: "◇", ascii: "%", tone: "accentText" },
  judge: { glyph: "§", ascii: "$", tone: "accentText" },
  scout: { glyph: "⌖", ascii: "+", tone: "info" },
  researcher: { glyph: "∑", ascii: "?", tone: "info" },
  builder: { glyph: "▣", ascii: "#", tone: "info" },
  ops: { glyph: "∞", ascii: "~", tone: "info" },
  analyst: { glyph: "∫", ascii: "/", tone: "info" },
  writer: { glyph: "¶", ascii: "P", tone: "ink2" },
  tester: { glyph: "▷", ascii: ">", tone: "ink2" },
  reviewer: { glyph: "◎", ascii: "O", tone: "ink2" },
  "risk-reviewer": { glyph: "∆", ascii: "!", tone: "ink2" },
  verifier: { glyph: "⊢", ascii: "|", tone: "ink2" },
  "ci-doctor": { glyph: "⊕", ascii: "C", tone: "ink2" },
  security: { glyph: "⊠", ascii: "X", tone: "ink2" },
  archivist: { glyph: "▤", ascii: "&", tone: "ink2" },
  triage: { glyph: "∴", ascii: ":", tone: "ink2" },
  release: { glyph: "↗", ascii: "^", tone: "ink2" },
}

export const markOf = (job) => MARKS[job] ?? { glyph: "·", ascii: ".", tone: "ink2" }

// The one-line mark: "█>_█ ghost" (face cut out of the body), "[>_] ghost" in ASCII.
export const TINY = { body: "█", face: ">_", ascii: "[>_]" }

// A model's display name as ghost writes it ("chatgpt-main · ChatGPT plan", bin/ghost.mjs and
// packages/jobs payers.js), read back: the model, who pays, and how.
export function modelParts(name) {
  const [model, ...rest] = String(name ?? "").split(" · ")
  const payer = rest.join(" · ") || null
  const billing = !payer ? "unknown" : /plan$/.test(payer) ? "flat" : payer === "own model" ? "free" : /API/.test(payer) ? "per token" : "unknown"
  return { model, payer, billing }
}

// What a session has cost, in words: its dollars once there are any (a key billed by the token), else nothing.
// A plan's use is not known to ghost, so it is named and never guessed at.
export function costWords(cost = 0) {
  return Number.isFinite(cost) && cost > 0 ? `$${cost < 0.1 ? cost.toFixed(3) : cost.toFixed(2)}` : ""
}

// The OpenCode theme (its v1 shape: `defs`, then each key's dark and light), made from the tokens. Which
// token plays each part was GPT-6.3 Astra's design: syntax in five hues at most, panels on the raised
// surfaces, the accent kept for the one thing that is VECTOR's.
const PARTS = {
  primary: "accentText",
  secondary: "ink2",
  accent: "info",
  error: "red",
  warning: "amberText",
  success: "done",
  info: "info",
  text: "ink",
  textMuted: "ink3",
  selectedListItemText: "onAccent",
  background: "canvas",
  backgroundPanel: "s1",
  backgroundElement: "s2",
  backgroundMenu: "s2",
  border: "s3",
  borderActive: "info",
  borderSubtle: "s2",
  diffAdded: "done",
  diffRemoved: "red",
  diffContext: "ink2",
  diffHunkHeader: "info",
  diffHighlightAdded: "accentText",
  diffHighlightRemoved: "redText",
  diffAddedBg: "accentTint",
  diffRemovedBg: "redTint",
  diffContextBg: "canvas",
  diffLineNumber: "ink3",
  diffAddedLineNumberBg: "accentTint",
  diffRemovedLineNumberBg: "redTint",
  markdownText: "ink",
  markdownHeading: "accentText",
  markdownLink: "info",
  markdownLinkText: "info",
  markdownCode: "ink2",
  markdownBlockQuote: "ink3",
  markdownEmph: "accentText",
  markdownStrong: "ink",
  markdownHorizontalRule: "ink3",
  markdownListItem: "accentText",
  markdownListEnumeration: "accentText",
  markdownImage: "info",
  markdownImageText: "ink2",
  markdownCodeBlock: "ink",
  syntaxComment: "ink3",
  syntaxKeyword: "accentText",
  syntaxFunction: "info",
  syntaxVariable: "ink",
  syntaxString: "amberText",
  syntaxNumber: "amberText",
  syntaxType: "accentText",
  syntaxOperator: "ink",
  syntaxPunctuation: "ink3",
}

export const THEME_NAME = "ghost"

export function opencodeTheme() {
  const defs = {}
  for (const [name, value] of Object.entries(TOKENS.dark)) defs[name] = value
  for (const [name, value] of Object.entries(TOKENS.light)) defs[`${name}Light`] = value
  const theme = Object.fromEntries(Object.entries(PARTS).map(([part, token]) => [part, { dark: token, light: `${token}Light` }]))
  return { $schema: "https://opencode.ai/theme.json", defs, theme }
}

// ---- Colour on the command line ----

// How much colour a stream takes: "none" (NO_COLOR, not a terminal, TERM=dumb), "16", "256" or "truecolor";
// FORCE_COLOR=0/1/2/3 decides when set. And whether the terminal is light (GHOST_THEME=light, or COLORFGBG
// naming a light background) and takes Unicode (a UTF-8 locale).
export function terminal({ env = process.env, stream = process.stdout } = {}) {
  const force = env.FORCE_COLOR
  let depth
  if (env.NO_COLOR) depth = "none"
  else if (force !== undefined && force !== "") depth = ["none", "16", "256", "truecolor"][Math.min(3, Number(force) || 0)] ?? "16"
  else if (!stream?.isTTY || env.TERM === "dumb") depth = "none"
  else if (/truecolor|24bit/i.test(env.COLORTERM ?? "")) depth = "truecolor"
  else if (/256/.test(env.TERM ?? "")) depth = "256"
  else depth = "16"
  const background = Number(String(env.COLORFGBG ?? "").split(";").at(-1))
  const light = env.GHOST_THEME ? env.GHOST_THEME === "light" : Number.isInteger(background) && (background === 7 || background === 15)
  const unicode = /utf-?8/i.test(env.LC_ALL || env.LC_CTYPE || env.LANG || "") || process.platform === "darwin"
  return { depth, mode: light ? "light" : "dark", unicode, columns: stream?.columns ?? 80 }
}

// The SGR codes for each command-line role at 256 and 16 colours, dark and light (GPT-6.3 Astra's table).
const ROLES = {
  brand: { token: "accentText", 256: ["38;5;120", "38;5;22"], 16: ["92", "32"] },
  accent: { token: "info", 256: ["38;5;79", "38;5;23"], 16: ["96", "36"] },
  muted: { token: "ink3", 256: ["38;5;108", "38;5;59"], 16: ["37", "90"] },
  ok: { token: "done", 256: ["38;5;77", "38;5;22"], 16: ["32", "32"] },
  warn: { token: "amberText", 256: ["38;5;185", "38;5;58"], 16: ["93", "33"] },
  error: { token: "red", 256: ["38;5;203", "38;5;124"], 16: ["91", "31"] },
  code: { token: "ink2", 256: ["38;5;157", "38;5;22"], 16: ["97", "30"] },
  ink: { token: "ink", 256: ["38;5;194", "38;5;22"], 16: ["97", "30"] },
  // The Lead's mark alone (VECTOR): the accent.
  lead: { token: "accent", 256: ["38;5;82", "38;5;28"], 16: ["92", "32"] },
}

// A job mark's colour token as a command-line role.
export const TONE_ROLES = { accent: "lead", accentText: "brand", info: "accent", ink2: "code" }

const rgb = (hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)).join(";")

// paint(role, text) for one terminal; with no colour the text comes back as it is.
export function painter(term = terminal()) {
  const light = term.mode === "light" ? 1 : 0
  const sgr = (role, background = false) => {
    const found = ROLES[role]
    if (!found || term.depth === "none") return ""
    if (term.depth === "truecolor") return `${background ? 48 : 38};2;${rgb(tokensFor(term.mode)[found.token])}`
    const code = found[term.depth][light]
    return background ? code.replace(/^38/, "48").replace(/^(9\d)$/, (n) => String(Number(n) + 10)).replace(/^(3\d)$/, (n) => String(Number(n) + 10)) : code
  }
  const paint = (role, text) => {
    const code = sgr(role)
    return code ? `\x1b[${code}m${text}\x1b[0m` : text
  }
  paint.term = term
  paint.sgr = sgr
  return paint
}

const MAP_ROLES = { G: "brand", F: "accent", W: "ink", T: "muted" }

// The largest ghost that fits `columns`, painted cell by cell from its colour map. The face is cut out of
// the body: its cells are drawn in the canvas colour on the body's colour.
export function banner({ columns = 80, term = terminal(), size = null } = {}) {
  const pick = size ?? (columns >= 66 ? "wide" : columns >= 42 ? "medium" : columns >= 18 ? "narrow" : "tiny")
  const art = ART[pick][term.unicode ? "unicode" : "ascii"]
  const paint = painter(term)
  return art.lines
    .map((line, row) => {
      const cells = Array.from(line)
      const map = Array.from(art.map[row] ?? "")
      let out = ""
      for (let at = 0; at < cells.length; at++) {
        const role = MAP_ROLES[map[at]]
        if (map[at] === "F" && term.unicode && term.depth !== "none") {
          const canvas = term.depth === "truecolor" ? `38;2;${rgb(tokensFor(term.mode).canvas)}` : term.mode === "light" ? "97" : "30"
          out += `\x1b[${canvas};${paint.sgr("brand", true)}m${cells[at]}\x1b[0m`
        } else out += role && cells[at] !== " " ? paint(role, cells[at]) : cells[at]
      }
      return out.replace(/\s+$/, "")
    })
    .join("\n")
}

// The one-line mark for status lines: "█>_█ ghost".
export function tinyMark(term = terminal()) {
  return banner({ term, size: "tiny" })
}
