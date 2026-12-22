// Recognising OpenCode's home-screen wordmark among the TUI's parts (packages/brand/src/screen.js): only its own box,
// never a box around it that holds anything else, and nothing at all when the drawing is not the one ghost knows.
import assert from "node:assert/strict"
import { test } from "node:test"
import { findWordmark, isWordmark, textOf } from "../src/screen.js"

// A node of a pretend TUI tree: a box with children, or a one-character text.
const box = (props, ...children) => ({ ...props, getChildren: () => children, plainText: undefined })
const text = (ch) => ({ plainText: ch, height: 1, width: 1, getChildren: () => [] })
const row = (line) => box({ height: 1, width: line.length }, ...[...line].map(text))
const LOGO = ["                   ", "█▀▀█ █▀▀█ █▀▀█ █▀▀▄", "█  █ █  █ █▀▀▀ █  █", "▀▀▀▀ █▀▀▀ ▀▀▀▀ ▀▀▀▀"]
const logo = () => box({ height: 4, width: 39, id: "logo" }, box({ height: 4, width: 39 }, ...LOGO.map(row)))

test("the wordmark's own box is found, not the column around it", () => {
  const mark = logo()
  const prompt = box({ height: 7, width: 75 }, row("Ask anything…"))
  const column = box({ height: 41, width: 160 }, box({ height: 13, width: 1 }), mark, prompt)
  const root = box({ height: 44, width: 160 }, column)
  assert.equal(findWordmark(root), mark)
  assert.match(textOf(mark).replace(/\s/g, ""), /^█▀▀██▀▀█/)
})

test("a small box holding the wordmark and words is not the wordmark; another drawing is nothing", () => {
  const mixed = box({ height: 5, width: 50 }, logo(), row("Ask anything"))
  assert.equal(isWordmark(mixed), false)
  const other = box({ height: 4, width: 39 }, ...["▄▄▄▄ ▄▄▄▄", "████ ████", "▀▀▀▀ ▀▀▀▀"].map(row))
  assert.equal(findWordmark(box({ height: 44, width: 160 }, other)), null)
  const tall = box({ height: 7, width: 39 }, ...LOGO.map(row), ...LOGO.slice(1).map(row))
  assert.equal(isWordmark(tall), false, "a stacked narrow-terminal drawing is left alone")
  assert.equal(findWordmark(null), null)
})

test("a box holding the wordmark and an empty prompt (its words only a placeholder) is not the wordmark", () => {
  const empty = { placeholder: "Ask anything…", focusable: true, height: 1, width: 40, getChildren: () => [] }
  const both = box({ height: 5, width: 45 }, logo(), empty)
  assert.equal(isWordmark(both), false)
  const mark = logo()
  assert.equal(findWordmark(box({ height: 44, width: 160 }, box({ height: 5, width: 45 }, mark, empty))), mark)
})

test("a box whose parts go deeper than ghost looks is not taken for the wordmark", () => {
  let deep = { placeholder: "", focusable: true, height: 1, width: 40, getChildren: () => [] }
  for (let i = 0; i < 9; i++) deep = box({ height: 1, width: 40 }, deep)
  assert.equal(isWordmark(box({ height: 5, width: 45 }, logo(), deep)), false)
})
