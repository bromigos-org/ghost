import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { test } from "node:test"
import { ART, banner, contrast, costWords, MARKS, modelParts, opencodeTheme, painter, TEXT_TOKENS, TOKENS } from "../src/index.js"
import { JOB_IDS } from "../../jobs/src/index.js"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..")
const ESC = /\x1b\[/

test("every text token reads at 4.5:1 or more on the canvas and the raised surfaces, dark and light", () => {
  for (const mode of ["dark", "light"])
    for (const token of TEXT_TOKENS)
      for (const surface of ["canvas", "s1", "s2"]) {
        const ratio = contrast(TOKENS[mode][token], TOKENS[mode][surface])
        assert.ok(ratio >= 4.5, `${mode} ${token} on ${surface}: ${ratio.toFixed(2)}`)
      }
  assert.deepEqual(Object.keys(TOKENS.dark).sort(), Object.keys(TOKENS.light).sort())
})

test("the OpenCode theme names every part, each by a token that exists in both modes", () => {
  const theme = opencodeTheme()
  const parts = ["primary", "secondary", "accent", "error", "warning", "success", "info", "text", "textMuted", "background", "backgroundPanel", "backgroundElement", "border", "borderActive", "borderSubtle", "diffAdded", "diffRemoved", "diffContext", "diffHunkHeader", "diffHighlightAdded", "diffHighlightRemoved", "diffAddedBg", "diffRemovedBg", "diffContextBg", "diffLineNumber", "diffAddedLineNumberBg", "diffRemovedLineNumberBg", "markdownText", "markdownHeading", "markdownLink", "markdownLinkText", "markdownCode", "markdownBlockQuote", "markdownEmph", "markdownStrong", "markdownHorizontalRule", "markdownListItem", "markdownListEnumeration", "markdownImage", "markdownImageText", "markdownCodeBlock", "syntaxComment", "syntaxKeyword", "syntaxFunction", "syntaxVariable", "syntaxString", "syntaxNumber", "syntaxType", "syntaxOperator", "syntaxPunctuation"]
  for (const part of parts) {
    const value = theme.theme[part]
    assert.ok(value, part)
    assert.match(theme.defs[value.dark], /^#[0-9a-f]{6}$/, `${part} dark`)
    assert.match(theme.defs[value.light], /^#[0-9a-f]{6}$/, `${part} light`)
  }
})

test("each size of the art is a rectangle, its colour map the same shape, and the sizes fit their widths", () => {
  const widths = { wide: 64, medium: 40, narrow: 20, tiny: 12 }
  const heights = { wide: 7, medium: 5, narrow: 3, tiny: 1 }
  for (const [size, kinds] of Object.entries(ART))
    for (const [kind, { lines, map }] of Object.entries(kinds)) {
      const width = Array.from(lines[0]).length
      assert.ok(width <= widths[size] && lines.length <= heights[size], `${size} ${kind} is ${width}x${lines.length}`)
      assert.equal(map.length, lines.length, `${size} ${kind} map rows`)
      lines.forEach((line, row) => {
        assert.equal(Array.from(line).length, width, `${size} ${kind} row ${row}`)
        assert.equal(Array.from(map[row]).length, width, `${size} ${kind} map row ${row}`)
        assert.match(map[row], /^[GFWT.]+$/)
      })
      if (kind === "ascii") assert.ok(lines.every((line) => /^[\x20-\x7e]*$/.test(line)), `${size} ascii is ASCII`)
    }
})

test("the banner picks the largest art that fits, and is plain text with no colour", () => {
  const plain = { depth: "none", mode: "dark", unicode: true }
  for (const [columns, size] of [[120, "wide"], [50, "medium"], [30, "narrow"], [12, "tiny"]]) {
    const text = banner({ columns, term: plain })
    assert.ok(!ESC.test(text), "no escape codes")
    assert.ok(text.split("\n").every((line) => Array.from(line).length <= columns), `${columns} columns`)
    assert.equal(text.split("\n").length, ART[size].unicode.lines.length)
  }
  assert.match(banner({ columns: 30, term: { ...plain, unicode: false } }), /ghost/)
  assert.ok(ESC.test(banner({ columns: 120, term: { depth: "16", mode: "dark", unicode: true } })))
  assert.ok(!ESC.test(painter({ depth: "none", mode: "dark" })("ok", "done")))
})

test("every job has one mark of one cell, none twice, and only the Lead uses the accent", () => {
  assert.deepEqual(Object.keys(MARKS).sort(), [...JOB_IDS].sort())
  const glyphs = Object.values(MARKS).map((mark) => mark.glyph)
  assert.equal(new Set(glyphs).size, glyphs.length)
  for (const [job, mark] of Object.entries(MARKS)) {
    assert.equal(Array.from(mark.glyph).length, 1, job)
    const code = mark.glyph.codePointAt(0)
    assert.ok(code < 0x1100 || (code >= 0x2000 && code < 0x2e80), `${job}: ${mark.glyph} is not a wide character`)
    assert.match(mark.ascii, /^[\x21-\x7e]$/)
    assert.equal(mark.tone === "accent", job === "lead", job)
    assert.ok(["accent", "accentText", "info", "ink2"].includes(mark.tone), `${job}: a mark's colour is who, never a state`)
  }
})

test("a model's display name says who pays, and the cost reads in words until there is one", () => {
  assert.deepEqual(modelParts("chatgpt-main · ChatGPT plan"), { model: "chatgpt-main", payer: "ChatGPT plan", billing: "flat" })
  assert.deepEqual(modelParts("local-coder · own model"), { model: "local-coder", payer: "own model", billing: "free" })
  assert.deepEqual(modelParts("gemini-long · Gemini API"), { model: "gemini-long", payer: "Gemini API", billing: "per token" })
  assert.deepEqual(modelParts("gpt-6.3-astra"), { model: "gpt-6.3-astra", payer: null, billing: "unknown" })
  assert.equal(costWords("flat", 0), "$0 extra")
  assert.equal(costWords("free", 0), "free")
  assert.equal(costWords("per token", 0.0421), "$0.042")
  assert.equal(costWords("unknown", 0), "cost unknown")
})

test("OpenCode loads the TUI plugin from the adapter package", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "adapters/opencode/package.json"), "utf8"))
  assert.equal(pkg.exports["./tui"], "./tui.jsx")
  assert.ok(fs.existsSync(path.join(ROOT, "adapters/opencode/tui.jsx")))
  const files = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).files
  assert.ok(files.includes("adapters/opencode/tui.jsx"), "the package ships it")
})
