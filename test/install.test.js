// install.sh, with stand-ins for node, npm and ghost on PATH: what it checks, runs and says.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, it } from "node:test"

// Every synchronous child gets a time limit: a blocked spawnSync stops the test runner's own timeout too.
const SYNC = { timeout: 60_000, killSignal: "SIGKILL" }

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "install.sh")

// A home with a bin of stand-ins. `node` reports `nodeVersion` (none: no node); `npm view` succeeds only
// when `published`; `npm install` makes $prefix/bin/ghost, which logs its arguments. `curl` serves a
// release: the package, and its sha256 (or a wrong one when `badSum`).
const PACKAGE = "a packed ghost"
const SUM = crypto.createHash("sha256").update(PACKAGE).digest("hex")
function sandbox({ nodeVersion = "24.1.0", npm = true, published = true, badSum = false } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-install-"))
  const bin = path.join(home, "stub-bin")
  fs.mkdirSync(bin)
  const log = path.join(home, "calls.log")
  const write = (name, body) => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  if (nodeVersion) write("node", `echo "${nodeVersion}"`)
  if (npm)
    write(
      "npm",
      `echo "npm $*" >> "${log}"
prefix=""; prev=""
for a in "$@"; do [ "$prev" = "--prefix" ] && prefix="$a"; prev="$a"; done
case "$1" in
  view) ${published ? 'echo "0.1.0"' : "exit 1"} ;;
  install)
    mkdir -p "$prefix/bin"
    printf '#!/bin/sh\\necho "ghost $*" >> "${log}"\\n' > "$prefix/bin/ghost"
    chmod +x "$prefix/bin/ghost" ;;
  uninstall) rm -f "$prefix/bin/ghost" ;;
esac`,
    )
  write(
    "curl",
    `out=""; prev=""; for a in "$@"; do [ "$prev" = "-o" ] && out="$a"; prev="$a"; done
echo "curl $a" >> "${log}"
case "$a" in
  *.sha256) printf '%s  bromigos-ghost.tgz\\n' "${badSum ? "0".repeat(64) : SUM}" > "$out" ;;
  *) printf '%s' "${PACKAGE}" > "$out" ;;
esac`,
  )
  // The few system tools the script uses, and nothing else, so the stand-ins are what it finds.
  for (const tool of ["uname", "mkdir", "sed", "cat", "rm", "chmod", "printf", "mktemp", "sha256sum", "shasum"]) {
    const real = ["/usr/bin", "/bin"].map((dir) => path.join(dir, tool)).find((file) => fs.existsSync(file))
    if (real) fs.symlinkSync(real, path.join(bin, tool))
  }
  const env = { HOME: home, PATH: bin }
  const run = (...args) => {
    const result = spawnSync("/bin/sh", [SCRIPT, ...args], { env, encoding: "utf8", ...SYNC })
    const calls = fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n") : []
    return { ...result, calls }
  }
  return { home, env, run }
}

