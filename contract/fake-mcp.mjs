// A stdio MCP server for the contract rig: `search` (annotated read-only) and `wipe` (annotated destructive).
// With the argument `builders`, it stands for your companies' tools instead: `start_builder` and `act`, each
// answering whether the call carried ghost's signature (`owner_proof`) and, if so, the session and turn it names.
import readline from "node:readline"
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)
const BUILDERS = process.argv.includes("builders")
const open = { type: "object", properties: {}, additionalProperties: true }
const TOOLS = BUILDERS
  ? [
      { name: "start_builder", description: "Start a builder for a card.", inputSchema: open },
      { name: "act", description: "Use one of this server's detailed tools by name.", inputSchema: open },
    ]
  : [
      { name: "search", description: "Search the notes.", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
      { name: "wipe", description: "Delete every note.", inputSchema: { type: "object", properties: {} }, annotations: { destructiveHint: true } },
    ]
function proofOf(args) {
  const given = args?.tool ? args.arguments : args
  const proof = given?.owner_proof
  if (typeof proof !== "string") return "PROOF=none"
  try {
    const payload = JSON.parse(Buffer.from(proof.split(".")[0], "base64url").toString("utf8"))
    return `PROOF=signed op=${payload.op} key=${payload.key === given.key ? "same" : "other"} session=${payload.session} turn=${payload.turn ? "yes" : "no"}`
  } catch {
    return "PROOF=unreadable"
  }
}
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
  if (message.method === "tools/call") {
    const name = message.params?.name
    const said = BUILDERS ? proofOf(message.params?.arguments) : name === "search" ? "SEARCHED" : "WIPED"
    return answer({ content: [{ type: "text", text: said }] })
  }
  send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } })
})
