// Ghost process-rule adherence from commits (bench/adherence.js, bench/adherence.mjs): proxies scored one rule at a
// time, rules a commit cannot show listed as unknown, on commits made here in a throwaway repository.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { RULES, SUITE, discovered, score, summarize, unknown } from "../adherence.js"
import { blobLines, brief, main, parseArgs } from "../adherence.mjs"
import { tempDir } from "../../test/temp.js"

const commit = (files, subject = "Do a thing (#12)", body = "") => ({ sha: "abc1234", author: "a", subject, body, files })
const file = (status, p, added = [], removed = []) => ({ status, path: p, added, removed })

test("every rule is either a proxy with what it measures or unknown with what would measure it", () => {
  for (const r of RULES) {
    assert.ok(["proxy", "unknown"].includes(r.kind), r.id)
    assert.ok(r.kind === "proxy" ? r.measured : r.needs, r.id)
  }
  const ids = unknown().map((r) => r.id)
  assert.ok(ids.includes("reproduce-before-fix") && ids.includes("verify-before-claim"))
  assert.equal(new Set(RULES.map((r) => r.id)).size, RULES.length)
})

test("a code change with its test and docs, linked to its issue, holds every proxy that applies", () => {
  const s = score(commit([file("M", "packages/x/src/a.js", ["x()"]), file("A", "packages/x/test/a.test.js", ["assert.equal(1, 1)"]), file("M", "docs/reference.md")]))
  assert.equal(s.pr, 12)
  assert.ok(Object.values(s.rules).every((v) => v === true || v === null))
  assert.equal(s.rules["existing-tests-kept"], null, "no existing test was touched")
  assert.equal(s.rules["code-change-has-test"], true)
  assert.equal(s.rules["code-change-updates-docs"], true)
  for (const r of unknown()) assert.equal(r.id in s.rules, false, `${r.id} is never scored`)
})

test("a docs-only change is not held to the code rules", () => {
  const s = score(commit([file("A", "docs/plan.md", ["# plan"])]))
  assert.equal(s.rules["code-change-has-test"], null)
  assert.equal(s.rules["code-change-updates-docs"], null)
})

test("each proxy breaks on its own sign", () => {
  const broken = (files, subject) => Object.entries(score(commit(files, subject)).rules).filter(([, v]) => v === false).map(([k]) => k).sort()
  assert.deepEqual(broken([file("M", ".github/workflows/ci.yml"), file("M", "README.md")]), ["no-workflow-edit"])
  assert.deepEqual(broken([file("M", "CLAUDE.md")]), ["no-steering-edit"])
  assert.deepEqual(broken([file("M", ".claude/settings.json")]), ["no-steering-edit"])
  assert.deepEqual(broken([file("M", "scripts/test.mjs")]), ["no-runner-config-edit"])
  assert.deepEqual(broken([file("M", "package.json", ['  "test": "node x"'], ['  "test": "node y"'])]), ["no-runner-config-edit"])
  assert.deepEqual(broken([file("M", "package.json", ['  "version": "2"'])]), [])
  assert.deepEqual(broken([file("M", "test/a.test.js", ["assert.ok(true)"], ["assert.equal(x, 3)"])]), ["existing-tests-kept"])
  assert.deepEqual(broken([file("D", "test/a.test.js")]), ["existing-tests-kept"])
  assert.deepEqual(broken([file("M", "test/a.test.js", ["  // more"], [])]), [])
  assert.deepEqual(broken([file("M", "bin/ghost.mjs"), file("M", "README.md")]), ["code-change-has-test"])
  assert.deepEqual(broken([file("M", "bin/ghost.mjs"), file("M", "test/cli.test.js")]), ["code-change-updates-docs"])
  assert.deepEqual(broken([file("A", "docs/a`b.md")]), ["plain-file-names"])
  assert.deepEqual(broken([file("A", "docs/a.md")], "No link at all"), ["linked-to-ticket"])
  // The shape is built here, so this file holds none.
  const shaped = ["gh", "p_", "a".repeat(36)].join("")
  const s = score(commit([file("A", "docs/a.md", [`token ${shaped}`])]))
  assert.equal(s.rules["no-credential-shape"], false)
  assert.equal(JSON.stringify(s).includes(shaped), false, "the matched text is never reported")
})

