// `npm test`: node's test runner over every test file, with a temp folder of its own that must be empty
// when the tests end. A test that leaves something behind fails the run, by name: nothing else cleans a
// developer's temp folder. Arguments are node's (`npm test -- --test-name-pattern x`); a file or a
// pattern among them runs instead of the whole suite. GHOST_TEST_LOGIN=builder runs it as if that were the login: a
// package is built under a login of its own, and a person's can be any word ghost has a meaning for.
import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const SUITE = ["test/*.test.js", "packages/*/test/*.test.js", "adapters/*/test/*.test.js", "contract/test/*.test.js", "opencode-layer/test/*.test.js", "bench/test/*.test.js"]
const SHOWN = 10

const args = process.argv.slice(2)
const named = args.some((arg) => !arg.startsWith("-") && (arg.includes("*") || fs.existsSync(arg)))
// Unix socket paths are short (104 bytes on macOS), so the folder never sits under a long temp root.
const temp = fs.mkdtempSync(path.join(os.tmpdir().length < 26 ? os.tmpdir() : "/tmp", "gt-"))
// npm keeps node's compile cache in the temp folder, for reuse: not a test's leftover, so it is off here.
// A home of its own as well: a test that forgets to name a folder must not write into the settings of whoever runs it (30 December 2026: one did).
const home = path.join(temp, "home")
fs.mkdirSync(home)
const own = { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, ".config"), XDG_DATA_HOME: path.join(home, ".local", "share"), XDG_STATE_HOME: path.join(home, ".local", "state") }
const env = { ...process.env, ...own, GHOST_MIRROR: "off", NODE_DISABLE_COMPILE_CACHE: "1", TMPDIR: temp, TMP: temp, TEMP: temp }
// After a commit git starts its housekeeping in the background, and its files come and go in a test's repository while
// the test copies or removes it. No test's git starts any.
for (const key of ["maintenance.auto", "gc.auto"]) {
  const at = Number(env.GIT_CONFIG_COUNT ?? 0)
  Object.assign(env, { GIT_CONFIG_COUNT: String(at + 1), [`GIT_CONFIG_KEY_${at}`]: key, [`GIT_CONFIG_VALUE_${at}`]: key === "gc.auto" ? "0" : "false" })
}
if (process.env.GHOST_TEST_LOGIN) {
  const login = process.env.GHOST_TEST_LOGIN
  const as = new URL("../test/login.mjs", import.meta.url).href
  Object.assign(env, { USER: login, LOGNAME: login, NODE_OPTIONS: `${env.NODE_OPTIONS ?? ""} --import=${as}`.trim() })
}
const child = spawn(process.execPath, ["--test", "--test-timeout=120000", "--test-force-exit", ...args, ...(named ? [] : SUITE)], { env, stdio: "inherit" })

// Ctrl-C reaches node too; this stays to clean up after it.
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => child.kill(signal))

const { code, signal } = await new Promise((resolve, reject) => {
  child.on("error", reject)
  child.on("exit", (code, signal) => resolve({ code, signal }))
}).catch((error) => {
  fs.rmSync(temp, { recursive: true, force: true })
  throw error
})

// Empty unless a test wrote into its home, which is then named like anything else it left.
try {
  fs.rmdirSync(home)
} catch (error) {
  // Something is in it, or a test took it away. Anything else is a fault of this run's.
  if (!["ENOTEMPTY", "EEXIST", "ENOENT"].includes(error.code)) throw error
}
const left = fs.readdirSync(temp).sort()
const inside = (name) => {
  try {
    return fs.readdirSync(path.join(temp, name)).slice(0, 4).join(", ") || "empty"
  } catch {
    return "a file"
  }
}
const list = left.slice(0, SHOWN).map((name) => `  ${name} (${inside(name)})`)
fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 })

// A run that was stopped had no chance to clean up.
if (signal) process.exit(1)
if (left.length) {
  console.error(`\nThe tests left ${left.length} ${left.length === 1 ? "thing" : "things"} in their temp folder:`)
  console.error(list.join("\n") + (left.length > SHOWN ? `\n  and ${left.length - SHOWN} more` : ""))
  console.error("Make temp folders with tempDir() from test/temp.js, which removes them when the test file ends.")
}
process.exit(code || (left.length ? 1 : 0))
