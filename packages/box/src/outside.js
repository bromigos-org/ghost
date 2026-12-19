// The part of `ghost --sandbox` that stays outside the box. The box has no network; one Unix socket leads here, and
// everything that comes through it was written by a job, so nothing about it is believed. Two things answer on it:
//
//   the sender   /m/<server>/<path>  a model request for a server you connected. It adds that server's key, sends
//                only to that server's own address and only to the paths that ask a model something, follows no
//                redirect, and takes the key out of whatever comes back.
//   the proxy    CONNECT host:port, or a whole http:// address: the internet. Never this computer, never a private
//                network: the name is looked up here, and the connection goes to the address that was checked.

import dns from "node:dns/promises"
import fs from "node:fs"
import http from "node:http"
import https from "node:https"
import net from "node:net"
import tls from "node:tls"
import { Transform } from "node:stream"

// Plain http (a server on this computer or your network) is reached directly, never through a proxy the
// environment names: a request there carries its key in the clear.
const DIRECT = new http.Agent({ keepAlive: false })
// The longest a model request may take from start to end, however steadily it streams.
const LONGEST_MS = 30 * 60_000

export const DEFAULT_REQUESTS = 2000
// What a request to each kind of server may be, and how its key goes on it. A gateway or a server of yours speaks
// OpenAI's API; an account's service speaks its own. `query`: the only query each path may have.
const KINDS = {
  gateway: { auth: "bearer", GET: ["models", "model/info"], POST: ["chat/completions", "completions", "responses", "messages"] },
  openai: { auth: "bearer", GET: ["models"], POST: ["chat/completions", "responses"] },
  openrouter: { auth: "bearer", GET: ["models", "models/user"], POST: ["chat/completions"], query: { "models/user": /^output_modalities=[a-z,]+$/ } },
  anthropic: { auth: "x-api-key", GET: ["models"], POST: ["messages", "messages/count_tokens"] },
  // A ChatGPT sign-in speaks OpenAI's API with its token; the session headers OpenCode's plugin would add may pass.
  chatgpt: { auth: "bearer", GET: ["models"], POST: ["chat/completions", "responses"], pass: { "session-id": /^[A-Za-z0-9_-]{1,128}$/, "thread-id": /^[A-Za-z0-9_-]{1,128}$/, "x-client-request-id": /^[A-Za-z0-9_-]{1,128}$/ } },
  // Copilot: its own fixed headers, and of the box's only those OpenCode sets, with the values it sets.
  copilot: {
    auth: "bearer",
    GET: ["models"],
    POST: ["chat/completions", "responses", "messages"],
    fixed: { "openai-intent": "conversation-edits", "x-github-api-version": "2026-08-01" },
    pass: { "x-initiator": /^(user|agent)$/, "x-interaction-type": /^conversation-(agent|background|compaction|subagent)$/, "x-interaction-id": /^[A-Za-z0-9_-]{1,128}$/ },
  },
  google: {
    auth: "x-goog-api-key",
    GET: ["models"],
    POST: ["interactions", /^models\/[A-Za-z0-9][A-Za-z0-9._-]{0,99}:(generateContent|streamGenerateContent|countTokens)$/],
    query: { "*": /^alt=sse$/ },
  },
}
const BETAS = /^(interleaved-thinking|context-1m|compact|fast-mode|inline-tools|mid-conversation-output-config|thinking-binding-controls)-\d{4}-\d{2}-\d{2}$/
const allowed = (kind, method, what) => (KINDS[kind]?.[method] ?? []).some((path) => (typeof path === "string" ? path === what : path.test(what)))
const ASKED = new Set(["accept", "content-type", "content-length", "user-agent", "x-goog-api-client"])
const ANSWERED = new Set(["content-type", "retry-after", "cache-control", "x-request-id"])

