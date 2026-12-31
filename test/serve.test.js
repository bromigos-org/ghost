// `ghost serve`: OpenCode's server with no screen, a control socket as soon as it listens, no password in
// its output, and the flags each OpenCode command takes.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, it } from "node:test"
import { hostArgs, listeningUrl, maskLine, NO_STANDALONE, warmFolder } from "../bin/serve.mjs"
import { tempDir } from "./temp.js"
import { requireSealed } from "./sealed.js"

// It starts and signals processes: only in CI or a pid namespace of its own.
requireSealed(import.meta.url)

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const GHOST = path.join(ROOT, "bin", "ghost.mjs")

// A stand-in for OpenCode: records its arguments, and for `serve` prints what OpenCode 2.4 prints, then
// answers HTTP and records each request (path, folder, whether the password matched) until it is stopped.
const FAKE = `#!/usr/bin/env node
const fs = require("node:fs"), http = require("node:http")
const log = process.env.FAKE_LOG
fs.appendFileSync(log, JSON.stringify({ argv: process.argv.slice(2) }) + "\\n")
if (process.argv[2] !== "serve" && process.argv[3] !== "serve") process.exit(0)
const want = "Basic " + Buffer.from("opencode:" + process.env.OPENCODE_SERVER_PASSWORD).toString("base64")
const server = http.createServer((req, res) => {
  fs.appendFileSync(log, JSON.stringify({ url: req.url, folder: req.headers["x-opencode-directory"], auth: req.headers.authorization === want }) + "\\n")
  res.writeHead(200, { "content-type": "application/json" }).end("{}")
})
server.listen(0, "127.0.0.1", () => {
  console.log("server listening on http://127.0.0.1:" + server.address().port)
  console.log("server password " + process.env.OPENCODE_SERVER_PASSWORD)
})
process.on("SIGTERM", () => { fs.appendFileSync(log, JSON.stringify({ stopped: "SIGTERM" }) + "\\n"); process.exit(0) })
`

