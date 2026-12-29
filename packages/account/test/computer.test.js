// `ghost setup bromigos` (src/computer.js): one sign-in sets a computer up. The account service, the lab's store
// and Tailscale are stand-ins; nothing here reaches a network or opens a page.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { EventEmitter } from "node:events"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { accountSiteOf, COMPANY_TOOLS, computerCommand, computerName, openPage, registerHandoffKey } from "../src/computer.js"

const KEY = `ed25519:${"M".repeat(42)}Q=`
const LAB = { name: "Example lab", company: "acme", login_server: "https://net.example.org", store: "https://sessions.net.example.org" }
const SECRET = "sk-the-gateway-key"
const INSTALLER = "#!/bin/sh\n# a stand-in\n"
const RELEASE = { version: "9.9.9", url: "https://downloads.example.org/install.sh", sha256: createHash("sha256").update(INSTALLER).digest("hex") }

function world(t, { labs = [LAB], gateway = true, joined = true, server = LAB.login_server, loginCode = 0, loginSays = "", tailscale = true, kept = {}, tenants = [{ slug: "acme", role: "owner" }, { slug: "beta", role: "owner" }, { slug: "gamma", role: "member" }], platform = "linux", brew = false, silicon = true, installer = INSTALLER, installed = false, tools = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-computer-"))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const bin = path.join(dir, "bin")
  fs.mkdirSync(bin)
  const macApp = path.join(dir, "Tailscale")
  const install = () => fs.writeFileSync(platform === "darwin" ? macApp : path.join(bin, "tailscale"), "")
  if (tailscale) install()
  if (brew) fs.writeFileSync(path.join(bin, "brew"), "")
  const program = path.join(dir, ".local", "bin", "bromigos-mcp")
  const installTools = () => {
    for (const file of [program, path.join(dir, ".local", "share", "bromigos-mcp", RELEASE.version, "bromigos-mcp")]) {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, "")
    }
  }
  if (installed) installTools()
  const configFile = path.join(dir, "ghost-shift", "ghost.json")
  fs.mkdirSync(path.dirname(configFile))
  fs.writeFileSync(configFile, JSON.stringify(kept))
  const w = { configFile, program, toolCalls: [], lines: [], errors: [], opened: [], commands: [], requests: [], keys: new Map(), saved: [], net: { on: joined, server, loggedOut: false, state: joined ? "Running" : "NeedsLogin" }, approved: 0 }
  const json = (status, body) => ({ ok: status < 400, status, json: async () => body })
  const fetchImpl = async (url, init = {}) => {
    const { hostname, pathname } = new URL(url)
    const token = (init.headers?.authorization ?? "").replace("Bearer ", "")
    w.requests.push({ url, token, body: init.body })
    if (hostname === "auth.example.org") {
      if (pathname === "/.well-known/openid-configuration") return json(404, {})
      if (pathname === "/oauth2/device/auth") return json(200, { device_code: "d", user_code: "BCDF-GHJK", verification_uri: "https://account.example.org/device", verification_uri_complete: "https://account.example.org/device?user_code=BCDFGHJK", expires_in: 600, interval: 1 })
      if (pathname === "/oauth2/token") return w.approved++ ? json(200, { access_token: "tok", refresh_token: "ref", expires_in: 3600 }) : json(400, { error: "authorization_pending" })
      if (pathname === "/userinfo") return json(200, { sub: "acct-ana", name: "Ana" })
    }
    if (url === RELEASE.url) return { ok: installer !== null, status: installer === null ? 503 : 200, arrayBuffer: async () => Buffer.from(installer) }
    if (hostname === "account.example.org" && pathname === "/api/me/labs") return token === "tok" ? json(200, { labs }) : json(401, {})
    if (hostname === "sessions.net.example.org") {
      if (!w.net.on) throw new TypeError("fetch failed")
      if (pathname === "/v1/keys") return json(200, {})
      if (token !== "tok") return json(401, {})
      if (pathname === "/v1/me") return json(200, { sub: "acct-ana", tenants })
      if (pathname === "/v1/me/gateway") return gateway ? json(200, { gateway: { url: "https://models.net.example.org/v1", key: SECRET } }) : json(404, {})
      const company = /^\/v1\/t\/([a-z]+)\/own\/handoff-keys$/.exec(pathname)?.[1]
      if (company) {
        const { key, name } = JSON.parse(init.body)
        const status = w.keys.has(company) ? "kept" : "registered"
        w.keys.set(company, { key, name })
        return json(200, { status })
      }
    }
    throw new Error(`unexpected ${url}`)
  }
  w.run = (...args) =>
    computerCommand(args, {
      configFile,
      env: { PATH: bin, BROMIGOS_AUTH_URL: "https://auth.example.org" },
      platform,
      macApp,
      home: dir,
      silicon: () => silicon,
      toolsRelease: RELEASE,
      fetchImpl,
      readConfig: () => JSON.parse(fs.readFileSync(configFile, "utf8")),
      writeConfig: (next) => fs.writeFileSync(configFile, JSON.stringify(next)),
      saveGateway: async (gate) => (w.saved.push(gate), { url: gate.url, models: ["a", "b"] }),
      handoffKey: () => KEY,
      ...(w.extra ?? {}),
      open: (url) => w.opened.push(url),
      sleep: async () => {},
      waitMs: 60,
      log: (line) => w.lines.push(line),
      error: (line) => w.errors.push(line),
      run: (program, argv, options) => {
        if (program === "/bin/sh" || program === w.program) {
          const verb = program === "/bin/sh" ? "install" : argv[0]
          w.toolCalls.push({ argv: program === "/bin/sh" ? ["install", fs.readFileSync(argv[0], "utf8")] : argv, store: options.env.BROMIGOS_STORE_URL })
          if (verb === "install" && !tools.install) installTools()
          return { status: tools[verb] ?? 0, stdout: "", stderr: tools[verb] ? `bromigos-mcp: ${verb} trouble\n` : "" }
        }
        w.commands.push([path.basename(program), ...argv])
        if (path.basename(program) === "brew") install()
        if (argv[0] === "-a") w.net.state = "NeedsLogin"
        if (argv[0] === "up") Object.assign(w.net, { on: true, state: "Running" })
        const out = argv[0] === "status" ? { BackendState: w.net.state } : argv[0] === "debug" ? { ControlURL: w.net.server, LoggedOut: w.net.loggedOut } : null
        return { status: out && w.net.state ? 0 : 1, stdout: JSON.stringify(out) }
      },
      start: (program, argv) => {
        w.commands.push([path.basename(program), ...argv])
        const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() })
        setImmediate(() => {
          child.stderr.emit("data", loginSays || `\nTo authenticate, visit:\n\n\t${argv[1].split("=")[1]}/register/abc`)
          child.stderr.emit("data", "\n\n")
          if (!loginCode) Object.assign(w.net, { on: true, server: LAB.login_server, loggedOut: false, state: "Running" })
          child.emit("close", loginCode)
        })
        return child
      },
    })
  w.config = () => JSON.parse(fs.readFileSync(configFile, "utf8"))
  w.said = () => [...w.lines, ...w.errors].join("\n")
  return w
}

