// ghost's start screen at every width (packages/brand/src/start.js): the ghost and its name, ghost's version, the
// company, the Lead and the /tickets and /fleet hints are always there, and no row is wider than the room OpenCode's
// home screen leaves (its width less 2 columns each side, 1 under 44 columns).
import assert from "node:assert/strict"
import { test } from "node:test"
import { ART } from "../src/art.js"
import { widthOf } from "../src/epilogue.js"
import { startScreen } from "../src/start.js"

const LEAD = { glyph: "◆", tone: "accent", name: "Lead · VECTOR" }
const words = (row) => row.map((part) => part.text).join("")
const room = (columns) => columns - (columns < 44 ? 2 : 4)

test("everything the start screen names is there, and fits, from 160 columns down to 14", () => {
  for (const company of ["Bromigos", null, "A company with a very long name indeed, longer than any terminal row"]) {
    for (let columns = 160; columns >= 14; columns--) {
      const screen = startScreen({ columns, rows: 30, version: "0.1.26", company, lead: LEAD })
      const art = ART[screen.art].unicode.lines
      const all = screen.rows.map(words).join("\n")
      const where = `${columns} columns, company ${company}`
      for (const line of [...art, ...screen.rows.map(words)]) assert.ok(widthOf(line.trimEnd()) <= room(columns), `${where}: "${line}" is wider than ${room(columns)}`)
      assert.ok(art.join("").includes(">_"), `${where}: the ghost`)
      assert.match(art.join("") + all, /ghost/, `${where}: the name`)
      assert.match(all, /0\.1\.26/, `${where}: the version`)
      assert.match(all, /◆ Lead · VECTOR|◆ Lead/, `${where}: the Lead`)
      assert.match(all, /\/tickets/, `${where}: /tickets`)
      assert.match(all, /\/fleet/, `${where}: /fleet`)
      if (company) assert.match(all, /Bromigos|A company/, `${where}: the company`)
      assert.doesNotMatch(all, /opencode|2\.4\.5/i, where)
    }
  }
})

test("a wide terminal gets the whole of it on two lines under the ghost; a narrow one the small ghost; a tiny one the one-line mark", () => {
  const wide = startScreen({ columns: 120, rows: 36, version: "0.1.26", company: "Bromigos", lead: LEAD })
  assert.equal(wide.art, "medium")
  assert.deepEqual(wide.rows.map(words), ["ghost 0.1.26 · Bromigos  ◆ Lead · VECTOR", "/tickets open cards   /fleet the fleet, live   ctrl+p everything else"])
  assert.equal(startScreen({ columns: 60, rows: 20, version: "0.1.26", company: null, lead: LEAD }).rows.map(words).at(-1), "/tickets open cards   /fleet the fleet, live")
  assert.equal(startScreen({ columns: 40, rows: 20, version: "0.1.26", company: null, lead: LEAD }).art, "narrow")
  assert.equal(startScreen({ columns: 20, rows: 20, version: "0.1.26", company: null, lead: LEAD }).art, "narrow")
  assert.equal(startScreen({ columns: 16, rows: 20, version: "0.1.26", company: null, lead: LEAD }).art, "tiny")
})

test("the commands are marked as commands, the Lead's mark has its own colour", () => {
  const { rows } = startScreen({ columns: 120, rows: 36, version: "0.1.26", company: null, lead: LEAD })
  const parts = rows.flat()
  assert.deepEqual(parts.filter((part) => part.tone === "info").map((part) => part.text), ["/tickets", "/fleet", "ctrl+p"])
  assert.deepEqual(parts.find((part) => part.text === "◆"), { text: "◆", tone: "accent" })
})

test("under 12 rows OpenCode draws no wordmark, and the start screen is empty too", () => {
  assert.deepEqual(startScreen({ columns: 120, rows: 11, version: "0.1.26", company: null, lead: LEAD }), { art: null, rows: [] })
})

test("a version that can't be read still names ghost", () => {
  const { rows } = startScreen({ columns: 120, rows: 36, version: null, company: null, lead: LEAD })
  assert.match(rows.map(words)[0], /^ghost  ◆ Lead · VECTOR$/)
})
