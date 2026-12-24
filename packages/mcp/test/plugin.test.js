// An Agent Plugin's mcp.json made into ghost.json servers (plugin.js). The shape is Agent Plugins 1.0's
// (agent-plugins.org "MCP servers" / "MCP runtime": "mcpServers", stdio with command/args/env/cwd, a cwd that
// stays inside ${PLUGIN_ROOT} or ${PLUGIN_DATA}); the servers made must pass ghost's own validateServer.
import assert from "node:assert/strict"
import path from "node:path"
import { test } from "node:test"
import { forOpenCode, validateServer } from "../src/index.js"
import { pluginServers } from "../src/plugin.js"

const root = path.resolve("/opt/plugins/demo")
const data = path.resolve("/opt/plugin-data/demo")
const make = (mcpServers) => pluginServers({ mcpServers }, { root, data, plugin: "demo", file: "mcp.json" })

test("stdio becomes a local server: the plugin's own program by its installed path, variables filled", () => {
  const servers = make({
    own: { type: "stdio", command: "./bin/tool", args: ["--root", "${PLUGIN_ROOT}", "--key", "${API_KEY}"], env: { DATA: "${PLUGIN_DATA}/cache", TOKEN: "${TOOL_TOKEN}" }, cwd: "work" },
    npx: { command: "npx", args: ["-y", "pkg"] },
    abs: { type: "stdio", command: "${PLUGIN_ROOT}/bin/x", cwd: "${PLUGIN_DATA}/run" },
  })
  assert.deepEqual(servers.own, {
    type: "local",
    command: [path.join(root, "bin", "tool"), "--root", root, "--key", "{env:API_KEY}"],
    environment: { DATA: `${data}/cache`, TOKEN: "{env:TOOL_TOKEN}" },
    cwd: path.join(root, "work"),
    plugin: "demo",
  })
  assert.deepEqual(servers.npx, { type: "local", command: ["npx", "-y", "pkg"], plugin: "demo" })
  assert.deepEqual(servers.abs, { type: "local", command: [`${root}/bin/x`], cwd: path.join(data, "run"), plugin: "demo" })
  for (const [name, server] of Object.entries(servers)) assert.deepEqual(validateServer(name, server), [])
  assert.equal(forOpenCode(servers).own.plugin, undefined, "ghost's own key is never passed to OpenCode")
})

test("http and sse become remote servers, headers kept as {env:} references", () => {
  const servers = make({ api: { type: "http", url: "https://mcp.example.com/mcp", headers: { Authorization: "Bearer ${API_TOKEN}" } }, old: { type: "sse", url: "https://sse.example.com/sse" }, bare: { url: "https://b.example.com/mcp" } })
  assert.deepEqual(servers.api, { type: "remote", url: "https://mcp.example.com/mcp", headers: { Authorization: "Bearer {env:API_TOKEN}" }, plugin: "demo" })
  assert.deepEqual(servers.old, { type: "remote", url: "https://sse.example.com/sse", plugin: "demo" })
  assert.equal(servers.bare.type, "remote")
})

test("no mcpServers is no servers", () => {
  assert.deepEqual(pluginServers({ $schema: "x" }, { root, data, plugin: "demo" }), {})
})

test("refuses what it cannot use as written, naming the server and why", () => {
  const cases = [
    [[], /must hold a JSON object/],
    [{ mcpServers: [] }, /"mcpServers" maps a name to a server/],
    [{ mcpServers: { "bad name": { command: "x" } } }, /mcpServers\.bad name: a name is/],
    [{ mcpServers: { s: "npx" } }, /a server is an object/],
    [{ mcpServers: { s: { type: "ws", url: "wss://x" } } }, /"type" is "stdio".*not "ws"/],
    [{ mcpServers: { s: {} } }, /"type" is "stdio"/],
    [{ mcpServers: { s: { type: "stdio" } } }, /"command" is the program to run/],
    [{ mcpServers: { s: { type: "stdio", command: "x", args: "--a" } } }, /args is a list of text/],
    [{ mcpServers: { s: { type: "stdio", command: "x", env: { A: 1 } } } }, /env maps a name to text/],
    [{ mcpServers: { s: { type: "stdio", command: "../outside/x" } } }, /leaves the plugin's folder/],
    [{ mcpServers: { s: { type: "stdio", command: "x", cwd: "/etc" } } }, /must be inside the plugin/],
    [{ mcpServers: { s: { type: "stdio", command: "x", cwd: "${PLUGIN_ROOT}/../.." } } }, /must stay inside the plugin's folder/],
    [{ mcpServers: { s: { type: "stdio", command: "x", cwd: "${PLUGIN_DATA}/../x" } } }, /must stay inside \$\{PLUGIN_DATA\}/],
    [{ mcpServers: { s: { type: "stdio", command: "x", args: ["${A:-b}"] } } }, /"\$\{A:-b\}" is not a variable ghost can fill/],
    [{ mcpServers: { s: { type: "stdio", command: "${TOOLS}/x" } } }, /names its program by an environment variable/],
    [{ mcpServers: { s: { type: "http" } } }, /"url" is the server's address/],
    [{ mcpServers: { s: { type: "http", url: "ftp://x.example.com" } } }, /"url" is the server's http\(s\) address/],
    [{ mcpServers: { s: { type: "http", url: "https://x.example.com", headers: ["a"] } } }, /headers maps a name to text/],
  ]
  for (const [json, reason] of cases) assert.throws(() => pluginServers(json, { root, data, plugin: "demo", file: "mcp.json" }), (error) => error.message.startsWith("mcp.json") && reason.test(error.message), JSON.stringify(json))
})

test("ghost.json takes the plugin key only as a plugin name", () => {
  assert.deepEqual(validateServer("s", { type: "local", command: ["x"], plugin: "demo" }), [])
  assert.match(validateServer("s", { type: "local", command: ["x"], plugin: "Not A Name" }).join(), /"plugin" is the name of the Agent Plugin/)
})
