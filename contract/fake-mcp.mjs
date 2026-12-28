// A stdio MCP server for the contract rig: `search` (annotated read-only) and `wipe` (annotated destructive).
// With the argument `builders`, it stands for your companies' tools instead: `start_builder` and `act`, each
// answering whether the call carried ghost's signature (`owner_proof`) and, if so, the session and turn it names.
import crypto from "node:crypto"
import readline from "node:readline"
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)
const BUILDERS = process.argv.includes("builders")
// The registered key's public half (ed25519:<base64>), which the signature must verify against.
const PUBLIC = process.argv.find((arg) => arg.startsWith("ed25519:"))
const DOMAIN = "bromigos.ghost-owner:v1\n"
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
    const [body, sig] = proof.split(".")
    const signed = Buffer.from(body, "base64url")
    const payload = JSON.parse(signed.toString("utf8"))
    const der = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(PUBLIC.slice(8), "base64")])
    const publicKey = crypto.createPublicKey({ key: der, format: "der", type: "spki" })
    const verified = payload.machine === PUBLIC && crypto.verify(null, Buffer.concat([Buffer.from(DOMAIN), signed]), publicKey, Buffer.from(sig, "base64url"))
    if (!verified) return "PROOF=forged"
    const sameKey = typeof given.key === "string" && given.key.length > 0 && payload.key === given.key
    return `PROOF=signed op=${payload.op} key=${sameKey ? "same" : "other"} session=${payload.session} turn=${payload.turn ? "yes" : "no"}${payload.on ? ` on=${payload.on}` : ""}`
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
