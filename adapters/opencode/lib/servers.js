// Which OpenCode provider each server is, for the adapter. One server (the gateway, provider "lab") unless
// ghost.json names more: then ghost hands the plugin `servers`, { "<name>": { provider, url, keyEnv } }, the
// gateway's own entry included when it is set up. A model on a named server is "server/model" everywhere in
// the core (packages/jobs routing.js `qualify`); OpenCode is told the provider and the bare id.

import { DEFAULT_SERVER, qualify, splitServer } from "../../../packages/jobs/src/index.js"

export function serverMap(options = {}, provider = options.provider ?? "lab") {
  const servers = options.servers && typeof options.servers === "object" && !Array.isArray(options.servers) ? options.servers : null
  const names = servers ? Object.keys(servers).filter((name) => name !== DEFAULT_SERVER) : []
  const providerOf = (server) => (!server || server === DEFAULT_SERVER ? provider : (servers?.[server]?.provider ?? `ghost-${server}`))
  const serverOfProvider = (providerID) => {
    if (!servers || !providerID || providerID === provider) return DEFAULT_SERVER
    return Object.entries(servers).find(([, entry]) => entry?.provider === providerID)?.[0] ?? DEFAULT_SERVER
  }
  return {
    // Named servers are set: a server that stops answering is a reason to move (lib/fallover.js).
    on: names.length > 0,
    names,
    info: (server) => servers?.[server] ?? null,
    providers: () => [...new Set([...(servers && !servers[DEFAULT_SERVER] ? [] : [DEFAULT_SERVER]), ...names])].map((server) => ({ server, provider: providerOf(server) })),
    providerOf,
    // OpenCode's { providerID, id } for a resolved row or a "server/model" id.
    ref: (row) => ({ providerID: providerOf(row.server), id: row.model }),
    refOf(id) {
      const { server, model } = splitServer(id, names)
      return { providerID: providerOf(server), id: model }
    },
    // The core's id for OpenCode's { providerID, id }.
    idOf: (model) => (model?.id ? qualify(serverOfProvider(model.providerID), model.id) : null),
    idOfRow: (row) => (row?.model ? qualify(row.server, row.model) : null),
  }
}

// Whether a server answers: its /models, with its key from the environment ghost set for OpenCode. Any
// answer below 500 counts (a 401 is a server that is up and wants a key).
export async function probeServer(entry, { env = process.env, timeoutMs = 5000 } = {}) {
  if (!entry?.url) return false
  const key = entry.keyEnv ? env[entry.keyEnv] : ""
  try {
    const response = await fetch(`${entry.url.replace(/\/+$/, "")}/models`, { headers: key && key !== "none" ? { authorization: `Bearer ${key}` } : {}, signal: AbortSignal.timeout(timeoutMs) })
    await response.body?.cancel().catch(() => {})
    return response.status < 500
  } catch {
    return false
  }
}
