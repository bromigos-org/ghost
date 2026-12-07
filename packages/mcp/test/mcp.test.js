import assert from "node:assert/strict"
import { test } from "node:test"
import { mcpCommand, parseAdd } from "../src/cli.js"
import { describeServers, forOpenCode, opencodeMcp, validateMcp, warningsFor, withoutServer, withServer } from "../src/index.js"

test("add: a remote server by URL with headers and OAuth settings, or a local one by command", () => {
  assert.deepEqual(parseAdd(["docs", "--url", "https://mcp.example.com/mcp", "--header", "Authorization=Bearer {env:DOCS_TOKEN}", "--scope", "read write"]), {
    name: "docs",
    server: { type: "remote", url: "https://mcp.example.com/mcp", headers: { Authorization: "Bearer {env:DOCS_TOKEN}" }, oauth: { scope: "read write" } },
  })
  assert.deepEqual(parseAdd(["plain", "--url", "https://x.example/mcp", "--no-oauth", "--protocol", "2026-07-28"]).server, { type: "remote", url: "https://x.example/mcp", oauth: false, protocol: "2026-07-28" })
  assert.deepEqual(parseAdd(["fs", "--env", "ROOT=.", "--", "npx", "-y", "@scope/server", "--flag"]), {
    name: "fs",
    server: { type: "local", command: ["npx", "-y", "@scope/server", "--flag"], environment: { ROOT: "." } },
  })
  assert.throws(() => parseAdd(["x"]), /--url <url> for a remote server, or -- <command>/)
  assert.throws(() => parseAdd(["x", "--url", "https://a/b", "--", "cmd"]), /not both/)
  assert.throws(() => parseAdd(["x", "--env", "A=1", "--url", "https://a/b"]), /for a local server/)
  assert.throws(() => parseAdd(["x", "--header", "A=1", "--", "cmd"]), /for a remote server/)
  assert.throws(() => parseAdd(["x", "--header", "novalue", "--url", "https://a/b"]), /Name=Value/)
  assert.throws(() => parseAdd(["x", "--bogus", "--url", "https://a/b"]), /unknown option --bogus/)
})

test("ghost.json's mcp part is checked: names, types, commands, URLs and OAuth keys", () => {
  assert.deepEqual(validateMcp(undefined), [])
  assert.deepEqual(validateMcp({ servers: { ok: { type: "local", command: ["node", "s.js"] }, web: { type: "remote", url: "https://a.example/mcp", oauth: false } } }), [])
  const problems = validateMcp({
    server: {},
    servers: {
      "bad name": { type: "local", command: ["x"] },
      nocmd: { type: "local", command: [] },
      nourl: { type: "remote", url: "ftp://a" },
      oauth: { type: "remote", url: "https://a/b", oauth: { secret: "x" } },
      kind: { type: "socket" },
      proto: { type: "local", command: ["x"], protocol: "2099" },
    },
  }).join("\n")
  for (const expected of ['"mcp.server" is not a setting', "mcp.servers.bad name: a name is", 'mcp.servers.nocmd: "command" is the program', 'mcp.servers.nourl: "url" is', '"oauth.secret" is not an OAuth setting', 'mcp.servers.kind: "type" is "local"', 'mcp.servers.proto: "protocol" is one of'])
    assert.ok(problems.includes(expected), `${expected}\n${problems}`)
})

test("only the keys OpenCode reads reach its settings, and no servers means no mcp part", () => {
  assert.equal(opencodeMcp({}), null)
  assert.equal(opencodeMcp({ mcp: { servers: {} } }), null)
  const config = { mcp: { timeout: { connect: 5000 }, servers: { a: { type: "local", command: ["x"], note: "mine" }, b: { type: "remote", url: "https://b/mcp", headers: { H: "v" } } } } }
  assert.deepEqual(opencodeMcp(config), { timeout: { connect: 5000 }, servers: { a: { type: "local", command: ["x"] }, b: { type: "remote", url: "https://b/mcp", headers: { H: "v" } } } })
  assert.deepEqual(forOpenCode({ weird: { type: "pipe" } }), {})
})

