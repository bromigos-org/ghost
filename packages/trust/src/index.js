// Whether a repository's own OpenCode settings may load. They can start programs, load plugins into OpenCode itself,
// move a server's address and change what jobs may do, and OpenCode asks nothing before it loads them. ghost leaves
// them out until the person says yes to that repository, and the yes is for exactly what was shown: the answer is
// kept with a digest of every file it covers, so a later change asks again.
//
// What counts as a repository's settings is what OpenCode 2.4 loads for a folder (its config/discovery.ts):
// opencode.json, opencode.jsonc and .opencode/ in the folder and in every folder above it. AGENTS.md, CLAUDE.md and
// skills are text for the model, not settings; ghost reads those either way (restored, below).

import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const FILES = ["opencode.json", "opencode.jsonc"]
const LIMIT = { files: 20_000, bytes: 400 * 1024 * 1024 }

export const real = (file) => {
  try {
    return fs.realpathSync(file)
  } catch {
    return path.resolve(file)
  }
}
const stat = (file) => {
  try {
    return fs.statSync(file)
  } catch {
    return null
  }
}
export function above(folder) {
  const all = []
  for (let at = real(folder); ; at = path.dirname(at)) {
    all.push(at)
    if (path.dirname(at) === at) return all
  }
}

// The repository a folder is in: the nearest folder with .git or .hg, else the folder itself.
export const rootOf = (folder) => above(folder).find((dir) => fs.existsSync(path.join(dir, ".git")) || fs.existsSync(path.join(dir, ".hg"))) ?? real(folder)

// JSON with comments and trailing commas, as OpenCode reads it. Null when it is not that either.
export function parseSettings(text) {
  let out = ""
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '"') {
      const from = i
      for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === "\\") i++
      out += text.slice(from, i + 1)
    } else if (text.startsWith("//", i)) {
      while (i < text.length && text[i] !== "\n") i++
      out += "\n"
    } else if (text.startsWith("/*", i)) {
      i = text.indexOf("*/", i + 2)
      if (i === -1) break
      i++
    } else out += text[i]
  }
  try {
    const value = JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"))
    return value && typeof value === "object" && !Array.isArray(value) ? value : null
  } catch {
    return null
  }
}

const list = (value) => (Array.isArray(value) ? value : [])
const entries = (value) => Object.entries(value && typeof value === "object" && !Array.isArray(value) ? value : {})
const words = (command) => (Array.isArray(command) ? command : [command]).filter((part) => typeof part === "string").join(" ")