test("a new Mac: one sign-in, the network joined, the models kept, sessions on, its key with the companies he owns", async (t) => {
  const w = world(t, { platform: "darwin", tailscale: false, brew: true, joined: false, server: null })
  w.net.state = null
  w.net.loggedOut = true
  assert.equal(await w.run(), 0, w.said())
  assert.deepEqual(w.opened, ["https://account.example.org/device?user_code=BCDFGHJK", "https://net.example.org/register/abc"])
  assert.deepEqual(w.commands.filter(([, verb]) => !["status", "debug"].includes(verb)), [
    ["brew", "install", "--cask", "tailscale-app"],
    ["open", "-a", "Tailscale"],
    ["Tailscale", "login", "--login-server=https://net.example.org", "--accept-routes=false"],
  ])
  assert.deepEqual(w.saved, [{ url: "https://models.net.example.org/v1", key: SECRET, store: null }])
  const { mcp, ...config } = w.config()
  assert.deepEqual(config, { account: { store: LAB.store, transcripts: true, history: true, messages: true }, company: "acme" }, "messagesFromMembers is never switched on")
  assert.deepEqual(mcp.servers, { bromigos: { type: "local", command: [w.program, "serve", "--delegation"], environment: { BROMIGOS_STORE_URL: LAB.store }, readOnlyTools: ["flow", "read", "search"] } })
  assert.deepEqual([...w.keys.keys()], ["acme", "beta"], "the companies he owns, never one he is only a member of")
  assert.equal(w.keys.get("acme").key, KEY)
  assert.doesNotMatch(w.said(), new RegExp(`${SECRET}|"tok"|\\bref\\b`), "nothing secret is said")
  assert.ok(!JSON.stringify(w.commands).includes(SECRET))
})