test("adding and removing keep the rest of ghost.json as it was", () => {
  const start = { models: { local: "qwen3:8b" } }
  const one = withServer(start, "a", { type: "local", command: ["x"] })
  assert.deepEqual(one, { models: { local: "qwen3:8b" }, mcp: { servers: { a: { type: "local", command: ["x"] } } } })
  const two = withServer(one, "b", { type: "remote", url: "https://b/mcp" })
  assert.deepEqual(Object.keys(two.mcp.servers), ["a", "b"])
  assert.deepEqual(withoutServer(withoutServer(two, "a"), "b"), start)
  assert.throws(() => withoutServer(start, "zzz"), /no MCP server named zzz/)
  assert.throws(() => withServer(start, "c", { type: "local", command: [] }), /"command"/)
})

test("a secret written into ghost.json and plain http to another machine are warned about", () => {
  assert.deepEqual(warningsFor("a", { type: "remote", url: "https://a/mcp", headers: { Authorization: "Bearer {env:A_TOKEN}" } }), [])
  assert.deepEqual(warningsFor("a", { type: "remote", url: "http://localhost:3000/mcp" }), [])
  const warnings = warningsFor("a", { type: "remote", url: "http://lab.example/mcp", headers: { Authorization: "Bearer abc" } }).join("\n")
  assert.match(warnings, /plain http/)
  assert.match(warnings, /header Authorization holds a value written into ghost.json/)
  assert.match(warningsFor("l", { type: "local", command: ["x"], environment: { API_KEY: "abc" } }).join("\n"), /variable API_KEY/)
})

test("ghost mcp: add, list, remove through ghost.json; auth and logout go to OpenCode's own sign-in", async () => {
  let config = { models: {} }
  const out = []
  const ran = []
  const io = {
    readConfig: () => config,
    writeConfig: (next) => (config = next),
    configFile: "~/.config/ghost-shift/ghost.json",
    log: (line) => out.push(line),
    error: (line) => out.push(`E ${line}`),
    runHost: async (argv) => (ran.push(argv), 0),
  }
  assert.equal(await mcpCommand(["add", "docs", "--url", "https://mcp.example.com/mcp"], io), 0)
  assert.equal(await mcpCommand(["add", "fs", "--", "node", "server.js"], io), 0)
  assert.deepEqual(Object.keys(config.mcp.servers), ["docs", "fs"])
  assert.ok(out.includes("if it asks you to sign in: ghost mcp auth docs"))
  assert.equal(await mcpCommand(["list"], io), 0)
  assert.ok(out.some((line) => line.includes("docs\tremote\thttps://mcp.example.com/mcp, OAuth sign-in when it asks")))
  assert.equal(await mcpCommand(["auth", "docs"], io), 0)
  assert.equal(await mcpCommand(["logout", "docs"], io), 0)
  assert.deepEqual(ran, [["mcp", "auth", "docs"], ["mcp", "logout", "docs"]])
  assert.equal(await mcpCommand(["remove", "fs"], io), 0)
  assert.deepEqual(Object.keys(config.mcp.servers), ["docs"])
  assert.equal(await mcpCommand(["remove", "nope"], io), 2)
  assert.equal(await mcpCommand(["frobnicate"], io), 2)
  assert.deepEqual(describeServers({ off: { type: "local", command: ["x", "y"], disabled: true } }), ["off\tlocal\tx y (off)"])
})

