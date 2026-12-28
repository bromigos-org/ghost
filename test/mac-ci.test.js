// The macOS side of CI: which pull requests run on a Mac, what counts as "no runner", what is asked for again, and
// that no release goes out without a pass there (.github/workflows/mac.yml, scripts/mac-runs.sh). `gh` is a
// stand-in that answers from a folder and logs what it was asked to do.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8")
const JOB = "macOS / Unit tests (Node 22, 24) and installer on macOS"
const SHA = "a".repeat(40)

test("a pull request that changes what asks which platform it is on runs on a Mac", () => {
  const macos = read(".github/workflows/macos.yml")
  const listed = macos.slice(macos.indexOf("paths:"), macos.indexOf("schedule:")).match(/- (\S+)/g).map((line) => line.slice(2))
  for (const file of listed) assert.ok(fs.existsSync(path.join(ROOT, file)), `${file} is listed and not there`)
  // Read from disk, not from git: the tests also run from a release's source archive.
  const files = ["install.sh", "package.json", "bin", "packages", "adapters", "opencode-layer", "contract"].flatMap(function walk(file) {
    if (/(^|\/)(test|node_modules)$/.test(file)) return []
    return fs.statSync(path.join(ROOT, file)).isDirectory() ? fs.readdirSync(path.join(ROOT, file)).flatMap((name) => walk(`${file}/${name}`)) : /\.(js|mjs|json|sh)$/.test(file) ? [file] : []
  })
  const asks = files.filter((file) => /process\.platform|darwin/i.test(read(file)))
  assert.ok(asks.includes("install.sh"), "the search finds what it should")
  assert.deepEqual(asks.filter((file) => !listed.includes(file)), [], "add these to macos.yml's paths")
})

test("one Mac job before a release, one after it, and no release or npm package without its pass", () => {
  const runners = fs.readdirSync(path.join(ROOT, ".github/workflows")).flatMap((file) => (read(`.github/workflows/${file}`).match(/runs-on: macos-\S+/g) ?? []).map(() => file))
  assert.deepEqual(runners, ["mac.yml", "public-install.yml"])
  const after = read(".github/workflows/public-install.yml")
  assert.match(after, /workflows: \[Release\]/)
  assert.match(after, /sh scripts\/public-install\.sh "\$VERSION"/)
  assert.ok(read(".github/workflows/mac.yml").includes(`name: ${JOB.replace("macOS / ", "")}`), "mac-runs.sh looks for the job by this name")
  assert.ok(read("scripts/mac-runs.sh").includes(`job="${JOB.replace("macOS / ", "")}"`))
  const release = read(".github/workflows/release.yml")
  const job = release.slice(release.indexOf("\n  release:"))
  assert.match(job, /needs: \[before, mac\]\n\s+if: \$\{\{ !cancelled\(\) && needs\.before\.result == 'success' && \(needs\.before\.outputs\.passed == 'true' \|\| needs\.mac\.result == 'success'\) \}\}/)
  const publish = read(".github/workflows/publish.yml")
  assert.ok(publish.indexOf("mac-runs.sh wait") > 0 && publish.indexOf("mac-runs.sh wait") < publish.indexOf("npm publish --provenance"))
})

