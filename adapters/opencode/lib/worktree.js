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
import { repositoryOf } from "../../../packages/transfer/src/mirror.js"
import { answersFile, decide, inspect, real, rootOf } from "../../../packages/trust/src/index.js"

// Asynchronous: on a disk with slow writes `git worktree add` takes seconds, and the jobs started with this one
// (and the rest of the OpenCode server) must not wait for it.
const run = promisify(execFile)
const git = async (cwd, args) => (await run("git", ["-C", cwd, ...args], { encoding: "utf8" })).stdout.trim()

export function worktreesRoot(env = process.env) {
  return path.join(env.XDG_STATE_HOME || path.join(env.HOME || os.homedir(), ".local", "state"), "ghost-shift", "worktrees")
}

// Why a session can't start in `folder` yet, or null. This ghost loads project settings, after a yes to the
// repository it was started in (GHOST_PROJECT_ROOT); any other folder with settings needs a yes of its own. Folders
// are taken as they really are, and a job's worktree as its repository.
export function needsYes(folder, env = process.env) {
  const allowed = env.GHOST_PROJECT_ROOT
  if (!allowed || !folder) return null
  const at = repositoryOf(real(folder), real(worktreesRoot(env)), { nearest: true }) ?? folder
  if (rootOf(at) === allowed || ["none", "yes"].includes(decide(inspect(at, { own: [env.XDG_CONFIG_HOME ?? ""].filter(Boolean) }), answersFile(env)))) return null
  return `${at} has settings of its own that nobody has allowed: run \`ghost trust\` there, or start ghost in that folder, which leaves them out`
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

export function worktreeNote(tree) {
  return [
    "",
    `Where you work: your own git worktree, ${tree.directory}, on the branch ${tree.branch}, made from ${tree.base.slice(0, 12)} (the commit the Lead's folder is on; changes not committed there are not in it). Other jobs may be working at the same time in their own worktrees.`,
    "Commit your change on that branch when the check passes. Do not push or merge.",
  ].join("\n")
}
