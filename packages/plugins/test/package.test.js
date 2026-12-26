// readPluginPackage: a whole Agent Plugin (plugin.json, skills/*/SKILL.md, mcp.json) read and checked in one call.
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { PluginError } from "../src/index.js"
import { MAX_FILES, readPluginPackage } from "../src/package.js"
import { tempDir } from "../../../test/temp.js"

const here = path.dirname(fileURLToPath(import.meta.url))
const valid = path.join(here, "fixtures", "agent-plugin-1.0")
const malformed = path.join(here, "fixtures", "agent-plugin-malformed")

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

test("the valid fixture: its plugin.json, its skill and its mcp.json's servers, and nothing written", () => {
  const before = snapshot(valid)
  const plugin = readPluginPackage(valid, { data: "/data/example-plugin" })

  assert.equal(plugin.name, "example-plugin")
  assert.equal(plugin.version, "1.0.0")
  assert.match(plugin.description, /one skill and two MCP servers/)
  assert.equal(plugin.root, valid)
  assert.equal(plugin.file, path.join(valid, "plugin.json"))
  assert.deepEqual(plugin.files.map((file) => file.name), ["bin/validator", "mcp.json", "plugin.json", "skills/summarize/SKILL.md"])

  assert.deepEqual(plugin.skills.map((skill) => skill.name), ["summarize"])
  assert.equal(plugin.skills[0].file, path.join(valid, "skills", "summarize", "SKILL.md"))
  assert.deepEqual(plugin.skills[0].problems.filter((p) => p.level === "error"), [], "the skill meets the Agent Skills specification")

  assert.equal(plugin.mcp.file, path.join(valid, "mcp.json"))
  assert.deepEqual(Object.keys(plugin.mcp.json.mcpServers), ["validator", "docs"])
  assert.deepEqual(plugin.mcp.servers, {
    validator: { type: "local", command: [path.join(valid, "bin", "validator"), "--data", "/data/example-plugin"], plugin: "example-plugin" },
    docs: { type: "remote", url: "https://mcp.example.com/mcp", plugin: "example-plugin" },
  })

  assert.deepEqual(snapshot(valid), before, "the plugin's own folder is unchanged")
})

test("the malformed fixture is refused with a PluginError naming mcp.json and the server", () => {
  assert.throws(
    () => readPluginPackage(malformed),
    (error) => {
      assert.ok(error instanceof PluginError, `a PluginError, not ${error?.name}`)
      assert.equal(error.file, path.join(malformed, "mcp.json"))
      assert.match(error.reason, /^mcpServers\.odd: "type" is "stdio" \(a command\), "http" or "sse" \(a URL\), not "websocket"$/)
      assert.equal(error.message, `${error.file}: ${error.reason}`)
      return true
    },
  )
})

test("a plugin with only its manifest has no skills and no mcp.json", () => {
  const dir = tempDir("ghost-package-bare-")
  fs.writeFileSync(path.join(dir, "plugin.json"), JSON.stringify({ name: "bare", version: "0.1.0" }))
  const plugin = readPluginPackage(dir)
  assert.deepEqual(plugin.skills, [])
  assert.equal(plugin.mcp, null)
  assert.deepEqual(plugin.warnings, [])
})

// A copy of the valid fixture with one thing changed, in a folder of its own. `change` gets the copy and a
// folder beside it, outside the plugin.
function broken(change) {
  const top = tempDir("ghost-package-bad-")
  const dir = path.join(top, "plugin")
  const outside = path.join(top, "outside")
  fs.mkdirSync(outside)
  fs.cpSync(valid, dir, { recursive: true })
  change(dir, outside)
  return dir
}

const write = (file, text) => fs.writeFileSync(file, text)

