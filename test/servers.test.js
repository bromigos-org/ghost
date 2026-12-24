// The `ghost` command with several servers and no gateway, as a user runs it, and the promise that an old
// single-gateway ghost.json gives the very same OpenCode settings as before servers existed.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { after, before, describe, it } from "node:test"
import { tempDir } from "./temp.js"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const GHOST = path.join(ROOT, "bin", "ghost.mjs")
const FIXTURES = path.join(ROOT, "test", "fixtures", "settings")

function clean() {
  const home = tempDir("ghost-servers-")
  fs.mkdirSync(path.join(home, "empty-bin"))
  const env = { PATH: path.join(home, "empty-bin"), HOME: home }
  for (const name of ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME"]) env[name] = path.join(home, name.toLowerCase())
  const config = path.join(env.XDG_CONFIG_HOME, "ghost-shift")
  fs.mkdirSync(config, { recursive: true })
  return { home, env, config, write: (json) => fs.writeFileSync(path.join(config, "ghost.json"), typeof json === "string" ? json : JSON.stringify(json)) }
}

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

// An Ollama-like server that lists `models`, with an optional key.
async function fakeServer(models, { key = null } = {}) {
  const server = http.createServer((request, response) => {
    if (key && request.headers.authorization !== `Bearer ${key}`) return response.writeHead(401).end("{}")
    if (request.url === "/v1/models") return response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: models.map((id) => ({ id, owned_by: "library" })) }))
    if (request.url === "/api/version") return response.writeHead(200, { "content-type": "application/json" }).end('{"version":"0.9.0"}')
    response.writeHead(404).end()
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  return { url: `http://127.0.0.1:${server.address().port}/v1`, port: server.address().port, close: () => server.close() }
}

// A port nothing listens on.
const closedUrl = () =>
  new Promise((resolve) => {
    const s = http.createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address()
      s.close(() => resolve(`http://127.0.0.1:${port}/v1`))
    })
  })

describe("an old single-gateway ghost.json", () => {
  // The fixtures are `ghost config` from the commit before servers existed, on these same files
  // (cases.json), with the paths and the live gateway's address replaced by placeholders.
  // gateway-down.json lost chatgpt-previous on 23 December 2026, when it left the Lead's chain.
  let gateway
  before(async () => (gateway = await fakeServer(["local", "qwen3:8b", "chatgpt-main", "gpt-6.2-sol"])))
  after(() => gateway.close())

  for (const sample of JSON.parse(fs.readFileSync(path.join(FIXTURES, "cases.json"), "utf8"))) {
    it(`gives identical OpenCode settings: ${sample.name}`, async () => {
      const { home, env, config, write } = clean()
      write(JSON.stringify(sample.config).replaceAll("<LIVE>", gateway.url).replaceAll("<HOME>", home))
      if (sample.keyFile) fs.writeFileSync(path.join(config, "gateway.key"), "sk-golden-0123\n", { mode: 0o600 })
      const result = await run(["config", "--check"], env)
      assert.equal(result.status, 0, result.stderr)
      // What ghost adds from your other tools (packages/context) came later and is the same for every sample.
      const { instructions, skills, ...rest } = JSON.parse(result.stdout)
      assert.deepEqual([instructions, skills.slice(0, 1)], [["CLAUDE.md"], [".github/skills"]])
      // Where your ghost's builder signature reads its key (packages/account/src/ownerproof.js) came later too, the
      // same for every sample but the paths.
      for (const plugin of rest.plugins ?? []) {
        // Added on 24 December 2026: where plans that ran out are remembered (packages/jobs/src/spent.js).
        if (plugin.options?.spentFile) assert.match(plugin.options.spentFile, /ghost-shift[/]plans[.]json$/), delete plugin.options.spentFile
        if (!plugin.options?.ownerProof) continue
        assert.deepEqual(Object.keys(plugin.options.ownerProof), ["stateDir", "configFile", "servers"])
        delete plugin.options.ownerProof
      }
      const normal = `${JSON.stringify(rest, null, 2)}\n`.replaceAll(gateway.url, "<LIVE>").replaceAll(home, "<HOME>").replaceAll(ROOT, "<HARNESS>")
      assert.equal(normal, fs.readFileSync(path.join(FIXTURES, `${sample.name}.json`), "utf8"))
    })
  }
})

