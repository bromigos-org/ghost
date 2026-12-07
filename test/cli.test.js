// The `ghost` command as a user runs it: setup against a fake gateway, and the package npm builds.
import assert from "node:assert/strict"
import { execFileSync, spawn, spawnSync } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { after, before, describe, it } from "node:test"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const GHOST = path.join(ROOT, "bin", "ghost.mjs")
const KEY = "sk-cli-test-0123456789"

let server
let url
before(async () => {
  server = http.createServer((request, response) => {
    if (request.url !== "/v1/models") return response.writeHead(404).end()
    // `open`: a gateway that takes any key or none, as Ollama's does.
    if (!server.open && request.headers.authorization !== `Bearer ${KEY}`) return response.writeHead(401).end("{}")
    response.writeHead(200, { "content-type": "application/json" })
    response.end(JSON.stringify({ data: [{ id: "local" }, { id: "local-coder" }, { id: "chatgpt-main" }] }))
  })
  server.open = false
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  url = `http://127.0.0.1:${server.address().port}/v1`
})
after(() => server.close())

// A clean home: no gateway in the environment, no keyring, XDG folders of its own.
function clean() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-cli-"))
  // PATH has nothing on it, so no secret-tool: keys go to a file, never the keyring of whoever runs the tests.
  fs.mkdirSync(path.join(home, "empty-bin"))
  const env = { PATH: path.join(home, "empty-bin"), HOME: home }
  for (const name of ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME"]) env[name] = path.join(home, name.toLowerCase())
  return { home, env, config: path.join(env.XDG_CONFIG_HOME, "ghost-shift") }
}

// Asynchronous, so the fake gateway in this process can answer while ghost runs.
function run(args, env, input = "") {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [GHOST, ...args], { env, timeout: 30_000 })
    let stdout = ""
    let stderr = ""
    child.stdout.on("data", (chunk) => (stdout += chunk))
    child.stderr.on("data", (chunk) => (stderr += chunk))
    child.on("error", reject)
    child.on("close", (status) => resolve({ status, stdout, stderr }))
    child.stdin.end(input)
  })
}

describe("ghost setup", () => {
  it("connects a gateway once: checks the key, keeps it, and shows the jobs on live models", async () => {
    const { env, config } = clean()
    const result = await run(["setup", "--gateway", url, "--key-stdin"], env, `${KEY}\n`)
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /^gateway: .* answers with 3 models$/m)
    assert.match(result.stdout, /in ~\/xdg_config_home\/ghost-shift\/ghost\.json; the key in ~\/xdg_config_home\/ghost-shift\/gateway\.key \(only you can read it\)/)
    assert.match(result.stdout, /^gateway: 3 models answer$/m, "then the doctor, checked live")
    assert.match(result.stdout, /^@lead +chatgpt-main +gateway/m)
    assert.match(result.stdout, /^@scout +local +gateway/m)
    assert.ok(!result.stdout.includes(KEY) && !result.stderr.includes(KEY), "the key is never printed")
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(config, "ghost.json"), "utf8")), { gateway: { url, key: "file" } })
    assert.equal(fs.statSync(path.join(config, "gateway.key")).mode & 0o777, 0o600)

    // Later shells need nothing set: the doctor and OpenCode's settings use what setup kept.
    const doctor = await run(["doctor", "--models"], env)
    assert.match(doctor.stdout, /^gateway: 3 models answer$/m)
    const settings = await run(["config"], env)
    assert.equal(settings.status, 0, settings.stderr)
    assert.equal(JSON.parse(settings.stdout).providers.lab.settings.apiKey, "{env:GHOST_GATEWAY_KEY}")
    assert.equal(JSON.parse(settings.stdout).providers.lab.settings.baseURL, url)
    assert.ok(!settings.stdout.includes(KEY), "never in OpenCode's settings")
  })

  it("keeps nothing when the gateway refuses the key", async () => {
    const { env, config } = clean()
    const result = await run(["setup", "--gateway", url, "--key-stdin"], env, "wrong\n")
    assert.equal(result.status, 1)
    assert.match(result.stderr, /refused the key \(HTTP 401\); nothing was saved/)
    assert.ok(!fs.existsSync(path.join(config, "ghost.json")))
  })

  it("takes --no-key for a gateway that needs none, such as Ollama's", async () => {
    const { env, config } = clean()
    server.open = true
    try {
      const result = await run(["setup", "--gateway", url, "--no-key", "--no-doctor"], env)
      assert.equal(result.status, 0, result.stderr)
      assert.match(result.stdout, /no key needed/)
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(config, "ghost.json"), "utf8")).gateway, { url, key: "none" })
    } finally {
      server.open = false
    }
  })

  it("explains its options", async () => {
    const { env } = clean()
    const result = await run(["setup"], env)
    assert.equal(result.status, 2)
    assert.match(result.stderr, /usage: ghost setup --gateway <url>/)
    assert.match((await run(["setup", "--gateway", url, "--bogus"], env)).stderr, /unknown option --bogus/)
    assert.match((await run(["--help"], env)).stdout, /ghost setup --gateway <url>/)
  })
})

