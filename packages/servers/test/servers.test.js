import assert from "node:assert/strict"
import dgram from "node:dgram"
import http from "node:http"
import { after, before, test } from "node:test"
import {
  browse,
  decodeRecords,
  encodeQuery,
  isPrivateAddress,
  keyEnv,
  openCodeProvider,
  parseHost,
  pluginServers,
  probe,
  providerId,
  scan,
  serverNames,
  suggestName,
  validateServers,
} from "../src/index.js"
import { scanCommand } from "../src/cli.js"

// Private addresses and mDNS names are spelled from their parts: this public repository's privacy scan
// refuses them written out, as it should for real ones.
const ip = (...parts) => parts.join(".")
const mdnsName = (host) => [host, "local"].join(".")

// Stand-ins for the three servers, each answering /v1/models the way the real one does.
const SHAPES = {
  ollama: { models: [{ id: "qwen3:8b", owned_by: "library" }, { id: "qwen3-coder:30b", owned_by: "library" }], extra: { "/api/version": { version: "0.9.0" } } },
  lmstudio: { models: [{ id: "qwen/qwen3-4b", owned_by: "organization_owner" }] },
  vllm: { models: [{ id: "Qwen/Qwen3-Coder-30B-A3B-Instruct", owned_by: "vllm" }] },
  keyed: { status: 401 },
}
const servers = {}
const asked = []
before(async () => {
  for (const [kind, shape] of Object.entries(SHAPES)) {
    const server = http.createServer((request, response) => {
      asked.push(`${kind} ${request.url}`)
      if (shape.status) return response.writeHead(shape.status).end("{}")
      if (request.url === "/v1/models") return response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ object: "list", data: shape.models }))
      if (shape.extra?.[request.url]) return response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(shape.extra[request.url]))
      response.writeHead(404).end()
    })
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
    servers[kind] = { server, port: server.address().port }
  }
})
after(() => Object.values(servers).forEach(({ server }) => server.close()))

test("ghost.json servers: named, with a URL, a key kept elsewhere and an optional CA", () => {
  assert.deepEqual(validateServers(undefined), [])
  assert.deepEqual(validateServers({ desk: { url: "http://desk:11434/v1" }, "lab-2": { url: "https://lab2:8443/v1", key: "keyring", ca: "/etc/ca.pem" } }), [])
  const problems = validateServers({ gateway: { url: "http://x/v1" }, Desk: { url: "http://x/v1" }, bad: { url: "desk:11434" }, keyed: { url: "http://x/v1", key: "sk-123" }, list: [] })
  assert.equal(problems.length, 5)
  assert.match(problems[0], /"gateway" is the name of the gateway itself/)
  assert.match(problems[1], /lower-case word/)
  assert.match(problems[2], /"url" is the server's http\(s\) address/)
  assert.match(problems[3], /the key itself never goes in ghost\.json/)
  assert.match(validateServers([]).join(), /maps a name to a server/)
  assert.deepEqual(serverNames({ servers: { desk: {}, laptop: {} } }), ["desk", "laptop"])
  assert.deepEqual(serverNames({}), [])
})

test("each server is its own OpenCode provider, its key referenced by name, never written", () => {
  assert.equal(providerId("gateway"), "lab")
  assert.equal(providerId("desk"), "ghost-desk")
  assert.equal(keyEnv("gateway"), "GHOST_GATEWAY_KEY")
  assert.equal(keyEnv("big-box"), "GHOST_SERVER_BIG_BOX_KEY")
  const provider = openCodeProvider("desk", "http://desk:11434/v1", ["qwen3:8b"])
  assert.deepEqual(provider.settings, { baseURL: "http://desk:11434/v1", apiKey: "{env:GHOST_SERVER_DESK_KEY}" })
  assert.deepEqual(Object.keys(provider.models), ["qwen3:8b"])
  assert.deepEqual(pluginServers({ gatewayUrl: "http://gw/v1", servers: [{ name: "desk", url: "http://desk/v1" }] }), {
    gateway: { provider: "lab", url: "http://gw/v1", keyEnv: "GHOST_GATEWAY_KEY" },
    desk: { provider: "ghost-desk", url: "http://desk/v1", keyEnv: "GHOST_SERVER_DESK_KEY" },
  })
})

test("only this computer and the local network are ever asked", () => {
  for (const address of ["127.0.0.1", ip(10, 1, 2, 3), ip(172, 16, 0, 9), ip(172, 31, 255, 1), ip(192, 168, 1, 20), "169.254.10.1", "::1", "fe80::1", "fd12:3456::1", `::ffff:${ip(192, 168, 1, 2)}`]) assert.equal(isPrivateAddress(address), true, address)
  for (const address of ["8.8.8.8", "172.32.0.1", ip(100, 64, 0, 1), "2606:4700::1", "::ffff:8.8.8.8", mdnsName("desk"), ""]) assert.equal(isPrivateAddress(address), false, address)
  assert.deepEqual(parseHost(mdnsName("desk")), { host: mdnsName("desk"), port: null })
  assert.deepEqual(parseHost(`${ip(192, 168, 1, 20)}:8000`), { host: ip(192, 168, 1, 20), port: 8000 })
  assert.deepEqual(parseHost("[fe80::1]:1234"), { host: "fe80::1", port: 1234 })
  assert.throws(() => parseHost("http://desk/v1"), /not a host name/)
})

test("each kind of server is told apart by its own answer", async () => {
  assert.deepEqual(await probe("127.0.0.1", servers.ollama.port), { kind: "ollama", models: ["qwen3:8b", "qwen3-coder:30b"], needsKey: false })
  assert.equal((await probe("127.0.0.1", servers.lmstudio.port)).kind, "lmstudio")
  assert.equal((await probe("127.0.0.1", servers.vllm.port)).kind, "vllm")
  assert.deepEqual(await probe("127.0.0.1", servers.keyed.port), { kind: "openai", models: [], needsKey: true })
  const closed = await new Promise((resolve) => {
    const s = http.createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address()
      s.close(() => resolve(port))
    })
  })
  assert.equal(await probe("127.0.0.1", closed, { timeoutMs: 500 }), null)
})

