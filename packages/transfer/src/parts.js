// A session's whole history cut into parts to send (packages/account/src/history.js): every turn with its tool
// calls, scrubbed, as gzip of JSON Lines. One session of a year is a file of gigabytes that keeps growing, so:
//
//   settled    a part that is full is never read or sent again. It ends where a turn begins, and the byte
//              offset of that turn in the source is where the next read starts.
//   open       the last part: what follows the settled ones, with the turns that may still change (a tool
//              call waiting for its result). It is cut again each time the source has grown.
//
// The cut depends on the source and on `ends`, the turn each sent part ended at: reading on from a kept offset
// gives the same parts as reading it all again. Without `ends` a last turn that grew past the limit would move to
// a new part and leave the one already sent shorter than the store has it, which the store refuses for ever.
//
// A line is { n, role, at, text, tools: [{ name, input, output, ok }] }, n counting the session's turns from 0.
// The first line of a main part 1 is the head: { history: 1, tool, id, cwd, model, started, label, continues }.

import crypto from "node:crypto"
import zlib from "node:zlib"
import { redact } from "../../session/src/index.js"
import { READERS } from "./read.js"

// raw: a part's size before compression; text, tool: the most kept of a turn's words and of one tool input or
// output (longer ones keep their head and tail); wait: how many later turns a tool call may wait for its
// result; turn: the most one turn may weigh, its tool calls cut harder past it.
export const PART_LIMITS = { raw: 2 * 1024 * 1024, text: 20_000, tool: 4_000, subagentTool: 2_000, wait: 40, turn: 8 * 1024 * 1024 }
const MARGIN = 8192 // masked together with what is kept, so a cut never leaves half a secret

// At most `max` characters of a text, its secrets masked: the head and the tail of a longer one.
export function keep(text, max) {
  if (text == null) return text
  const whole = String(text)
  if (whole.length <= max + MARGIN) {
    const clean = redact(whole, Number.MAX_SAFE_INTEGER)
    if (clean.length <= max) return clean
    const head = Math.ceil(max * 0.75)
    return `${clean.slice(0, head)}\n… ${clean.length - max} characters cut …\n${clean.slice(clean.length - (max - head))}`
  }
  const head = Math.ceil(max * 0.75)
  const first = redact(whole.slice(0, head + MARGIN), Number.MAX_SAFE_INTEGER).slice(0, head)
  const last = redact(whole.slice(-(max - head) - MARGIN), Number.MAX_SAFE_INTEGER).slice(-(max - head))
  return `${first}\n… ${whole.length - max} characters cut …\n${last}`
}

export function lineOf(turn, n, { text = PART_LIMITS.text, tool = PART_LIMITS.tool } = {}) {
  const make = (most) => JSON.stringify({ n, role: turn.role, at: turn.at ?? null, text: keep(turn.text, text), tools: turn.tools.map((entry) => ({ name: entry.name, input: keep(entry.input, most), output: keep(entry.output, most), ok: entry.ok })) })
  const line = make(tool)
  return line.length <= PART_LIMITS.turn ? line : make(200)
}

const pack = ({ part, firstTurn, lines, turns }) => {
  const body = zlib.gzipSync(lines.join("\n"), { level: 6 })
  return { part, firstTurn, turns, body, sha256: crypto.createHash("sha256").update(body).digest("hex") }
}

// Whether part `part` ends before turn `n`: one before the last sent ends just where it did, the last sent never sooner.
const cutsAt = (ends, part, n, full) => {
  const end = ends[part - 1] ?? 0
  return part < ends.length ? n === end || (full && n > end) : full && n >= end
}

// Turns already whole (a ghost session's own log) cut into parts: every one of them, the last one open.
export function partsOfTurns(turns, { head = null, limits = PART_LIMITS, caps = {}, ends = [] } = {}) {
  const out = []
  let open = { part: 1, firstTurn: 0, lines: head ? [JSON.stringify(head)] : [], turns: 0, bytes: 0 }
  turns.forEach((turn, n) => {
    const line = lineOf(turn, n, caps)
    if (open.turns && cutsAt(ends, open.part, n, open.bytes + line.length > limits.raw)) {
      out.push(pack(open))
      open = { part: open.part + 1, firstTurn: n, lines: [], turns: 0, bytes: 0 }
    }
    open.lines.push(line)
    open.turns++
    open.bytes += line.length
  })
  if (open.turns) out.push(pack(open))
  return out
}

// A source file's records cut into parts as they are read. `from`: where an earlier read left off:
// { offset, turn, part } (its last settled part's end). push(record, offset) per record; `settled` holds the parts
// full so far (take them out); open() is the last part now, or null when there is nothing in it.
export function createCutter({ tool, sidechain = false, from = null, head = null, limits = PART_LIMITS, caps = {}, ends = [] }) {
  const reader = READERS[tool](sidechain ? { sidechain: true } : {})
  const starts = [] // beside the reader's turns: { offset, clean }
  const settled = []
  let n = from?.turn ?? 0 // the next turn's number
  let open = { part: from?.part ?? 1, firstTurn: n, lines: [], turns: 0, bytes: 0, offset: from?.offset ?? 0 }
  const size = (turn) => (turn ? `${turn.text.length}/${turn.tools.length}` : "")
  const whole = (turn) => turn.tools.every((entry) => entry.output != null)

  const add = (target, turn, number) => {
    const line = lineOf(turn, number, caps)
    target.lines.push(line)
    target.turns++
    target.bytes += line.length
  }
  const headed = (target) => (target.part === 1 && head ? { ...target, lines: [JSON.stringify(head(reader.done().source)), ...target.lines] } : target)

  return {
    settled,
    push(record, offset) {
      const { turns } = reader.done()
      const before = turns.length
      const last = turns.at(-1)
      const was = size(last)
      reader.push(record)
      // A turn is a clean place to start reading again when its first record changed no turn before it.
      for (let i = before; i < turns.length; i++) starts.push({ offset, clean: i === before && size(last) === was })
      let ready = 0
      while (ready < turns.length - 1 && (whole(turns[ready]) || turns.length - 1 - ready > limits.wait)) ready++
      for (let i = 0; i < ready; i++) {
        const start = starts.shift()
        if (open.turns && start.clean && cutsAt(ends, open.part, n, open.bytes >= limits.raw)) {
          settled.push({ ...pack(headed(open)), next: { offset: start.offset, turn: n, part: open.part + 1 } })
          open = { part: open.part + 1, firstTurn: n, lines: [], turns: 0, bytes: 0, offset: start.offset }
        }
        add(open, turns[i], n++)
      }
      if (ready) reader.prune(0, turns.length - ready)
    },
    open() {
      const now = { ...open, lines: [...open.lines] }
      reader.done().turns.forEach((turn, i) => add(now, turn, n + i))
      return now.turns ? pack(headed(now)) : null
    },
    get turns() {
      return n + reader.done().turns.length
    },
  }
}

// A part's lines, parsed.
export function linesOf(body) {
  return zlib.gunzipSync(body).toString("utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line))
}
