// `ghost --sandbox serve`: the control socket of a ghost serve in the box, at the address clients use outside
// ($XDG_RUNTIME_DIR/ghost-shift/control.sock), so BRODEC and `ghost ctl` start and follow its sessions.
//
// The box's serve makes its socket in a folder of this session's own, which is all of the outside's runtime folder
// the box gets: not the folder with the other ghosts' sockets. ghost forwards each connection here to it, line by
// line, and a session.start for your repository is sent to the box's copy of it. A folder outside the repository
// is refused: the box has nothing else.

import fs from "node:fs"
import net from "node:net"
import path from "node:path"
import { bindUnix, controlPaths, privateDir } from "../../control/src/socket.js"

const MAX_LINE = 1 << 20

// What clients may ask the box, and nothing else: reading and following sessions, starting one, steering it and
// answering its questions. A hand-off is refused, since what it carries was written by a job; attach.info is
// answered here, since the box's answer would name a command to run, a process and terminal panes outside.
export const ALLOWED = new Set(["hello", "sessions.list", "events.read", "events.follow", "session.start", "steer", "permission.reply", "question.reply", "diff"])
// The fields of an answer that are folders, and the only ones renamed from the box's copy to your repository.
const FOLDERS = new Set(["folder", "cwd", "directory", "worktree", "root"])
// Fields a client acts on rather than shows (a command to run, a process, a pane, an address, a hand-off): never
// from the box, wherever they appear.
const ACTIONS = new Set(["command", "pid", "herdr", "url", "handoff"])
const SESSION = /^ses_[A-Za-z0-9]{1,100}$/
// What a session.start may say; anything else a client adds stays outside.
const START = ["folder", "job", "lane", "model", "mode", "text", "title", "person", "by", "sender", "hardDenies", "guard"]
const MAX_CLIENTS = 32
// The box's serve keeps every follow until it ends, whether its client is still there or not (the protocol has no
// unfollow), so what counts is how many were ever opened: per session, and in all.
const MAX_FOLLOWS = 256
const MAX_FOLLOWS_PER_SESSION = 16

// A folder the box named, as the same folder of your repository: only one in the box's copy, without "..".
export function outsideFolder(value, { inside, root }) {
  if (typeof value !== "string" || !path.posix.isAbsolute(value)) return null
  const at = path.posix.relative(inside, path.posix.normalize(value))
  if (at.startsWith("..") || path.posix.isAbsolute(at)) return null
  return path.join(root, ...at.split("/").filter(Boolean))
}

// An answer from the box as a client gets it: folder fields renamed or emptied, titles without control characters.
export function outward(message, where) {
  const walk = (value, key) => {
    if (Array.isArray(value)) return value.map((item) => walk(item, key))
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, ACTIONS.has(name) ? null : walk(item, name)]))
    if (FOLDERS.has(key)) return outsideFolder(value, where)
    if (key === "title" && typeof value === "string") return value.replace(/[\u0000-\u001f\u007f-\u009f]/g, "")
    return value
  }
  return walk(message, null)
}

