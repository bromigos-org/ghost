// Which folders need a yes of their own, in a ghost that loads the settings of the repository it was started in.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { answersFile, inspect, save } from "../../../packages/trust/src/index.js"
import { tempDir } from "../../../test/temp.js"
import { makeWorktree, worktreesRoot } from "../lib/worktree.js"
import { beforeWaking, needsYes } from "../lib/yes.js"

test("a folder with settings needs a yes of its own; folders are taken as they really are, a job's worktree as its repository", async () => {
  const dir = fs.realpathSync(tempDir("ghost-yes-"))
  const at = (...parts) => path.join(dir, ...parts)
  const env = { XDG_STATE_HOME: at("state"), HOME: dir }
  const make = (folder) => {
    fs.mkdirSync(path.join(folder, ".opencode", "plugins"), { recursive: true })
    fs.writeFileSync(path.join(folder, ".opencode", "plugins", "x.js"), `// ${path.basename(folder)}\n`)
    const git = (...args) => execFileSync("git", ["-C", folder, "-c", "user.name=t", "-c", "user.email=t@example.org", ...args], { stdio: "ignore" })
    git("init", "--quiet")
    git("add", ".")
    git("commit", "--quiet", "-m", "first")
    return folder
  }
  const [repo, other, inner] = [at("repo"), at("other"), at("repo", "inner")].map(make)
  env.GHOST_PROJECT_ROOT = repo
  save(inspect(repo), answersFile(env), true)
  const own = (await makeWorktree(repo, { job: "builder", env })).directory
  const theirs = (await makeWorktree(other, { job: "builder", env })).directory
  const alike = make(`${worktreesRoot(env)}-mine/app`)
  fs.symlinkSync(other, path.join(own, "link"))
  fs.symlinkSync(at("state"), at("state-link"))
  // A .git file that names a repository which knows nothing of it.
  const claims = path.join(own, "claims")
  fs.mkdirSync(path.join(claims, ".opencode"), { recursive: true })
  fs.writeFileSync(path.join(claims, "opencode.json"), '{ "plugins": ["./x"] }')
  fs.copyFileSync(path.join(own, ".git"), path.join(claims, ".git"))
  const within = make(path.join(own, "within"))
  const mercurial = path.join(own, "mercurial")
  fs.mkdirSync(path.join(mercurial, ".hg"), { recursive: true })
  fs.writeFileSync(path.join(mercurial, "opencode.json"), '{ "plugins": ["./x"] }')
  fs.mkdirSync(at("bare"))

  for (const folder of [repo, path.join(repo, ".opencode"), own, at("bare"), null]) assert.equal(needsYes(folder, env), null, String(folder))
  assert.equal(needsYes(own, { ...env, XDG_STATE_HOME: at("state-link") }), null, "the state folder is a link itself")
  for (const folder of [other, inner, theirs, alike, path.join(own, "link"), claims, within, mercurial]) assert.match(needsYes(folder, env)?.why ?? "", /nobody has allowed/, folder)
  assert.equal(needsYes(theirs, env).root, other, "it names the folder to say yes in")
  assert.equal(needsYes(other, { ...env, GHOST_PROJECT_ROOT: "" }), null, "a ghost that loads no project settings asks nothing")

  save(inspect(other), answersFile(env), true)
  for (const folder of [other, theirs, path.join(own, "link")]) assert.equal(needsYes(folder, env), null, folder)
  assert.match(needsYes(inner, env).why, /nobody has allowed/)

  // A yes is for what was shown: not for what a subfolder adds, nor for what a job changed in its worktree.
  make(path.join(repo, "sub"))
  fs.rmSync(path.join(repo, "sub", ".git"), { recursive: true })
  assert.match(needsYes(path.join(repo, "sub"), env).why, /nobody has allowed/)
  assert.equal(needsYes(path.join(repo, "sub"), { ...env, GHOST_PROJECT_FOLDER: path.join(repo, "sub") }), null, "the folder ghost was started in")
  save(inspect(path.join(repo, "sub")), answersFile(env), true)
  for (const folder of [repo, path.join(repo, "sub"), own]) assert.equal(needsYes(folder, env), null, folder)
  fs.writeFileSync(path.join(own, ".opencode", "plugins", "x.js"), "changed\n")
  assert.equal(needsYes(own, env).state, "changed")
})

test("a message to a job whose settings changed: taken out when a commit has them all, else refused", async (t) => {
  const { env, repo, own, git } = changedJob(t)
  const plugin = path.join(own, ".opencode", "plugins", "x.js")
  assert.equal(await beforeWaking(own, env), null, "as they were allowed")
  fs.writeFileSync(plugin, "changed\n")
  await assert.rejects(beforeWaking(own, env), { code: "unavailable", message: /in no commit/ })
  assert.equal(fs.readFileSync(plugin, "utf8"), "changed\n", "nobody's work is lost")
  git(own, "commit", "-qam", "changed")
  assert.match(await beforeWaking(own, env), /not the ones that were allowed.*not loaded.*Say so in your report/)
  assert.ok(!fs.existsSync(plugin))
  assert.equal(git(own, "status", "--porcelain"), "")
  assert.equal(git(own, "show", "HEAD:.opencode/plugins/x.js"), "changed\n")
  assert.equal(await beforeWaking(own, env), null)
  fs.writeFileSync(path.join(repo, ".opencode", "plugins", "x.js"), "changed by hand\n")
  await assert.rejects(beforeWaking(repo, env), /ghost did not make that folder/)
})

function changedJob(t) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ghost-wake-")))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const repo = path.join(home, "repo")
  const env = { XDG_STATE_HOME: path.join(home, "state"), GHOST_PROJECT_ROOT: repo }
  const git = (dir, ...args) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" })
  fs.mkdirSync(path.join(repo, ".opencode", "plugins"), { recursive: true })
  fs.writeFileSync(path.join(repo, ".opencode", "plugins", "x.js"), "one\n")
  git(repo, "init", "-q")
  git(repo, "add", "-A")
  git(repo, "commit", "-qm", "x")
  save(inspect(repo), answersFile(env), true)
  const own = path.join(worktreesRoot(env), "repo-1", "builder-1")
  fs.mkdirSync(path.dirname(own), { recursive: true })
  git(repo, "worktree", "add", "-q", "-b", "job", own)
  return { env, repo, own, git }
}
