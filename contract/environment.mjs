// What a job's programs can see of ghost's keys, through the real `ghost` command and a real OpenCode, on every way
// into a session: `ghost run`, the terminal screen, and `ghost serve` with a session started over the control socket
// (how BRODEC starts one). The gateway and a named server each answer only to their own key, so the session working
// at all shows the keys arrive; a shell, a monitor and an MCP server then look for them (environment-probe.mjs).
//
//   node contract/environment.mjs [pin|latest|dev] [--keep]

import { spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { request, controlPaths } from "../packages/control/src/index.js"
import { isKeyName } from "../packages/keys/src/index.js"
import { startFakeModel } from "./fake-model.mjs"
import { installHost } from "./host.mjs"

const HERE = path.dirname(fileURLToPath(import.meta.url))
// GHOST_UNDER_TEST: another checkout's bin/ghost.mjs, to compare with.
const GHOST = process.env.GHOST_UNDER_TEST || path.join(HERE, "..", "bin", "ghost.mjs")
const PROBE = path.join(HERE, "environment-probe.mjs")
const secret = (name) => `sk-${name}-${crypto.randomBytes(16).toString("hex")}`
const text = (message) => (typeof message?.content === "string" ? message.content : (message?.content ?? []).map((part) => part?.text ?? "").join("\n"))

// The Lead hands the probe to the Builder; the Builder runs it in a shell, then in a monitor. With the keys kept where
// ghost keeps them, the probe also prints them at the end, as a program that found them would: every request to a
// model is searched for them (a tool's result and a monitor's message reach it with them blanked). OpenCode's own
// database keeps a running program's output as it comes, before any plugin sees it, so there the printed keys are
// left to docs/reference.md ("What this can't do"); with the keys from the environment the probe prints nothing, and
// the database is held to holding none.
const toModel = []
const monitorSeen = { blanked: false }
// Every request either stand-in model got, refused ones too, as it came: each key, as it is or escaped any way JSON can
// write it (its strings decoded), counts as sent.
const inspector = (secrets) => (raw) => {
  // Every JSON string literal on its own (a name, a value, a duplicated property's too), decoded.
  const decoded = (raw.match(/"(?:[^"\\]|\\.)*"/g) ?? [])
    .map((literal) => {
      try {
        return JSON.parse(literal)
      } catch {
        return ""
      }
    })
    .join("\n")
  for (const [name, value] of Object.entries(secrets)) if (raw.includes(value) || decoded.includes(value)) toModel.push(name)
}
const script = (dir, secrets = {}) => (body) => {
  for (const message of body.messages ?? []) {
    const said = typeof message?.content === "string" ? message.content : JSON.stringify(message?.content ?? "")
    if (said.includes("<monitor") && said.includes("PROBED [key held by ghost]")) monitorSeen.blanked = true
  }
  const system = (body.messages ?? []).filter((m) => m.role === "system").map(text).join("\n")
  const convo = (body.messages ?? []).filter((m) => m.role !== "system")
  const tools = (body.tools ?? []).map((tool) => tool.function?.name ?? tool.name)
  if (!tools.length) return { text: "Environment session" }
  const results = convo.filter((m) => m.role === "tool").length
  const command = (where) => `"${process.execPath}" "${PROBE}" ${where} "${dir}"`
  if (system.includes("You are the Lead")) {
    if (convo.map(text).join("\n").includes("BUILDER-DONE")) return { text: "LEAD-DONE" }
    if (results) return { text: "Waiting for the Builder." }
    return { tool: { name: "delegate", args: { job: "builder", goal: "Run the environment probe.", deliverable: "One line.", scope: "This folder.", check: "The probe ran.", stopWhen: "After it." } } }
  }
  if (results === 0) return { tool: { name: "shell", args: { command: command("shell"), description: "Run the probe" } } }
  if (results === 1 && tools.includes("monitor")) return { tool: { name: "monitor", args: { action: "start", command: command("monitor"), description: "Run the probe in a monitor" } } }
  return { text: "BUILDER-DONE" }
}

const until = async (check, timeout) => {
  for (const end = Date.now() + timeout; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 200))) if (await check()) return true
  return false
}