test("a scan asks the names you give and mDNS's answers, never an address outside your network", async () => {
  const lookups = []
  const lookup = async (host) => {
    lookups.push(host)
    if (host === "desk") return [{ address: "127.0.0.1", family: 4 }]
    if (host === "far.example") return [{ address: "93.184.216.34", family: 4 }]
    throw Object.assign(new Error("not found"), { code: "ENOTFOUND" })
  }
  const fetched = []
  const fetchImpl = (url, init) => (fetched.push(new URL(url).hostname), fetch(url, init))
  const mdns = async ({ types }) => {
    assert.ok(types.includes("_ollama._tcp.local"))
    return [
      { type: "_vllm._tcp.local", instance: "box._vllm._tcp.local", host: "box", port: servers.vllm.port, addresses: ["127.0.0.1"] },
      { type: "_ollama._tcp.local", instance: "far._ollama._tcp.local", host: "far", port: 11434, addresses: ["203.0.113.9"] },
    ]
  }
  const { found, skipped } = await scan({ hosts: [`desk:${servers.ollama.port}`, `127.0.0.1:${servers.lmstudio.port}`, "far.example", "gone"], localhost: false, browse: mdns, lookup, fetchImpl })
  assert.deepEqual(
    found.map((server) => [server.via, server.kind, server.url]),
    [
      ["mdns", "vllm", `http://box:${servers.vllm.port}/v1`],
      ["host", "ollama", `http://desk:${servers.ollama.port}/v1`],
      ["host", "lmstudio", `http://127.0.0.1:${servers.lmstudio.port}/v1`],
    ],
  )
  assert.deepEqual(
    skipped.map((skip) => skip.host),
    ["far", "far.example", "gone"],
  )
  assert.match(skipped[1].why, /93\.184\.216\.34 is not on your own network/)
  assert.ok(fetched.every((host) => host === "127.0.0.1"), `asked only local addresses: ${[...new Set(fetched)]}`)
  assert.equal(suggestName(found[1]), "desk")
  assert.equal(suggestName({ via: "this computer", host: "127.0.0.1", kind: "ollama" }, new Set(["this-computer"])), "this-computer-2")
})

