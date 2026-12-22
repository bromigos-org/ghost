// The `ghost` command as a user runs it: setup against a fake gateway, and the package npm builds.
import assert from "node:assert/strict"
import { execFileSync, spawn, spawnSync } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import https from "node:https"
import path from "node:path"
import tls from "node:tls"
import { fileURLToPath } from "node:url"
import { after, before, describe, it } from "node:test"
import { sessionHome } from "../packages/transfer/test/fixtures.js"
import { tempDir } from "./temp.js"

// Every synchronous child gets a time limit: a blocked spawnSync stops the test runner's own timeout too.
const SYNC = { timeout: 60_000, killSignal: "SIGKILL" }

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
  const home = tempDir("ghost-cli-")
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
    assert.match(result.stdout, /^. Lead · VECTOR +chatgpt-main +gateway.*@lead$/m)
    assert.match(result.stdout, /^. Scout · Skye +local +gateway.*@scout$/m)
    assert.ok(!result.stdout.includes(KEY) && !result.stderr.includes(KEY), "the key is never printed")
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(config, "ghost.json"), "utf8")), { gateway: { url, key: "file" } })
    assert.equal(fs.statSync(path.join(config, "gateway.key")).mode & 0o777, 0o600)

    // Later shells need nothing set: the doctor and OpenCode's settings use what setup kept.
    const doctor = await run(["doctor", "--models", "--check"], env)
    assert.match(doctor.stdout, /^gateway: 3 models answer$/m)
    const settings = await run(["config", "--check"], env)
    assert.equal(settings.status, 0, settings.stderr)
    assert.equal(JSON.parse(settings.stdout).providers.lab.settings.apiKey, "added-by-ghost")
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

  it("says its version and the OpenCode it pins", async () => {
    const { env } = clean()
    const result = await run(["--version"], env)
    assert.equal(result.status, 0, result.stderr)
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"))
    const pin = JSON.parse(fs.readFileSync(path.join(ROOT, "contract", "hosts.json"), "utf8")).pin
    assert.equal(result.stdout, `ghost ${pkg.version} (OpenCode ${pin} pinned)\n`)
  })

  it("says how many Claude Code and Codex sessions it found on this computer", async () => {
    const { home, env } = clean()
    const bare = await run(["setup"], env)
    assert.match(bare.stdout, /^No Claude Code or Codex sessions found on this computer\.$/m)
    sessionHome(home, { claude: 1, codex: 2 })
    server.open = true
    try {
      const result = await run(["setup", "--gateway", url, "--no-key", "--no-doctor"], env)
      assert.equal(result.status, 0, result.stderr)
      assert.match(result.stdout, /^Found 1 Claude Code session and 2 Codex sessions \(and 3 subagent transcripts under them\) on this computer; ghost lists them with its own and keeps them current while it runs\.$/m)
      const moved = await run(["setup", "--gateway", url, "--no-key", "--no-doctor"], { ...env, CODEX_HOME: path.join(home, "nowhere") })
      assert.match(moved.stdout, /^Found 1 Claude Code session \(and 1 subagent transcript under them\) on this computer/m, "CODEX_HOME is honoured")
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
  it("hands ghost.json's guard mode to ghost's plugin, keeps the layer's copy off, and refuses an unknown mode", async () => {
    const { env, config } = clean()
    fs.mkdirSync(config, { recursive: true })
    fs.writeFileSync(path.join(config, "ghost.json"), JSON.stringify({ guard: { mode: "redirect" } }))
    const ok = await run(["config", "--check"], env)
    assert.equal(ok.status, 0, ok.stderr)
    const plugins = JSON.parse(ok.stdout).plugins
    assert.deepEqual(plugins.find((entry) => entry.package.endsWith(path.join("adapters", "opencode"))).options.guard, { mode: "redirect" })
    assert.deepEqual(plugins.find((entry) => entry.package.endsWith("opencode-layer")).options, { loopGuard: false })
    fs.writeFileSync(path.join(config, "ghost.json"), JSON.stringify({ guard: { mode: "sometimes" } }))
    const bad = await run(["config", "--check"], env)
    assert.notEqual(bad.status, 0)
    assert.match(bad.stderr, /"guard" is false or \{ "mode": "stop_first" \| "redirect" \| "off"/)
  })

  it("hands ghost.json's delegation settings to the plugin, and refuses ones it can't use", async () => {
    const { env, config } = clean()
    fs.mkdirSync(config, { recursive: true })
    fs.writeFileSync(path.join(config, "ghost.json"), JSON.stringify({ delegation: { maxChildren: 5, worktrees: false } }))
    const ok = await run(["config", "--check"], env)
    assert.equal(ok.status, 0, ok.stderr)
    const plugin = JSON.parse(ok.stdout).plugins.find((entry) => entry.package.endsWith(path.join("adapters", "opencode")))
    assert.deepEqual(plugin.options.delegation, { maxChildren: 5, worktrees: false })
    fs.writeFileSync(path.join(config, "ghost.json"), JSON.stringify({ delegation: { maxChildren: 0 } }))
    const bad = await run(["config", "--check"], env)
    assert.notEqual(bad.status, 0)
    assert.match(bad.stderr, /delegation\.maxChildren" is how many delegated jobs run at once/)
  })

  it("ghost mcp add keeps a server in ghost.json, and every session's OpenCode settings carry it", async () => {
    const { env, config } = clean()
    const added = await run(["mcp", "add", "docs", "--url", "https://mcp.example.com/mcp", "--header", "Authorization=Bearer {env:DOCS_TOKEN}"], env)
    assert.equal(added.status, 0, added.stderr)
    assert.equal(added.stderr, "", "a header written as {env:NAME} is not warned about")
    const local = await run(["mcp", "add", "fs", "--", "node", "server.js", "--root", "."], env)
    assert.equal(local.status, 0, local.stderr)
    const kept = JSON.parse(fs.readFileSync(path.join(config, "ghost.json"), "utf8"))
    assert.deepEqual(kept.mcp.servers.fs, { type: "local", command: ["node", "server.js", "--root", "."] })
    const settings = await run(["config", "--check"], env)
    assert.equal(settings.status, 0, settings.stderr)
    assert.deepEqual(JSON.parse(settings.stdout).mcp, {
      servers: {
        docs: { type: "remote", url: "https://mcp.example.com/mcp", headers: { Authorization: "Bearer {env:DOCS_TOKEN}" } },
        fs: { type: "local", command: ["node", "server.js", "--root", "."] },
      },
    })
    const trusted = await run(["mcp", "trust", "docs", "--read-only", "search"], env)
    assert.equal(trusted.status, 0, trusted.stderr)
    const withTrust = JSON.parse((await run(["config", "--check"], env)).stdout)
    assert.equal(withTrust.mcp.servers.docs.readOnlyTools, undefined, "readOnlyTools is ghost's own, not OpenCode's")
    const plugin = withTrust.plugins.find((entry) => entry.package.endsWith(path.join("adapters", "opencode")))
    assert.deepEqual(plugin.options.mcpReadOnly, { docs: ["search"] })
    const listed = await run(["mcp", "list"], env)
    assert.match(listed.stdout, /fs\tlocal\tnode server\.js --root \./)
    assert.equal((await run(["mcp", "remove", "fs"], env)).status, 0)
    assert.deepEqual(Object.keys(JSON.parse((await run(["config", "--check"], env)).stdout).mcp.servers), ["docs"])
    fs.writeFileSync(path.join(config, "ghost.json"), JSON.stringify({ mcp: { servers: { x: { type: "remote" } } } }))
    const bad = await run(["config", "--check"], env)
    assert.notEqual(bad.status, 0)
    assert.match(bad.stderr, /mcp\.servers\.x: "url" is the server's http\(s\) address/)
  })
})

describe("ghost context", () => {
  it("adds your own instructions, CLAUDE.md and other tools' skill folders to OpenCode's settings, and lists them", async () => {
    const { home, env, config } = clean()
    const put = (file, text) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, text))
    put(path.join(home, ".codex", "AGENTS.md"), "my rules")
    put(path.join(home, ".cursor", "skills", "notes", "SKILL.md"), "---\nname: notes\ndescription: Takes notes. Use it for notes.\n---\nBody\n")
    const settings = JSON.parse((await run(["config", "--check"], env)).stdout)
    assert.deepEqual(settings.instructions, [path.join(home, ".codex", "AGENTS.md"), "CLAUDE.md"])
    assert.deepEqual(settings.skills, [path.join(home, ".cursor", "skills"), ".github/skills", ".cursor/skills", ".gemini/skills", ".devin/skills"])
    const listed = await run(["context", home], env)
    assert.equal(listed.status, 0, listed.stderr)
    assert.match(listed.stdout, /~\/\.codex\/AGENTS\.md {2}\(Codex, added by ghost\)/)
    assert.match(listed.stdout, /✓ notes {2}~\/\.cursor\/skills\/notes {2}\(Cursor\)/)
    fs.mkdirSync(config, { recursive: true })
    fs.writeFileSync(path.join(config, "ghost.json"), JSON.stringify({ context: { instructions: false, skills: false } }))
    const off = JSON.parse((await run(["config", "--check"], env)).stdout)
    assert.equal(off.instructions, undefined)
    assert.equal(off.skills, undefined)
    fs.writeFileSync(path.join(config, "ghost.json"), JSON.stringify({ context: { skills: "yes" } }))
    const bad = await run(["config", "--check"], env)
    assert.notEqual(bad.status, 0)
    assert.match(bad.stderr, /"context" is \{ "instructions"/)
  })
})

describe("the npm package", () => {
  it("installs with npm under a prefix and runs from there", () => {
    const { home, env } = clean()
    const tarball = execFileSync("npm", ["pack", "--silent", "--pack-destination", home], { cwd: ROOT, encoding: "utf8", ...SYNC }).trim().split("\n").pop()
    const packed = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--json"], { cwd: ROOT, encoding: "utf8", ...SYNC }))
    const listed = (Array.isArray(packed) ? packed[0] : Object.values(packed)[0]).files.map((f) => f.path)
    assert.ok(listed.includes("bin/ghost.mjs") && listed.includes("contract/hosts.json") && listed.includes("LICENSE-MIT"))
    assert.ok(!listed.some((file) => /(^|\/)test\//.test(file)), "no tests in the package")
    const prefix = path.join(home, "prefix")
    execFileSync("npm", ["install", "--global", "--prefix", prefix, "--offline", "--no-audit", "--no-fund", path.join(home, tarball)], { env: { ...env, PATH: process.env.PATH, npm_config_cache: path.join(home, "npm-cache") }, stdio: "pipe", ...SYNC })
    const bin = path.join(prefix, "bin", "ghost")
    assert.ok(fs.lstatSync(bin).isSymbolicLink(), "npm links bin/ghost")
    const withNode = { ...env, PATH: path.dirname(process.execPath) }
    const help = spawnSync(bin, ["--help"], { env: withNode, encoding: "utf8", ...SYNC })
    assert.equal(help.status, 0, help.stderr)
    assert.match(help.stdout, /^ghost: /)
    const doctor = spawnSync(bin, ["doctor", "--models", "--check"], { env: withNode, encoding: "utf8", ...SYNC })
    assert.equal(doctor.status, 0, doctor.stderr)
    assert.match(doctor.stdout, / @lead$/m)
  })
})

describe("ghost tickets", () => {
  const TICKETS_KEY = "tk-cli-test-0123456789"
  let service
  let serviceUrl
  const sent = []
  before(async () => {
    service = http.createServer((request, response) => {
      let raw = ""
      request.on("data", (chunk) => (raw += chunk))
      request.on("end", () => {
        const send = (status, body) => (response.writeHead(status, { "content-type": "application/json" }), response.end(JSON.stringify(body)))
        if (request.headers.authorization !== `Bearer ${TICKETS_KEY}`) return send(403, {})
        if (request.url === "/v1/ghost/hello") return send(200, { schema: 1, protocol: "ghost-shift.tickets/1", companies: ["acme", "globex"] })
        if (request.url === "/v1/ghost/tickets") {
          const body = JSON.parse(raw)
          sent.push(body)
          return send(200, { result: "created", ref: `${body.project}-${sent.length}`, url: `https://tracker.example/${sent.length}` })
        }
        send(404, {})
      })
    })
    await new Promise((resolve) => service.listen(0, "127.0.0.1", resolve))
    serviceUrl = `http://127.0.0.1:${service.address().port}`
  })
  after(() => service.close())

  // A clean home with git on PATH (alone, so never the keyring of whoever runs the tests), a company map,
  // and a repository whose origin is `remote`.
  function withRepo(remote) {
    const c = clean()
    fs.symlinkSync(execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8", ...SYNC }).trim(), path.join(c.home, "empty-bin", "git"))
    fs.writeFileSync(
      path.join(c.home, "companies.json"),
      JSON.stringify({
        schema: 1,
        companies: [
          { id: "acme", name: "Acme", orgs: ["acme-org"], projects: [{ id: "ACME" }] },
          { id: "globex", name: "Globex", orgs: ["globex"], projects: [{ id: "WEB", default_repo: "site" }, { id: "OPS", repos: ["infra"] }] },
        ],
      }),
    )
    const repo = path.join(c.home, "repo")
    fs.mkdirSync(repo)
    execFileSync("git", ["-C", repo, "init", "-q"], SYNC)
    execFileSync("git", ["-C", repo, "remote", "add", "origin", remote], SYNC)
    return { ...c, repo }
  }
  const ticketArgs = (title) => [
    "ticket",
    title,
    "--what", "The cart shows a total that is a cent off for some baskets of three items.",
    "--why", "Two customers wrote in this week about the wrong totals on their receipts.",
    "--accept", "A ghost rounds the total the way the receipts do, and adds a test for it.",
    "--decline", "Totals stay a cent off now and then, and support keeps answering the emails.",
    "--risk", "Small: about 20 lines in the cart. Low risk, with a test.",
    "--done-when", "The cart test for a three-item basket passes with the receipt's total.",
    "--files", "cart.py,test_cart.py",
    "--kind", "fix",
    "--size", "20",
    "--json",
  ]
  const runIn = (args, env, cwd, input = "") =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [GHOST, ...args], { env, cwd, timeout: 30_000 })
      let stdout = ""
      let stderr = ""
      child.stdout.on("data", (chunk) => (stdout += chunk))
      child.stderr.on("data", (chunk) => (stderr += chunk))
      child.on("error", reject)
      child.on("close", (status) => resolve({ status, stdout, stderr }))
      child.stdin.end(input)
    })

  it("is off until set up, and setup keeps the URL and map in ghost.json and the key apart", async () => {
    const { env, home, config, repo } = withRepo("git@github.com:acme-org/shop.git")
    const off = await runIn(ticketArgs("Make the cart total match the receipt"), env, repo)
    assert.equal(off.status, 1)
    assert.match(off.stderr, /tickets are off/)
    const refused = await runIn(["tickets", "setup", "--url", serviceUrl, "--companies", path.join(home, "companies.json"), "--key-stdin"], env, repo, "wrong\n")
    assert.equal(refused.status, 1)
    assert.match(refused.stderr, /refused the key \(HTTP 403\); nothing was saved/)
    const ok = await runIn(["tickets", "setup", "--url", serviceUrl, "--companies", path.join(home, "companies.json"), "--key-stdin"], env, repo, `${TICKETS_KEY}\n`)
    assert.equal(ok.status, 0, ok.stderr)
    assert.match(ok.stdout, /answers, for acme, globex/)
    const saved = fs.readFileSync(path.join(config, "ghost.json"), "utf8")
    assert.deepEqual(JSON.parse(saved).tickets, { url: serviceUrl, companies: path.join(home, "companies.json"), key: "file" })
    assert.ok(!saved.includes(TICKETS_KEY), "the key is never in ghost.json")
    assert.equal(fs.readFileSync(path.join(config, "tickets.key"), "utf8").trim(), TICKETS_KEY)
    const settings = await runIn(["config", "--check"], env, repo)
    const plugin = JSON.parse(settings.stdout).plugins[0].options
    assert.deepEqual(plugin.tickets, { url: serviceUrl, companies: path.join(home, "companies.json") })
    assert.ok(!settings.stdout.includes(TICKETS_KEY))
    const where = await runIn(["tickets", "where"], env, repo)
    assert.equal(where.stdout.trim(), "Acme / ACME (acme-org is this company's)")
    const filed = await runIn(ticketArgs("Make the cart total match the receipt"), env, repo)
    assert.equal(filed.status, 0, filed.stderr)
    const outcome = JSON.parse(filed.stdout)
    assert.equal(outcome.result, "created")
    assert.deepEqual(outcome.place, { company: "acme", project: "ACME", label: "Acme / ACME", how: "acme-org is this company's" })
    const body = sent.at(-1)
    assert.equal(body.company, "acme")
    assert.equal(body.ready, false)
    assert.deepEqual(body.origin, { repo: "acme-org/shop" })
    assert.match(body.key, /^ghost-cli\/[0-9a-f]{12}$/)
    assert.match(body.text, /Who raised it\n.* filed it from the ghost command line/)
  })

  it("asks where when a repository could go to several projects, takes --project, and remembers it", async () => {
    const { env, home, repo } = withRepo("https://github.com/globex/app.git")
    await runIn(["tickets", "setup", "--url", serviceUrl, "--companies", path.join(home, "companies.json"), "--key-stdin"], env, repo, `${TICKETS_KEY}\n`)
    const before = sent.length
    const asked = await runIn(ticketArgs("Make the cart total match the receipt"), env, repo)
    assert.equal(asked.status, 1)
    assert.equal(JSON.parse(asked.stdout).result, "ask")
    assert.equal(sent.length, before, "nothing is filed before the person says where")
    const chosen = await runIn([...ticketArgs("Make the cart total match the receipt"), "--project", "globex/OPS", "--ready"], env, repo)
    assert.equal(chosen.status, 0, chosen.stderr)
    assert.equal(sent.at(-1).project, "OPS")
    assert.equal(sent.at(-1).ready, true)
    const next = await runIn(ticketArgs("Show the cart total before the delivery fee"), env, repo)
    assert.equal(JSON.parse(next.stdout).place.how, "remembered for this folder")
    const where = await runIn(["tickets", "where"], env, repo)
    assert.equal(where.stdout.trim(), "Globex / OPS (remembered for this folder)")
  })
})

describe("ghost tickets over HTTPS with the lab's own CA", () => {
  // The ticket service is the lab's, behind its own CA, like the gateway. Node checks its own bundle, not
  // the system's store: ghost trusts the CA `ghost setup` kept (ghost.json gateway.ca) for these commands.
  const KEY = "tk-ca-test-0123456789"
  let service
  let url
  let dir
  const canTrust = typeof tls.setDefaultCACertificates === "function"
  before(async () => {
    dir = tempDir("ghost-ca-")
    const made = spawnSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=lab-test-ca",
      "-addext", "subjectAltName=IP:127.0.0.1", "-addext", "basicConstraints=critical,CA:TRUE",
      "-keyout", path.join(dir, "key.pem"), "-out", path.join(dir, "ca.pem")], { encoding: "utf8", ...SYNC })
    assert.equal(made.status, 0, made.stderr)
    service = https.createServer({ key: fs.readFileSync(path.join(dir, "key.pem")), cert: fs.readFileSync(path.join(dir, "ca.pem")) }, (request, response) => {
      const ok = request.headers.authorization === `Bearer ${KEY}` && request.url === "/v1/ghost/hello"
      response.writeHead(ok ? 200 : 403, { "content-type": "application/json" })
      response.end(JSON.stringify(ok ? { schema: 1, protocol: "ghost-shift.tickets/1", companies: ["acme"] } : {}))
    })
    await new Promise((resolve) => service.listen(0, "127.0.0.1", resolve))
    url = `https://127.0.0.1:${service.address().port}`
  })
  after(() => service.close())

  const setUp = (env, map) =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [GHOST, "tickets", "setup", "--url", url, "--companies", map, "--key-stdin", "--store", "file"], { env, timeout: 30_000 })
      let stderr = ""
      child.stderr.on("data", (chunk) => (stderr += chunk))
      child.on("error", reject)
      child.on("close", (status) => resolve({ status, stderr }))
      child.stdin.end(`${KEY}\n`)
    })

  it("reaches the service with the CA ghost setup kept, and not without it", { skip: canTrust ? false : "this Node cannot add a CA at run time" }, async () => {
    const { env, home, config } = clean()
    delete env.NODE_EXTRA_CA_CERTS
    const map = path.join(home, "companies.json")
    fs.writeFileSync(map, JSON.stringify({ schema: 1, companies: [{ id: "acme", orgs: ["acme-org"], projects: [{ id: "ACME" }] }] }))
    fs.mkdirSync(config, { recursive: true })
    const without = await setUp(env, map)
    assert.notEqual(without.status, 0, "an unknown CA is refused")
    fs.writeFileSync(path.join(config, "ghost.json"), JSON.stringify({ gateway: { ca: path.join(dir, "ca.pem") } }))
    const withCa = await setUp(env, map)
    assert.equal(withCa.status, 0, withCa.stderr)
    assert.equal(JSON.parse(fs.readFileSync(path.join(config, "ghost.json"), "utf8")).tickets.url, url)
  })
})

