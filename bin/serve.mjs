// `ghost serve`: OpenCode's server with ghost's jobs loaded and no screen, for a host that keeps running
// (a login service, a machine agent) and runs the sessions other programs start over the control socket.
//
// OpenCode loads plugins per folder, the first time something asks for that folder, so a bare
// `opencode serve` would hold no control socket until a client came. ghost asks for the folder it was
// started in as soon as the server listens: the plugin loads, takes the control socket, and
// `ghost ctl session.start` works at once. The server's password is ghost's to choose (OpenCode prints the
// one it makes up), so it never lands in a log; a caller that wants the HTTP API sets
// OPENCODE_SERVER_PASSWORD itself. Signals that stop ghost stop the server too.
import crypto from "node:crypto"
import { spawn } from "node:child_process"

// OpenCode's own commands that are a server or talk to one themselves, and refuse `--standalone` (OpenCode
// 2.4: "Unrecognized flag: --standalone in command opencode serve"). Every other command, the TUI and `run`
// among them, gets a private server of its own with `--standalone`, never OpenCode's shared background one.
export const NO_STANDALONE = new Set(["serve", "acp", "mcp", "debug", "pair", "service"])
export function hostArgs(argv) {
  return NO_STANDALONE.has(argv[0]) ? [...argv] : ["--standalone", ...argv]
}

const LISTENING = /server listening on (https?:\/\/\S+)/
const PASSWORD = /^(\s*server password)\b.*$/i

// The server's address from one line of OpenCode's output, or null.
export function listeningUrl(line) {
  return LISTENING.exec(line)?.[1]?.replace(/\/+$/, "") ?? null
}

// A line as ghost passes it on: the password line says where the password is, never the password.
export function maskLine(line) {
  return PASSWORD.test(line) ? line.replace(PASSWORD, "$1: set (OPENCODE_SERVER_PASSWORD)") : line
}

// Ask the server for `folder`, so OpenCode starts that folder's instance and loads ghost's plugin there.
export async function warmFolder(url, password, folder, { tries = 20, waitMs = 250, fetchImpl = fetch } = {}) {
  const auth = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`
  const at = `${url}/api/agent?directory=${encodeURIComponent(folder)}`
  let last = null
  for (let attempt = 0; attempt < tries; attempt++) {
    try {
      const res = await fetchImpl(at, { headers: { authorization: auth, "x-opencode-directory": folder } })
      if (res.ok) return { ok: true }
      last = `HTTP ${res.status}`
    } catch (error) {
      last = error.message
    }
    await new Promise((resolve) => setTimeout(resolve, waitMs))
  }
  return { ok: false, error: last }
}

// Run `binary serve ...` and keep it running; resolves with its exit code.
export function serveHost({ binary, args, env, cwd = process.cwd(), out = process.stdout, err = process.stderr, signals = process }) {
  const childEnv = { ...env }
  if (!childEnv.OPENCODE_SERVER_PASSWORD) childEnv.OPENCODE_SERVER_PASSWORD = crypto.randomBytes(24).toString("base64url")
  const password = childEnv.OPENCODE_SERVER_PASSWORD
  const child = spawn(binary, args, { stdio: ["ignore", "pipe", "pipe"], env: childEnv, cwd })
  let warmed = false
  const relay = (stream, to) => {
    let rest = ""
    stream.setEncoding("utf8")
    stream.on("data", (chunk) => {
      rest += chunk
      let newline
      while ((newline = rest.indexOf("\n")) >= 0) {
        const line = rest.slice(0, newline)
        rest = rest.slice(newline + 1)
        to.write(`${maskLine(line)}\n`)
        const url = listeningUrl(line)
        if (url && !warmed) {
          warmed = true
          warmFolder(url, password, cwd).then((result) =>
            err.write(result.ok
              ? `ghost: serving sessions for ${cwd}; the control socket is up (ghost ctl hello)\n`
              : `ghost: the server listens, but ${cwd} did not open (${result.error}); the control socket waits for the first client\n`))
        }
      }
    })
    stream.on("end", () => rest && to.write(`${maskLine(rest)}\n`))
  }
  relay(child.stdout, out)
  relay(child.stderr, err)
  const forward = (signal) => child.kill(signal)
  const names = ["SIGINT", "SIGTERM", "SIGHUP"]
  for (const name of names) signals.on(name, forward)
  return new Promise((resolve) =>
    child.on("exit", (code, signal) => {
      for (const name of names) signals.off(name, forward)
      resolve(code ?? (signal ? 1 : 0))
    }))
}