test("each part that cannot be used refuses the package, naming its file and why", () => {
  const cases = [
    ["a bad manifest", (dir) => write(path.join(dir, "plugin.json"), JSON.stringify({ name: "Bad_Name", version: "1.0.0" })), "plugin.json", /`name` "Bad_Name"/],
    ["no manifest", (dir) => fs.rmSync(path.join(dir, "plugin.json")), "plugin.json", /no plugin\.json here/],
    ["a skill named not as its folder", (dir) => write(path.join(dir, "skills", "summarize", "SKILL.md"), "---\nname: other\ndescription: x\n---\n"), "skills/summarize/SKILL.md", /the name "other" is not its folder's name "summarize"/],
    ["a skill with no frontmatter", (dir) => write(path.join(dir, "skills", "summarize", "SKILL.md"), "just text\n"), "skills/summarize/SKILL.md", /no frontmatter/],
    ["skills that is a file", (dir) => (fs.rmSync(path.join(dir, "skills"), { recursive: true }), write(path.join(dir, "skills"), "x")), "skills", /must be a folder of skills/],
    ["mcp.json not JSON", (dir) => write(path.join(dir, "mcp.json"), "{ mcpServers: "), "mcp.json", /^is not JSON/],
    ["mcp.json not an object", (dir) => write(path.join(dir, "mcp.json"), "[]"), "mcp.json", /^must hold a JSON object$/],
    ["mcp.json holding null", (dir) => write(path.join(dir, "mcp.json"), "null"), "mcp.json", /^must hold a JSON object$/],
    ["a command leaving the plugin", (dir) => write(path.join(dir, "mcp.json"), JSON.stringify({ mcpServers: { out: { type: "stdio", command: "../../bin/sh" } } })), "mcp.json", /mcpServers\.out\.command: "\.\.\/\.\.\/bin\/sh" leaves the plugin's folder/],
    ["a variable ghost cannot fill", (dir) => write(path.join(dir, "mcp.json"), JSON.stringify({ mcpServers: { v: { command: "npx", args: ["${HOME:-/tmp}"] } } })), "mcp.json", /is not a variable ghost can fill/],
  ]
  for (const [what, change, file, reason] of cases) {
    const dir = broken(change)
    assert.throws(
      () => readPluginPackage(dir),
      (error) => error instanceof PluginError && error.file === path.join(dir, ...file.split("/")) && reason.test(error.reason),
      what,
    )
  }
})

test("a link anywhere in the plugin refuses it before any file is read through it", () => {
  const cases = [
    // Each link's target, outside the plugin, is broken in its own way: had the reader followed the link and read
    // it, it would have failed with that file's own fault ("is not JSON") instead of "is a link".
    ["plugin.json a link", "plugin.json", (dir, outside) => {
      write(path.join(outside, "plugin.json"), "{ not json")
      fs.rmSync(path.join(dir, "plugin.json"))
      fs.symlinkSync(path.join(outside, "plugin.json"), path.join(dir, "plugin.json"))
    }],
    ["a skill's folder a link", "skills/summarize", (dir, outside) => {
      fs.renameSync(path.join(dir, "skills", "summarize"), path.join(outside, "summarize"))
      write(path.join(outside, "summarize", "SKILL.md"), "no frontmatter\n")
      fs.symlinkSync(path.join(outside, "summarize"), path.join(dir, "skills", "summarize"))
    }],
    ["mcp.json a link", "mcp.json", (dir, outside) => {
      write(path.join(outside, "mcp.json"), "{ not json")
      fs.rmSync(path.join(dir, "mcp.json"))
      fs.symlinkSync(path.join(outside, "mcp.json"), path.join(dir, "mcp.json"))
    }],
  ]
  for (const [what, file, change] of cases) {
    const dir = broken(change)
    assert.throws(
      () => readPluginPackage(dir),
      (error) => error instanceof PluginError && error.file === path.join(dir, ...file.split("/")) && /is a link/.test(error.reason),
      what,
    )
  }
})

test(`more than ${MAX_FILES} files refuses the plugin before its mcp.json is read`, () => {
  const dir = broken((at) => {
    // A broken mcp.json too: the count must refuse first.
    write(path.join(at, "mcp.json"), "{ mcpServers: ")
    fs.mkdirSync(path.join(at, "many"))
    for (let i = 0; i <= MAX_FILES; i++) write(path.join(at, "many", `f${i}`), "")
  })
  assert.throws(
    () => readPluginPackage(dir),
    (error) => error instanceof PluginError && error.file === dir && error.reason === `has more than ${MAX_FILES} files`,
  )
})

test("brokenSkills keeps a skill that breaks the specification, its errors in warnings", () => {
  const dir = broken((at) => write(path.join(at, "skills", "summarize", "SKILL.md"), "---\nname: other\ndescription: x\n---\n"))
  const plugin = readPluginPackage(dir, { brokenSkills: true })
  assert.deepEqual(plugin.skills.map((skill) => skill.name), ["summarize"])
  assert.ok(plugin.warnings.some((line) => /^skill summarize: the name "other" is not its folder's name/.test(line)), plugin.warnings.join("\n"))
})

test("a folder the walk skips (.git, .DS_Store) is never read as a skill, so a link inside it is never followed", () => {
  for (const skipped of [".git", ".DS_Store"]) {
    const dir = broken((at, outside) => {
      // Outside the plugin, a SKILL.md that breaks the specification: read through the link, it would refuse the
      // package (or, with brokenSkills, show up as a skill).
      write(path.join(outside, "SKILL.md"), "no frontmatter\n")
      fs.mkdirSync(path.join(at, "skills", skipped))
      fs.symlinkSync(path.join(outside, "SKILL.md"), path.join(at, "skills", skipped, "SKILL.md"))
    })
    assert.deepEqual(readPluginPackage(dir).skills.map((skill) => skill.name), ["summarize"], skipped)
    assert.deepEqual(readPluginPackage(dir, { brokenSkills: true }).skills.map((skill) => skill.name), ["summarize"], skipped)
  }
})
