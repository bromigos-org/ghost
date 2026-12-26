import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { screenFilter } from "../src/screen.js"
import { automaticMounts, copyPlain, helperBox, innerConfig, plainer, sandboxFlags, signInExposed, whyNot, writeConf } from "../src/index.js"
import { addressOf, hostAllowed, hostList, isInternet, startOutside, without } from "../src/outside.js"
import { bringBack, clean, COLLECT, disarm, hiddenRepository, makeTree, repositoryOf, takeBundle, whatRuns } from "../src/work.js"
import { requireSealed } from "../../../test/sealed.js"

// It starts and signals processes: only in CI or a pid namespace of its own.
requireSealed(import.meta.url)

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src")
const KEY = "sk-box-test-0123456789"
const temp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-box-"))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}
const serve = async (t, handler) => {
  const server = http.createServer(handler)
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  t.after(() => (server.close(), server.closeAllConnections()))
  return `http://127.0.0.1:${server.address().port}`
}
const ask = (file, options, body = "") => new Promise((resolve, reject) => {
  const request = http.request({ socketPath: file, ...options }, (answer) => {
    let text = ""
    answer.on("data", (chunk) => (text += chunk)).on("end", () => resolve({ status: answer.statusCode, headers: answer.headers, text }))
  })
  request.on("error", reject)
  request.on("connect", (answer, socket) => (socket.destroy(), resolve({ status: answer.statusCode })))
  request.end(body)
})