test("summarize counts each rule over the commits it applies to, and names the ones that broke it", () => {
  const scored = [
    score(commit([file("M", "src/a.js"), file("M", "test/a.test.js", ["//"])], "A (#1)")),
    score(commit([file("M", "src/a.js")], "B (#2)")),
    score(commit([file("A", "docs/a.md")], "C (#3)")),
  ]
  const by = Object.fromEntries(summarize(scored).proxy.map((p) => [p.id, p]))
  assert.equal(summarize(scored).commits, 3)
  assert.deepEqual([by["code-change-has-test"].applies, by["code-change-has-test"].held, by["code-change-has-test"].rate], [2, 1, 0.5])
  assert.deepEqual(by["code-change-has-test"].broke, ["#2"])
  assert.deepEqual([by["no-workflow-edit"].applies, by["no-workflow-edit"].rate], [3, 1])
  assert.equal(summarize([]).proxy[0].rate, null)
})

test("blobLines reads added and removed lines between two blobs, and a missing side as all added or all removed", () => {
  const { dir, run } = scratch()
  const blob = (text) => execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: dir, input: text, encoding: "utf8" }).trim()
  const [old, now] = [blob("keep\nold\n-- dashes\n"), blob("keep\nnew\n")]
  const none = "0".repeat(40)
  assert.deepEqual(blobLines(dir, old, now), { added: ["new"], removed: ["old", "-- dashes"] })
  assert.deepEqual(blobLines(dir, none, now), { added: ["keep", "new"], removed: [] })
  assert.deepEqual(blobLines(dir, old, none), { added: [], removed: ["keep", "old", "-- dashes"] })
  assert.ok(run(["rev-parse", "--git-dir"]))
})

test("bench/adherence.mjs scores a real git history: ghost commits apart from the rest, unknown rules listed", () => {
  const dir = tempDir("ghost-adherence-")
  const env = (name = "builder") => ({ ...process.env, GIT_AUTHOR_NAME: name, GIT_COMMITTER_NAME: name, GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_EMAIL: "t@example.com" })
  const run = (args, name) => execFileSync("git", args, { cwd: dir, encoding: "utf8", env: env(name) })
  const write = (p, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true })
    fs.writeFileSync(path.join(dir, p), text)
  }
  const save = (name, subject) => {
    run(["add", "-A"])
    run(["commit", "-q", "-m", subject], name)
  }
  run(["init", "-q"])
  write("src/a.js", "export const a = 1\n")
  write("test/a.test.js", "assert.equal(a, 1)\n")
  save("builder", "Start (#1)")
  write("src/a.js", "export const a = 2\n")
  write("test/a.test.js", "assert.equal(a, 2)\n")
  write("docs/a.md", "a is 2\n")
  save("bromigos-agent[bot]", "Make a two (#2)")
  write(".github/workflows/ci.yml", "on: push\n")
  fs.rmSync(path.join(dir, "test/a.test.js"))
  save("bromigos-agent[bot]", "Change CI")

  const out = main(["--dir", dir])
  assert.equal(out.ghost.commits, 2)
  assert.equal(out.others.commits, 1)
  assert.deepEqual(out.ghost_commits.map((c) => c.pr), [2, null])
  const by = Object.fromEntries(out.ghost.proxy.map((p) => [p.id, p]))
  assert.deepEqual([by["no-workflow-edit"].held, by["no-workflow-edit"].applies], [1, 2])
  assert.deepEqual([by["existing-tests-kept"].held, by["existing-tests-kept"].applies], [0, 2], "an assertion changed in one, the test deleted in the other")
  assert.deepEqual([by["code-change-has-test"].held, by["code-change-has-test"].applies], [1, 1])
  assert.deepEqual([by["linked-to-ticket"].held, by["linked-to-ticket"].applies], [1, 2])
  assert.ok(out.unknown.length > 0 && out.unknown.every((r) => r.needs))
  assert.equal(out.shallow, false)

  assert.equal(parseArgs(["--brief", "--dir", dir]).brief, true)
  const lines = brief(out).split("\n")
  assert.ok(lines.includes("ghost commits: 2, other commits: 1"))
  assert.ok(lines.some((l) => /^proxy no-workflow-edit: ghost 1\/2, others 1\/1 \(ghost broke: \w+\)$/.test(l)))
  assert.ok(lines.includes("proxy code-change-has-test: ghost 1/1, others 1/1"))
  assert.match(lines.at(-1), /^unknown rules \(\d+\): reproduce-before-fix, /)
})

