// `ghost run` as ghost shows it. OpenCode's run prints each step as "> lead · chatgpt-main" and a hand-off as
// "⚙ delegate {...}"; ghost shows who is working, on what, and who pays ("◆ Lead · VECTOR · GPT-6.2 Sol · ChatGPT
// plan", then "◆" alone until that changes), and a hand-off as the job and its goal ("→ ▣ Builder · Max: Add a
// test script"). Every other line is
// OpenCode's, as it printed it. `ghost run --format json` is OpenCode's own, untouched.

import { Transform } from "node:stream"
import { StringDecoder } from "node:string_decoder"
import { MARKS, painter, terminal, TONE_ROLES } from "../packages/brand/src/index.js"
import { displayName, fromAgentId, getJob, modelLabel } from "../packages/jobs/src/index.js"

const STEP = /^> ([a-z][a-z0-9-]*) · (\S.*)$/
const HAND = /^⚙ delegate (\{.*\})\s*$/

export function runView({ term = terminal(), models = {}, info = null } = {}) {
  const paint = painter(term)
  const mark = (job) => {
    const found = MARKS[job]
    if (!found) return paint("muted", term.unicode ? "·" : ".")
    return paint(TONE_ROLES[found.tone] ?? "code", term.unicode ? found.glyph : found.ascii)
  }
  let last = null
  const line = (raw) => {
    // OpenCode colours its own lines on a terminal; they are matched without that colour.
    const text = raw.replace(/\x1b\[[0-9;]*m/g, "")
    const step = STEP.exec(text)
    const who = step && fromAgentId(step[1])
    if (who && getJob(who.job)) {
      // The whole line once; after it, the mark alone while the same job works on the same model and plan.
      const label = modelLabel(step[2], models, info)
      const same = last === `${step[1]} ${label}`
      last = `${step[1]} ${label}`
      return same ? mark(who.job) : `${mark(who.job)} ${paint("ink", displayName(who.job, who.lane))} ${paint("muted", `· ${label}`)}`
    }
    const hand = HAND.exec(text)
    if (hand) {
      let brief = null
      try {
        brief = JSON.parse(hand[1])
      } catch {}
      if (brief?.job && getJob(brief.job)) return `  ${paint("muted", term.unicode ? "→" : "->")} ${mark(brief.job)} ${paint("ink", displayName(brief.job, brief.lane))}${brief.goal ? paint("muted", `: ${String(brief.goal).replace(/\s+/g, " ").slice(0, 160)}`) : ""}`
    }
    return raw
  }
  const decoder = new StringDecoder("utf8")
  let held = ""
  return new Transform({
    transform(chunk, _encoding, done) {
      const lines = (held + decoder.write(chunk)).split("\n")
      held = lines.pop()
      done(null, lines.map((text) => `${line(text)}\n`).join(""))
    },
    flush(done) {
      const rest = held + decoder.end()
      done(null, rest ? line(rest) : "")
    },
  })
}
