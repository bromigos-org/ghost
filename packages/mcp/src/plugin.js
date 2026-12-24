// An Agent Plugin's mcp.json, turned into MCP servers for ghost.json (in OpenCode's shape, as index.js keeps them).
//
// Agent Plugins 1.0 (agent-plugins.org, "MCP servers" and "MCP runtime", read 2026-12-24 through search extracts
// only) keeps a plugin's servers in mcp.json at the plugin's root:
//
//   { "$schema": "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
//     "mcpServers": { "validator": { "type": "stdio", "command": "./bin/validator", "args": ["--strict"] } } }
//
// and says an explicit cwd is plugin-relative, or rooted at ${PLUGIN_ROOT} or ${PLUGIN_DATA}, and stays inside it.
// What ghost makes of each server:
//
//   stdio          { type: "local", command: [command, ...args], environment: env, cwd }: a command with a "/" in
//                  it that is not absolute is the plugin's own program, found in the plugin's folder; a bare name
//                  ("npx") is looked up on PATH as usual. No cwd: the server runs where the session does.
//   http, sse      { type: "remote", url, headers }: OpenCode tries streamable HTTP, then SSE, and signs in with
//                  OAuth when the server asks.
//
// ${PLUGIN_ROOT} and ${PLUGIN_DATA} become the installed plugin's folder and its data folder. Any other ${NAME}
// becomes {env:NAME}, which OpenCode fills from the environment ghost starts it with: a plugin's secrets never
// land in ghost.json. Anything else written as ${...} (a default, an expression) is refused, not guessed.
// Each server is marked "plugin": "<the plugin's name>", ghost's own key, never passed to OpenCode.

import path from "node:path"
import { NAME, validateServer } from "./index.js"

export const PLUGIN_MCP = "mcp.json"
const REMOTE = ["http", "sse"]
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value)

const inside = (root, target) => target === root || target.startsWith(`${root}${path.sep}`)

// ${PLUGIN_ROOT}, ${PLUGIN_DATA} and ${NAME} in one value; throws on any other ${...}.
function fill(value, { root, data }, where) {
  return value.replace(/\$\{([^}]*)\}/g, (_, name) => {
    if (name === "PLUGIN_ROOT") return root
    if (name === "PLUGIN_DATA") return data
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return `{env:${name}}`
    throw new Error(`${where}: "\${${name}}" is not a variable ghost can fill (\${PLUGIN_ROOT}, \${PLUGIN_DATA} or \${NAME})`)
  })
}

function strings(value, where) {
  if (value === undefined) return []
  if (!Array.isArray(value) || !value.every((part) => typeof part === "string")) throw new Error(`${where} is a list of text`)
  return value
}

function stringMap(value, where) {
  if (value === undefined) return undefined
  if (!isObject(value) || !Object.values(value).every((v) => typeof v === "string")) throw new Error(`${where} maps a name to text`)
  return value
}

// The plugin's own program: a relative command with a "/" is in the plugin's folder and stays there.
function program(command, roots, where) {
  const filled = fill(command, roots, where)
  // Which program runs is the plugin's to say, not the environment's.
  if (filled.includes("{env:")) throw new Error(`${where}: "${command}" names its program by an environment variable; give the program itself`)
  if (!filled.includes("/") || path.isAbsolute(filled)) {
    if (path.isAbsolute(filled) && filled !== path.resolve(filled)) throw new Error(`${where}: "${command}" is not a plain path`)
    return filled
  }
  const resolved = path.resolve(roots.root, filled)
  if (!inside(roots.root, resolved)) throw new Error(`${where}: "${command}" leaves the plugin's folder`)
  return resolved
}

function workingFolder(cwd, roots, where) {
  if (cwd === undefined) return undefined
  if (typeof cwd !== "string" || !cwd) throw new Error(`${where} is a folder`)
  const base = cwd.startsWith("${PLUGIN_DATA}") ? roots.data : roots.root
  if (path.isAbsolute(cwd)) throw new Error(`${where}: "${cwd}" must be inside the plugin (relative, or under \${PLUGIN_ROOT} or \${PLUGIN_DATA})`)
  const resolved = path.resolve(roots.root, fill(cwd, roots, where))
  if (!inside(base, resolved)) throw new Error(`${where}: "${cwd}" must stay inside ${base === roots.data ? "${PLUGIN_DATA}" : "the plugin's folder"}`)
  return resolved
}

// The servers of a plugin's mcp.json, ready for ghost.json: { "<name>": server }. `json` is the parsed file;
// `root` is where the plugin is installed, `data` its data folder, `plugin` its name, `file` the file's path
// for messages. Throws an Error naming the file, the server and why when a server cannot be used as written.
export function pluginServers(json, { root, data, plugin, file = PLUGIN_MCP }) {
  if (!isObject(json)) throw new Error(`${file}: must hold a JSON object`)
  if (json.mcpServers === undefined) return {}
  if (!isObject(json.mcpServers)) throw new Error(`${file}: "mcpServers" maps a name to a server`)
  const roots = { root: path.resolve(root), data: path.resolve(data) }
  const out = {}
  for (const [name, entry] of Object.entries(json.mcpServers)) {
    const where = `${file}: mcpServers.${name}`
    if (!NAME.test(name)) throw new Error(`${where}: a name is letters, digits, _ . or -, at most 64`)
    if (!isObject(entry)) throw new Error(`${where}: a server is an object`)
    const type = entry.type ?? (entry.command !== undefined ? "stdio" : entry.url !== undefined ? "http" : undefined)
    let server
    if (type === "stdio") {
      if (typeof entry.command !== "string" || !entry.command) throw new Error(`${where}: "command" is the program to run`)
      const env = stringMap(entry.env, `${where}.env`)
      const cwd = workingFolder(entry.cwd, roots, `${where}.cwd`)
      server = {
        type: "local",
        command: [program(entry.command, roots, `${where}.command`), ...strings(entry.args, `${where}.args`).map((arg) => fill(arg, roots, `${where}.args`))],
        ...(env ? { environment: Object.fromEntries(Object.entries(env).map(([key, value]) => [key, fill(value, roots, `${where}.env.${key}`)])) } : {}),
        ...(cwd ? { cwd } : {}),
      }
    } else if (REMOTE.includes(type)) {
      if (typeof entry.url !== "string" || !entry.url) throw new Error(`${where}: "url" is the server's address`)
      const headers = stringMap(entry.headers, `${where}.headers`)
      server = {
        type: "remote",
        url: fill(entry.url, roots, `${where}.url`),
        ...(headers ? { headers: Object.fromEntries(Object.entries(headers).map(([key, value]) => [key, fill(value, roots, `${where}.headers.${key}`)])) } : {}),
      }
    } else throw new Error(`${where}: "type" is "stdio" (a command), "http" or "sse" (a URL)${type === undefined ? "" : `, not ${JSON.stringify(type)}`}`)
    server.plugin = plugin
    const problems = validateServer(name, server)
    if (problems.length) throw new Error(`${where}: ${problems.join("; ")}`)
    out[name] = server
  }
  return out
}