// answers: { "<part of the API path>": body }; a stand-in for `gh` that applies --jq with the real jq.
const hasJq = spawnSync("jq", ["--version"], { timeout: 10_000 }).status === 0
function github(t, answers) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-mac-ci-"))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const log = path.join(dir, "log")
  fs.writeFileSync(log, "")
  fs.writeFileSync(path.join(dir, "answers.json"), JSON.stringify(answers))
  fs.writeFileSync(
    path.join(dir, "gh"),
    `#!${process.execPath}
const fs = require("node:fs")
const { spawnSync } = require("node:child_process")
const args = process.argv.slice(2)
const answers = JSON.parse(fs.readFileSync(${JSON.stringify(path.join(dir, "answers.json"))}, "utf8"))
const url = args.find((arg) => arg.startsWith("repos/"))
if (args[0] !== "api" || url.includes("/statuses/")) {
  fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n")
  process.exit(0)
}
const found = Object.keys(answers).find((part) => url.includes(part))
if (!found) process.exit(1)
if (typeof answers[found] === "string") {
  if (args.includes("--allow-escape-sequences") === (process.env.GH_OLD === "1")) process.exit(1)
  process.stdout.write(answers[found])
  process.exit(0)
}
const jq = args[args.indexOf("--jq") + 1]
const out = spawnSync("jq", ["-r", jq], { input: JSON.stringify(answers[found]), encoding: "utf8" })
process.stdout.write(out.stdout)
process.stderr.write(out.stderr)
process.exit(out.status)
`,
    { mode: 0o755 },
  )
  return (args, env = {}) => {
    fs.writeFileSync(log, "")
    const result = spawnSync("sh", [path.join(ROOT, "scripts/mac-runs.sh"), ...args], {
      encoding: "utf8",
      timeout: 60_000,
      env: { PATH: `${dir}:${process.env.PATH}`, GH_REPO: "acme/ghost", RUN_ID: "7", RUN_URL: "https://example.com/7", ATTEMPT: "1", BRANCH: "topic", WORKFLOW: "macOS", EVENT: "pull_request", SHA, ...env },
    })
    const asked = fs.readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line))
    const status = asked.find((call) => call.some((arg) => arg.includes("/statuses/")))
    return { ...result, again: asked.some((call) => call[0] === "run" && call[1] === "rerun"), issue: asked.some((call) => call[0] === "issue"), state: status?.find((arg) => arg.startsWith("state="))?.slice(6) ?? null }
  }
}
const run = (job) => ({ "/actions/runs/7/jobs": { jobs: [{ name: "Say whether macOS CI is red", status: "completed", conclusion: "success", steps: [{}] }, ...(job ? [{ name: JOB, status: "completed", steps: [{}], ...job }] : [])] } })
const NO_RUNNER = run({ conclusion: "cancelled", steps: [] })

test("what became of the job: never given a runner is not a failure, a time limit is one", { skip: !hasJq }, (t) => {
  const said = (answers) => github(t, answers)(["result", "7"]).stdout.trim()
  assert.equal(said(run({ conclusion: "success" })), "success")
  assert.equal(said(run({ conclusion: "failure" })), "failure")
  assert.equal(said(NO_RUNNER), "no_runner")
  assert.equal(said(run({ conclusion: "cancelled", steps: [{}, {}] })), "failure", "it ran, into its time limit")
  assert.equal(said(run({ conclusion: "skipped", steps: [] })), "none")
  assert.equal(said(run({ status: "in_progress", conclusion: null })), "running")
  assert.equal(said(run(null)), "none")
})

test("what failed is said by name, for main's issue: the steps, then the tests of the runner's last list", { skip: !hasJq }, (t) => {
  const at = "2026-01-02T03:04:05.0000000Z "
  const lines = ["✖ one that only looks like it (1ms)", "##[group]Run npm test", "✖ failing tests:", "", "test at test/a.test.js:4:1", "\u001b[31m✖ asks `once`, and waits (12.5ms)\u001b[39m", "  Error: no", "test at test/b.test.js:9:1", "✖ the other (3ms)", "##[error]Process completed with exit code 1.", "✖ not one either (2ms)"]
  const job = { ...run({ id: 9, conclusion: "failure", steps: [{ name: "Check out", conclusion: "success" }, { name: "Unit tests on Node 24", conclusion: "failure" }] }) }
  const said = (answers, env) => github(t, { ...job, ...answers })(["failed", "7"], env)
  const log = { "/actions/jobs/9/logs": lines.map((line) => at + line).join("\r\n") }
  const all = "- failed: Unit tests on Node 24\n- test: `asks once, and waits` (test/a.test.js:4:1)\n- test: `the other` (test/b.test.js:9:1)\n"
  assert.equal(said(log).stdout, all)
  assert.equal(said(log, { GH_OLD: "1" }).stdout, all, "a gh that doesn't know the option")
  const without = said({})
  assert.deepEqual([without.status, without.stdout], [0, "- failed: Unit tests on Node 24\n"], "a log that can't be read")
  const many = { "/actions/jobs/9/logs": ["✖ failing tests:", ...Array.from({ length: 12 }, (_, n) => `✖ test ${n} (1ms)`)].map((line) => at + line).join("\n") }
  assert.match(said(many).stdout, /`test 9`\n- and 2 more tests\n$/)
  assert.match(read(".github/workflows/macos.yml"), /mac-runs\.sh failed "\$RUN_ID"/)
})