describe("ghost login registers this computer with a session store behind the lab's CA", () => {
  // The owner's first try (21 Dec): `ghost login` made the key but never reached the store, because Node checks its own
  // bundle and this command trusted no CA. Now it trusts the system's and the one ghost.json names, as other commands do.
  const canTrust = typeof tls.setDefaultCACertificates === "function"
  for (const via of ["ghost.json", "system"]) it(`registers the key in each company you own and keeps the account (the lab's CA from ${via})`, { skip: !canTrust ? "this Node cannot add a CA at run time" : via === "system" && process.platform !== "linux" ? "the system's CAs come from OpenSSL's store on Linux only" : false }, async () => {
    const dir = tempDir("ghost-login-ca-")
    const made = spawnSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=lab-test-ca",
      "-addext", "subjectAltName=IP:127.0.0.1", "-addext", "basicConstraints=critical,CA:TRUE",
      "-keyout", path.join(dir, "key.pem"), "-out", path.join(dir, "ca.pem")], { encoding: "utf8", ...SYNC })
    assert.equal(made.status, 0, made.stderr)
    const posted = []
    const store = https.createServer({ key: fs.readFileSync(path.join(dir, "key.pem")), cert: fs.readFileSync(path.join(dir, "ca.pem")) }, (request, response) => {
      let body = ""
      request.on("data", (chunk) => (body += chunk))
      request.on("end", () => {
        response.writeHead(200, { "content-type": "application/json" })
        if (request.url === "/v1/me") return response.end(JSON.stringify({ schema: 1, sub: "acct-ana", tenants: [{ slug: "acme", role: "owner" }] }))
        posted.push([request.method, request.url, JSON.parse(body || "{}")])
        response.end(JSON.stringify({ schema: 1, status: "registered" }))
      })
    })
    await new Promise((resolve) => store.listen(0, "127.0.0.1", resolve))
    const { fakeAccountService } = await import("../packages/account/test/fakes.mjs")
    const service = await fakeAccountService({ accounts: {}, sub: "acct-ana", name: "ana" })
    try {
      const { env, config } = clean()
      delete env.NODE_EXTRA_CA_CERTS
      fs.mkdirSync(config, { recursive: true })
      const account = { store: `https://127.0.0.1:${store.address().port}` }
      // "system": the lab's CA installed on this computer, as on the owner's (OpenSSL's store; here SSL_CERT_FILE), and none in ghost.json.
      fs.writeFileSync(path.join(config, "ghost.json"), JSON.stringify(via === "system" ? { account } : { gateway: { ca: path.join(dir, "ca.pem") }, account }))
      const system = via === "system" ? { SSL_CERT_FILE: path.join(dir, "ca.pem"), SSL_CERT_DIR: dir } : {}
      const result = await run(["login", "--store", "file"], { ...env, BROMIGOS_AUTH_URL: service.url, ...system })
      assert.equal(result.status, 0, result.stderr)
      assert.match(result.stdout, /Your ghost here may start your builders in acme/, result.stdout + result.stderr)
      assert.deepEqual(posted.map(([method, url]) => [method, url]), [["POST", "/v1/t/acme/own/ghost-owner-keys"]])
      assert.match(posted[0][2].key, /^ed25519:/)
      const kept = JSON.parse(fs.readFileSync(path.join(env.XDG_STATE_HOME, "ghost-shift", "ghost-owner", "account.json"), "utf8"))
      assert.equal(kept.sub, "acct-ana")
    } finally {
      store.close()
      await service.close()
    }
  })
})

