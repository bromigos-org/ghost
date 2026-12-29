#!/usr/bin/env node
// ghost's scheduled releases (README, "Releases"): whether a weekday's run tags and releases main's newest green commit,
// the version it brings, the notes, and whether a hand-made version merge to main is a version to tag. The workflows
// (.github/workflows/release-schedule.yml, release-tag.yml, release.yml) run it.
//
//   node scripts/release.mjs due [--event EVENT]        due=1|0, version=, sha= (main's newest green commit), reason=
//   node scripts/release.mjs notes [--to REF]           the notes: merged pull requests' titles since the last tag, grouped
//   node scripts/release.mjs bump VERSION               package.json's version set to VERSION
//   node scripts/release.mjs tag-due [--sha SHA]        tag=vX.Y.Z when SHA (main's head) is a version merge not yet tagged
//                                                       (existing=1: tagged, but its GitHub Release never came)
//   node scripts/release.mjs status --due 0|1 --reason TEXT [--run-url URL] [--dry-run]
//
// GitHub is read with gh (GH_TOKEN); git reads this checkout, which needs its tags (fetch-depth 0).

import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { scanText } from "./privacy-scan.mjs"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
export const REPO = "bromigos-org/ghost"
const URL = `https://github.com/${REPO}`
export const VERSION_SUBJECT = /^ghost (\d+\.\d+\.\d+)(?: \(#\d+\))?$/
const TAG = /^v(\d+)\.(\d+)\.(\d+)$/
export const STATUS_LABEL = "release-schedule"
/** An error in our own words, safe to print. */
export class ReleaseError extends Error {}
const STATUS_TITLE = "Release schedule: what goes out next, and why not"
// The workflows that are the release itself, not a test of main.
// What must have passed on the very commit that is released, the Mac included.
const REQUIRED = ["CI", "Contract", "macOS"]
// How far back from main's head a green commit is looked for: one request to GitHub each.
const LOOK_BACK = 25
const NOT_CHECKS = new Set(["Release", "Publish to npm", "release-schedule", "release-tag", "macOS runner", "Install from the public address"])

// Each change goes under the first group whose paths it touches; the order is the notes' order.
export const GROUPS = [
  ["Your company, its tickets and sessions", ["packages/company/", "packages/tickets/", "packages/tasks/", "packages/session/", "packages/control/"]],
  ["The sandbox and Claude Code", ["packages/box/", "packages/claude/", "packages/guard/", "packages/trust/"]],
  ["Bringing sessions in", ["packages/transfer/"]],
  ["Sign-in, keys and models", ["packages/account/", "packages/keys/", "packages/gateway/", "packages/providers/"]],
  ["Ghosts, jobs and review", ["packages/delegate/", "packages/review/", "packages/jobs/", "packages/mcp/", "packages/servers/", "packages/context/"]],
  ["In the terminal", ["adapters/", "opencode-layer/", "bin/", "packages/brand/", "packages/herdr/"]],
  ["Installing", ["install.sh"]],
  ["Docs", ["docs/", "README.md"]],
  ["Tests and tools", ["test/", "contract/", "scripts/", ".github/", "bench/"]],
]

export function groupOf(files) {
  for (const [name, prefixes] of GROUPS) if (files.some((f) => prefixes.some((p) => f === p || f.startsWith(p)))) return name
  return "Other changes"
}

/** One change's line: its title, the pull request linked; withheld when the privacy scan refuses it. */
export function line(subject) {
  const m = subject.match(/^(.*?)\s*\(#(\d+)\)$/)
  const title = m ? m[1] : subject
  const words = scanText("notes", title).length ? "(withheld by the privacy check)" : title
  return m ? `- ${words} ([#${m[2]}](${URL}/pull/${m[2]}))` : `- ${words}`
}

/** The notes for [{subject, files}] (newest first, as git logs them), grouped, between the markers
 *  bromigOS's package pull request reads them by. */
export function notes(changes) {
  const kept = changes.filter((c) => !VERSION_SUBJECT.test(c.subject))
  if (!kept.length) return "<!-- changes -->\nNo changes since the last release.\n<!-- /changes -->"
  const byGroup = new Map([...GROUPS.map(([g]) => [g, []]), ["Other changes", []]])
  for (const c of [...kept].reverse()) byGroup.get(groupOf(c.files)).push(line(c.subject))
  const parts = [...byGroup].filter(([, lines]) => lines.length).map(([g, lines]) => `### ${g}\n\n${lines.join("\n")}`)
  return `<!-- changes -->\n${parts.join("\n\n")}\n<!-- /changes -->`
}

export function bumpPatch(version) {
  const [a, b, c] = version.split(".").map(Number)
  return `${a}.${b}.${c + 1}`
}

/** package.json's text with its version set, nothing else touched. */
export function setVersion(text, version) {
  const out = text.replace(/("version"\s*:\s*")[^"]+(")/, `$1${version}$2`)
  if (out === text && !text.includes(`"version": "${version}"`)) throw new ReleaseError("package.json has no version line")
  return out
}

const newer = (a, b) => {
  const x = a.split(".").map(Number), y = b.split(".").map(Number)
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]
  return false
}

/** Whether a merge changes what people install: package.json's `files`, or package.json itself. Checks, tests and the
 *  repository's own pages alone are no reason for a release; they are named in the next one's notes. */
export function shipped(files, patterns) {
  const globs = ["package.json", ...patterns].map((p) => new RegExp(`^${p.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*/g, "\0").replace(/\*/g, "[^/]*").replace(/\0/g, ".*")}$`))
  return files.some((file) => globs.some((glob) => glob.test(file)))
}

/** {due, reason, version} for a weekday's run. `ships`: how many of the merges change what people install. `ahead`: how many
 *  commits of main are newer than the green one released, and wait for the next release. */
export function decide({ now, event, tag, pkgVersion, merges, openPulls, red, tagOnMain = true, ships = merges.length, ahead = 0 }) {
  // package.json on main may lag the tags: release.yml takes the version from the tag
  const day = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", weekday: "short" }).format(now)
  if (event === "schedule" && (day === "Sat" || day === "Sun")) return { due: false, reason: "it's the weekend in California: releases are cut on weekdays" }
  if (openPulls.length) return { due: false, reason: `the version pull request #${openPulls[0].number} is still open: the next waits until it lands through the merge line or is closed` }
  if (tag && !tagOnMain) return { due: false, reason: `the newest release ${tag} isn't on main, so what main would add to it can't be told: a person decides the next one` }
  const last = tag ? tag.slice(1) : "0.0.0"
  if (newer(pkgVersion, last)) return { due: false, reason: `package.json says ${pkgVersion} but ${tag || "no tag"} is the newest tag: release-tag tags it, or it needs a look` }
  if (!merges.length) return { due: false, reason: `nothing has merged since ${tag || "the start"}` }
  if (!ships) return { due: false, reason: `only checks, tests and pages have changed since ${tag || "the start"}: nothing new to install` }
  if (red.length) return { due: false, reason: `main isn't green, and no release is cut from a red main: ${red.join("; ")}` }
  const version = bumpPatch(last)
  return { due: true, version, reason: `${merges.length} merged since ${tag}, and main is green${ahead ? ` up to there (${ahead} newer on main ${ahead === 1 ? "isn't" : "aren't"} green yet)` : ""}: ghost ${version}` }
}

/** Words for what keeps main's head from counting as green, from its own runs (each workflow's newest attempt) and
 *  each check workflow's newest finished push run on main (for one that path filters left off the head): [] when
 *  green. A head with no CI run of its own, or one still running, isn't green. */
export function headVerdict(sha, headRuns, newestOnMain, required = "CI") {
  const must = [required].flat()
  const out = []
  const newest = new Map()
  for (const r of headRuns) {
    // main's own push runs: a pull request's or the merge queue's run of the same commit says nothing about main
    if (NOT_CHECKS.has(r.name) || (r.event && r.event !== "push") || (r.head_branch && r.head_branch !== "main")) continue
    const key = r.workflow_id ?? r.name
    const had = newest.get(key)
    if (!had || `${r.created_at}|${r.run_attempt ?? 1}` > `${had.created_at}|${had.run_attempt ?? 1}`) newest.set(key, r)
  }
  const runs = [...newest.values()]
  const short = String(sha).slice(0, 7)
  for (const name of must) if (!runs.some((r) => r.name === name)) out.push(`${name} hasn't run on ${short} yet`)
  for (const r of runs) {
    if (r.status !== "completed") out.push(`${r.name} is still running on ${short} (${r.html_url})`)
    else if (!["success", "neutral", "skipped"].includes(r.conclusion) || (must.includes(r.name) && r.conclusion !== "success"))
      out.push(`${r.name}: ${r.conclusion} on ${short} (${r.html_url})`)
  }
  const onHead = new Set(runs.map((r) => r.name))
  for (const r of newestOnMain) if (!onHead.has(r.name) && !["success", "neutral", "skipped"].includes(r.conclusion)) out.push(`${r.name}: ${r.conclusion} (${r.html_url})`)
  return out
}

/** The newest of `commits` (newest first) that is green: { at, red }, `at` its place or -1, `red` what keeps the first from it. */
export function newestGreen(commits, redOn) {
  let red = []
  for (const [at, sha] of commits.entries()) {
    const found = redOn(sha)
    if (!found.length) return { at, red: [] }
    if (at === 0) red = found
  }
  return { at: -1, red }
}

/** Whether main's head is a version to tag: {tag, existing, reason}. existing: the tag is there, on this commit, but its
 *  GitHub Release never came (a start that failed after the tag), so the release is started again. */
export function tagDecision({ subject, version, onMain, tagAt, head, released, newest }) {
  // onMain: the commit is main's or one main has since moved past (a push run reads the commit pushed).
  // newest: the newest version tag anywhere, so an old push run never tags or retries a superseded version.
  const m = subject.match(VERSION_SUBJECT)
  const tag = `v${version}`
  if (!onMain) return { tag: "", reason: "the commit isn't on main: only main's version merges are tagged" }
  if (newest && newest !== tag && !newer(version, newest.slice(1))) return { tag: "", reason: `${version} is superseded: ${newest} is newer` }
  // the subject is someone's words: it stays out of the (public) log
  if (!m || m[1] !== version) return { tag: "", reason: "this commit isn't a version merge (\"ghost X.Y.Z\" with package.json at X.Y.Z)" }
  if (tagAt && tagAt !== head) return { tag: "", reason: `${tag} exists on another commit (${tagAt.slice(0, 7)})` }
  if (tagAt && released) return { tag: "", reason: `${tag} is tagged and released already` }
  if (tagAt) return { tag, existing: true, reason: `${tag} is tagged but has no GitHub Release: starting the release again` }
  if (newest && !newer(version, newest.slice(1))) return { tag: "", reason: `${version} isn't newer than ${newest}` }
  return { tag, reason: `main's head is ghost ${version}, not yet tagged` }
}

/** The highest vX.Y.Z of `tags`, or null. */
export function newestOf(tags) {
  return tags.filter((t) => TAG.test(t)).reduce((a, t) => (!a || newer(t.slice(1), a.slice(1)) ? t : a), null)
}

export function statusBody(old, text) {
  if (!old || !old.includes("<!-- release -->"))
    old = "The release schedule keeps this issue up to date with its latest decision (README, \"Releases\").\n\n" +
      "## Next release\n\nEvery weekday morning, when something people install has changed since the last release and main " +
      "has a commit that is green: the newest such commit gets the next version's tag, and the GitHub Release follows once the tests pass on it.\n\n<!-- release -->\nNot run yet.\n<!-- /release -->\n"
  return old.replace(/<!-- release -->[\s\S]*?<!-- \/release -->/, () => `<!-- release -->\n${text}\n<!-- /release -->`)
}

export function sayTime(now) {
  const f = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZoneName: "short" })
  const p = Object.fromEntries(f.formatToParts(now).map((x) => [x.type, x.value]))
  return `${p.weekday} ${p.day} ${p.month}, ${p.hour}:${p.minute} ${p.timeZoneName}`
}

// ------------------------------------------------------------------ the command line

// Big enough for a long history or a full API page; what a command printed never reaches the log (failureLine).
const BUFFER = 64 * 1024 * 1024
const git = (...args) => execFileSync("git", ["-C", ROOT, ...args], { encoding: "utf8", maxBuffer: BUFFER, stdio: ["ignore", "pipe", "pipe"] }).trim()
const gh = (...args) => execFileSync("gh", args, { encoding: "utf8", maxBuffer: BUFFER, stdio: ["ignore", "pipe", "pipe"] }).trim()

/** One line for a failure, with no output of the command that failed: its stdout and stderr can hold commit
 *  subjects or pull request text the privacy scan never saw, and this log is public. */
export function failureLine(cmd, error) {
  // the program's name alone: from execFileSync's "Command failed: <program> <arguments>", never its arguments
  const named = typeof error?.path === "string" ? error.path : Array.isArray(error?.spawnargs) ? String(error.spawnargs[0]) : (/^Command failed: (\S+)/.exec(String(error?.message ?? "")) || [])[1]
  const what = named && /^[\w./-]+$/.test(named) ? path.basename(named) : "a step"
  const why = error?.code === "ENOBUFS" ? "its output was too long" : error?.status != null ? `exit ${error.status}` : error?.name || "an error"
  return `release: ${cmd} stopped: ${what} failed (${why})`
}
const ghJson = (p) => JSON.parse(gh("api", "-H", "Accept: application/vnd.github+json", p) || "null")
// every page of a list (gh api --paginate --slurp), as one list
export const flatPages = (text) => (JSON.parse(text || "[]") || []).flat()

/** The open version pull requests in every page of open pull requests: this repository's own branches
 *  only (a fork's pull request named like one holds nothing), titled "ghost X.Y.Z" or on a release- branch. */
export function versionPulls(text) {
  return flatPages(text).filter((p) => p?.head?.repo?.full_name === REPO && (VERSION_SUBJECT.test(String(p.title)) || String(p.head.ref).startsWith("release-")))
}

function newestTag(ref = "origin/main") {
  try {
    const t = git("describe", "--tags", "--abbrev=0", "--match", "v[0-9]*", ref)
    return TAG.test(t) ? t : null
  } catch {
    return null
  }
}

/** [{subject, files}] on `to`'s first-parent line since the newest tag before it. */
function changes(to = "origin/main", since = undefined) {
  since ??= newestTag(`${to}^`) ?? newestTag(to)
  const range = since ? `${since}..${to}` : to
  const out = git("log", "--first-parent", "--format=%x1e%s", "--name-only", range)
  return out.split("\x1e").filter((x) => x.trim()).map((block) => {
    const [subject, ...files] = block.split("\n").filter(Boolean)
    return { subject, files }
  })
}

/** Whether `tag` has a GitHub Release: true, false on GitHub's 404, and a thrown error for anything else. */
export function releaseExists(tag, call = (p) => execFileSync("gh", ["api", p], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })) {
  try {
    call(`repos/${REPO}/releases/tags/${tag}`)
    return true
  } catch (error) {
    if (/HTTP 404|Not Found/.test(`${error.stderr ?? ""}${error.message ?? ""}`)) return false
    // what gh printed stays out: this log is public
    throw new ReleaseError(`could not read ${tag}'s GitHub Release (gh failed${error?.status != null ? `, exit ${error.status}` : ""})`)
  }
}

/** What keeps a commit of main from being green (headVerdict), read from GitHub: sha -> []. */
function redOnMain() {
  const newestOnMain = []
  for (const w of ghJson(`repos/${REPO}/actions/workflows?per_page=100`).workflows) {
    if (w.state !== "active" || NOT_CHECKS.has(w.name)) continue
    const runs = ghJson(`repos/${REPO}/actions/workflows/${w.id}/runs?branch=main&event=push&status=completed&per_page=20`).workflow_runs
    const last = runs.find((r) => r.conclusion !== "cancelled")
    if (last) newestOnMain.push({ name: w.name, conclusion: last.conclusion, html_url: last.html_url })
  }
  return (sha) => headVerdict(sha, ghJson(`repos/${REPO}/actions/runs?head_sha=${sha}&per_page=100`).workflow_runs, newestOnMain, REQUIRED)
}

function emit(kv) {
  const lines = Object.entries(kv).map(([k, v]) => `${k}=${String(v ?? "").replace(/\n/g, " ")}`)
  console.log(lines.join("\n"))
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, lines.join("\n") + "\n")
  if (process.env.GITHUB_STEP_SUMMARY && "reason" in kv) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### ${kv.due === "1" ? "Due" : "Skipped"}\n\n${kv.reason}\n\n`)
}

function arg(args, name, fallback = "") {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : fallback
}

function main(argv) {
  const [cmd, ...args] = argv
  if (cmd === "notes") {
    const to = arg(args, "--to", "HEAD")
    console.log(notes(changes(to, arg(args, "--since") || undefined)))
  } else if (cmd === "bump") {
    const file = path.join(ROOT, "package.json")
    fs.writeFileSync(file, setVersion(fs.readFileSync(file, "utf8"), args[0]))
  } else if (cmd === "due") {
    // the newest release anywhere, not only the nearest on main: a newer one from elsewhere is never superseded
    const tag = newestOf(git("tag", "-l", "v*").split("\n"))
    let tagOnMain = true
    if (tag) {
      try {
        git("merge-base", "--is-ancestor", tag, "origin/main")
      } catch {
        tagOnMain = false
      }
    }
    const since = (to) => (tagOnMain ? changes(to, tag ?? undefined).filter((c) => !VERSION_SUBJECT.test(c.subject)) : [])
    const pkg = JSON.parse(git("show", "origin/main:package.json"))
    const pkgVersion = pkg.version
    const shipping = (merges) => merges.filter(({ files }) => shipped(files, pkg.files ?? [])).length
    let merges = since("origin/main")
    let sha = git("rev-parse", "origin/main")
    let ahead = 0
    let red = []
    const openPulls = versionPulls(gh("api", "--paginate", "--slurp", "-H", "Accept: application/vnd.github+json", `repos/${REPO}/pulls?state=open&per_page=100`))
    // Not the head alone: a landing puts it back by a whole round of checks, and then nothing would go out while work lands.
    if (shipping(merges)) {
      const commits = git("rev-list", "--first-parent", `--max-count=${LOOK_BACK}`, tag ? `${tag}..${sha}` : sha).split("\n").filter(Boolean)
      const green = newestGreen(commits, redOnMain())
      red = green.red
      // A green commit with nothing new to install in it is no release; then what keeps the head back is the reason.
      const found = green.at > 0 ? since(commits[green.at]) : merges
      if (green.at > 0 && !shipping(found)) red = [`the newest green commit ${commits[green.at].slice(0, 7)} has nothing new to install, and the ones after it aren't green yet`]
      else if (green.at >= 0) (merges = found), (sha = commits[green.at]), (ahead = green.at)
    }
    const ships = shipping(merges)
    const d = decide({ now: new Date(), event: arg(args, "--event", "workflow_dispatch"), tag, pkgVersion, merges, openPulls, red, tagOnMain, ships, ahead })
    // the very commit judged green is the one tagged, however far main moves meanwhile
    emit({ due: d.due ? "1" : "0", version: d.version ?? "", sha: d.due ? sha : "", base: tag ?? "", reason: d.reason })
  } else if (cmd === "tag-due") {
    // the commit a push run was for (--sha), else main's head; read from git, never checked out (a detached
    // checkout prints its subject)
    const head = git("rev-parse", `${arg(args, "--sha") || "origin/main"}^{commit}`)
    const version = JSON.parse(git("show", `${head}:package.json`)).version
    const tag = `v${version}`
    let onMain = false
    try {
      git("merge-base", "--is-ancestor", head, "origin/main")
      onMain = true
    } catch {
      onMain = false
    }
    let tagAt = ""
    try {
      tagAt = git("rev-parse", `refs/tags/${tag}^{commit}`)
    } catch {
      tagAt = ""
    }
    // whether its GitHub Release exists: only a 404 says no; any other failure stops here, rather than release twice
    let released = false
    if (tagAt === head) released = releaseExists(tag)
    const newest = newestOf(git("tag", "-l", "v*").split("\n"))
    const d = tagDecision({ subject: git("log", "-1", "--format=%s", head), version, onMain, tagAt, head, released, newest })
    emit({ tag: d.tag, sha: d.tag ? head : "", existing: d.existing ? "1" : "", reason: d.reason })
  } else if (cmd === "status") {
    const due = arg(args, "--due") === "1"
    const runUrl = arg(args, "--run-url")
    const text = `**${due ? "Releasing" : "No release"}**, ${sayTime(new Date())}: ${arg(args, "--reason").replace(/\.$/, "")}.${runUrl ? ` ([the run](${runUrl}))` : ""}`
    if (args.includes("--dry-run")) return console.log(`would post on the ${STATUS_LABEL} issue: ${text}`)
    try {
      gh("label", "create", STATUS_LABEL, "-R", REPO, "--color", "0E8A16", "--description", "The release schedule's decisions (one open issue)")
    } catch {
      // there already
    }
    const number = gh("issue", "list", "-R", REPO, "--label", STATUS_LABEL, "--state", "open", "--json", "number", "-q", ".[0].number // empty")
    if (number) {
      const old = gh("issue", "view", number, "-R", REPO, "--json", "body", "-q", ".body")
      const body = statusBody(old, text)
      if (body !== old) gh("issue", "edit", number, "-R", REPO, "--body", body)
    } else gh("issue", "create", "-R", REPO, "--title", STATUS_TITLE, "--label", STATUS_LABEL, "--body", statusBody("", text))
    console.log(`posted: ${text}`)
  } else {
    console.error("usage: node scripts/release.mjs due|notes|bump|tag-due|status ...")
    process.exit(2)
  }
}

// Node names this file by where it really is; it may have been started through a link (macOS's temporary folder is one).
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2))
  } catch (error) {
    // only our own errors (ReleaseError) are printed as they are; anything else (a command's failure, a parse
    // error quoting its input) is summed up without its text
    console.error(error instanceof ReleaseError ? `release: ${process.argv[2]} stopped: ${error.message}` : failureLine(process.argv[2], error))
    process.exit(1)
  }
}
