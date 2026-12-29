// MCP servers for ghost. They are kept in ghost.json under "mcp": { "servers": { "<name>": {...} } }, in OpenCode's
// own shape, so an entry copied from an OpenCode settings file works here unchanged. ghost writes them into the
// OpenCode settings it runs with, and OpenCode's MCP client does the rest:
// - protocol negotiation: 2026-07-28 when the server has it, else the initialize handshake;
// - OAuth sign-in for remote servers: Client ID Metadata Document, PKCE, RFC 8707 resource, RFC 9207 `iss`
//   checked before the code is redeemed, credentials kept per issuer.
//
//   local   { "type": "local", "command": ["npx", "-y", "pkg"], "environment": { "TOKEN": "{env:TOKEN}" } }
//   remote  { "type": "remote", "url": "https://mcp.example.com/mcp", "headers": {...}, "oauth": {...} | false }
//
// ghost's own key, never passed to OpenCode: "readOnlyTools", the tools of that server you count as read-only.
// Read-only jobs (scout, reviewer, ...) may call those and no other tool of the server (packages/jobs tools.js).
// `ghost mcp trust <name>` fills it from the server's own annotations, once, for you to keep.
// And "plugin": the Agent Plugin a server came with (`ghost install`, plugin.js), so installing it again
// replaces that plugin's servers and never one you added yourself.
//
// A secret is never written into ghost.json by ghost: a header or variable that holds one is written as
// {env:NAME}, which OpenCode fills from the environment ghost starts it with.

export { createRepairNotes } from "./repair-notes.js"

// The keys OpenCode 2.4 reads for a server (packages/schema/src/mcp.ts); nothing else is passed on.
const OPENCODE_KEYS = {
  local: ["type", "command", "cwd", "environment", "disabled", "codemode", "timeout", "protocol", "pool"],
  remote: ["type", "url", "headers", "oauth", "disabled", "codemode", "timeout", "protocol", "pool"],
}
const OAUTH_KEYS = ["client_id", "client_secret", "scope", "callback_port", "redirect_uri", "auth_server_metadata_url"]
const PROTOCOLS = ["legacy", "auto", "2026-07-28"]
export const NAME = /^[A-Za-z0-9_.-]{1,64}$/

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value)
const stringMap = (value) => isObject(value) && Object.values(value).every((v) => typeof v === "string")
const isLoopback = (host) => ["localhost", "127.0.0.1", "[::1]", "::1"].includes(host) || host.endsWith(".localhost")

// The servers of a ghost.json (an empty object when it has none).
export const serversOf = (config = {}) => (isObject(config.mcp) && isObject(config.mcp.servers) ? config.mcp.servers : {})

// Problems with the "mcp" part of a ghost.json ([] when sound).
export function validateMcp(mcp) {
  if (mcp === undefined) return []
  if (!isObject(mcp)) return ['"mcp" is an object: { "servers": { "<name>": {...} } }']
  const problems = []
  for (const key of Object.keys(mcp)) if (!["servers", "timeout"].includes(key)) problems.push(`"mcp.${key}" is not a setting; servers go under "mcp.servers"`)
  if (mcp.servers === undefined) return problems
  if (!isObject(mcp.servers)) return [...problems, '"mcp.servers" maps a name to a server']
  for (const [name, server] of Object.entries(mcp.servers)) problems.push(...validateServer(name, server).map((p) => `mcp.servers.${name}: ${p}`))
  return problems
}

export function validateServer(name, server) {
  const problems = []
  if (!NAME.test(name)) problems.push("a name is letters, digits, _ . or -, at most 64")
  if (!isObject(server)) return [...problems, "a server is an object"]
  if (server.type === "local") {
    if (!Array.isArray(server.command) || !server.command.length || !server.command.every((part) => typeof part === "string" && part !== ""))
      problems.push('"command" is the program and its arguments, e.g. ["npx", "-y", "some-server"]')
    if (server.environment !== undefined && !stringMap(server.environment)) problems.push('"environment" maps a name to a value')
    if (server.cwd !== undefined && typeof server.cwd !== "string") problems.push('"cwd" is a folder')
  } else if (server.type === "remote") {
    let url = null
    try {
      url = new URL(server.url)
    } catch {}
    if (!url || !["https:", "http:"].includes(url.protocol)) problems.push('"url" is the server\'s http(s) address')
    if (server.headers !== undefined && !stringMap(server.headers)) problems.push('"headers" maps a header to a value')
    if (server.oauth !== undefined && server.oauth !== false) {
      if (!isObject(server.oauth)) problems.push('"oauth" is false or an object')
      else for (const key of Object.keys(server.oauth)) if (!OAUTH_KEYS.includes(key)) problems.push(`"oauth.${key}" is not an OAuth setting (${OAUTH_KEYS.join(", ")})`)
    }
  } else problems.push('"type" is "local" (a command) or "remote" (a URL)')
  if (server.protocol !== undefined && !PROTOCOLS.includes(server.protocol)) problems.push(`"protocol" is one of ${PROTOCOLS.join(", ")}`)
  if (server.readOnlyTools !== undefined && !(Array.isArray(server.readOnlyTools) && server.readOnlyTools.every((t) => typeof t === "string" && t !== "")))
    problems.push('"readOnlyTools" is a list of the server\'s tool names')
  if (server.plugin !== undefined && !(typeof server.plugin === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(server.plugin) && server.plugin.length <= 64))
    problems.push('"plugin" is the name of the Agent Plugin the server came with')
  for (const key of ["disabled", "codemode", "pool"]) if (server[key] !== undefined && typeof server[key] !== "boolean") problems.push(`"${key}" is true or false`)
  return problems
}