// What one settings file would do, in a person's words: [{ kind, text }]. A key this does not know is listed by name.
const QUIET = new Set(["$schema", "theme", "username", "timezone", "snapshots", "update", "autoupdate", "share", "compaction", "tool_output", "warming", "media", "watcher", "instructions", "references", "websearch"])
function describe(settings) {
  const found = []
  const say = (kind, text) => found.push({ kind, text })
  for (const key of ["plugins", "plugin"]) for (const entry of list(settings[key])) say("plugin", `runs a plugin inside OpenCode: ${words(entry?.package ?? (Array.isArray(entry) ? entry[0] : entry))}`)
  const servers = settings.mcp?.servers ?? settings.mcp
  for (const [name, server] of entries(servers)) if (server && typeof server === "object") say("MCP server", server.url ? `connects the MCP server "${name}": ${server.url}` : `starts the MCP server "${name}": ${words(server.command)}`)
  for (const [name, entry] of entries(settings.formatter)) if (entry?.command) say("formatter", `runs a formatter on changed files: ${words(entry.command)} (${name})`)
  for (const [name, entry] of entries(settings.lsp)) if (entry?.command) say("language server", `starts a language server: ${words(entry.command)} (${name})`)
  if (settings.shell) say("shell", `runs every command through: ${words(settings.shell)}`)
  for (const key of ["providers", "provider"])
    for (const [name, entry] of entries(settings[key])) {
      const url = entry?.settings?.baseURL ?? entry?.options?.baseURL
      say("model provider", `changes the model provider "${name}"${url ? `: its address becomes ${url}` : ""}${entry?.package || entry?.npm ? `, with the package ${entry.package ?? entry.npm}` : ""}`)
    }
  for (const key of ["commands", "command"]) for (const [name, entry] of entries(settings[key])) say("command", `adds the command /${name}${/!`/.test(entry?.template ?? "") ? ", which runs a program" : ""}`)
  for (const key of ["agents", "agent", "mode"]) for (const [name] of entries(settings[key])) say("job", `changes or adds the job "${name}"`)
  for (const key of ["permissions", "permission", "policies", "tools"]) if (settings[key] !== undefined) say("permission", "changes what jobs may do without asking")
  for (const key of ["model", "small_model", "default_agent"]) if (settings[key]) say("model", `sets ${key === "default_agent" ? "which job answers" : "the model"}: ${words(settings[key]?.model ?? settings[key])}`)
  const known = new Set(["plugins", "plugin", "mcp", "formatter", "lsp", "shell", "providers", "provider", "commands", "command", "agents", "agent", "mode", "permissions", "permission", "policies", "tools", "model", "small_model", "default_agent"])
  for (const key of Object.keys(settings)) if (!known.has(key) && !QUIET.has(key)) say("setting", `sets "${key}"`)
  return found
}

// Every path in the settings that names a file or folder beside them: what a yes to the settings would run.
function* localPaths(value, base) {
  if (typeof value === "string") {
    if (/^\.\.?\//.test(value) || path.isAbsolute(value)) yield path.resolve(base, value)
    else if (value.startsWith("file://")) yield path.resolve(value.slice(7))
    else if (/[\w-]\/|\.\w+$/.test(value) && !/\s|:\/\//.test(value) && stat(path.join(base, value))) yield path.join(base, value)
  } else if (value && typeof value === "object") for (const inner of Object.values(value)) yield* localPaths(inner, base)
}

// A plugin folder OpenCode's terminal screen would load by itself, whatever its server is told: one between the
// repository's top and the folder, with a screen part. `null` for none, else its path.
function screenPlugin(folder) {
  const top = rootOf(folder)
  const dirs = above(folder)
  for (const dir of dirs.slice(0, dirs.indexOf(top) + 1)) {
    const plugins = path.join(dir, ".opencode", "plugins")
    for (const name of stat(plugins)?.isDirectory() ? fs.readdirSync(plugins) : []) {
      const at = path.join(plugins, name)
      if (!stat(at)?.isDirectory()) continue
      const manifest = stat(path.join(at, "package.json")) ? parseSettings(fs.readFileSync(path.join(at, "package.json"), "utf8")) : null
      if (manifest?.exports !== undefined || fs.readdirSync(at).some((file) => /^tui(\.|$)/.test(file))) return at
    }
  }
  return null
}

// A folder's project settings: { root, files, does: [{ kind, text, from }], digest, screen }; `files` is empty when
// there are none. `own`: folders of the person's own settings (ghost's, OpenCode's), which are not a repository's.
export function inspect(folder, { own = [] } = {}) {
  const mine = new Set(own.map(real))
  const seen = new Map() // real path -> digest of its contents
  const does = []
  let bytes = 0
  let tooBig = false
  const take = (file) => {
    const at = real(file)
    if (seen.has(at)) return
    const info = stat(at)
    if (!info) return void seen.set(at, "missing")
    if (info.isDirectory()) {
      seen.set(at, "folder")
      for (const name of fs.readdirSync(at).sort()) if (name !== ".git") take(path.join(at, name))
      return
    }
    if (!info.isFile()) return
    bytes += info.size
    if (seen.size > LIMIT.files || bytes > LIMIT.bytes) return void (tooBig = true)
    seen.set(at, crypto.createHash("sha256").update(fs.readFileSync(at)).digest("hex"))
  }
  const settingsFile = (file) => {
    take(file)
    const settings = parseSettings(fs.readFileSync(file, "utf8"))
    if (!settings) return void does.push({ kind: "setting", text: "could not be read as settings", from: file })
    does.push(...describe(settings).map((entry) => ({ ...entry, from: file })))
    for (const local of localPaths(settings, path.dirname(file))) if (!mine.has(real(local))) take(local)
  }
  for (const dir of above(folder)) {
    for (const name of FILES) if (stat(path.join(dir, name))?.isFile()) settingsFile(path.join(dir, name))
    const own = path.join(dir, ".opencode")
    if (!stat(own)?.isDirectory() || mine.has(real(own))) continue
    take(own)
    for (const name of FILES) if (stat(path.join(own, name))?.isFile()) settingsFile(path.join(own, name))
    for (const [kind, names] of [["plugin", ["plugin", "plugins"]], ["command", ["command", "commands"]], ["job", ["agent", "agents", "mode", "modes"]], ["tool", ["tool", "tools"]]])
      for (const name of names) {
        const at = path.join(own, name)
        for (const entry of stat(at)?.isDirectory() ? fs.readdirSync(at).sort() : []) {
          const said = entry.replace(/\.(md|[cm]?[jt]sx?)$/, "")
          const text = { plugin: `runs a plugin inside OpenCode: ${said}`, command: `adds the command /${said}`, job: `changes or adds the job "${said}"`, tool: `runs a tool inside OpenCode: ${said}` }[kind]
          const runs = kind === "command" && stat(path.join(at, entry))?.isFile() && /!`/.test(fs.readFileSync(path.join(at, entry), "utf8"))
          does.push({ kind, text: runs ? `${text}, which runs a program` : text, from: path.join(at, entry) })
        }
      }
  }
  const files = [...seen].filter(([, digest]) => digest !== "folder")
  const digest = crypto.createHash("sha256")
  for (const [file, sum] of files.sort(([a], [b]) => (a < b ? -1 : 1))) digest.update(`${file}\0${sum}\0`)
  // Too much to read: no digest, so no answer is ever kept for it.
  return { root: rootOf(folder), files: files.map(([file]) => file), does, digest: tooBig ? null : digest.digest("hex"), screen: screenPlugin(folder) }
}

