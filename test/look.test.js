// ghost's look in the OpenCode it runs: the ghost theme is there and chosen, unless you chose another, and
// `ghost banner` draws the ghost with no colour when there is no terminal.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, it } from "node:test"
import { tempDir } from "./temp.js"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const GHOST = path.join(ROOT, "bin", "ghost.mjs")
const SYNC = { timeout: 60_000, killSignal: "SIGKILL", encoding: "utf8" }

function machine() {
  const dir = tempDir("ghost-look-")
  const bin = path.join(dir, "opencode")
  fs.writeFileSync(bin, "#!/bin/sh\nexit 0\n", { mode: 0o755 })
  const env = { PATH: process.env.PATH, HOME: dir, GHOST_OPENCODE: bin, GHOST_MIRROR: "off", GHOST_GATEWAY_URL: "http://127.0.0.1:9/v1", GHOST_GATEWAY_KEY: "none" }
  for (const name of ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME", "XDG_RUNTIME_DIR"]) env[name] = path.join(dir, name.toLowerCase())
  fs.mkdirSync(env.XDG_RUNTIME_DIR, { recursive: true, mode: 0o700 })
  const opencode = path.join(env.XDG_DATA_HOME, "ghost-shift", "config", "opencode")
  const run = (args = []) => spawnSync(process.execPath, [GHOST, ...args], { ...SYNC, cwd: dir, env })
  return { opencode, run }
}

describe("ghost's look", () => {
  it("puts the ghost theme in OpenCode's config folder and chooses it", () => {
    const { opencode, run } = machine()
    assert.equal(run().status, 0)
    const theme = JSON.parse(fs.readFileSync(path.join(opencode, "themes", "ghost.json"), "utf8"))
    assert.equal(theme.theme.background.dark, "canvas")
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(opencode, "cli.json"), "utf8")).theme, { name: "ghost" })
  })

  it("keeps a theme you chose yourself, and the rest of your TUI settings", () => {
    const { opencode, run } = machine()
    fs.mkdirSync(opencode, { recursive: true })
    fs.writeFileSync(path.join(opencode, "cli.json"), JSON.stringify({ theme: { name: "nord", mode: "light" }, scroll: { speed: 2 } }))
    assert.equal(run().status, 0)
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(opencode, "cli.json"), "utf8")), { theme: { name: "nord", mode: "light" }, scroll: { speed: 2 } })
  })

  it("ghost banner draws the ghost, plain when not on a terminal", () => {
    const { run } = machine()
    const result = run(["banner"])
    assert.equal(result.status, 0)
    assert.match(result.stdout, /a Ghost Shift crew for your terminal/)
    assert.doesNotMatch(result.stdout, /\x1b\[/)
  })
})
