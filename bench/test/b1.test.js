import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { tempDir } from "../../test/temp.js"
import { armOrder, parseB1Args, readCases, runB1 } from "../b1.mjs"
import { measure } from "../measure.js"
import { ARMS } from "../run.mjs"

const B1 = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "b1.mjs")
const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=bench", "-c", "user.email=bench@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" }).trim()

// A repository with two commits: the case's base (the bug: answer.txt says "wrong") and a later one, so a
// checkout at the wrong commit shows.
function repo() {
  const dir = tempDir("b1-repo-")
  git(dir, "init", "-q", "-b", "main")
  fs.writeFileSync(path.join(dir, "answer.txt"), "wrong\n")
  git(dir, "add", ".")
  git(dir, "commit", "-q", "-m", "base")
  const base = git(dir, "rev-parse", "HEAD")
  fs.writeFileSync(path.join(dir, "later.txt"), "after the base\n")
  git(dir, "add", ".")
  git(dir, "commit", "-q", "-m", "later")
  return { dir, base }
}

// Stand-in for runBench (bench/run.mjs): it gets the args the real one gets (made by the real parseArgs),
// refuses what the real one cannot run (a task file that is not there, a folder that is not a checkout),
// never reaches a gateway, does the arm's "work" in the checkout, and returns a row in runBench's shape with
// the real measure() over the session events. `plan[case][arm]` says whether the run fixes the bug, and with
// how many tokens; a stop_first run that is stopped leaves the checkout as it was.
function standIn(plan, seen) {
  return async (args) => {
    if (!Object.hasOwn(ARMS, args.arm)) throw new Error(`--arm is ${Object.keys(ARMS).join(", ")}`)
    const task = fs.readFileSync(args.taskFile, "utf8")
    if (!fs.existsSync(path.join(args.dir, ".git"))) throw new Error(`not a checkout: ${args.dir}`)
    seen.push({ case: args.case, arm: args.arm, steps: args.steps, minutes: args.minutes, head: git(args.dir, "rev-parse", "HEAD"), later: fs.existsSync(path.join(args.dir, "later.txt")), task, taskInCheckout: args.taskFile.startsWith(args.dir) })
    const { fixes, tokens } = plan[args.case][args.arm]
    if (fixes) fs.writeFileSync(path.join(args.dir, "answer.txt"), "right\n")
    const call = (seq) => ({ seq, type: "tool.started", data: { tool: "read", key: "answer.txt" } })
    const events = fixes
      ? [{ seq: 1, type: "run.started", data: {} }, { seq: 2, type: "tool.started", data: { tool: "edit", key: "answer.txt" } }, { seq: 3, type: "message.assistant", data: { text: "fixed" } }]
      : [{ seq: 1, type: "run.started", data: {} }, call(2), call(3), call(4), { seq: 5, type: "run.guarded", data: { action: "stop" } }]
    return { arm: args.arm, case: args.case, model: args.model, tag: args.tag, host: "stand-in", seconds: 1, limit_hit: false, tokens, ...measure(events, { changedFiles: fixes ? 1 : 0 }) }
  }
}

const cost = (input, output) => ({ input, output })

function cases(dir) {
  const { dir: source, base } = repo()
  const check = `grep -q right answer.txt`
  const list = [
    { id: "c1", repo: source, base, task: "Make answer.txt say right.", check },
    { id: "c2", repo: source, base, task: "Make answer.txt say right.", check },
    { id: "c3", repo: source, base, task: "Describe answer.txt." }, // no runnable check: unscored
  ]
  const file = path.join(dir, "cases.json")
  fs.writeFileSync(file, JSON.stringify(list))
  return { file, base }
}

// c1: every arm fixes it. c2: baseline and guard fix it, stop_first is stopped first (a lost pass). c3: no
// check. guard's c2 row has no token count: flagged, not read as zero.
const PLAN = {
  c1: { baseline: { fixes: true, tokens: cost(1000, 100) }, guard: { fixes: true, tokens: cost(800, 80) }, stop_first: { fixes: true, tokens: cost(500, 50) } },
  c2: { baseline: { fixes: true, tokens: cost(2000, 200) }, guard: { fixes: true, tokens: null }, stop_first: { fixes: false, tokens: cost(300, 30) } },
  c3: { baseline: { fixes: true, tokens: cost(10, 1) }, guard: { fixes: false, tokens: cost(10, 1) }, stop_first: { fixes: false, tokens: cost(10, 1) } },
}

