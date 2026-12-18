import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { test } from "node:test"
import { isKeyName, OFFER, offerKeys, withoutKeys } from "../src/index.js"

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src/index.js")
const KEY = "sk-keys-test-0123456789"
const LINUX = { skip: process.platform !== "linux" && "Linux only" }

// A module script in a node of its own, so each has its own store and its own /proc entry.
const script = (body) => ["--input-type=module", "-e", `import * as K from ${JSON.stringify(SRC)}\n${body}`]
const clean = { PATH: process.env.PATH, HOME: os.tmpdir(), TMPDIR: process.env.TMPDIR ?? os.tmpdir() }
const run = (body, env = {}) => new Promise((resolve) => {
  const child = spawn(process.execPath, script(body), { env: { ...clean, ...env } })
  let out = ""
  let err = ""
  child.stdout.on("data", (chunk) => (out += chunk))
  child.stderr.on("data", (chunk) => (err += chunk))
  child.on("close", (status) => resolve({ status, out, err }))
})

test("ghost's keys are known by name, and nothing of yours is", () => {
  for (const name of ["GHOST_GATEWAY_KEY", "GHOST_SERVER_BIG_BOX_KEY", "GHOST_TICKETS_KEY", "LAB_GATEWAY_KEY", "BROMIGOS_TOKEN"]) assert.ok(isKeyName(name), name)
  for (const name of ["OPENAI_API_KEY", "GH_TOKEN", "GHOST_OPENCODE", "PATH"]) assert.ok(!isKeyName(name), name)
  assert.deepEqual(withoutKeys({ PATH: "/bin", GHOST_GATEWAY_KEY: "k", [OFFER]: "x#y", OPENAI_API_KEY: "yours" }), { PATH: "/bin", OPENAI_API_KEY: "yours" })
})

test("an offer is taken once, by the code, and leaves no socket behind", async () => {
  const { offer, close } = await offerKeys({ keys: { GHOST_GATEWAY_KEY: KEY }, routes: [] }, { env: {} })
  const file = offer.split("#")[0]
  assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700)
  assert.ok(!offer.includes(KEY))
  const ask = (code) => new Promise((resolve) => {
    let answer = ""
    const socket = net.connect(file, () => socket.write(`${code}\n`))
    socket.on("data", (chunk) => (answer += chunk))
    socket.on("error", () => resolve("refused"))
    socket.on("close", () => resolve(answer))
  })
  assert.equal(await ask("0".repeat(64)), "", "a wrong code gets nothing")
  assert.deepEqual(JSON.parse(await ask(offer.split("#")[1])).keys, { GHOST_GATEWAY_KEY: KEY })
  assert.equal(await ask(offer.split("#")[1]), "refused", "the second time there is nothing there")
  assert.ok(!fs.existsSync(path.dirname(file)))
  close()
})

test("taking the keys leaves none in the environment, for the process or its children", LINUX, async () => {
  const { offer, close } = await offerKeys({ keys: { GHOST_GATEWAY_KEY: KEY }, routes: [] }, { env: {} })
  const result = await run(
    `import fs from "node:fs"; import { execFileSync } from "node:child_process"
     const [one, two] = await Promise.all([K.takeKeys(), K.takeKeys()])
     const own = fs.readFileSync("/proc/self/environ", "latin1")
     const child = execFileSync("sh", ["-c", "env; cat /proc/self/environ; cat /proc/$PPID/environ"], { encoding: "latin1" })
     console.log(JSON.stringify({ held: K.heldEnv().GHOST_GATEWAY_KEY, same: one === two, own, child, kept: process.env.KEEP }))`,
    { [OFFER]: offer, GHOST_TICKETS_KEY: `${KEY}-tickets`, BROMIGOS_TOKEN: `${KEY}-account`, OPENCODE_SERVER_PASSWORD: `${KEY}-password`, KEEP: "yours" },
  )
  close()
  assert.equal(result.status, 0, result.err)
  const seen = JSON.parse(result.out)
  assert.equal(seen.held, KEY)
  assert.ok(seen.same)
  for (const where of ["own", "child"]) assert.ok(!seen[where].includes(KEY), `${where} has no key`)
  assert.match(seen.own, /KEEP=yours/, "the rest of the environment is as it was")
  assert.equal(seen.kept, "yours")
})

test("the command's own keys stay usable to it and leave its /proc entry", LINUX, async () => {
  const { out, err } = await run(
    `import fs from "node:fs"
     const left = K.holdOwnKeys()
     console.log(JSON.stringify({ left, key: process.env.GHOST_GATEWAY_KEY, environ: fs.readFileSync("/proc/self/environ", "latin1") }))`,
    { GHOST_GATEWAY_KEY: KEY },
  )
  const seen = JSON.parse(out || `{"error":${JSON.stringify(err)}}`)
  assert.deepEqual([seen.left, seen.key], [[], KEY])
  assert.ok(!seen.environ.includes(KEY))
})

test("a key goes to its own server's address only", async () => {
  const { offer, close } = await offerKeys({ keys: { GHOST_GATEWAY_KEY: KEY, GHOST_SERVER_DESK_KEY: "none" }, routes: [{ provider: "lab", url: "https://gw.example/v1", key: "GHOST_GATEWAY_KEY" }, { provider: "ghost-desk", url: "http://desk:11434/v1", key: "GHOST_SERVER_DESK_KEY" }] }, { env: {} })
  const { out, err } = await run(
    `await K.takeKeys()
     const sent = (provider, url) => { const event = { request: new Request(url, { headers: { authorization: "Bearer " + K.PLACEHOLDER } }) }; const same = event.request; K.authorize(event, provider); return [event.request.headers.get("authorization"), event.request === same] }
     console.log(JSON.stringify([sent("lab", "https://gw.example/v1/chat/completions"), sent("lab", "https://elsewhere.example/v1/chat/completions"), sent("lab", "https://gw.example/v1beta/x"), sent("ghost-desk", "http://desk:11434/v1/chat/completions"), sent("openai", "https://gw.example/v1/x")]))`,
    { [OFFER]: offer },
  )
  close()
  const placeholder = "Bearer added-by-ghost"
  assert.deepEqual(JSON.parse(out || `"${err}"`), [[`Bearer ${KEY}`, true], [placeholder, true], [placeholder, true], [null, true], [placeholder, true]])
})

test("when the keys were taken by something else, the session says so", async () => {
  const { offer, close } = await offerKeys({ keys: { GHOST_GATEWAY_KEY: KEY }, routes: [] }, { env: {} })
  close()
  const { out, err } = await run(
    `await K.takeKeys()
     try { K.authorize({ request: new Request("https://gw.example/v1/x", { headers: { authorization: "Bearer " + K.PLACEHOLDER } }) }, "lab"); console.log("sent") } catch (error) { console.log(error.message) }`,
    { [OFFER]: offer },
  )
  assert.match(out, /start ghost again/)
  assert.match(err, /^ghost: ghost's keys did not reach this session/m)
})

test("the store never prints a key by itself", () => {
  const { stdout, stderr } = spawnSync(process.execPath, script("await K.takeKeys()"), { env: { ...clean, GHOST_GATEWAY_KEY: KEY }, encoding: "utf8", timeout: 30_000 })
  assert.equal(stdout + stderr, "")
})
