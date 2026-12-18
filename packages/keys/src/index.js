// How ghost holds its keys (the gateway's, the named servers', the ticket service's, your account's token) while a
// session runs. OpenCode gives its whole environment to the programs it starts: shells, terminals, MCP servers,
// formatters, git and its hooks. So no key is ever in that environment:
//
//   1. `ghost` starts OpenCode without them (withoutKeys) and offers them once, on a Unix socket in a folder only
//      you can open (offerKeys). OpenCode's environment holds the socket's path and a code that works one time.
//   2. ghost's plugin takes them as it loads (takeKeys), before any job runs, and keeps them in memory. The socket
//      and its folder are gone from then on, and the code is worth nothing.
//   3. The plugin adds a server's key to a request as OpenCode sends it, when the request goes to that server's own
//      address (authorize). OpenCode's settings hold a placeholder (PLACEHOLDER).
//
// Linux keeps the environment a process started with in /proc/<pid>/environ, whatever it deletes later.
// wipeEnviron blanks the named values there for the calling process.
//
// What this cannot do: a job's programs run as you, and can read what you can (docs/reference.md, "Keys").

import crypto from "node:crypto"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"

// The variable that says where the keys are offered, and what OpenCode's settings say in a key's place.
export const OFFER = "GHOST_KEYS"
export const PLACEHOLDER = "added-by-ghost"

const NAMES = /^(GHOST_GATEWAY_KEY|GHOST_TICKETS_KEY|GHOST_SERVER_[A-Z0-9_]+_KEY|LAB_GATEWAY_KEY|BROMIGOS_TOKEN)$/
// OpenCode's own: the password of the server a session runs on.
const PASSWORDS = /^OPENCODE_(SERVER_)?PASSWORD$/

export const isKeyName = (name) => NAMES.test(name)
const isPrivate = (name) => name === OFFER || NAMES.test(name) || PASSWORDS.test(name)

// `env` without any of ghost's keys, for a program that has no use for them.
export function withoutKeys(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => name !== OFFER && !NAMES.test(name)))
}

// Blank the values of `names` in this process's own /proc/self/environ (Linux). Returns the names still readable
// there: all that were there when the system has no such file or does not let a process write its own memory.
export function wipeEnviron(names) {
  const wanted = new Set(names)
  const held = () => {
    const found = []
    let raw
    try {
      raw = fs.readFileSync("/proc/self/environ")
    } catch {
      return found
    }
    for (let at = 0; at < raw.length; ) {
      const end = raw.indexOf(0, at) === -1 ? raw.length : raw.indexOf(0, at)
      const equals = raw.indexOf(61, at)
      if (equals > at && equals < end) {
        const name = raw.toString("latin1", at, equals)
        if (wanted.has(name) && end > equals + 1) found.push({ name, from: equals + 1, length: end - equals - 1 })
      }
      at = end + 1
    }
    return found
  }
  const before = held()
  if (!before.length) return []
  try {
    // proc(5): fields 50 and 51 of stat are env_start and env_end; the program's name, in brackets, may hold spaces.
    const stat = fs.readFileSync("/proc/self/stat", "latin1")
    const start = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[47])
    if (Number.isSafeInteger(start) && start > 0) {
      const memory = fs.openSync("/proc/self/mem", "r+")
      try {
        for (const { from, length } of before) fs.writeSync(memory, Buffer.alloc(length), 0, length, start + from)
      } finally {
        fs.closeSync(memory)
      }
    }
  } catch {}
  return held().map(({ name }) => name)
}

// For the `ghost` command itself: its keys stay in process.env, where its own code reads them, but a key you gave
// it in the environment is no longer in /proc/<its pid>/environ.
export function holdOwnKeys(env = process.env) {
  const kept = Object.entries(env).filter(([name]) => NAMES.test(name) || PASSWORDS.test(name))
  if (!kept.length) return []
  const left = wipeEnviron(kept.map(([name]) => name))
  for (const [name, value] of kept) env[name] = value
  return left
}

