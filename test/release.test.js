// The scheduled release (scripts/release.mjs): when a weekday's run releases and why
// not, the notes from merged pull requests' titles, the version bump, and the status issue's text.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import { bumpPatch, decide, failureLine, flatPages, newestOf, versionPulls, groupOf, headVerdict, newestGreen, line, notes, releaseExists, sayTime, setVersion, shipped, statusBody, tagDecision } from "../scripts/release.mjs"
import { tempDir } from "./temp.js"

const MONDAY = new Date("2026-12-21T16:00:00Z")
const base = { now: MONDAY, event: "schedule", tag: "v0.1.23", pkgVersion: "0.1.23", merges: [{ subject: "Next Turn (#157)" }], openPulls: [], red: [] }

describe("the release decision", () => {
  it("is due when something merged and main is green", () => {
    assert.deepEqual(decide(base), { due: true, version: "0.1.24", reason: "1 merged since v0.1.23, and main is green: ghost 0.1.24" })
  })

  it("says why not", () => {
    assert.match(decide({ ...base, merges: [] }).reason, /^nothing has merged since v0\.1\.23$/)
    assert.match(decide({ ...base, red: ["CI: failure (https://example.invalid/1)"] }).reason, /main isn't green.*CI: failure/)
    assert.match(decide({ ...base, openPulls: [{ number: 160, title: "ghost 0.1.24" }] }).reason, /#160 is still open/)
    assert.match(decide({ ...base, pkgVersion: "0.1.24" }).reason, /package\.json says 0\.1\.24/)
    for (const d of [{ merges: [] }, { red: ["x"] }, { openPulls: [{ number: 1, title: "t" }] }]) assert.equal(decide({ ...base, ...d }).due, false)
  })

  it("takes main's newest commit that is green everywhere, and says what waits", () => {
    const red = { c: ["macOS is still running on c"], b: ["macOS: cancelled on b"], a: [] }
    const asked = []
    const redOn = (sha) => (asked.push(sha), red[sha])
    assert.deepEqual(newestGreen(["c", "b", "a", "z"], redOn), { at: 2, red: [] })
    assert.deepEqual(asked, ["c", "b", "a"], "no further back than needed")
    assert.deepEqual(newestGreen(["c", "b"], redOn), { at: -1, red: red.c }, "none: what keeps the head back")
    assert.match(decide({ ...base, ahead: 2 }).reason, /main is green up to there \(2 newer on main aren't green yet\): ghost 0\.1\.24$/)
    const run = (name, conclusion = "success") => ({ name, status: "completed", conclusion, created_at: "2026-12-29T00:00:00Z", html_url: "u" })
    const must = ["CI", "Contract", "macOS"]
    assert.deepEqual(headVerdict("a".repeat(40), must.map((name) => run(name)), [], must), [])
    assert.deepEqual(headVerdict("a".repeat(40), [run("CI"), run("Contract")], [], must), ["macOS hasn't run on aaaaaaa yet"], "a commit with no Mac run of its own isn't green")
    assert.match(headVerdict("a".repeat(40), [run("CI"), run("Contract"), run("macOS", "skipped")], [], must)[0], /macOS: skipped/)
  })
  it("isn't due when nothing people install has changed", () => {
    const { files } = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"))
    for (const file of ["bin/ghost.mjs", "packages/trust/src/index.js", "adapters/opencode/lib/yes.js", "install.sh", "docs/reference.md", "package.json"]) assert.ok(shipped(["test/x.test.js", file], files), file)
    assert.ok(!shipped([".github/workflows/ci.yml", ".forgejo/workflows/lab-checks.yml", "test/x.test.js", "packages/trust/test/trust.test.js", "contract/trust.mjs", "README.md", "xbin/ghost.mjs"], files))
    assert.match(decide({ ...base, ships: 0 }).reason, /^only checks, tests and pages have changed since v0\.1\.23/)
    assert.equal(decide({ ...base, ships: 0 }).due, false)
  })

  it("skips weekends on the schedule, but not by hand", () => {
    const saturday = new Date("2026-12-26T18:00:00Z")
    assert.equal(decide({ ...base, now: saturday }).due, false)
    assert.equal(decide({ ...base, now: saturday, event: "workflow_dispatch" }).due, true)
  })
})

describe("the notes", () => {
  it("group merged pull requests' titles by what they touched, oldest first, version merges left out", () => {
    const text = notes([
      { subject: "ghost 0.1.23 (#152)", files: ["package.json"] },
      { subject: "/fleet: every ghost at work (#150)", files: ["adapters/opencode/tui.jsx", "packages/company/src/fleet.js"] },
      { subject: "ghost login reaches a store behind the lab's CA (#151)", files: ["packages/account/src/login.js", "bin/ghost.mjs"] },
      { subject: "Work I started (#149)", files: ["packages/company/src/work.js"] },
      { subject: "Claude tests: Linux only (#126)", files: ["test/cli.test.js"] },
    ])
    assert.equal(text, [
      "<!-- changes -->",
      "### Your company, its tickets and sessions", "",
      "- Work I started ([#149](https://github.com/bromigos-org/ghost/pull/149))",
      "- /fleet: every ghost at work ([#150](https://github.com/bromigos-org/ghost/pull/150))", "",
      "### Sign-in, keys and models", "",
      "- ghost login reaches a store behind the lab's CA ([#151](https://github.com/bromigos-org/ghost/pull/151))", "",
      "### Tests and tools", "",
      "- Claude tests: Linux only ([#126](https://github.com/bromigos-org/ghost/pull/126))",
      "<!-- /changes -->",
    ].join("\n"))
  })

  it("withhold a title the privacy scan refuses", () => {
    const key = ["BROMI", 42].join("-")
    assert.equal(line(`Fix the thing from ${key} (#9)`), "- (withheld by the privacy check) ([#9](https://github.com/bromigos-org/ghost/pull/9))")
    assert.equal(line("A direct push"), "- A direct push")
  })

  it("say so when there is nothing", () => {
    assert.match(notes([{ subject: "ghost 0.1.24 (#160)", files: ["package.json"] }]), /No changes since the last release/)
    assert.equal(groupOf(["packages/newthing/src/a.js"]), "Other changes")
  })
})

describe("the version", () => {
  it("is the next patch, written into package.json and nowhere else", () => {
    assert.equal(bumpPatch("0.1.23"), "0.1.24")
    const text = '{\n  "name": "@bromigos/ghost",\n  "version": "0.1.23",\n  "engines": { "node": ">=22" }\n}\n'
    assert.equal(setVersion(text, "0.1.24"), text.replace("0.1.23", "0.1.24"))
    assert.throws(() => setVersion("{}", "1.0.0"))
  })

  it("reads the real package.json", () => {
    const text = fs.readFileSync(path.join(import.meta.dirname, "..", "package.json"), "utf8")
    const version = JSON.parse(text).version
    assert.equal(JSON.parse(setVersion(text, bumpPatch(version))).version, bumpPatch(version))
  })
})

describe("the status issue", () => {
  it("keeps one section, replaced each time", () => {
    const first = statusBody("", "**No release**, Monday: nothing has merged.")
    assert.match(first, /## Next release/)
    const second = statusBody(first, "**Releasing**, Tuesday: 2 merged.")
    assert.match(second, /<!-- release -->\n\*\*Releasing\*\*, Tuesday: 2 merged\.\n<!-- \/release -->/)
    assert.doesNotMatch(second, /nothing has merged/)
    assert.equal(sayTime(MONDAY), "Monday 21 December, 08:00 PST")
  })
})

describe("the command line", () => {
  it("writes notes since the tag before the one asked for", () => {
    const dir = tempDir("rel-")
    const run = (...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.org", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.org" } })
    run("init", "-q", "-b", "main")
    fs.mkdirSync(path.join(dir, "scripts"))
    for (const f of ["release.mjs", "privacy-scan.mjs"]) fs.copyFileSync(path.join(import.meta.dirname, "..", "scripts", f), path.join(dir, "scripts", f))
    run("add", ".")
    run("commit", "-q", "-m", "ghost 0.1.1 (#1)")
    run("tag", "-a", "v0.1.1", "-m", "v0.1.1")
    fs.mkdirSync(path.join(dir, "docs"))
    fs.writeFileSync(path.join(dir, "docs", "a.md"), "a\n")
    run("add", ".")
    run("commit", "-q", "-m", "Docs: a page (#2)")
    run("commit", "-q", "--allow-empty", "-m", "ghost 0.1.2 (#3)")
    run("tag", "-a", "v0.1.2", "-m", "v0.1.2")
    const link = path.join(tempDir("rel-link-"), "checkout")
    fs.symlinkSync(dir, link)
    for (const at of [dir, link]) {
      const out = execFileSync(process.execPath, [path.join(at, "scripts", "release.mjs"), "notes", "--to", "v0.1.2"], { encoding: "utf8" })
      assert.equal(out.trim(), "<!-- changes -->\n### Docs\n\n- Docs: a page ([#2](https://github.com/bromigos-org/ghost/pull/2))\n<!-- /changes -->", at === link ? "started through a link" : "")
    }
  })
})

describe("main's head counts as green", () => {
  const sha = "a".repeat(40)
  const run = (name, conclusion = "success", status = "completed", more = {}) => ({ name, workflow_id: name, conclusion, status, created_at: "2026-12-21T16:00:00Z", html_url: `https://example.invalid/${name}`, ...more })

  it("only when its own CI ran and passed", () => {
    assert.deepEqual(headVerdict(sha, [run("CI"), run("macOS")], []), [])
    assert.deepEqual(headVerdict(sha, [], []), ["CI hasn't run on aaaaaaa yet"])
    assert.match(headVerdict(sha, [run("CI", null, "in_progress")], [])[0], /CI is still running on aaaaaaa/)
    assert.match(headVerdict(sha, [run("CI", "cancelled")], [])[0], /CI: cancelled/)
    assert.deepEqual(headVerdict(sha, [run("CI", "failure"), run("CI", "success", "completed", { run_attempt: 2 })], []), [], "a re-run that passed stands")
  })

  it("with a workflow path filters left off the head judged by its newest run on main", () => {
    assert.match(headVerdict(sha, [run("CI")], [{ name: "macOS", conclusion: "failure", html_url: "u" }])[0], /macOS: failure/)
    assert.deepEqual(headVerdict(sha, [run("CI"), run("macOS")], [{ name: "macOS", conclusion: "failure", html_url: "u" }]), [], "the head's own run stands")
    assert.deepEqual(headVerdict(sha, [run("CI"), run("Release", "failure")], []), [], "the release workflows aren't checks")
  })
})

describe("the tag", () => {
  const base = { subject: "ghost 0.1.24 (#160)", version: "0.1.24", onMain: true, tagAt: "", head: "h", released: false, newest: "v0.1.23" }
  it("goes on main's head when it is a version merge, once", () => {
    assert.equal(tagDecision(base).tag, "v0.1.24")
    assert.equal(tagDecision({ ...base, onMain: false }).tag, "", "a run by hand on another branch tags nothing")
    assert.equal(tagDecision({ ...base, subject: "Next Turn (#157)" }).tag, "")
    assert.equal(tagDecision({ ...base, version: "0.1.25" }).tag, "", "the subject and package.json agree")
    assert.equal(tagDecision({ ...base, tagAt: "other" }).tag, "", "a tag on another commit stops it")
    assert.equal(tagDecision({ ...base, tagAt: "h", released: true }).tag, "")
    assert.equal(tagDecision({ ...base, newest: "v0.1.25" }).tag, "", "an old push run never tags a superseded version")
    assert.equal(tagDecision({ ...base, newest: "v0.1.25", tagAt: "h" }).tag, "", "nor retries one")
    assert.equal(tagDecision({ ...base, newest: "v0.1.24", tagAt: "h" }).existing, true, "its own tag is no reason to stop")
  })

  it("starts the release again when the tag came and its release didn't", () => {
    assert.deepEqual(tagDecision({ ...base, tagAt: "h" }), { tag: "v0.1.24", existing: true, reason: "v0.1.24 is tagged but has no GitHub Release: starting the release again" })
  })
})

describe("a tag's GitHub Release", () => {
  it("is missing only on GitHub's 404; any other failure stops the run", () => {
    assert.equal(releaseExists("v1.0.0", () => "{}"), true)
    const failing = (stderr) => () => {
      const error = new Error("Command failed")
      error.stderr = stderr
      throw error
    }
    assert.equal(releaseExists("v1.0.0", failing("gh: Not Found (HTTP 404)")), false)
    assert.throws(() => releaseExists("v1.0.0", failing("gh: Bad credentials (HTTP 401)")), /could not read v1\.0\.0's GitHub Release/)
    assert.throws(() => releaseExists("v1.0.0", failing("HTTP 503: private words")), (error) => !/private/.test(error.message), "nothing gh printed")
  })
})

describe("main's own runs", () => {
  it("leave out a pull request's or the merge queue's run of the same commit", () => {
    const sha = "b".repeat(40)
    const runs = [
      { name: "CI", workflow_id: 1, event: "push", head_branch: "main", status: "completed", conclusion: "failure", created_at: "2026-12-21T16:00:00Z", html_url: "u1" },
      { name: "CI", workflow_id: 1, event: "pull_request", head_branch: "x", status: "completed", conclusion: "success", created_at: "2026-12-21T17:00:00Z", html_url: "u2" },
    ]
    assert.match(headVerdict(sha, runs, [])[0], /CI: failure/)
    assert.match(headVerdict(sha, [{ ...runs[0], conclusion: "skipped" }], [])[0], /CI: skipped/, "CI itself must pass, not skip")
  })
})

describe("a failure", () => {
  it("is one line with none of the failed command's output", () => {
    const error = Object.assign(new Error("Command failed: git log\nprivate words"), { path: "git", status: 128, stdout: "private words", stderr: "more private words" })
    const said = failureLine("notes", error)
    assert.equal(said, "release: notes stopped: git failed (exit 128)")
    assert.doesNotMatch(said, /private/)
    assert.match(failureLine("due", { code: "ENOBUFS", spawnargs: ["gh", "api"] }), /output was too long/)
    let parse
    try {
      JSON.parse("{private words")
    } catch (error) {
      parse = error
    }
    assert.equal(failureLine("due", parse), "release: due stopped: a step failed (SyntaxError)", "a parse error's quote of its input stays out")
  })

  it("from the command line says only that line", () => {
    const dir = tempDir("rel-fail-")
    execFileSync("git", ["-C", dir, "init", "-q", "-b", "main"])
    fs.mkdirSync(path.join(dir, "scripts"))
    for (const f of ["release.mjs", "privacy-scan.mjs"]) fs.copyFileSync(path.join(import.meta.dirname, "..", "scripts", f), path.join(dir, "scripts", f))
    let stderr = ""
    try {
      execFileSync(process.execPath, [path.join(dir, "scripts", "release.mjs"), "notes", "--to", "no-such-ref-private-words"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
    } catch (error) {
      stderr = error.stderr
    }
    assert.match(stderr, /^release: notes stopped: git failed \(exit \d+\)\n$/)
  })
})

describe("open pull requests", () => {
  it("are read from every page, this repository's own version pull requests only", () => {
    const own = { repo: { full_name: "bromigos-org/ghost" } }
    const page = (n, from) => Array.from({ length: n }, (_, i) => ({ number: from + i, title: `Change ${from + i}`, head: { ...own, ref: `b${from + i}` } }))
    const fork = { number: 161, title: "ghost 9.9.9", head: { repo: { full_name: "someone/ghost" }, ref: "release-9.9.9" } }
    const version = { number: 160, title: "ghost 0.1.25", head: { ...own, ref: "release-0.1.25" } }
    const text = JSON.stringify([page(100, 1), [fork, version]])
    assert.equal(flatPages(text).length, 102)
    assert.deepEqual(versionPulls(text).map((p) => p.number), [160], "page two's version pull request holds; the fork's doesn't")
    assert.deepEqual(versionPulls(JSON.stringify([page(100, 1)])), [])
    const base = { now: new Date("2026-12-21T16:00:00Z"), event: "schedule", tag: "v0.1.24", pkgVersion: "0.1.24", merges: [{ subject: "x (#1)" }], red: [] }
    assert.equal(decide({ ...base, openPulls: versionPulls(text) }).due, false)
    assert.equal(decide({ ...base, openPulls: versionPulls(JSON.stringify([page(100, 1), [fork]])) }).due, true)
  })
})

describe("the last release", () => {
  it("is the highest version tagged anywhere, not the nearest on main", () => {
    assert.equal(newestOf(["v0.1.23", "v0.2.0", "v0.1.24", "v0.1.9", "v1.0.0-rc.1", "junk"]), "v0.2.0")
    assert.equal(newestOf([]), null)
    const d = decide({ now: new Date("2026-12-21T16:00:00Z"), event: "schedule", tag: newestOf(["v0.1.23", "v0.2.0"]), pkgVersion: "0.1.23", merges: [{ subject: "x (#1)" }], openPulls: [], red: [] })
    assert.equal(d.version, "0.2.1", "never a v0.1.24 under a released v0.2.0")
    const off = decide({ now: new Date("2026-12-21T16:00:00Z"), event: "schedule", tag: "v0.2.0", pkgVersion: "0.1.23", merges: [{ subject: "x (#1)" }], openPulls: [], red: [], tagOnMain: false })
    assert.equal(off.due, false, "a newest release that isn't on main stops the schedule")
    assert.match(off.reason, /v0\.2\.0 isn't on main/)
  })
})