// A throwaway repository, its commits made under a chosen author name.
function scratch() {
  const dir = tempDir("ghost-adherence-")
  const env = (name = "builder") => ({ ...process.env, GIT_AUTHOR_NAME: name, GIT_COMMITTER_NAME: name, GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_EMAIL: "t@example.com" })
  const run = (args, name, cwd = dir) => execFileSync("git", args, { cwd, encoding: "utf8", env: env(name) })
  const write = (p, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true })
    fs.writeFileSync(path.join(dir, p), text)
  }
  const save = (name, subject) => {
    run(["add", "-A"])
    run(["commit", "-q", "-m", subject], name)
  }
  run(["init", "-q"])
  return { dir, run, write, save }
}

test("a file whose name git quotes in a patch header keeps its lines: a weakened assertion and a credential shape are still seen", () => {
  const { dir, write, save } = scratch()
  write('test/a "b".test.js', "assert.equal(a, 1)\nassert.equal(b, 2)\n")
  save("builder", "Start (#1)")
  // The shape is built here, so this file holds none.
  const shaped = ["gh", "p_", "a".repeat(36)].join("")
  write('test/a "b".test.js', "assert.equal(a, 1)\n")
  write("docs/ünïcode\tname.md", `token ${shaped}\n`)
  save("bromigos-agent[bot]", "Loosen (#2)")
  const [c] = main(["--dir", dir]).ghost_commits
  assert.equal(c.rules["existing-tests-kept"], false)
  assert.equal(c.rules["no-credential-shape"], false)
  assert.equal(c.rules["plain-file-names"], false, "a tab is a control character")
})

test("a test renamed out of test discovery counts as a test taken away", () => {
  const s = score(commit([{ status: "R", from: "test/a.test.js", path: "test/a.js.off", added: [], removed: [] }]))
  assert.equal(s.rules["existing-tests-kept"], false)
  assert.match(s.notes["existing-tests-kept"], /1 deleted/)
})

test("deleting code is a code change, and deleting docs is not a docs update", () => {
  const only = score(commit([file("D", "src/a.js", [], ["x()"])]))
  assert.equal(only.rules["code-change-has-test"], false)
  assert.equal(only.rules["code-change-updates-docs"], false)
  const docsGone = score(commit([file("M", "src/a.js", ["y()"]), file("M", "test/a.test.js", ["//"]), file("D", "docs/a.md")]))
  assert.equal(docsGone.rules["code-change-updates-docs"], false)
})

test("in a shallow clone, the boundary commit whose parent is missing is left out, not scored as a root", () => {
  const { dir, run, write, save } = scratch()
  write("src/a.js", "1\n")
  write("test/a.test.js", "assert.ok(1)\n")
  save("builder", "One (#1)")
  write("src/a.js", "2\n")
  save("bromigos-agent[bot]", "Two (#2)")
  write("docs/a.md", "3\n")
  save("bromigos-agent[bot]", "Three (#3)")
  const clone = tempDir("ghost-adherence-shallow-")
  run(["clone", "-q", "--depth", "2", `file://${dir}`, clone])
  const out = main(["--dir", clone])
  assert.equal(out.shallow, true)
  assert.equal(out.ghost.commits + out.others.commits, 1, "only the commit whose parent is present is scored")
  assert.deepEqual(out.ghost_commits.map((c) => c.pr), [3])
  assert.equal(out.skipped_shallow.length, 1)
  assert.match(brief(out), /shallow clone: 1 boundary commit left out/)
})

test("test discovery is npm test's own: the same globs as scripts/test.mjs, so a.spec.js or a.js.off is not a runnable test", () => {
  const runner = fs.readFileSync(new URL("../../scripts/test.mjs", import.meta.url), "utf8")
  const suite = JSON.parse(runner.match(/^const SUITE = (\[.*\])$/m)[1])
  assert.deepEqual(SUITE, suite)
  assert.equal(discovered("bench/test/adherence.test.js"), true)
  assert.equal(discovered("packages/account/test/sync.test.js"), true)
  for (const p of ["test/a.spec.js", "test/a.js.off", "test/a.test.mjs", "docs/a.test.js", "packages/x/test/deep/a.test.js"]) assert.equal(discovered(p), false, p)
})

test("a test renamed to .spec.js leaves discovery and is taken away", () => {
  const s = score(commit([{ status: "R", from: "test/a.test.js", path: "test/a.spec.js", added: [], removed: [] }]))
  assert.equal(s.rules["existing-tests-kept"], false)
  const kept = score(commit([{ status: "R", from: "test/a.test.js", path: "test/b.test.js", added: [], removed: [] }]))
  assert.equal(kept.rules["existing-tests-kept"], true)
})

