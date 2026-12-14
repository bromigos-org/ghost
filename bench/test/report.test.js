import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { compare } from "../measure.js"
import { parseArgs } from "../run.mjs"

const REPORT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "report.mjs")
const row = (arm, kase, pass, input = 100, output = 10) => ({ arm, case: kase, pass, stuck: [], loops: 0, tokens: { input, output }, seconds: 10 })

// Three cases, three arms; stop_first loses c1 to baseline only, c2 to both, and keeps c3.
const rows = [
  row("baseline", "c1", true, 1000, 100),
  row("baseline", "c2", true, 1000, 100),
  row("baseline", "c3", false, 1000, 100),
  row("guard", "c1", false, 500, 50),
  row("guard", "c2", false, 500, 50),
  row("guard", "c2", true, 500, 50), // passed once in two runs: a pass for the case
  row("guard", "c3", true, 500, 50),
  row("stop_first", "c1", false, 200, 20),
  row("stop_first", "c2", false, 200, 20),
  row("stop_first", "c3", true, 200, 20),
]

test("the b1 comparison report: per-arm passes, the cases stop_first lost against baseline and guard, token totals", () => {
  const report = compare(rows)
  assert.equal(report.arm, "stop_first")
  const arms = Object.fromEntries(report.arms.map((a) => [a.arm, a]))
  assert.deepEqual(Object.keys(arms), ["baseline", "guard", "stop_first"])
  assert.deepEqual([arms.baseline.passed, arms.guard.passed, arms.stop_first.passed], [2, 2, 1])
  assert.deepEqual([arms.baseline.scored, arms.guard.scored, arms.stop_first.scored], [3, 4, 3])
  assert.deepEqual([arms.baseline.tokens_total, arms.guard.tokens_total, arms.stop_first.tokens_total], [3300, 2200, 660])
  assert.deepEqual(report.lost, { baseline: ["c1", "c2"], guard: ["c2"] })
})

test("a case the judged arm never ran or was not scored on is not lost; unscored rows count for tokens only", () => {
  const report = compare([
    row("baseline", "c1", true),
    row("baseline", "c9", true), // stop_first never ran c9
    row("stop_first", "c1", true),
    { ...row("stop_first", "c2", undefined) }, // no pass: not scored
    row("baseline", "c2", true),
  ])
  assert.deepEqual(report.lost, { baseline: [] })
  const stop = report.arms.find((a) => a.arm === "stop_first")
  assert.deepEqual([stop.runs, stop.scored, stop.passed, stop.tokens_total], [2, 1, 1, 220])
})

test("any arm can be judged against the others", () => {
  assert.deepEqual(compare(rows, { arm: "guard" }).lost, { baseline: ["c1"], stop_first: [] })
})

test("each row names its case: --case, else the normalized task file path", () => {
  const base = ["--dir", ".", "--task-file", "./tasks/fix-parser.md", "--model", "hive", "--arm", "stop_first"]
  assert.equal(parseArgs(base).case, "tasks/fix-parser.md")
  assert.equal(parseArgs([...base, "--case", "c7"]).case, "c7")
})

test("same-named task files in distinct directories keep separate lost passes", () => {
  const taskCase = (taskFile) =>
    parseArgs(["--dir", ".", "--task-file", taskFile, "--model", "hive", "--arm", "stop_first"]).case
  const a = taskCase("cases/a/task.md")
  const b = taskCase("cases/b/task.md")
  const report = compare([
    row("baseline", a, true),
    row("stop_first", a, false),
    row("baseline", b, true),
    row("stop_first", b, true),
  ])
  assert.deepEqual(report.lost, { baseline: ["cases/a/task.md"] })
})

test("the report command reads row files and prints the comparison", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bench-report-"))
  try {
    const a = path.join(dir, "rows.jsonl")
    const b = path.join(dir, "one.json")
    fs.writeFileSync(a, rows.slice(0, -1).map((r) => JSON.stringify(r)).join("\n") + "\n\n")
    fs.writeFileSync(b, `${JSON.stringify(rows.at(-1))}\n`)
    const out = JSON.parse(execFileSync(process.execPath, [REPORT, a, b], { encoding: "utf8" }))
    assert.deepEqual(out.lost, { baseline: ["c1", "c2"], guard: ["c2"] })
    assert.equal(out.arms.find((x) => x.arm === "stop_first").tokens_total, 660)
    assert.deepEqual(out.arms.map(({ arm, passed, tokens_total }) => [arm, passed, tokens_total]), [
      ["baseline", 2, 3300],
      ["guard", 2, 2200],
      ["stop_first", 1, 660],
    ])
    assert.deepEqual(JSON.parse(execFileSync(process.execPath, [REPORT, "--arm", "guard", a, b], { encoding: "utf8" })).lost, { baseline: ["c1"], stop_first: [] })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("the report command includes both comparison arms even when one has no scored rows", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bench-report-"))
  try {
    const file = path.join(dir, "rows.jsonl")
    const partial = [row("baseline", "c1", true), row("guard", "c1", undefined), row("stop_first", "c1", false)]
    fs.writeFileSync(file, partial.map((entry) => JSON.stringify(entry)).join("\n"))
    const out = JSON.parse(execFileSync(process.execPath, [REPORT, file], { encoding: "utf8" }))
    assert.deepEqual(out.lost, { baseline: ["c1"], guard: [] })
    assert.deepEqual(out.arms.map(({ passed, tokens_total }) => [passed, tokens_total]), [[1, 110], [null, 110], [0, 110]])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