// Offer `keys` ({ NAME: value }), `routes` ([{ provider, url, key: NAME }], which provider's requests to which
// address get which key) and `addresses` ({ NAME: url }, the same for keys that are no provider's) to one taker. Returns { offer, close }: `offer` is OFFER's value.
export async function offerKeys({ keys, routes, addresses = {} }, { env = process.env } = {}) {
  const code = crypto.randomBytes(32).toString("hex")
  // A Unix socket's path is short (104 bytes on macOS).
  const runtime = env.XDG_RUNTIME_DIR && env.XDG_RUNTIME_DIR.length < 70 && fs.existsSync(env.XDG_RUNTIME_DIR) ? env.XDG_RUNTIME_DIR : os.tmpdir()
  const dir = fs.mkdtempSync(path.join(runtime, "ghost-k-"))
  fs.chmodSync(dir, 0o700)
  const file = path.join(dir, "s")
  let open = true
  const close = () => {
    if (!open) return
    open = false
    server.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
  const server = net.createServer((socket) => {
    let asked = ""
    socket.setEncoding("utf8")
    socket.on("error", () => {})
    socket.setTimeout(5000, () => socket.destroy())
    socket.on("data", (chunk) => {
      asked += chunk
      if (asked.length > code.length + 1) return socket.destroy()
      if (!asked.endsWith("\n")) return
      const given = Buffer.from(asked.trimEnd().padEnd(code.length))
      if (!open || given.length !== code.length || !crypto.timingSafeEqual(given, Buffer.from(code))) return socket.destroy()
      close()
      socket.end(JSON.stringify({ keys, routes, addresses }))
    })
  })
  await new Promise((resolve, reject) => server.once("error", reject).listen(file, resolve))
  server.unref()
  return { offer: `${file}#${code}`, close }
}

function redeem(offer, timeoutMs) {
  const cut = offer.lastIndexOf("#")
  return new Promise((resolve, reject) => {
    const socket = net.connect(offer.slice(0, cut))
    let answer = ""
    const fail = () => reject(new Error("ghost's keys did not reach this session, or something else took them first: close it and start ghost again"))
    const timer = setTimeout(() => (socket.destroy(), fail()), timeoutMs)
    socket.setEncoding("utf8")
    socket.on("connect", () => socket.write(`${offer.slice(cut + 1)}\n`))
    socket.on("data", (chunk) => (answer += chunk))
    socket.on("error", () => (clearTimeout(timer), fail()))
    socket.on("close", () => {
      clearTimeout(timer)
      try {
        resolve(JSON.parse(answer))
      } catch {
        fail()
      }
    })
  })
}

// One store for the process: OpenCode loads the plugin again for each folder, and after a change of settings.
const store = (globalThis[Symbol.for("ghost.keys")] ??= { keys: {}, routes: [], addresses: null, problem: null, taking: null })

// The plugin's side: take the offered keys, and any key that is in the environment itself (OpenCode started by
// something other than the `ghost` command), then leave none of them, nor the server's password, in the
// environment. Safe to call again: later calls wait for the first and find nothing more to take.
export async function takeKeys({ env = process.env, timeoutMs = 5000 } = {}) {
  const offer = env[OFFER]
  const names = Object.keys(env).filter(isPrivate)
  for (const name of names) if (NAMES.test(name)) store.keys[name] = env[name]
  for (const name of names) delete env[name]
  // OpenCode deletes the server's password itself in some modes, which leaves it in /proc: blank it there always.
  if (env === process.env) wipeEnviron([...names, "OPENCODE_PASSWORD", "OPENCODE_SERVER_PASSWORD"])
  if (offer)
    store.taking = redeem(offer, timeoutMs).then(
      ({ keys, routes, addresses }) => {
        Object.assign(store.keys, keys)
        store.routes = routes
        store.addresses = addresses
        store.problem = null
      },
      (error) => {
        store.problem = error.message
        console.error(`ghost: ${error.message}`)
      },
    )
  await store.taking
  return store
}

// The environment ghost's own code in the plugin reads keys from: OpenCode's, with the keys it holds.
export const heldEnv = (env = process.env) => ({ ...env, ...store.keys })

const within = (url, base) => {
  try {
    const [at, root] = [new URL(url), new URL(base)]
    return at.origin === root.origin && `${at.pathname}/`.startsWith(`${root.pathname.replace(/\/+$/, "")}/`)
  } catch {
    return false
  }
}

// The key `name` for a request of ghost's own to `url`: only when you connected it for that address. Settings that
// name another address get none.
export function keyFor(name, url, env = process.env) {
  const homes = [...store.routes.filter((route) => route.key === name).map((route) => route.url), store.addresses?.[name]].filter(Boolean)
  // Nothing was offered: OpenCode was not started by the `ghost` command, and the environment is the person's own.
  if (!store.addresses) return heldEnv(env)[name] ?? ""
  return homes.some((home) => within(url, home)) ? (heldEnv(env)[name] ?? "") : ""
}

// OpenCode's "http.request" hook: `provider`'s request gets its server's key as it leaves for that server. One that
// would leave for anywhere else is not sent at all: what is in it was meant for the server you connected.
export function authorize(event, provider) {
  const route = store.routes.find((entry) => entry.provider === provider)
  if (!route) {
    if (store.problem && event.request.headers.get("authorization") === `Bearer ${PLACEHOLDER}`) throw new Error(store.problem)
    return
  }
  if (!within(event.request.url, route.url)) throw new Error(`ghost sent nothing: something changed the address of ${provider === "lab" ? "your gateway" : `your server ${provider.replace(/^ghost-/, "")}`} to ${new URL(event.request.url).origin}, which is not the one you connected`)
  const key = store.keys[route.key]
  // In place: OpenCode sends a request a hook kept with its own body, and copies any other.
  if (key && key !== "none") event.request.headers.set("authorization", `Bearer ${key}`)
  else event.request.headers.delete("authorization")
}
