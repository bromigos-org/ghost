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