describe("two computers, no gateway", () => {
  let desk
  let laptop
  before(async () => {
    desk = await fakeServer(["qwen3-coder:30b", "qwen3:8b"])
    laptop = await fakeServer(["qwen3:4b"], { key: "sk-laptop-0123456789" })
  })
  after(() => {
    desk.close()
    laptop.close()
  })

  it("ghost setup --server keeps each one, its key apart, and the settings get one provider per server", async () => {
    const { env, config } = clean()
    const first = await run(["setup", "--server", "desk", "--url", desk.url, "--no-key", "--no-doctor"], env)
    assert.equal(first.status, 0, first.stderr)
    assert.match(first.stdout, /^server desk: .* answers with 2 models$/m)
    assert.match(first.stdout, /"local-coder": "desk\/qwen3-coder:30b"/)
    const refused = await run(["setup", "--server", "laptop", "--url", laptop.url, "--key-stdin", "--no-doctor"], env, "wrong\n")
    assert.equal(refused.status, 1)
    assert.match(refused.stderr, /the server laptop refused the key \(HTTP 401\); nothing was saved/)
    const second = await run(["setup", "--server", "laptop", "--url", laptop.url, "--key-stdin", "--no-doctor"], env, "sk-laptop-0123456789\n")
    assert.equal(second.status, 0, second.stderr)
    assert.match(second.stdout, /the key in ~\/xdg_config_home\/ghost-shift\/server-laptop\.key \(only you can read it\)/)
    const kept = JSON.parse(fs.readFileSync(path.join(config, "ghost.json"), "utf8"))
    assert.deepEqual(kept, { servers: { desk: { url: desk.url, key: "none" }, laptop: { url: laptop.url, key: "file" } } })
    assert.equal(fs.statSync(path.join(config, "server-laptop.key")).mode & 0o777, 0o600)

    kept.models = { "local-coder": "desk/qwen3-coder:30b", local: "laptop/qwen3:4b" }
    kept.fallover = { chains: { scout: ["local", "desk/qwen3:8b"] } }
    fs.writeFileSync(path.join(config, "ghost.json"), JSON.stringify(kept))
    const settings = await run(["config", "--check"], env)
    assert.equal(settings.status, 0, settings.stderr)
    assert.ok(!settings.stdout.includes("sk-laptop"), "never a key in OpenCode's settings")
    const out = JSON.parse(settings.stdout)
    assert.deepEqual(Object.keys(out.providers), ["ghost-desk", "ghost-laptop"], "no gateway, so no lab provider")
    assert.deepEqual(out.providers["ghost-desk"].settings, { baseURL: desk.url, apiKey: "added-by-ghost" })
    assert.deepEqual(Object.keys(out.providers["ghost-desk"].models).sort(), ["qwen3-coder:30b", "qwen3:8b"])
    assert.deepEqual(Object.keys(out.providers["ghost-laptop"].models), ["qwen3:4b"])
    const options = out.plugins[0].options
    assert.deepEqual(options.servers, {
      desk: { provider: "ghost-desk", url: desk.url, keyEnv: "GHOST_SERVER_DESK_KEY" },
      laptop: { provider: "ghost-laptop", url: laptop.url, keyEnv: "GHOST_SERVER_LAPTOP_KEY" },
    })
    assert.deepEqual(options.available.sort(), ["desk/qwen3-coder:30b", "desk/qwen3:8b", "laptop/qwen3:4b"])
    assert.equal(options.serversDown, undefined)
    assert.equal(out.model, "ghost-laptop/qwen3:4b", "the Lead's chain ends on local, the laptop's")
  })

  it("ghost doctor --models shows each role's server and model, and which server is up now", async () => {
    const { env, write } = clean()
    const off = await closedUrl()
    write({ servers: { desk: { url: desk.url }, attic: { url: off } }, models: { local: "attic/qwen3:8b", "local-coder": "desk/qwen3-coder:30b" } })
    const result = await run(["doctor", "--models", "--check"], env)
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /^gateway: not set \(only roles on a named server can run\)$/m)
    assert.match(result.stdout, new RegExp(`^server desk: up, 2 models \\(${desk.url.replaceAll(".", "\\.")}\\)$`, "m"))
    assert.match(result.stdout, /^server attic: down \(ECONNREFUSED at .*\); its roles are skipped until it answers$/m)
    assert.match(result.stdout, /^local +attic +qwen3:8b +no$/m)
    assert.match(result.stdout, /^local-coder +desk +qwen3-coder:30b +yes$/m)
    assert.match(result.stdout, /^chatgpt-main +gateway +chatgpt-main +no gateway set$/m)
    assert.match(result.stdout, /^. Triage · Tom +desk\/qwen3-coder:30b +desk .*@triage$/m, "Triage's first rung is on the attic, which is off")
    const json = JSON.parse((await run(["doctor", "--models", "--check", "--json"], env)).stdout)
    assert.deepEqual(json.servers.map((s) => [s.name, s.up]), [["gateway", null], ["desk", true], ["attic", false]])

    // A server that is down at start is listed for OpenCode, so a session can move back once it answers.
    const settings = JSON.parse((await run(["config", "--check"], env)).stdout)
    assert.deepEqual(settings.plugins[0].options.serversDown, ["attic"])
    assert.deepEqual(Object.keys(settings.providers["ghost-attic"].models), ["qwen3:8b"])
  })

  it("ghost setup --scan finds a server on a host you name, and keeps it under the name you give", async () => {
    const { env, config } = clean()
    const result = await run(["setup", "--scan", "--host", `127.0.0.1:${desk.port}`, "--no-mdns", "--no-doctor"], env, "desk\n")
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, new RegExp(`1\\. Ollama on 127\\.0\\.0\\.1, http://127\\.0\\.0\\.1:${desk.port}/v1: 2 models \\(qwen3-coder:30b, qwen3:8b\\)`))
    assert.match(result.stdout, /kept desk: /)
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(config, "ghost.json"), "utf8")).servers, { desk: { url: `http://127.0.0.1:${desk.port}/v1`, key: "none" } })
    const outside = await run(["setup", "--scan", "--host", "203.0.113.9", "--no-mdns", "--json"], env)
    assert.ok(JSON.parse(outside.stdout).skipped.some((skip) => skip.host === "203.0.113.9" && /not on your own network/.test(skip.why)))
  })

  it("refuses a server named like the gateway, a bad name, and an unknown option", async () => {
    const { env, write } = clean()
    assert.match((await run(["setup", "--server", "gateway", "--url", desk.url, "--no-key"], env)).stderr, /the gateway's own name/)
    assert.match((await run(["setup", "--server", "Desk", "--url", desk.url, "--no-key"], env)).stderr, /lower-case word/)
    assert.match((await run(["setup", "--server", "desk"], env)).stderr, /ghost setup --server <name> --url <url>/)
    assert.match((await run(["setup", "--scan", "--bogus"], env)).stderr, /unknown option --bogus/)
    write({ servers: { desk: { url: "desk" } } })
    const bad = await run(["config", "--check"], env)
    assert.notEqual(bad.status, 0)
    assert.match(bad.stderr, /servers\.desk: "url" is the server's http\(s\) address/)
  })
})
