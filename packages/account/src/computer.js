// `ghost setup bromigos`: a computer of yours, set up with one command and one sign-in. Each step runs only
// when something is missing, so running it again finishes what a step could not do before.
//
//   1. your account   the sign-in of `ghost login` (signin.js), its page opened in your browser
//   2. your lab       the account service says which lab's private network this account may join, where, and
//                     where the lab's session store answers on it (GET /api/me/labs): no address is typed,
//                     and none is in this code
//   3. the network    Tailscale joined to that network, unless the store answers already (you are at home, or
//                     joined before). On a Mac without Tailscale it is installed first
//   4. the models     the store hands this account its lab gateway's address and key (POST /v1/me/gateway),
//                     kept as `ghost setup --gateway` keeps one, never in ghost.json
//   5. your sessions  ghost.json "account" (the store, with `transcripts` and `history` so `ghost continue` has
//                     them whole on your other computers, and `messages` with your company's ghosts) and "company"
//   6. hand-offs      this computer's hand-off key (made here, its private half never leaves) registered for
//                     each company you own, so their leads take a session you hand over from here
//   7. your companies on a Mac with Apple silicon: bromigos-mcp, their tickets, sessions and pages as tools in
//                     ghost, acting as you once you allow it in the browser. Its installer is pinned below
//
// Nothing secret is printed, put on a command line, or sent anywhere but your account service and your lab.

