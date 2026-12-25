// OpenCode 2.4.5 draws its home-screen wordmark in three forms, by the terminal's width, and ghost's start screen
// takes the place of each (packages/brand/src/screen.js findHomeLogo). The drawings below are OpenCode's own: its
// `ET` and `Y0` constants and the `kW` component that draws them, read from the @opencode/cli-linux-x64 2.4.5
// binary on 2026-12-23. kW draws each character as a text of its own, "_" as a space, "^" and "~" as "▀", and:
//   44 columns or more  one row per line of ET.left, its right half beside it (4 rows, 39 wide)
//   22 to 43 columns    ET.left without its first line, then ET.right under it (7 rows, 19 wide)
//   under 22 columns    Y0.right without its first line (3 rows, 4 wide)
//   under 12 rows       nothing
import assert from "node:assert/strict"
import { test } from "node:test"
import { findHomeLogo, findWordmark, isHomeLogo } from "../src/screen.js"

const ET = {
  left: ["                   ", "█▀▀█ █▀▀█ █▀▀█ █▀▀▄", "█__█ █__█ █^^^ █__█", "▀▀▀▀ █▀▀▀ ▀▀▀▀ ▀~~▀"],
  right: ["             ▄     ", "█▀▀▀ █▀▀█ █▀▀█ █▀▀█", "█___ █__█ █__█ █^^^", "▀▀▀▀ ▀▀▀▀ ▀▀▀▀ ▀▀▀▀"],
}
const Y0 = { right: ["    ", "█▀▀█", "█__█", "▀▀▀▀"] }

const box = (props, ...children) => ({ ...props, getChildren: () => children, plainText: undefined })
const drawn = (ch) => (ch === "_" ? " " : ch === "^" || ch === "~" ? "▀" : ch)
const text = (ch) => ({ plainText: drawn(ch), height: 1, width: 1, getChildren: () => [] })
const chars = (line) => box({ height: 1, width: line.length }, ...[...line].map(text))

// kW's own box, as OpenCode lays it out at a terminal's width.
function wordmark(columns) {
  if (columns < 22) return box({ height: 3, width: 4 }, ...Y0.right.slice(1).map(chars))
  if (columns < 44) return box({ height: 7, width: 19 }, ...ET.left.slice(1).map(chars), ...ET.right.map(chars))
  return box({ height: 4, width: 39 }, ...ET.left.map((line, at) => box({ height: 1, width: 39 }, chars(line), chars(ET.right[at]))))
}
// The home screen around it: the wordmark in a box of its own, in a column with the prompt.
function home(columns) {
  const holder = box({ height: wordmark(columns).height, width: wordmark(columns).width, id: "holder" }, wordmark(columns))
  const prompt = { placeholder: 'Ask anything… "Fix a TODO in the codebase"', focusable: true, height: 1, width: 40, getChildren: () => [] }
  const column = box({ height: 30, width: columns }, box({ height: 3, width: 1 }), holder, box({ height: 4, width: 40 }, prompt))
  return { root: box({ height: 36, width: columns }, column), holder }
}

test("the home logo is found at every width OpenCode draws it", () => {
  for (const columns of [120, 80, 44, 43, 30, 22, 21, 12]) {
    const { root, holder } = home(columns)
    assert.equal(findHomeLogo(root), holder, `${columns} columns`)
  }
})

test("the wide wordmark is still found the way it was; the narrow and tiny ones only by the new search", () => {
  const wide = home(120)
  assert.equal(findWordmark(wide.root), wide.holder)
  assert.equal(findWordmark(home(40).root), null)
  assert.equal(findWordmark(home(20).root), null)
})

test("anything else is not the home logo", () => {
  // The narrow drawing with its right half ("code") missing, or the left half twice.
  assert.equal(isHomeLogo(box({ height: 7, width: 19 }, ...ET.left.slice(1).map(chars), ...ET.left.map(chars))), false)
  // Another four-by-three block drawing.
  assert.equal(isHomeLogo(box({ height: 3, width: 4 }, ...["▄▄▄▄", "████", "▀▀▀▀"].map(chars))), false)
  // The tiny mark with words beside it.
  assert.equal(isHomeLogo(box({ height: 3, width: 12 }, wordmark(20), chars("opencode"))), false)
  // The narrow drawing in a box that also holds the prompt.
  const prompt = { placeholder: "Ask anything", focusable: true, height: 1, width: 19, getChildren: () => [] }
  assert.equal(isHomeLogo(box({ height: 7, width: 19 }, wordmark(30), prompt)), false)
  // Too tall or too wide for any of OpenCode's drawings.
  assert.equal(isHomeLogo(box({ height: 9, width: 19 }, wordmark(30), chars("    "), chars("    "))), false)
  assert.equal(isHomeLogo(box({ height: 7, width: 60 }, wordmark(30))), false)
  assert.equal(isHomeLogo(null), false)
})
