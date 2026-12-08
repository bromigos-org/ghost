// `ghost setup --scan`: the Ollama, LM Studio and vLLM servers on your own network. Two ways in:
//   - mDNS, where a server advertises itself (_ollama._tcp, _lmstudio._tcp, _vllm._tcp, _openai._tcp);
//     none of the three does out of the box, so most are found the second way;
//   - the hostnames you pass (--host desk, --host desk:8000), plus this computer, each asked
//     on the three servers' usual ports (11434, 1234, 8000) unless you give one.
// Every address is checked first: only loopback, private (RFC 1918, IPv6 unique-local) and link-local
// addresses are asked anything. A name that points anywhere else is skipped and said so. Nothing goes to
// the internet, and nothing is scanned beyond the names you give and the local link.

import dns from "node:dns"
import net from "node:net"
import { browse as mdnsBrowse } from "./mdns.js"

export const KINDS = {
  ollama: { label: "Ollama", port: 11434 },
  lmstudio: { label: "LM Studio", port: 1234 },
  vllm: { label: "vLLM", port: 8000 },
  openai: { label: "OpenAI-compatible server", port: null },
}
export const SERVICE_TYPES = { "_ollama._tcp.local": "ollama", "_lmstudio._tcp.local": "lmstudio", "_vllm._tcp.local": "vllm", "_openai._tcp.local": "openai" }
export const PORTS = [KINDS.ollama.port, KINDS.lmstudio.port, KINDS.vllm.port]

// Whether an address is this computer or on the local network: 127/8, 10/8, 172.16/12, 192.168/16,
// 169.254/16, ::1, fe80::/10, fc00::/7 (and IPv4 written as IPv6).
export function isPrivateAddress(address) {
  const kind = net.isIP(address)
  if (kind === 4) {
    const [a, b] = address.split(".").map(Number)
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)
  }
  if (kind !== 6) return false
  const lower = address.toLowerCase().split("%")[0]
  const mapped = lower.match(/^(?:0{0,4}:){0,5}:?ffff:(\d+\.\d+\.\d+\.\d+)$/)
  if (mapped) return isPrivateAddress(mapped[1])
  if (lower === "::1" || /^(0{1,4}:){7}0{0,3}1$/.test(lower)) return true
  const first = parseInt(lower.split(":")[0] || "0", 16)
  return (first & 0xffc0) === 0xfe80 || (first & 0xfe00) === 0xfc00
}

// "desk", "desk:8080", "[fe80::1]:1234" -> { host, port | null }
export function parseHost(text) {
  const value = String(text ?? "").trim()
  const bracket = value.match(/^\[([^\]]+)\](?::(\d+))?$/)
  if (bracket) return { host: bracket[1], port: bracket[2] ? Number(bracket[2]) : null }
  if (net.isIP(value) === 6) return { host: value, port: null }
  const plain = value.match(/^([^:\s/]+)(?::(\d+))?$/)
  if (!plain) throw new Error(`${JSON.stringify(value)} is not a host name, such as desk or desk:8000`)
  return { host: plain[1], port: plain[2] ? Number(plain[2]) : null }
}

const hostPart = (host) => (net.isIP(host) === 6 ? `[${host}]` : host)

async function getJson(fetchImpl, url, timeoutMs) {
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs), redirect: "error" })
  const status = response.status
  let body = null
  try {
    body = await response.json()
  } catch {}
  return { status, body }
}

// Ask one address and port: its /v1/models, and what kind of server it is.
// Returns null (nothing answers there) or { kind, models, needsKey }.
export async function probe(address, port, { timeoutMs = 2000, fetchImpl = fetch, hint = null } = {}) {
  const base = `http://${hostPart(address)}:${port}`
  let answer
  try {
    answer = await getJson(fetchImpl, `${base}/v1/models`, timeoutMs)
  } catch {
    return null
  }
  const needsKey = answer.status === 401 || answer.status === 403
  if (!needsKey && (answer.status !== 200 || !Array.isArray(answer.body?.data))) return null
  const data = needsKey ? [] : answer.body.data
  const owners = new Set(data.map((model) => model?.owned_by))
  let kind = hint && KINDS[hint] && hint !== "openai" ? hint : null
  if (!kind && owners.has("vllm")) kind = "vllm"
  if (!kind && owners.has("library")) kind = "ollama"
  if (!kind && owners.has("organization_owner")) kind = "lmstudio"
  if (!kind) {
    const version = await getJson(fetchImpl, `${base}/api/version`, timeoutMs).catch(() => null)
    if (version?.status === 200 && typeof version.body?.version === "string") kind = "ollama"
  }
  if (!kind) kind = Object.entries(KINDS).find(([, entry]) => entry.port === port)?.[0] ?? "openai"
  return { kind, models: data.map((model) => model?.id).filter((id) => typeof id === "string"), needsKey }
}

