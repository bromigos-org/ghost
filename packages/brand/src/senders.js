// The badge of a message: a sign, who wrote it, when. Three sets of signs, one sign per kind of sender:
//   nerd   icons of a Nerd Font (fa-user, fa-terminal, fa-ghost, fa-file_code_o), one colour each, the sender's. Terminals
//          count one cell for them and draw up to two, over the space that follows; the terminal's fills both, so it has
//          one more. VECTOR keeps its mark of the side bar.
//   emoji  one code point and two cells wide each (no joined or coloured-by-selector ones: terminals disagree on their width)
//   plain  one cell, in any font; a ghost's is its job's own mark, as in the side bar
// A ghost's colour is DRIFTGLASS's violet (world Deepvein), so that it isn't taken for VECTOR's green; ghost's own tokens
// have none.
import fs from "node:fs"
import { fileURLToPath } from "node:url"
import { JOBS } from "../../jobs/src/index.js"
import { markOf, terminal, tokensFor } from "./index.js"

export const VIOLET = { dark: "#b388ff", light: "#5e3ea8" }

export const BADGES = {
  person: { nerd: "\uf007", emoji: "🧑", plain: "●", tone: "amberText" },
  session: { nerd: "\uf120 ", emoji: "💻", plain: "⧉", tone: "info" },
  vector: { nerd: "◆", emoji: "🔷", plain: "◆", tone: "accent" },
  ghost: { nerd: "\ueefe", emoji: "👻", plain: "·", tone: "violet" },
  member: { nerd: "\uf0c0", emoji: "👥", plain: "○", tone: "ink2" },
  script: { nerd: "\uf1c9", emoji: "📜", plain: "»", tone: "ink3" },
}
export const ICONS = ["nerd", "emoji", "plain"]

// What a system package that brings the font sets for ghost: { "icons": "nerd" } in defaults.json beside ghost's own folder.
const PACKAGED = fileURLToPath(new URL("../../../../defaults.json", import.meta.url))
const packaged = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")).icons
  } catch {
    return undefined
  }
}

// Which set. No terminal can be asked for its font, so nothing is guessed: GHOST_ICONS decides, then the package's own
// setting (not over SSH, where the font is the other computer's), else emoji; plain on a Linux console or without UTF-8.
export function iconSet(env = process.env, { defaults = PACKAGED } = {}) {
  if (ICONS.includes(env.GHOST_ICONS)) return env.GHOST_ICONS
  if (["linux", "dumb"].includes(env.TERM ?? "") || !terminal({ env }).unicode) return "plain"
  const set = env.SSH_CONNECTION || env.SSH_TTY ? undefined : packaged(defaults)
  return ICONS.includes(set) ? set : "emoji"
}

// "Builder · Max" is the Builder's.
const jobOf = (name) => JOBS.find((job) => job.name.toLowerCase() === name.split(" · ")[0].trim().toLowerCase())?.id

// What kind of sender it is, as a word beside the name, so that a colour or a sign never has to say it alone.
export const roleOf = ({ kind }, note = null) => (note?.monitor ? "Machine report" : note ? (note.answer ? "answer" : "note") : kind === "session" || kind === "script" ? "Program" : "")

// `job`: a helper of this session has its job's own mark and colour in every set, as in the side bar.
export function badgeOf({ kind, name }, { icons = iconSet(), job = null } = {}) {
  const badge = BADGES[kind] ?? BADGES.script
  const mark = job ?? (kind === "ghost" && icons === "plain" ? jobOf(name) : null)
  return { symbol: mark ? markOf(mark).glyph : badge[icons], name: kind === "person" ? "You" : name, tone: job ? markOf(job).tone : badge.tone }
}
export const colourOf = (tone, mode) => (tone === "violet" ? VIOLET[mode === "light" ? "light" : "dark"] : tokensFor(mode)[tone])

// The terminal's own clock.
export const clock = (at) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