describe("your own Claude Code (ghost.json \"claude\")", () => {
  const FAKE = path.join(ROOT, "packages", "claude", "test", "fake-claude.mjs")
  const home = (claude, more = {}) => {
    const c = clean()
    fs.mkdirSync(c.config, { recursive: true })
    fs.writeFileSync(path.join(c.config, "ghost.json"), JSON.stringify({ gateway: { url, key: "none" }, ...(claude === undefined ? {} : { claude }) }))
    return { ...c, env: { ...c.env, PATH: path.dirname(process.execPath), GHOST_GATEWAY_KEY: KEY, ...more } }
  }
  const config = async (c) => JSON.parse((await run(["config", "--check"], c.env)).stdout)

  it("is off until it is connected, and then gives OpenCode the CC: rungs' models, with no key and no URL", async () => {
    const off = await config(home())
    assert.equal(off.providers["claude-code"], undefined)
    assert.equal(off.plugins[0].options.engines, undefined)
    const on = await config(home({ command: FAKE }))
    assert.ok("opus-5.5" in on.providers["claude-code"].models)
    assert.equal(on.providers["claude-code"].settings, undefined)
    // The program checked, and as it was then: the engine starts nothing else (packages/claude createClaudeChild).
    const { identity, ...claude } = on.plugins[0].options.claude
    assert.deepEqual([on.plugins[0].options.engines, claude], [["claude-code"], { file: FAKE, node: process.execPath }])
    assert.equal(identity.split("\0")[0], FAKE)
  })

  it("stays off while it is signed out, and the doctor says why", async () => {
    const c = home({ command: FAKE }, { FAKE_CLAUDE_AUTH: "none" })
    assert.equal((await config(c)).providers["claude-code"], undefined)
    assert.match((await run(["doctor", "--models", "--check"], c.env)).stdout, /Claude Code: off \(Claude Code is not signed in: run claude and sign in there/)
    const ready = (await run(["doctor", "--models", "--check"], home({ command: FAKE }).env)).stdout
    assert.match(ready, /Claude Code: 2\.1\.350, signed in/)
    assert.match(ready, /^. Planner · Owen +opus-5\.5 .*@planner$/m)
    assert.match((await run(["config", "--check"], home("yes").env)).stderr, /"claude" is true, false or/)
  })
  it("ghost setup --claude connects it, --lead puts the Lead on it, --no-claude lets go; signed out, nothing is saved", async () => {
    const c = home(undefined, { FAKE_CLAUDE_AUTH: "none" })
    const file = path.join(c.config, "ghost.json")
    const saved = () => JSON.parse(fs.readFileSync(file, "utf8"))
    const bin = path.join(c.home, "bin")
    fs.mkdirSync(bin)
    fs.symlinkSync(FAKE, path.join(bin, "claude"))
    c.env.PATH = `${bin}${path.delimiter}${c.env.PATH}`
    const refused = await run(["setup", "--claude"], c.env)
    assert.equal(refused.status, 1)
    assert.match(refused.stderr, /not connected: Claude Code is not signed in/)
    assert.equal(saved().claude, undefined)
    delete c.env.FAKE_CLAUDE_AUTH
    assert.equal((await run(["setup", "--claude"], c.env)).status, 0)
    assert.equal(saved().claude, true)
    assert.equal((await config(c)).model, "lab/chatgpt-main")
    assert.match((await run(["setup", "--claude", "--lead"], c.env)).stdout, /The Lead runs on it too, then on chatgpt-main/)
    assert.deepEqual(saved().claude, { lead: true })
    const settings = await config(c)
    assert.equal(settings.model, "claude-code/opus-5.5")
    assert.equal(settings.plugins[0].options.fallover.chains.lead[0], "CC:opus-5.5")
    assert.match((await run(["doctor", "--models", "--check"], c.env)).stdout, /^. Lead · VECTOR +opus-5\.5 +claude-code.*@lead$/m)
    await run(["setup", "--claude", "--no-lead"], c.env)
    assert.equal(saved().claude, true)
    assert.equal((await run(["setup", "--no-claude"], c.env)).status, 0)
    assert.deepEqual(Object.keys(saved()), ["gateway"])
    assert.equal((await run(["setup", "--claude", "--token", "x"], c.env)).status, 2)
  })
})

it("ghost config and ghost doctor --models read no key and ask nothing, unless --check", { skip: process.platform !== "linux" && "Linux only" }, async () => {
  const dir = tempDir("ghost-look-")
  let listener
  try {
    const bin = path.join(dir, "bin")
    fs.mkdirSync(bin)
    fs.mkdirSync(path.join(dir, "config", "ghost-shift"), { recursive: true })
    for (const name of ["secret-tool", "claude"]) fs.writeFileSync(path.join(bin, name), `#!/bin/sh\necho ${name} >> "${dir}/asked"\n`, { mode: 0o755 })
    listener = http.createServer((request, response) => (fs.appendFileSync(path.join(dir, "asked"), `http ${request.url}\n`), response.end("{}")))
    await new Promise((resolve) => listener.listen(0, "127.0.0.1", resolve))
    const url = `http://127.0.0.1:${listener.address().port}`
    fs.writeFileSync(path.join(dir, "config", "ghost-shift", "ghost.json"), JSON.stringify({ gateway: { url: `${url}/v1`, key: "keyring" }, servers: { desk: { url: `${url}/d`, key: "file" } }, claude: true, mirror: false }))
    fs.writeFileSync(path.join(dir, "config", "ghost-shift", "server-desk.key"), "sk-desk", { mode: 0o600 })
    const env = { PATH: `${bin}:${process.env.PATH}`, HOME: dir, XDG_CONFIG_HOME: path.join(dir, "config"), XDG_STATE_HOME: path.join(dir, "state"), XDG_DATA_HOME: path.join(dir, "data"), GHOST_MIRROR: "off" }
    const asked = () => (fs.existsSync(path.join(dir, "asked")) ? fs.readFileSync(path.join(dir, "asked"), "utf8").trim().split("\n") : [])
    for (const args of [["config"], ["doctor", "--models"], ["doctor", "--models", "--json"]]) {
      const result = await run(args, env)
      assert.equal(result.status, 0, result.stderr)
      assert.deepEqual(asked(), [], args.join(" "))
    }
    assert.match((await run(["doctor", "--models"], env)).stdout, /gateway: http:\/\/127\.0\.0\.1:\d+\/v1, not checked\nserver desk: http:\/\/127\.0\.0\.1:\d+\/d, not checked\nClaude Code: not checked/)
    await run(["doctor", "--models", "--check"], env)
    assert.ok(["secret-tool", "claude", "http /d/models"].every((what) => asked().includes(what)), asked().join(", "))
  } finally {
    listener?.close()
    listener?.closeAllConnections()
  }
})
