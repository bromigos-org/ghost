// The b1 loop guard comparison (docs/loop-guard-benchmark.md): every case of a frozen case list through
// all three arms (baseline, guard, stop_first), each run one bench run (run.mjs) in a fresh checkout at the
// case's base commit, scored by the case's own check, and one report at the end (measure.js `compare`).
//
//   GHOST_GATEWAY_URL=… GHOST_GATEWAY_KEY=… node bench/b1.mjs --cases <cases.json> --model <gateway route>
//       --out <rows.jsonl> [--steps 60] [--minutes 30] [--arms baseline,guard,stop_first] [--work <dir>]
//       [--host pin|latest|dev|<version>] [--tag <run tag>] [--keep yes]
//
// The case list is a JSON list (or { cases: [...] }) of { id, repo, base, task, check? }: `repo` a git URL
// or folder to clone, `base` the commit to start from, `task` the task text, `check` a shell command run in
// the checkout after the run (exit 0 is a pass, any other code a fail; no check leaves `pass` unset). The
// arms' order rotates from case to case. Each row is appended to --out as soon as it is scored; a second run
// with the same --out runs only the case and arm pairs that have no row yet, so a stopped run carries on. A
// run that fails stops the whole batch (with what failed), never a row that hides it. Escalation and model
// fallover are off in every arm (run.mjs). Run it in a sandbox: the model works in AUTO mode, and the checks
// are the case's own commands.

import { execFileSync, spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { compare } from "./measure.js"
import { readRows } from "./report.mjs"
import { ARMS, parseArgs, runBench } from "./run.mjs"

const USAGE = "usage: node bench/b1.mjs --cases <cases.json> --model <gateway route> --out <rows.jsonl> [--steps 60] [--minutes 30] [--arms baseline,guard,stop_first] [--work <dir>] [--host pin] [--tag <tag>] [--keep yes]"

export function parseB1Args(argv) {
  const args = { steps: 60, minutes: 30, host: "pin", tag: null, work: os.tmpdir(), arms: Object.keys(ARMS).join(","), keep: null }
  for (let i = 0; i < argv.length; i += 2) {
    if (!argv[i].startsWith("--") || argv[i + 1] === undefined) throw new Error(`${argv[i]} needs a value\n${USAGE}`)
    args[argv[i].slice(2)] = argv[i + 1]
  }
  for (const need of ["cases", "model", "out"]) if (!args[need]) throw new Error(`--${need} is needed\n${USAGE}`)
  const arms = args.arms.split(",").map((arm) => arm.trim()).filter(Boolean)
  if (!arms.length || arms.some((arm) => !Object.hasOwn(ARMS, arm))) throw new Error(`--arms are ${Object.keys(ARMS).join(", ")}`)
  const steps = Number(args.steps)
  const minutes = Number(args.minutes)
  if (!(steps > 0) || !(minutes > 0)) throw new Error("--steps and --minutes are positive numbers")
  return { ...args, arms, steps, minutes, keep: args.keep === "yes", work: path.resolve(args.work), out: path.resolve(args.out) }
}

// The case list, each case checked for what a run needs; a list with a gap is refused whole, before any run.
export function readCases(file) {
  const parsed = JSON.parse(fs.readFileSync(file, "utf8"))
  const list = Array.isArray(parsed) ? parsed : parsed?.cases
  if (!Array.isArray(list) || !list.length) throw new Error(`${file}: no cases`)
  const ids = new Set()
  return list.map((kase, index) => {
    const id = kase?.id
    if (typeof id !== "string" || !id) throw new Error(`${file}: case ${index + 1} has no id`)
    for (const field of ["repo", "base", "task"]) if (typeof kase[field] !== "string" || !kase[field].trim()) throw new Error(`case ${id}: ${field} is needed`)
    if (kase.check !== undefined && (typeof kase.check !== "string" || !kase.check.trim())) throw new Error(`case ${id}: check is a shell command`)
    if (ids.has(id)) throw new Error(`case ${id} is listed twice`)
    ids.add(id)
    return { id, repo: kase.repo, base: kase.base, task: kase.task, check: kase.check }
  })
}

// The arms in the order case `index` runs them: rotated by one each case.
export function armOrder(arms, index) {
  const at = index % arms.length
  return [...arms.slice(at), ...arms.slice(0, at)]
}

function checkout(kase, dir) {
  execFileSync("git", ["clone", "--quiet", "--no-checkout", kase.repo, dir], { stdio: ["ignore", "ignore", "pipe"] })
  execFileSync("git", ["-c", "advice.detachedHead=false", "checkout", "--quiet", kase.base], { cwd: dir, stdio: ["ignore", "ignore", "pipe"] })
}

// The case's check on what the run left in the checkout: true on exit 0, false on any other end, unset with
// no check. A check that cannot start at all is an error, not a fail.
export function score(check, dir) {
  if (check === undefined) return undefined
  const result = spawnSync("sh", ["-c", check], { cwd: dir, stdio: "ignore" })
  if (result.error) throw new Error(`the check could not run: ${result.error.message}`)
  return result.status === 0
}

export async function runB1(opts, { run = runBench, log = (line) => console.error(line) } = {}) {
  const cases = readCases(opts.cases)
  const have = fs.existsSync(opts.out) ? readRows([opts.out]) : []
  const done = new Set(have.map((row) => `${row.case}\u0000${row.arm}`))
  const rows = [...have]
  for (const [index, kase] of cases.entries()) {
    for (const arm of armOrder(opts.arms, index)) {
      if (done.has(`${kase.id}\u0000${arm}`)) continue
      const scratch = fs.mkdtempSync(path.join(opts.work, "b1-"))
      const dir = path.join(scratch, "checkout")
      try {
        const taskFile = path.join(scratch, "task.md")
        fs.writeFileSync(taskFile, kase.task)
        checkout(kase, dir)
        const argv = ["--dir", dir, "--task-file", taskFile, "--model", opts.model, "--arm", arm, "--case", kase.id, "--steps", String(opts.steps), "--minutes", String(opts.minutes), "--host", opts.host]
        if (opts.tag) argv.push("--tag", opts.tag)
        log(`b1: ${kase.id} ${arm} (case ${index + 1} of ${cases.length})`)
        const row = { ...(await run(parseArgs(argv))), case: kase.id, arm }
        const pass = score(kase.check, dir)
        if (pass !== undefined) row.pass = pass
        fs.appendFileSync(opts.out, `${JSON.stringify(row)}\n`)
        rows.push(row)
      } finally {
        if (!opts.keep) fs.rmSync(scratch, { recursive: true, force: true })
      }
    }
  }
  return { rows, report: compare(rows, { arm: "stop_first" }) }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { report } = await runB1(parseB1Args(process.argv.slice(2)))
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
  } catch (error) {
    console.error(error.message)
    process.exit(1)
  }
}