async function wayIn(name, { binary, start, keyIn }) {
  const home = fs.mkdtempSync(path.join(process.env.CONTRACT_TMP ?? os.tmpdir(), "ghost-env-"))
  const dir = path.join(home, "probe")
  const project = path.join(home, "project")
  const runtime = fs.mkdtempSync("/tmp/ge-") // a short path, for the sockets
  for (const folder of [dir, project, path.join(home, "config", "ghost-shift")]) fs.mkdirSync(folder, { recursive: true })
  const secrets = { gateway: secret("gateway"), desk: secret("desk"), tickets: secret("tickets"), account: secret("account") }
  fs.writeFileSync(path.join(dir, "secrets.json"), JSON.stringify(secrets))
  toModel.length = 0
  const lateLeak = []
  monitorSeen.blanked = false
  const gateway = await startFakeModel({ key: secrets.gateway, answer: script(dir, secrets), models: ["chatgpt-main"], inspect: inspector(secrets) })
  const desk = await startFakeModel({ key: secrets.desk, answer: script(dir, secrets), models: ["desk-model"], inspect: inspector(secrets) })
  const kept = path.join(home, "config", "ghost-shift")
  fs.writeFileSync(path.join(kept, "ghost.json"), JSON.stringify({
    gateway: { url: gateway.url, key: "file" },
    servers: { desk: { url: desk.url, key: "file" } },
    fallover: { chains: { builder: ["desk/desk-model"] } },
    tickets: { url: "http://127.0.0.1:9", companies: path.join(kept, "companies.json"), key: "file" },
    mcp: { servers: { probe: { type: "local", command: [process.execPath, PROBE, "mcp", dir, "mcp"] } } },
    mirror: false,
  }))
  fs.writeFileSync(path.join(kept, "companies.json"), JSON.stringify({ companies: {} }))
  const env = { PATH: process.env.PATH, HOME: home, TERM: "xterm-256color", LANG: "C.UTF-8", TMPDIR: os.tmpdir(), XDG_CONFIG_HOME: path.join(home, "config"), XDG_DATA_HOME: path.join(home, "data"), XDG_STATE_HOME: path.join(home, "state"), XDG_CACHE_HOME: path.join(home, "cache"), XDG_RUNTIME_DIR: runtime, GHOST_OPENCODE: binary, GHOST_MIRROR: "off", PROBE_KEPT: "yours", PROBE_PRINTS: keyIn === "file" ? "1" : "", BROMIGOS_TOKEN: secrets.account }
  if (keyIn === "file") for (const [file, value] of [["gateway.key", secrets.gateway], ["server-desk.key", secrets.desk], ["tickets.key", secrets.tickets]]) fs.writeFileSync(path.join(kept, file), value, { mode: 0o600 })
  else Object.assign(env, { GHOST_GATEWAY_KEY: secrets.gateway, GHOST_SERVER_DESK_KEY: secrets.desk, GHOST_TICKETS_KEY: secrets.tickets })

  const log = fs.openSync(path.join(home, "ghost.log"), "w")
  const child = spawn(...start(env, dir), { cwd: project, env, stdio: ["pipe", log, log], detached: true })
  const problems = []
  const read = (where) => {
    try {
      return JSON.parse(fs.readFileSync(path.join(dir, `${where}.json`), "utf8"))
    } catch {
      return null
    }
  }
  try {
    if (name === "serve") {
      const control = controlPaths({ XDG_RUNTIME_DIR: runtime }).control
      const up = await until(async () => (await request(control, "hello", {}).catch(() => null))?.ok, 60_000)
      const started = up && (await request(control, "session.start", { folder: project, job: "lead", mode: "auto", text: "Probe the environment." }))
      if (!started?.ok) problems.push(`no session started: ${started?.error?.message ?? "no control socket"}`)
    }
    const answered = () => gateway.requests.some((entry) => entry.answer?.text === "LEAD-DONE")
    if (!(await until(answered, 120_000))) problems.push(`the session did not finish (gateway ${gateway.requests.length} answered, ${gateway.refused.length} refused; desk ${desk.requests.length} answered, ${desk.refused.length} refused)`)
    const leak = []
    for (const where of ["mcp", "shell", "monitor"]) {
      const seen = (await until(() => read(where), 15_000)) && read(where)
      if (!seen) problems.push(`the ${where} probe did not run`)
      else {
        if (seen.kept !== "yours") problems.push(`the ${where} lost the rest of the environment`)
        leak.push(...seen.found.map((entry) => `${where}: ${entry}`))
      }
    }
    // The monitor's message did reach the model, blanked (so a key's absence below means something); then every
    // request so far is judged, the late ones too.
    if (keyIn === "file" && !(await until(() => monitorSeen.blanked, 30_000))) problems.push("the monitor's output never reached the model with the keys blanked")
    // Nothing ghost or OpenCode wrote holds a key either (the key files themselves aside).
    const walk = (folder) => fs.readdirSync(folder, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(path.join(folder, entry.name)) : entry.isFile() ? [path.join(folder, entry.name)] : []))
    for (const file of walk(home)) {
      if (/\.key$|secrets\.json(\.env)?$/.test(file)) continue
      // OpenCode's database, which holds a program's output and your plans: yours alone to read.
      if (/\/ghost\.db(-wal|-shm|-journal)?$/.test(file) && process.platform !== "win32") {
        try {
          if (fs.statSync(file).mode & 0o077) problems.push(`${path.relative(home, file)} can be read by others (${(fs.statSync(file).mode & 0o777).toString(8)})`)
        } catch {}
      }
      if (keyIn === "file" && /\/ghost\.db(-wal|-shm|-journal)?$/.test(file)) continue
      // The session still runs: the database's side files come and go under the scan.
      let body
      try {
        body = fs.readFileSync(file)
      } catch (error) {
        if (error.code === "ENOENT") continue
        throw error
      }
      for (const [key, value] of Object.entries(secrets)) if (body.includes(value)) leak.push(`${key} in ${path.relative(home, file)}`)
    }
    // The model requests are judged in `finally`, after the models close (lateLeak): read when the result is used.
    return { name, keyIn, problems, get leak() { return [...leak, ...lateLeak] }, get ok() { return !this.problems.length && !this.leak.length } }
  } finally {
    try {
      process.kill(-child.pid, "SIGTERM")
    } catch {}
    await until(() => child.exitCode !== null || child.signalCode !== null, 8000)
    try {
      process.kill(-child.pid, "SIGKILL")
    } catch {}
    // Ended, not only told to: its folders are deleted below.
    await until(() => child.exitCode !== null || child.signalCode !== null, 5000)
    await Promise.all([gateway.close(), desk.close()])
    // Every request the models got, the ones during teardown included, judged once nothing more can come.
    for (const key of new Set(toModel)) lateLeak.push(`${key} reached the model in a tool's output`)
    fs.closeSync(log)
    fs.rmSync(runtime, { recursive: true, force: true, maxRetries: 5 })
    if (process.argv.includes("--keep")) console.log(`kept ${home}`)
    else fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
}

