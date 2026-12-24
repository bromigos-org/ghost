// OpenCode's exit lines (its epilogue), from the real, unmodified OpenCode: recorded, and held back by ghost.
//
//   node contract/epilogue.mjs [pin|latest|dev|<version>] checks the recording and the hold (default: pin); a version
//                                                         with no recording of its own is held to the pin's
//   node contract/epilogue.mjs [pin|<version>] --record   writes packages/brand/test/fixtures/opencode-<version>-epilogue.json
//
// In a throwaway home and project it imports sessions with known ids and titles (`opencode session import`), opens
// each one in OpenCode's own TUI on a terminal (`script`), quits it with Ctrl-C twice, and keeps what OpenCode wrote
// once it left its screen: its epilogue. `--record` writes those bytes as the fixture the unit tests read
// (packages/brand/test/epilogue-hold.test.js). Without it, it checks that OpenCode still writes exactly the recorded
// bytes, and that with packages/brand epilogue.js's holdEpilogue in a TUI plugin, as adapters/opencode/tui.jsx puts it,
// nothing of the epilogue reaches the terminal, OpenCode's own screen still does, and the plugin is told the session
// and title it named. It also records, and then checks, what OpenCode's renderer puts on process.stdout.write while a
// plugin is loaded (a probe plugin watching the property): the unit test replays exactly that ("renderer" in the fixture).
// Linux only (`script -qec`).
import { execFileSync, spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { HOSTS, installHost } from "./host.mjs"
import { recordingFile, recordingFor } from "./recording.mjs"

const here = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(here, "..")
const args = process.argv.slice(2)
const record = args.includes("--record")
const host = installHost(args.find((arg) => !arg.startsWith("--")) ?? "pin")
const FIXTURES = path.join(ROOT, "packages", "brand", "test", "fixtures")
const FIXTURE = recordingFile(FIXTURES, host.version)

// Session ids of OpenCode's own shape ("ses_" and 26 letters and digits), fixed so a recording can be compared.
const CASES = {
  short: { session: "ses_d5d059710ffeShortTitle000A", title: "Coordinator handoff" },
  long: { session: "ses_d5d059710ffeLongTitle0000B", title: "Make the exit screen show ghost's own banner and nothing of OpenCode's" },
  dash: { session: "ses_d5d059710ffeDashTitle0000C", title: "Exit banner — ghost only" },
}

const home = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-epilogue-"))
const project = path.join(home, "project")
fs.mkdirSync(project, { recursive: true })
execFileSync("git", ["init", "-q", project])
// OpenCode names a git project by its first commit (2.4.5 refuses an import without that projectID).
execFileSync("git", ["-c", "user.name=contract", "-c", "user.email=contract@example.invalid", "commit", "-q", "--allow-empty", "-m", "root"], { cwd: project })
const projectID = execFileSync("git", ["rev-list", "--max-parents=0", "HEAD"], { cwd: project, encoding: "utf8" }).trim()
const env = { PATH: process.env.PATH, HOME: home, TERM: "xterm-256color", LANG: "C.UTF-8", XDG_CONFIG_HOME: path.join(home, "config"), XDG_DATA_HOME: path.join(home, "data"), XDG_STATE_HOME: path.join(home, "state"), XDG_CACHE_HOME: path.join(home, "cache"), OPENCODE_DISABLE_AUTOUPDATE: "1" }
const opencode = (...rest) => execFileSync(host.binary, rest, { cwd: project, env, encoding: "utf8", timeout: 60_000 })
const quote = (text) => `'${String(text).replace(/'/g, "'\\''")}'`

// A session as `opencode session export` writes it (2.4.5): its info (its id, project and title), and no messages.
for (const { session, title } of Object.values(CASES)) {
  const file = path.join(home, `${session}.json`)
  const now = Date.now()
  fs.writeFileSync(file, JSON.stringify({ info: { id: session, projectID, title, agent: "build", cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }, time: { created: now, updated: now }, location: { directory: project } }, messages: [] }))
  opencode("session", "import", file, "--standalone")
}

// Opens the session in OpenCode's TUI on a terminal, quits it, and returns what was written after its screen closed.
async function quit(session) {
  const typed = `stty rows 30 cols 100; exec ${quote(host.binary)} --standalone -s ${quote(session)}`
  const child = spawn("script", ["-qec", typed, "/dev/null"], { cwd: project, env, stdio: ["pipe", "pipe", "pipe"] })
  let output = ""
  child.stdout.setEncoding("utf8").on("data", (chunk) => (output += chunk))
  const exited = new Promise((resolve) => child.on("exit", resolve))
  const until = Date.now() + 30_000
  while (!output.includes(session.slice(-6)) && !output.includes("ctrl+p") && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 250))
  await new Promise((resolve) => setTimeout(resolve, 3000))
  for (let press = 0; press < 2; press++) {
    child.stdin.write("\x03")
    await new Promise((resolve) => setTimeout(resolve, 1500))
  }
  const code = await Promise.race([exited, new Promise((resolve) => setTimeout(() => resolve("timeout"), 15_000))])
  if (code === "timeout") child.kill("SIGKILL")
  // After it leaves the alternate screen and shows the cursor again; the terminal's \r\n back to the \n written.
  const left = output.lastIndexOf("\x1b[?1049l")
  const after = output.slice(left)
  return { code, screen: left < 0 ? output : output.slice(0, left), written: after.slice(after.lastIndexOf("\x1b[?25h") + "\x1b[?25h".length).replace(/\r\n/g, "\n") }
}

