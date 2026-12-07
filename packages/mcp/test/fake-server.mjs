// A stdio MCP server for the tests: two pages of tools, with annotations.
import readline from "node:readline"
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)
const tools = [
  [{ name: "search", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } }],
  [{ name: "wipe", inputSchema: { type: "object" }, annotations: { destructiveHint: true } }, { name: "env", inputSchema: { type: "object" }, annotations: { title: process.env.FAKE_TITLE ?? "" } }],
]
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line)
  if (message.id === undefined) return
  if (message.method === "initialize") return send({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } } })
  if (message.method === "tools/list") {
    const page = message.params?.cursor === "2" ? 1 : 0
    return send({ jsonrpc: "2.0", id: message.id, result: { tools: tools[page], ...(page === 0 ? { nextCursor: "2" } : {}) } })
  }
  send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "no such method" } })
})
