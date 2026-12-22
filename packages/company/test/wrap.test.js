// Words onto lines: whole words where they fit, and always moving on, however narrow the line.
import assert from "node:assert/strict"
import { test } from "node:test"
import { wrapLines } from "../src/index.js"

// Terminal cells: a CJK character or an emoji takes two.
const cells = (text) => [...text].reduce((n, letter) => n + (/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]|\p{Extended_Pictographic}/u.test(letter) ? 2 : 1), 0)

test("whole words onto the next line, never cut off", () => {
  assert.deepEqual(wrapLines("Lab machines are full: at least 17 jobs wait", 20), ["Lab machines are", "full: at least 17", "jobs wait"])
  assert.deepEqual(wrapLines("short", 20), ["short"])
  assert.deepEqual(wrapLines("  spaced   out  ", 20), ["spaced out"])
  assert.deepEqual(wrapLines("", 20), [])
})

test("a word longer than the line is cut across lines", () => {
  assert.deepEqual(wrapLines("abcdefghij", 4), ["abcd", "efgh", "ij"])
})

test("width 1, and 0: a character a line, and it ends", () => {
  assert.deepEqual(wrapLines("ab c", 1), ["a", "b", "c"])
  assert.deepEqual(wrapLines("ab", 0), ["a", "b"])
})

test("a wide character that doesn't fit: on a line of its own, and it ends", () => {
  assert.deepEqual(wrapLines("漢字 ok", 1, cells), ["漢", "字", "o", "k"])
  assert.deepEqual(wrapLines("a漢b", 2, cells), ["a", "漢", "b"])
  assert.deepEqual(wrapLines("👻 x", 4, cells), ["👻 x"])
  assert.deepEqual(wrapLines("👻👻 x", 3, cells), ["👻", "👻", "x"])
})