test("a job that got no runner is asked for again, and the commit says so; one that ran never is", { skip: !hasJq }, (t) => {
  const open = { [`/commits/${SHA}/pulls`]: [{ state: "open", head: { sha: SHA } }] }
  const first = github(t, { ...NO_RUNNER, ...open })(["retry"])
  assert.deepEqual([first.status, first.again, first.state], [0, true, "pending"], first.stderr)
  const failed = github(t, { ...run({ conclusion: "failure" }), ...open })(["retry"])
  assert.deepEqual([failed.again, failed.state], [false, null], "a real failure is left alone")
  const then = github(t, { ...run({ conclusion: "success" }), ...open })(["retry"], { ATTEMPT: "2" })
  assert.deepEqual([then.again, then.state], [false, "success"], "a commit that heard no runner hears how it ended")
  assert.equal(github(t, { ...run({ conclusion: "failure" }), ...open })(["retry"], { ATTEMPT: "2" }).state, "failure")
})

test("a run a newer push replaced is not asked for again", { skip: !hasJq }, (t) => {
  const moved = github(t, { ...NO_RUNNER, [`/commits/${SHA}/pulls`]: [{ state: "open", head: { sha: "b".repeat(40) } }] })(["retry"])
  assert.deepEqual([moved.status, moved.again, moved.state], [0, false, null], moved.stderr)
  const closed = github(t, { ...NO_RUNNER, [`/commits/${SHA}/pulls`]: [{ state: "closed", head: { sha: SHA } }] })(["retry"])
  assert.equal(closed.again, false)
  const main = { EVENT: "push", BRANCH: "main" }
  assert.equal(github(t, { ...NO_RUNNER, "/commits/main": { sha: "b".repeat(40) } })(["retry"], main).again, false)
  assert.equal(github(t, { ...NO_RUNNER, "/commits/main": { sha: SHA } })(["retry"], main).again, true)
  assert.equal(github(t, NO_RUNNER)(["retry"], { WORKFLOW: "Release", EVENT: "push", BRANCH: "v1.2.3" }).again, true, "a release's tag does not move")
})

test("after the last try it stops and says so, and main's issue is told", { skip: !hasJq }, (t) => {
  const last = github(t, { ...NO_RUNNER, "/commits/main": { sha: SHA } })(["retry"], { EVENT: "push", BRANCH: "main", ATTEMPT: "6" })
  assert.deepEqual([last.status, last.again, last.state, last.issue], [0, false, "error", true], last.stderr)
})

test("a commit counts as passed only with a pass, and waiting ends at a failure", { skip: !hasJq }, (t) => {
  const checks = (...conclusions) => ({ "/check-runs": { check_runs: [{ name: "Unit tests (ubuntu-latest, Node 24)", app: { slug: "github-actions" }, conclusion: "success" }, ...conclusions.map((conclusion) => ({ name: JOB, app: { slug: "github-actions" }, status: "completed", conclusion }))] } })
  assert.equal(github(t, checks("success"))(["passed", SHA]).status, 0)
  assert.equal(github(t, checks("cancelled", "success"))(["passed", SHA]).status, 0, "a pass in another workflow")
  for (const none of [[], ["cancelled"], ["failure"], [null]]) assert.equal(github(t, checks(...none))(["passed", SHA]).status, 1, String(none))
  const forged = { "/check-runs": { check_runs: [{ name: JOB, app: { slug: "some-app" }, conclusion: "success" }] } }
  assert.equal(github(t, forged)(["passed", SHA]).status, 1, "only GitHub Actions' own")
  assert.equal(github(t, checks("failure"))(["wait", SHA]).status, 1)
  assert.equal(github(t, checks("cancelled"))(["wait", SHA], { MAC_WAITS: "1", MAC_WAIT_SECONDS: "0" }).status, 1)
  assert.equal(github(t, checks("success"))(["wait", SHA]).status, 0)
})
