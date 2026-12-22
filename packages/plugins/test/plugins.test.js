import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { PluginError, readPlugin } from "../src/index.js"
import { tempDir } from "../../../test/temp.js"

const here = path.dirname(fileURLToPath(import.meta.url))
const fixture = path.join(here, "fixtures", "agent-plugin-1.0")

// Every file under `dir` with its size, mode and modified time, so a write anywhere shows.
function snapshot(dir) {
  const seen = {}
  const walk = (at) => {
    for (const entry of fs.readdirSync(at, { withFileTypes: true })) {
      const full = path.join(at, entry.name)
      const stat = fs.lstatSync(full)
      seen[path.relative(dir, full)] = `${entry.isDirectory() ? "d" : "f"} ${stat.size} ${stat.mode} ${stat.mtimeMs}`
      if (entry.isDirectory()) walk(full)
    }
  }
  walk(dir)
  return seen
}

test("readPlugin reads the Agent Plugins 1.0 fixture's name and version, and changes nothing", () => {
  const home = tempDir("ghost-plugins-home-")
  fs.mkdirSync(path.join(home, ".config", "ghost"), { recursive: true })
  const saved = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME }
  process.env.HOME = home
  process.env.XDG_CONFIG_HOME = path.join(home, ".config")
  const homeBefore = snapshot(home)
  const fixtureBefore = snapshot(fixture)
  let plugin
  try {
    plugin = readPlugin(fixture)
  } finally {
    for (const [key, value] of Object.entries(saved)) value === undefined ? delete process.env[key] : (process.env[key] = value)
  }
  assert.equal(plugin.name, "example-plugin")
  assert.equal(plugin.version, "1.0.0")
  assert.equal(plugin.root, fixture)
  assert.equal(plugin.file, path.join(fixture, "plugin.json"))
  assert.deepEqual(snapshot(home), homeBefore, "no configuration was written")
  assert.deepEqual(snapshot(fixture), fixtureBefore, "the plugin's own folder is unchanged")
})

test("the reader can start nothing: it imports no process, network or write API", () => {
  const source = fs.readFileSync(path.join(here, "..", "src", "index.js"), "utf8")
  const imports = [...source.matchAll(/^import .* from "([^"]+)"/gm)].map((match) => match[1]).sort()
  assert.deepEqual(imports, ["node:fs", "node:path"])
  assert.doesNotMatch(source, /\b(writeFile|appendFile|mkdir|rmSync|unlink|rename|copyFile|spawn|exec|fork)\w*\s*\(/)
})

test("readPlugin refuses a manifest it cannot trust, saying which file and why", () => {
  const top = tempDir("ghost-plugins-bad-")
  const plugin = (name, text) => {
    const dir = path.join(top, name)
    fs.mkdirSync(dir)
    if (text !== undefined) fs.writeFileSync(path.join(dir, "plugin.json"), text)
    return dir
  }
  const cases = [
    [plugin("missing"), /no plugin\.json here/],
    [plugin("not-json", "{ name: x"), /is not JSON/],
    [plugin("array", "[]"), /must hold a JSON object/],
    [plugin("no-name", JSON.stringify({ version: "1.0.0" })), /needs a `name`/],
    [plugin("bad-name", JSON.stringify({ name: "Bad_Name", version: "1.0.0" })), /`name` "Bad_Name"/],
    [plugin("no-version", JSON.stringify({ name: "ok" })), /needs a `version`/],
    [plugin("bad-version", JSON.stringify({ name: "ok", version: "1.0" })), /`version` "1.0" is not a semantic version/],
    [plugin("bad-description", JSON.stringify({ name: "ok", version: "1.0.0", description: 3 })), /`description` must be text/],
  ]
  for (const [dir, reason] of cases) {
    assert.throws(() => readPlugin(dir), (error) => error instanceof PluginError && error.file === path.join(dir, "plugin.json") && reason.test(error.message), dir)
  }
})