// A TUI plugin of the project's own, alone in .opencode/plugins (any other taken away first).
const plugins = path.join(project, ".opencode", "plugins")
function onlyPlugin(name, source) {
  fs.rmSync(plugins, { recursive: true, force: true })
  fs.mkdirSync(path.join(plugins, name), { recursive: true })
  fs.writeFileSync(path.join(plugins, name, "tui.js"), source)
}

// What OpenCode's renderer puts on process.stdout.write from the moment a plugin is set up to the end: "first" for
// the write the plugin found there, "other" for any other function. Watched through the property, as the hold is.
async function rendererPuts(session) {
  const log = path.join(home, "puts.jsonl")
  onlyPlugin("probe", `import fs from "node:fs"\nexport default { id: "x.probe", setup() { const first = process.stdout.write; let current = first; Object.defineProperty(process.stdout, "write", { configurable: true, enumerable: true, get: () => current, set: (fn) => { fs.appendFileSync(${JSON.stringify(log)}, (fn === first ? "first" : "other") + "\\n"); current = fn } }) } }\n`)
  const { written } = await quit(session)
  fs.rmSync(plugins, { recursive: true, force: true })
  const puts = fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").filter(Boolean) : []
  fs.rmSync(log, { force: true })
  return { puts, epilogue: written.includes(`opencode -s ${session}`) }
}

const failures = []
const check = (ok, what) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`)
  if (!ok) failures.push(what)
}

try {
  const recorded = {}
  for (const [name, { session, title }] of Object.entries(CASES)) recorded[name] = { session, title, written: (await quit(session)).written }
  const probe = await rendererPuts(CASES.short.session)
  check(probe.epilogue, "with a probe plugin watching process.stdout.write, OpenCode still writes its epilogue")
  if (record) {
    const integrity = (() => {
      try {
        const lock = JSON.parse(fs.readFileSync(path.join(path.dirname(host.binary), "..", "..", "..", ".package-lock.json"), "utf8"))
        return lock.packages?.[`node_modules/${host.binary.split("node_modules/")[1].split("/bin/")[0]}`]?.integrity ?? null
      } catch {
        return null
      }
    })()
    const source = { recorded: new Date().toISOString().slice(0, 10), by: "node contract/epilogue.mjs --record", opencode: host.reported, package: host.binary.split("node_modules/")[1].split("/bin/")[0], integrity, how: "each session imported with `opencode session import`, opened with `opencode --standalone -s <session>` on a 100x30 terminal (script -qec), quit with Ctrl-C twice; what OpenCode wrote after leaving its screen, \\r\\n as \\n. renderer.puts: each function OpenCode put on process.stdout.write after a TUI plugin's setup, in order, seen by a probe plugin watching the property: \"first\" is the write the plugin found, \"other\" any other" }
    fs.writeFileSync(FIXTURE, `${JSON.stringify({ source, renderer: { puts: probe.puts }, ...recorded }, null, 2)}\n`)
    for (const [name, { written }] of Object.entries(recorded)) check(written.includes(`opencode -s ${CASES[name].session}`), `${name}: recorded OpenCode's epilogue`)
  } else {
    // A version with no recording of its own (the nightly, a newer latest) is held to the pin's: a change is a failure.
    const against = recordingFor(FIXTURES, host.version, HOSTS.pin)
    const of = against.version === host.version ? "" : ` (OpenCode ${against.version}'s, the pin's)`
    const fixture = JSON.parse(fs.readFileSync(against.file, "utf8"))
    for (const name of Object.keys(CASES)) check(recorded[name].written === fixture[name].written, `${name}: OpenCode ${host.version} writes exactly the recorded epilogue${of}`)
    check(JSON.stringify(probe.puts) === JSON.stringify(fixture.renderer?.puts), `OpenCode ${host.version}'s renderer puts exactly the recorded writes${of} on process.stdout.write (${probe.puts.join(", ") || "none"})`)
    // Now with the hold, as ghost's TUI plugin puts it, in a plugin of the project's own.
    const log = path.join(home, "held.jsonl")
    onlyPlugin("hold", `import fs from "node:fs"\nimport { holdEpilogue } from ${JSON.stringify(pathToFileURL(path.join(ROOT, "packages", "brand", "src", "epilogue.js")).href)}\nexport default { id: "x.hold", setup() { holdEpilogue(process.stdout, (found) => fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(found) + "\\n")) } }\n`)
    const { session, title } = CASES.long
    const { written, screen } = await quit(session)
    check(!written.includes("opencode -s") && !written.includes("█"), "with the hold, nothing of OpenCode's epilogue reaches the terminal")
    // Every other write went through: OpenCode's own screen, with the session's title and its key hints, was drawn.
    check(screen.includes(title.slice(0, 20)) && screen.includes("ctrl+p"), "with the hold, OpenCode's own screen still reaches the terminal")
    const held = fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []
    check(held.length === 1 && held[0].session === session && held[0].title === `${title.slice(0, 49)}…`, "the hold is told the session and the title OpenCode named")
  }
} finally {
  fs.rmSync(home, { recursive: true, force: true })
}
process.exit(failures.length ? 1 : 0)
