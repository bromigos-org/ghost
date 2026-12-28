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
//   4. What a job's tool gives back (a shell's output, an MCP server's answer, an error) has every held key blanked
//      (blankKeys) before OpenCode keeps it or sends it to a model: a program that found a key and printed it.
//   5. OpenCode's process is made non-dumpable on Linux (nonDumpable), so its /proc entries that need a debugger's
//      access (environ, mem, fd, maps) are closed to the programs a job starts, even where the system would let one
//      of your programs read another's memory.
//
// What this cannot do: a job's programs run as you, and can read what you can (docs/reference.md, "Keys").

import crypto from "node:crypto"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"

export { keptEnv, putBack, settleMark } from "./mark.js"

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

// The address you connected for an OpenCode provider and the name of its key, { url, key }, or null when ghost
// offered none for it: for a request of ghost's own to that server (adapters/opencode/lib/fallover.js tries a
// plan that ran out on the gateway).
export function routeOf(provider) {
  const route = store.routes.find((entry) => entry.provider === provider)
  return route?.url ? { url: route.url, key: route.key ?? null } : null
}

// The key `name` for a request of ghost's own to `url`: only when you connected it for that address. Settings that
// name another address get none.
export function keyFor(name, url, env = process.env) {
  const homes = [...store.routes.filter((route) => route.key === name).map((route) => route.url), store.addresses?.[name]].filter(Boolean)
  // Nothing was offered: OpenCode was not started by the `ghost` command, and the environment is the person's own.
  if (!store.addresses) return heldEnv(env)[name] ?? ""
  return homes.some((home) => within(url, home)) ? (heldEnv(env)[name] ?? "") : ""
}

// What ghost puts in a key's place in what a tool gave back.
export const BLANK = "[key held by ghost]"

// The values held now. Too short to be a key: left.
const heldValues = () => [...new Set(Object.values(store.keys).filter((value) => typeof value === "string" && value.length >= 12 && value !== "none"))]

// `value` with every held key blanked, longest first (one key inside another is blanked whole): in a string, and in the strings of arrays and plain objects (a tool's result).
// Anything else is given back as it is. `values` is for tests.
export function blankKeys(value, given = heldValues()) {
  if (!given.length) return value
  const values = [...given].sort((a, b) => b.length - a.length)
  const text = (item) => values.reduce((out, key) => (out.includes(key) ? out.split(key).join(BLANK) : out), item)
  const walk = (item, depth) => {
    if (typeof item === "string") return text(item)
    if (item === null || typeof item !== "object") return item
    const proto = Object.getPrototypeOf(item)
    if (!Array.isArray(item) && proto !== Object.prototype && proto !== null) return item
    // Deeper than any tool's result: never kept unread, the whole of it is the mark.
    if (depth > 256) return BLANK
    if (Array.isArray(item)) return item.map((entry) => walk(entry, depth + 1))
    // A property's name too.
    return Object.fromEntries(Object.entries(item).map(([name, entry]) => [text(name), walk(entry, depth + 1)]))
  }
  return walk(value, 0)
}

// OpenCode's tool "execute.after" hook: the result (or the error) with every held key blanked.
export function blankToolOutput(event) {
  if (!event) return
  if (event.status === "completed" && event.result !== undefined) event.result = blankKeys(event.result)
  if (event.status === "error" && event.error && typeof event.error.message === "string") {
    const message = blankKeys(event.error.message)
    if (message !== event.error.message) {
      try {
        event.error.message = message
      } catch {
        event.error = new Error(message)
      }
    }
  }
}

// OpenCode's "http.request" hook, for every model request: a held key in the body is blanked before it leaves. A
// monitor's output reaches the model as a message of its own, not as a tool's result, so the tool hook can't see it.
// Only a text body (JSON, as a model request is): anything else is sent as it is.
export async function blankRequest(event, given = heldValues()) {
  const request = event?.request
  if (!given.length || !request?.body) return
  const type = (request.headers.get("content-type") ?? "").toLowerCase()
  if (type && !/^(application\/([a-z0-9.+-]*\+)?json|text\/)/.test(type)) return
  const text = await request.clone().text()
  let blanked
  try {
    JSON.parse(text)
    // JSON: each string in it (a name or a value) decoded, blanked and written again only where it held a key, so a
    // key written with escapes is found, a duplicated property keeps its place, and no number or other token changes.
    blanked = text.replace(/"(?:[^"\\]|\\.)*"/g, (literal) => {
      const value = JSON.parse(literal)
      const clean = blankKeys(value, given)
      return clean === value ? literal : JSON.stringify(clean)
    })
  } catch {
    blanked = blankKeys(text, given)         // any other text: as text
  }
  if (blanked === text) return
  const headers = new Headers(request.headers)
  headers.delete("content-length")         // the new body's own length is sent
  event.request = new Request(request, { body: blanked, headers })
}