import { spawn, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { currentToken, issuerOf, keepInOneStore, keptSignIn, signIn } from "./signin.js"

const trim = (url) => (url || "").trim().replace(/\/+$/, "")
const ORIGIN = /^https:\/\/[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d+)?$/
const COMPANY = /^[a-z0-9][a-z0-9-]{0,62}$/
export const MAC_TAILSCALE = "/Applications/Tailscale.app/Contents/MacOS/Tailscale"
export const TAILSCALE_PKG = "https://pkgs.tailscale.com/stable/Tailscale-latest-macos.pkg"
// The bromigos-mcp release this ghost installs. Its installer carries the sha256 of the program it fetches.
export const COMPANY_TOOLS = {
  version: "0.1.0",
  url: "https://github.com/bromigos-org/bromigOS/releases/download/mcp-v0.1.0/install.sh",
  sha256: "c07e26d090f9d41756a26d552a119580118e8c2a7b045576b18991e95c5ffcdc",
}

// Who reads what, said when it is turned on.
const MESSAGES_WORDS = [
  "Only sessions in your company's folders, never a personal folder's. A message approves nothing for you.",
  "What the session says in answer goes to the one who asked, and your company can read it.",
  'To turn it off: "account": { "messages": false } in ghost.json.',
]

const SHARED_WORDS = [
  "Every message between a ghost, Claude Code or Codex session and another, in your company's folders, from now on: who, to",
  "whom, when, the words, the ticket. Your company's members read them. Nothing else of a session, and no personal folder's.",
  'To turn it off: "account": { "localMessages": false } in ghost.json.',
]

export const COMPUTER_USAGE = "usage: ghost setup bromigos [--company NAME] [--switch-network] [--no-network] [--no-tools] [--share-messages] [--store keyring|file]"

// The account's own site beside its sign-in service: auth.<domain> signs in, account.<domain> is the account.
export const accountSiteOf = (env = process.env) => trim(env.BROMIGOS_ACCOUNT_URL) || issuerOf(env).replace("://auth.", "://account.")

// What an account with no lab of its own is told: its own models, its own accounts.
export const OWN_ACCOUNTS = [
  "",
  "You are signed in. Now connect your own models; ghost uses only what you connect:",
  "  each kind, one at a time                       ghost setup accounts",
  "  Ollama, LM Studio or vLLM on your computers    ghost setup --scan",
  "  a gateway or server of your own                ghost setup --gateway <url>",
  "  an API key of your own (or anthropic, gemini)  ghost setup accounts --key openai",
  "Then: cd your-project && ghost",
].join("\n")

// What `account.history` sends, said when it is on.
export const HISTORY_WORDS = [
  "What goes up, to your lab's store: your messages, the answers, tool calls with their input and output, and",
  "subagents. Of ghost's sessions, and of Claude Code and Codex sessions in your companies' folders that you",
  "continued in ghost or worked in during the last 30 days. A personal folder's never. Only your account reads",
  'them back. Take one off: ghost history <session> --forget. Turn it off: "history": false under "account" in ghost.json.',
]

class Step extends Error {}

// A JSON call with the account's token: { status, body }; status 0 when nothing answered.
async function call(url, { token, method = "GET", body, fetchImpl = fetch, timeoutMs = 15_000 } = {}) {
  try {
    const answer = await fetchImpl(url, {
      method,
      redirect: "error",
      headers: { accept: "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    })
    return { status: answer.status, body: await answer.json().catch(() => null) }
  } catch {
    return { status: 0, body: null }
  }
}

// ------------------------------------------------------------------ the network

const onPath = (name, env) => (env.PATH || "").split(path.delimiter).filter(Boolean).map((dir) => path.join(dir, name)).find((file) => fs.existsSync(file)) ?? null

// The Tailscale program here, or null. On a Mac the app holds it; TAILSCALE_BE_CLI keeps that from opening the app.
export function tailscaleProgram({ env = process.env, platform = process.platform, macApp = MAC_TAILSCALE } = {}) {
  return onPath("tailscale", env) ?? (platform === "darwin" && fs.existsSync(macApp) ? macApp : null)
}

export function networkState(program, { env = process.env, run = spawnSync } = {}) {
  const ask = (args) => {
    const result = run(program, args, { encoding: "utf8", env: { ...env, TAILSCALE_BE_CLI: "1" }, timeout: 15_000 })
    try {
      return result.status === 0 ? JSON.parse(result.stdout) : null
    } catch {
      return null
    }
  }
  const status = ask(["status", "--json"])
  const prefs = ask(["debug", "prefs"])
  return { state: status?.BackendState ?? null, server: trim(prefs?.ControlURL) || null, loggedOut: prefs?.LoggedOut !== false }
}

// Runs `tailscale login` against the lab's server, opening the page it prints. Resolves to { code, said }.
function networkLogin(program, server, { env, open, log, start = spawn }) {
  return new Promise((resolve) => {
    const child = start(program, ["login", `--login-server=${server}`, "--accept-routes=false"], { env: { ...env, TAILSCALE_BE_CLI: "1" }, stdio: ["ignore", "pipe", "pipe"] })
    let said = ""
    let opened = false
    const read = (chunk) => {
      said += chunk
      const page = said.match(/https:\/\/[^\s"']+/)?.[0]
      // Only the lab's own server's page is opened.
      if (page && !opened && said.slice(said.indexOf(page) + page.length).match(/\s/) && page.startsWith(`${server}/`)) {
        opened = true
        log(`To let this computer onto the network, approve it here (you are signed in already): ${page}`)
        open(page)
      }
    }
    child.stdout?.on("data", read)
    child.stderr?.on("data", read)
    child.on("error", (error) => resolve({ code: 127, said: error.message }))
    child.on("close", (code) => resolve({ code: code ?? 1, said }))
  })
}

async function joinNetwork(lab, { env, platform, log, open, run, start, sleep, answers, switchNetwork, macApp, waitMs }) {
  let program = tailscaleProgram({ env, platform, macApp })
  if (!program) {
    if (platform !== "darwin") throw new Step("Tailscale is not installed here. Install it from your system's packages, start it (sudo systemctl enable --now tailscaled), and run this again")
    const brew = onPath("brew", env)
    if (brew) {
      log("Installing Tailscale, which joins your lab's private network. macOS asks for your password.")
      run(brew, ["install", "--cask", "tailscale-app"], { stdio: "inherit", env })
      program = tailscaleProgram({ env, platform, macApp })
      if (!program) throw new Step("Tailscale did not install. Install it from https://tailscale.com/download/mac and run this again")
    } else {
      open(TAILSCALE_PKG)
      throw new Step(`Tailscale is needed for your lab's private network. Its installer is downloading in your browser (${TAILSCALE_PKG}): open it, then run this again`)
    }
  }
  let now = networkState(program, { env, run })
  if (platform === "darwin" && (!now.state || now.state === "NoState")) {
    log("Starting Tailscale. If macOS asks to allow its network extension or a VPN, allow it: System Settings opens on the right page.")
    run("open", ["-a", "Tailscale"], { env, timeout: 15_000 })
    for (const until = Date.now() + waitMs; Date.now() < until && (!now.state || now.state === "NoState"); now = networkState(program, { env, run })) await sleep(2000)
    if (!now.state || now.state === "NoState") throw new Step("Tailscale is installed but not running yet. Allow it in System Settings (Privacy & Security, or VPN), then run this again")
  }
  if (!now.state) throw new Step("Tailscale is installed but not running: sudo systemctl enable --now tailscaled, then run this again")
  if (now.server === lab.login_server && !now.loggedOut) {
    // Ours already, only switched off.
    if (now.state !== "Running") run(program, ["up", `--login-server=${lab.login_server}`, "--accept-routes=false"], { stdio: "inherit", env: { ...env, TAILSCALE_BE_CLI: "1" }, timeout: waitMs })
  } else {
    if (!now.loggedOut && now.server && now.server !== lab.login_server && !switchNetwork)
      throw new Step("this computer's Tailscale is on another network. To add your lab's and switch to it, run this again with --switch-network (the other one stays in Tailscale's account list)")
    const login = await networkLogin(program, lab.login_server, { env, open, log, start })
    if (login.code !== 0) {
      const why = /access denied|permission denied|must be root|operator/i.test(login.said)
        ? `Tailscale takes this only from an administrator here: sudo tailscale login --login-server=${lab.login_server} --operator=$USER, then run this again`
        : `the network did not take this computer (${login.said.trim().split("\n").at(-1)?.slice(0, 200) || `tailscale exit ${login.code}`})`
      throw new Step(why)
    }
  }
  for (const until = Date.now() + waitMs; Date.now() < until; await sleep(1500)) if (await answers()) return
  throw new Step(`this computer is on the network, but ${new URL(lab.store).host} does not answer yet. Run this again in a minute`)
}

// ------------------------------------------------------------------ this computer's hand-off key

// This computer's name as your companies see it beside its key.
export const computerName = (name = os.hostname()) => name.replace(/\.local$/, "").replace(/[^A-Za-z0-9 ._-]/g, "-").replace(/^[^A-Za-z0-9]+/, "").slice(0, 60) || "computer"

// Registers a public hand-off key for each company given: [{ company, status }], status "registered", "kept",
// "full", "not_owner" or "failed".
export async function registerHandoffKey({ store, token, key, name = computerName(), companies, fetchImpl = fetch }) {
  const done = []
  for (const company of companies) {
    const answer = await call(`${store}/v1/t/${encodeURIComponent(company)}/own/handoff-keys`, { token, method: "POST", body: { key, name }, fetchImpl })
    done.push({ company, status: answer.status === 200 ? (answer.body?.status ?? "registered") : answer.status === 409 ? "full" : answer.status === 403 ? "not_owner" : "failed" })
  }
  return done
}

export const ownedBy = (me) => (Array.isArray(me?.tenants) ? me.tenants : []).filter((tenant) => tenant?.role === "owner" && COMPANY.test(tenant.slug ?? "")).map((tenant) => tenant.slug)

// ------------------------------------------------------------------ your companies' tools

const appleSilicon = () => process.arch === "arm64" || spawnSync("sysctl", ["-n", "hw.optional.arm64"], { encoding: "utf8" }).stdout?.trim() === "1"

// Installs bromigos-mcp when this version is not here, has you allow it, and checks it reads your companies.
// Resolves to { command } once it does, or { declined: true }; throws with what went wrong.
async function companyTools({ store, companies, home, env, run, fetchImpl, log, release }) {
  const program = path.join(home, ".local", "bin", "bromigos-mcp")
  const ask = (args, options = {}) => run(program, args, { encoding: "utf8", env: { ...env, BROMIGOS_STORE_URL: store }, ...options })
  if (!fs.existsSync(program) || !fs.existsSync(path.join(home, ".local", "share", "bromigos-mcp", release.version, "bromigos-mcp"))) {
    let script
    try {
      const answer = await fetchImpl(release.url, { signal: AbortSignal.timeout(60_000) })
      if (!answer.ok) throw new Error(`HTTP ${answer.status}`)
      script = Buffer.from(await answer.arrayBuffer())
    } catch (failure) {
      throw new Error(`the installer did not download (${failure.message})`)
    }
    if (createHash("sha256").update(script).digest("hex") !== release.sha256) throw new Error("the installer is not the one this ghost expects, so it was not run")
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-tools-"))
    try {
      const file = path.join(dir, "install.sh")
      fs.writeFileSync(file, script, { mode: 0o600 })
      const made = run("/bin/sh", [file], { encoding: "utf8", env, timeout: 600_000 })
      if (made.status !== 0) throw new Error(lastLine(made) || "the installer failed")
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
  log("Connecting your companies' tools. If the browser asks whether they may act as you, choose Allow.")
  const connected = ask(["connect"], { stdio: ["ignore", "inherit", "pipe"] })
  if (connected.status === 3) return { declined: true }
  if (connected.status !== 0) throw new Error(connected.status === 5 ? "nobody answered the page in the browser" : lastLine(connected) || "they did not connect")
  const checked = ask(["check", "--delegation", ...(companies.length ? ["--companies", companies.join(",")] : [])], { timeout: 60_000 })
  if (checked.status !== 0) throw new Error(lastLine(checked) || "they cannot read your companies")
  return { command: [program, "serve", "--delegation"] }
}

const lastLine = (result) => `${result.stderr ?? ""}`.trim().split("\n").at(-1).slice(0, 200)

// ------------------------------------------------------------------ the command

// env, fetchImpl, run (spawnSync), start (spawn), open (a page in the browser) and sleep are the tests' to
// replace. saveGateway({ url, key, store }) keeps the gateway as `ghost setup --gateway` does. handoffKey() ->
// this computer's public hand-off key.
export async function computerCommand(args, {
  configFile, readConfig, writeConfig, saveGateway, handoffKey, ownAccounts = () => (log(OWN_ACCOUNTS), 0),
  env = process.env, platform = process.platform, fetchImpl = fetch, run = spawnSync, start = spawn, open = openPage({ env, platform }), macApp = MAC_TAILSCALE,
  home = env.HOME || os.homedir(), silicon = appleSilicon, toolsRelease = COMPANY_TOOLS,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), waitMs = 120_000, log = console.log, error = console.error,
}) {
  const options = { company: null, store: null, switchNetwork: false, network: true, tools: true, shareMessages: false }
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--switch-network") options.switchNetwork = true
    else if (args[i] === "--no-network") options.network = false
    else if (args[i] === "--no-tools") options.tools = false
    else if (args[i] === "--share-messages") options.shareMessages = true
    else if (args[i] === "--company" && COMPANY.test(args[i + 1] ?? "")) options.company = args[++i]
    else if (args[i] === "--store" && ["keyring", "file"].includes(args[i + 1])) options.store = args[++i]
    else return error(COMPUTER_USAGE), 2
  }
  const missing = []
  const done = (what) => log(`  ✓ ${what}`)
  const later = (what) => (missing.push(what), log(`  ✗ ${what}`))
  const kept = keptSignIn({ configFile, store: options.store, env })
  const lockFile = path.join(path.dirname(configFile), "sign-in.lock")
  const token = async () => {
    const got = await currentToken({ kept, lockFile, env, fetchImpl })
    if (!got.token) throw new Step(got.message ?? "the sign-in did not hold: run this again")
    return got.token
  }
  try {
    // 1. your account
    let got = await currentToken({ kept, lockFile, env, fetchImpl })
    if (!got.token && got.why === "unreachable") throw new Step(`${got.message}. Check this computer is online, then run this again`)
    if (!got.token) {
      const signed = await signIn({
        kept, lockFile, env, fetchImpl, sleep,
        afterWrite: () => {
          if (!keepInOneStore({ kept, configFile, env })()) log("  - your login keyring kept an older sign-in it would not clear; it signs nothing for your builders")
        },
        show: ({ url, code, complete }) => {
          log(`Sign in to your Bromigos account in the browser and approve the code ${code}: ${complete || url}`)
          open(complete || url)
        },
      })
      got = { name: signed.name }
    }
    done(`signed in as ${got.name || "your Bromigos account"}`)

    // 2. your lab
    const found = await call(`${accountSiteOf(env)}/api/me/labs`, { token: await token(), fetchImpl })
    if (found.status !== 200) throw new Step(`the account service did not say which lab is yours (${found.status ? `HTTP ${found.status}` : "no answer"}): run this again in a minute`)
    const labs = (found.body?.labs ?? []).filter((lab) => COMPANY.test(lab?.company ?? "") && ORIGIN.test(lab.login_server ?? "") && ORIGIN.test(lab.store ?? ""))
    // Not everyone has a lab, and nobody is offered someone else's: they connect what is their own.
    if (!labs.length) return ownAccounts()
    const named = labs.filter((lab) => !options.company || lab.company === options.company)
    if (named.length !== 1) throw new Step(`which lab? Run this again with --company, one of: ${labs.map((lab) => lab.company).join(", ")}`)
    const [lab] = named

    // 3. the network
    const answers = async () => (await call(`${lab.store}/v1/keys`, { fetchImpl, timeoutMs: 5000 })).status === 200
    if (!(await answers())) {
      if (!options.network) throw new Step("your lab does not answer from here, and --no-network leaves joining its network to you")
      await joinNetwork(lab, { env, platform, log, open, run, start, sleep, answers, switchNetwork: options.switchNetwork, macApp, waitMs })
    }
    done(`on ${lab.name || lab.company}'s private network`)

    // 4. the models
    const gateway = await call(`${lab.store}/v1/me/gateway`, { token: await token(), method: "POST", body: {}, fetchImpl })
    if (gateway.status === 200 && /^https:\/\//.test(gateway.body?.gateway?.url ?? "") && gateway.body.gateway.key) {
      try {
        const saved = await saveGateway({ url: gateway.body.gateway.url, key: gateway.body.gateway.key, store: options.store })
        done(`your lab's models: ${saved.models.length} on ${new URL(saved.url).host}`)
      } catch (failure) {
        later(`your lab's models: ${failure.message}`)
      }
    } else later(gateway.status === 404 ? "your lab's models: the lab gives this account no gateway yet (your own: ghost setup --gateway <url>)" : `your lab's models: the lab did not give them (${gateway.status ? `HTTP ${gateway.status}` : "no answer"})`)

    // 5. your sessions
    const config = readConfig()
    if (config.account === false) log('  - your sessions stay on this computer (ghost.json "account" is false)')
    else {
      const transcripts = config.account?.transcripts ?? true
      // Whoever keeps their words here keeps the rest here too.
      const history = config.account?.history ?? transcripts
      const messages = config.account?.messages ?? transcripts
      const next = { ...config, account: { ...(config.account ?? {}), store: lab.store, transcripts, history, messages, ...(options.shareMessages ? { localMessages: true } : {}) }, company: config.company ?? lab.company }
      if (JSON.stringify(next) !== JSON.stringify(config)) writeConfig(next)
      if (history) {
        done("your sessions show in BRODEC, and ghost continue has them whole on your other computers")
        for (const line of HISTORY_WORDS) log(`      ${line}`)
      } else done(transcripts ? "your sessions show in BRODEC, and ghost continue has their words on your other computers" : 'your sessions show in BRODEC; their words stay here ("transcripts" is false)')
      if (messages) {
        done("your company's ghosts and VECTOR can write to your ghost sessions, and get an answer")
        for (const line of MESSAGES_WORDS) log(`      ${line}`)
      }
      if (next.account.localMessages) {
        done("the messages between your coding sessions on this computer show in BRODEC as well")
        for (const line of SHARED_WORDS) log(`      ${line}`)
      }
    }

    // 6. hand-offs
    const me = await call(`${lab.store}/v1/me`, { token: await token(), fetchImpl })
    const companies = ownedBy(me.body)
    const results = companies.length ? await registerHandoffKey({ store: lab.store, token: await token(), key: handoffKey(), companies, fetchImpl }) : []
    const good = results.filter((result) => ["registered", "kept"].includes(result.status)).map((result) => result.company)
    if (good.length) done(`this computer may hand sessions to ${good.join(", ")}`)
    if (me.status !== 200 || results.length !== good.length)
      later(`handing sessions over: ${results.filter((result) => !good.includes(result.company)).map((result) => (result.status === "full" ? `${result.company} has as many computers as it may` : `${result.company} did not take this computer's key`)).join("; ") || "the lab did not say which companies are yours"}`)

    // 7. your companies' tools
    if (platform === "darwin" && options.tools && me.status === 200) {
      if (!silicon()) log("  - your companies' tools need a Mac with Apple silicon; everything else works on this one")
      else
        try {
          const tools = await companyTools({ store: lab.store, companies, home, env, run, fetchImpl, log, release: toolsRelease })
          if (tools.declined) log("  - your companies' tools are not connected: you did not allow them. To be asked again, run this again")
          else {
            const now = readConfig()
            const has = now.mcp?.servers?.bromigos
            const server = has ?? { type: "local", command: tools.command, environment: { BROMIGOS_STORE_URL: lab.store } }
            // The list an older ghost wrote gets `read` too; one the person changed stays theirs.
            if (!has || JSON.stringify(has.readOnlyTools) === '["flow","search"]')
              writeConfig({ ...now, mcp: { ...(now.mcp ?? {}), servers: { ...(now.mcp?.servers ?? {}), bromigos: { ...server, readOnlyTools: ["flow", "read", "search"] } } } })
            done("your companies' tickets, sessions and pages are tools in ghost")
          }
        } catch (failure) {
          later(`your companies' tools: ${failure.message}`)
        }
    }
  } catch (failure) {
    error(`ghost setup bromigos: ${failure.message}.`)
    return 3
  }
  if (missing.length) {
    log("\nNot finished: run ghost setup bromigos again for what is marked ✗.")
    return 3
  }
  log("\nReady. Your sessions from your other computers: ghost continue. A new one: cd your-project && ghost")
  return 0
}

// Opens a web page in the person's browser, quietly: the address is printed too, for a computer with no screen or
// a browser that didn't come up. Only an http(s) address is opened, never a file or another program's link. Answers
// whether it asked the browser (`start` is the tests' to replace).
export function openPage({ env = process.env, platform = process.platform, start = spawn } = {}) {
  return (url) => {
    const program = platform === "darwin" ? "open" : env.DISPLAY || env.WAYLAND_DISPLAY ? "xdg-open" : null
    let page = null
    try {
      page = new URL(url)
    } catch {}
    if (!program || !page || !["https:", "http:"].includes(page.protocol)) return false
    try {
      start(program, [page.href], { env, stdio: "ignore", detached: true }).on("error", () => {}).unref()
      return true
    } catch {
      return false
    }
  }
}
