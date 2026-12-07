// The ticket standard, in code. Every ticket has two readers, in order: first the person who decides (a
// plain outcome title, then what this is, why it matters, what happens if they accept or decline, size and
// risk in everyday words, and who raised it), then whoever does the work (the files, the evidence, the check
// that says it is done, the kind and size). Last one small line with the ticket's key.
//
// The rules follow the Ghost Shift engine's ticket standard (its docs/ticket-style.md and the checks in its
// ticketstyle module), so a ticket filed from a ghost session reads like one the fleet files.

export const MIN_TITLE = 8
export const MAX_TITLE = 70
export const MAX_GRADE = 14
export const MIN_SECTION = 20
const SAME_RATIO = 0.8

export const HEADINGS = {
  what: "What this is",
  why: "Why it matters",
  if_accepted: "If you accept",
  if_declined: "If you decline",
  risk: "Size and risk",
  who: "Who raised it",
}
export const PERSON_FIELDS = ["what", "why", "if_accepted", "if_declined", "risk"]
export const DETAILS_HEADING = "Details for whoever does the work"
export const FOOTER = "For the system: key "

// In a title: code, ids and markup a person can't read.
const TITLE_BANNED = [
  [/`/, "a backtick"],
  [/&(?:[a-z]{2,8}|#[0-9]{1,6}|#x[0-9a-f]{1,6});/i, "an HTML entity"],
  [/(?:^|\s)(?:\.{1,2}\/|~\/|\/)[\w.-]+|(?:^|\s)(?:[\w.-]+\/){2,}[\w.*-]*/, "a path"],
  [/\b[\w-]+\.(?:py|go|rs|ts|tsx|js|jsx|mjs|md|ya?ml|json|toml|sh|dart|kt|swift|sql|html|css|lock|txt|cfg|ini|conf)\b/i, "a file name"],
  [/\b\w+\(\S*\)/, "a function call"],
  [/(?:^|\s)--?[a-z][\w-]*/, "a command-line flag"],
  [/\b[a-z][a-z0-9]*_[a-z0-9_]+\b/, "a snake_case name"],
  [/\b[a-z]+[A-Z][a-z]+[A-Za-z]*\b/, "a camelCase name"],
  [/\b[\w.-]+#[0-9]+\b/, "a repo#n reference"],
  [/\b[A-Z][A-Z0-9]{1,11}-[0-9]+\b/, "a tracker reference"],
  [/\b(?:ghost|schedule|lead|pr|picked)\/[\w./-]+/, "a system key"],
  [/\bses_[a-z0-9]{6,}/i, "a session id"],
  [/^(?:\w+|\w+ [A-Z]?[0-9][\w.-]*)\s*:/, "a prefix the tracker carries as a label or module"],
  [/[<>{}[\]]/, "brackets of code or markup"],
]

// In the person-facing part: the system's own fields and the worker's tools belong in the details.
const PERSON_BANNED = [
  [/\bKey:\s*\S|\bkey (?:ghost|schedule|lead)\//i, "the system's key"],
  [/\bDepth:\s*[0-9]/i, "the depth"],
  [/\bExpected size:|\bMay touch:|\bFiled by\b.*\bsession\b/i, "the system's footer"],
  [/\bses_[a-z0-9]{6,}/i, "a session id"],
  [/\b(?:ghost|schedule|lead)\/[0-9A-Za-z._-]+\/[\w./-]+/, "a system key"],
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i, "an id"],
  [/\bruns?\/[0-9]{6,}|\brun [0-9]{8,}/i, "a run id"],
  [/(?:^|\s)\$ \S|\b(?:grep|rg|sed|awk|pytest|unittest|npm run|cargo|go test|kubectl)\b/, "a command"],
  [/`[^`]*\/[^`]*`|(?:^|\s)[\w.-]+\/[\w.-]+\/[\w./-]+/, "a path"],
]

export function titleProblems(title) {
  title = String(title ?? "")
  const out = []
  if (title.length < MIN_TITLE || title.length > MAX_TITLE) out.push(`the title is ${title.length} characters (${MIN_TITLE} to ${MAX_TITLE})`)
  if (title.includes("\n")) out.push("the title is more than one line")
  for (const [pattern, what] of TITLE_BANNED) if (pattern.test(title)) out.push(`the title has ${what}`)
  return out
}

function syllables(word) {
  word = word.toLowerCase().replace(/^['-]+|['-]+$/g, "")
  if (word.length <= 3) return 1
  word = word.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, "").replace(/^y/, "")
  return Math.max(1, (word.match(/[aeiouy]{1,2}/g) ?? []).length)
}

// The Flesch-Kincaid grade of a text: it counts word and sentence lengths, nothing else.
export function grade(text) {
  const words = String(text ?? "").match(/[A-Za-z][A-Za-z'-]*/g) ?? []
  if (!words.length) return 0
  const sentences = Math.max(1, String(text).split(/[.!?]+(?:\s|$)|\n\s*\n/).filter((s) => /[A-Za-z]/.test(s)).length)
  const total = words.reduce((sum, word) => sum + syllables(word), 0)
  return Math.round((0.39 * (words.length / sentences) + 11.8 * (total / words.length) - 15.59) * 10) / 10
}

// How alike two texts are, 0 to 1: twice the longest common runs over both lengths (Ratcliff-Obershelp, as
// Python's difflib computes it).
export function similarity(a, b) {
  if (!a.length && !b.length) return 1
  const matched = (x, y) => {
    if (!x.length || !y.length) return 0
    let best = 0
    let at = [0, 0]
    const row = new Array(y.length + 1).fill(0)
    for (let i = 1; i <= x.length; i++) {
      let prev = 0
      for (let j = 1; j <= y.length; j++) {
        const keep = row[j]
        row[j] = x[i - 1] === y[j - 1] ? prev + 1 : 0
        if (row[j] > best) {
          best = row[j]
          at = [i - best, j - best]
        }
        prev = keep
      }
    }
    if (!best) return 0
    return best + matched(x.slice(0, at[0]), y.slice(0, at[1])) + matched(x.slice(at[0] + best), y.slice(at[1] + best))
  }
  return (2 * matched(a, b)) / (a.length + b.length)
}

// Every way a ticket falls short of the standard, or [] when it passes.
export function checkTicket(ticket) {
  const out = titleProblems(ticket.title)
  for (const key of PERSON_FIELDS) {
    const text = String(ticket[key] ?? "").trim()
    if (!text) out.push(`"${HEADINGS[key]}" is missing`)
    else if (text.length < (key === "risk" ? 10 : MIN_SECTION)) out.push(`"${HEADINGS[key]}" is too short to say anything`)
  }
  const texts = PERSON_FIELDS.filter((key) => String(ticket[key] ?? "").trim()).map((key) => [key, String(ticket[key]).trim()])
  for (let i = 0; i < texts.length; i++) {
    for (let j = i + 1; j < texts.length; j++) {
      const [a, b] = [texts[i][1].toLowerCase(), texts[j][1].toLowerCase()]
      if (a === b || similarity(a, b) >= SAME_RATIO) out.push(`"${HEADINGS[texts[i][0]]}" and "${HEADINGS[texts[j][0]]}" say the same thing`)
    }
  }
  for (const [key, text] of texts) {
    for (const [pattern, what] of PERSON_BANNED) if (pattern.test(text)) out.push(`"${HEADINGS[key]}" has ${what} (it belongs in the details)`)
  }
  if (!String(ticket.done_when ?? "").trim()) out.push(`"Done when" is missing: one check someone can run or read`)
  const level = grade(texts.map(([, text]) => text).join("\n\n"))
  if (level > MAX_GRADE) out.push(`the person-facing part reads at grade ${level} (at most ${MAX_GRADE})`)
  return out
}

// The ticket as plain text: each heading on a line of its own, then its text; the details; the key last.
export function renderTicket(ticket, { who, key }) {
  const parts = PERSON_FIELDS.filter((field) => ticket[field]).map((field) => `${HEADINGS[field]}\n${String(ticket[field]).trim()}`)
  if (who) parts.push(`${HEADINGS.who}\n${who}`)
  const details = []
  if (ticket.files?.length) details.push(`Files: ${ticket.files.join(", ")}`)
  const evidence = [].concat(ticket.evidence ?? []).filter(Boolean)
  if (evidence.length) details.push(`Evidence: ${evidence.join(", ")}`)
  details.push(`Done when: ${String(ticket.done_when ?? "").replace(/^\s*done when:?\s*/i, "").trim()}`)
  if (ticket.start) details.push(`Starting point: ${ticket.start}`)
  if (ticket.not_in_scope) details.push(`Not in scope: ${ticket.not_in_scope}`)
  const size = Number.parseInt(ticket.size, 10)
  details.push(`Kind: ${ticket.kind || "change"}${size > 0 ? `; about ${size} changed lines` : ""}`)
  if (ticket.repo) details.push(`Repository: ${ticket.repo}`)
  parts.push(`${DETAILS_HEADING}\n${details.join("\n")}`)
  parts.push(FOOTER + key)
  return parts.join("\n\n")
}
