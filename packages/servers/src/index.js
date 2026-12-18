// Several of your own computers' models, with no gateway: ghost.json "servers" names OpenAI-compatible
// servers (Ollama, LM Studio, vLLM, llama.cpp) besides the gateway `ghost setup --gateway` keeps:
//
//   "servers": {
//     "desk":   { "url": "http://desk:11434/v1", "key": "none" },
//     "laptop": { "url": "https://laptop:8443/v1", "key": "keyring", "ca": "/etc/ghost/lan-ca.pem" }
//   }
//
// A role is put on one with "server/model" in "models" ({ "local-coder": "desk/qwen3-coder:30b" }), and a
// fallover chain may name "desk/qwen3:8b" directly. The gateway stays the default server ("gateway"): a role
// with no "server/" prefix runs there, as before. Each server is its own OpenCode provider ("ghost-<name>";
// the gateway keeps "lab"), its key added to each request by ghost's plugin (packages/keys). Like the gateway's, a server's key lives
// in the login keyring or a 0600 file (`key`: "keyring", "file" or "none"), never in ghost.json or in
// OpenCode's settings. Nothing here talks to a network except `listServers`, which asks each server's
// /models.

import fs from "node:fs"
import { DEFAULT_SERVER } from "../../jobs/src/routing.js"
import { PLACEHOLDER } from "../../keys/src/index.js"
import { keyFilePath, keyringRead, listModels } from "../../gateway/src/index.js"

export { DEFAULT_SERVER }
export const NAME = /^[a-z][a-z0-9-]{0,30}$/
const STORES = ["keyring", "file", "none"]

// Problems with ghost.json "servers" (empty when sound).
export function validateServers(servers) {
  if (servers === undefined) return []
  if (!servers || typeof servers !== "object" || Array.isArray(servers)) return ['"servers" maps a name to a server, e.g. { "desk": { "url": "http://desk:11434/v1" } }']
  const problems = []
  for (const [name, entry] of Object.entries(servers)) {
    const at = `servers.${name}`
    if (name === DEFAULT_SERVER) problems.push(`${at}: "${DEFAULT_SERVER}" is the name of the gateway itself (ghost setup --gateway); pick another name`)
    else if (!NAME.test(name)) problems.push(`${at}: a server's name is a lower-case word (letters, digits and hyphens), such as "desk"`)
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      problems.push(`${at}: a server is an object, e.g. { "url": "http://desk:11434/v1" }`)
      continue
    }
    if (typeof entry.url !== "string" || !/^https?:\/\/[^\s/]+/.test(entry.url)) problems.push(`${at}: "url" is the server's http(s) address, such as http://desk:11434/v1`)
    if ("key" in entry && !STORES.includes(entry.key)) problems.push(`${at}: "key" says where its key is kept: "keyring", "file" or "none" (the key itself never goes in ghost.json)`)
    if ("ca" in entry && (typeof entry.ca !== "string" || !entry.ca.trim())) problems.push(`${at}: "ca" is the path of a private CA's certificate`)
  }
  return problems
}

// The named servers' names, in ghost.json's order (the gateway is not among them).
export const serverNames = (user = {}) => Object.keys((user && typeof user.servers === "object" && !Array.isArray(user.servers) && user.servers) || {}).filter((name) => name !== DEFAULT_SERVER)

// An account of yours (packages/providers) is a server with no address: OpenCode's own provider for it, as `entry.account`.
export const providerId = (name, entry = null) => (name === DEFAULT_SERVER ? "lab" : (entry?.account ?? `ghost-${name}`))
export const keyEnv = (name) => (name === DEFAULT_SERVER ? "GHOST_GATEWAY_KEY" : `GHOST_SERVER_${name.toUpperCase().replace(/-/g, "_")}_KEY`)
const trim = (url) => (url || "").trim().replace(/\/+$/, "")

// One named server as ghost uses it now: { name, url, key, keyFrom, ca, missingKey }. Its key from the
// environment (GHOST_SERVER_<NAME>_KEY), else where ghost.json says it is kept.
// `withKey: false`: no key is read from anywhere.
export function resolveServer(name, saved = {}, { configFile, env = process.env, withKey = true } = {}) {
  const url = trim(saved.url)
  if (!withKey) return { name, url, key: "", keyFrom: null, ca: saved.ca || null, missingKey: null }
  let key = env[keyEnv(name)] || ""
  let keyFrom = key ? "environment" : null
  const store = saved.key ?? "none"
  if (!key && store === "none") keyFrom = "none"
  else if (!key && store === "keyring") {
    key = keyringRead(url, env)
    keyFrom = key ? "keyring" : null
  } else if (!key && store === "file" && configFile) {
    try {
      key = fs.readFileSync(keyFilePath(configFile, name), "utf8").trim()
      keyFrom = key ? "file" : null
    } catch {}
  }
  return { name, url, key, keyFrom, ca: saved.ca || null, missingKey: !key && store !== "none" ? store : null }
}

export function resolveServers(user = {}, options = {}) {
  return serverNames(user).map((name) => resolveServer(name, user.servers[name], options))
}

// What each server serves now: { <name>: { url, checked, models | null, error? } }, the gateway as "gateway"
// when it is set. All at once, each with its own time limit, so one computer that is off costs one timeout.
export async function listServers({ gateway = null, servers = [], timeoutMs = 4000, list = listModels } = {}) {
  const all = [...(gateway?.url ? [{ name: DEFAULT_SERVER, ...gateway }] : []), ...servers]
  const found = await Promise.all(all.map(async (server) => [server.name, { url: server.url, ...(await list(server.url, server.key, { timeoutMs })) }]))
  return Object.fromEntries(found)
}

// The plugin's `servers` option: which OpenCode provider each server is, its URL for the health probe, and
// the name its key has among the ones ghost holds (the key itself never).
export function pluginServers({ gatewayUrl = null, servers = [] } = {}) {
  return Object.fromEntries([
    ...(gatewayUrl ? [[DEFAULT_SERVER, { provider: providerId(DEFAULT_SERVER), url: gatewayUrl, keyEnv: keyEnv(DEFAULT_SERVER) }]] : []),
    ...servers.map((server) => [server.name, server.account ? { provider: server.account, account: true } : { provider: providerId(server.name), url: server.url, keyEnv: keyEnv(server.name) }]),
  ])
}

// One OpenCode provider for a server, listing `routes` (its model ids).
// `label`: a model id's display name (packages/jobs payers.js: the model and who pays for it); the id itself by
// default. `price`: its price per million tokens ({ input, output }), or null for none.
export function openCodeProvider(name, url, routes, label = (id) => id, price = () => null) {
  return {
    name: name === DEFAULT_SERVER ? "ghost gateway" : `ghost server ${name}`,
    settings: { baseURL: url, apiKey: PLACEHOLDER },
    models: Object.fromEntries(
      routes.map((id) => [
        id,
        {
          name: label(id),
          package: "@opencode/ai/providers/openai-compatible",
          limit: { context: 128000, output: 32000 },
          cost: { input: price(id)?.input ?? 0, output: price(id)?.output ?? 0, cache: { read: 0, write: 0 } },
        },
      ]),
    ),
  }
}

export { browse, decodeRecords, encodeQuery, servicesFrom } from "./mdns.js"
export { isPrivateAddress, KINDS, parseHost, PORTS, probe, scan, SERVICE_TYPES, suggestName } from "./scan.js"