describe("install.sh", () => {
  it("installs the registry's package under ~/.local, fetches OpenCode and says what to do next", () => {
    const { home, run } = sandbox()
    const result = run()
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(result.calls, [
      "npm view @bromigos/ghost@latest version",
      `npm install --global --prefix ${home}/.local --no-audit --no-fund --loglevel=error @bromigos/ghost@latest`,
      "ghost host pin",
    ])
    assert.match(result.stdout, /ghost is installed: ~\/\.local\/bin\/ghost$/m, "home shown as ~")
    assert.match(result.stdout, new RegExp(`export PATH="${home}/\\.local/bin:\\$PATH"`), "the PATH line keeps the real folder")
    assert.match(result.stdout, /is not on your PATH yet/)
    assert.match(result.stdout, /export PATH="[^"]*\/\.local\/bin:\$PATH"/)
    assert.match(result.stdout, /ghost setup --gateway http:\/\/127\.0\.0\.1:11434\/v1 --no-key/)
  })

  it("installs from the GitHub release, checked against its sha256, when the registry doesn't have the package", () => {
    const { run } = sandbox({ published: false })
    const latest = run()
    assert.equal(latest.status, 0, latest.stderr)
    const release = "https://github.com/bromigos-org/ghost/releases"
    assert.deepEqual(latest.calls.slice(1, 3), [
      `curl ${release}/latest/download/bromigos-ghost.tgz`,
      `curl ${release}/latest/download/bromigos-ghost.tgz.sha256`,
    ])
    const install = latest.calls[3]
    assert.match(install, /^npm install .* \/\S+\/bromigos-ghost\.tgz$/)
    assert.ok(!fs.existsSync(install.split(" ").at(-1)), "the download is removed after installing")
    assert.match(latest.stderr, /npm registry doesn't have @bromigos\/ghost yet/)
    const pinned = sandbox({ published: false }).run("--version", "v0.2.0")
    assert.equal(pinned.status, 0, pinned.stderr)
    assert.equal(pinned.calls[1], `curl ${release}/download/v0.2.0/bromigos-ghost.tgz`)
  })

  it("installs nothing when the release's package doesn't match its sha256", () => {
    const result = sandbox({ published: false, badSum: true }).run()
    assert.equal(result.status, 1, result.stdout)
    assert.match(result.stderr, /does not match the release's sha256; nothing was installed/)
    assert.ok(!result.calls.some((call) => call.startsWith("npm install")))
  })

  it("installs the version asked for, into GHOST_PREFIX", () => {
    const { home, env } = sandbox()
    env.GHOST_PREFIX = path.join(home, "tools")
    const result = spawnSync("/bin/sh", [SCRIPT, "--version=0.1.0"], { env, encoding: "utf8", ...SYNC })
    assert.equal(result.status, 0, result.stderr)
    assert.match(fs.readFileSync(path.join(home, "calls.log"), "utf8"), new RegExp(`--prefix ${home}/tools .* @bromigos/ghost@0\\.1\\.0`))
  })

  it("says nothing about PATH when the folder is on it already", () => {
    const { home, env } = sandbox()
    env.PATH = `${env.PATH}:${home}/.local/bin`
    const result = spawnSync("/bin/sh", [SCRIPT], { env, encoding: "utf8", ...SYNC })
    assert.equal(result.status, 0, result.stderr)
    assert.doesNotMatch(result.stdout, /not on your PATH/)
  })

  it("stops, installing nothing, without Node 22 or newer or without npm, and says how to get them", () => {
    for (const [options, words] of [
      [{ nodeVersion: null }, /Node\.js is not installed/],
      [{ nodeVersion: "20.11.1" }, /Node\.js 20\.11\.1 is too old/],
      [{ npm: false }, /npm is not installed/],
    ]) {
      const result = sandbox(options).run()
      assert.equal(result.status, 1, `${JSON.stringify(options)}: ${result.stdout}`)
      assert.match(result.stderr, words)
      assert.match(result.stderr, /ghost needs Node\.js 22 or newer, with npm/)
      assert.ok(!result.calls.some((call) => call.startsWith("npm install")))
    }
  })

  it("never uses sudo itself", () => {
    const text = fs.readFileSync(SCRIPT, "utf8")
    const code = text.split("\n").filter((line) => !line.trim().startsWith("#") && !/^\s*say /.test(line))
    assert.ok(!code.some((line) => /\bsudo\b/.test(line)), "sudo appears only in advice printed to the user")
  })

  it("--uninstall removes the package and says where the settings stay", () => {
    const { home, run } = sandbox()
    run()
    assert.ok(fs.existsSync(path.join(home, ".local", "bin", "ghost")))
    const result = run("--uninstall")
    assert.equal(result.status, 0, result.stderr)
    assert.ok(!fs.existsSync(path.join(home, ".local", "bin", "ghost")), "removed from the prefix, and nowhere else")
    assert.equal(result.calls.at(-1), `npm uninstall --global --prefix ${home}/.local --loglevel=error @bromigos/ghost`)
    assert.match(result.stdout, /ghost is removed/)
    assert.match(result.stdout, /\.config\/ghost-shift +settings/)
  })

  it("refuses an unknown option", () => {
    const result = sandbox().run("--frobnicate")
    assert.equal(result.status, 1)
    assert.match(result.stderr, /unknown option --frobnicate/)
  })
})
