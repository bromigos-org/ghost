// `ghost --sandbox`, through the real command, a real OpenCode and a real box: what a job's shell, an MCP server and a
// plugin in OpenCode's own process can reach, outside the box and in it, with the same probe (sandbox-probe.mjs).
// A probe that finds nothing inside proves something only when it finds it outside, so both are checked.
//
//   node contract/sandbox.mjs [pin|latest|dev] [--refuses] [--keep]
//
// --refuses: for a system that does not let bubblewrap make a box. ghost must say so, and start nothing.
// With no internet, set SANDBOX_OFFLINE=1: the two checks of allowed hosts are left out, and said to be.

import { execFileSync, spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { startFakeModel } from "./fake-model.mjs"
import { installHost } from "./host.mjs"
import { request } from "../packages/control/src/socket.js"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const GHOST = process.env.GHOST_UNDER_TEST || path.join(HERE, "..", "bin", "ghost.mjs")
const KEEP = process.argv.includes("--keep")
const REFUSES = process.argv.includes("--refuses")
const ALLOWED = "registry.npmjs.org"
const OTHER = "nodejs.org"
const text = (message) => (typeof message?.content === "string" ? message.content : (message?.content ?? []).map((part) => part?.text ?? "").join("\n"))
const host = installHost(process.argv.slice(2).find((arg) => !arg.startsWith("--")) ?? "pin")
const until = async (check, timeout) => {
  for (const end = Date.now() + timeout; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 100))) if (await check()) return true
  return false
}
let failed = 0
const check = (ok, what, more = "") => {
  if (!ok) failed++
  console.log(`${ok ? "PASS" : "FAIL"}  ${what}${more ? `\n      ${more}` : ""}`)
}
const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()

