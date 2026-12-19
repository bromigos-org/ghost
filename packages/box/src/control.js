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
import { controlPaths, isLive, privateDir } from "../../control/src/socket.js"

const MAX_LINE = 1 << 20

// `inner`: the box's socket, as seen from outside. `root`: your repository's top; `inside`: its copy in the box.
export async function forwardControl({ inner, root, inside, env = process.env, waitMs = 60_000 }) {
  const paths = controlPaths(env)
  if (!paths) throw new Error("--sandbox serve needs XDG_RUNTIME_DIR, where its control socket goes")
  privateDir(paths.dir)
  if (await isLive(paths.control)) throw new Error(`another ghost holds the control socket (${paths.control}); stop it, or start this one without --sandbox`)
  for (const end = Date.now() + waitMs; !fs.existsSync(inner); await new Promise((resolve) => setTimeout(resolve, 200)))
    if (Date.now() > end) throw new Error("the ghost in the sandbox made no control socket")
  const toInside = (folder) => {
    const at = path.relative(root, path.resolve(folder))
    if (at.startsWith("..") || path.isAbsolute(at)) return null
    return path.posix.join(inside, ...at.split(path.sep).filter(Boolean))
  }
  const rewrite = (line) => {
    let message
    try {
      message = JSON.parse(line)
    } catch {
      return line
    }
    const folder = message?.params?.folder
    if (typeof folder !== "string") return line
    const mapped = toInside(folder)
    if (!mapped) return { error: { id: message.id ?? null, error: { code: "bad_request", message: `this ghost runs in a sandbox with a copy of ${root} alone, and ${folder} is not in it` } } }
    return JSON.stringify({ ...message, params: { ...message.params, folder: mapped } })
  }
  const toOutside = (value) => (typeof value === "string" && (value === inside || value.startsWith(`${inside}/`)) ? path.join(root, value.slice(inside.length)) : value)
  const walk = (value) => (Array.isArray(value) ? value.map(walk) : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, walk(item)])) : toOutside(value))
  const outward = (line) => {
    try {
      return JSON.stringify(walk(JSON.parse(line)))
    } catch {
      return line
    }
  }
  const server = net.createServer((client) => {
    const box = net.connect(inner)
    let held = ""
    client.setEncoding("utf8")
    client.on("data", (chunk) => {
      held += chunk
      if (held.length > MAX_LINE) return client.destroy()
      let at
      while ((at = held.indexOf("\n")) !== -1) {
        const line = held.slice(0, at)
        held = held.slice(at + 1)
        const out = rewrite(line)
        if (typeof out === "string") box.write(`${out}\n`)
        else client.write(`${JSON.stringify({ id: out.error.id, ok: false, error: out.error.error })}\n`)
      }
    })
    // And back: the box's copy of the repository is named by its real place.
    let answer = ""
    box.setEncoding("utf8")
    box.on("data", (chunk) => {
      answer += chunk
      let at
      while ((at = answer.indexOf("\n")) !== -1) {
        client.write(`${outward(answer.slice(0, at))}\n`)
        answer = answer.slice(at + 1)
      }
      if (answer.length > MAX_LINE * 16) box.destroy()
    })
    for (const [one, other] of [[client, box], [box, client]]) {
      one.on("error", () => other.destroy())
      one.on("close", () => other.destroy())
    }
  })
  try {
    fs.unlinkSync(paths.control)
  } catch {}
  await new Promise((resolve, reject) => server.once("error", reject).listen(paths.control, resolve))
  fs.chmodSync(paths.control, 0o600)
  return {
    path: paths.control,
    close() {
      server.close()
      try {
        fs.unlinkSync(paths.control)
      } catch {}
    },
  }
}
