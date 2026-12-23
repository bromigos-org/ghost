// ghost's start screen from OpenCode's first frame: ghost hands OpenCode TUI settings that load ghost's TUI plugin in
// its first pass and switch off OpenCode's own home footer (its version, "2.4.5"), and keeps the TUI plugins you list
// yourself (packages/brand/src/tui-settings.js says what OpenCode 2.4.5 does with them). The OpenCode here is a
// stand-in that writes down what it was handed; the real one is checked in a terminal (docs/reference.md).
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, it } from "node:test"
import { tempDir } from "./temp.js"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const GHOST = path.join(ROOT, "bin", "ghost.mjs")
const ADAPTER = path.join(ROOT, "adapters", "opencode")
const SYNC = { timeout: 60_000, killSignal: "SIGKILL", encoding: "utf8" }

function machine(extra = {}) {
  const dir = tempDir("ghost-start-")
  const bin = path.join(dir, "opencode")
  const seen = path.join(dir, "seen.json")
  fs.writeFileSync(bin, `#!/bin/sh\nprintf '%s' "\${OPENCODE_CLI_CONFIG_CONTENT-unset}" > '${seen}'\n`, { mode: 0o755 })
  const env = { PATH: process.env.PATH, HOME: dir, GHOST_OPENCODE: bin, GHOST_MIRROR: "off", GHOST_GATEWAY_URL: "http://127.0.0.1:9/v1", GHOST_GATEWAY_KEY: "none", ...extra }
  for (const name of ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME", "XDG_RUNTIME_DIR"]) env[name] = path.join(dir, name.toLowerCase())
  fs.mkdirSync(env.XDG_RUNTIME_DIR, { recursive: true, mode: 0o700 })
  const cli = path.join(env.XDG_DATA_HOME, "ghost-shift", "config", "opencode", "cli.json")
  const run = (args = []) => {
    const result = spawnSync(process.execPath, [GHOST, ...args], { ...SYNC, cwd: dir, env })
    return { ...result, seen: fs.existsSync(seen) ? fs.readFileSync(seen, "utf8") : null }
  }
  return { cli, run }
}

describe("ghost's start screen from the first frame", () => {
  it("hands OpenCode its TUI plugin and switches OpenCode's own home footer off", () => {
    const { run } = machine()
    const result = run()
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.seen), { plugins: ["-opencode.home.footer", ADAPTER] })
  })

  it("keeps the TUI plugins you list in OpenCode's settings, and your own settings in the environment", () => {
    const { cli, run } = machine({ OPENCODE_CLI_CONFIG_CONTENT: JSON.stringify({ mouse: false }) })
    fs.mkdirSync(path.dirname(cli), { recursive: true })
    fs.writeFileSync(cli, JSON.stringify({ theme: { name: "nord" }, plugins: ["my-tui-plugin"] }))
    const result = run()
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.seen), { mouse: false, plugins: ["my-tui-plugin", "-opencode.home.footer", ADAPTER] })
    // The file itself is yours, and is not changed.
    assert.deepEqual(JSON.parse(fs.readFileSync(cli, "utf8")), { theme: { name: "nord" }, plugins: ["my-tui-plugin"] })
  })

  it("hands nothing over when your settings can't be read whole, so none of yours is lost", () => {
    const { cli, run } = machine({ OPENCODE_CLI_CONFIG_CONTENT: "{ // mine\n}" })
    fs.mkdirSync(path.dirname(cli), { recursive: true })
    const result = run()
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.seen, "{ // mine\n}")
  })

  it("leaves OpenCode's version under ghost --version", () => {
    const { run } = machine()
    assert.match(run(["--version"]).stdout, /^ghost \d+\.\d+\.\d+ \(OpenCode 2\.4\.5 pinned\)$/m)
  })
})
