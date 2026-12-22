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
import { BUILDER_OPS, newAskKey, ownerSigner, signOwnerCall } from "../../../packages/account/src/ownerproof.js"
import { keptSignIn } from "../../../packages/account/src/signin.js"

// The signer as the plugin reads it on each builder call: this computer's key and its account, only while the sign-in
// kept beside ghost.json is live (not revoked) and names that same account. With BROMIGOS_TOKEN set, ghost uses that
// token alone and can't tell whose it is, so it signs nothing.
// `env`: the environment, or a function giving it now (in the plugin: with the BROMIGOS_TOKEN ghost holds, which
// ghost takes out of process.env when OpenCode starts).
export const liveSigner = ({ stateDir, configFile, env = process.env }) => () => {
  const now = typeof env === "function" ? env() : env
  return stateDir && configFile && !(now.BROMIGOS_TOKEN || "").trim()
    ? ownerSigner(stateDir, {
        signedIn: () => {
          const kept = keptSignIn({ configFile, env: now }).read()
          return kept?.access_token && !kept.revoked ? { sub: kept.sub ?? null, login: kept.login ?? null } : null
        },
      })
    : null
}

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value)

// OpenCode names an MCP tool `<server>_<tool>`, flattened, so `bromigos_start_builder` could also be server
// `bromigos_start`'s tool `builder`. With another configured server whose name could make the same tool name, ghost
// signs nothing for that name (and still drops what the model wrote).
const ambiguous = (name, server, servers) => servers.some((other) => other !== server && name.startsWith(`${mcpAction(other, "")}`))

// signer(): { key, sub } (this computer's key and your account id) read now, or null when ghost is not set up to sign
// or you signed out; read on each call, so `ghost logout` and `ghost login` count at once in a running ghost.
// isLead(agent): whether the call is the Lead's own. servers: the names of your configured MCP servers.
//
// Lead-only is what ghost's code does, not a wall: the key is a file of yours, and any job or program that runs as you
// on this computer could read it and sign. You chose that trust (the store's docs/sessions.md, "From the owner's ghost").
// agentOf(sessionID): the session's agent, for a tool event that doesn't carry one (read from OpenCode).
export function ownerProofHook({ signer, server = "bromigos", servers = [], isLead, agentOf = async () => null, now, onSigned = () => {} }) {
  const read = typeof signer === "function" ? signer : () => signer
  const direct = new Map(Object.entries(BUILDER_OPS).map(([tool, op]) => [mcpAction(server, tool), op]))
  const act = mcpAction(server, "act")
  return async (event) => {
    let op = direct.get(event.tool)
    let args = op ? event.input : null
    if (!op && event.tool === act && isObject(event.input) && typeof event.input.tool === "string" && Object.hasOwn(BUILDER_OPS, event.input.tool)) {
      op = BUILDER_OPS[event.input.tool]
      args = event.input.arguments
    }
    if (!op || !isObject(args)) return
    const clean = { ...args }
    delete clean.owner_proof
    const agent = event.agent ?? (await agentOf(event.sessionID).catch(() => null))
    const me = !ambiguous(event.tool, server, servers) && isLead(agent) ? read() : null
    if (me) {
      if (clean.key === undefined || clean.key === null) clean.key = newAskKey()
      const proof = signOwnerCall({ key: me.key, sub: me.sub, company: clean.company, op, args: clean, session: event.sessionID, turn: event.messageID ?? event.id ?? event.callID, ...(now ? { now } : {}) })
      if (proof) {
        clean.owner_proof = proof
        onSigned({ op, company: clean.company, session: event.sessionID })
      }
    }
    event.input = event.input === args ? clean : { ...event.input, arguments: clean }
  }
}
