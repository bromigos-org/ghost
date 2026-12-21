// Your Lead's builder calls, signed by ghost (packages/account/src/ownerproof.js). A tool `execute.before` hook, ghost's
// own code: the model never sees the key and never writes the signature.
//
// For a call to your companies' tools (the `bromigos` MCP server: start_builder, steer_builder, stop_builder and
// queue_pr, directly or through its `act` tool), it first drops any `owner_proof` the model wrote. Then, only for the
// Lead's own calls, it gives the call a key if it named none and adds `owner_proof`, ghost's signature over exactly that
// call (company, op, key, card, kind, builder, pr), its session and its message. Other jobs' calls go unsigned.
//
// OpenCode copies `tool` and `input` back from an execute.before callback (packages/plugin/src/promise/adapter.ts).

import { mcpAction } from "../../../packages/jobs/src/index.js"
import { BUILDER_OPS, newAskKey, signOwnerCall } from "../../../packages/account/src/ownerproof.js"

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value)

// signer: { key, sub } (this computer's key and your account id), or null when ghost is not set up to sign.
// isLead(agent): whether the call is the Lead's own.
export function ownerProofHook({ signer, server = "bromigos", isLead, now, onSigned = () => {} }) {
  const direct = new Map(Object.entries(BUILDER_OPS).map(([tool, op]) => [mcpAction(server, tool), op]))
  const act = mcpAction(server, "act")
  return (event) => {
    let op = direct.get(event.tool)
    let args = op ? event.input : null
    if (!op && event.tool === act && isObject(event.input) && BUILDER_OPS[event.input.tool]) {
      op = BUILDER_OPS[event.input.tool]
      args = event.input.arguments
    }
    if (!op || !isObject(args)) return
    const clean = { ...args }
    delete clean.owner_proof
    if (signer && isLead(event.agent)) {
      if (clean.key === undefined || clean.key === null) clean.key = newAskKey()
      const proof = signOwnerCall({ key: signer.key, sub: signer.sub, company: clean.company, op, args: clean, session: event.sessionID, turn: event.messageID, ...(now ? { now } : {}) })
      if (proof) {
        clean.owner_proof = proof
        onSigned({ op, company: clean.company, session: event.sessionID })
      }
    }
    event.input = event.input === args ? clean : { ...event.input, arguments: clean }
  }
}
