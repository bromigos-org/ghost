// A session's whole history in parts: nothing lost, secrets masked, and the same parts however often it was read.
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { createCutter, keep, linesOf, partsOfTurns, readClaudeCode, readRecords } from "../src/index.js"
import { tempDir } from "../../../test/temp.js"
import { GH_TOKEN, jsonl, OPENAI_KEY } from "./fixtures.js"

const at = (i) => new Date(Date.UTC(2026, 11, 1) + i * 1000).toISOString()

// A Claude Code session in its own shape: an ask, then rounds of a tool call in one record and its result in
// the next, some results late or never, some records holding two blocks.
function records(turns) {
  const out = []
  const base = { sessionId: "6f0c0000-0000-4000-8000-000000000001", cwd: "/work/site", version: "2.1.0" }
  for (let i = 0; i < turns; i++) {
    const call = (id, input) => ({ type: "tool_use", id, name: "Bash", input })
    const result = (id, text) => ({ ...base, type: "user", timestamp: at(i), message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: text }] } })
    const says = (...content) => ({ ...base, type: "assistant", timestamp: at(i), message: { role: "assistant", model: "claude-x", content } })
    if (i % 7 === 0) out.push({ ...base, type: "user", timestamp: at(i), message: { role: "user", content: `ask ${i}` } })
    out.push(says({ type: "text", text: `turn ${i} ${"words ".repeat(i % 30)}` }))
    out.push(i % 5 === 0 ? says(call(`c${i}`, { command: `ls ${i}` }), { type: "text", text: `and ${i}` }) : says(call(`c${i}`, { command: `ls ${i}` })))
    if (i % 11 === 3) continue // never answered
    if (i % 13 === 4) out.push(says(call(`d${i}`, { command: "second" })), result(`d${i}`, "ok"))
    out.push(result(`c${i}`, `out ${i} ${"x".repeat((i * 37) % 900)}`))
  }
  return out
}

const limits = { raw: 6000, wait: 10, text: 20_000, tool: 4000 }
const cutAll = (file, options = {}) => {
  const cutter = createCutter({ tool: "claude-code", limits, head: (source) => ({ history: 1, id: source.id }), ...options })
  readRecords(file, (record, offset) => cutter.push(record, offset), { start: options.from?.offset ?? 0 })
  return cutter
}

test("every turn is in the parts once, in order, with its calls and results; the head is the first line", () => {
  const dir = tempDir("parts-")
  const file = jsonl(path.join(dir, "a.jsonl"), records(200))
  const cutter = cutAll(file)
  const parts = [...cutter.settled, cutter.open()]
  assert.ok(parts.length > 5, `${parts.length} parts`)
  const lines = parts.flatMap((part) => linesOf(part.body))
  assert.deepEqual(lines.shift(), { history: 1, id: "6f0c0000-0000-4000-8000-000000000001" })
  const whole = readClaudeCode(file).turns
  assert.deepEqual(lines.map((line) => [line.n, line.role, line.text, line.tools.map((tool) => [tool.name, tool.input])]), whole.map((turn, n) => [n, turn.role, turn.text, turn.tools.map((tool) => [tool.name, tool.input])]))
  assert.equal(lines.flatMap((line) => line.tools).filter((tool) => tool.output != null).length, whole.flatMap((turn) => turn.tools).filter((tool) => tool.output != null).length)
  assert.deepEqual(parts.map((part) => part.firstTurn), parts.map((_, i) => parts.slice(0, i).reduce((sum, part) => sum + part.turns, 0)))
  assert.equal(cutter.turns, whole.length)
  fs.rmSync(dir, { recursive: true, force: true })
})

test("read on from any settled part's end, however the file grew, the parts are the same as read in one go", () => {
  const dir = tempDir("parts-")
  const all = records(200)
  const file = jsonl(path.join(dir, "a.jsonl"), all)
  const one = cutAll(file)
  const want = [...one.settled, one.open()].map((part) => part.sha256)
  for (const step of [1, 3, 17, 90]) {
    const growing = path.join(dir, `grow-${step}.jsonl`)
    fs.writeFileSync(growing, "")
    let from = null
    const settled = []
    let open = null
    for (let i = 0; i < all.length; i += step) {
      fs.appendFileSync(growing, all.slice(i, i + step).map((record) => `${JSON.stringify(record)}\n`).join(""))
      const cutter = cutAll(growing, { from })
      for (const part of cutter.settled) {
        settled.push(part.sha256)
        from = part.next
      }
      open = cutter.open()
    }
    assert.deepEqual([...settled, open.sha256], want, `grown ${step} records at a time`)
  }
  fs.rmSync(dir, { recursive: true, force: true })
})

test("what is kept is masked: whole, at the cut, and in the tail", () => {
  assert.equal(keep(`key ${OPENAI_KEY}`, 100), "key [secret]")
  for (const pad of [60, 70, 74, 75, 80, 90, 98]) {
    const long = `${"a ".repeat(pad / 2)}${GH_TOKEN} ${"b ".repeat(9000)}${GH_TOKEN} ${"c ".repeat(pad / 2 - 25)}`
    const kept = keep(long, 100)
    assert.ok(!/ghp_|Z{6}/.test(kept), kept)
    assert.match(kept, /characters cut/)
  }
  assert.equal(keep(null, 10), null)
  const [part] = partsOfTurns([{ role: "assistant", at: at(0), text: "ran it", tools: [{ name: "Bash", input: `{"command":"curl -H 'Cookie: sid=abc123def456'"}`, output: `GITHUB_TOKEN=${GH_TOKEN}`, ok: true }] }])
  const text = JSON.stringify(linesOf(part.body))
  assert.ok(!text.includes(GH_TOKEN) && !text.includes("abc123def456"), text)
})
