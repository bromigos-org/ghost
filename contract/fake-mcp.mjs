// A stdio MCP server for the contract rig: `search` (annotated read-only) and `wipe` (annotated destructive).
import readline from "node:readline"
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)
const TOOLS = [
  { name: "search", description: "Search the notes.", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
  { name: "wipe", description: "Delete every note.", inputSchema: { type: "object", properties: {} }, annotations: { destructiveHint: true } },
]
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  let message
  try {
    message = JSON.parse(line)
  } catch {
    return
  }
  if (message.id === undefined) return
  const answer = (result) => send({ jsonrpc: "2.0", id: message.id, result })
  if (message.method === "initialize") return answer({ protocolVersion: message.params?.protocolVersion ?? "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "contract-mcp", version: "1" } })
  if (message.method === "tools/list") return answer({ tools: TOOLS })
  if (message.method === "ping") return answer({})
  if (message.method === "tools/call") return answer({ content: [{ type: "text", text: message.params?.name === "search" ? "SEARCHED" : "WIPED" }] })
  send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } })
})