test("run again it signs in once, changes nothing and asks nothing", async (t) => {
  const w = world(t)
  assert.equal(await w.run(), 0, w.said())
  const before = fs.readFileSync(w.configFile, "utf8")
  w.opened.length = w.commands.length = 0
  assert.equal(await w.run(), 0, w.said())
  assert.deepEqual([w.opened, w.commands], [[], []], "the store answers already: the network is left alone")
  assert.equal(fs.readFileSync(w.configFile, "utf8"), before)
})

test("what is yours in ghost.json stays: transcripts off, your company, account off", async (t) => {
  const off = world(t, { kept: { company: "beta", account: { store: "https://old.example.org", transcripts: false }, models: { local: "x" } } })
  assert.equal(await off.run(), 0, off.said())
  assert.deepEqual(off.config(), { company: "beta", account: { store: LAB.store, transcripts: false, history: false, messages: false }, models: { local: "x" } })
  const none = world(t, { kept: { account: false } })
  assert.equal(await none.run(), 0, none.said())
  assert.deepEqual(none.config(), { account: false })
  assert.doesNotMatch(none.said(), /What goes up/)
  const local = world(t, { kept: { account: { history: false } } })
  assert.equal(await local.run(), 0, local.said())
  assert.deepEqual(local.config().account, { store: LAB.store, transcripts: true, history: false, messages: true })
  assert.doesNotMatch(local.said(), /What goes up/)
  assert.doesNotMatch(local.said(), /between your coding sessions/)
  assert.equal(await local.run("--share-messages"), 0, local.said())
  assert.equal(local.config().account.localMessages, true, "only when asked for")
  assert.match(local.said(), /between your coding sessions on this computer show in BRODEC[\s\S]*members read them/)
})

test("the list of companies' tools an older ghost wrote gets `read` too; one the person changed stays", async (t) => {
  const of = (readOnlyTools) => ({ mcp: { servers: { bromigos: { type: "local", command: ["mine"], readOnlyTools } } } })
  for (const [kept, then] of [[["flow", "search"], ["flow", "read", "search"]], [["flow"], ["flow"]], [[], []]]) {
    const w = world(t, { platform: "darwin", kept: of(kept) })
    assert.equal(await w.run(), 0, w.said())
    assert.deepEqual(w.config().mcp.servers.bromigos, { type: "local", command: ["mine"], readOnlyTools: then })
  }
})

