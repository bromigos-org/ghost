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
const SESSION = /^ses_[A-Za-z0-9]{1,100}$/
// What a session.start may say; anything else a client adds stays outside.
const START = ["folder", "job", "lane", "model", "mode", "text", "title", "hardDenies", "guard"]
const MAX_CLIENTS = 32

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
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, walk(item, name)]))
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
  // The box can change what is at `inner`: each connection checks it is a socket, never a link to one of yours.
  const reach = () => {
    const stat = fs.lstatSync(inner, { throwIfNoEntry: false })
    if (!stat?.isSocket()) return null
    return net.connect(inner)
  }
  const toInside = (folder) => {
    if (!path.isAbsolute(folder)) return null
    const at = path.relative(root, path.resolve(folder))
    if (at.startsWith("..") || path.isAbsolute(at)) return null
    return path.posix.join(inside, ...at.split(path.sep).filter(Boolean))
  }
  // A request in, or the forwarder's own answer to it.
  const inward = (line, sent) => {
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
    sent.add(id)
    return { line: JSON.stringify(message) }
  }
  const pairs = new Set()
  const handle = (client) => {
    const box = pairs.size < MAX_CLIENTS ? reach() : null
    if (!box) return client.end(`${JSON.stringify({ id: null, ok: false, error: { code: "failed", message: "the sandbox's control socket is not there, or too many clients are connected" } })}\n`)
    pairs.add(client)
    client.on("close", () => pairs.delete(client))
    const sent = new Set()
    const say = (message) => client.write(`${JSON.stringify(message)}\n`)
    let held = ""
    client.setEncoding("utf8")
    client.on("data", (chunk) => {
      held += chunk
      if (held.length > MAX_LINE) return client.destroy()
      let at
      while ((at = held.indexOf("\n")) !== -1) {
        const line = held.slice(0, at).trim()
        held = held.slice(at + 1)
        if (!line) continue
        const { line: onward, answer } = inward(line, sent)
        if (answer) say(answer)
        else box.write(`${onward}\n`)
      }
    })
    // And back: only answers to what this client asked (and what it follows), each made outward.
    let answer = ""
    box.setEncoding("utf8")
    box.on("data", (chunk) => {
      answer += chunk
      if (answer.length > MAX_LINE * 16) return box.destroy()
      let at
      while ((at = answer.indexOf("\n")) !== -1) {
        const line = answer.slice(0, at)
        answer = answer.slice(at + 1)
        let message
        try {
          message = JSON.parse(line)
        } catch {
          continue
        }
        if (!message || !sent.has(message.id ?? null)) continue
        say(outward(message, { inside, root }))
      }
    })
    for (const [one, other] of [[client, box], [box, client]]) {
      one.on("error", () => other.destroy())
      one.on("close", () => other.destroy())
    }
  }
  // Bound first, and only over a socket nobody answers on (socket.js): never in place of a ghost that holds it.
  const bound = await bindUnix(paths.control, handle).catch((error) => {
    throw error.code === "GHOST_BUSY" ? new Error(`another ghost holds the control socket (${paths.control}); stop it, or start this one without --sandbox`) : error
  })
  return {
    path: paths.control,
    close() {
      bound.server.close()
      for (const client of pairs) client.destroy()
      // Only the socket this made: one another ghost made since then stays.
      if (fs.lstatSync(paths.control, { throwIfNoEntry: false })?.ino === bound.ino) fs.unlinkSync(paths.control)
    },
  }
}
