// Two ghosts at once: starting a ghost with other settings never changes the settings of one already running.
// OpenCode reloads a running session when one of its settings files changes, so a shared file that the
// second ghost rewrote took the first one's models away mid-turn ("Model unavailable").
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

// A stand-in for OpenCode: records every settings file it was started with (the shared one in its config
// folder and OPENCODE_CONFIG's) and what each held at that moment.
const FAKE = `#!/usr/bin/env node
const fs = require("node:fs"), path = require("node:path")
const files = [path.join(process.env.XDG_CONFIG_HOME, "opencode", "opencode.json"), process.env.OPENCODE_CONFIG].filter(Boolean)
const seen = files.map((file) => ({ file, text: fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null }))
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify(seen) + "\\n")
`

function machine() {
  const dir = tempDir("ghost-two-")
  const bin = path.join(dir, "opencode")
  fs.writeFileSync(bin, FAKE, { mode: 0o755 })
  // The gateway does not answer, so each ghost lists the models its own ghost.json names.
  const env = { PATH: process.env.PATH, HOME: dir, GHOST_OPENCODE: bin, FAKE_LOG: path.join(dir, "log.jsonl"), GHOST_MIRROR: "off", GHOST_GATEWAY_URL: "http://127.0.0.1:9/v1", GHOST_GATEWAY_KEY: "none" }
  for (const name of ["XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME", "XDG_RUNTIME_DIR"]) env[name] = path.join(dir, name.toLowerCase())
  fs.mkdirSync(env.XDG_RUNTIME_DIR, { recursive: true, mode: 0o700 })
  // One person, two config folders: each with its own ghost.json, putting the Lead on another model.
  const configs = ["one", "two"].map((name) => {
    const home = path.join(dir, `config-${name}`)
    fs.mkdirSync(path.join(home, "ghost-shift"), { recursive: true })
    fs.writeFileSync(path.join(home, "ghost-shift", "ghost.json"), JSON.stringify({ models: { "chatgpt-main": `model-${name}` } }))
    return home
  })
  const start = (config) => {
    const result = spawnSync(process.execPath, [GHOST], { ...SYNC, cwd: dir, env: { ...env, XDG_CONFIG_HOME: config } })
    assert.equal(result.status, 0, result.stderr)
    return JSON.parse(fs.readFileSync(env.FAKE_LOG, "utf8").trim().split("\n").at(-1))
  }
  return { configs, start }
}

describe("two ghosts with different settings", () => {
  it("leaves every settings file the first ghost runs with as it was", () => {
    const { configs, start } = machine()
    const first = start(configs[0])
    assert.ok(first.some(({ text }) => text?.includes("model-one")), "the first ghost runs with its own models")
    const second = start(configs[1])
    assert.ok(second.some(({ text }) => text?.includes("model-two")), "the second ghost runs with its own models")
    for (const { file, text } of first) assert.equal(fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null, text, `${path.basename(file)} changed under the first ghost`)
  })

  it("shares one file between ghosts with the same settings", () => {
    const { configs, start } = machine()
    const a = start(configs[0])
    const b = start(configs[0])
    assert.deepEqual(a, b)
  })
})