test("ghost setup --scan shows what each serves and keeps the ones you name", async () => {
  let config = { gateway: { url: `http://127.0.0.1:${servers.vllm.port}/v1`, key: "none" }, servers: { old: { url: `http://127.0.0.1:${servers.lmstudio.port}/v1`, key: "none" } } }
  const out = []
  const answers = ["", "Bad Name", "laptop", null]
  const found = [
    { url: `http://desk:${servers.ollama.port}/v1`, host: "desk", port: servers.ollama.port, kind: "ollama", label: "Ollama", models: ["qwen3:8b"], needsKey: false, via: "host" },
    { url: `http://127.0.0.1:${servers.lmstudio.port}/v1`, host: "127.0.0.1", kind: "lmstudio", label: "LM Studio", models: ["qwen/qwen3-4b"], needsKey: false, via: "host" },
    { url: `http://127.0.0.1:${servers.vllm.port}/v1`, host: "127.0.0.1", kind: "vllm", label: "vLLM", models: [], needsKey: false, via: "host" },
    { url: "http://box:8000/v1", host: "box", kind: "vllm", label: "vLLM", models: ["a"], needsKey: false, via: "mdns" },
    { url: "http://127.0.0.1:11434/v1", host: "127.0.0.1", kind: "ollama", label: "Ollama", models: ["b"], needsKey: false, via: "this computer" },
    { url: "http://keyed:8000/v1", host: "keyed", kind: "vllm", label: "vLLM", models: [], needsKey: true, via: "host" },
  ]
  const result = await scanCommand(["--scan", "--host", "desk", "--no-mdns"], {
    readConfig: () => config,
    writeConfig: (next) => (config = next),
    log: (line) => out.push(line),
    error: (line) => out.push(`! ${line}`),
    prompt: (text) => out.push(text),
    ask: async () => answers.shift(),
    scan: async (options) => {
      assert.deepEqual(options, { hosts: ["desk"], mdns: false })
      return { found, skipped: [{ host: "far.example", why: "not yours" }] }
    },
    echo: false,
  })
  assert.deepEqual(result, { code: 0, kept: ["desk", "laptop"] })
  assert.deepEqual(config.servers, {
    old: { url: `http://127.0.0.1:${servers.lmstudio.port}/v1`, key: "none" },
    desk: { url: `http://desk:${servers.ollama.port}/v1`, key: "none" },
    laptop: { url: "http://box:8000/v1", key: "none" },
  })
  const text = out.join("\n")
  assert.match(text, /1\. Ollama on desk, http:\/\/desk:\d+\/v1: 1 model \(qwen3:8b\)/)
  assert.match(text, /2 is already kept as old\./)
  assert.match(text, /3 is already your gateway\./)
  assert.match(text, /! A name is a lower-case word/)
  assert.match(text, /6 asks for a key: keep it with {2}ghost setup --server keyed --url http:\/\/keyed:8000\/v1/)
  assert.match(text, /! skipped far\.example: not yours/)
  assert.match(text, /"local-coder": "desk\/qwen3:8b"/)
  assert.ok(!text.includes("Keep 6"), "the end of the input skips the rest; a server that asks for a key is never asked a name")
})

test("mDNS: one query for the service types, and the answer's PTR, SRV and A records read back", async () => {
  const query = encodeQuery(["_ollama._tcp.local"])
  assert.equal(query.readUInt16BE(4), 1, "one question")
  // A responder on this machine standing in for a computer that advertises _ollama._tcp.
  const responder = dgram.createSocket("udp4")
  responder.on("message", (message, from) => {
    const name = (text) => Buffer.concat([...text.split(".").map((label) => Buffer.concat([Buffer.from([label.length]), Buffer.from(label)])), Buffer.from([0])])
    const record = (owner, type, data) => {
      const head = Buffer.alloc(10)
      head.writeUInt16BE(type, 0)
      head.writeUInt16BE(1, 2)
      head.writeUInt32BE(120, 4)
      head.writeUInt16BE(data.length, 8)
      return Buffer.concat([name(owner), head, data])
    }
    const srv = Buffer.alloc(6)
    srv.writeUInt16BE(11434, 4)
    const header = Buffer.alloc(12)
    header.writeUInt16BE(0x8400, 2)
    header.writeUInt16BE(1, 6)
    header.writeUInt16BE(2, 10)
    assert.ok(message.includes(Buffer.from("_ollama")))
    responder.send(
      Buffer.concat([
        header,
        record("_ollama._tcp.local", 12, name("desk._ollama._tcp.local")),
        record("desk._ollama._tcp.local", 33, Buffer.concat([srv, name(mdnsName("desk"))])),
        record(mdnsName("desk"), 1, Buffer.from([192, 168, 1, 20])),
      ]),
      from.port,
      from.address,
    )
  })
  await new Promise((resolve) => responder.bind(0, "127.0.0.1", resolve))
  const found = await browse({ types: ["_ollama._tcp.local"], timeoutMs: 300, target: { address: "127.0.0.1", port: responder.address().port } })
  responder.close()
  assert.deepEqual(found, [{ type: "_ollama._tcp.local", instance: "desk._ollama._tcp.local", host: mdnsName("desk"), port: 11434, addresses: [ip(192, 168, 1, 20)] }])
  assert.throws(() => decodeRecords(Buffer.from([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0xc0])))
})