const { binary, version } = installHost(process.argv.slice(2).find((arg) => !arg.startsWith("--")) ?? "pin")
const quote = (value) => `'${value}'`
const ghost = (...args) => () => [process.execPath, [GHOST, ...args]]
// A terminal of 40 by 120, where ghost is typed as a person does it: with its keys for that one command, so the
// terminal and the shell never hold them (a key exported in a shell is in that shell's own /proc entry).
const onATerminal = (env, dir) => {
  const keys = Object.keys(env).filter(isKeyName)
  const file = path.join(dir, "secrets.json.env")
  fs.writeFileSync(file, keys.map((name) => `export ${name}=${quote(env[name])}\n`).join(""), { mode: 0o600 })
  for (const name of keys) delete env[name]
  const typed = `stty rows 40 cols 120; . ${quote(file)}; exec ${quote(process.execPath)} ${quote(GHOST)} --prompt 'Probe the environment.'`
  return process.platform === "darwin" ? ["script", ["-q", "/dev/null", "sh", "-c", typed]] : ["script", ["-qec", typed, "/dev/null"]]
}
const ways = [
  ["run", ghost("run", "Probe the environment.")],
  ["terminal", onATerminal],
  ["serve", ghost("serve", "--port", "0")],
]
let failed = 0
const only = process.env.ONLY
for (const keyIn of ["file", "environment"])
  for (const [name, start] of ways.filter(([way]) => !only || way === only)) {
    const result = await wayIn(name, { binary, start, keyIn })
    if (!result.ok) failed++
    console.log(`${result.ok ? "PASS" : "FAIL"}  ghost ${name}, keys from ${keyIn === "file" ? "where ghost keeps them" : "the environment"}: a job's shell, monitor and MCP server hold none of them, OpenCode's /proc is closed to them, and the model never gets one back${result.ok ? "" : `\n      ${[...result.problems, ...result.leak].join("\n      ")}`}`)
  }
console.log(`environment ${failed ? `FAILED (${failed} of ${ways.length * 2})` : "passed"} on OpenCode ${version}`)
process.exitCode = failed ? 1 : 0