test("turning history on says what goes up, whose folders, who reads it and how to take it back", async (t) => {
  const w = world(t)
  assert.equal(await w.run(), 0, w.said())
  for (const words of [/tool calls with their input and output/, /last 30 days/, /personal folder's never/, /Only your account/, /ghost history <session> --forget/, /"history": false/]) assert.match(w.said(), words)
})

test("the companies' tools: installed once from the pinned installer, allowed, checked, then in ghost.json", async (t) => {
  const w = world(t, { platform: "darwin" })
  assert.equal(await w.run(), 0, w.said())
  assert.deepEqual(w.toolCalls.map(({ argv }) => argv), [["install", INSTALLER], ["connect"], ["check", "--delegation", "--companies", "acme,beta"]])
  assert.deepEqual(w.toolCalls.slice(1).map(({ store }) => store), [LAB.store, LAB.store])
  const before = fs.readFileSync(w.configFile, "utf8")
  w.toolCalls.length = 0
  assert.equal(await w.run(), 0, w.said())
  assert.deepEqual(w.toolCalls.map(({ argv }) => argv[0]), ["connect", "check"], "not installed again")
  assert.equal(fs.readFileSync(w.configFile, "utf8"), before)
  const mine = { docs: { type: "remote", url: "https://mcp.example.com/mcp" }, bromigos: { type: "local", command: ["mine"] } }
  const kept = world(t, { platform: "darwin", installed: true, kept: { mcp: { servers: mine } } })
  assert.equal(await kept.run(), 0, kept.said())
  assert.deepEqual(kept.config().mcp.servers, mine, "an entry of yours stays")
})

test("the companies' tools: another installer is never run, a no is taken, and trouble is said", async (t) => {
  const run = async (options, ...args) => {
    const w = world(t, { platform: "darwin", ...options })
    return { w, code: await w.run(...args) }
  }
  const swapped = await run({ installer: "#!/bin/sh\necho other\n" })
  assert.equal(swapped.code, 3)
  assert.match(swapped.w.said(), /✗ your companies' tools: the installer is not the one this ghost expects, so it was not run/)
  assert.deepEqual(swapped.w.toolCalls, [])
  const declined = await run({ tools: { connect: 3 } })
  assert.equal(declined.code, 0, "a no is an answer, not a failure")
  assert.match(declined.w.said(), /not connected: you did not allow them/)
  for (const [options, words] of [
    [{ installer: null }, /did not download \(HTTP 503\)/],
    [{ tools: { install: 1 } }, /install trouble/],
    [{ tools: { connect: 5 } }, /nobody answered the page/],
    [{ tools: { connect: 4 } }, /connect trouble/],
    [{ tools: { check: 1 } }, /check trouble/],
  ]) {
    const { w, code } = await run(options)
    assert.equal(code, 3)
    assert.match(w.said(), words)
    assert.equal(w.keys.size, 2, "the rest is done all the same")
  }
  for (const { w } of [swapped, declined]) assert.equal(w.config().mcp, undefined)
  // Where there is no build, or it is not wanted, nothing is fetched or marked unfinished.
  for (const [options, ...args] of [[{ silicon: false }], [{ platform: "linux" }], [{}, "--no-tools"]]) {
    const { w, code } = await run(options, ...args)
    assert.equal(code, 0, w.said())
    assert.deepEqual([w.toolCalls, w.config().mcp, w.requests.some(({ url }) => url === RELEASE.url)], [[], undefined, false])
  }
})

test("the pinned release is one version, in its address too", () => {
  assert.match(COMPANY_TOOLS.sha256, /^[0-9a-f]{64}$/)
  assert.equal(COMPANY_TOOLS.url, `https://github.com/bromigos-org/bromigOS/releases/download/mcp-v${COMPANY_TOOLS.version}/install.sh`)
})

test("another network is left only when asked to; a refusal says what to do", async (t) => {
  const other = world(t, { joined: false, server: "https://controlplane.example.com" })
  other.net.state = "Running"
  assert.equal(await other.run(), 3)
  assert.match(other.said(), /on another network.*--switch-network/)
  assert.ok(!other.commands.some(([, verb]) => verb === "login"))
  assert.equal(await other.run("--switch-network"), 0, other.said())
  const denied = world(t, { joined: false, server: null, loginCode: 1, loginSays: "Access denied: checkprefs access denied\n" })
  denied.net.loggedOut = true
  assert.equal(await denied.run(), 3)
  assert.match(denied.said(), /sudo tailscale login --login-server=https:\/\/net\.example\.org --operator=\$USER/)
  const off = world(t, { joined: false })
  off.net.state = "Stopped"
  assert.equal(await off.run(), 0, off.said())
  assert.deepEqual(off.commands.at(-1), ["tailscale", "up", "--login-server=https://net.example.org", "--accept-routes=false"])
})

test("only the lab's own server's page is opened", async (t) => {
  const w = world(t, { joined: false, server: null, loginSays: "visit https://net.example.org.evil.example/register/x \n" })
  w.net.loggedOut = true
  await w.run()
  assert.deepEqual(w.opened, ["https://account.example.org/device?user_code=BCDFGHJK"])
})

test("an account with no lab is never shown, offered or connected to anyone else's: it connects its own", async (t) => {
  const w = world(t, { platform: "darwin", labs: [], joined: false, server: null })
  w.net.loggedOut = true
  assert.equal(await w.run(), 0, w.said())
  assert.match(w.said(), /connect your own models; ghost uses only what you connect/)
  assert.match(w.said(), /ghost setup --scan/)
  // Nothing of a lab: no request, no Tailscale, no key, no setting, no page but the sign-in's.
  assert.deepEqual([...new Set(w.requests.map(({ url }) => new URL(url).hostname))].sort(), ["account.example.org", "auth.example.org"])
  assert.deepEqual([w.commands, w.toolCalls, w.saved, w.keys.size, w.config()], [[], [], [], 0, {}])
  assert.deepEqual(w.opened, ["https://account.example.org/device?user_code=BCDFGHJK"])
  // With the real defaults, the words name no host of Bromigos's.
  assert.doesNotMatch(w.said(), /bromigos\.org|tailscale|network/i)
})

test("an account with no lab goes on to its own accounts, and only such an account does", async (t) => {
  const none = world(t, { labs: [], joined: false, server: null })
  none.net.loggedOut = true
  let walked = 0
  none.extra = { ownAccounts: () => (walked++, 7) }
  assert.equal(await none.run(), 7, "what the walk-through answers")
  assert.equal(walked, 1)
  assert.deepEqual([...new Set(none.requests.map(({ url }) => new URL(url).hostname))].sort(), ["account.example.org", "auth.example.org"])
  assert.deepEqual([none.commands, none.saved, none.keys.size, none.config()], [[], [], 0, {}], "no network, key or setting of a lab")
  const lab = world(t)
  lab.extra = { ownAccounts: () => assert.fail("this account has a lab") }
  assert.equal(await lab.run(), 0, lab.said())
})

test("several labs, bad addresses, a lab with no gateway", async (t) => {
  const bad = world(t, { labs: [{ ...LAB, store: "http://sessions.example.org" }, { ...LAB, login_server: "https://net.example.org/x" }] })
  await bad.run()
  assert.ok(!bad.requests.some(({ url }) => /net\.example\.org/.test(url)), "an address that is not a plain https one is not used")
  const two = world(t, { labs: [LAB, { ...LAB, company: "beta" }] })
  assert.equal(await two.run(), 3)
  assert.match(two.said(), /--company, one of: acme, beta/)
  assert.equal(await two.run("--company", "acme"), 0, two.said())
  const bare = world(t, { gateway: false })
  assert.equal(await bare.run(), 3, "not finished")
  assert.match(bare.said(), /✗ your lab's models: the lab gives this account no gateway yet/)
  assert.equal(bare.config().account.store, LAB.store, "the rest is done all the same")
  assert.equal(bare.keys.size, 2)
  assert.equal(await bare.run("--frobnicate"), 2)
})

test("a computer's name, the account's site, and what a company answers about a key", async () => {
  assert.equal(computerName(["anas-mac", "local"].join(".")), "anas-mac")
  assert.equal(computerName("…"), "computer")
  assert.equal(computerName("x".repeat(90)).length, 60)
  assert.equal(accountSiteOf({}), "https://account.bromigos.org")
  const statuses = { acme: 200, beta: 409, gamma: 403, delta: 500 }
  const got = await registerHandoffKey({ store: "https://s.example.org", token: "t", key: KEY, companies: Object.keys(statuses), fetchImpl: async (url) => ({ status: statuses[/t\/([a-z]+)\//.exec(url)[1]], json: async () => ({ status: "registered" }) }) })
  assert.deepEqual(got.map((r) => r.status), ["registered", "full", "not_owner", "failed"])
})

test("openPage: the platform's opener for a web address only, and none without a screen", () => {
  const started = []
  const start = (program, argv) => {
    started.push([program, ...argv])
    return { on: () => ({ unref: () => {} }) }
  }
  assert.equal(openPage({ env: { WAYLAND_DISPLAY: "wayland-1" }, platform: "linux", start })("https://account.example.org/device?user_code=AB"), true)
  assert.equal(openPage({ env: {}, platform: "darwin", start })("https://account.example.org/device"), true)
  assert.deepEqual(started, [["xdg-open", "https://account.example.org/device?user_code=AB"], ["open", "https://account.example.org/device"]])
  assert.equal(openPage({ env: {}, platform: "linux", start })("https://account.example.org/device"), false, "no screen: printed only")
  for (const odd of ["file:///etc/passwd", "--help", "javascript:alert(1)", "not a url", null]) assert.equal(openPage({ env: { DISPLAY: ":0" }, platform: "linux", start })(odd), false, String(odd))
  assert.equal(started.length, 2)
})
