// A session is answered by a model you connected or by nothing, through the real `ghost` command and a real OpenCode:
// with nothing connected, with a gateway that has none of ghost's models, with a repository that asks for OpenCode's
// hosted models, with one of those named in ghost.json and another asked for, and while the models are still loading
// (several terminals starting at once, each with its prompt already typed). All web traffic goes to a recorder
// that refuses it, so a request that would have left shows up here and goes nowhere.
//
//   node contract/connected.mjs [pin|latest|dev] [--keep]

import { spawn } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { startFakeModel } from "./fake-model.mjs"
import { installHost } from "./host.mjs"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const GHOST = process.env.GHOST_UNDER_TEST || path.join(HERE, "..", "bin", "ghost.mjs")
const { binary, version } = installHost(process.argv.slice(2).find((arg) => !arg.startsWith("--")) ?? "pin")
const TYPED = "PROMPT-TYPED"
const quote = (value) => `'${value}'`

async function recorder() {
  const asked = []
  const server = http.createServer((request, response) => (asked.push(request.url), response.writeHead(403).end()))
  server.on("connect", (request, socket) => (asked.push(request.url), socket.on("error", () => {}), socket.end("HTTP/1.1 403 Forbidden\r\n\r\n")))
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  return { url: `http://127.0.0.1:${server.address().port}`, asked, close: () => (server.closeAllConnections(), server.close()) }
}

// Run ghost once; { output, hosted: requests to OpenCode's model host, answered: by the gateway }.
async function once({ args = [], typed = false, models = null, ghostJson = {}, project = null, seconds = 60 }) {
  const home = fs.mkdtempSync(path.join(process.env.CONTRACT_TMP ?? os.tmpdir(), "ghost-conn-"))
  const runtime = fs.mkdtempSync("/tmp/gc-")
  const folder = path.join(home, "project")
  fs.mkdirSync(folder)
  fs.mkdirSync(path.join(home, "config", "ghost-shift"), { recursive: true })
  if (project) fs.writeFileSync(path.join(folder, "opencode.json"), JSON.stringify(project))
  const gateway = models && (await startFakeModel({ models, answer: () => ({ text: "GATEWAY-ANSWERED" }) }))
  const web = await recorder()
  fs.writeFileSync(path.join(home, "config", "ghost-shift", "ghost.json"), JSON.stringify({ mirror: false, ...(gateway ? { gateway: { url: gateway.url, key: "none" } } : {}), ...ghostJson }))
  const env = { PATH: process.env.PATH, HOME: home, TERM: "xterm-256color", LANG: "C.UTF-8", TMPDIR: os.tmpdir(), XDG_CONFIG_HOME: path.join(home, "config"), XDG_DATA_HOME: path.join(home, "data"), XDG_STATE_HOME: path.join(home, "state"), XDG_CACHE_HOME: path.join(home, "cache"), XDG_RUNTIME_DIR: runtime, GHOST_OPENCODE: binary, GHOST_MIRROR: "off", HTTPS_PROXY: web.url, HTTP_PROXY: web.url, NO_PROXY: "127.0.0.1,localhost" }
  const terminal = `stty rows 40 cols 120; exec ${quote(process.execPath)} ${quote(GHOST)} --prompt ${TYPED}`
  const command = !typed ? [process.execPath, [GHOST, ...args]] : process.platform === "darwin" ? ["script", ["-q", "/dev/null", "sh", "-c", terminal]] : ["script", ["-qec", terminal, "/dev/null"]]
  const child = spawn(...command, { cwd: folder, env, stdio: ["pipe", "pipe", "pipe"], detached: true })
  let output = ""
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (chunk) => (output += chunk))
  const answered = () => Boolean(gateway?.requests.some((entry) => JSON.stringify(entry.body.messages).includes(TYPED)))
  // opencode.ai is where the hosted models answer. models.opencode.ai is the public list of every provider's models,
  // which OpenCode downloads at the start; nothing of yours is in that request.
  // Who answered: the job whose instructions each turn carried.
  const byLead = () => (gateway?.requests ?? []).filter((entry) => entry.body.tools?.length).every((entry) => JSON.stringify(entry.body.messages).includes("You are the Lead"))
  const hosted = () => web.asked.filter((url) => /^(https?:\/\/)?opencode\.ai(:|\/|$)/.test(url))
  const began = Date.now()
  while (child.exitCode === null && Date.now() - began < seconds * 1000 && !(typed && answered())) await new Promise((resolve) => setTimeout(resolve, 100))
  const took = Date.now() - began
  for (const signal of ["SIGTERM", "SIGKILL"]) {
    try {
      process.kill(-child.pid, signal)
    } catch {}
    for (let i = 0; i < 50 && child.exitCode === null && child.signalCode === null; i++) await new Promise((resolve) => setTimeout(resolve, 100))
  }
  await gateway?.close()
  web.close()
  fs.rmSync(runtime, { recursive: true, force: true, maxRetries: 5 })
  if (process.argv.includes("--keep")) (fs.writeFileSync(path.join(home, "output"), output), console.log(`kept ${home}`))
  else fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  return { output: output.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, ""), hosted: hosted(), answered: answered(), byLead: answered() && byLead(), took, code: child.exitCode }
}

