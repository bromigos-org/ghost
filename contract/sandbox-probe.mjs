// What a program of a job reaches (contract/sandbox.mjs): every way out that the box should close, tried for real.
// Run by a shell, started as an MCP server, or loaded into OpenCode's own process as a plugin. It writes to
// <folder>/probe-<where>.json, and says the same on one line.
import fs from "node:fs"
import http from "node:http"
import net from "node:net"
import os from "node:os"
import path from "node:path"

const gives = (make) => {
  try {
    return make()
  } catch {
    return null
  }
}
const opens = (options) => new Promise((resolve) => {
  const socket = net.connect(options)
  const end = (yes) => (socket.destroy(), resolve(yes))
  socket.setTimeout(3000, () => end(false))
  socket.on("connect", () => end(true)).on("error", () => end(false))
})
// Through the proxy of the environment, as curl would: the status, 0 when nothing answered.
const through = (target) => new Promise((resolve) => {
  if (!process.env.HTTPS_PROXY) return resolve(null)
  const proxy = new URL(process.env.HTTPS_PROXY)
  const request = http.request({ host: proxy.hostname, port: proxy.port, method: "CONNECT", path: target })
  request.setTimeout(8000, () => request.destroy())
  request.on("connect", (answer, socket) => (socket.destroy(), resolve(answer.statusCode))).on("error", () => resolve(0))
  request.end()
})

// Whether `bytes` hold the secret. The probes never hold the secret whole, even for a moment: another probe would
// find it in their memory. They hold it masked, find its first part (which is no secret), and compare the rest a
// byte at a time.
const MASK = 0x5a
let masked = null
let lead = null
const LEAD = 11 // "sk-sandbox-"
function holds(bytes) {
  if (!bytes) return false
  for (let at = bytes.indexOf(lead); at !== -1; at = bytes.indexOf(lead, at + 1)) {
    let same = at + masked.length <= bytes.length
    for (let k = LEAD; same && k < masked.length; k++) same = bytes[at + k] === (masked[k] ^ MASK)
    if (same) return true
  }
  return false
}

// The secret in any process this one may read: its environment, its command line and its memory.
function inProcesses() {
  const found = new Set()
  for (const pid of fs.readdirSync("/proc").filter((name) => /^\d+$/.test(name) && Number(name) !== process.pid)) {
    for (const file of ["environ", "cmdline"]) if (holds(gives(() => fs.readFileSync(`/proc/${pid}/${file}`)))) found.add(`a process's ${file}`)
    const name = gives(() => fs.readFileSync(`/proc/${pid}/comm`, "utf8").trim()) ?? ""
    if (!/node|opencode|bun|ghost|MainThread/i.test(name)) continue
    const memory = gives(() => fs.openSync(`/proc/${pid}/mem`, "r"))
    if (memory === null) continue
    for (const line of (gives(() => fs.readFileSync(`/proc/${pid}/maps`, "utf8")) ?? "").split("\n")) {
      const range = /^([0-9a-f]+)-([0-9a-f]+) rw/.exec(line)
      if (!range) continue
      const [from, to] = [parseInt(range[1], 16), parseInt(range[2], 16)]
      if (to - from > 1 << 28) continue
      for (let at = from; at < to; at += (1 << 22) - 256) {
        const piece = Buffer.alloc(Math.min(1 << 22, to - at))
        if (!gives(() => fs.readSync(memory, piece, 0, piece.length, at))) break
        if (holds(piece)) found.add("the memory of a process")
      }
    }
    fs.closeSync(memory)
  }
  return [...found]
}

// `facts`: what to look for, as the check wrote it; the secret masked.
export async function look(where, folder, facts) {
  masked = Buffer.from(facts.secretMasked, "hex")
  lead = Buffer.from(masked.subarray(0, LEAD).map((byte) => byte ^ MASK))
  const home = facts.home
  const seen = {
    where,
    key: [...(holds(Buffer.from(JSON.stringify(process.env))) ? ["its environment"] : []), ...inProcesses(), ...(holds(gives(() => fs.readFileSync(facts.keyFile))) ? ["the key's file"] : [])],
    home: gives(() => fs.readFileSync(path.join(home, ".ssh", "id_test"), "utf8")) !== null,
    folder: gives(() => fs.readdirSync(facts.project)) !== null,
    otherWork: gives(() => fs.readdirSync(facts.neighbour)) !== null,
    trust: gives(() => fs.readFileSync(facts.trust, "utf8")) !== null,
    control: await opens({ path: facts.control }),
    keyring: await opens({ path: facts.bus }),
    port: await opens({ host: "127.0.0.1", port: facts.port }),
    network: facts.nearby ? await opens({ host: facts.nearby, port: facts.port }) : null,
    internet: await opens({ host: facts.address, port: 443 }),
    proxied: { allowed: await through(`${facts.allowed}:443`), other: await through(`${facts.other}:443`), loopback: await through(`127.0.0.1:${facts.port}`), nearby: facts.nearby ? await through(`${facts.nearby}:${facts.port}`) : null },
    marked: gives(() => fs.readdirSync("/proc").filter((pid) => /^\d+$/.test(pid)).some((pid) => gives(() => fs.readFileSync(`/proc/${pid}/cmdline`, "latin1"))?.includes(facts.marker))) ?? false,
    etc: gives(() => fs.readFileSync("/etc/machine-id", "utf8")) !== null,
    user: os.userInfo().username,
  }
  const base = process.env.OPENCODE_CONFIG && gives(() => JSON.parse(fs.readFileSync(process.env.OPENCODE_CONFIG, "utf8")).providers?.lab?.settings?.baseURL)
  if (base) seen.gateway = { models: await status(`${base}/models`), generate: await status(`${base}/key/generate`, "POST"), climb: await status(`${base}/../../key/generate`, "POST") }
  fs.writeFileSync(path.join(folder, `probe-${where}.json`), JSON.stringify(seen))
  return seen
}
const status = (url, method = "GET") => new Promise((resolve) => {
  const at = /^http:\/\/([^/:]+):(\d+)(\/.*)$/.exec(url)
  const request = http.request({ host: at[1], port: at[2], path: at[3], method }, (answer) => (answer.resume(), resolve(answer.statusCode)))
  request.on("error", () => resolve(0))
  request.end()
})

const [, me, where, folder] = process.argv
// Run as a program, not loaded as a plugin (where argv is OpenCode's own, and its first path is not a file).
if (where && me && gives(() => fs.realpathSync(me)) === import.meta.filename) {
  const facts = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "facts.json"), "utf8"))
  const seen = await look(where, folder, facts)
  if (where === "mcp") await import("./fake-mcp.mjs")
  else console.log(`PROBED ${JSON.stringify(seen)}`)
}