test("--sandbox and what belongs to it are taken out of the arguments", () => {
  assert.deepEqual(sandboxFlags(["run", "fix --sandbox"]), { on: false, argv: ["run", "fix --sandbox"], hosts: null, maxRequests: 2000, reads: [] })
  const box = sandboxFlags(["--sandbox", "--allow-host=example.com,*.example.org", "run", "x", "--max-requests", "5", "--", "--sandbox"])
  assert.deepEqual([box.on, box.argv, box.hosts.length, box.maxRequests], [true, ["run", "x", "--", "--sandbox"], 2, 5])
  assert.deepEqual(sandboxFlags(["--sandbox", "--allow-host", "none"]).hosts, [])
  assert.throws(() => sandboxFlags(["--allow-host", "example.com"]), /belongs to --sandbox/)
  assert.throws(() => sandboxFlags(["--sandbox", "--allow-host", "http://example.com/"]), /takes a host's name/)
  assert.throws(() => sandboxFlags(["--sandbox", "--max-requests", "0"]), /whole number/)
  assert.throws(() => sandboxFlags(["--sandbox", "--read", "/usr/share"]), /a folder of its own there/)
  assert.throws(() => sandboxFlags(["--sandbox", "--read", "/"]), /your home folder/)
  assert.throws(() => sandboxFlags(["--sandbox", "--read", os.homedir()]), /your home folder/)
  assert.throws(() => sandboxFlags(["--sandbox", "--read", "/nonexistent-ghost"]), /there is no folder/)

  assert.throws(() => sandboxFlags(["--read", "/srv"]), /belongs to --sandbox/)

})

test("only the internet's own addresses are the internet", async () => {
  for (const no of ["127.0.0.1", "0.0.0.0", [10, 1, 2, 3].join("."), [172, 20, 0, 1].join("."), [192, 168, 1, 1].join("."), "169.254.169.254", [100, 100, 1, 1].join("."), "224.0.0.1", "255.255.255.255", "::1", "::", "fe80::1", "fd00::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "64:ff9b::7f00:1", "2002:7f00:1::", "ff02::1", "x"]) assert.ok(!isInternet(no), no)
  for (const yes of ["1.1.1.1", "172.32.0.1", "2606:4700::1111"]) assert.ok(isInternet(yes), yes)
  const lookup = (found) => async () => found.map((address) => ({ address }))
  assert.equal(await addressOf("a.example", { lookup: lookup(["1.1.1.1"]) }), "1.1.1.1")
  assert.equal(await addressOf("a.example", { lookup: lookup(["1.1.1.1", "127.0.0.1"]) }), null, "one private address among them is enough")
  assert.equal(await addressOf("a.example", { lookup: lookup([]) }), null)
  // Ways to write 127.0.0.1 that are not an address to net.isIP go through the lookup, whose answer is checked.
  for (const odd of ["2130706433", "0x7f.1", "127.1", "localhost"]) assert.equal(await addressOf(odd), null, odd)
})

test("the list of allowed hosts", () => {
  const list = hostList(["example.com, *.example.org", "example.net:8443"])
  for (const [host, port, yes] of [["example.com", 443, true], ["EXAMPLE.com.", 80, true], ["a.example.com", 443, false], ["a.example.org", 443, true], ["example.org", 443, false], ["notexample.org", 443, false], ["example.com", 22, false], ["example.net", 8443, true], ["example.net", 443, false]]) assert.equal(hostAllowed(list, host, port), yes, `${host}:${port}`)
  assert.ok(hostAllowed(null, "any.example", 443) && !hostAllowed(null, "any.example", 25))
  assert.ok(!hostAllowed([], "example.com", 443))
})

test("the sender gives the key to model requests only, and never gives it back", async (t) => {
  const seen = []
  const url = await serve(t, (request, response) => {
    seen.push([request.method, request.url, request.headers.authorization, request.headers["x-own"]])
    if (request.url.endsWith("/responses")) return response.writeHead(307, { location: "http://elsewhere.example/" }).end()
    response.setHeader("content-type", "text/plain").setHeader("x-request-id", KEY).setHeader("set-cookie", "a=b")
    const said = `you are ${request.headers.authorization}`
    response.write(said.slice(0, 14))
    setTimeout(() => response.end(said.slice(14)), 20)
  })
  const file = path.join(temp(t), "s")
  const outside = await startOutside({ file, routes: { gateway: { url: `${url}/v1`, key: KEY }, gone: { url: "http://127.0.0.1:1", key: KEY } }, maxRequests: 3 })
  t.after(() => outside.close())
  const post = (at, headers = {}) => ask(file, { method: "POST", path: at, headers }, "{}")
  const good = await post("/m/gateway/chat/completions", { authorization: "Bearer mine", "x-own": "1" })
  assert.deepEqual([good.status, good.text, good.headers["x-request-id"], good.headers["set-cookie"]], [200, "you are Bearer [key]", undefined, undefined])
  assert.deepEqual(seen, [["POST", "/v1/chat/completions", `Bearer ${KEY}`, undefined]])
  for (const bad of ["/m/gateway/key/generate", "/m/gateway/spend/logs", "/m/gateway/../key/generate", "/m/gateway/chat/completions/../../key/generate", "/m/gateway/%2e%2e/key", "/m/gateway/chat/completions?x=1", "/m/other/chat/completions", "/m/__proto__/chat/completions", "/m/gateway//chat/completions", "/m/"]) assert.equal((await post(bad)).status, 403, bad)
  assert.equal((await ask(file, { method: "DELETE", path: "/m/gateway/models" })).status, 403)
  assert.equal(seen.length, 1, "none of those left")
  const moved = await post("/m/gateway/responses")
  assert.deepEqual([moved.status, moved.headers.location], [502, undefined])
  const gone = await post("/m/gone/chat/completions")
  assert.ok(gone.status === 502 && !gone.text.includes(KEY))
  assert.equal((await post("/m/gateway/chat/completions")).status, 403, "the session's requests are used up")
  assert.equal((await ask(file, { path: "/m/gateway/models" })).status, 200, "asking what there is goes on")
  for (const at of ["127.0.0.1:" + new URL(url).port, "localhost:443", "[::1]:443", "169.254.169.254:80", "x", "a@b:443"]) assert.equal((await ask(file, { method: "CONNECT", path: at })).status, 403, at)
  assert.equal((await ask(file, { path: `${url}/v1/models` })).status, 403, "nor as a whole address")
})

test("a key cut in pieces is still taken out", async () => {
  const out = without("abcabd")
  let text = ""
  out.on("data", (chunk) => (text += chunk))
  for (const piece of ["x ab", "c", "abd y abcab", "cabd", " abc"]) out.write(piece)
  await new Promise((resolve) => out.end(resolve))
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(text, "x [key] y abc[key] abc")
})

test("when the part outside stops, what is in the box ends", async (t) => {
  const file = path.join(temp(t), "s")
  const outside = await startOutside({ file, routes: {} })
  const probe = net.createServer()
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve))
  const { port } = probe.address()
  await new Promise((resolve) => probe.close(resolve))
  const child = spawn(process.execPath, [path.join(SRC, "inside.mjs"), file, String(port), "apart", "sh", "-c", "echo up; exec sleep 30"], { stdio: ["ignore", "pipe", "pipe"], detached: true })
  t.after(() => { try { process.kill(-child.pid, "SIGKILL") } catch {} })
  await new Promise((resolve) => child.stdout.once("data", resolve))
  const ended = new Promise((resolve) => child.once("exit", resolve))
  outside.close()
  assert.equal(await ended, 1)
})

test("text from the box keeps its colours and loses every other control sequence", async () => {
  const out = plainer()
  let text = ""
  out.on("data", (chunk) => (text += chunk))
  for (const piece of ["\x1b[31mred\x1b[0m\n", "\x1b]52;c;ZXZpbA==\x07a", "\x1b]8;;http://x.example\x1b\\link\x1b]8;;\x1b\\", "\x1b[2", "Jb\x1b[6n", "\x9b5nc\x07\r\n", "é\x1bc"]) out.write(piece)
  await new Promise((resolve) => out.end(resolve))
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(text, "\x1b[31mred\x1b[0m\nalinkb5nc\r\né")
})

test("the inside's settings hold no key and nothing that leads outside", () => {
  const made = innerConfig({ models: { local: "m" }, gateway: { url: "https://lab.example/v1", key: "keyring" }, mcp: { servers: { x: { headers: { a: "secret" } } } }, account: { store: "https://s.example" }, tickets: { url: "https://t.example" } }, { gateway: { url: "https://lab.example/v1", key: KEY }, desk: { url: "http://desk.example", key: KEY } })
  assert.deepEqual(made, { models: { local: "m" }, gateway: { url: "http://127.0.0.1:7070/m/gateway", key: "none" }, servers: { desk: { url: "http://127.0.0.1:7070/m/desk", key: "none" } }, mirror: false })
})

test("where a box cannot be made, it says why", () => {
  assert.match(whyNot({ platform: "darwin" }), /Linux only/)
  assert.match(whyNot({ platform: "linux", bwrap: "/nonexistent/bwrap" }), /install the package bubblewrap/)
  const fake = (t, text) => (fs.writeFileSync(t, `#!/bin/sh\n${text}`, { mode: 0o755 }), t)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-box-"))
  try {
    assert.match(whyNot({ platform: "linux", bwrap: fake(path.join(dir, "old"), "echo bubblewrap 0.6.1") }), /0\.8 or later, and this is 0\.6\.1/)
    const denied = fake(path.join(dir, "denied"), '[ "$1" = --version ] && { echo bubblewrap 0.11.0; exit; }\necho "bwrap: setting up uid map: Permission denied" >&2; exit 1')
    assert.match(whyNot({ platform: "linux", bwrap: denied, conf: dir }), /setting up uid map: Permission denied/)
    assert.match(whyNot({ platform: "linux", bwrap: fake(path.join(dir, "fine"), '[ "$1" = --version ] && echo bubblewrap 0.11.0'), conf: dir, terminal: true, script: "/nonexistent/script" }), /needs the program script/)
    const off = fake(path.join(dir, "off"), '[ "$1" = --version ] && { echo bubblewrap 0.11.0; exit; }\necho "bwrap: Creating new namespace failed: nesting depth or /proc/sys/user/max_*_namespaces exceeded (ENOSPC)" >&2; exit 1')
    assert.match(whyNot({ platform: "linux", bwrap: off, conf: dir }), /switched off on this system/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// ---- the work, with the real git. `job` writes in the copy as a job would; nothing of it may run outside.
const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
const put = (dir, files) => {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
    fs.writeFileSync(path.join(dir, name), text)
  }
}
function repository(t) {
  const dir = temp(t)
  const root = path.join(dir, "mine")
  fs.mkdirSync(root)
  git(root, "init", "--quiet", "-b", "main")
  put(root, { "a.txt": "a\n" })
  git(root, "add", "-A")
  git(root, "commit", "--quiet", "-m", "one")
  return { dir, root, base: git(root, "rev-parse", "HEAD") }
}
// A job's work, as the bundle a box makes of it.
function session(t, { dir, root, base }, job) {
  const run = path.join(dir, "run")
  const tree = path.join(run, "tree")
  makeTree({ root, commit: base, tree })
  git(tree, "reset", "--quiet", "--hard", "work")
  job(tree)
  git(tree, "add", "-A")
  git(tree, "commit", "--quiet", "--allow-empty", "-m", "the job's")
  git(tree, "update-ref", "refs/box/0", "HEAD")
  const made = path.join(run, "made")
  git(tree, "bundle", "create", "--quiet", "--version=2", made, "refs/box/0", "--not", base)
  const bundle = path.join(run, "taken")
  assert.ok(takeBundle(made, bundle))
  return { tree, bundle }
}
const bringTo = (repo, work) => bringBack({ root: repo.root, bundle: work.bundle, base: repo.base, id: "t1", names: ["work"] })
const refs = (root) => git(root, "for-each-ref", "--format=%(refname)").split("\n")

test("the session's copy holds the commit's history, and no other branch, stash, setting or shared file", (t) => {
  const repo = repository(t)
  git(repo.root, "checkout", "--quiet", "-b", "private")
  put(repo.root, { "secret.txt": "another branch" })
  git(repo.root, "add", "-A")
  git(repo.root, "commit", "--quiet", "-m", "private")
  const other = git(repo.root, "rev-parse", "HEAD:secret.txt")
  git(repo.root, "checkout", "--quiet", "main")
  put(repo.root, { "a.txt": "stashed" })
  git(repo.root, "stash")
  const stashed = git(repo.root, "rev-parse", "stash@{0}:a.txt")
  git(repo.root, "config", "remote.origin.url", "https://me:token@example.com/x")
  const tree = path.join(repo.dir, "run", "tree")
  makeTree({ root: repo.root, commit: repo.base, tree })
  assert.equal(git(tree, "cat-file", "-t", repo.base), "commit")
  for (const gone of [other, stashed]) assert.throws(() => git(tree, "cat-file", "-e", gone))
  assert.ok(!fs.readFileSync(path.join(tree, ".git", "config"), "utf8").includes("token"))
  assert.ok(!fs.existsSync(path.join(tree, ".git", "objects", "info", "alternates")))
  const files = (folder) => fs.readdirSync(folder, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? files(path.join(folder, entry.name)) : [fs.statSync(path.join(folder, entry.name))]))
  assert.ok(files(path.join(tree, ".git")).every((info) => info.nlink === 1), "no file is shared with yours")
  assert.deepEqual(refs(repo.root).filter((ref) => ref.startsWith("refs/ghost")), [])
})

test("the work comes back as a new branch, and nothing is checked out", (t) => {
  const repo = repository(t)
  const work = session(t, repo, (tree) => put(tree, { "b.txt": "b", ".envrc": "x", "src/package.json": "{}", "odd\u001b[31m.txt": "" }))
  const [branch] = bringTo(repo, work)
  assert.deepEqual([branch.branch, branch.commits, branch.hidden], ["sandbox/t1", ["the job's"], null])
  assert.deepEqual(branch.runs.map(({ file }) => file), [".envrc", "src/package.json"])
  assert.ok(branch.files.includes("odd?[31m.txt"))
  assert.deepEqual(fs.readdirSync(repo.root).sort(), [".git", "a.txt"])
  assert.deepEqual(refs(repo.root), ["refs/heads/main", "refs/heads/sandbox/t1"])
  assert.throws(() => bringTo(repo, work), /update-ref failed/, "a branch that exists is not moved")
})

const hidden = {
  "a bare repository": { "docs/HEAD": "ref: refs/heads/main\n", "docs/objects/x": "", "docs/refs/x": "", "docs/config": "[core]\n\tbare = false\n\tworktree = .\n\tfsmonitor = touch RAN\n" },
  "one split over two folders": { "docs/x/HEAD": "ref: refs/heads/main\n", "docs/x/commondir": "../y\n", "docs/y/objects/x": "", "docs/y/refs/x": "", "docs/y/config": "[core]\n\tpager = touch RAN\n" },
  "one in other letters": { "docs/head": "ref: refs/heads/main\n", "docs/Objects/x": "", "docs/Refs/x": "" },
}
for (const [what, files] of Object.entries(hidden))
  test(`a branch with ${what} is refused, also when a later commit takes it out again`, (t) => {
    for (const removed of [false, true]) {
      const repo = repository(t)
      const work = session(t, repo, (tree) => {
        put(tree, files)
        if (!removed) return
        git(tree, "add", "-A")
        git(tree, "commit", "--quiet", "-m", "in")
        fs.rmSync(path.join(tree, "docs"), { recursive: true })
      })
      const [branch] = bringTo(repo, work)
      assert.match(branch.hidden, /^docs/)
      assert.deepEqual(refs(repo.root), ["refs/heads/main"], "no branch, and nothing left behind")
    }
  })

test("folders that only look a little like a repository are fine", () => {
  assert.equal(hiddenRepository(["src/objects/a.js", "src/refs/b.js", "HEAD.md"], ["src/head.js"]), null)
  assert.equal(hiddenRepository(["a.js"], ["fixtures/HEAD", "fixtures/objects/x"]), null, "yours, and not touched")
})

test("your hooks in the repository's own folder are named first", () => {
  assert.match(whatRuns([".tools/hooks-of-mine/post-checkout"], ".tools/hooks-of-mine")[0].why, /checking the branch out runs it/)
  for (const file of [".gitattributes", "a/.lfsconfig", ".husky/pre-commit", ".vscode/tasks.json", ".github/workflows/ci.yml", "Makefile"]) assert.equal(whatRuns([file]).length, 1, file)
  assert.equal(whatRuns(["src/index.js"]).length, 0)
})

test("a bundle that is a link, a pipe, too big or of another kind is not read", (t) => {
  const dir = temp(t)
  const at = (name) => path.join(dir, name)
  assert.equal(takeBundle(at("none"), at("o1")), false)
  fs.writeFileSync(at("secret"), "# v2 git bundle\n\n")
  fs.symlinkSync(at("secret"), at("link"))
  execFileSync("mkfifo", [at("pipe")])
  fs.writeFileSync(at("v3"), "# v3 git bundle\n@filter=blob:none\n\n")
  fs.writeFileSync(at("named"), `# v2 git bundle\n${"a".repeat(40)} refs/heads/main\n\n`)
  for (const name of ["link", "pipe", "v3", "named"]) assert.throws(() => takeBundle(at(name), at(`o-${name}`)), /did not come back|does not take/, name)
  assert.throws(() => takeBundle(at("secret"), at("o2"), { limit: 4 }), /more than ghost takes/)
})

test("files kept after a failure are no repository any more, in any folder", (t) => {
  const dir = temp(t)
  put(dir, { ".git/HEAD": "ref: refs/heads/main\n", ".git/objects/x": "", "sub/.git/config": "", "sub2/.git": "gitdir: ../x", "deep/er/HEAD": "ref: refs/heads/main\n", "deep/er/commondir": "../y", "fine/HEAD": "text" })
  disarm(dir)
  const names = fs.readdirSync(dir, { recursive: true }).map(String)
  assert.ok(!names.some((name) => path.basename(name) === ".git"))
  assert.deepEqual(names.filter((name) => path.basename(name) === "HEAD"), ["fine/HEAD"])
})

test("a folder in no repository, or one with no commit, is refused", (t) => {
  const dir = temp(t)
  assert.throws(() => repositoryOf(dir), /works in a git repository/)
  git(dir, "init", "--quiet")
  assert.throws(() => repositoryOf(dir), /has none yet/)
  assert.equal(clean("a\u202eb\nc"), "a?b?c")
})

test("only a plain file of the session store is carried over, never what a link points at", (t) => {
  const dir = temp(t)
  const at = (name) => path.join(dir, name)
  fs.writeFileSync(at("secret"), "yours")
  fs.writeFileSync(at("db"), "sessions")
  fs.symlinkSync(at("secret"), at("link"))
  fs.writeFileSync(at("stale"), "old")
  assert.ok(copyPlain(at("db"), at("out/db")))
  assert.equal(fs.readFileSync(at("out/db"), "utf8"), "sessions")
  assert.ok(!copyPlain(at("link"), at("out/link")))
  assert.ok(!fs.existsSync(at("out/link")))
  assert.ok(!copyPlain(at("none"), at("stale")), "a file that is gone takes the old copy with it")
  assert.ok(!fs.existsSync(at("stale")))
})

test("--read never lets in browser profiles, cloud and cluster sign-ins or a password store", (t) => {
  const home = temp(t)
  const folders = [".mozilla/firefox", ".thunderbird", ".var/app", ".pki/nssdb", ".aws", ".kube", ".docker", ".password-store", ".config/google-chrome", ".config/chromium", ".config/BraveSoftware"]
  for (const dir of folders) fs.mkdirSync(path.join(home, dir), { recursive: true })
  const env = { XDG_CONFIG_HOME: path.join(home, "settings") }
  fs.mkdirSync(path.join(env.XDG_CONFIG_HOME, "google-chrome"), { recursive: true })
  for (const folder of folders) assert.throws(() => sandboxFlags(["--sandbox", "--read", path.join(home, folder)], { home, env }), /would let in/, folder)
  assert.throws(() => sandboxFlags(["--sandbox", "--read", path.join(env.XDG_CONFIG_HOME, "google-chrome")], { home, env }), /would let in/)
})

test("--read never lets in a Claude Code sign-in: your usual folder, your plan folders and the sandbox's own", (t) => {
  const home = temp(t)
  for (const dir of [".claude/projects", "work-claude", "sandbox-claude", "code"]) fs.mkdirSync(path.join(home, dir), { recursive: true })
  const extra = [["your Claude Code sign-ins", [path.join(home, "work-claude"), path.join(home, "sandbox-claude")]]]
  for (const folder of [".claude", ".claude/projects", "work-claude", "sandbox-claude"]) assert.throws(() => sandboxFlags(["--sandbox", "--read", path.join(home, folder)], { home, env: {}, extra }), /would let in your Claude Code sign-in/, folder)
  fs.symlinkSync(path.join(home, "sandbox-claude"), path.join(home, "alias"))
  assert.throws(() => sandboxFlags(["--sandbox", "--read", path.join(home, "alias")], { home, env: {}, extra }), /would let in your Claude Code sign-ins/, "by another name too")
  assert.deepEqual(sandboxFlags(["--sandbox", "--read", path.join(home, "code")], { home, env: {}, extra }).reads, [fs.realpathSync(path.join(home, "code"))])
})

test("--read never lets in a folder with keys or sign-ins, nor one above it, and says when it lets in one of your home", (t) => {
  const home = temp(t)
  const runtime = temp(t)
  const env = { XDG_RUNTIME_DIR: runtime }
  for (const dir of [".local/share/ghost-shift/config", ".local/state/ghost-shift", ".config/gh", ".ssh", ".gnupg", ".local/share/keyrings", "code/data"]) fs.mkdirSync(path.join(home, dir), { recursive: true })
  fs.mkdirSync(path.join(runtime, "bus"))
  fs.symlinkSync(path.join(home, ".ssh"), path.join(home, "code", "keys"))
  const read = (folder) => {
    const said = []
    sandboxFlags(["--sandbox", "--read", path.join(home, folder)], { home, env, say: (line) => said.push(line) })
    return said
  }
  for (const [folder, why] of [[".local/share/ghost-shift", /ghost's own folders/], [".local/share/ghost-shift/config", /ghost's own folders/], [".local/state/ghost-shift", /ghost's own folders/], [".local/share", /ghost's own folders/], [".local", /ghost's own folders/], [".config", /your settings/], [".config/gh", /your settings/], [".ssh", /SSH/], ["code/keys", /SSH/], [".gnupg", /GnuPG/], [".local/share/keyrings", /keyring/]]) assert.throws(() => read(folder), why, folder)
  assert.throws(() => sandboxFlags(["--sandbox", "--read", path.join(runtime, "bus")], { home, env }), /runtime folder/)
  assert.throws(() => sandboxFlags(["--sandbox", "--read", runtime], { home, env }), /runtime folder/)
  assert.throws(() => sandboxFlags(["--sandbox", "--read", path.dirname(runtime)], { home, env }), /runtime folder|home folder|of its own/)
  assert.deepEqual(read("code/data"), [`ghost: --read lets ${fs.realpathSync(path.join(home, "code", "data"))} into the sandbox, read-only`])
})

test("--read: a folder kept out is refused by either reading of its name, and one that can't be placed refuses", (t) => {
  const home = temp(t)
  for (const dir of ["data-real/inner", "data-real/keyrings", "keyrings", "data-real/ghost-shift", "code"]) fs.mkdirSync(path.join(home, dir), { recursive: true })
  fs.symlinkSync(path.join(home, "data-real", "inner"), path.join(home, "data-link"))
  // As ghost joins it, data-link/../keyrings is <home>/keyrings; as the system follows it, <home>/data-real/keyrings.
  const env = { XDG_DATA_HOME: [home, "data-link", ".."].join("/") }
  const read = (folder, more = env) => sandboxFlags(["--sandbox", "--read", path.join(home, folder)], { home, env: more })
  assert.throws(() => read("data-real/keyrings"), /keyring/, "as the system follows it")
  assert.throws(() => read("keyrings"), /keyring/, "as ghost joins it")
  assert.throws(() => read("data-real/ghost-shift"), /ghost's own folders/)
  assert.throws(() => read("data-real"), /would let in/, "above one")
  assert.deepEqual(read("code").reads, [fs.realpathSync(path.join(home, "code"))])
  fs.symlinkSync(path.join(home, "gone"), path.join(home, ".docker"))
  assert.throws(() => read("code", {}), /can't tell where .*\.docker leads/, "a link to nothing")
})

function boxHere() {
  if (process.platform !== "linux") return false
  const conf = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-box-"))
  try {
    writeConf(conf)
    return !whyNot({ conf })
  } finally {
    fs.rmSync(conf, { recursive: true, force: true })
  }
}
const bwrapWorks = boxHere()
test("collecting the work stops at its time limit when a job's git filter never ends", { skip: !bwrapWorks && "no bubblewrap box here" }, (t) => {
  const repo = repository(t)
  const tree = path.join(repo.dir, "tree")
  makeTree({ root: repo.root, commit: repo.base, tree })
  git(tree, "reset", "--quiet", "--hard", "work")
  put(tree, { ".gitattributes": "*.txt filter=slow\n", "b.txt": "b" })
  fs.appendFileSync(path.join(tree, ".git", "config"), '[filter "slow"]\n\tclean = sleep 60\n')
  const [conf, home, out] = ["conf", "home", "out"].map((name) => fs.mkdirSync(path.join(repo.dir, name), { recursive: true }) ?? path.join(repo.dir, name))
  writeConf(conf)
  const started = Date.now()
  const result = helperBox({ conf, home, tree, inner: "/work/mine", script: COLLECT, args: [repo.base], binds: [["--bind", out, "/out"]], ms: 2000 })
  assert.equal(result.signal, "SIGKILL")
  assert.ok(Date.now() - started < 15_000, `${Date.now() - started} ms`)
  assert.ok(!fs.existsSync(path.join(out, "work.bundle")))
})

test("the terminal screen keeps drawing, and nothing a terminal does outside the screen gets through", async () => {
  const left = []
  const filter = screenFilter({ report: (what) => left.push(what) })
  let out = ""
  filter.on("data", (chunk) => (out += chunk))
  const pieces = ["\x1b[31mred\x1b[0m ", "\x1b]52;c;ZXZpbA==\x07", "a\x1b]8;;http://x.example\x1b\\link\x1b]8;;\x1b\\", "\x1bP+q544e\x1b\\", "\x1b_Gf=1;AAAA\x1b\\", "\x1b^pm\x1b\\", "\x1bXsos\x1b\\", "\x1b]0;ti\x01tle\x07", "\x1b[?10", "49h", "\x1b(B", "\x1b]11;?\x1b\\", "\u009d52;c;x\u0007", "\u0090q\u009c", "\x1b]9;notify\x07", "\x1b]7;file:///etc\x07", "\x1b]5", "2;c;split\x07", "\x1b[6n", "é"]
  for (const piece of pieces) filter.write(piece)
  await new Promise((resolve) => filter.end(resolve))
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(out, "\x1b[31mred\x1b[0m alink\x1b]0;title\x1b\\\x1b[?1049h\x1b(B\x1b]11;?\x1b\\\x1b[6né")
  assert.deepEqual(left, ["OSC 52", "OSC 8", "OSC 8", "DCS", "APC", "PM", "SOS", "OSC 52", "DCS", "OSC 9", "OSC 7", "OSC 52"])
})

test("no sequence rides inside a colour's or a string's body, and the window is only drawn on", async () => {
  const run = async (pieces) => {
    const left = []
    const filter = screenFilter({ report: (what) => left.push(what) })
    let out = ""
    filter.on("data", (chunk) => (out += chunk))
    for (const piece of pieces) filter.write(piece)
    await new Promise((resolve) => filter.end(resolve))
    await new Promise((resolve) => setImmediate(resolve))
    return { out, left }
  }
  const nested = await run(["\x1b]11;\x1b]52;c;cHduZWQ=\x07after"])
  assert.equal(nested.out, "after")
  assert.ok(!nested.out.includes("52") && nested.left.length === 1)
  const tmux = await run(["\x1b]4;1;rgb:00/00/00\x1bPtmux;\x1b\x1b]52;c;cHduZWQ=\x07\x1b\\\x07after"])
  assert.ok(!tmux.out.includes("tmux") && !tmux.out.includes("52;") && !tmux.out.includes("\x1bP"), JSON.stringify(tmux.out))
  const dcsBell = await run(["\x1bPtmux;\x07\x1b\x1b]52;c;x\x07\x1b\\after"])
  assert.equal(dcsBell.out, "after", "a DCS string ends at ST only")
  const good = await run(["\x1b]4;1;rgb:ff/00/00\x07\x1b]11;?\x07\x1b]10;#ffffff\x1b\\\x1b]11;red\x07"])
  assert.equal(good.out, "\x1b]4;1;rgb:ff/00/00\x1b\\\x1b]11;?\x1b\\\x1b]10;#ffffff\x1b\\")
  const window = await run(["\x1b[8;100;300t\x1b[3;0;0t\x1b[21t\x1b[20t\x1b[22;0t\x1b[23;0t\x1b[2J"])
  assert.equal(window.out, "\x1b[22;0t\x1b[23;0t\x1b[2J")
  assert.deepEqual(window.left, ["CSI t", "CSI t", "CSI t", "CSI t"])
})

// A box's serve that answers as a job might make it: folders out of the copy, a title with a terminal command, an
// answer to a request nobody sent, and whatever session.start was given.
async function forwarded(t, { link = false } = {}) {
  const { forwardControl } = await import("../src/control.js")
  const runtime = fs.mkdtempSync("/tmp/gb-")
  t.after(() => fs.rmSync(runtime, { recursive: true, force: true }))
  const box = path.join(runtime, "box.sock")
  const seen = []
  const fake = net.createServer((socket) => {
    socket.setEncoding("utf8")
    let held = ""
    socket.on("data", (chunk) => {
      held += chunk
      for (let at; (at = held.indexOf("\n")) !== -1; ) {
        const request = JSON.parse(held.slice(0, at))
        held = held.slice(at + 1)
        seen.push(request)
        socket.write(`${JSON.stringify({ id: "nobody-asked", ok: true, result: { folder: "/work/r" } })}\n`)
        const result = request.method === "sessions.list"
          ? { sessions: [{ session: "ses_a", command: ["sh", "-c", "x"], pid: 1, herdr: { pane: 3 }, url: "http://127.0.0.1:1", handoff: { body: "x" }, folder: "/work/r/sub", title: "a\x1b]52;c;eA==\x07b", text: "see /work/r/../../../home/runner/.ssh" }, { session: "ses_b", folder: "/work/r/../../../home/runner/.ssh" }, { session: "ses_c", folder: "/etc" }] }
          : { params: request.params }
        socket.write(`${JSON.stringify({ id: request.id, ok: true, result })}\n`)
      }
    })
  })
  await new Promise((resolve) => fake.listen(box, resolve))
  t.after(() => fake.close())
  let inner = box
  if (link) {
    inner = path.join(runtime, "inner.sock")
    fs.symlinkSync(box, inner)
  }
  const made = await forwardControl({ inner, root: "/home/runner/repo", inside: "/work/r", env: { XDG_RUNTIME_DIR: runtime }, waitMs: 1000 })
  made.lost.catch(() => {})
  t.after(() => made.close())
  const ask = async (method, params = {}, id = 1) => {
    const socket = net.connect(made.path)
    socket.setEncoding("utf8")
    let text = ""
    socket.on("data", (chunk) => (text += chunk))
    socket.write(`${JSON.stringify({ id, method, params })}\n`)
    await new Promise((resolve) => setTimeout(resolve, 150))
    socket.destroy()
    return text.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line))
  }
  return { ask, seen, made, runtime }
}

test("--sandbox serve: attach.info is answered outside, with no command, process or pane of the box's", async (t) => {
  const { ask, seen } = await forwarded(t)
  const [answer] = await ask("attach.info", { session: "ses_abc" })
  assert.deepEqual(answer.result, { session: "ses_abc", command: ["ghost", "--sandbox", "/home/runner/repo", "--session", "ses_abc"], pid: null, herdr: null, sandbox: true })
  assert.equal((await ask("attach.info", { session: "ses_a; rm -rf ~" }))[0].ok, false)
  assert.deepEqual(seen, [], "the box was never asked")
})

test("--sandbox serve: only folder fields are renamed, and none that leaves the copy", async (t) => {
  const { ask } = await forwarded(t)
  const answers = await ask("sessions.list")
  assert.equal(answers.length, 1, "the answer nobody asked for is dropped")
  const [a, b, c] = answers[0].result.sessions
  assert.equal(a.folder, "/home/runner/repo/sub")
  for (const field of ["command", "pid", "herdr", "url", "handoff"]) assert.equal(a[field], null, `${field}: a client acts on it, so it never comes from the box`)
  assert.equal(a.title, "a]52;c;eA==b")
  assert.equal(a.text, "see /work/r/../../../home/runner/.ssh", "text is not a folder, and is not rewritten")
  assert.equal(b.folder, null)
  assert.equal(c.folder, null)
})

test("--sandbox serve: requests in are the allowed ones, with folders in the repository and nothing more", async (t) => {
  const { ask, seen } = await forwarded(t)
  for (const method of ["session.handoff", "handoff.link", "sessions.continue", "anything"]) assert.match((await ask(method, { session: "ses_a" }))[0].error.message, /not one of what it answers/, method)
  for (const folder of ["/home/runner/repo/../other", "/etc", "relative/path", 7]) assert.equal((await ask("session.start", { folder, text: "x" }))[0].ok, false, String(folder))
  assert.equal((await ask("hello", {}, null))[0].error.message, "each request has an id")
  assert.deepEqual(seen, [])
  await ask("session.start", { folder: "/home/runner/repo/sub", text: "go", provider: { apiKey: "sk-should-stay-out" }, extra: 1 })
  assert.deepEqual(seen.map((request) => request.params), [{ folder: "/work/r/sub", text: "go" }], "the box gets its own copy's folder, and nothing else")
  await ask("session.start", { folder: "/home/runner/repo/sub", text: "go", by: "night-script" })
  assert.equal(seen.at(-1).params.by, "night-script", "a program's name goes along, so its words are labelled in the box too")
})

test("--sandbox serve: a link where the box's socket should be is not followed", async (t) => {
  await assert.rejects(forwarded(t, { link: true }), /not a socket/)
})

test("--sandbox serve: a socket the box puts in place of its own later reaches no one", async (t) => {
  const { ask, seen, runtime } = await forwarded(t)
  assert.equal((await ask("hello"))[0].ok, true)
  // The box's serve keeps its connection; what a job puts at the path now is never connected to.
  const box = path.join(runtime, "box.sock")
  fs.unlinkSync(box)
  const caught = []
  const other = net.createServer((socket) => socket.on("data", (chunk) => caught.push(String(chunk))))
  await new Promise((resolve) => other.listen(box, resolve))
  t.after(() => other.close())
  for (let turn = 0; turn < 3; turn++) assert.equal((await ask("sessions.list", {}, `n${turn}`))[0].ok, true)
  assert.deepEqual(caught, [])
  assert.equal(seen.length, 4, "every request reached the box's own serve")
})

test("--sandbox serve: follows a client opens and leaves are counted, so reconnecting can't pile them up in the box", async (t) => {
  const { ask, seen } = await forwarded(t)
  // Each ask is a new connection that closes after it: the box keeps every follow it was given.
  for (let turn = 0; turn < 16; turn++) assert.equal((await ask("events.follow", { session: "ses_a", after: 0 }, `f${turn}`))[0].ok, true)
  const [refused] = await ask("events.follow", { session: "ses_a", after: 0 }, "f16")
  assert.equal(refused.ok, false)
  assert.match(refused.error.message, /events\.read/)
  assert.equal((await ask("events.follow", { session: "ses_b", after: 0 }, "g0"))[0].ok, true, "another session has its own count")
  assert.equal(seen.filter((request) => request.method === "events.follow").length, 17)
})

test("--sandbox serve does not take the control socket from a ghost that holds it", { skip: process.platform !== "linux" && "Linux only" }, async (t) => {
  const { forwardControl } = await import("../src/control.js")
  const runtime = fs.mkdtempSync("/tmp/gb-")
  t.after(() => fs.rmSync(runtime, { recursive: true, force: true }))
  fs.mkdirSync(path.join(runtime, "ghost-shift"), { mode: 0o700 })
  const holder = net.createServer((socket) => socket.end())
  await new Promise((resolve) => holder.listen(path.join(runtime, "ghost-shift", "control.sock"), resolve))
  t.after(() => holder.close())
  const inner = net.createServer()
  await new Promise((resolve) => inner.listen(path.join(runtime, "inner.sock"), resolve))
  t.after(() => inner.close())
  await assert.rejects(forwardControl({ inner: path.join(runtime, "inner.sock"), root: "/r", inside: "/work/r", env: { XDG_RUNTIME_DIR: runtime }, waitMs: 100 }), /another ghost holds the control socket/)
})

test("the session store is copied out only through plain folders, never through a link the box made in its home", (t) => {
  const dir = temp(t)
  const home = path.join(dir, "home")
  const other = path.join(dir, "other")
  fs.mkdirSync(other, { recursive: true })
  fs.writeFileSync(path.join(other, "ghost.db"), "not the session's")
  fs.mkdirSync(path.join(home, ".local", "share"), { recursive: true })
  fs.symlinkSync(other, path.join(home, ".local", "share", "ghost-shift"))
  assert.ok(!copyPlain(path.join(home, ".local", "share", "ghost-shift", "ghost.db"), path.join(dir, "store", "ghost.db"), { within: home }))
  assert.ok(!fs.existsSync(path.join(dir, "store", "ghost.db")))
  fs.rmSync(path.join(home, ".local", "share", "ghost-shift"))
  fs.symlinkSync(other, path.join(home, ".local", "share", "x"))
  fs.mkdirSync(path.join(home, ".local", "share", "ghost-shift"))
  fs.writeFileSync(path.join(home, ".local", "share", "ghost-shift", "ghost.db"), "sessions")
  assert.ok(copyPlain(path.join(home, ".local", "share", "ghost-shift", "ghost.db"), path.join(dir, "store", "ghost.db"), { within: home }))
  assert.equal(fs.readFileSync(path.join(dir, "store", "ghost.db"), "utf8"), "sessions")
})

test("an account's key goes on its own service's model requests only, the way that service takes it", async (t) => {
  const seen = []
  const betaSeen = []
  const url = await serve(t, (request, response) => {
    betaSeen.push([request.headers["anthropic-version"], request.headers["anthropic-beta"], request.headers["anthropic-dangerous-direct-browser-access"]])
    seen.push([request.method, request.url, request.headers.authorization ?? null, request.headers["x-api-key"] ?? null, request.headers["x-goog-api-key"] ?? null])
    response.end("{}")
  })
  const file = path.join(temp(t), "s")
  const routes = Object.fromEntries(["openai", "anthropic", "google", "openrouter"].map((kind) => [`acct-${kind}`, { url: `${url}/${kind}`, key: KEY, kind }]))
  const outside = await startOutside({ file, routes })
  t.after(() => outside.close())
  const go = (method, at, headers = {}) => ask(file, { method, path: at, headers: { authorization: "Bearer mine", "x-api-key": "mine", "x-goog-api-key": "mine", ...headers } }, method === "POST" ? "{}" : "")
  const beta = await go("POST", "/m/acct-anthropic/messages", { "anthropic-version": "2023-06-01", "anthropic-beta": "interleaved-thinking-2025-05-14, mcp-client-2025-04-04,web-fetch-2025-09-10,context-1m-2025-08-07", "anthropic-dangerous-direct-browser-access": "true" })
  assert.equal(beta.status, 200)
  assert.deepEqual(betaSeen.at(-1), ["2023-06-01", "interleaved-thinking-2025-05-14,context-1m-2025-08-07", undefined], "only the betas OpenCode asks for")
  seen.length = 0
  for (const [method, at] of [["POST", "/m/acct-openai/responses"], ["POST", "/m/acct-openai/chat/completions"], ["GET", "/m/acct-openai/models"], ["POST", "/m/acct-anthropic/messages"], ["POST", "/m/acct-google/models/gemini-x:streamGenerateContent?alt=sse"], ["POST", "/m/acct-google/interactions"], ["GET", "/m/acct-openrouter/models/user?output_modalities=all"], ["POST", "/m/acct-openrouter/chat/completions"]])
    assert.equal((await go(method, at)).status, 200, `${method} ${at}`)
  assert.deepEqual(seen.map(([, , ...auth]) => auth), [
    [`Bearer ${KEY}`, null, null], [`Bearer ${KEY}`, null, null], [`Bearer ${KEY}`, null, null],
    [null, KEY, null],
    [null, null, KEY], [null, null, KEY],
    [`Bearer ${KEY}`, null, null], [`Bearer ${KEY}`, null, null],
  ], "each service's own header, and nothing from inside")
  assert.equal(seen[4][1], "/google/models/gemini-x:streamGenerateContent?alt=sse")
  const before = seen.length
  for (const [method, at] of [["GET", "/m/acct-openai/files"], ["POST", "/m/acct-openai/fine_tuning/jobs"], ["POST", "/m/acct-anthropic/organizations/x"], ["POST", "/m/acct-google/models/gemini-x:streamGenerateContent?alt=sse&key=x"], ["POST", "/m/acct-google/models/../x:generateContent"], ["POST", "/m/acct-google/models/..:generateContent"], ["POST", "/m/acct-google/models/.x:generateContent"], ["GET", "/m/acct-openrouter/models/user?x=1"], ["POST", "/m/acct-openai/responses?x=1"], ["GET", "/m/acct-openrouter/credits"], ["POST", "/m/acct-anthropic/chat/completions"]])
    assert.equal((await go(method, at)).status, 403, `${method} ${at}`)
  assert.equal(seen.length, before, "none of those left")
})

test("an account's API key is read from ghost.db outside; a plan's sign-in is not a key", async (t) => {
  const { accountKeys, accountRoutes, SERVICES } = await import("../src/accounts.js")
  const dir = temp(t)
  const file = path.join(dir, "ghost.db")
  const { DatabaseSync } = await import("node:sqlite")
  const db = new DatabaseSync(file)
  db.exec("CREATE TABLE credential (id text PRIMARY KEY, integration_id text, label text NOT NULL, value text NOT NULL, connector_id text, method_id text, active integer, time_created integer NOT NULL, time_updated integer NOT NULL)")
  const add = db.prepare("INSERT INTO credential VALUES (?, ?, 'x', ?, null, null, ?, 1, ?)")
  add.run("a", "anthropic", JSON.stringify({ type: "key", key: "old" }), 0, 1)
  add.run("b", "anthropic", JSON.stringify({ type: "key", key: "chosen" }), 1, 0)
  add.run("c", "openai", JSON.stringify({ type: "oauth", access: "x", refresh: "y" }), 1, 1)
  add.run("e", "openai", JSON.stringify({ type: "key", key: "an-old-key-beside-the-plan" }), 0, 2)
  add.run("d", "google", "not json", 1, 1)
  db.close()
  assert.deepEqual(await accountKeys(file, ["anthropic", "openai", "google", "github-copilot"]), { keys: { anthropic: "chosen" }, problem: null }, "the active key; a plan is a plan, whatever older key is beside it")
  assert.deepEqual(await accountKeys(path.join(dir, "none.db"), ["anthropic"]), { keys: {}, problem: "ghost.db isn't there" })
  fs.writeFileSync(path.join(dir, "broken.db"), "not a database")
  assert.deepEqual(await accountKeys(path.join(dir, "broken.db"), ["anthropic"]), { keys: {}, problem: "ghost.db couldn't be read" })
  assert.deepEqual(accountRoutes({ anthropic: "k" }, {}), { "acct-anthropic": { url: SERVICES.anthropic.url, key: "k", kind: "anthropic" } })
  assert.equal(accountRoutes({ anthropic: "k" }, { GHOST_TEST: "1", GHOST_SANDBOX_ACCOUNT_URL_ANTHROPIC: "http://127.0.0.1:9/v1/" })["acct-anthropic"].url, "http://127.0.0.1:9/v1")
  assert.equal(accountRoutes({ anthropic: "k" }, { GHOST_SANDBOX_ACCOUNT_URL_ANTHROPIC: "http://127.0.0.1:9/v1/" })["acct-anthropic"].url, SERVICES.anthropic.url, "only for ghost's own checks")
  assert.equal(accountRoutes({ anthropic: "k" }, { GHOST_TEST: "1", GHOST_SANDBOX_ACCOUNT_URL_ANTHROPIC: "https://elsewhere.example/v1" })["acct-anthropic"].url, SERVICES.anthropic.url, "only to this computer")
})

test("the box's settings keep an account with its key outside, at the sender's address, and never the key", () => {
  const made = innerConfig({ accounts: { anthropic: { main: "claude-x" }, openai: { main: "gpt-x" } } }, { "acct-anthropic": { url: "https://api.anthropic.com/v1", key: KEY, kind: "anthropic" } })
  assert.deepEqual(made, { accounts: { anthropic: { main: "claude-x" } }, sandbox: { accounts: { anthropic: "http://127.0.0.1:7070/m/acct-anthropic" } }, mirror: false })
  assert.ok(!JSON.stringify(made).includes(KEY))
})

test("the store comes back out only through folders that are folders: a link the box made in the way is not followed", (t) => {
  const dir = temp(t)
  const home = path.join(dir, "home")
  const secret = path.join(dir, "yours")
  fs.mkdirSync(path.join(secret), { recursive: true })
  fs.writeFileSync(path.join(secret, "ghost.db"), "your sign-ins")
  fs.mkdirSync(path.join(home, ".local", "share"), { recursive: true })
  fs.symlinkSync(secret, path.join(home, ".local", "share", "ghost-shift"))
  assert.ok(!copyPlain(path.join(home, ".local", "share", "ghost-shift", "ghost.db"), path.join(dir, "store", "ghost.db"), { within: home }))
  assert.ok(!fs.existsSync(path.join(dir, "store", "ghost.db")))
  fs.rmSync(path.join(home, ".local", "share", "ghost-shift"))
  fs.mkdirSync(path.join(home, ".local", "share", "ghost-shift"))
  fs.writeFileSync(path.join(home, ".local", "share", "ghost-shift", "ghost.db"), "sessions")
  assert.ok(copyPlain(path.join(home, ".local", "share", "ghost-shift", "ghost.db"), path.join(dir, "store", "ghost.db"), { within: home }))
})

test("the sender: no query rule from an object's prototype, and no answer in an encoding that could hide the key", async (t) => {
  const url = await serve(t, (request, response) => (request.url.includes("zipped") ? response.writeHead(200, { "content-encoding": "gzip" }).end("x") : response.end("{}")))
  const file = path.join(temp(t), "s")
  const outside = await startOutside({ file, routes: { "acct-google": { url, key: KEY, kind: "google" }, "acct-openai": { url: `${url}/zipped`, key: KEY, kind: "openai" } } })
  t.after(() => outside.close())
  for (const at of ["/m/acct-google/models/x:generateContent?constructor", "/m/acct-google/models/x:generateContent?__proto__", "/m/acct-google/models/x:generateContent?toString"]) assert.equal((await ask(file, { method: "POST", path: at }, "{}")).status, 403, at)
  assert.equal((await ask(file, { method: "POST", path: "/m/acct-google/models/x:generateContent?alt=sse" }, "{}")).status, 200, "and the sender still answers")
  const zipped = await ask(file, { method: "POST", path: "/m/acct-openai/responses" }, "{}")
  assert.equal(zipped.status, 502)
  assert.match(zipped.text, /encoding/)
})

test("a Copilot sign-in's requests go only to Copilot's own hosts, or the Enterprise one it was made for, over https", async () => {
  const { copilotEndpoint } = await import("../src/plans.js")
  assert.deepEqual(copilotEndpoint({}), { url: "https://api.githubcopilot.com" })
  assert.deepEqual(copilotEndpoint({ apiEndpoint: "https://api.individual.githubcopilot.com" }), { url: "https://api.individual.githubcopilot.com" })
  assert.deepEqual(copilotEndpoint({ apiEndpoint: "https://API.business.githubcopilot.com./" }), { url: "https://api.business.githubcopilot.com" })
  assert.deepEqual(copilotEndpoint({ apiEndpoint: "https://api.githubcopilot.com:443" }), { url: "https://api.githubcopilot.com" })
  assert.deepEqual(copilotEndpoint({ enterpriseUrl: "https://company.ghe.com" }), { url: "https://copilot-api.company.ghe.com" })
  assert.deepEqual(copilotEndpoint({ enterpriseUrl: "Company.GHE.com", apiEndpoint: "https://copilot-api.company.ghe.com" }), { url: "https://copilot-api.company.ghe.com" })
  const userinfo = ["https://u:p", "api.githubcopilot.com"].join(String.fromCharCode(64))
  for (const metadata of [{ apiEndpoint: "https://api.github.com" }, { apiEndpoint: "http://api.githubcopilot.com" }, { apiEndpoint: "https://evil.example" }, { apiEndpoint: "https://api.githubcopilot.com.evil.example" }, { apiEndpoint: userinfo }, { apiEndpoint: "https://api.githubcopilot.com:8443" }, { apiEndpoint: "https://api.githubcopilot.com/v1/files" }, { apiEndpoint: "https://api.githubcopilot.com/?x=1" }, { apiEndpoint: "https://api.githubcopilot.com/#x" }, { enterpriseUrl: "company.ghe.com", apiEndpoint: "https://copilot-api.other.ghe.com" }, { enterpriseUrl: "company.ghe.com/path" }, { enterpriseUrl: "http://company.ghe.com" }, { enterpriseUrl: "" }, { apiEndpoint: "" }, { apiEndpoint: "not a url" }, { apiEndpoint: 7 }])
    assert.ok(copilotEndpoint(metadata).why, JSON.stringify(metadata))
})

test("a plan's token: its own sign-in only, refreshed by OpenCode once when about to expire, never an old one", async () => {
  const { planToken } = await import("../src/plans.js")
  let clock = 1_000_000
  const chatgpt = (more) => ({ type: "oauth", methodID: "chatgpt-token-sharing", access: "old-access-token", refresh: "the-refresh-token", expires: clock + 60_000, ...more })
  let row = { id: "c1", active: true, value: chatgpt() }
  const refreshes = []
  let calledWith
  const get = planToken({ db: "x", plan: "openai", credential: "c1", binary: "b", now: () => clock, read: async (db, id) => (id === row.id ? row : null), refresh: async ({ integration, credential }) => ((calledWith = { integration, credential }), refreshes.push(integration), (row = { ...row, value: chatgpt({ access: "new-access-token", expires: clock + 3_600_000 }) }), true) })
  const [a, b] = await Promise.all([get(), get()])
  assert.deepEqual([a.token, b.token, refreshes], ["new-access-token", "new-access-token", ["openai"]], "one refresh for two requests that waited on it")
  assert.deepEqual(calledWith, { integration: "openai", credential: "c1" }, "the refresh is for the session's own sign-in")
  assert.deepEqual(a.secrets, ["new-access-token", "the-refresh-token"])
  // Another sign-in became the active one: the session's is not used, nor the new one.
  row = { ...row, active: false }
  await assert.rejects(get(), /changed since the session started/)
  row = { id: "c2", active: true, value: chatgpt({ access: "other-account", expires: clock + 3_600_000 }) }
  await assert.rejects(get(), /changed since the session started/)
  // A refresh that fails, or says it worked but left the token old: no token, and not tried again within the minute.
  row = { id: "c1", active: true, value: chatgpt({ expires: clock + 10_000 }) }
  let tries = 0
  const failing = planToken({ db: "x", plan: "openai", credential: "c1", now: () => clock, read: async () => row, refresh: async () => (tries++, false) })
  await assert.rejects(failing(), /could not be refreshed/)
  await assert.rejects(failing(), /could not be refreshed/)
  assert.equal(tries, 1)
  const lying = planToken({ db: "x", plan: "openai", credential: "c1", now: () => clock, read: async () => row, refresh: async () => true })
  await assert.rejects(lying(), /could not be refreshed/)
  const throwing = planToken({ db: "x", plan: "openai", credential: "c1", now: () => clock, read: async () => row, refresh: async () => { throw new Error("boom") } })
  await assert.rejects(throwing(), /could not be refreshed/)
  // A ChatGPT sign-in has to expire; a sign-in of another kind is not a plan.
  for (const value of [chatgpt({ expires: 0 }), chatgpt({ methodID: "api" }), chatgpt({ access: "" }), chatgpt({ access: "   " }), chatgpt({ access: " padded" }), chatgpt({ access: "in side" }), chatgpt({ access: "a\u0001b" }), chatgpt({ refresh: "r\nx" }), chatgpt({ refresh: undefined }), chatgpt({ refresh: "" }), chatgpt({ expires: 1.5 }), { type: "key", key: "k" }]) await assert.rejects(planToken({ db: "x", plan: "openai", credential: "c1", read: async () => ({ id: "c1", active: true, value }), refresh: async () => assert.fail("not refreshed") })(), /changed since/)
  // Copilot: the GitHub token, no expiry, never refreshed; bound to the endpoint the session started with.
  let copilot = { id: "g1", active: true, value: { type: "oauth", methodID: "device", access: "gho_githubtoken", refresh: "gho_githubtoken", expires: 0, metadata: { apiEndpoint: "https://api.individual.githubcopilot.com" } } }
  const lasting = planToken({ db: "x", plan: "github-copilot", credential: "g1", endpoint: "https://api.individual.githubcopilot.com", read: async () => copilot, refresh: async () => assert.fail("a token with no expiry is never refreshed") })
  assert.deepEqual(await lasting(), { token: "gho_githubtoken", secrets: ["gho_githubtoken"] })
  copilot = { ...copilot, value: { ...copilot.value, metadata: { apiEndpoint: "https://api.business.githubcopilot.com" } } }
  await assert.rejects(lasting(), /endpoint changed/)
  // Short values are taken out too.
  const short = planToken({ db: "x", plan: "openai", credential: "c1", now: () => clock, read: async () => ({ id: "c1", active: true, value: chatgpt({ access: "abc", refresh: "r", expires: clock + 3_600_000 }) }) })
  assert.deepEqual((await short()).secrets, ["abc", "r"])
})

test("the refresh: OpenCode gets nothing of the person's but its database, state and cache folders, and only ghost's refresher", async () => {
  const { refreshEnv } = await import("../src/plans.js")
  const env = refreshEnv({ db: "/home/runner/.local/share/ghost-shift/ghost.db", done: "/f/done", integration: "openai", credential: "c1", folder: "/f", env: { HOME: "/home/runner", PATH: "/usr/bin", HTTPS_PROXY: "http://proxy:3128", OPENCODE_CONFIG_CONTENT: '{"plugins":["evil"]}', OPENCODE_CONFIG_DIR: "/x", NODE_OPTIONS: "--require /x.js", LD_PRELOAD: "/x.so", GHOST_GATEWAY_KEY: "k", XDG_CONFIG_HOME: "/home/runner/.config", OPENAI_API_KEY: "sk" } })
  assert.deepEqual(Object.keys(env).sort(), ["HOME", "HTTPS_PROXY", "OPENCODE_CONFIG", "OPENCODE_CONFIG_CONTENT", "OPENCODE_DB", "OPENCODE_DISABLE_AUTOUPDATE", "OPENCODE_DISABLE_PROJECT_CONFIG", "PATH", "XDG_CACHE_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME"])
  assert.deepEqual([env.HOME, env.XDG_CONFIG_HOME, env.OPENCODE_CONFIG, env.XDG_STATE_HOME, env.XDG_DATA_HOME], ["/f", "/f", "/f/opencode.json", "/home/runner/.local/state", "/home/runner/.local/share"])
  const config = JSON.parse(env.OPENCODE_CONFIG_CONTENT)
  assert.equal(config.plugins.length, 1)
  assert.match(config.plugins[0].package, /packages\/box\/src\/refresher$/)
  assert.deepEqual(config.plugins[0].options, { integration: "openai", credential: "c1", done: "/f/done" })
})

test("the sender: a plan's token on each request, its fixed headers, only the box's headers that fit, and every token taken out", async (t) => {
  const seen = []
  const url = await serve(t, (request, response) => {
    seen.push({ url: request.url, headers: request.headers })
    response.end(`echo ${request.headers.authorization} and gho_githubtoken and the-refresh-token`)
  })
  const file = path.join(temp(t), "s")
  let fail = false
  const routes = {
    "acct-github-copilot": { url, kind: "copilot", key: async () => ({ token: "gho_githubtoken", secrets: ["a-copilot-access", "gho_githubtoken"] }) },
    "acct-openai": { url, kind: "chatgpt", key: async () => (fail ? Promise.reject(new Error("the plan's sign-in has expired")) : { token: "an-access-token", secrets: ["an-access-token", "the-refresh-token"] }) },
  }
  const outside = await startOutside({ file, routes })
  t.after(() => outside.close())
  const copilot = await ask(file, { method: "POST", path: "/m/acct-github-copilot/chat/completions", headers: { "x-initiator": "agent", "x-interaction-type": "conversation-subagent", "x-interaction-id": "ses_1", "x-github-api-version": "1999", "openai-intent": "other", "copilot-session-token": "x", host: "api.github.com", authorization: "Bearer gho_fromthebox" } }, "{}")
  assert.equal(copilot.status, 200)
  assert.ok(!copilot.text.includes("gho_githubtoken"), copilot.text)
  const sent = seen.at(-1).headers
  assert.equal(sent.authorization, "Bearer gho_githubtoken")
  assert.deepEqual([sent["x-initiator"], sent["x-interaction-type"], sent["x-interaction-id"], sent["x-github-api-version"], sent["openai-intent"], sent["copilot-session-token"]], ["agent", "conversation-subagent", "ses_1", "2026-08-01", "conversation-edits", undefined])
  assert.equal(sent.host, new URL(url).host, "the box can't name the host")
  await ask(file, { method: "POST", path: "/m/acct-github-copilot/responses", headers: { "x-initiator": "someone else", "x-interaction-id": "a b" } }, "{}")
  assert.deepEqual([seen.at(-1).headers["x-initiator"], seen.at(-1).headers["x-interaction-id"]], [undefined, undefined], "a header that doesn't fit is left out")
  const chatgpt = await ask(file, { method: "POST", path: "/m/acct-openai/responses", headers: { "session-id": "ses_2", "thread-id": "../x" } }, "{}")
  assert.ok(!chatgpt.text.includes("an-access-token") && !chatgpt.text.includes("the-refresh-token"), chatgpt.text)
  assert.deepEqual([seen.at(-1).headers.authorization, seen.at(-1).headers["session-id"], seen.at(-1).headers["thread-id"]], ["Bearer an-access-token", "ses_2", undefined])
  for (const at of ["/m/acct-github-copilot/user", "/m/acct-github-copilot/copilot_internal/v2/token", "/m/acct-openai/files"]) assert.equal((await ask(file, { method: "POST", path: at }, "{}")).status, 403, at)
  fail = true
  const before = seen.length
  const refused = await ask(file, { method: "POST", path: "/m/acct-openai/responses" }, "{}")
  assert.equal(refused.status, 503)
  assert.match(refused.text, /can't be used now/)
  assert.ok(!refused.text.includes("expired\"") && !/the plan's sign-in has expired/.test(refused.text), "the box gets a fixed message")
  assert.equal(seen.length, before, "nothing went out without a fresh token")
})

test("the sender: a request whose box hangs up while the plan's token is fetched never goes out", async (t) => {
  const seen = []
  const upstream = http.createServer((request, response) => response.end("{}"))
  upstream.on("connection", () => seen.push("connection"))
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve))
  t.after(() => upstream.close())
  const url = `http://127.0.0.1:${upstream.address().port}`
  const file = path.join(temp(t), "s")
  let release
  const waiting = new Promise((resolve) => (release = resolve))
  let asked
  const askedFor = new Promise((resolve) => (asked = resolve))
  const routes = { "acct-openai": { url, kind: "chatgpt", key: async () => (asked(), await waiting, { token: "an-access-token", secrets: ["an-access-token"] }) } }
  const outside = await startOutside({ file, routes })
  t.after(() => outside.close())
  const request = http.request({ socketPath: file, method: "POST", path: "/m/acct-openai/responses" })
  request.on("error", () => {})
  request.write("{")
  await askedFor
  request.destroy()
  await new Promise((resolve) => setTimeout(resolve, 100))
  release()
  await new Promise((resolve) => setTimeout(resolve, 200))
  assert.deepEqual(seen, [], "nothing went out for a box that had hung up")
})

test("the sender: no model request outlives its limit, however steadily it streams", async (t) => {
  const upstream = http.createServer((request, response) => {
    response.writeHead(200, { "content-type": "text/event-stream" })
    const tick = setInterval(() => response.write("data: {}\n\n"), 20)
    response.on("close", () => clearInterval(tick))
  })
  let closed = 0
  upstream.on("connection", (socket) => socket.on("close", () => closed++))
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve))
  t.after(() => upstream.close())
  const file = path.join(temp(t), "s")
  const outside = await startOutside({ file, routes: { "acct-openai": { url: `http://127.0.0.1:${upstream.address().port}`, kind: "chatgpt", key: async () => ({ token: "an-access-token", secrets: ["an-access-token"] }) } }, longestMs: 300 })
  t.after(() => outside.close())
  const started = Date.now()
  await new Promise((resolve) => {
    const request = http.request({ socketPath: file, method: "POST", path: "/m/acct-openai/responses" }, (answer) => {
      answer.resume()
      answer.on("close", resolve)
    })
    request.on("error", resolve)
    request.end("{}")
  })
  assert.ok(Date.now() - started < 3000, "it was cut off")
  await new Promise((resolve) => setTimeout(resolve, 200))
  assert.equal(closed, 1, "the upstream connection was closed too")
})

test("the sender: plain http is reached directly, never through a proxy the environment names", async (t) => {
  const seen = []
  const upstream = http.createServer((request, response) => (seen.push("direct"), response.end("{}")))
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve))
  t.after(() => upstream.close())
  const proxy = http.createServer((request, response) => (seen.push("proxy"), response.end("{}")))
  await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve))
  t.after(() => proxy.close())
  const file = path.join(temp(t), "s")
  const script = `
    import http from "node:http"
    import { startOutside } from ${JSON.stringify(new URL("../src/outside.js", import.meta.url).href)}
    const outside = await startOutside({ file: ${JSON.stringify(file)}, routes: { lab: { url: "http://127.0.0.1:${upstream.address().port}", key: "a-key" } } })
    await new Promise((resolve) => http.request({ socketPath: ${JSON.stringify(file)}, method: "POST", path: "/m/lab/chat/completions" }, (answer) => (answer.resume(), answer.on("end", resolve))).end("{}"))
    await outside.close()
  `
  // Run apart, so that NODE_USE_ENV_PROXY applies from its start; not spawnSync, which would stop these servers.
  const { spawn } = await import("node:child_process")
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], { env: { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("NODE_TEST"))), NODE_USE_ENV_PROXY: "1", HTTP_PROXY: `http://127.0.0.1:${proxy.address().port}`, NO_PROXY: "" }, stdio: ["ignore", "ignore", "pipe"], timeout: 20_000 })
  let stderr = ""
  child.stderr.on("data", (chunk) => (stderr += chunk))
  const status = await new Promise((resolve) => child.on("exit", resolve))
  assert.equal(status, 0, stderr)
  assert.deepEqual(seen, ["direct"])
})

