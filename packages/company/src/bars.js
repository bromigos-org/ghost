// A small chart in an answer: a code block marked `bars`, one "label  number" on a line, which reads as it is where
// nothing draws it (`ghost run`, a phone, a copied text). ghost's screen draws each number as a bar beside it, with
// /evaluate's blocks. A line with no number at its end is a heading or a note and stays as it is.
//   barLines(text, { columns, unicode, measure })   the lines to show, or null when nothing in it is a chart

import { BLOCKS, cells } from "./evaluate.js"

const LINE = /^\s*(\S.*?)(?::|\s)\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)(\s?%|\s[\p{L}/$€£]{1,12})?\s*$/u
const MOST_LINES = 60

export function barLines(text, { columns = 80, unicode = true, measure = (one) => [...one].length } = {}) {
  const rows = String(text ?? "").replace(/[^\S\n]+$/gm, "").replace(/\n+$/, "").split("\n").map((line) => {
    const clean = line.replace(/[\p{Cc}\p{Cf}]+/gu, " ")
    const found = LINE.exec(clean)
    return found ? { label: found[1].trim(), value: Number(found[2].replaceAll(",", "")), said: `${found[2]}${found[3] ?? ""}` } : { note: clean }
  })
  const drawn = rows.filter((row) => row.label)
  if (!drawn.length || rows.length > MOST_LINES) return null
  const label = Math.max(...drawn.map((row) => measure(row.label)))
  const said = Math.max(...drawn.map((row) => measure(row.said)))
  const room = Math.min(40, columns - label - said - 4)
  if (room < 4) return null
  // Percentages are shares of a hundred; anything else is measured against the longest.
  const most = drawn.every((row) => row.said.endsWith("%") && row.value <= 100) ? 100 : Math.max(...drawn.map((row) => row.value))
  const { full } = unicode ? BLOCKS.unicode : BLOCKS.ascii
  const pad = (one, width) => one + " ".repeat(width - measure(one))
  return rows.map((row) => (row.label ? `${pad(row.label, label)}  ${pad(full.repeat(cells(row.value, most, room)), room)}  ${" ".repeat(said - measure(row.said))}${row.said}` : row.note))
}
