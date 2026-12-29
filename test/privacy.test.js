// The privacy scan (scripts/privacy-scan.mjs): what it refuses and what it lets through.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import { scan, scanText } from "../scripts/privacy-scan.mjs"
import { tempDir } from "./temp.js"

// The examples are put together at run time, so this file itself holds none of them.
const j = (sep, ...parts) => parts.join(sep)
const what = (line) => scanText("f", line).map((f) => f.what)

describe("the privacy scan", () => {
  it("refuses private addresses, hosts, Vault, local paths, e-mail, tracker keys and credentials", () => {
    assert.deepEqual(what(`ssh ${j(".", 192, 168, 1, 20)}`), ["a private network address"])
    assert.deepEqual(what(`https://${j(".", "gateway", "office", "lan")}/v1`), ["a host of a private network"])
    for (const host of ["net", "models.ts", "sessions.ts"]) assert.deepEqual(what(`https://${j(".", host, "bromigos", "org")}/v1`), ["a Bromigos host other than the site and the account service"], host)
    assert.deepEqual(what(`read ${j("/", "secret", "data", "app")}`), ["a Vault path"])
    assert.deepEqual(what(`then ${j(" ", "vault", "kv", "get")} it`), ["a Vault command"])
    assert.deepEqual(what(`cd /${j("/", "home", "alice", "work")}/`), ["a local path"])
    assert.deepEqual(what(`mail ${j("@", "alice", "corp.com")}`), ["a person's e-mail address"])
    assert.deepEqual(what(`as ${j("-", "BROMI", 1234)} said`), ["an internal tracker key"])
    const secret = scanText("f", `key ghp_${"a".repeat(36)}`)
    assert.equal(secret[0].what, "a token-like string (GitHub)")
    assert.equal(secret[0].match, "", "a credential is never printed")
  })

  it("looks when it is started through a link too", () => {
    const dir = tempDir("privacy-link-")
    fs.symlinkSync(path.join(import.meta.dirname, "..", "scripts"), path.join(dir, "scripts"))
    fs.mkdirSync(path.join(dir, "repo"))
    spawnSync("git", ["-C", path.join(dir, "repo"), "init", "-q"])
    const said = spawnSync(process.execPath, [path.join(dir, "scripts", "privacy-scan.mjs"), path.join(dir, "repo")], { encoding: "utf8" })
    assert.deepEqual([said.status, said.stdout], [0, "privacy scan: clean\n"], said.stderr)
  })

  it("reads a commit's message, and never calls one clean that it could not read", () => {
    const dir = tempDir("ghost-message-")
    const git = (...args) => assert.equal(spawnSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args]).status, 0)
    const message = (rev) => spawnSync(process.execPath, [path.join(import.meta.dirname, "..", "scripts", "privacy-scan.mjs"), "--message", rev], { cwd: dir, encoding: "utf8" })
    git("init", "-q")
    git("commit", "-q", "--allow-empty", "-m", "A plain title", "-m", `Lab-PR: forge:ghost!100001\nReviewed-Head: ${"a1".repeat(20)}\nCloses #100002`)
    assert.deepEqual([message("HEAD").status, message("HEAD").stdout], [0, "privacy scan: clean\n"])
    git("commit", "-q", "--allow-empty", "-m", `Ask ${j(".", "models", "office", "lan")} first`)
    assert.equal(message("HEAD").status, 1)
    assert.match(message("HEAD").stdout, /^the commit's message:1: a host of a private network/)
    assert.equal(message("HEAD~1").status, 0)
    const none = message("no-such-commit")
    assert.notEqual(none.status, 0)
    assert.doesNotMatch(none.stdout, /clean/)
  })

  it("lets placeholders through", () => {
    for (const line of ["~/.local/bin/ghost", "/home/runner/work/x", "you@example.com", "http://127.0.0.1:11434/v1", "svc.cluster.local", "https://bromigos.org/ghost/install.sh", "https://auth.bromigos.org", "https://account.bromigos.org/device", "UTF-8 and SHA-256"])
      assert.deepEqual(what(line), [], line)
  })

  it("reports binary files outside docs/media", () => {
    const dir = tempDir("ghost-privacy-")
    fs.mkdirSync(path.join(dir, "docs", "media"), { recursive: true })
    fs.writeFileSync(path.join(dir, "docs", "media", "a.png"), Buffer.from([0x89, 0, 1]))
    fs.writeFileSync(path.join(dir, "blob.bin"), Buffer.from([0, 1, 2]))
    fs.writeFileSync(path.join(dir, "notes.md"), `see ${j(".", 10, 0, 0, 5)}\n`)
    assert.deepEqual(scan(dir).map((f) => `${f.file}:${f.what}`), ["blob.bin:a binary file outside docs/media", "notes.md:a private network address"])
  })
})
