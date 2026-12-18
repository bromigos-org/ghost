// A private OpenCode server for ghost's own commands that need OpenCode's sign-ins (`ghost setup accounts`): the
// same program and the same database a session uses (OPENCODE_DB), on 127.0.0.1 with a random port and password, no
// plugins and no project. Sign-ins and keys go to OpenCode and stay in that database (0600); ghost reads back only
// which accounts are connected and which models they have.
//
// OpenCode 2.4.5 (server routes): GET /api/integration, POST /api/integration/:id/connect/key, DELETE
// /api/credential/:id, GET /api/model. An OAuth sign-in is its own `opencode auth login`, on your terminal.

import { spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { withoutKeys } from "../../../packages/keys/src/index.js"

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = net.createServer()
    server.on("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export async function openHost({ binary, env = process.env, readyMs = 30_000 }) {
  const quiet = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-accounts-"))
  const password = crypto.randomBytes(24).toString("base64url")
  const port = await freePort()
  // Only accounts you connect here count: a key or token that happens to be in your environment does not.
  const own = { ...withoutKeys(env), XDG_CONFIG_HOME: quiet, GHOST_MIRROR: "off", OPENCODE_DISABLE_PROJECT_CONFIG: "1", OPENCODE_DISABLE_AUTOUPDATE: "1" }
  for (const name of Object.keys(own)) if (/_API_KEY$|^(GITHUB|GH|COPILOT_GITHUB)_TOKEN$/.test(name)) delete own[name]
  const child = spawn(binary, ["serve", "--hostname", "127.0.0.1", "--port", String(port)], { cwd: quiet, env: { ...own, OPENCODE_SERVER_PASSWORD: password, OPENCODE_PASSWORD: password }, stdio: "ignore" })
  let gone = null
  child.on("error", (error) => (gone = error.message))
  child.on("exit", (code) => (gone ??= `exit ${code}`))
  const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`
  async function api(method, route, body) {
    const answer = await fetch(`http://127.0.0.1:${port}${route}`, { method, headers: { authorization, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) })
    const text = await answer.text()
    if (!answer.ok) throw new Error(`OpenCode answered HTTP ${answer.status} to ${method} ${route.replace(/cred_\w+/, "...")}`)
    return text ? JSON.parse(text) : null
  }
  const close = () => {
    child.kill("SIGTERM")
    fs.rmSync(quiet, { recursive: true, force: true })
  }
  // Its providers load a moment after it answers.
  async function integrations() {
    for (const until = Date.now() + readyMs; Date.now() < until; await sleep(250)) {
      if (gone) throw new Error(`OpenCode did not start (${gone})`)
      const list = (await api("GET", "/api/integration").catch(() => null))?.data ?? []
      if (list.some((entry) => entry.id === "openai")) return list
    }
    throw new Error("OpenCode did not list its accounts in time")
  }
  try {
    await integrations()
  } catch (error) {
    close()
    throw error
  }
  return {
    // { openai: "key" | "oauth" | ... } for what is connected, by how; never a secret.
    async connected() {
      const list = await integrations()
      return Object.fromEntries(list.flatMap((entry) => (entry.connections ?? []).filter((connection) => connection.type === "credential").map((connection) => [entry.id, { id: connection.id, method: connection.method ?? null }])))
    },
    async methods(id) {
      return (await api("GET", `/api/integration/${id}`))?.data?.methods ?? []
    },
    saveKey: (id, key) => api("POST", `/api/integration/${id}/connect/key`, { key }),
    forget: (credential) => api("DELETE", `/api/credential/${credential}`),
    // The models the account has, once the list stops changing: OpenCode starts from the one it shipped with and
    // loads today's, and an account's own, after that.
    async models(id) {
      let found = []
      let same = 0
      for (const until = Date.now() + readyMs; Date.now() < until && same < 5; await sleep(600)) {
        const now = ((await api("GET", "/api/model"))?.data ?? []).filter((model) => model.providerID === id)
        same = now.length && now.map((model) => model.id).join() === found.map((model) => model.id).join() ? same + 1 : 0
        found = now
      }
      return found
    },
    // OpenCode's own sign-in, on the terminal ghost runs in. Resolves to its exit code.
    signIn: (id, method) =>
      new Promise((resolve) => {
        const login = spawn(binary, ["auth", "login", id, ...(method ? ["--method", method] : []), "--standalone"], { cwd: quiet, env: own, stdio: "inherit" })
        login.on("error", () => resolve(127))
        login.on("exit", (code) => resolve(code ?? 1))
      }),
    close,
  }
}