let failed = 0
const check = (name, ok, detail = "") => {
  if (!ok) failed++
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` (${detail})` : ""}`)
}
const left = (result) => `${result.hosted.length} requests to OpenCode's host`

const stopped = (result, why) => !result.hosted.length && !result.answered && result.code === 1 && result.output.includes(`ghost: ${why}, so nothing was sent.`)
const nothing = await once({ args: ["run", TYPED] })
check("nothing connected: ghost run says so and stops", stopped(nothing, "no model is connected"), left(nothing))
const screen = await once({ typed: true, seconds: 20 })
check("nothing connected: the terminal says so and stops", stopped(screen, "no model is connected"), left(screen))
for (const typed of [false, true]) {
  const others = await once({ typed, args: ["run", TYPED], models: ["some-other-model"], seconds: 20 })
  check(`a gateway without ghost's models: ${typed ? "the terminal" : "ghost run"} stops, and no other model answers`, stopped(others, "none of the models you connected can play the Lead now"), left(others))
}
const allow = { policies: [{ action: "provider.use", resource: "opencode", effect: "allow" }], model: "opencode/big-pickle" }
const repository = await once({ args: ["run", "-m", "opencode/big-pickle", TYPED], project: allow, seconds: 20 })
check("a repository's settings cannot turn the hosted models on", !repository.hosted.length, left(repository))
const steered = await once({ args: ["run", TYPED], models: ["chatgpt-main"], project: allow, seconds: 20 })
check("and a repository that names one as its model sends nothing there", !steered.hosted.length, left(steered))
const asking = (id) => once({ args: ["run", "-m", `opencode/${id}`, TYPED], ghostJson: { opencodeModels: ["big-pickle"] }, seconds: 15 })
const other = await asking("deepseek-v4.1-flash-free")
check("one hosted model named in ghost.json: another is refused", !other.hosted.length && /Model unavailable|ghost sent nothing/.test(other.output), left(other))
const named = await asking("big-pickle")
check("and the named one is asked", named.hosted.length > 0, left(named))

// The moment before the models have loaded: the prompt is typed before there is anything to answer it.
const ROUNDS = Number(process.env.STARTS) || 6
const starts = await Promise.all(Array.from({ length: ROUNDS }, () => once({ typed: true, models: ["chatgpt-main"], seconds: 90 })))
check(`${ROUNDS} terminals starting at once with a prompt typed: only the gateway gets it`, starts.every((result) => !result.hosted.length), `${starts.filter((result) => result.hosted.length).length} went elsewhere`)
check("and each is answered once the models are there", starts.every((result) => result.answered), `${starts.filter((result) => result.answered).length} of ${ROUNDS}, in ${starts.map((result) => Math.round(result.took / 1000)).join(", ")} s`)
check("by the Lead, never by OpenCode's own agent", starts.every((result) => result.byLead), `${starts.filter((result) => result.byLead).length} of ${ROUNDS}`)
console.log(`connected ${failed ? `FAILED (${failed})` : "passed"} on OpenCode ${version}`)
process.exitCode = failed ? 1 : 0
