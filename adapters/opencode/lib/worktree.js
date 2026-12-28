// A git worktree of its own for each delegated job that writes code (the jobs whose policy is "worktree" or
// "tester": Builder lanes, Designer, Tester, ...), so jobs running at the same time never edit the same
// checkout. It is made from the commit the caller's folder is on, on a new branch ghost/<job>-<id>, under
// $XDG_STATE_HOME/ghost-shift/worktrees/. The job commits there; nothing is merged or pushed for it.
// Outside a git repository, or with `delegation.worktrees: false` in ghost.json, the job works in the
// caller's folder, as before.

import { execFile } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"

// Asynchronous: on a disk with slow writes `git worktree add` takes seconds, and the jobs started with this one
// (and the rest of the OpenCode server) must not wait for it.
const run = promisify(execFile)
const git = async (cwd, args) => (await run("git", ["-C", cwd, ...args], { encoding: "utf8" })).stdout.trim()

export function worktreesRoot(env = process.env) {
  return path.join(env.XDG_STATE_HOME || path.join(env.HOME || os.homedir(), ".local", "state"), "ghost-shift", "worktrees")
}

// -> Promise of { directory, branch, base, repo } or { none: why }
export async function makeWorktree(folder, { job, lane, env = process.env, id = crypto.randomBytes(3).toString("hex") } = {}) {
  if (!folder) return { none: "the caller's folder is not known" }
  let top
  try {
    top = await git(folder, ["rev-parse", "--show-toplevel"])
  } catch {
    return { none: "not a git repository" }
  }
  let base
  try {
    base = await git(top, ["rev-parse", "HEAD"])
  } catch {
    return { none: "the repository has no commit yet" }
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
  return { directory, branch, base, repo: top }
}

// `copy`: the name of the repository, when the worktree comes from ghost's own copy of it (packages/copies).
export function worktreeNote(tree, { copy = null } = {}) {
  return [
    "",
    `Where you work: your own git worktree, ${tree.directory}, on the branch ${tree.branch}, made from ${tree.base.slice(0, 12)} (${copy ? `the newest commit of ${copy}` : "the commit the Lead's folder is on; changes not committed there are not in it"}). Other jobs may be working at the same time in their own worktrees.`,
    "Commit your change on that branch when the check passes. Do not push or merge.",
  ].join("\n")
}