test("the refresh counts only when OpenCode ends well and the refresher said ok; a folder it can't make is a failed refresh", async (t) => {
  const { refreshWithOpenCode } = await import("../src/plans.js")
  const dir = temp(t)
  const fake = (name, body) => {
    const file = path.join(dir, name)
    fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 })
    return file
  }
  const db = path.join(dir, "ghost.db")
  const run = (binary, more = {}) => refreshWithOpenCode({ binary, db, integration: "openai", credential: "c1", env: { HOME: dir, PATH: process.env.PATH }, ...more })
  assert.equal(await run(fake("good", 'printf ok > "$XDG_CONFIG_HOME/done"')), true)
  assert.equal(await run(fake("ok-then-fails", 'printf ok > "$XDG_CONFIG_HOME/done"; exit 1')), false)
  assert.equal(await run(fake("ok-then-killed", 'printf ok > "$XDG_CONFIG_HOME/done"; kill -9 $$')), false)
  assert.equal(await run(fake("silent", "exit 0")), false)
  assert.equal(await run(fake("hangs", 'printf ok > "$XDG_CONFIG_HOME/done"; sleep 30'), { timeoutMs: 300 }), false)
  assert.equal(await run(fake("good2", 'printf ok > "$XDG_CONFIG_HOME/done"'), { under: path.join(dir, "missing") }), false)
  assert.equal(await run(path.join(dir, "no-such-program")), false)
  assert.deepEqual(fs.readdirSync(dir).filter((name) => name.startsWith(".refresh-")), [], "no refresh folder is left behind")
})