describe("ghost config", () => {
  it("hands ghost.json's delegation settings to the plugin, and refuses ones it can't use", async () => {
    const { env, config } = clean()
    fs.mkdirSync(config, { recursive: true })
    fs.writeFileSync(path.join(config, "ghost.json"), JSON.stringify({ delegation: { maxChildren: 5, worktrees: false } }))
    const ok = await run(["config"], env)
    assert.equal(ok.status, 0, ok.stderr)
    const plugin = JSON.parse(ok.stdout).plugins.find((entry) => entry.package.endsWith(path.join("adapters", "opencode")))
    assert.deepEqual(plugin.options.delegation, { maxChildren: 5, worktrees: false })
    fs.writeFileSync(path.join(config, "ghost.json"), JSON.stringify({ delegation: { maxChildren: 0 } }))
    const bad = await run(["config"], env)
    assert.notEqual(bad.status, 0)
    assert.match(bad.stderr, /delegation\.maxChildren" is how many delegated jobs run at once/)
  })
})

describe("the npm package", () => {
  it("installs with npm under a prefix and runs from there", () => {
    const { home, env } = clean()
    const tarball = execFileSync("npm", ["pack", "--silent", "--pack-destination", home], { cwd: ROOT, encoding: "utf8" }).trim().split("\n").pop()
    const packed = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--json"], { cwd: ROOT, encoding: "utf8" }))
    const listed = (Array.isArray(packed) ? packed[0] : Object.values(packed)[0]).files.map((f) => f.path)
    assert.ok(listed.includes("bin/ghost.mjs") && listed.includes("contract/hosts.json") && listed.includes("LICENSE-MIT"))
    assert.ok(!listed.some((file) => /(^|\/)test\//.test(file)), "no tests in the package")
    const prefix = path.join(home, "prefix")
    execFileSync("npm", ["install", "--global", "--prefix", prefix, "--offline", "--no-audit", "--no-fund", path.join(home, tarball)], { env: { ...env, PATH: process.env.PATH, npm_config_cache: path.join(home, "npm-cache") }, stdio: "pipe" })
    const bin = path.join(prefix, "bin", "ghost")
    assert.ok(fs.lstatSync(bin).isSymbolicLink(), "npm links bin/ghost")
    const withNode = { ...env, PATH: path.dirname(process.execPath) }
    const help = spawnSync(bin, ["--help"], { env: withNode, encoding: "utf8" })
    assert.equal(help.status, 0, help.stderr)
    assert.match(help.stdout, /^ghost: /)
    const doctor = spawnSync(bin, ["doctor", "--models"], { env: withNode, encoding: "utf8" })
    assert.equal(doctor.status, 0, doctor.stderr)
    assert.match(doctor.stdout, /^@lead /m)
  })
})
