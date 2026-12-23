// ghost's start screen, laid out for the terminal it is on (drawn by adapters/opencode/tui.jsx in the place of
// OpenCode's home-screen wordmark): the largest ghost that fits, then ghost's version, the company and who answers,
// then where to go next. Every width keeps all of them; what gives way first is the room between them, then the
// longer words, then ctrl+p (OpenCode's own prompt names it too). Pure: rows of { text, tone } parts, tone a colour
// token of packages/brand (the Lead's mark its own).
import { widthOf } from "./epilogue.js"

// The room OpenCode's home screen leaves: its column has 2 columns of padding each side, 1 under 44 columns. Under
// 12 rows it draws no wordmark at all, and the start screen is none either.
const roomOf = (columns) => columns - (columns < 44 ? 2 : 4)
const MIN_ROWS = 12
// The ghost's widths (art.js): medium 40, narrow 16, tiny 10.
const artFor = (room) => (room >= 40 ? "medium" : room >= 16 ? "narrow" : "tiny")

const plain = (text) => ({ text, tone: "ink3" })
const command = (text) => ({ text, tone: "info" })
const lineWidth = (line) => line.reduce((sum, part) => sum + widthOf(part.text), 0)
// The first way of putting them that fits the room; the last one with each line cut to it.
function fit(ways, room) {
  const found = ways.find((lines) => lines.every((line) => lineWidth(line) <= room))
  return found ?? ways.at(-1).map((line) => cut(line, room))
}
function cut(line, room) {
  const out = []
  let left = room
  for (const part of line) {
    const width = widthOf(part.text)
    if (width <= left) {
      out.push(part)
      left -= width
      continue
    }
    let text = ""
    for (const char of part.text) {
      if (widthOf(text + char) > left - 1) break
      text += char
    }
    if (left > 0) out.push({ ...part, text: `${text}…` })
    break
  }
  return out
}

export function startScreen({ columns, rows, version, company, lead }) {
  if (!(rows >= MIN_ROWS)) return { art: null, rows: [] }
  const room = roomOf(columns)
  const name = plain(version ? `ghost ${version}` : "ghost")
  const who = [{ text: lead.glyph, tone: lead.tone }, { text: ` ${lead.name}`, tone: "ink2" }]
  const short = [{ text: lead.glyph, tone: lead.tone }, { text: ` ${lead.name.split(" · ")[0]}`, tone: "ink2" }]
  const firm = company ? [plain(company)] : null
  const about = firm
    ? [[[name, plain(" · "), ...firm, plain("  "), ...who]], [[name, plain(" · "), ...firm], who], [[name], firm, who], [[name], firm, short]]
    : [[[name, plain("  "), ...who]], [[name], who], [[name], short]]
  const next = [
    [[command("/tickets"), plain(" open cards   "), command("/fleet"), plain(" the fleet, live   "), command("ctrl+p"), plain(" everything else")]],
    [[command("/tickets"), plain(" open cards   "), command("/fleet"), plain(" the fleet, live")]],
    [[command("/tickets"), plain(" open cards")], [command("/fleet"), plain(" the fleet, live")]],
    [[command("/tickets"), plain("  "), command("/fleet")]],
    [[command("/tickets")], [command("/fleet")]],
  ]
  return { art: artFor(room), rows: [...fit(about, room), ...fit(next, room)] }
}