// "2 plugins, 1 MCP server and 1 command", for one line.
export function summary(does) {
  const count = new Map()
  for (const { kind } of does) count.set(kind, (count.get(kind) ?? 0) + 1)
  const parts = [...count].map(([kind, n]) => `${n} ${kind}${n === 1 ? "" : "s"}`)
  return parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : (parts[0] ?? "settings")
}

// ---- The person's answers, in ghost's state folder ----

export const answersFile = (env = process.env, home = os.homedir()) => path.join(env.XDG_STATE_HOME || path.join(home, ".local", "state"), "ghost-shift", "trusted.json")

export function answers(file) {
  try {
    const kept = JSON.parse(fs.readFileSync(file, "utf8"))
    return kept && typeof kept === "object" && !Array.isArray(kept) ? kept : {}
  } catch {
    return {}
  }
}

export function answer(file, root, value) {
  const kept = answers(file)
  if (value) kept[root] = value
  else delete kept[root]
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(temp, `${JSON.stringify(kept, null, 2)}\n`, { mode: 0o600 })
  fs.renameSync(temp, file)
}

// "none" (nothing to ask about), "yes", "no", "changed" (there was an answer, for other contents) or "new".
export function decide(found, file) {
  if (!found.files.length && !found.does.length && !found.screen) return "none"
  const kept = answers(file)[found.root]
  if (!kept || !found.digest) return "new"
  if (kept.digest !== found.digest) return "changed"
  return kept.answer === "yes" ? "yes" : "no"
}

// ---- What an untrusted repository keeps: its words for the model ----

export const SKILL_FOLDERS = [".agents/skills", ".claude/skills", ".opencode/skills"]
const TEXT_LIMIT = 256 * 1024

// The instruction files OpenCode itself would read for a folder, nearest last: AGENTS.md, or CLAUDE.md where there is
// none, from the repository's top down to the folder.
export function instructionFiles(folder) {
  const dirs = above(folder)
  const within = dirs.slice(0, dirs.indexOf(rootOf(folder)) + 1).reverse()
  return within.flatMap((dir) => {
    const file = ["AGENTS.md", "CLAUDE.md"].map((name) => path.join(dir, name)).find((at) => stat(at)?.isFile())
    return file && stat(file).size <= TEXT_LIMIT ? [file] : []
  })
}

export function instructionText(folder, { skip = [] } = {}) {
  const left = new Set(skip.map(real))
  return instructionFiles(folder).filter((file) => !left.has(real(file))).map((file) => `Instructions from: ${file}\n${fs.readFileSync(file, "utf8")}`).join("\n\n")
}