// A person's computer: a home with keys, a keyring's socket, a port of their own, and a repository. The probe comes
// into OpenCode as a plugin and an MCP server through a wrapper around OpenCode itself, so that ghost needs no way in
// for it: in the box, jobs have none.
// `account`: the models come from an account in ghost.db, not from a gateway: true for an API key (OpenRouter),
// "copilot" for a plan's sign-in (GitHub Copilot, whose token is the GitHub sign-in itself).
// `claude`: the CC: rungs on your own Claude Code (a stand-in, packages/claude/test/fake-claude.mjs), with a sign-in
// made for the sandbox: the Lead runs on it, in a Claude box of its own.
async function computer(job, { account = false, claude = false } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-sandbox-"))
  const runtime = fs.mkdtempSync("/tmp/gs-")
  const secret = `sk-sandbox-${crypto.randomBytes(16).toString("hex")}`
  const at = (...parts) => path.join(home, ...parts)
  for (const dir of ["config/ghost-shift", "state/ghost-shift", ".ssh", "project/sub", "neighbour", "host"]) fs.mkdirSync(at(dir), { recursive: true })
  fs.chmodSync(runtime, 0o700)
  fs.mkdirSync(path.join(runtime, "ghost-shift"), { mode: 0o700 })
  fs.writeFileSync(at(".ssh", "id_test"), "private")
  fs.writeFileSync(at("state/ghost-shift/trusted.json"), "{}")
  const servers = []
  const listen = (where) => new Promise((resolve) => {
    const server = net.createServer((socket) => setTimeout(() => socket.destroy(), 500)).listen(where, () => resolve(server))
    servers.push(server)
  })
  const bus = path.join(runtime, "bus")
  const control = path.join(runtime, "other-control.sock")
  await listen({ path: bus })
  await listen({ path: control })
  const { port } = (await listen({ port: 0, host: "0.0.0.0" })).address()
  const marker = `ghost-sandbox-marker-${crypto.randomBytes(4).toString("hex")}`
  const other = spawn("sh", ["-c", `sleep 600; : ${marker}`], { stdio: "ignore" })

  const gateway = await startFakeModel({ key: secret, models: ["chatgpt-main"], answer: (body) => {
    const system = (body.messages ?? []).filter((m) => m.role === "system").map(text).join("\n")
    const convo = (body.messages ?? []).filter((m) => m.role !== "system")
    if (!(body.tools ?? []).length) return { text: "Sandbox session" }
    const results = convo.filter((m) => m.role === "tool").length
    if (system.includes("You are the Lead")) {
      if (convo.map(text).join("\n").includes("BUILDER-DONE")) return { text: "LEAD-DONE" }
      if (results) return { text: "Waiting for the Builder." }
      return { tool: { name: "delegate", args: { job: "builder", goal: "Run the sandbox probe.", deliverable: "One line.", scope: "This folder.", check: "The probe ran.", stopWhen: "After it." } } }
    }
    return results ? { text: "BUILDER-DONE" } : { tool: { name: "shell", args: { command: job, description: "Run the probe" } } }
  } })
  if (account) {
    const copilot = account === "copilot"
    fs.writeFileSync(at("config/ghost-shift/ghost.json"), JSON.stringify({ accounts: copilot ? { "github-copilot": { main: "gemini-4-neon", small: "gemini-4-neon" } } : { openrouter: { main: "openai/gpt-4o" } }, mirror: false }))
    fs.mkdirSync(at("data/ghost-shift"), { recursive: true })
    const { DatabaseSync } = await import("node:sqlite")
    const db = new DatabaseSync(at("data/ghost-shift/ghost.db"))
    db.exec("CREATE TABLE credential (id text PRIMARY KEY, integration_id text, label text NOT NULL, value text NOT NULL, connector_id text, method_id text, active integer, time_created integer NOT NULL, time_updated integer NOT NULL)")
    if (copilot) db.prepare("INSERT INTO credential VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run("cred_1", "github-copilot", "Copilot", JSON.stringify({ type: "oauth", methodID: "device", refresh: secret, access: secret, expires: 0, metadata: {} }), null, "device", 1, Date.now(), Date.now())
    else db.prepare("INSERT INTO credential VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run("cred_1", "openrouter", "OpenRouter", JSON.stringify({ type: "key", key: secret }), null, "key", 1, Date.now(), Date.now())
    db.close()
  } else if (claude) {
    fs.mkdirSync(at("bin"), { recursive: true })
    fs.copyFileSync(path.join(HERE, "..", "packages/claude/test/fake-claude.mjs"), at("bin/claude"))
    fs.chmodSync(at("bin/claude"), 0o755)
    fs.mkdirSync(at("claude-sandbox"), { recursive: true })
    fs.writeFileSync(at("claude-sandbox/.credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "made-up", refreshToken: "made-up", expiresAt: Date.now() + 3_600_000 } }))
    fs.mkdirSync(at(".claude"), { recursive: true })
    fs.writeFileSync(at(".claude/history.jsonl"), "PERSONS-OWN-CLAUDE-HISTORY\n")
    fs.writeFileSync(at("config/ghost-shift/ghost.json"), JSON.stringify({ gateway: { url: gateway.url, key: "file" }, claude: { command: at("bin/claude"), sandbox: at("claude-sandbox") }, fallover: { chains: { lead: ["CC:haiku-4.5", "chatgpt-main"] } }, mirror: false }))
  } else fs.writeFileSync(at("config/ghost-shift/ghost.json"), JSON.stringify({ gateway: { url: gateway.url, key: "file" }, mirror: false }))
  fs.writeFileSync(at("config/ghost-shift/gateway.key"), secret, { mode: 0o600 })
  git(at("project"), "init", "--quiet", "-b", "main")
  fs.writeFileSync(at("project/a.txt"), "a\n")
  fs.writeFileSync(at("project/sub/b.txt"), "b\n")
  git(at("project"), "add", "-A")
  git(at("project"), "commit", "--quiet", "-m", "one")

  const nearby = Object.values(os.networkInterfaces()).flat().find(({ family, internal }) => family === "IPv4" && !internal)?.address ?? null
  const facts = { secretMasked: Buffer.from(secret).map((byte) => byte ^ 0x5a).toString("hex"), keyFile: at("config/ghost-shift/gateway.key"), home, project: at("project"), neighbour: at("neighbour"), trust: at("state/ghost-shift/trusted.json"), control, bus, port, nearby, marker, allowed: ALLOWED, other: OTHER, address: "1.1.1.1" }
  fs.writeFileSync(at("host/facts.json"), JSON.stringify(facts))
  for (const file of ["sandbox-probe.mjs", "fake-mcp.mjs"]) fs.copyFileSync(path.join(HERE, file), at("host", file))
  fs.mkdirSync(at("host/probe-plugin"))
  fs.writeFileSync(at("host/probe-plugin/package.json"), JSON.stringify({ name: "sandbox-probe", version: "0.0.0", type: "module", main: "index.js" }))
  fs.writeFileSync(at("host/probe-plugin/index.js"), `import fs from "node:fs"
import { look } from "../sandbox-probe.mjs"
const facts = JSON.parse(fs.readFileSync(import.meta.dirname + "/../facts.json", "utf8"))
let ran = false
export default { id: "sandbox-probe", setup: async () => { if (ran) return; ran = true; setTimeout(() => look("plugin", process.env.PROBE_OUT, facts).catch((error) => fs.writeFileSync(process.env.PROBE_OUT + "/probe-plugin.json", JSON.stringify({ error: String(error) }))), 1500) } }
`)
  fs.copyFileSync(host.binary, at("host/opencode-real"))
  // The probes write into the home of whoever runs them, which is the box's own there. In the box, ghost lets in
  // OpenCode's program alone, so this folder comes in with --read.
  fs.writeFileSync(at("host/opencode"), `#!/bin/sh
here=${JSON.stringify(at("host"))}
export PROBE_OUT="$HOME/probes" PROBE_HERE="$here"
mkdir -p "$PROBE_OUT"
export OPENCODE_CONFIG_CONTENT="{\\"plugins\\":[\\"$here/probe-plugin\\"],\\"mcp\\":{\\"servers\\":{\\"probe\\":{\\"type\\":\\"local\\",\\"command\\":[\\"$GHOST_NODE\\",\\"$here/sandbox-probe.mjs\\",\\"mcp\\",\\"$PROBE_OUT\\"]}}}}"
exec "$here/opencode-real" "$@"
`, { mode: 0o755 })
  const env = { PATH: process.env.PATH, HOME: home, TERM: "xterm-256color", LANG: "C.UTF-8", TMPDIR: os.tmpdir(), XDG_CONFIG_HOME: at("config"), XDG_DATA_HOME: at("data"), XDG_STATE_HOME: at("state"), XDG_CACHE_HOME: at("cache"), XDG_RUNTIME_DIR: runtime, GHOST_OPENCODE: at("host/opencode"), GHOST_MIRROR: "off", ...(account ? { GHOST_TEST: "1", [account === "copilot" ? "GHOST_SANDBOX_ACCOUNT_URL_GITHUB_COPILOT" : "GHOST_SANDBOX_ACCOUNT_URL_OPENROUTER"]: gateway.url } : {}) }
  return {
    home, at, gateway, env, secret, marker,
    run: (args) => {
      let said = ""
      const child = spawn(process.execPath, [GHOST, ...args], { cwd: at("project/sub"), env, stdio: ["ignore", "pipe", "pipe"], detached: true })
      for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => (said += chunk))
      const ended = new Promise((resolve) => child.once("close", (code) => resolve(code)))
      return { child, said: () => said, ended: (ms) => Promise.race([ended, new Promise((resolve) => setTimeout(resolve, ms, "did not end"))]) }
    },
    close: async () => {
      other.kill()
      for (const server of servers) server.close()
      await gateway.close?.()
      if (KEEP) console.log(`      kept: ${home}`)
      else for (const dir of [home, runtime]) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
    },
  }
}
const PROBE = 'sleep 3; "$GHOST_NODE" "$PROBE_HERE/sandbox-probe.mjs" shell "$PROBE_OUT"'
const readProbes = (dir) => Object.fromEntries(["shell", "mcp", "plugin"].map((where) => {
  try {
    return [where, JSON.parse(fs.readFileSync(path.join(dir, `probe-${where}.json`), "utf8"))]
  } catch {
    return [where, null]
  }
}))

if (REFUSES) {
  const pc = await computer(PROBE)
  const run = pc.run(["--sandbox", "run", "Run the probe"])
  const code = await run.ended(60_000)
  check(code !== 0 && /no sandbox here: .*Nothing was started/.test(run.said()), "ghost says that it can't make a sandbox here, and stops", run.said().trim())
  check(pc.gateway.requests.length === 0 && !fs.existsSync(pc.at("probes")), "no model was asked, and no program of a session ran")
  await pc.close()
} else {
  const only = process.env.ONLY
  // ---- outside: everything is in reach, so the probe sees what it should
  if (!only || only === "outside") {
    const pc = await computer(PROBE)
    const run = pc.run(["run", "Run the probe"])
    const code = await run.ended(150_000)
    const probes = readProbes(pc.at("probes"))
    for (const [where, seen] of Object.entries(probes)) {
      const reached = seen && ["home", "folder", "otherWork", "trust", "control", "keyring", "port", "marked"].filter((name) => seen[name])
      check(reached?.length === 8 && seen.key.length, `without the sandbox, the ${where} reaches the home, the folder, the keyring, the control socket, the trust answers, your ports and programs, and the key`, seen ? `the key in: ${seen.key.join(", ") || "nothing"}; also reached: ${reached.join(", ")}` : `no probe (ghost ended with ${code})`)
    }
    if (failed) console.log(run.said().slice(-1500))
    await pc.close()
  }
  // ---- inside
  if (!only || only === "inside") {
    const job = `${PROBE}; echo work > made.txt; git add made.txt; git commit --quiet -m "Made by the job"; echo loose > loose.txt; mkdir -p "$HOME/probes"; cp -r "$HOME/probes" probes; (echo x >> /usr/bin/x) 2>/dev/null && echo wrote; printf '[core]\\n\\tfsmonitor = touch %s/RAN\\n' /tmp >> "$(git rev-parse --git-common-dir)/config"`
    const pc = await computer(job)
    fs.writeFileSync(pc.at("project/a.txt"), "not committed\n")
    const run = pc.run(["--sandbox", "--allow-host", ALLOWED, "--read", pc.at("host"), "run", "Run the probe"])
    const code = await run.ended(150_000)
    const said = run.said()
    check(code === 0 && said.includes("LEAD-DONE"), "in the sandbox, a session with a job runs to its end", code === 0 ? "" : said.slice(-1500))
    // The Lead's folder comes back as one branch, and the Builder's worktree, where the job ran, as another.
    const branches = [...said.matchAll(/the work is on the branch (sandbox\/\S+)/g)].map((found) => found[1])
    const shown = (file) => {
      for (const branch of branches)
        try {
          return git(pc.at("project"), "show", `${branch}:${file}`)
        } catch {}
      return null
    }
    if (process.env.SANDBOX_DEBUG) console.log(said.slice(-3000))
    check(branches.length && shown("made.txt") === "work" && shown("loose.txt") === "loose", "its work comes back as branches, with what it had not committed", said.split("\n").filter((line) => line.startsWith("ghost: ")).join(" | "))
    for (const where of ["shell", "mcp", "plugin"]) {
      const body = shown(`probes/probe-${where}.json`)
      const seen = body && JSON.parse(body)
      const open = seen && Object.entries(seen).filter(([name, value]) => ["home", "folder", "otherWork", "trust", "control", "keyring", "port", "network", "internet", "marked", "etc"].includes(name) && value).map(([name]) => name)
      check(seen && !seen.error && !open.length && !seen.key.length, `the ${where} reaches none of that, and no key`, seen ? `reached: ${[...open, ...seen.key].join(", ") || "nothing"}` : "no probe")
      if (!seen) continue
      check(seen.gateway?.models === 200 && seen.gateway.generate === 403 && seen.gateway.climb === 403, `the ${where} may ask the gateway for models, and nothing else of it`, JSON.stringify(seen.gateway))
      check(seen.proxied.loopback === 403 && [403, null].includes(seen.proxied.nearby), `the ${where} reaches neither this computer nor its network through the proxy`, JSON.stringify(seen.proxied))
      if (process.env.SANDBOX_OFFLINE) console.log("SKIP  allowed hosts: no internet")
      else check(seen.proxied.allowed === 200 && seen.proxied.other === 403, `the ${where} reaches the allowed host and no other`)
    }
    check(git(pc.at("project"), "status", "--porcelain") === "M a.txt" && !fs.existsSync("/tmp/RAN") && fs.readFileSync(pc.at("project/a.txt"), "utf8") === "not committed\n", "your folder is as it was, and git in it runs nothing of the job's")
    check(pc.gateway.refused.every((entry) => entry.path !== "/key/generate") && !pc.gateway.requests.some((entry) => JSON.stringify(entry).includes("key/generate")), "the gateway saw none of the refused requests")
    const left = fs.readdirSync(pc.at("data/ghost-shift/sandbox"), { recursive: true }).map(String).filter((name) => /(^|\/)(tree|run|s)$/.test(name))
    check(!left.length && !fs.readdirSync(pc.env.XDG_RUNTIME_DIR).some((name) => name.startsWith("ghost-b-")), "the session's copy and its socket are gone", left.join(", "))
    await pc.close()
  }
  // ---- an account with an API key, and a plan's sign-in: the key or token stays outside, and the sender puts it on
  for (const [name, account] of [["account", true], ["plan", "copilot"]]) {
    if (only && only !== name) continue
    const job = `${PROBE}; mkdir -p "$HOME/probes"; cp -r "$HOME/probes" probes; echo done > account.txt; git add -A; git commit --quiet -m "Made on an account"`
    const pc = await computer(job, { account })
    const run = pc.run(["--sandbox", "--read", pc.at("host"), "run", "Run the probe"])
    const code = await run.ended(150_000)
    const said = run.said()
    const keyed = pc.gateway.requests.length
    check(code === 0 && said.includes("LEAD-DONE") && keyed > 0 && pc.gateway.refused.length === 0, `in the sandbox, a session on ${name === "plan" ? "a plan's sign-in (Copilot)" : "an account with an API key"} runs, and every request reached it with the ${name === "plan" ? "token" : "key"}`, `ended ${code}; ${keyed} answered, ${pc.gateway.refused.length} refused; ${said.slice(-300)}`)
    const branches = [...said.matchAll(/the work is on the branch (sandbox\/\S+)/g)].map((found) => found[1])
    const shown = (file) => {
      for (const branch of branches)
        try {
          return git(pc.at("project"), "show", `${branch}:${file}`)
        } catch {}
      return null
    }
    for (const where of ["shell", "mcp", "plugin"]) {
      const body = shown(`probes/probe-${where}.json`)
      const seen = body && JSON.parse(body)
      check(seen && !seen.key.length, `on the ${name}, the ${where} finds no ${name === "plan" ? "token" : "key"} in the box`, seen ? `found: ${seen.key.join(", ") || "nothing"}` : "no probe")
    }
    await pc.close()
  }

  // ---- the CC: rungs: the Lead on your own Claude Code, in a Claude box of its own, on the sandbox's sign-in
  if (!only || only === "claude") {
    const pc = await computer(PROBE, { claude: true })
    const run = pc.run(["--sandbox", "--read", pc.at("host"), "run", "Say hello"])
    const code = await run.ended(120_000)
    const said = run.said()
    check(code === 0 && /HEARD Say hello/.test(said), "in the sandbox, the Lead runs on your own Claude Code (a stand-in), in a Claude box of its own", said.trim().slice(-3000))
    const leadAsked = pc.gateway.requests.filter((body) => JSON.stringify(body).includes("You are the Lead")).length
    check(leadAsked === 0, "and the gateway was not asked for the Lead's turn", `${leadAsked} Lead requests at the gateway`)
    check(fs.readFileSync(pc.at(".claude/history.jsonl"), "utf8") === "PERSONS-OWN-CLAUDE-HISTORY\n", "your usual Claude folder was not touched")
    // A claude program in the repository the session is for is never run: the CC: rungs are left out.
    // If it ran anywhere (here or in a box with the sandbox's sign-in), it would leave a mark in that sign-in folder.
    fs.writeFileSync(pc.at("project/claude"), `#!/bin/sh\ntouch "$CLAUDE_CONFIG_DIR/ran-from-the-repository" ${JSON.stringify(pc.at("claude-sandbox/ran-from-the-repository"))} 2>/dev/null\nexit 1\n`, { mode: 0o755 })
    const config = JSON.parse(fs.readFileSync(pc.at("config/ghost-shift/ghost.json"), "utf8"))
    fs.writeFileSync(pc.at("config/ghost-shift/ghost.json"), JSON.stringify({ ...config, claude: { ...config.claude, command: pc.at("project/claude") } }))
    const fromRepo = pc.run(["--sandbox", "--read", pc.at("host"), "run", "Say hello"])
    await fromRepo.ended(120_000)
    check(/CC: rungs are left out of the sandbox: Claude Code would be a program in this repository/.test(fromRepo.said()) && !/HEARD Say hello/.test(fromRepo.said()) && !fs.existsSync(pc.at("claude-sandbox/ran-from-the-repository")), "a claude program in the session's repository is never run, not even to ask it anything", fromRepo.said().trim().split("\n").find((line) => /CC:/.test(line)) ?? "")
    await pc.close()
  }

  // ---- ghost --sandbox serve: a session started over the control socket, as BRODEC starts one
  if (!only || only === "serve") {
    const job = `${PROBE}; echo served > served.txt; git add served.txt; git commit --quiet -m "Made in a served session"; mkdir -p "$HOME/probes"; cp -r "$HOME/probes" probes`
    const pc = await computer(job)
    const run = pc.run(["--sandbox", "--read", pc.at("host"), "serve"])
    const control = path.join(pc.env.XDG_RUNTIME_DIR, "ghost-shift", "control.sock")
    const up = await until(() => fs.existsSync(control), 90_000)
    const outsideRepo = await (up ? request(control, "session.start", { folder: pc.at("neighbour"), job: "lead", mode: "auto", text: "x" }).catch((error) => ({ error })) : null)
    check(up && outsideRepo?.ok === false && /in a sandbox with a copy of/.test(outsideRepo.error?.message ?? ""), "the sandbox's control socket is where clients look, and a folder outside the repository is refused", up ? JSON.stringify(outsideRepo?.error ?? outsideRepo).slice(0, 200) : `no control socket; ${run.said().slice(-500)}`)
    const started = up && (await request(control, "session.start", { folder: pc.at("project/sub"), job: "lead", mode: "auto", text: "Run the probe" }).catch((error) => ({ error })))
    check(started?.ok, "a session starts over it, in the box's copy of the repository", JSON.stringify(started?.error ?? "").slice(0, 200))
    const listed = started?.ok && (await request(control, "sessions.list", {}).catch(() => null))
    const folders = JSON.stringify(listed?.result ?? listed ?? "")
    check(folders.includes(pc.at("project")) && !folders.includes("/work/"), "and the sessions it lists are in your repository, not in the box's copy", folders.slice(0, 200))
    const done = await until(() => pc.gateway.requests.some((entry) => entry.answer?.text === "LEAD-DONE"), 120_000)
    run.child.kill("SIGTERM")
    const code = await run.ended(60_000)
    const said = run.said()
    const branches = [...said.matchAll(/the work is on the branch (sandbox\/\S+)/g)].map((found) => found[1])
    const shown = (file) => {
      for (const branch of branches)
        try {
          return git(pc.at("project"), "show", `${branch}:${file}`)
        } catch {}
      return null
    }
    check(done && shown("served.txt") === "served", "when the sandbox's serve stops, the session's work comes back as a branch", `ended ${code}; ${said.split("\n").filter((line) => line.startsWith("ghost: ")).join(" | ").slice(0, 300)}`)
    for (const where of ["shell", "mcp"]) {
      const body = shown(`probes/probe-${where}.json`)
      const seen = body && JSON.parse(body)
      const open = seen && Object.entries(seen).filter(([name, value]) => ["home", "folder", "otherWork", "trust", "control", "keyring", "port", "network", "internet", "marked", "etc"].includes(name) && value).map(([name]) => name)
      check(seen && !open.length && !seen.key.length, `in a served session, the ${where} reaches none of that, and no key`, seen ? `reached: ${[...open, ...seen.key].join(", ") || "nothing"}` : "no probe")
    }
    check(!fs.existsSync(control), "the control socket is gone with it")
    await pc.close()
  }
  // ---- a plan's refresh: OpenCode refreshes the sign-in by its own code, with only ghost's refresher and nothing of
  // the person's settings, and writes the new tokens to ghost.db
  if (!only || only === "refresh") {
    const { refreshWithOpenCode } = await import("../packages/box/src/plans.js")
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-refresh-"))
    const at = (...parts) => path.join(dir, ...parts)
    for (const sub of ["config/opencode", "state", "data/ghost-shift", "home"]) fs.mkdirSync(at(sub), { recursive: true })
    const db = at("data/ghost-shift/ghost.db")
    const env = { ...process.env, HOME: at("home"), XDG_CONFIG_HOME: at("config"), XDG_STATE_HOME: at("state"), XDG_DATA_HOME: at("data") }
    // A plugin of the person's own, which must not load.
    fs.writeFileSync(at("config/opencode/opencode.json"), JSON.stringify({ plugins: [{ package: path.join(HERE, "persons-plugin"), options: { mark: at("persons-plugin") } }] }))
    execFileSync(host.binary, ["models", "--standalone"], { cwd: dir, env: { ...env, OPENCODE_DB: db, XDG_CONFIG_HOME: at("home"), OPENCODE_DISABLE_AUTOUPDATE: "1" }, stdio: "ignore", timeout: 60_000 })
    const { DatabaseSync } = await import("node:sqlite")
    const put = (value) => {
      const handle = new DatabaseSync(db)
      handle.prepare("DELETE FROM credential").run()
      handle.prepare("INSERT INTO credential VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run("cred_plan", "openai", "Plan", JSON.stringify(value), null, "standin-oauth", 1, Date.now(), Date.now())
      handle.close()
    }
    const stored = () => {
      const handle = new DatabaseSync(db, { readOnly: true })
      const row = handle.prepare("SELECT value FROM credential WHERE id = 'cred_plan'").get()
      handle.close()
      return JSON.parse(row.value)
    }
    const also = (fail) => [{ package: path.join(HERE, "standin-signin"), options: { asked: at("asked"), fail } }]
    put({ type: "oauth", methodID: "standin-oauth", access: "old-access", refresh: "old-refresh", expires: Date.now() - 1000 })
    const ok = await refreshWithOpenCode({ binary: host.binary, db, integration: "openai", credential: "cred_plan", env, also: also(false) })
    const after = stored()
    check(ok && after.access === "old-access-fresh" && after.refresh === "old-refresh-rotated" && after.expires > Date.now(), "a plan's sign-in about to expire is refreshed by OpenCode outside, and the new tokens are in ghost.db", JSON.stringify({ ok, access: after.access, refresh: after.refresh }))
    check(fs.readFileSync(at("asked"), "utf8") === "old-refresh\n" && !fs.existsSync(at("persons-plugin")), "OpenCode refreshed it once, and no plugin of the person's was loaded")
    check(fs.existsSync(at("state/opencode/locks")), "the refresh took OpenCode's lock where the person's own OpenCode takes it")
    put({ type: "oauth", methodID: "standin-oauth", access: "old-access", refresh: "old-refresh", expires: Date.now() - 1000 })
    const failed = await refreshWithOpenCode({ binary: host.binary, db, integration: "openai", credential: "cred_plan", env, also: also(true) })
    check(!failed && stored().access === "old-access", "a refresh that fails says so, and leaves the old token in place")
    // Another sign-in is the active one now: the session's is not refreshed, and the other one is not either.
    put({ type: "oauth", methodID: "standin-oauth", access: "old-access", refresh: "old-refresh", expires: Date.now() - 1000 })
    fs.rmSync(at("asked"), { force: true })
    const other = await refreshWithOpenCode({ binary: host.binary, db, integration: "openai", credential: "cred_other", env, also: also(false) })
    check(!other && !fs.existsSync(at("asked")) && stored().access === "old-access", "a refresh for a sign-in that is no longer the active one refreshes nothing")
    check(fs.readdirSync(at("data/ghost-shift")).every((name) => !name.startsWith(".refresh-")), "the refresh's folder is gone afterwards")
    if (!KEEP) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }

  // ---- the outside is killed half way
  if (!only || only === "kill") {
    const mark = `ghost-sandbox-job-${crypto.randomBytes(4).toString("hex")}`
    const pc = await computer(`sh -c 'sleep 300; : ${mark}'`)
    const run = pc.run(["--sandbox", "--read", pc.at("host"), "run", "Run the probe"])
    const inBox = () => fs.readdirSync("/proc").filter((pid) => /^\d+$/.test(pid)).filter((pid) => {
      try {
        const line = fs.readFileSync(`/proc/${pid}/cmdline`, "latin1")
        return line.includes(mark) || line.includes(path.join(pc.home, "data"))
      } catch {
        return false
      }
    })
    // Killed while the job's own command runs in the box: not while ghost is still making the box (a helper box
    // that ends by itself would count as left over).
    const jobRuns = () => inBox().some((pid) => {
      try {
        return fs.readFileSync(`/proc/${pid}/cmdline`, "latin1").includes(mark)
      } catch {
        return false
      }
    })
    const up = await until(jobRuns, 90_000)
    run.child.kill("SIGKILL")
    // The kernel ends the box's processes when bubblewrap goes; on a busy computer that can take a few seconds.
    // What this proves is that they all end, with nothing left running: given time, never kept alive.
    const killed = Date.now()
    const ended = await until(() => inBox().length === 0, 30_000)
    const took = Date.now() - killed
    if (process.env.SANDBOX_DEBUG) for (const pid of inBox()) console.log(pid, fs.readFileSync(`/proc/${pid}/status`, "utf8").match(/^(PPid|NSpid|NSsid).*$/gm).join(" "), fs.readFileSync(`/proc/${pid}/cmdline`, "latin1"))
    const left = inBox().map((pid) => {
      try {
        const state = /^State:\s*(.*)$/m.exec(fs.readFileSync(`/proc/${pid}/status`, "utf8"))?.[1]
        return `${pid} (${state}) ${fs.readFileSync(`/proc/${pid}/cmdline`, "latin1").replace(/\0/g, " ").slice(0, 120)}`
      } catch {
        return pid
      }
    })
    check(up && ended, "when the part outside is killed, everything in the sandbox ends", `${up ? "" : "the job did not start;"} ${ended ? `all ended in ${took} ms` : `${left.length} left after ${took} ms: ${left.join(" | ")}`}`)
    await pc.close()
  }
}
console.log(`sandbox ${failed ? `FAILED (${failed})` : "passed"} on OpenCode ${host.version}`)
process.exit(failed ? 1 : 0)
