import assert from "node:assert/strict"
import { test } from "node:test"
import { runView } from "../bin/run-view.mjs"

const view = async (text, term = { depth: "none", mode: "dark", unicode: true, columns: 80 }) => {
  const stream = runView({ term, info: { "chatgpt-main": { model: "openai/gpt-6.2-sol" } } })
  let out = ""
  stream.on("data", (chunk) => (out += chunk))
  for (const piece of [text.slice(0, 7), text.slice(7)]) stream.write(piece)
  await new Promise((resolve) => stream.end(resolve))
  await new Promise((resolve) => setImmediate(resolve))
  return out
}

test("ghost run shows who works and hands off by crew name, and leaves every other line as it was", async () => {
  const out = await view([
    "\x1b[0m> lead · chatgpt-main",
    '\x1b[0m⚙ \x1b[0mdelegate {"job":"builder","lane":"quick","goal":"Add a\\ntest script.","deliverable":"A commit."} ',
    "> builder-quick · local",
    "⚙ read src/a.js",
    "> someone · x",
    "⚙ delegate {not json}",
    "The answer.",
  ].join("\n"))
  const lines = out.split("\n")
  assert.match(lines[0], /^◆ Lead · VECTOR · /)
  assert.ok(!lines.slice(1).some((text) => /Lead · VECTOR/.test(text)), "said once")
  assert.equal(lines[1], "  → ▣ Builder · Max · quick: Add a test script.")
  assert.match(lines[2], /^▣ Builder · Max · quick · /)
  assert.deepEqual(lines.slice(3), ["⚙ read src/a.js", "> someone · x", "⚙ delegate {not json}", "The answer."])
})

test("the step line in full once, then the mark alone until the job, its model or its plan changes", async () => {
  const lines = (await view(["> lead · chatgpt-main", "one", "> lead · chatgpt-main", "two", "> lead · local", "> builder · local", "> lead · local"].join("\n"))).split("\n")
  assert.deepEqual(lines.slice(1, 3), ["one", "◆ two"], "the mark goes in front of the step's first line")
  assert.match(lines[3], /^◆ Lead · VECTOR · local/)
  assert.match(lines[4], /^▣ Builder · Max · local/)
  assert.match(lines[5], /^◆ Lead · VECTOR · local/)
})

test("a mark held on one stream goes in front of the next line on the other", async () => {
  const { runView, sharedView } = await import("../bin/run-view.mjs")
  const term = { depth: "none", mode: "dark", unicode: true, columns: 80 }
  const shared = sharedView()
  const [steps, answers] = [runView({ term, shared }), runView({ term, shared })]
  let [a, b] = ["", ""]
  steps.on("data", (chunk) => (a += chunk))
  answers.on("data", (chunk) => (b += chunk))
  steps.write("> lead · local\n> lead · local\n")
  await new Promise((resolve) => setImmediate(resolve))
  answers.write("Waiting for the Builder.\n")
  await new Promise((resolve) => setImmediate(resolve))
  assert.match(a, /^◆ Lead · VECTOR · local[^\n]*\n$/)
  assert.equal(b, "◆ Waiting for the Builder.\n")
})

test("without Unicode the marks are their ASCII stand-ins, and colour comes only with a terminal for it", async () => {
  const plain = await view("> lead · chatgpt-main\n", { depth: "none", mode: "dark", unicode: false, columns: 80 })
  assert.match(plain, /^\* Lead · VECTOR · /)
  assert.ok(!plain.includes("\x1b"))
  const coloured = await view("> lead · chatgpt-main\n", { depth: "truecolor", mode: "dark", unicode: true, columns: 80 })
  assert.match(coloured, /\x1b\[38;2;57;255;20m◆\x1b\[0m/)
})