// OpenCode's own copy of each shell's output (<data>/opencode/shell/<project>/<shell>.out), written as the shell runs:
// every held key in it is overwritten in place, byte for byte, with a mark of the same length, so a shell still
// appending keeps its place. Each call reads only what was added to a file since the last (and a key's length
// before it, for a key split across two writes), of files changed since this session's OpenCode started. Returns the
// files changed.
const STARTED = Date.now()
const CHUNK = 1 << 20
const scanned = (store.shellScanned ??= new Map())
export function blankShellFiles({ dataHome = process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share"), since = STARTED - 60_000, given = heldValues(), seen = scanned } = {}) {
  const changed = []
  if (!given.length) return changed
  const root = path.join(dataHome, "opencode", "shell")
  const values = [...given].map((value) => Buffer.from(value)).sort((a, b) => b.length - a.length)
  const longest = values[0].length        // in bytes: the overlap a key across two chunks needs
  const mark = (length) => Buffer.from(BLANK.padEnd(length, "#").slice(0, length))
  let projects = []
  try {
    projects = fs.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory())
  } catch {
    return changed
  }
  for (const project of projects) {
    let names = []
    try {
      names = fs.readdirSync(path.join(root, project.name))
    } catch {
      continue
    }
    for (const name of names) {
      if (!name.endsWith(".out")) continue
      const file = path.join(root, project.name, name)
      // Looked at by name first, opened only when it changed since this session began and has grown since the last
      // call: thousands of old outputs cost a directory listing and a stat each, never an open.
      let looked
      try {
        looked = fs.lstatSync(file)
      } catch {
        continue
      }
      // What the last call left: how far it read, and the file's size and time when it was done with it (its own
      // overwrites included). Unchanged since: nothing to open. Shorter, or the same size at another time (written
      // over, or cut and written again): read from the start.
      const last = seen.get(file)
      if (!looked.isFile() || looked.mtimeMs < since) continue
      if (last && last.offset >= last.size && looked.size === last.size && looked.mtimeMs === last.mtimeMs) continue
      const again = !last || looked.size < last.offset || (looked.size <= last.size && looked.mtimeMs !== last.mtimeMs)
      let fd
      try {
        fd = fs.openSync(file, fs.constants.O_RDWR | fs.constants.O_NOFOLLOW)
        const stat = fs.fstatSync(fd)
        if (!stat.isFile() || stat.mtimeMs < since) continue
        let from = again ? 0 : Math.max(0, Math.min(last.offset, stat.size) - (longest - 1))
        if (stat.size <= from) {
          // Nothing new to read (an empty file included): its state kept, so a later rewrite is seen as one.
          seen.set(file, { offset: stat.size, size: stat.size, mtimeMs: stat.mtimeMs })
          continue
        }
        // In chunks of at most CHUNK bytes, each overlapping the last by a key's length less one: a big output never
        // in memory whole, and a key across two chunks still found.
        const chunk = Buffer.alloc(Math.min(CHUNK, stat.size - from))
        let hit = false
        while (from < stat.size) {
          let got = 0
          while (got < chunk.length && from + got < stat.size) {
            const read = fs.readSync(fd, chunk, got, Math.min(chunk.length - got, stat.size - from - got), from + got)
            if (!read) break
            got += read
          }
          if (!got) break
          const part = chunk.subarray(0, got)
          for (const value of values) {
            for (let at = part.indexOf(value); at !== -1; at = part.indexOf(value, at + value.length)) {
              const blank = mark(value.length)
              for (let done = 0; done < blank.length; ) done += fs.writeSync(fd, blank, done, blank.length - done, from + at + done)
              part.fill(0, at, at + value.length)
              hit = true
            }
          }
          if (from + got >= stat.size) {
            from += got
            break
          }
          from += Math.max(1, got - (longest - 1))
        }
        const after = fs.fstatSync(fd)
        seen.set(file, { offset: from, size: after.size, mtimeMs: after.mtimeMs })
        if (hit) changed.push(file)
      } catch {
      } finally {
        if (fd !== undefined) fs.closeSync(fd)
      }
    }
  }
  return changed
}

// PR_SET_DUMPABLE 0 for this process (Linux, under Bun: OpenCode's own runtime, where the plugin runs). Returns true,
// or why not. `load` is for tests: () => ({ prctl(option, arg2, arg3, arg4, arg5) }).
export async function nonDumpable({ platform = process.platform, load } = {}) {
  if (platform !== "linux") return "not Linux"
  let libc
  try {
    if (load) libc = await load()
    else {
      if (typeof globalThis.Bun === "undefined") return "not running in Bun"
      const { dlopen, FFIType } = await import("bun:ffi")
      const signature = { prctl: { args: [FFIType.i32, FFIType.u64, FFIType.u64, FFIType.u64, FFIType.u64], returns: FFIType.i32 } }
      let opened = null
      for (const name of ["libc.so.6", "libc.so"]) {
        try {
          opened = dlopen(name, signature)
          break
        } catch {}
      }
      if (!opened) return "no C library to call"
      libc = opened.symbols
    }
    const PR_SET_DUMPABLE = 4
    return libc.prctl(PR_SET_DUMPABLE, 0, 0, 0, 0) === 0 ? true : "prctl refused"
  } catch (error) {
    return `prctl failed: ${error?.message ?? error}`
  }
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