// Warnings that do not stop a server being kept.
export function warningsFor(name, server) {
  const warnings = []
  if (server.type === "remote") {
    const url = new URL(server.url)
    if (url.protocol === "http:" && !isLoopback(url.hostname))
      warnings.push(`${name}: ${url.origin} is plain http; a token sent to it can be read on the way. Use https unless it is on your own network.`)
  }
  for (const [where, map] of [["header", server.headers], ["variable", server.environment]]) {
    for (const [key, value] of Object.entries(map ?? {})) {
      if (/^(authorization|proxy-authorization|x-api-key|api-key|cookie)$/i.test(key) || /(token|secret|key|password)/i.test(key)) {
        if (!/\{env:[^}]+\}/.test(value)) warnings.push(`${name}: the ${where} ${key} holds a value written into ghost.json; write it as {env:NAME} and set NAME in your environment instead`)
      }
    }
  }
  return warnings
}

// The servers as OpenCode's settings take them: only the keys OpenCode reads.
export function forOpenCode(servers) {
  const out = {}
  for (const [name, server] of Object.entries(servers ?? {})) {
    const keys = OPENCODE_KEYS[server?.type]
    if (!keys) continue
    out[name] = Object.fromEntries(keys.filter((key) => server[key] !== undefined).map((key) => [key, server[key]]))
  }
  return out
}

// The OpenCode settings' "mcp" part for a ghost.json, or null when it has no servers.
export function opencodeMcp(config = {}) {
  const servers = forOpenCode(serversOf(config))
  if (!Object.keys(servers).length) return null
  return { ...(config.mcp.timeout !== undefined ? { timeout: config.mcp.timeout } : {}), servers }
}

// { "<server>": ["<tool>", ...] }: the tools you count as read-only, per server (servers with none left out).
export function readOnlyToolsOf(config = {}) {
  return Object.fromEntries(Object.entries(serversOf(config)).filter(([, server]) => server.readOnlyTools?.length).map(([name, server]) => [name, [...server.readOnlyTools]]))
}

export function withServer(config, name, server) {
  const problems = validateServer(name, server)
  if (problems.length) throw new Error(`${name}: ${problems.join("; ")}`)
  const mcp = isObject(config.mcp) ? config.mcp : {}
  return { ...config, mcp: { ...mcp, servers: { ...serversOf(config), [name]: server } } }
}

export function withoutServer(config, name) {
  const servers = { ...serversOf(config) }
  if (!(name in servers)) throw new Error(`no MCP server named ${name} in ghost.json`)
  delete servers[name]
  const mcp = { ...config.mcp, servers }
  if (!Object.keys(servers).length) delete mcp.servers
  const next = { ...config, mcp }
  if (!Object.keys(mcp).length) delete next.mcp
  return next
}

// One line per server for `ghost mcp list`.
export function describeServers(servers) {
  return Object.entries(servers).map(([name, server]) => {
    const where = server.type === "local" ? server.command.join(" ") : server.url
    const signIn = server.type === "remote" ? (server.oauth === false ? ", no sign-in" : ", OAuth sign-in when it asks") : ""
    const readOnly = server.readOnlyTools?.length ? `; read-only for read-only jobs: ${server.readOnlyTools.join(", ")}` : ""
    const plugin = server.plugin ? ` (from plugin ${server.plugin})` : ""
    return `${name}\t${server.type}\t${where}${signIn}${server.disabled ? " (off)" : ""}${plugin}${readOnly}`
  })
}
