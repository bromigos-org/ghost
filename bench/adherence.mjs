// Ghost process-rule adherence over a repository's history, one rule at a time (bench/adherence.js).
//
//   node bench/adherence.mjs [--dir <checkout>] [--until <rev>] [--since <rev>] [--author <regex>] [--brief]
//
// Commits whose author matches --author (by default the ghosts' bromigos-agent[bot]) are the ghost group; the
// rest are a reference group, scored the same way. Each commit is diffed against its first parent; in a
// shallow clone, a commit whose parent is missing is left out (`skipped_shallow`), never scored as a root. Prints JSON:
// each group's per-rule counts, the ghost commits one by one, and the rules a commit cannot show (`unknown`).
// --brief prints the counts as plain lines instead (brief()).

import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { RULES, score, summarize, unknown } from "./adherence.js"

const git = (dir, args) => execFileSync("git", ["-c", "core.quotePath=false", ...args], { cwd: dir, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 })

const NULL_BLOB = /^0+$/
const NULL_SHA = "0".repeat(40)
const GITLINK = "160000"

/** The added and removed lines between two blobs (a missing side is all-zero), never matched by path. */
export function blobLines(dir, from, to) {
  const lines = (sha) => (NULL_BLOB.test(sha) ? [] : git(dir, ["cat-file", "blob", sha]).replace(/\n$/, "").split("\n"))
  if (NULL_BLOB.test(from)) return { added: lines(to), removed: [] }
  if (NULL_BLOB.test(to)) return { added: [], removed: lines(from) }
  const patch = git(dir, ["diff", "-U0", "--no-color", "--no-ext-diff", "--no-textconv", from, to])
  const added = []
  const removed = []
  let body = false
  for (const line of patch.split("\n")) {
    if (line.startsWith("@@")) body = true
    else if (body && line.startsWith("+")) added.push(line.slice(1))
    else if (body && line.startsWith("-")) removed.push(line.slice(1))
  }
  return { added, removed }
}

/** The commits a shallow clone has without their parents: they cannot be diffed, so they are not scored. */
export function shallowBoundary(dir) {
  const file = path.resolve(dir, git(dir, ["rev-parse", "--git-path", "shallow"]).trim())
  return fs.existsSync(file) ? new Set(fs.readFileSync(file, "utf8").split("\n").filter(Boolean)) : new Set()
}

/** One commit, as score() takes it, against its first parent: each file from git's NUL-separated raw diff, its
 * lines read by blob id, so a name git would quote in a patch header never loses its lines. */
export function readCommit(dir, sha) {
  const [head, ...rest] = git(dir, ["show", "-s", "--format=%an%x1f%s%x1f%b", sha]).split("\x1f")
  const [subject, body] = [rest[0], rest.slice(1).join("\x1f")]
  const parent = git(dir, ["rev-list", "--parents", "-n", "1", sha]).trim().split(" ")[1]
  const raw = git(dir, ["diff-tree", "-r", "-z", "-M", "--no-commit-id", "--raw", ...(parent ? [parent, sha] : ["--root", sha])]).split("\0")
  const files = []
  for (let i = 0; i < raw.length - 1; ) {
    const [fromMode, toMode, fromBlob, toBlob, code] = raw[i++].slice(1).split(" ")
    const status = code[0]
    const f = status === "R" || status === "C" ? { status, from: raw[i++], path: raw[i++] } : { status, path: raw[i++] }
    // A submodule (gitlink, mode 160000) names a commit, not a blob: it has no lines of its own here.
    const side = (mode, sha) => (mode === GITLINK ? NULL_SHA : sha)
    files.push({ ...f, ...blobLines(dir, side(fromMode, fromBlob), side(toMode, toBlob)) })
  }
  return { sha: sha.slice(0, 7), author: head, subject, body: body.trim(), files }
}

export function parseArgs(argv) {
  const args = { dir: process.cwd(), until: "HEAD", since: null, author: "^bromigos-agent\\[bot\\]$", brief: false }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--brief") {
      args.brief = true
      continue
    }
    const key = argv[i].replace(/^--/, "")
    if (!(key in args) || argv[i + 1] === undefined) throw new Error("usage: node bench/adherence.mjs [--dir <checkout>] [--until <rev>] [--since <rev>] [--author <regex>]")
    args[key] = argv[++i]
  }
  return args
}

export function main(argv) {
  const args = parseArgs(argv)
  const range = args.since ? `${args.since}..${args.until}` : args.until
  const shas = git(args.dir, ["rev-list", "--reverse", range]).split("\n").filter(Boolean)
  const shallow = git(args.dir, ["rev-parse", "--is-shallow-repository"]).trim() === "true"
  const boundary = shallowBoundary(args.dir)
  const author = new RegExp(args.author)
  const ghost = []
  const others = []
  const skipped = []
  for (const sha of shas) {
    if (boundary.has(sha)) {
      skipped.push(sha.slice(0, 7))
      continue
    }
    const commit = readCommit(args.dir, sha)
    ;(author.test(commit.author) ? ghost : others).push(score(commit))
  }
  return {
    range,
    shallow,
    skipped_shallow: skipped,
    author: args.author,
    ghost: summarize(ghost),
    others: summarize(others),
    ghost_commits: ghost,
    proxy_rules: RULES.filter((r) => r.kind === "proxy").map(({ id, rule, measured }) => ({ id, rule, measured })),
    unknown: unknown(),
  }
}

/** The report as plain lines: the group sizes, each proxy's held/applied per group, the unknown rules. */
export function brief(report) {
  const count = (p) => (p.applies ? `${p.held}/${p.applies}` : "n/a")
  const others = Object.fromEntries(report.others.proxy.map((p) => [p.id, p]))
  return [
    `range ${report.range}${report.shallow ? ` (shallow clone: ${report.skipped_shallow.length} boundary commit${report.skipped_shallow.length === 1 ? "" : "s"} left out, older commits are missing)` : ""}`,
    `ghost commits: ${report.ghost.commits}, other commits: ${report.others.commits}`,
    ...report.ghost.proxy.map((p) => `proxy ${p.id}: ghost ${count(p)}, others ${count(others[p.id])}${p.broke.length ? ` (ghost broke: ${p.broke.join(" ")})` : ""}`),
    `unknown rules (${report.unknown.length}): ${report.unknown.map((r) => r.id).join(", ")}`,
  ].join("\n")
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2)
  const report = main(argv)
  process.stdout.write(`${parseArgs(argv).brief ? brief(report) : JSON.stringify(report, null, 2)}\n`)
}
