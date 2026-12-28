// The ways into a session of another tool.
//
// Claude Code gives each session an inbox of its own, a Unix socket whose path it hands to the programs it starts
// (CLAUDE_CODE_MESSAGING_SOCKET, code.claude.com/docs/en/cross-session-messaging). It takes a message from a program the
// session started without asking, starts a turn when the session is idle, and tells the model that no person wrote it.
// `ghost mcp serve` is such a program, so it is the one that hands messages in: it listens on a socket of ghost's,
//   $XDG_RUNTIME_DIR/ghost-shift/talk/<pid>.sock   (this user only, like the control socket)
// says there which session it serves, and is told which message to hand in.
//
// Codex keeps a queue for each of its sessions (`codex queue`): an idle one takes the message at once, a working one
// after its turn, one that isn't open at its next start.

import { spawn } from "node:child_process"
import fs from "node:fs"
import net from "node:net"
import path from "node:path"
import { bindUnix, privateDir, request, serveConnection } from "../../control/src/index.js"
import { withoutKeys } from "../../keys/src/index.js"
import { CLAUDE, CODEX, partsOf } from "./people.js"
import { forTool } from "./words.js"

export const talkDir = (paths) => path.join(paths.dir, "talk")

// This process's door: who() says which session it serves, handIn(id) hands one kept message to it.
export async function openDoor({ paths, who, handIn, pid = process.pid }) {
  privateDir(paths.dir)
  const dir = talkDir(paths)
  privateDir(dir)
  const answers = {
    who: async () => who(),
    deliver: async (params) => handIn(params?.message),
  }
  const bound = await bindUnix(path.join(dir, `${pid}.sock`), (socket) =>
    serveConnection(socket, async ({ id, method, params }) => {
      if (!Object.hasOwn(answers, method)) return { id, ok: false, error: { code: "bad_request", message: "who or deliver" } }
      return { id, ok: true, result: await answers[method](params) }
    }),
  )
  return {
    close() {
      fs.rmSync(bound.file, { force: true })
      bound.server.close()
    },
  }
}

// The sessions whose door is open now: [{ address, tool, folder, name, state, door }].
export async function doors(paths) {
  if (!paths) return []
  const dir = talkDir(paths)
  let names = []
  try {
    names = fs.readdirSync(dir).filter((name) => name.endsWith(".sock"))
  } catch {}
  const found = await Promise.all(
    names.map(async (name) => {
      const door = path.join(dir, name)
      const answer = await request(door, "who", {}, { timeout: 2000 }).catch((error) => {
        // Left behind by a process that ended without cleaning up.
        if (error?.code === "ECONNREFUSED") fs.rmSync(door, { force: true })
        return null
      })
      return answer?.ok && answer.result ? { ...answer.result, door } : null
    }),
  )
  return found.filter(Boolean)
}

// Into the Claude Code session this process belongs to.
export function intoClaude({ socket, token = null, text, timeoutMs = 10_000 }) {
  return new Promise((resolve, reject) => {
    const connection = net.connect(socket)
    const timer = setTimeout(() => connection.destroy(new Error("its inbox did not answer")), timeoutMs)
    const lines = [...(token ? [{ type: "auth", token }] : []), { type: "user", message: { role: "user", content: text } }]
    connection.once("connect", () => connection.end(lines.map((line) => `${JSON.stringify(line)}\n`).join("")))
    connection.on("data", () => {})
    connection.once("error", (error) => (clearTimeout(timer), reject(error)))
    connection.once("close", (failed) => (clearTimeout(timer), failed ? null : resolve()))
  })
}

// Into a Codex session, by its own command.
export function intoCodex({ thread, text, codex = "codex", env = process.env, timeoutMs = 20_000 }) {
  return new Promise((resolve, reject) => {
    const child = spawn(codex, ["queue", "--thread", thread, "--message", text], { env: withoutKeys(env), stdio: ["ignore", "ignore", "pipe"] })
    let said = ""
    const timer = setTimeout(() => (child.kill(), reject(new Error("codex queue did not answer"))), timeoutMs)
    child.stderr.on("data", (chunk) => (said = `${said}${chunk}`.slice(-500)))
    child.once("error", (error) => (clearTimeout(timer), reject(new Error(error.code === "ENOENT" ? "Codex isn't installed here" : error.message))))
    child.once("exit", (code) => (clearTimeout(timer), code === 0 ? resolve() : reject(new Error(said.trim().split("\n").at(-1) || `codex queue ended with ${code}`))))
  })
}

// Hands one kept message to a Claude Code or Codex session. The new state: { state, why? }.
export async function handToTool({ message, paths, env, codex }) {
  const { tool, id } = partsOf(message.to)
  if (tool === CODEX) {
    try {
      await intoCodex({ thread: id, text: forTool(message), env, codex })
      return { state: "handed", via: "Codex's queue" }
    } catch (error) {
      return { state: "failed", why: error.message }
    }
  }
  if (tool !== CLAUDE) return { state: "failed", why: "ghost knows no way into a session of that tool" }
  const open = (await doors(paths)).find((door) => door.address === message.to)
  if (!open) return { state: "kept" }
  const answer = await request(open.door, "deliver", { message: message.id }, { timeout: 15_000 }).catch(() => null)
  return answer?.ok ? answer.result : { state: "kept", ...(answer?.error ? { why: answer.error.message } : {}) }
}
