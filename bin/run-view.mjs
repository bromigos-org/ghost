// `ghost run` as ghost shows it. OpenCode's run prints each step as "> lead · chatgpt-main" and a hand-off as
// "⚙ delegate {...}"; ghost shows who is working, on what, and who pays ("◆ Lead · VECTOR · GPT-6.2 Sol · ChatGPT
// plan", then "◆" alone until that changes), and a hand-off as the job, what it is on and its goal
// ("→ ▣ Builder · test script: Add a test script"). Every other line is OpenCode's, as it printed it.
// `ghost run --format json` is OpenCode's own, untouched.

import { Transform } from "node:stream"
import { StringDecoder } from "node:string_decoder"
import { MARKS, painter, terminal, TONE_ROLES } from "../packages/brand/src/index.js"
import { topicOf } from "../packages/delegate/src/index.js"
import { displayName, fromAgentId, getJob, modelLabel } from "../packages/jobs/src/index.js"

const STEP = /^> ([a-z][a-z0-9-]*) · (\S.*)$/
const HAND = /^⚙ delegate (\{.*\})\s*$/

// Who a hand-off is to: the job, its lane and what it is on. The helper's own name is given once it starts, after this line.
const handedTo = (brief) => [getJob(brief.job).name, brief.lane && brief.lane !== "standard" ? brief.lane : null, brief.topic && topicOf(brief)].filter(Boolean).join(" · ")

// `shared`: one per run, shared by the views of its two streams (OpenCode prints steps on stderr, answers on stdout),
// so a mark held back by one goes in front of the next line of either.
export const sharedView = () => ({ last: null, pending: "" })

export function runView({ term = terminal(), models = {}, info = null, shared = sharedView() } = {}) {
  const paint = painter(term)
  const mark = (job) => {
    const found = MARKS[job]
    if (!found) return paint("muted", term.unicode ? "·" : ".")
    return paint(TONE_ROLES[found.tone] ?? "code", term.unicode ? found.glyph : found.ascii)
  }
  const line = (raw) => {
    // OpenCode colours its own lines on a terminal; they are matched without that colour.
    const text = raw.replace(/\x1b\[[0-9;]*m/g, "")
    const step = STEP.exec(text)
    const who = step && fromAgentId(step[1])
    if (who && getJob(who.job)) {
      // The whole line once; after it, the mark alone while the same job works on the same model and plan.
      const label = modelLabel(step[2], models, info)
      const same = shared.last === `${step[1]} ${label}`
      shared.last = `${step[1]} ${label}`
      // The same as before: its mark goes in front of the step's first line, not on a line of its own.
      if (same) return (shared.pending = `${mark(who.job)} `), null
      return `${mark(who.job)} ${paint("ink", displayName(who.job, who.lane))} ${paint("muted", `· ${label}`)}`
    }
    const hand = HAND.exec(text)
    if (hand) {
      let brief = null
      try {
        brief = JSON.parse(hand[1])
      } catch {}
      if (brief?.job && getJob(brief.job)) return `  ${paint("muted", term.unicode ? "→" : "->")} ${mark(brief.job)} ${paint("ink", handedTo(brief))}${brief.goal ? paint("muted", `: ${String(brief.goal).replace(/\s+/g, " ").slice(0, 160)}`) : ""}`
    }
    return raw
  }
  // A line as shown, with a held mark in front of it; nothing for a step that only holds its mark.
  const shown = (text) => {
    const out = line(text)
    if (out === null) return ""
    if (!shared.pending || !out.replace(/\x1b\[[0-9;]*m/g, "").trim()) return `${out}\n`
    const mark = shared.pending
    shared.pending = ""
    return `${mark}${out}\n`
  }
  const decoder = new StringDecoder("utf8")
  let held = ""
  return new Transform({
    transform(chunk, _encoding, done) {
      const lines = (held + decoder.write(chunk)).split("\n")
      held = lines.pop()
      done(null, lines.map(shown).join(""))
    },
    flush(done) {
      const rest = held + decoder.end()
      const last = rest ? shown(rest).replace(/\n$/, "") : ""
      // A mark still held at the end has no line to go with; it is left out.
      done(null, last)
    },
  })
}
