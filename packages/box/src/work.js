// The work of a `ghost --sandbox` session, in and out. A job never touches your folder: the session works in a
// repository of its own, made from the commit you are on, and what it did comes back as branches you can look at.
//
// git runs what a repository's own files tell it to (hooks, core.fsmonitor, filters), so after a job has written to
// a repository, no git command runs in it outside a box. The way back is a bundle: one file, made inside a box,
// from which git outside only reads commits.

import { spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"

export const BUNDLE_LIMIT = 2 * 1024 ** 3
const MAX_BRANCHES = 50
// Nothing of yours that git would run or ask takes part in ghost's own commands.
const QUIET = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "core.pager=cat"]

function git(cwd, args, { input, allow = [0] } = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")))
  const run = spawnSync("git", [...QUIET, ...args], { cwd, input, env: { ...env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" }, encoding: "utf8", maxBuffer: 1 << 28 })
  if (run.error) throw run.error
  if (!allow.includes(run.status)) throw new Error(`git ${args.find((arg) => !arg.startsWith("-") && !arg.includes("="))} failed: ${clean(run.stderr.trim().split("\n").at(-1) ?? "")}`)
  return run.stdout
}

// A job's text (a commit's message, an author, a file's name) on your terminal: without control characters, or the
// marks that make text read in another order.
export const clean = (text) => String(text).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "?")

// The repository `folder` is in: { root, at (the folder within it), base, dirty, name, email }. Throws when there is none.
export function repositoryOf(folder) {
  let root
  try {
    root = git(folder, ["rev-parse", "--show-toplevel"]).trim()
  } catch {
    throw new Error("--sandbox works in a git repository: the session gets a copy of it, and its work comes back as a branch. This folder is in none (git init, and a first commit, make it one)")
  }
  let base
  try {
    base = git(root, ["rev-parse", "--verify", "HEAD^{commit}"]).trim()
  } catch {
    throw new Error("--sandbox starts from your last commit, and this repository has none yet")
  }
  if (base.length !== 40) throw new Error("--sandbox can't work in a repository with SHA-256 names yet")
  const value = (name) => git(root, ["config", "--get", name], { allow: [0, 1] }).trim()
  return { root, at: path.relative(root, fs.realpathSync(folder)), base, dirty: Boolean(git(root, ["status", "--porcelain", "--untracked-files=normal", "--ignore-submodules"]).trim()), name: value("user.name"), email: value("user.email") }
}

// A repository at `tree` with `commit` and its history on the branch `work`, and nothing else of `root`: no other
// branch, no stash, no settings, and no file shared with it. Its files are put in place inside a box (CHECKOUT).
export function makeTree({ root, commit, tree }) {
  fs.mkdirSync(tree, { recursive: true, mode: 0o700 })
  git(tree, ["init", "--quiet", "--template=", "--initial-branch=work", "."])
  // upload-pack hands out what a ref names, so the commit is asked for under a name of its own for that moment.
  const ref = `refs/ghost/out/${path.basename(path.dirname(tree))}`
  git(root, ["update-ref", ref, commit])
  try {
    git(tree, ["-c", "protocol.file.allow=always", "fetch", "--quiet", "--no-tags", "--no-recurse-submodules", "--no-write-fetch-head", "--no-auto-maintenance", "--update-head-ok", `file://${root}`, `${ref}:refs/heads/work`])
  } finally {
    git(root, ["update-ref", "-d", ref])
  }
}
export const CHECKOUT = "git reset --quiet --hard work"

// Run inside a box without network after the session: what was not committed becomes a commit of its own, and every
// branch with something new goes into one bundle, under names that are only numbers. `$1` is the base commit.
export const COLLECT = `
set -e
git worktree prune
git worktree list --porcelain | sed -n 's/^worktree //p' > /tmp/trees
while read -r tree; do
  [ -n "$(git -C "$tree" status --porcelain)" ] || continue
  git -C "$tree" add -A
  git -C "$tree" commit --quiet --no-verify -m "Changes the session had not committed"
done < /tmp/trees
n=0
save() {
  [ "$(git rev-list --count "$2" --not "$3")" = 0 ] && return 0
  git update-ref "refs/box/$n" "$2"
  printf '%s\\n' "$1" >> /out/names
  n=$((n + 1))
}
save work HEAD "$1"
git for-each-ref --format='%(refname)' refs/heads | while read -r ref; do echo "$ref"; done > /tmp/refs
head=$(git rev-parse HEAD)
while read -r ref; do
  [ "$(git rev-parse "$ref")" = "$head" ] || save "\${ref#refs/heads/}" "$ref" "$1"
done < /tmp/refs
[ $n = 0 ] || git bundle create --quiet --version=2 /out/work.bundle $(git for-each-ref --format='%(refname)' refs/box) --not "$1"
`
// Then the jobs' own folders, which were part of that repository, go: in a box too, for a job can put links there.
export const SWEEP = 'rm -rf "$HOME/.local/state/ghost-shift/worktrees"'

// Files a job changed that run something, or change what runs, when you use the branch.
const RUNS = [
  [/(^|\/)\.git(attributes|modules)$/, "changes what git does with files"],
  [/(^|\/)\.lfsconfig$/, "can point git-lfs at another server"],
  [/(^|\/)(\.githooks|\.husky|hooks)\//, "a git hook's folder"],
  [/(^|\/)(\.envrc|mise\.toml|\.mise\.toml|\.tool-versions)$/, "runs when you enter the folder"],
  [/(^|\/)(\.vscode|\.idea|\.devcontainer)\//, "an editor's tasks and settings"],
  [/(^|\/)(opencode\.jsonc?|\.opencode\/.*|\.claude\/.*|\.mcp\.json)$/, "a coding agent's settings"],
  [/^(\.github|\.gitlab|\.circleci|\.forgejo)\/|^\.gitlab-ci\.yml$|(^|\/)Jenkinsfile$/, "runs in CI"],
  [/(^|\/)(package\.json|Makefile|makefile|GNUmakefile|justfile|Justfile|Taskfile\.ya?ml|build\.rs|setup\.py|pyproject\.toml|conftest\.py|CMakeLists\.txt|.*\.gradle(\.kts)?|\.pre-commit-config\.yaml|\.npmrc|\.yarnrc\.yml|Cargo\.toml|\.cargo\/.*)$/, "runs when you build or test"],
]
export const whatRuns = (files, hooksPath = null) =>
  files.flatMap((file) => {
    if (hooksPath && (file === hooksPath || file.startsWith(`${hooksPath}/`))) return [{ file, why: "YOUR git hooks run from here: checking the branch out runs it" }]
    const found = RUNS.find(([pattern]) => pattern.test(file))
    return found ? [{ file, why: found[1] }] : []
  })

// A folder git takes for a repository when you are in it, with settings the job wrote: one with a HEAD and either
// objects, or a commondir, which says that the rest is in some other folder. Whatever is in them, and in any case.
const GIT_PARTS = new Set(["head", "objects", "commondir"])
const isRepository = (has) => has.has("head") && (has.has("objects") || has.has("commondir"))
// `changed`: every path any of the new commits adds or changes; `present`: every path at their tips and at the base.
export function hiddenRepository(changed, present) {
  const folders = new Map()
  for (const file of new Set([...changed, ...present])) {
    const parts = file.toLowerCase().split("/")
    parts.forEach((part, at) => {
      if (!GIT_PARTS.has(part)) return
      const folder = parts.slice(0, at).join("/")
      if (!folders.has(folder)) folders.set(folder, new Set())
      folders.get(folder).add(part)
    })
  }
  for (const [folder, has] of folders)
    if (isRepository(has) && (has.has("commondir") || changed.some((file) => folder === "" || file.toLowerCase().startsWith(`${folder}/`)))) return folder || "the top folder"
  return null
}

// Files kept after a session that could not be brought back: nothing in them is a repository to git any more.
export function disarm(folder) {
  const entries = fs.readdirSync(folder, { withFileTypes: true })
  const repository = isRepository(new Set(entries.map(({ name }) => name.toLowerCase())))
  for (const entry of entries) {
    const name = entry.name.toLowerCase()
    let at = path.join(folder, entry.name)
    if (name === ".git" || (name === "head" && repository)) fs.renameSync(at, (at = path.join(folder, `${entry.name.replace(/^\./, "")}-of-the-session`)))
    if (entry.isDirectory()) disarm(at)
  }
}

// A bundle a job may have had a hand in: a plain file, of a size that is sane, whose head is the plain old kind.
// Copied to `to`, where no job can change it after it was looked at.
export function takeBundle(from, to, { limit = BUNDLE_LIMIT } = {}) {
  let handle
  try {
    handle = fs.openSync(from, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
  } catch (error) {
    if (error.code === "ENOENT") return false
    throw new Error("the session's work did not come back as a plain file")
  }
  try {
    const info = fs.fstatSync(handle)
    if (!info.isFile()) throw new Error("the session's work did not come back as a plain file")
    if (info.size > limit) throw new Error(`the session's work is ${Math.round(info.size / 1024 ** 2)} MB, more than ghost takes back`)
    const start = Buffer.alloc(Math.min(info.size, 64 * 1024))
    fs.readSync(handle, start, 0, start.length, 0)
    const head = start.toString("latin1").split("\n\n")[0].split("\n")
    const plain = head[0] === "# v2 git bundle" && head.slice(1).every((line) => /^-[0-9a-f]{40}( |$)/.test(line) || /^[0-9a-f]{40} refs\/box\/\d{1,3}$/.test(line))
    if (!plain) throw new Error("the session's work came back in a form ghost does not take")
    const out = fs.openSync(to, "wx", 0o600)
    const piece = Buffer.alloc(1 << 20)
    for (let at = 0, read; at < info.size && (read = fs.readSync(handle, piece, 0, piece.length, at)); at += read) fs.writeSync(out, piece, 0, read)
    fs.closeSync(out)
    return true
  } finally {
    fs.closeSync(handle)
  }
}

// Bring the branches of `bundle` into `root` as sandbox/<id>, sandbox/<id>-2 and so on. -> [{ branch, was, tip,
// commits: [subject], files, runs }]. Nothing is checked out, and a branch with a hidden repository is not kept.
export function bringBack({ root, bundle, base, id, names = [] }) {
  const incoming = `refs/ghost/in/${id}`
  const heads = git(root, ["bundle", "list-heads", bundle]).trim().split("\n").filter(Boolean).map((line) => line.split(" "))
  if (!heads.length || heads.length > MAX_BRANCHES || heads.some(([, ref]) => !/^refs\/box\/\d{1,3}$/.test(ref))) throw new Error("the session's work came back in a form ghost does not take")
  const local = heads.map(([, ref]) => `${incoming}/${ref.split("/").at(-1)}`)
  const list = (args) => git(root, [...args, "-z"]).split("\0").map((file) => file.replace(/^\n+/, "")).filter(Boolean)
  try {
    git(root, ["-c", "transfer.fsckObjects=true", "-c", "fetch.fsckObjects=true", "-c", "protocol.allow=never", "-c", "protocol.file.allow=always", "fetch", "--quiet", "--no-tags", "--no-recurse-submodules", "--no-write-fetch-head", "--no-auto-maintenance", bundle, ...heads.map(([, ref], at) => `${ref}:${local[at]}`)])
    const hooks = git(root, ["-c", "core.hooksPath=", "rev-parse", "--show-toplevel"]) && spawnSync("git", ["config", "--get", "core.hooksPath"], { cwd: root, encoding: "utf8" }).stdout.trim()
    const inside = hooks ? path.relative(root, path.resolve(root, hooks)) : null
    const all = list(["ls-tree", "-r", "--name-only", base])
    const found = local.map((ref, at) => {
      const number = Number(ref.split("/").at(-1))
      const changed = [...new Set(list(["log", "--format=", "--name-only", "--no-renames", "-m", `${base}..${ref}`]))]
      const hidden = hiddenRepository(changed, [...all, ...list(["ls-tree", "-r", "--name-only", ref])])
      const files = list(["diff", "--name-only", "--no-renames", "--no-ext-diff", "--no-textconv", `${base}...${ref}`])
      const commits = git(root, ["log", "--format=%s", `${base}..${ref}`]).trim().split("\n").map(clean)
      return { ref, branch: at ? `sandbox/${id}-${at + 1}` : `sandbox/${id}`, was: clean(names[number] ?? "").slice(0, 80), hidden: hidden && clean(hidden), commits, files: files.map(clean), runs: whatRuns(files, inside && !inside.startsWith("..") ? inside : null).map(({ file, why }) => ({ file: clean(file), why })) }
    })
    return found.map(({ ref, ...rest }) => {
      const tip = git(root, ["rev-parse", ref]).trim()
      // The old value of nothing: a branch that exists is never moved.
      if (!rest.hidden) git(root, ["update-ref", `refs/heads/${rest.branch}`, tip, "0".repeat(40)])
      return { ...rest, tip }
    })
  } finally {
    for (const ref of local) git(root, ["update-ref", "-d", ref], { allow: [0, 1, 128] })
  }
}
