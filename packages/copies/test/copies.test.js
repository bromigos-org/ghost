import assert from "node:assert/strict"
import { execFileSync, spawn, spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { tempDir } from "../../../test/temp.js"
import { copiesNote, copiesWords, copyLine, createCopies, FRESH_MS, readRepositories, repositoriesCommand } from "../src/index.js"

const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8", timeout: 60_000, killSignal: "SIGKILL" }).trim()
function origin(t, { branch = "main" } = {}) {
  const dir = path.join(tempDir("origin-"), "shop")
  fs.mkdirSync(dir)
  git(dir, "init", "-q", "-b", branch)
  commit(dir, "one")
  return dir
}
function commit(dir, text) {
  fs.writeFileSync(path.join(dir, "price.txt"), text)
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", text)
  return git(dir, "rev-parse", "HEAD")
}
// Read-only folders can't be removed by the temp folder's own clean-up.
function home(t) {
  const dir = tempDir("data-")
  t.after(() => execFileSync("chmod", ["-R", "u+w", dir]))
  return { ...process.env, XDG_DATA_HOME: dir }
}

test("a copy is current, read-only and one commit from end to end", async (t) => {
  const from = origin(t)
  const env = home(t)
  let clock = Date.now()
  const copies = createCopies({ list: readRepositories({ shop: { from } }), env, now: () => clock })
  const [first] = await copies.now()
  assert.equal(first.error, null)
  assert.equal(first.branch, "main")
  assert.equal(fs.readFileSync(path.join(first.folder, "price.txt"), "utf8"), "one")
  assert.equal(git(first.folder, "log", "-1", "--format=%s"), "one", "its history is there")
  if (process.getuid() !== 0) {
    assert.throws(() => fs.writeFileSync(path.join(first.folder, "price.txt"), "x"), /EACCES/)
    assert.throws(() => fs.writeFileSync(path.join(first.folder, "new.txt"), "x"), /EACCES/)
  }
  const head = commit(from, "two")
  assert.equal((await copies.now())[0].commit, first.commit, "looked at just now")
  clock += FRESH_MS + 1
  const [second] = await copies.now()
  assert.equal(second.commit, head)
  assert.equal(fs.readFileSync(path.join(second.folder, "price.txt"), "utf8"), "two")
  assert.equal(fs.readFileSync(path.join(second.current, "price.txt"), "utf8"), "two")
  assert.equal(fs.readFileSync(path.join(first.folder, "price.txt"), "utf8"), "one", "a job that reads the older one goes on reading it")
  // A day later the older one is gone, the newest stays.
  clock += 25 * 3600_000
  commit(from, "three")
  const [third] = await copies.now()
  assert.equal(fs.existsSync(first.folder), false)
  assert.equal(fs.readFileSync(path.join(third.folder, "price.txt"), "utf8"), "three")
})

test("a server that doesn't answer leaves the copy as it was, which says so; a moved main branch is followed", async (t) => {
  const from = origin(t)
  const env = home(t)
  let clock = Date.now()
  const copies = createCopies({ list: readRepositories({ shop: { from } }), env, now: () => clock })
  const [first] = await copies.now()
  fs.renameSync(from, `${from}.away`)
  clock += 3 * 3600_000
  const [old] = await copies.now()
  assert.equal(old.folder, first.folder)
  assert.match(copyLine(old, { now: clock }), /NOT current: last looked at 3 hours ago, since then: /)
  fs.renameSync(`${from}.away`, from)
  git(from, "branch", "-m", "trunk")
  const head = commit(from, "two")
  assert.equal((await copies.now())[0].commit, first.commit, "it isn't asked again at once")
  clock += 61_000
  const [now] = await copies.now()
  assert.deepEqual([now.commit, now.branch, now.error], [head, "trunk", null])
})

test("nobody waits longer than asked, and the first copy says that it is under way", async (t) => {
  const from = origin(t)
  const env = home(t)
  const slow = path.join(tempDir("bin-"), "slow-git")
  fs.writeFileSync(slow, `#!/bin/sh\nsleep 1\nexec git "$@"\n`, { mode: 0o755 })
  const copies = createCopies({ list: readRepositories({ shop: { from, branch: "main", git: [slow] } }), env })
  const [soon] = await copies.now(null, { wait: 50 })
  assert.equal(soon.folder, null)
  assert.match(copyLine(soon), /no copy yet \(it is being fetched for the first time\)/)
  const [then] = await copies.now(null, { wait: 30_000 })
  assert.ok(then.folder)
})

test("several ghosts at once make one copy", async (t) => {
  const from = origin(t)
  const env = home(t)
  const list = readRepositories({ shop: { from } })
  const all = await Promise.all([1, 2, 3].map(() => createCopies({ list, env }).now()))
  assert.equal(new Set(all.map(([copy]) => copy.folder)).size, 1)
  assert.ok(all.every(([copy]) => copy.folder && !copy.error))
})

test("another address in ghost.json starts afresh", async (t) => {
  const env = home(t)
  const [one] = await createCopies({ list: readRepositories({ shop: { from: origin(t) } }), env }).now()
  const other = origin(t)
  const head = commit(other, "other")
  const [two] = await createCopies({ list: readRepositories({ shop: { from: other } }), env }).now()
  assert.equal(two.commit, head)
  assert.equal(fs.existsSync(one.folder), one.commit === two.commit)
})

test("the old copy goes whole, also while git still tidies it", async (t) => {
  const env = home(t)
  const from = origin(t)
  commit(from, "only here")
  const [one] = await createCopies({ list: readRepositories({ shop: { from } }), env }).now()
  const mirror = path.join(path.dirname(one.current), "mirror.git")
  const writer = spawn("sh", ["-c", "while [ -d objects ]; do n=$((n + 1)); : > objects/new-$n; done 2>/dev/null"], { cwd: mirror, stdio: "ignore" })
  const ended = new Promise((resolve) => writer.once("close", resolve))
  t.after(() => writer.kill("SIGKILL"))
  while (!fs.readdirSync(path.join(mirror, "objects")).some((name) => name.startsWith("new-"))) await new Promise((resolve) => setTimeout(resolve, 5))
  const other = origin(t)
  const head = commit(other, "other")
  setTimeout(() => writer.kill("SIGKILL"), 300) // as git's housekeeping, which ends too
  const [two] = await createCopies({ list: readRepositories({ shop: { from: other } }), env }).now()
  await ended
  assert.deepEqual([two.error, two.commit], [null, head])
  assert.throws(() => git(mirror, "--git-dir=.", "cat-file", "-e", one.commit), "nothing of the old one is left")
})

test("nothing of a repository's runs, and a large file stays its pointer", async (t) => {
  const from = origin(t)
  const mark = path.join(tempDir("mark-"), "ran")
  const conf = tempDir("conf-")
  // This computer's own filters, in the system's settings (as git-lfs puts them) and in the person's.
  const filter = (name, ...lines) => `[filter "${name}"]\n${lines.map((line) => `\t${line}\n`).join("")}`
  const settings = (file, ...parts) => (fs.writeFileSync(path.join(conf, file), parts.join("")), path.join(conf, file))
  const system = settings("system", filter("lfs", `clean = "touch ${mark}; cat"`, `smudge = "touch ${mark}; cat"`, `process = touch ${mark}`, "required = true"))
  const own = settings("own", filter("other", `smudge = "touch ${mark}; cat"`, "required = true"), filter("third.with.dots", `process = touch ${mark}`))
  fs.mkdirSync(path.join(from, "below"))
  fs.writeFileSync(path.join(from, ".gitattributes"), "*.bin filter=lfs\n*.txt filter=other\n")
  fs.writeFileSync(path.join(from, "below", ".gitattributes"), "*.bin filter=third.with.dots\n")
  fs.writeFileSync(path.join(from, "big.bin"), "pointer")
  fs.writeFileSync(path.join(from, "below", "big.bin"), "pointer")
  // Committed as it is, whatever this computer has in its settings.
  const { GIT_CONFIG_SYSTEM, GIT_CONFIG_GLOBAL } = process.env
  Object.assign(process.env, { GIT_CONFIG_SYSTEM: "/dev/null", GIT_CONFIG_GLOBAL: "/dev/null" })
  try {
    commit(from, "large")
  } finally {
    for (const [name, value] of Object.entries({ GIT_CONFIG_SYSTEM, GIT_CONFIG_GLOBAL })) value === undefined ? delete process.env[name] : (process.env[name] = value)
  }
  const env = { ...home(t), GIT_CONFIG_SYSTEM: system, GIT_CONFIG_GLOBAL: own }
  delete env.GIT_CONFIG_NOSYSTEM
  const [copy] = await createCopies({ list: readRepositories({ shop: { from } }), env }).now()
  assert.equal(copy.error, null)
  for (const file of ["big.bin", "below/big.bin"]) assert.equal(fs.readFileSync(path.join(copy.folder, file), "utf8"), "pointer")
  assert.equal(fs.readFileSync(path.join(copy.folder, "price.txt"), "utf8"), "large")
  // Nor when a job looks at it with git.
  assert.equal(execFileSync("git", ["-C", copy.folder, "status", "--porcelain"], { env, encoding: "utf8" }), "")
  assert.equal(fs.existsSync(mark), false)
  // These settings do run a filter where nothing stops it.
  spawnSync("git", ["clone", "-q", from, path.join(conf, "clone")], { env, stdio: "ignore", timeout: 60_000 })
  assert.equal(fs.existsSync(mark), true)
})

test("what ghost.json may say", () => {
  const bad = (entry, name = "shop") => assert.throws(() => readRepositories({ [name]: entry }), /"repositories": /)
  bad({ from: "https://me:secret@git.example/a/b.git" })
  bad({ from: "https://token@git.example/a/b.git" })
  bad({ from: "ext::sh -c id" })
  bad({ from: "--upload-pack=id" })
  bad({ from: "ssh://-oProxyCommand=id/x" })
  bad({ from: "relative/path" })
  bad({ from: "https://git.example/a.git", branch: "--output=x" })
  bad({ from: "https://git.example/a.git", git: "git" })
  bad({ from: "https://git.example/a.git", folder: "x" })
  bad({ from: "https://git.example/a.git" }, "../up")
  bad({})
  assert.throws(() => readRepositories([]), /maps a name/)
  assert.deepEqual(readRepositories(undefined), [])
  assert.deepEqual(readRepositories({ a: { from: "git@git.example:acme/a.git" }, b: { from: "~/b", git: ["~/bin/g", "x"] } }, { home: "/srv/me" }), [
    { name: "a", from: "git@git.example:acme/a.git", branch: null, git: ["git"], company: null },
    { name: "b", from: "/srv/me/b", branch: null, git: ["/srv/me/bin/g", "x"], company: null },
  ])
})

test("a company's repositories are for its own folders, and the words for the model don't change with time", async (t) => {
  const from = origin(t)
  const copies = createCopies({ list: readRepositories({ shop: { from }, infra: { from, company: "acme" } }), env: home(t) })
  assert.deepEqual([copies.names(), copies.names("acme"), copies.names("globex")], [["shop"], ["shop", "infra"], ["shop"]])
  assert.deepEqual([copies.has("infra"), copies.has("infra", "acme")], [false, true])
  const words = copiesWords([{ name: "shop", current: copies.place("shop") }])
  assert.match(words, /- shop: .*\/shop\/current\n/)
  assert.doesNotMatch(words, /[0-9a-f]{12}|ago/)
  assert.equal(copiesNote([]), "")
  const said = []
  assert.equal(await repositoriesCommand(["shop"], { copies, list: [1], log: (line) => said.push(line), error: (line) => said.push(line) }), 0)
  assert.match(said[0], /^shop: .*main at [0-9a-f]{12}, committed .* ago|just now/)
  assert.equal(await repositoriesCommand(["nope"], { copies, list: [1], log: () => {}, error: () => {} }), 1)
})
