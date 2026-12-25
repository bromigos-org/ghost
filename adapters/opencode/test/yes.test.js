// Which folders need a yes of their own, in a ghost that loads the settings of the repository it was started in.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { answer, answersFile, inspect } from "../../../packages/trust/src/index.js"
import { tempDir } from "../../../test/temp.js"
import { makeWorktree, needsYes, worktreesRoot } from "../lib/worktree.js"

test("a folder with settings needs a yes of its own; folders are taken as they really are, a job's worktree as its repository", async () => {
  const dir = fs.realpathSync(tempDir("ghost-yes-"))
  const at = (...parts) => path.join(dir, ...parts)
  const env = { XDG_STATE_HOME: at("state"), HOME: dir }
  const make = (folder) => {
    fs.mkdirSync(path.join(folder, ".opencode", "command"), { recursive: true })
    fs.writeFileSync(path.join(folder, ".opencode", "command", "x.md"), "x\n")
    const git = (...args) => execFileSync("git", ["-C", folder, "-c", "user.name=t", "-c", "user.email=t@example.org", ...args], { stdio: "ignore" })
    git("init", "--quiet")
    git("add", ".")
    git("commit", "--quiet", "-m", "first")
    return folder
  }
  const [repo, other, inner] = [at("repo"), at("other"), at("repo", "inner")].map(make)
  env.GHOST_PROJECT_ROOT = repo
  const own = (await makeWorktree(repo, { job: "builder", env })).directory
  const theirs = (await makeWorktree(other, { job: "builder", env })).directory
  const alike = make(`${worktreesRoot(env)}-mine/app`)
  fs.symlinkSync(other, path.join(own, "link"))
  fs.symlinkSync(at("state"), at("state-link"))
  // A .git file that names a repository which knows nothing of it.
  const claims = path.join(own, "claims")
  fs.mkdirSync(path.join(claims, ".opencode"), { recursive: true })
  fs.writeFileSync(path.join(claims, "opencode.json"), "{}")
  fs.copyFileSync(path.join(own, ".git"), path.join(claims, ".git"))
  const within = make(path.join(own, "within"))
  const mercurial = path.join(own, "mercurial")
  fs.mkdirSync(path.join(mercurial, ".hg"), { recursive: true })
  fs.writeFileSync(path.join(mercurial, "opencode.json"), "{}")
  fs.mkdirSync(at("bare"))

  for (const folder of [repo, path.join(repo, ".opencode"), own, at("bare"), null]) assert.equal(needsYes(folder, env), null, String(folder))
  assert.equal(needsYes(own, { ...env, XDG_STATE_HOME: at("state-link") }), null, "the state folder is a link itself")
  for (const folder of [other, inner, theirs, alike, path.join(own, "link"), claims, within, mercurial]) assert.match(needsYes(folder, env) ?? "", /nobody has allowed/, folder)
  assert.match(needsYes(theirs, env), new RegExp(`^${other} has settings`), "it names the folder to say yes in")
  assert.equal(needsYes(other, { ...env, GHOST_PROJECT_ROOT: "" }), null, "a ghost that loads no project settings asks nothing")

  answer(answersFile(env), other, { answer: "yes", digest: inspect(other).digest })
  for (const folder of [other, theirs, path.join(own, "link")]) assert.equal(needsYes(folder, env), null, folder)
  assert.match(needsYes(inner, env), /nobody has allowed/)
})
