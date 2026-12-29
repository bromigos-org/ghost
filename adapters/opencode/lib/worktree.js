// A git worktree of its own for each delegated job that writes code (the jobs whose policy is "worktree" or
// "tester": Builder lanes, Designer, Tester, ...), so jobs running at the same time never edit the same
// checkout. It is made from the commit the caller's folder is on, or from a newer one that ghost has of that repository
// (packages/copies), on a new branch ghost/<job>-<id>, under $XDG_STATE_HOME/ghost-shift/worktrees/. The job commits there; nothing is merged or pushed for it.
// Outside a git repository, or with `delegation.worktrees: false` in ghost.json, the job works in the
// caller's folder, as before.

import { execFile } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { behindNote } from "../../../packages/copies/src/index.js"

// Asynchronous: on a disk with slow writes `git worktree add` takes seconds, and the jobs started with this one
// (and the rest of the OpenCode server) must not wait for it.
const run = promisify(execFile)
const git = async (cwd, args) => (await run("git", ["-C", cwd, ...args], { encoding: "utf8" })).stdout.trim()

export function worktreesRoot(env = process.env) {
  return path.join(env.XDG_STATE_HOME || path.join(env.HOME || os.homedir(), ".local", "state"), "ghost-shift", "worktrees")
}

// `from`: { commit, mirror }, the commit to start from and the repository on this disk that has it. Only its objects come
// into the caller's repository: no branch, tag or file of theirs changes.
// `at`: a branch or commit of this repository to start from instead of its HEAD (a review's: the change it reads).
// -> Promise of { directory, branch, base, repo, fresh, late } or { none: why }; `fresh`: it starts from that commit;
// `late`: why not.
export async function makeWorktree(folder, { job, lane, from = null, at = "HEAD", env = process.env, id = crypto.randomBytes(3).toString("hex") } = {}) {
  if (!folder) return { none: "the caller's folder is not known" }
  let top
  try {
    top = await git(folder, ["rev-parse", "--show-toplevel"])
  } catch {
    return { none: "not a git repository" }
  }
  let base
  try {
    base = await git(top, ["rev-parse", "--verify", "--end-of-options", `${at}^{commit}`])
  } catch {
    return { none: at === "HEAD" ? "the repository has no commit yet" : `the repository has no ${at}` }
  }
  let late = null
  if (from) {
    try {
      await git(top, ["-c", "protocol.version=2", "-c", "maintenance.auto=false", "-c", "gc.auto=0", "fetch", "--quiet", "--no-tags", "--no-recurse-submodules", "--no-write-fetch-head", from.mirror, from.commit])
      base = from.commit
    } catch (error) {
      late = `git could not fetch the newest commit into it: ${String(error.stderr || error.message).trim().split("\n")[0]}`
    }
  }
  const name = `${job}${lane && lane !== "standard" ? `-${lane}` : ""}-${id}`
  const branch = `ghost/${name}`
  const repo = path.basename(top)
  const tag = crypto.createHash("sha256").update(top).digest("hex").slice(0, 8)
  const directory = path.join(worktreesRoot(env), `${repo}-${tag}`, name)
  fs.mkdirSync(path.dirname(directory), { recursive: true })
  try {
    await git(top, ["worktree", "add", "--quiet", "-b", branch, directory, base])
  } catch (error) {
    return { none: `git worktree add failed: ${String(error.stderr || error.message).trim().split("\n")[0]}` }
  }
  return { directory, branch, base, repo: top, fresh: Boolean(from && !late), late }
}

// `copy`: the name of the repository, when the worktree comes from ghost's own copy of it (packages/copies). `stand`: how the
// Lead's checkout stands to that copy, when it is behind; `why`: why the job starts there all the same.
export function worktreeNote(tree, { copy = null, stand = null, why = null } = {}) {
  const from = copy
    ? `the newest commit of ${copy}`
    : tree.fresh
      ? `the newest commit of ${stand.name}; the Lead's own checkout is ${stand.behind} behind it and has nothing that is only there`
      : "the commit the Lead's folder is on; changes not committed there are not in it"
  return [
    "",
    `Where you work: your own git worktree, ${tree.directory}, on the branch ${tree.branch}, made from ${tree.base.slice(0, 12)} (${from}). Other jobs may be working at the same time in their own worktrees.`,
    ...(stand && !tree.fresh ? [behindNote(stand, why)] : []),
    "Commit your change on that branch when the check passes. Do not push or merge.",
  ].join("\n")
}
