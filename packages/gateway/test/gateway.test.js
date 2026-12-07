import assert from "node:assert/strict"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { after, before, describe, it } from "node:test"
import { defaultStore, keyFilePath, resolveGateway, setup } from "../src/index.js"

const KEY = "sk-test-0123456789"

// A fake gateway: /v1/models answers 200 with two models for KEY, 401 for anything else.
let server
let url
before(async () => {
  server = http.createServer((request, response) => {
    if (request.url !== "/v1/models") return response.writeHead(404).end()
    if (request.headers.authorization !== `Bearer ${KEY}`) return response.writeHead(401).end("{}")
    response.writeHead(200, { "content-type": "application/json" })
    response.end(JSON.stringify({ data: [{ id: "local" }, { id: "chatgpt-main" }] }))
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  url = `http://127.0.0.1:${server.address().port}/v1`
})
after(() => server.close())

function home() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-gateway-"))
  const configFile = path.join(dir, "ghost-shift", "ghost.json")
  const readConfig = () => (fs.existsSync(configFile) ? JSON.parse(fs.readFileSync(configFile, "utf8")) : {})
  return { dir, configFile, readConfig }
}

// A fake secret-tool on PATH that keeps one secret in a file, so the keyring path runs without a keyring.
function fakeSecretTool(dir) {
  const bin = path.join(dir, "bin")
  fs.mkdirSync(bin, { recursive: true })
  fs.writeFileSync(
    path.join(bin, "secret-tool"),
    `#!/bin/sh
store="${dir}/keyring"
echo "$@" >> "${dir}/secret-tool.calls"
case "$1" in
  store) cat > "$store" ;;
  lookup) [ -f "$store" ] && cat "$store" || exit 1 ;;
esac
`,
    { mode: 0o755 },
  )
  return { PATH: `${bin}:/usr/bin:/bin` }
}

describe("where the gateway comes from", () => {
  it("is nothing when nothing is set", () => {
    assert.deepEqual(resolveGateway({ config: {}, env: {} }), { url: "", key: "", keyFrom: null, ca: null, missingKey: null })
  })

  it("prefers GHOST_GATEWAY_URL and GHOST_GATEWAY_KEY over what setup kept", () => {
    const g = resolveGateway({ config: { gateway: { url: "https://kept/v1", key: "file" } }, env: { GHOST_GATEWAY_URL: "https://env/v1/", GHOST_GATEWAY_KEY: "k" } })
    assert.equal(g.url, "https://env/v1")
    assert.equal(g.key, "k")
    assert.equal(g.keyFrom, "environment")
  })

  it("prefers what setup kept over LITELLM_BASE_URL, which other tools set", () => {
    const { configFile } = home()
    fs.mkdirSync(path.dirname(configFile), { recursive: true })
    fs.writeFileSync(keyFilePath(configFile), "kept-key\n", { mode: 0o600 })
    const g = resolveGateway({ config: { gateway: { url: "https://kept/v1", key: "file" } }, configFile, env: { LITELLM_BASE_URL: "https://other/v1" } })
    assert.equal(g.url, "https://kept/v1")
    assert.equal(g.key, "kept-key")
    assert.equal(g.keyFrom, "file")
  })

  it("never hands the kept key to another gateway", () => {
    const { configFile } = home()
    fs.mkdirSync(path.dirname(configFile), { recursive: true })
    fs.writeFileSync(keyFilePath(configFile), "kept-key\n", { mode: 0o600 })
    const g = resolveGateway({ config: { gateway: { url: "https://kept/v1", key: "file" } }, configFile, env: { GHOST_GATEWAY_URL: "https://other/v1" } })
    assert.equal(g.url, "https://other/v1")
    assert.equal(g.key, "")
  })

  it("says when the kept key is gone", () => {
    const { configFile } = home()
    const g = resolveGateway({ config: { gateway: { url: "https://kept/v1", key: "file" } }, configFile, env: {} })
    assert.equal(g.missingKey, "file")
  })

  it("uses NODE_EXTRA_CA_CERTS, else the kept CA", () => {
    assert.equal(resolveGateway({ config: { gateway: { url: "https://k/v1", ca: "/kept.pem" } }, env: {} }).ca, "/kept.pem")
    assert.equal(resolveGateway({ config: { gateway: { url: "https://k/v1", ca: "/kept.pem" } }, env: { NODE_EXTRA_CA_CERTS: "/env.pem" } }).ca, "/env.pem")
  })

  it("keeps keys in the keyring when secret-tool is installed, else in a file", () => {
    const { dir } = home()
    assert.equal(defaultStore({ PATH: "/nonexistent" }), "file")
    assert.equal(defaultStore(fakeSecretTool(dir)), "keyring")
  })
})

describe("ghost setup", () => {
  it("checks the key, keeps the URL in ghost.json and the key in a 0600 file", async () => {
    const { configFile, readConfig } = home()
    fs.mkdirSync(path.dirname(configFile), { recursive: true })
    fs.writeFileSync(configFile, JSON.stringify({ models: { local: "qwen3:8b" } }))
    const saved = await setup({ url: `${url}/`, key: `${KEY}`, store: "file", configFile, readConfig, env: {} })
    assert.deepEqual(saved.models, ["local", "chatgpt-main"])
    const config = readConfig()
    assert.deepEqual(config, { models: { local: "qwen3:8b" }, gateway: { url, key: "file" } }, "other settings are kept")
    assert.ok(!fs.readFileSync(configFile, "utf8").includes(KEY), "the key is never in ghost.json")
    assert.equal(fs.readFileSync(keyFilePath(configFile), "utf8"), `${KEY}\n`)
    assert.equal(fs.statSync(keyFilePath(configFile)).mode & 0o777, 0o600)
    assert.equal(resolveGateway({ config, configFile, env: {} }).key, KEY, "ghost reads it back")
  })

  it("keeps the key in the login keyring, under the gateway's URL, given on stdin", async () => {
    const { dir, configFile, readConfig } = home()
    const env = fakeSecretTool(dir)
    await setup({ url, key: KEY, store: "keyring", configFile, readConfig, env })
    assert.equal(fs.readFileSync(path.join(dir, "keyring"), "utf8"), KEY)
    assert.match(fs.readFileSync(path.join(dir, "secret-tool.calls"), "utf8"), new RegExp(`^store --label ghost gateway key \\(${url.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}\\) service ghost account gateway gateway ${url.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}$`, "m"))
    assert.ok(!fs.readFileSync(path.join(dir, "secret-tool.calls"), "utf8").includes(KEY), "never on secret-tool's command line")
    assert.ok(!fs.existsSync(keyFilePath(configFile)))
    assert.deepEqual(readConfig().gateway, { url, key: "keyring" })
    assert.equal(resolveGateway({ config: readConfig(), configFile, env }).key, KEY)
  })

  it("saves nothing when the gateway refuses the key", async () => {
    const { configFile, readConfig } = home()
    await assert.rejects(setup({ url, key: "wrong", store: "file", configFile, readConfig, env: {} }), /refused the key \(HTTP 401\); nothing was saved/)
    assert.ok(!fs.existsSync(configFile))
    assert.ok(!fs.existsSync(keyFilePath(configFile)))
  })

  it("saves nothing when the gateway does not answer", async () => {
    const { configFile, readConfig } = home()
    await assert.rejects(setup({ url: "http://127.0.0.1:9/v1", key: KEY, store: "file", configFile, readConfig, env: {} }), /did not answer.*nothing was saved/)
    assert.ok(!fs.existsSync(configFile))
  })

  it("refuses a bad URL, a missing key, a key with spaces and a missing CA file", async () => {
    const { configFile, readConfig } = home()
    const base = { store: "file", configFile, readConfig, env: {} }
    await assert.rejects(setup({ ...base, url: "gateway.example", key: KEY }), /needs an http\(s\) URL/)
    await assert.rejects(setup({ ...base, url, key: "" }), /no key given/)
    await assert.rejects(setup({ ...base, url, key: "two words" }), /space or a line break/)
    await assert.rejects(setup({ ...base, url, key: KEY, ca: "/nonexistent/ca.pem" }), /no CA file/)
    await assert.rejects(setup({ ...base, url, key: KEY, store: "vault" }), /keyring or file/)
  })
})