// Every address that is this computer, a network next to it, or no single computer of the internet.
const closed = new net.BlockList()
// Written short: "10/8" is every address that begins with 10, and "192.168/16" with 192.168.
for (const range of ["0/8", "10/8", "100.64/10", "127/8", "169.254/16", "172.16/12", "192/24", "192.0.2/24", "192.88.99/24", "192.168/16", "198.18/15", "198.51.100/24", "203.0.113/24", "224/4", "240/4"]) {
  const [at, bits] = range.split("/")
  closed.addSubnet([...at.split("."), "0", "0", "0"].slice(0, 4).join("."), Number(bits), "ipv4")
}
// IPv6: only 2000::/3 is the internet, and parts of that carry an IPv4 address or are kept for tests.
const open6 = new net.BlockList()
open6.addSubnet("2000::", 3, "ipv6")
for (const [at, bits] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]]) closed.addSubnet(at, bits, "ipv6")
export function isInternet(address) {
  const family = net.isIP(address)
  if (family === 4) return !closed.check(address, "ipv4")
  return family === 6 && open6.check(address, "ipv6") && !closed.check(address, "ipv6")
}

// `--allow-host`: "example.com", "*.example.com", "example.com:8443"; "none" for nothing at all. null: any host.
export function hostList(values) {
  if (!values?.length) return null
  return values.flatMap((value) => value.split(",")).map((value) => value.trim().toLowerCase()).filter((value) => value && value !== "none").map((value) => {
    const found = /^(\*\.)?([a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)(?::(\d{1,5}))?$/.exec(value)
    if (!found) throw new Error(`--allow-host takes a host's name, such as example.com, *.example.com or example.com:8443, not ${JSON.stringify(value)}`)
    return { below: Boolean(found[1]), name: found[2], port: found[3] ? Number(found[3]) : null }
  })
}
export function hostAllowed(list, host, port) {
  const web = port === 443 || port === 80
  if (!list) return web
  const name = host.toLowerCase().replace(/\.$/, "")
  return list.some((entry) => (entry.below ? name.endsWith(`.${entry.name}`) : name === entry.name) && (entry.port ? entry.port === port : web))
}

// The address to connect to for `host`, or null: every address the name has must be the internet's.
export async function addressOf(host, { lookup = (name) => dns.lookup(name, { all: true }) } = {}) {
  const bare = host.replace(/^\[|\]$/g, "")
  if (net.isIP(bare)) return isInternet(bare) ? bare : null
  const found = await lookup(bare).catch(() => [])
  return found.length && found.every(({ address }) => isInternet(address)) ? found[0].address : null
}

// Takes `secret` out of a stream. It holds back only an end that could be the secret's beginning.
export function without(secret) {
  const key = Buffer.from(secret)
  let held = Buffer.alloc(0)
  return new Transform({
    transform(chunk, _encoding, done) {
      let all = Buffer.concat([held, chunk])
      for (let at; (at = all.indexOf(key)) !== -1; ) {
        this.push(Buffer.concat([all.subarray(0, at), Buffer.from("[key]")]))
        all = all.subarray(at + key.length)
      }
      let keep = Math.min(key.length - 1, all.length)
      while (keep > 0 && !all.subarray(all.length - keep).equals(key.subarray(0, keep))) keep--
      if (all.length > keep) this.push(all.subarray(0, all.length - keep))
      held = Buffer.from(all.subarray(all.length - keep))
      done()
    },
    flush(done) {
      done(null, held.length ? held : undefined)
    },
  })
}

// `routes`: { <server>: { url, key, ca } }. `hosts`: hostList(). Listens on the Unix socket `file`.
// -> { close, count: { models, refused } }
export async function startOutside({ file, routes, hosts = null, maxRequests = DEFAULT_REQUESTS, note = () => {}, lookup, longestMs = LONGEST_MS }) {
  const count = { models: 0, lists: 0, refused: 0 }
  const refuse = (response, status, why) => {
    count.refused++
    note(why)
    if (response.headersSent) return response.destroy()
    response.writeHead(status, { "content-type": "application/json", connection: "close" })
    response.end(JSON.stringify({ error: { message: `ghost's sandbox: ${why}`, type: "ghost_sandbox" } }))
  }

  async function send(request, response) {
    // The path is compared as it came: no decoding, no "..", no query.
    const [raw, query = null, ...more] = request.url.split("?")
    const [, , server, ...rest] = raw.split("/")
    const route = Object.hasOwn(routes, server ?? "") ? routes[server] : null
    const kind = route?.kind ?? "gateway"
    const what = rest.join("/")
    if (!route || !Object.hasOwn(KINDS, kind) || !allowed(kind, request.method, what)) return refuse(response, 403, "only model requests to the servers you connected go out with a key")
    // A query only where this path takes one, and only the one it takes.
    const queries = KINDS[kind].query ?? {}
    const rule = Object.hasOwn(queries, what) ? queries[what] : Object.hasOwn(queries, "*") ? queries["*"] : null
    const queryOk = query === null ? !more.length : !more.length && rule instanceof RegExp && rule.test(query)
    if (!queryOk) return refuse(response, 403, "only model requests to the servers you connected go out with a key")
    // Every request with a key counts: asking a model at most --max-requests times, and listing models at most ten
    // times that.
    if (request.method === "POST" ? count.models >= maxRequests : count.lists >= maxRequests * 10) return refuse(response, 403, `this session has sent its ${maxRequests} model requests (--max-requests)`)
    if (request.method === "POST") count.models++
    else count.lists++
    const url = new URL(`${route.url.replace(/\/+$/, "")}/${what}${query === null ? "" : `?${query}`}`)
    const headers = Object.fromEntries(Object.entries(request.headers).filter(([name]) => ASKED.has(name)))
    // Anthropic's version, and of its betas only those OpenCode itself asks for: others (an MCP client, fetching the
    // web) would have Anthropic's servers connect where a job says.
    if (typeof request.headers["anthropic-version"] === "string") headers["anthropic-version"] = request.headers["anthropic-version"]
    const betas = String(request.headers["anthropic-beta"] ?? "").split(",").map((beta) => beta.trim()).filter((beta) => BETAS.test(beta))
    if (betas.length) headers["anthropic-beta"] = betas.join(",")
    headers["accept-encoding"] = "identity"
    for (const [name, rule] of Object.entries(KINDS[kind].pass ?? {})) if (typeof request.headers[name] === "string" && rule.test(request.headers[name])) headers[name] = request.headers[name]
    Object.assign(headers, KINDS[kind].fixed ?? {})
    // No request outlives LONGEST_MS from here, the wait for a plan's token included: both sides are closed then.
    let onward = null
    const deadline = setTimeout(() => {
      onward?.destroy(Object.assign(new Error("took too long"), { code: "ETIMEDOUT" }))
      response.destroy()
    }, longestMs)
    deadline.unref()
    response.once("close", () => clearTimeout(deadline))
    // A plan's token is fetched for each request (plans.js), and refreshed outside first when it is about to expire.
    let key = null
    let secrets = []
    if (typeof route.key === "function") {
      // While the token is fetched (and perhaps refreshed), the box may hang up: then nothing goes out.
      request.pause()
      let gone = false
      const hangUp = () => (gone = true)
      response.once("close", hangUp)
      request.once("error", hangUp)
      try {
        ;({ token: key, secrets } = await route.key())
      } catch (error) {
        // What went wrong is said outside; the box gets a fixed message, which carries nothing of the sign-in.
        console.error(`ghost: ${server}: ${String(error?.message ?? "no token").slice(0, 300)}`)
        return gone ? undefined : refuse(response, 503, `${server}: the plan's sign-in can't be used now (expired, changed, or its refresh failed); ghost says why where it runs`)
      }
      response.off("close", hangUp)
      request.off("error", hangUp)
      if (gone || response.destroyed || request.destroyed) return
    } else key = route.key && route.key !== "none" ? route.key : null
    secrets = [...new Set([key, ...secrets].filter(Boolean))]
    if (key) {
      const auth = KINDS[kind].auth
      if (auth === "bearer") headers.authorization = `Bearer ${key}`
      else headers[auth] = key
    }
    const ca = route.ca ? { ca: [...tls.rootCertificates, fs.readFileSync(route.ca, "utf8")] } : {}
    onward = (url.protocol === "https:" ? https : http).request(url, { method: request.method, headers, ...ca, ...(url.protocol === "https:" ? {} : { agent: DIRECT }) }, (answer) => {
      // The key is taken out of what comes back as it is; a body in another encoding could hide it, so none passes.
      const encoding = String(answer.headers["content-encoding"] ?? "identity").toLowerCase()
      if (encoding !== "identity") {
        answer.destroy()
        return refuse(response, 502, `${server} answered in an encoding ghost does not pass on`)
      }
      if (answer.statusCode >= 300 && answer.statusCode < 400) {
        answer.destroy()
        return refuse(response, 502, `${server} answered with a redirect, which is not followed`)
      }
      response.writeHead(answer.statusCode, Object.fromEntries(Object.entries(answer.headers).filter(([name, value]) => ANSWERED.has(name) && !secrets.some((secret) => String(value).includes(secret)))))
      answer.on("error", () => response.destroy())
      answer.on("aborted", () => response.destroy())
      // Every value of the sign-in is taken out of what comes back, not only the one that was sent.
      secrets.reduce((stream, secret) => stream.pipe(without(secret)), answer).pipe(response)
    })
    // The message of a failed connection names the address, not the key.
    onward.on("error", (error) => refuse(response, 502, `${server} could not be reached (${error.code ?? "connection failed"})`))
    // A service that goes quiet for ten minutes is given up on, so no request waits outside for ever.
    onward.setTimeout(10 * 60_000, () => onward.destroy(Object.assign(new Error("timed out"), { code: "ETIMEDOUT" })))
    response.on("close", () => onward.destroy())
    request.on("error", () => onward.destroy())
    request.pipe(onward)
    request.resume()
  }

  async function reach(host, port) {
    if (!hostAllowed(hosts, host, port)) return { why: hosts ? `${host}:${port} is not on the list of allowed hosts (--allow-host)` : `${host}:${port} is not a web address (port 443 or 80); --allow-host ${host}:${port} allows it` }
    const address = await addressOf(host, { lookup })
    return address ? { address } : { why: `${host} is this computer, a private network or nothing at all` }
  }

  async function proxyPlain(request, response) {
    let url
    try {
      url = new URL(request.url)
    } catch {}
    if (url?.protocol !== "http:") return refuse(response, 400, "not a request this part knows")
    const { address, why } = await reach(url.hostname, Number(url.port || 80))
    if (why) return refuse(response, 403, why)
    const headers = { ...request.headers, host: url.host }
    for (const name of ["proxy-authorization", "proxy-connection", "connection"]) delete headers[name]
    const onward = http.request({ host: address, port: Number(url.port || 80), method: request.method, path: `${url.pathname}${url.search}`, headers, setHost: false }, (answer) => {
      response.writeHead(answer.statusCode, answer.headers)
      answer.on("error", () => response.destroy())
      answer.pipe(response)
    })
    onward.on("error", () => refuse(response, 502, `${url.hostname} could not be reached`))
    response.on("close", () => onward.destroy())
    request.pipe(onward)
  }

  const held = new Set()
  const server = http.createServer({ requestTimeout: 0 }, (request, response) => {
    response.on("error", () => {})
    // inside.mjs keeps this one open: when it ends, the box ends.
    if (request.url === "/hold") {
      response.writeHead(200)
      response.write("\n")
      held.add(response)
      return response.on("close", () => held.delete(response))
    }
    if (request.url.startsWith("/m/")) {
      return send(request, response).catch(() => refuse(response, 400, "not a request this part knows"))
    }
    proxyPlain(request, response).catch(() => response.destroy())
  })
  server.on("connect", async (request, socket, head) => {
    socket.on("error", () => {})
    const at = /^(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9.-]+):(\d{1,5})$/.exec(request.url)
    const { address, why } = at ? await reach(at[1], Number(at[2])) : { why: "not a host and a port" }
    if (why) {
      count.refused++
      note(why)
      return socket.end(`HTTP/1.1 403 Forbidden\r\ncontent-type: text/plain\r\nconnection: close\r\n\r\nghost's sandbox: ${why}\n`)
    }
    const onward = net.connect({ host: address, port: Number(at[2]) }, () => {
      socket.write("HTTP/1.1 200 Connection established\r\n\r\n")
      if (head.length) onward.write(head)
      onward.pipe(socket)
      socket.pipe(onward)
    })
    onward.on("error", () => socket.destroy())
    socket.on("close", () => onward.destroy())
    onward.on("close", () => socket.destroy())
  })
  server.on("clientError", (_error, socket) => socket.destroy())
  await new Promise((resolve, reject) => server.once("error", reject).listen(file, resolve))
  fs.chmodSync(file, 0o600)
  return {
    count,
    interrupt() {
      for (const response of held) response.write("interrupt\n")
    },
    // The window's new size, for the box's own terminal.
    resize(rows, columns) {
      if (Number.isInteger(rows) && Number.isInteger(columns) && rows > 0 && columns > 0) for (const response of held) response.write(`size ${rows} ${columns}\n`)
    },
    close() {
      for (const response of held) response.destroy()
      server.close()
      server.closeAllConnections()
    },
  }
}