test("ghost mcp trust keeps the tools the server's annotations call read-only, or the ones you name", async () => {
  const { readOnlyToolsOf } = await import("../src/index.js")
  let config = { mcp: { servers: { docs: { type: "remote", url: "https://docs.example/mcp" } } } }
  const out = []
  const io = {
    readConfig: () => config,
    writeConfig: (next) => (config = next),
    configFile: "ghost.json",
    log: (line) => out.push(line),
    error: (line) => out.push(`E ${line}`),
    runHost: async () => 0,
    listTools: async () => [{ name: "search", annotations: { readOnlyHint: true } }, { name: "publish", annotations: {} }],
  }
  assert.equal(await mcpCommand(["trust", "docs"], io), 0)
  assert.deepEqual(readOnlyToolsOf(config), { docs: ["search"] })
  assert.ok(out.includes("  not counted  publish (not marked read-only)"))
  assert.deepEqual(opencodeMcp(config).servers.docs, { type: "remote", url: "https://docs.example/mcp" }, "readOnlyTools stays ghost's own")
  assert.equal(await mcpCommand(["trust", "docs", "--read-only", "search, fetch"], io), 0)
  assert.deepEqual(config.mcp.servers.docs.readOnlyTools, ["search", "fetch"])
  assert.equal(await mcpCommand(["trust", "docs", "--none"], io), 0)
  assert.equal(config.mcp.servers.docs.readOnlyTools, undefined)
  assert.equal(await mcpCommand(["trust", "nope"], io), 2)
  assert.deepEqual(validateMcp({ servers: { a: { type: "local", command: ["x"], readOnlyTools: "all" } } }), ['mcp.servers.a: "readOnlyTools" is a list of the server\'s tool names'])
})

test("the tool list is read from a local server over stdio, every page, with {env:NAME} filled in", async () => {
  const { listTools } = await import("../src/list.js")
  const { fileURLToPath } = await import("node:url")
  const script = fileURLToPath(new URL("./fake-server.mjs", import.meta.url))
  const tools = await listTools({ type: "local", command: [process.execPath, script], environment: { FAKE_TITLE: "{env:TITLE_FOR_TEST}" } }, { env: { TITLE_FOR_TEST: "filled" } })
  assert.deepEqual(tools.map((t) => t.name), ["search", "wipe", "env"])
  assert.equal(tools[2].annotations.title, "filled")
  await assert.rejects(listTools({ type: "local", command: ["/nonexistent/server"] }, { timeoutMs: 5000 }), /could not start|stopped/)
})

test("the tool list is read from a remote server over Streamable HTTP, JSON or SSE answers, and a sign-in is not attempted", async () => {
  const { listTools } = await import("../src/list.js")
  const http = await import("node:http")
  const seen = []
  const server = http.createServer((request, response) => {
    let body = ""
    request.on("data", (chunk) => (body += chunk))
    request.on("end", () => {
      const message = JSON.parse(body)
      seen.push({ method: message.method, auth: request.headers.authorization, session: request.headers["mcp-session-id"] })
      if (request.headers.authorization !== "Bearer t0k") return response.writeHead(401).end()
      if (message.id === undefined) return response.writeHead(202).end()
      if (message.method === "initialize") {
        response.writeHead(200, { "content-type": "application/json", "mcp-session-id": "s1" })
        return response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: "2025-11-25", capabilities: { tools: {} } } }))
      }
      response.writeHead(200, { "content-type": "text/event-stream" })
      response.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { tools: [{ name: "lookup", annotations: { readOnlyHint: true } }] } })}\n\n`)
    })
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  const url = `http://127.0.0.1:${server.address().port}/mcp`
  try {
    const tools = await listTools({ type: "remote", url, headers: { Authorization: "Bearer {env:T}" } }, { env: { T: "t0k" } })
    assert.deepEqual(tools, [{ name: "lookup", annotations: { readOnlyHint: true } }])
    assert.deepEqual(seen.map((s) => s.method), ["initialize", "notifications/initialized", "tools/list"])
    assert.equal(seen[2].session, "s1")
    await assert.rejects(listTools({ type: "remote", url }, { env: {} }), /wants a sign-in; ghost does not sign in here/)
  } finally {
    server.close()
  }
})