test("the b1 run: every case through all three arms, fresh checkouts at the base, 60 steps, rotated order, scored by the case's check, one report", async () => {
  const dir = tempDir("b1-")
  const { file, base } = cases(dir)
  const out = path.join(dir, "rows.jsonl")
  const seen = []
  const opts = parseB1Args(["--cases", file, "--model", "hive", "--out", out, "--work", dir])
  const { rows, report } = await runB1(opts, { run: standIn(PLAN, seen), log: () => {} })

  assert.equal(rows.length, 9)
  assert.ok(seen.every((s) => s.steps === 60 && s.minutes === 30), "the protocol's budget by default")
  assert.ok(seen.every((s) => s.head === base && !s.later), "each run starts at the case's base commit")
  assert.ok(seen.every((s) => s.task === "Make answer.txt say right." || s.task === "Describe answer.txt."))
  assert.ok(seen.every((s) => !s.taskInCheckout), "the task file is not written into the checkout")
  // Order rotates: c1 baseline first, c2 guard first, c3 stop_first first.
  assert.deepEqual(seen.map((s) => s.arm), ["baseline", "guard", "stop_first", "guard", "stop_first", "baseline", "stop_first", "baseline", "guard"])
  // A fresh checkout each run: c2's stop_first ran after its guard run fixed the file and still failed.
  const byKey = Object.fromEntries(rows.map((r) => [`${r.case}/${r.arm}`, r]))
  assert.equal(byKey["c2/stop_first"].pass, false)
  assert.equal(byKey["c2/guard"].pass, true)
  assert.ok(!Object.hasOwn(byKey["c3/baseline"], "pass"), "no check: pass left unset")

  const arms = Object.fromEntries(report.arms.map((a) => [a.arm, a]))
  assert.deepEqual(Object.keys(arms), ["baseline", "guard", "stop_first"])
  assert.deepEqual([arms.baseline.passed, arms.guard.passed, arms.stop_first.passed], [2, 2, 1])
  assert.deepEqual([arms.baseline.scored, arms.guard.scored, arms.stop_first.scored], [2, 2, 2])
  assert.deepEqual([arms.baseline.tokens_total, arms.guard.tokens_total, arms.stop_first.tokens_total], [3311, 891, 891])
  assert.deepEqual([arms.baseline.tokens_missing, arms.guard.tokens_missing, arms.stop_first.tokens_missing], [0, 1, 0])
  assert.deepEqual(report.lost, { baseline: ["c2"], guard: ["c2"] })
  assert.deepEqual(report.tokens_vs.baseline, { cases: 3, missing: 0, stop_first: 891, baseline: 3311 })
  assert.deepEqual(report.tokens_vs.guard, { cases: 3, missing: 1, stop_first: 891, guard: 891 })

  // The rows file holds every row; the checkouts are gone.
  assert.equal(fs.readFileSync(out, "utf8").trim().split("\n").length, 9)
  assert.deepEqual(fs.readdirSync(dir).sort(), ["cases.json", "rows.jsonl"])
})

test("a second run with the same rows file runs only what is missing", async () => {
  const dir = tempDir("b1-")
  const { file } = cases(dir)
  const out = path.join(dir, "rows.jsonl")
  const opts = parseB1Args(["--cases", file, "--model", "hive", "--out", out, "--work", dir])
  const first = []
  let calls = 0
  const failing = async (args) => {
    if (++calls === 4) throw new Error("session.start: refused")
    return standIn(PLAN, first)(args)
  }
  await assert.rejects(runB1(opts, { run: failing, log: () => {} }), /session\.start: refused/)
  assert.equal(fs.readFileSync(out, "utf8").trim().split("\n").length, 3)
  const second = []
  const { rows } = await runB1(opts, { run: standIn(PLAN, second), log: () => {} })
  assert.equal(second.length, 6)
  assert.equal(rows.length, 9)
})

test("the case list is refused when a case lacks what a run needs or repeats an id", () => {
  const dir = tempDir("b1-")
  const write = (list) => {
    const file = path.join(dir, `c${Math.random().toString(36).slice(2)}.json`)
    fs.writeFileSync(file, JSON.stringify(list))
    return file
  }
  const ok = { id: "c1", repo: "/r", base: "abc", task: "t" }
  assert.equal(readCases(write([ok])).length, 1)
  assert.equal(readCases(write({ cases: [ok] })).length, 1)
  assert.throws(() => readCases(write([{ ...ok, base: "" }])), /case c1: base/)
  assert.throws(() => readCases(write([{ ...ok, task: undefined }])), /case c1: task/)
  assert.throws(() => readCases(write([ok, ok])), /case c1 is listed twice/)
  assert.throws(() => readCases(write([{ ...ok, check: 3 }])), /case c1: check/)
  assert.throws(() => readCases(write([])), /no cases/)
})

test("the arms rotate by case; an unknown arm is refused", () => {
  const arms = ["baseline", "guard", "stop_first"]
  assert.deepEqual(armOrder(arms, 0), arms)
  assert.deepEqual(armOrder(arms, 4), ["guard", "stop_first", "baseline"])
  assert.throws(() => parseB1Args(["--cases", "x", "--model", "m", "--out", "o", "--arms", "baseline,fast"]), /--arms are baseline, guard, stop_first/)
  assert.deepEqual(parseB1Args(["--cases", "x", "--model", "m", "--out", "o", "--steps", "40"]).steps, 40)
})

test("the command says what it needs", () => {
  let error
  try {
    execFileSync(process.execPath, [B1], { encoding: "utf8", stdio: "pipe" })
  } catch (e) {
    error = e
  }
  assert.ok(error, "it fails")
  assert.match(error.stderr, /--cases/)
})