// `inner`: the box's socket, as seen from outside. `root`: your repository's top; `inside`: its copy in the box.
export async function forwardControl({ inner, root, inside, env = process.env, waitMs = 60_000, signal = null }) {
  const paths = controlPaths(env)
  if (!paths) throw new Error("--sandbox serve needs XDG_RUNTIME_DIR, where its control socket goes")
  privateDir(paths.dir)
  for (const end = Date.now() + waitMs; !fs.existsSync(inner); await new Promise((resolve) => setTimeout(resolve, 200))) {
    if (signal?.aborted) throw new Error("the sandbox ended")
    if (Date.now() > end) throw new Error("the ghost in the sandbox made no control socket")
  }
  // One connection to the box's serve, made now, before any session runs in the box, and checked to be to a socket
  // (never a link to one of yours). Every client's requests go over it; nothing is connected to that path again,
  // so a job that later puts something else there reaches no one.
  const stat = fs.lstatSync(inner, { throwIfNoEntry: false })
  if (!stat?.isSocket()) throw new Error("the sandbox's control socket is not a socket")
  const box = net.connect(inner)
  await new Promise((resolve, reject) => box.once("connect", resolve).once("error", reject))
  const toInside = (folder) => {
    if (!path.isAbsolute(folder)) return null
    const at = path.relative(root, path.resolve(folder))
    if (at.startsWith("..") || path.isAbsolute(at)) return null
    return path.posix.join(inside, ...at.split(path.sep).filter(Boolean))
  }
  // A request in, or the forwarder's own answer to it.
  const inward = (line) => {
    let message
    try {
      message = JSON.parse(line)
    } catch {
      return { answer: { id: null, ok: false, error: { code: "bad_request", message: "each line is one JSON request" } } }
    }
    const id = message?.id ?? null
    const refuse = (text) => ({ answer: { id, ok: false, error: { code: "bad_request", message: text } } })
    // Each request carries its id, so that only answers to it come back.
    if ((typeof id !== "string" && typeof id !== "number") || String(id).length > 100) return refuse("each request has an id")
    if (message?.method === "attach.info") {
      const session = message.params?.session
      if (typeof session !== "string" || !SESSION.test(session)) return refuse("params.session names a session")
      return { answer: { id, ok: true, result: { session, command: ["ghost", "--sandbox", root, "--session", session], pid: null, herdr: null, sandbox: true } } }
    }
    if (!ALLOWED.has(message?.method)) return refuse(`this ghost runs in a sandbox, and ${String(message?.method).slice(0, 40)} is not one of what it answers there`)
    const folder = message.params?.folder
    if (folder !== undefined) {
      const mapped = typeof folder === "string" ? toInside(folder) : null
      if (!mapped) return refuse(`this ghost runs in a sandbox with a copy of ${root} alone, and ${String(folder).slice(0, 200)} is not in it`)
      message = { ...message, params: { ...message.params, folder: mapped } }
    }
    if (message.method === "session.start") message = { ...message, params: Object.fromEntries(Object.entries(message.params ?? {}).filter(([name]) => START.includes(name))) }
    return { message }
  }
  // Each request goes to the box under an id of ghost's own, and its answers (and, for events.follow, its events)
  // come back to the client that asked, under the client's id. Anything else the box sends is dropped.
  const routes = new Map() // ghost's id -> { client, id, method }
  const clients = new Set()
  let next = 0
  const opened = new Map() // session -> follows ever opened for it
  const openedAll = () => [...opened.values()].reduce((sum, count) => sum + count, 0)
  let answer = ""
  box.setEncoding("utf8")
  box.on("data", (chunk) => {
    answer += chunk
    if (answer.length > MAX_LINE * 16) return box.destroy()
    for (let at; (at = answer.indexOf("\n")) !== -1; ) {
      const line = answer.slice(0, at)
      answer = answer.slice(at + 1)
      let message
      try {
        message = JSON.parse(line)
      } catch {
        continue
      }
      const route = message && routes.get(message.id)
      if (!route) continue
      // A follow stays open for its events; any other request is done with its answer.
      if (route.method !== "events.follow" || (!message.event && message.ok === false)) routes.delete(message.id)
      route.client.write(`${JSON.stringify(outward({ ...message, id: route.id }, { inside, root }))}\n`)
    }
  })
  const handle = (client) => {
    if (clients.size >= MAX_CLIENTS || box.destroyed) return client.end(`${JSON.stringify({ id: null, ok: false, error: { code: "failed", message: "the sandbox's serve is not there, or too many clients are connected" } })}\n`)
    clients.add(client)
    const say = (message) => client.write(`${JSON.stringify(message)}\n`)
    let held = ""
    client.setEncoding("utf8")
    client.on("data", (chunk) => {
      held += chunk
      if (held.length > MAX_LINE) return client.destroy()
      for (let at; (at = held.indexOf("\n")) !== -1; ) {
        const line = held.slice(0, at).trim()
        held = held.slice(at + 1)
        if (!line) continue
        const { message, answer: own } = inward(line)
        if (own) {
          say(own)
          continue
        }
        if (message.method === "events.follow") {
          const session = String(message.params?.session ?? "")
          if ((opened.get(session) ?? 0) >= MAX_FOLLOWS_PER_SESSION || openedAll() >= MAX_FOLLOWS) {
            say({ id: message.id, ok: false, error: { code: "failed", message: "this sandbox's serve has been asked to follow that often already; read its events with events.read" } })
            continue
          }
          opened.set(session, (opened.get(session) ?? 0) + 1)
        }
        const id = `g${++next}`
        routes.set(id, { client, id: message.id, method: message.method })
        box.write(`${JSON.stringify({ ...message, id })}\n`)
      }
    })
    const gone = () => {
      clients.delete(client)
      for (const [id, route] of routes) if (route.client === client) routes.delete(id)
    }
    client.on("close", gone)
    client.on("error", gone)
  }
  // Bound first, and only over a socket nobody answers on (socket.js): never in place of a ghost that holds it.
  const bound = await bindUnix(paths.control, handle).catch((error) => {
    box.destroy()
    throw error.code === "GHOST_BUSY" ? new Error(`another ghost holds the control socket (${paths.control}); stop it, or start this one without --sandbox`) : error
  })
  const made = {
    path: paths.control,
    // Told when the connection to the box's serve is lost: nothing can be forwarded any more.
    lost: new Promise((resolve) => box.once("close", resolve)),
    close() {
      bound.server.close()
      box.destroy()
      for (const client of clients) client.destroy()
      // Only the socket this made: one another ghost made since then stays.
      if (fs.lstatSync(paths.control, { throwIfNoEntry: false })?.ino === bound.ino) fs.unlinkSync(paths.control)
    },
  }
  made.lost.then(() => {
    bound.server.close()
    for (const client of clients) client.destroy()
  })
  return made
}
