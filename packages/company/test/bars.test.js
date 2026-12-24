import assert from "node:assert/strict"
import { test } from "node:test"
import { barLines } from "../src/index.js"

test("a chart in an answer: each number beside its bar, notes as they are", () => {
  assert.deepEqual(barLines("Merged this week\nMon  12\nTuesday: 6 PRs\nWed  0\n", { columns: 40 }), ["Merged this week", `Mon      ${"█".repeat(24)}     12`, `Tuesday  ${"█".repeat(12)}${" ".repeat(12)}  6 PRs`, `Wed      ${" ".repeat(24)}      0`])
  const [, half] = barLines("a  25%\nb  50%", { columns: 60, unicode: false })
  assert.equal(half, `b  ${"#".repeat(20)}${" ".repeat(20)}  50%`, "a percentage is a share of a hundred")
  assert.match(barLines("tokens  1,234,567\nother  2.5", { columns: 60 })[1], /^other +█ +2\.5$/)
  assert.deepEqual(barLines("a\x1b[2J  3", { columns: 40, unicode: false })[0].includes("\x1b"), false)
})

test("no chart: the block stays OpenCode's", () => {
  assert.equal(barLines("just words\nand more"), null)
  assert.equal(barLines(""), null)
  assert.equal(barLines("a  1", { columns: 6 }), null, "no room")
  assert.equal(barLines("a  1\n".repeat(61)), null, "too long")
  assert.equal(barLines("loss  -5"), null, "below nothing is not drawn")
})
