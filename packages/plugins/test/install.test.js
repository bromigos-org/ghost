// `ghost install <folder>` as a user runs it: the real bin/ghost.mjs, in a throwaway home.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"
import { tempDir } from "../../../test/temp.js"

const SYNC = { timeout: 60_000, killSignal: "SIGKILL", encoding: "utf8" }
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..")
const GHOST = path.join(ROOT, "bin", "ghost.mjs")

// A clean home: nothing on PATH, XDG folders of its own.
function clean() {
  const home = tempDir("ghost-install-")
  fs.mkdirSync(path.join(home, "empty-bin"))
  const env = { PATH: path.join(home, "empty-bin"), HOME: home }
  for (const name of ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME"]) env[name] = path.join(home, name.toLowerCase())
  return {
    home,
    env,
    configFile: path.join(env.XDG_CONFIG_HOME, "ghost-shift", "ghost.json"),
    plugins: path.join(env.XDG_DATA_HOME, "ghost-shift", "plugins"),
    data: path.join(env.XDG_DATA_HOME, "ghost-shift", "plugin-data"),
  }
}

const ghost = (args, env, cwd = env.HOME) => spawnSync(process.execPath, [GHOST, ...args], { ...SYNC, env, cwd })

// An Agent Plugin as its authors lay it out (agent-plugins.org): plugin.json, skills/<name>/SKILL.md, mcp.json
// and the plugin's own program. `extra` changes the folder after it is written.
function makePlugin(top, { name = "demo-plugin", version = "1.2.0", mcp, skill, extra } = {}) {
  const dir = path.join(top, `${name}-src`)
  fs.mkdirSync(path.join(dir, "skills", "summarize"), { recursive: true })
  fs.mkdirSync(path.join(dir, "bin"))
  fs.writeFileSync(path.join(dir, "plugin.json"), JSON.stringify({ name, version, description: "A plugin for the install tests." }))
  fs.writeFileSync(path.join(dir, "skills", "summarize", "SKILL.md"), skill ?? "---\nname: summarize\ndescription: Sums up a long text in five lines.\n---\nRead it, then write five lines.\n")
  fs.writeFileSync(path.join(dir, "bin", "validator"), "#!/bin/sh\nexit 0\n", { mode: 0o755 })
  const servers = mcp ?? {
    validator: { type: "stdio", command: "./bin/validator", args: ["--data", "${PLUGIN_DATA}"], env: { TOKEN: "${VALIDATOR_TOKEN}" } },
    docs: { type: "http", url: "https://mcp.example.com/mcp" },
  }
  if (servers !== null) fs.writeFileSync(path.join(dir, "mcp.json"), JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json", mcpServers: servers }))
  extra?.(dir)
  return dir
}

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"))

describe("ghost install", () => {
  it("installs a plugin: its files copied, its MCP servers in ghost.json, its skills in every session", () => {
    const box = clean()
    const source = makePlugin(box.home)
    const result = ghost(["install", source], box.env)
    assert.equal(result.status, 0, result.stderr)
    const target = path.join(box.plugins, "demo-plugin")
    const data = path.join(box.data, "demo-plugin")
    assert.match(result.stdout, new RegExp(`installed demo-plugin 1\\.2\\.0 in ${target.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`))
    assert.match(result.stdout, /skills: summarize/)

    // The files are ghost's own copy, the plugin's program still runnable; the source may go.
    assert.equal(readJson(path.join(target, "plugin.json")).name, "demo-plugin")
    assert.ok(fs.existsSync(path.join(target, "skills", "summarize", "SKILL.md")))
    assert.equal(fs.statSync(path.join(target, "bin", "validator")).mode & 0o111, 0o111)
    assert.ok(fs.statSync(data).isDirectory(), "the plugin's data folder is made")
    fs.rmSync(source, { recursive: true })

    // The servers, in OpenCode's shape, pointing at the installed copy; the secret stays an {env:} reference.
    assert.deepEqual(readJson(box.configFile).mcp.servers, {
      validator: { type: "local", command: [path.join(target, "bin", "validator"), "--data", data], environment: { TOKEN: "{env:VALIDATOR_TOKEN}" }, plugin: "demo-plugin" },
      docs: { type: "remote", url: "https://mcp.example.com/mcp", plugin: "demo-plugin" },
    })

    // What a session gets: the skills folder and the servers, and ghost's own "plugin" key never reaches OpenCode.
    const settings = JSON.parse(ghost(["config"], box.env).stdout)
    assert.ok(settings.skills.includes(path.join(target, "skills")), JSON.stringify(settings.skills))
    assert.deepEqual(settings.mcp.servers.validator, { type: "local", command: [path.join(target, "bin", "validator"), "--data", data], environment: { TOKEN: "{env:VALIDATOR_TOKEN}" } })
    assert.deepEqual(settings.mcp.servers.docs, { type: "remote", url: "https://mcp.example.com/mcp" })
    const context = JSON.parse(ghost(["context", "--json"], box.env).stdout)
    const skill = context.skills.find((row) => row.name === "summarize")
    assert.equal(skill?.from, "plugin")
    assert.equal(skill.path, path.join(target, "skills", "summarize", "SKILL.md"))
    assert.match(ghost(["mcp", "list"], box.env).stdout, /validator\tlocal\t.*\(from plugin demo-plugin\)/)
  })

  it("installs again only with --force, replacing the plugin's own servers and leaving yours alone", () => {
    const box = clean()
    assert.equal(ghost(["mcp", "add", "mine", "--url", "https://mine.example.com/mcp"], box.env).status, 0)
    assert.equal(ghost(["install", makePlugin(box.home)], box.env).status, 0)
    const newer = makePlugin(path.join(box.home, "newer"), { version: "2.0.0", mcp: { checker: { command: "npx", args: ["-y", "checker"] } } })

    const again = ghost(["install", newer], box.env)
    assert.equal(again.status, 1)
    assert.match(again.stderr, /demo-plugin 1\.2\.0 is installed already .*--force replaces it/)
    assert.equal(readJson(path.join(box.plugins, "demo-plugin", "plugin.json")).version, "1.2.0")

    const forced = ghost(["install", newer, "--force"], box.env)
    assert.equal(forced.status, 0, forced.stderr)
    assert.match(forced.stdout, /replaced demo-plugin 1\.2\.0 with demo-plugin 2\.0\.0/)
    assert.equal(readJson(path.join(box.plugins, "demo-plugin", "plugin.json")).version, "2.0.0")
    const servers = readJson(box.configFile).mcp.servers
    assert.deepEqual(Object.keys(servers).sort(), ["checker", "mine"])
    assert.deepEqual(servers.checker, { type: "local", command: ["npx", "-y", "checker"], plugin: "demo-plugin" })
    assert.deepEqual(servers.mine, { type: "remote", url: "https://mine.example.com/mcp" })
  })

  it("refuses a plugin it cannot trust, and writes nothing", () => {
    const cases = [
      ["a bad manifest", (top) => makePlugin(top, { extra: (dir) => fs.writeFileSync(path.join(dir, "plugin.json"), JSON.stringify({ name: "Bad_Name", version: "1.0.0" })) }), /`name` "Bad_Name"/],
      ["no manifest", (top) => makePlugin(top, { extra: (dir) => fs.rmSync(path.join(dir, "plugin.json")) }), /no plugin\.json here/],
      ["mcp.json not JSON", (top) => makePlugin(top, { extra: (dir) => fs.writeFileSync(path.join(dir, "mcp.json"), "{ mcpServers: ") }), /mcp\.json: is not JSON/],
      ["an unknown transport", (top) => makePlugin(top, { mcp: { odd: { type: "websocket", url: "wss://x.example.com" } } }), /mcpServers\.odd: "type" is "stdio"/],
      ["a command leaving the plugin", (top) => makePlugin(top, { mcp: { out: { type: "stdio", command: "../../bin/sh" } } }), /leaves the plugin's folder/],
      ["a variable ghost cannot fill", (top) => makePlugin(top, { mcp: { v: { type: "stdio", command: "npx", args: ["${HOME:-/tmp}"] } } }), /is not a variable ghost can fill/],
      ["a skill that breaks the specification", (top) => makePlugin(top, { skill: "---\nname: other-name\ndescription: x\n---\n" }), /is not its folder's name "summarize".*--force/],
      ["a link inside the plugin", (top) => makePlugin(top, { extra: (dir) => fs.symlinkSync("/etc/passwd", path.join(dir, "bin", "passwd")) }), /is a link/],
      ["a server name of yours", (top) => makePlugin(top, { mcp: { mine: { type: "stdio", command: "npx" } } }), /an MCP server named mine is in ghost\.json already \(one you added\)/],
    ]
    for (const [what, make, reason] of cases) {
      const box = clean()
      assert.equal(ghost(["mcp", "add", "mine", "--url", "https://mine.example.com/mcp"], box.env).status, 0)
      const before = fs.readFileSync(box.configFile, "utf8")
      const result = ghost(["install", make(box.home)], box.env)
      assert.equal(result.status, 1, `${what}: ${result.stdout}${result.stderr}`)
      assert.match(result.stderr, reason, what)
      assert.equal(fs.readFileSync(box.configFile, "utf8"), before, `${what}: ghost.json unchanged`)
      assert.deepEqual(fs.existsSync(box.plugins) ? fs.readdirSync(box.plugins) : [], [], `${what}: nothing installed`)
    }
  })

  it("refuses a missing folder or a wrong option with its usage", () => {
    const box = clean()
    const missing = ghost(["install", path.join(box.home, "nowhere")], box.env)
    assert.equal(missing.status, 1)
    assert.match(missing.stderr, /is not a folder/)
    const usage = ghost(["install"], box.env)
    assert.equal(usage.status, 2)
    assert.match(usage.stderr, /usage: ghost install <plugin folder> \[--force\]/)
    assert.match(ghost(["install", "x", "--yes"], box.env).stderr, /unknown option --yes/)
    assert.equal(fs.existsSync(box.configFile), false)
  })
})
