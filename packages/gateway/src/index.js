// The gateway ghost talks to: an OpenAI-compatible base URL, its key and, for a private certificate
// authority, a CA file. Set once with `ghost setup`, or per shell in the environment.
//
// Where each comes from, first that is set:
//   URL  GHOST_GATEWAY_URL, then ghost.json "gateway.url", then LITELLM_BASE_URL
//   key  GHOST_GATEWAY_KEY, LAB_GATEWAY_KEY, then (for the URL setup kept) where "gateway.key" says it is:
//        "keyring" (the login keyring, through secret-tool), "file" (gateway.key beside ghost.json, 0600) or
//        "none" (a gateway that takes no key, such as Ollama's own)
//   CA   NODE_EXTRA_CA_CERTS (read by Node itself), then ghost.json "gateway.ca"
//
// The key itself is never written into ghost.json or into OpenCode's settings, and never printed.
//
// A named server (ghost.json "servers", `ghost setup --server <name> --url <url>`) is kept the same way: its
// URL and CA in ghost.json, its key in the keyring (under its URL) or in server-<name>.key beside ghost.json.

import { spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import tls from "node:tls"

export const KEYRING = { service: "ghost", account: "gateway" }

const trim = (url) => (url || "").trim().replace(/\/+$/, "")

export function keyFilePath(configFile, server = null) {
  return path.join(path.dirname(configFile), server ? `server-${server}.key` : "gateway.key")
}

function hasCommand(name, env = process.env) {
  return (env.PATH || "").split(path.delimiter).some((dir) => dir && fs.existsSync(path.join(dir, name)))
}

// Where a new key is kept by default: the login keyring when secret-tool is installed, else a file.
export function defaultStore(env = process.env) {
  return hasCommand("secret-tool", env) ? "keyring" : "file"
}

export function keyringRead(url, env = process.env) {
  const result = spawnSync("secret-tool", ["lookup", "service", KEYRING.service, "account", KEYRING.account, "gateway", url], { encoding: "utf8", env, timeout: 15_000 })
  return result.status === 0 ? result.stdout.trim() : ""
}

function keyringWrite(url, key, env, label = "ghost gateway key") {
  const result = spawnSync("secret-tool", ["store", "--label", `${label} (${url})`, "service", KEYRING.service, "account", KEYRING.account, "gateway", url], { input: key, encoding: "utf8", env, timeout: 30_000 })
  if (result.status !== 0) throw new Error(`the login keyring did not take the key (${(result.stderr || "").trim() || `secret-tool exit ${result.status}`}); try --store file`)
}

// The gateway as ghost uses it now. `config` is the parsed ghost.json, `configFile` its path.
// `withKey: false`: the address and CA only; no key is read from anywhere, and none of the keyring is asked.
export function resolveGateway({ config = {}, configFile, env = process.env, withKey = true } = {}) {
  const saved = (config && typeof config.gateway === "object" && config.gateway) || {}
  // GHOST_GATEWAY_URL beats what setup kept; LITELLM_BASE_URL, a variable other tools set too, does not.
  const url = trim(env.GHOST_GATEWAY_URL) || trim(saved.url) || trim(env.LITELLM_BASE_URL)
  const savedUsed = Boolean(url && url === trim(saved.url))
  if (!withKey) return { url, key: "", keyFrom: null, ca: env.NODE_EXTRA_CA_CERTS || saved.ca || null, missingKey: null }
  let key = env.GHOST_GATEWAY_KEY || env.LAB_GATEWAY_KEY || ""
  let keyFrom = key ? "environment" : null
  if (!key && savedUsed && saved.key === "none") keyFrom = "none"
  else if (!key && savedUsed) {
    if (saved.key === "keyring" && hasCommand("secret-tool", env)) {
      key = keyringRead(url, env)
      keyFrom = key ? "keyring" : null
    } else if (saved.key === "file" && configFile) {
      try {
        key = fs.readFileSync(keyFilePath(configFile), "utf8").trim()
        keyFrom = key ? "file" : null
      } catch {}
    }
  }
  const ca = env.NODE_EXTRA_CA_CERTS || saved.ca || null
  return { url, key, keyFrom, ca, missingKey: !key && savedUsed && saved.key && saved.key !== "none" ? saved.key : null }
}

// Trust a private CA for this process's own requests (Node 22.19 / 24.5 and later). Child processes get
// NODE_EXTRA_CA_CERTS instead.
export function trustCa(ca) {
  if (!ca || process.env.NODE_EXTRA_CA_CERTS === ca) return true
  if (typeof tls.setDefaultCACertificates !== "function") return false
  tls.setDefaultCACertificates([...tls.getCACertificates("default"), fs.readFileSync(ca, "utf8")])
  return true
}

// The model ids the gateway serves: { checked, models | null, error?, status? }.
export async function listModels(url, key, { timeoutMs = 10_000 } = {}) {
  if (!url) return { checked: false, models: null }
  try {
    const response = await fetch(`${url}/models`, { headers: key ? { authorization: `Bearer ${key}` } : {}, redirect: "error", signal: AbortSignal.timeout(timeoutMs) })
    if (!response.ok) return { checked: true, models: null, status: response.status, error: `HTTP ${response.status}${key ? "" : "; set GHOST_GATEWAY_KEY"}` }
    const body = await response.json()
    return { checked: true, models: (body.data ?? []).map((model) => model.id) }
  } catch (error) {
    return { checked: true, models: null, error: error.cause?.code ?? error.message }
  }
}

// What a LiteLLM gateway says about each of its models (`/model/info`, readable with the same key): the model
// behind each name, without its provider's prefix, the provider (who serves and bills it), and its price per
// million tokens when it has one. { <name>: { model, provider, input, output } }, or null when the gateway
// is not LiteLLM or does not answer: then every model is shown by its own name. Best effort, never in the way.
export async function modelInfo(url, key, { timeoutMs = 4000 } = {}) {
  if (!url) return null
  try {
    const response = await fetch(`${url}/model/info`, { headers: key ? { authorization: `Bearer ${key}` } : {}, redirect: "error", signal: AbortSignal.timeout(timeoutMs) })
    if (!response.ok) return null
    const body = await response.json()
    const info = {}
    for (const entry of body.data ?? []) {
      const name = entry?.model_name
      const route = entry?.litellm_params?.model
      if (typeof name !== "string" || typeof route !== "string" || info[name]) continue
      const cut = route.indexOf("/")
      const perMillion = (value) => (Number.isFinite(value) && value > 0 ? Number((value * 1e6).toPrecision(6)) : 0)
      info[name] = {
        model: cut > 0 ? route.slice(cut + 1) : route,
        provider: cut > 0 ? route.slice(0, cut) : null,
        input: perMillion(entry.model_info?.input_cost_per_token),
        output: perMillion(entry.model_info?.output_cost_per_token),
      }
    }
    return Object.keys(info).length ? info : null
  } catch {
    return null
  }
}

function writeAtomic(file, text, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(temp, text, { mode })
  fs.chmodSync(temp, mode)
  fs.renameSync(temp, file)
}

// `ghost setup`: check the gateway answers with this key, then keep the URL (and CA) in ghost.json and
// the key in the keyring or a 0600 file. Nothing is saved when the gateway refuses the key or cannot be
// reached. Returns { url, store, models }.
// With `server`, the same for one named server: kept under ghost.json "servers.<server>".
export async function setup({ url, key, ca = null, store = null, configFile, readConfig, env = process.env, server = null }) {
  url = trim(url)
  const flag = server ? "--url" : "--gateway"
  const what = server ? `server ${server}` : "gateway"
  if (!/^https?:\/\/[^\s/]+/.test(url)) throw new Error(`${flag} needs an http(s) URL, such as ${server ? "http://desk:11434/v1" : "https://gateway.example/v1"} (got ${JSON.stringify(url)})`)
  store = store || defaultStore(env)
  if (!["keyring", "file", "none"].includes(store)) throw new Error(`--store is keyring or file, not ${store}`)
  if (store === "none") key = ""
  else if (!key) throw new Error("no key given: pipe it in with --key-stdin, type it when asked, or use --no-key for a gateway that takes none")
  if (/\s/.test(key)) throw new Error("the key has a space or a line break in it; give the key alone")
  if (ca) {
    ca = path.resolve(ca)
    if (!fs.existsSync(ca)) throw new Error(`no CA file at ${ca}`)
    if (!trustCa(ca)) throw new Error(`this Node (${process.version}) cannot add a CA at run time; run setup with NODE_EXTRA_CA_CERTS=${ca}`)
  }
  const live = await listModels(url, key)
  if (!live.models) {
    if (live.status === 401 || live.status === 403) throw new Error(`the ${what} refused the key (HTTP ${live.status}); nothing was saved`)
    throw new Error(`the ${what} did not answer at ${url}/models (${live.error}); nothing was saved`)
  }
  if (store === "keyring") keyringWrite(url, key, env, server ? `ghost server key: ${server}` : undefined)
  else if (store === "file") writeAtomic(keyFilePath(configFile, server), `${key}\n`, 0o600)
  const config = readConfig()
  const entry = { url, key: store, ...(ca ? { ca } : {}) }
  const next = server ? { ...config, servers: { ...(config.servers ?? {}), [server]: entry } } : { ...config, gateway: entry }
  writeAtomic(configFile, `${JSON.stringify(next, null, 2)}\n`, 0o644)
  if (store !== "file") {
    try {
      fs.rmSync(keyFilePath(configFile, server), { force: true })
    } catch {}
  }
  return { url, store, ca, models: live.models }
}

// A key typed at a terminal, not echoed.
export function promptHidden(question, { input = process.stdin, output = process.stderr } = {}) {
  return new Promise((resolve, reject) => {
    let value = ""
    // Echo goes off before the question shows, so nothing typed or pasted early is seen.
    input.setRawMode(true)
    output.write(question)
    input.resume()
    input.setEncoding("utf8")
    const done = (error) => {
      input.setRawMode(false)
      input.pause()
      input.removeListener("data", onData)
      output.write("\n")
      error ? reject(error) : resolve(value.trim())
    }
    const onData = (chunk) => {
      for (const char of chunk) {
        if (char === "\r" || char === "\n" || char === "\u0004") return done()
        if (char === "\u0003") return done(new Error("cancelled"))
        if (char === "\u007f" || char === "\b") value = value.slice(0, -1)
        else value += char
      }
    }
    input.on("data", onData)
  })
}

export async function readAll(stream) {
  let text = ""
  for await (const chunk of stream) text += chunk
  return text.trim()
}