// Find the servers. Returns { found: [...], skipped: [{ host, why }] }; each found server is
// { url, host, address, port, kind, label, models, needsKey, via: "mdns" | "host" | "this computer" }.
export async function scan({ hosts = [], localhost = true, mdns = true, timeoutMs = 2000, lookup = (host) => dns.promises.lookup(host, { all: true }), browse = mdnsBrowse, fetchImpl = fetch } = {}) {
  const targets = [] // { host, address, ports, via, hint }
  const skipped = []
  const seenHost = new Set()

  const addHost = async (text, via) => {
    let parsed
    try {
      parsed = parseHost(text)
    } catch (error) {
      skipped.push({ host: String(text), why: error.message })
      return
    }
    const key = `${parsed.host}:${parsed.port ?? ""}`
    if (seenHost.has(key)) return
    seenHost.add(key)
    let addresses
    if (net.isIP(parsed.host)) addresses = [parsed.host]
    else {
      try {
        addresses = (await lookup(parsed.host)).map((entry) => entry.address ?? entry)
      } catch {
        skipped.push({ host: parsed.host, why: "no such name on this network" })
        return
      }
    }
    const outside = addresses.filter((address) => !isPrivateAddress(address))
    if (!addresses.length || outside.length) {
      skipped.push({ host: parsed.host, why: `${outside[0] ?? "it"} is not on your own network; ghost only asks computers on your LAN` })
      return
    }
    const address = addresses.find((a) => net.isIP(a) === 4) ?? addresses[0]
    targets.push({ host: parsed.host, address, ports: parsed.port ? [parsed.port] : PORTS, via })
  }

  if (mdns) {
    const services = await browse({ types: Object.keys(SERVICE_TYPES), timeoutMs: Math.min(timeoutMs, 1500) }).catch(() => [])
    for (const service of services) {
      const host = service.host.replace(/\.$/, "")
      const addresses = service.addresses.filter(isPrivateAddress)
      if (service.addresses.length && !addresses.length) {
        skipped.push({ host, why: `${service.addresses[0]} is not on your own network; ghost only asks computers on your LAN` })
        continue
      }
      if (!addresses.length) {
        await addHost(`${host}:${service.port}`, "mdns")
        continue
      }
      const address = addresses.find((a) => net.isIP(a) === 4) ?? addresses[0]
      targets.push({ host, address, ports: [service.port], via: "mdns", hint: SERVICE_TYPES[service.type] })
    }
  }
  for (const host of hosts) await addHost(host, "host")
  if (localhost) targets.push({ host: "127.0.0.1", address: "127.0.0.1", ports: PORTS, via: "this computer" })

  const tried = new Set()
  const asks = []
  for (const target of targets) {
    for (const port of target.ports) {
      const key = `${target.address}:${port}`
      if (tried.has(key)) continue
      tried.add(key)
      asks.push(
        probe(target.address, port, { timeoutMs, fetchImpl, hint: target.hint }).then((answer) =>
          answer
            ? {
                url: `http://${hostPart(target.host)}:${port}/v1`,
                host: target.host,
                address: target.address,
                port,
                kind: answer.kind,
                label: KINDS[answer.kind].label,
                models: answer.models,
                needsKey: answer.needsKey,
                via: target.via,
              }
            : null,
        ),
      )
    }
  }
  const found = (await Promise.all(asks)).filter(Boolean)
  return { found, skipped }
}

// A name to offer for a found server: the host's first label ("desk" for desk or for its mDNS name), "this-computer" for
// this one, made to fit ghost.json's names and not to clash with `taken`.
export function suggestName(server, taken = new Set()) {
  let base = server.via === "this computer" ? "this-computer" : net.isIP(server.host) ? `${server.kind}-${server.host.replace(/[^0-9a-f]+/gi, "-")}` : server.host.split(".")[0]
  base = base.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^[^a-z]+/, "").replace(/-+$/, "").slice(0, 31) || server.kind
  let name = base
  for (let n = 2; taken.has(name) || name === "gateway"; n++) name = `${base}-${n}`
  return name
}