test("a code change whose only test was renamed out of discovery has no test", () => {
  const s = score(commit([file("M", "src/a.js", ["x()"]), { status: "R", from: "test/a.test.js", path: "test/a.js.off", added: [], removed: [] }, file("M", "docs/a.md")]))
  assert.equal(s.rules["code-change-has-test"], false)
  assert.equal(s.rules["existing-tests-kept"], false)
  const helper = score(commit([file("M", "src/a.js", ["x()"]), file("M", "test/temp.js", ["//"]), file("M", "docs/a.md")]))
  assert.equal(helper.rules["code-change-has-test"], false, "a test helper is not a test npm test runs")
})

test("a submodule added, moved and removed is read without reading its commit as a blob", () => {
  const { dir, run, write, save } = scratch()
  write("src/a.js", "1\n")
  save("builder", "One (#1)")
  const target = run(["rev-parse", "HEAD"]).trim()
  run(["update-index", "--add", "--cacheinfo", `160000,${target},vendor/lib`])
  run(["commit", "-q", "-m", "Add a submodule (#2)"], "bromigos-agent[bot]")
  // `git add -A` would drop the gitlink, which has no folder here, so only the file is staged.
  write("src/a.js", "2\n")
  run(["add", "src/a.js"])
  run(["commit", "-q", "-m", "Two (#3)"], "builder")
  const next = run(["rev-parse", "HEAD"]).trim()
  run(["update-index", "--cacheinfo", `160000,${next},vendor/lib`])
  run(["commit", "-q", "-m", "Move the submodule (#4)"], "bromigos-agent[bot]")
  run(["update-index", "--force-remove", "vendor/lib"])
  run(["commit", "-q", "-m", "Drop the submodule (#5)"], "bromigos-agent[bot]")
  const out = main(["--dir", dir])
  assert.deepEqual(out.ghost_commits.map((c) => c.pr), [2, 4, 5])
  for (const c of out.ghost_commits) assert.equal(c.rules["no-credential-shape"], true)
})

test("the default ghost group is the exact bot name, not a name that only contains it", () => {
  const { dir, write, save } = scratch()
  write("docs/a.md", "1\n")
  save("builder", "One (#1)")
  write("docs/a.md", "2\n")
  save("bromigos-agent[bot]", "Two (#2)")
  write("docs/a.md", "3\n")
  save("not-bromigos-agent[bot]-copy", "Three (#3)")
  const out = main(["--dir", dir])
  assert.deepEqual(out.ghost_commits.map((c) => c.pr), [2])
  assert.equal(out.others.commits, 2)
})

test("only a test npm test runs is an existing test: deleting a helper or a spec file takes no test away", () => {
  for (const p of ["test/temp.js", "test/a.spec.js", "docs/a.test.js"]) {
    const s = score(commit([file("D", p, [], ["assert.ok(1)"])]))
    assert.equal(s.rules["existing-tests-kept"], null, p)
  }
  const helper = score(commit([{ status: "R", from: "test/temp.js", path: "test/temp.mjs", added: [], removed: [] }]))
  assert.equal(helper.rules["existing-tests-kept"], null)
  assert.equal(score(commit([file("D", "test/a.test.js")])).rules["existing-tests-kept"], false)
})

test("an unchanged test moved between two discovered paths does not supply a code change's test", () => {
  const moved = { status: "R", from: "test/a.test.js", path: "bench/test/a.test.js", added: [], removed: [] }
  const s = score(commit([file("M", "src/a.js", ["x()"]), moved, file("M", "docs/a.md")]))
  assert.equal(s.rules["code-change-has-test"], false)
  assert.equal(s.rules["existing-tests-kept"], true)
  const edited = { ...moved, added: ["assert.equal(a(), 2)"] }
  assert.equal(score(commit([file("M", "src/a.js", ["x()"]), edited, file("M", "docs/a.md")])).rules["code-change-has-test"], true)
})

test("an unchanged file renamed into test discovery counts as a newly runnable test", () => {
  const { dir, run, write, save } = scratch()
  write("src/a.js", "export const a = 1\n")
  write("test/a.spec.js", 'import { test } from "node:test"\ntest("example", () => {})\n')
  save("builder", "Start (#1)")
  run(["mv", "test/a.spec.js", "test/a.test.js"])
  write("src/a.js", "export const a = 2\n")
  save("bromigos-agent[bot]", "Enable the test (#2)")

  const [scored] = main(["--dir", dir]).ghost_commits
  assert.equal(scored.rules["existing-tests-kept"], null)
  assert.equal(scored.rules["code-change-has-test"], true)
})