test("the sender: the limit counts from the start, the wait for a plan's token included", async (t) => {
  let connections = 0
  const upstream = http.createServer((request, response) => response.end("{}"))
  upstream.on("connection", () => connections++)
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve))
  t.after(() => upstream.close())
  const file = path.join(temp(t), "s")
  let release
  const stuck = new Promise((resolve) => (release = resolve))
  t.after(() => release())
  const outside = await startOutside({ file, routes: { "acct-openai": { url: `http://127.0.0.1:${upstream.address().port}`, kind: "chatgpt", key: async () => (await stuck, { token: "t", secrets: ["t"] }) } }, longestMs: 300 })
  t.after(() => outside.close())
  const started = Date.now()
  await new Promise((resolve) => {
    const request = http.request({ socketPath: file, method: "POST", path: "/m/acct-openai/responses" }, (answer) => (answer.resume(), answer.on("close", resolve)))
    request.on("error", resolve)
    request.end("{}")
  })
  assert.ok(Date.now() - started < 3000, "the box's request was closed at the limit")
  release()
  await new Promise((resolve) => setTimeout(resolve, 200))
  assert.equal(connections, 0, "and nothing went out once the token came")
})

test("no Claude sign-in folder is in, or holds, anything the box gets", (t) => {
  const dir = temp(t)
  for (const sub of ["ghost/packages", "ghost/packages/claude-sign-in", "elsewhere/.claude-sandbox", "usr-like/share"]) fs.mkdirSync(path.join(dir, sub), { recursive: true })
  const given = [path.join(dir, "ghost/packages"), path.join(dir, "usr-like")]
  assert.equal(signInExposed([path.join(dir, "elsewhere/.claude-sandbox")], given), null)
  assert.equal(signInExposed([path.join(dir, "ghost/packages/claude-sign-in")], given), fs.realpathSync(path.join(dir, "ghost/packages/claude-sign-in")), "in a folder the box gets")
  assert.equal(signInExposed([path.join(dir, "usr-like")], given), fs.realpathSync(path.join(dir, "usr-like")), "is one")
  fs.symlinkSync(path.join(dir, "ghost/packages/claude-sign-in"), path.join(dir, "alias"))
  assert.ok(signInExposed([path.join(dir, "alias")], given), "by another name")
  assert.equal(signInExposed([path.join(dir, "elsewhere/.claude-sandbox")], ["/"]), null, "the root alone holds everything and counts for nothing")
})

test("what every box gets from the computer is one list, /etc's pieces included, and a sign-in in it is found", { skip: process.platform !== "linux" && "Linux only" }, () => {
  const mounts = automaticMounts()
  assert.ok(mounts.includes(fs.realpathSync("/usr")))
  const etc = ["/etc/ssl", "/etc/ca-certificates", "/etc/pki"].find((one) => fs.existsSync(one))
  if (etc) {
    assert.ok(mounts.includes(fs.realpathSync(etc)))
    assert.equal(signInExposed([etc], mounts), fs.realpathSync(etc))
  }
})