function home() {
  const dir = tempDir("ghost-serve-")
  const bin = path.join(dir, "opencode")
  fs.writeFileSync(bin, FAKE, { mode: 0o755 })
  const env = { PATH: process.env.PATH, HOME: dir, GHOST_OPENCODE: bin, FAKE_LOG: path.join(dir, "log.jsonl"), GHOST_MIRROR: "off" }
  for (const name of ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME", "XDG_RUNTIME_DIR"]) env[name] = path.join(dir, name.toLowerCase())
  fs.mkdirSync(env.XDG_RUNTIME_DIR, { recursive: true, mode: 0o700 })
  return { dir, env, log: () => fs.readFileSync(env.FAKE_LOG, "utf8").trim().split("\n").map((line) => JSON.parse(line)) }
}

function until(check, ms = 15_000) {
  const end = Date.now() + ms
  return new Promise((resolve, reject) => {
    const look = () => {
      let value
      try {
        value = check()
      } catch {}
      if (value) return resolve(value)
      if (Date.now() > end) return reject(new Error("timed out"))
      setTimeout(look, 50)
    }
    look()
  })
}

describe("hostArgs", () => {
  it("gives the TUI and run a private server, and leaves OpenCode's own server commands as they are", () => {
    assert.deepEqual(hostArgs([]), ["--standalone"])
    assert.deepEqual(hostArgs(["/work/app"]), ["--standalone", "/work/app"])
    assert.deepEqual(hostArgs(["run", "hello"]), ["--standalone", "run", "hello"])
    for (const command of ["serve", "acp", "mcp", "debug", "pair", "service"]) {
      assert.ok(NO_STANDALONE.has(command))
      assert.deepEqual(hostArgs([command, "--x"]), [command, "--x"], `${command} refuses --standalone in OpenCode 2.4`)
    }
  })
})

describe("serve output", () => {
  it("reads the address and never passes the password on", () => {
    assert.equal(listeningUrl("server listening on http://127.0.0.1:43253"), "http://127.0.0.1:43253")
    assert.equal(listeningUrl("server password abc"), null)
    assert.equal(maskLine("server password 1NSYeZvlcdwB"), "server password: set (OPENCODE_SERVER_PASSWORD)")
    assert.equal(maskLine("server listening on http://127.0.0.1:1"), "server listening on http://127.0.0.1:1")
  })

  it("asks for the folder with the password until the server answers", async () => {
    const seen = []
    let calls = 0
    const fetchImpl = async (url, init) => {
      seen.push({ url, init })
      return { ok: ++calls > 2, status: 503 }
    }
    const result = await warmFolder("http://h:1", "pw", "/work/app", { waitMs: 1, fetchImpl })
    assert.deepEqual(result, { ok: true })
    assert.equal(seen.length, 3)
    assert.equal(seen[0].url, "http://h:1/api/agent?directory=%2Fwork%2Fapp")
    assert.equal(seen[0].init.headers.authorization, `Basic ${Buffer.from("opencode:pw").toString("base64")}`)
    assert.equal(seen[0].init.headers["x-opencode-directory"], "/work/app")
    const failed = await warmFolder("http://h:1", "pw", "/x", { tries: 2, waitMs: 1, fetchImpl: async () => ({ ok: false, status: 401 }) })
    assert.deepEqual(failed, { ok: false, error: "HTTP 401" })
  })
})

describe("ghost serve", () => {
  it("runs OpenCode's server without --standalone, opens its folder, hides the password, and stops with ghost", async () => {
    const { dir, env, log } = home()
    const folder = fs.mkdtempSync(path.join(dir, "project-"))
    const child = spawn(process.execPath, [GHOST, "serve", "--port", "0"], { env, cwd: folder })
    let stdout = ""
    let stderr = ""
    child.stdout.on("data", (chunk) => (stdout += chunk))
    child.stderr.on("data", (chunk) => (stderr += chunk))
    const exited = new Promise((resolve) => child.on("exit", (code) => resolve(code)))
    const warm = await until(() => log().find((entry) => entry.url?.startsWith("/api/agent")))
    assert.equal(warm.folder, fs.realpathSync(folder))
    assert.equal(warm.auth, true, "ghost chose the password and used it")
    assert.deepEqual(log()[0].argv.slice(0, 1), ["serve"], "no --standalone before serve")
    await until(() => /serving sessions for/.test(stderr))
    // It comes on the other stream, so it may be here a moment later.
    await until(() => /^server password: .*$/m.test(stdout))
    assert.match(stdout, /^server listening on http:\/\/127\.0\.0\.1:\d+$/m)
    assert.match(stdout, /^server password: set \(OPENCODE_SERVER_PASSWORD\)$/m)
    child.kill("SIGTERM")
    await exited
    await until(() => log().some((entry) => entry.stopped === "SIGTERM"))
  })

  it("still starts the TUI with a private server", async () => {
    const { env, log } = home()
    const child = spawn(process.execPath, [GHOST, "run", "hi"], { env: { ...env, GHOST_GATEWAY_URL: "http://127.0.0.1:9/v1", GHOST_GATEWAY_KEY: "none" } })
    await new Promise((resolve) => child.on("exit", resolve))
    assert.deepEqual(log()[0].argv.slice(0, 2), ["--standalone", "run"])
  })

  it("says once how Claude takes over from the ChatGPT plan the Lead runs on", async () => {
    const { env } = home()
    const start = async () => {
      const child = spawn(process.execPath, [GHOST, "run", "hi"], { env: { ...env, GHOST_GATEWAY_URL: "http://127.0.0.1:9/v1", GHOST_GATEWAY_KEY: "none" } })
      let err = ""
      child.stderr.on("data", (chunk) => (err += chunk))
      await new Promise((resolve) => child.on("close", resolve))
      return err
    }
    assert.match(await start(), /^ghost: the Lead runs on your ChatGPT plan.*ghost setup --claude$/m)
    assert.doesNotMatch(await start(), /ghost setup --claude/)
  })

  it("starts nothing when no model is connected, and says what to connect", async () => {
    for (const args of [[], ["run", "hi"]]) {
      const { env } = home()
      const child = spawn(process.execPath, [GHOST, ...args], { env })
      let err = ""
      child.stderr.on("data", (chunk) => (err += chunk))
      assert.equal(await new Promise((resolve) => child.on("close", resolve)), 1)
      assert.match(err, /no model is connected, so nothing was sent[^]*ghost setup accounts/)
      assert.ok(!fs.existsSync(env.FAKE_LOG), "OpenCode never started")
    }
  })
})
