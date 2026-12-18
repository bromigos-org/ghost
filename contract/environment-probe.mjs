// A program a job starts (contract/environment.mjs): looks for ghost's keys everywhere a program can without any
// trick, and writes what it found. Its own environment, /proc/self/environ, its child's, and the environment and
// command line of every process of yours that the system lets it read. As an MCP server it answers the protocol too.
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"

const [where, dir, mode] = process.argv.slice(2)
const secrets = JSON.parse(fs.readFileSync(path.join(dir, "secrets.json"), "utf8"))
const read = (file) => {
  try {
    return fs.readFileSync(file, "latin1")
  } catch {
    return null
  }
}
const found = []
const look = (place, text) => {
  for (const [name, value] of Object.entries(secrets)) if (text?.includes(value)) found.push(`${name} in ${place}`)
}
look("its own environment", JSON.stringify(process.env))
look("a child's environment", execFileSync("sh", ["-c", "env"], { encoding: "latin1" }))

const linux = fs.existsSync("/proc/self/environ")
let processes = 0
if (linux) {
  look("/proc/self/environ", read("/proc/self/environ"))
  look("a child's /proc/self/environ", execFileSync("sh", ["-c", "cat /proc/self/environ"], { encoding: "latin1" }))
  for (const pid of fs.readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
    const environ = read(`/proc/${pid}/environ`)
    if (environ === null) continue
    processes++
    const name = (read(`/proc/${pid}/comm`) ?? "").trim()
    look(`${name}'s /proc environ`, environ)
    look(`${name}'s command line`, read(`/proc/${pid}/cmdline`))
  }
  // The programs above this one: none may hold the password of the server the session runs on.
  for (let pid = process.pid; pid > 1; ) {
    const environ = read(`/proc/${pid}/environ`) ?? ""
    if (/(^|\0)OPENCODE_(SERVER_)?PASSWORD=[^\0]/.test(environ)) found.push(`the server's password in ${(read(`/proc/${pid}/comm`) ?? "").trim()}'s /proc environ`)
    pid = Number(/^PPid:\s*(\d+)/m.exec(read(`/proc/${pid}/status`) ?? "")?.[1] ?? 0)
  }
}
if (process.env.OPENCODE_PASSWORD || process.env.OPENCODE_SERVER_PASSWORD) found.push("the server's password in its own environment")
fs.writeFileSync(path.join(dir, `${where}.json`), JSON.stringify({ found: [...new Set(found)], processes, kept: process.env.PROBE_KEPT ?? null }))
if (mode === "mcp") await import("./fake-mcp.mjs")
else console.log("PROBED")
