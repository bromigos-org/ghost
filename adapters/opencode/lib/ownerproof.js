// Your Lead's builder calls, signed by ghost (packages/account/src/ownerproof.js). A tool `execute.before` hook, ghost's
// own code: the model never sees the key and never writes the signature.
//
// For a call to your companies' tools (the `bromigos` MCP server: start_builder, steer_builder, stop_builder and
// queue_pr, directly or through its `act` tool), it first drops any `owner_proof` the model wrote. Then, only for the
// Lead's own calls, it gives the call a key if it named none and adds `owner_proof`, ghost's signature over exactly that
// call (company, op, key, card, kind, builder, pr), its session and its message. Other jobs' calls go unsigned.
//
// Three more calls go as yours only when you ordered exactly that yourself, typed in this session (packages/account
// said.js): order_session ("stop GS-12"), put_first ("start PROJ-5 first") and tell_lead ("tell the lead …"). The words
// sent along are then yours, not the model's. Without that they go unsigned, as they did.
//
// While the Lead works on a message somebody else sent (the control socket's `by`), it may start a builder by its own
// judgement, and steer one it started so itself (the store knows which those are): these calls are signed with `on`, whose
// message it was, and the store records that the Lead decided it, never you. Its stop and queue calls go unsigned then, and
// so do the three above.
//
// A call that no model's turn made is signed for nobody: an OpenCode automation can run a script by itself, hours after
// it was set up, and nobody decides anything at that moment.
//
// OpenCode copies `tool` and `input` back from an execute.before callback (packages/plugin/src/promise/adapter.ts).

import { mcpAction } from "../../../packages/jobs/src/index.js"
import { BUILDER_OPS, newActKey, newAskKey, ownerSigner, signOwnerAct, signOwnerCall } from "../../../packages/account/src/ownerproof.js"
import { byAutomation } from "../../../packages/account/src/said.js"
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

// The three calls: what each asks for, in said.js's words, and its input with the person's own words in it. Null when the
// call says more than they did (another channel, a ghost's name, links).
const ACTS = {
  order_session: (args) => ({ act: "order", word: args.order, target: String(args.ref ?? "").toUpperCase(), given: (said) => ({ ref: said.target, order: said.word, reason: said.text }), text: (said) => said.text }),
  put_first: (args) => ({ act: "first", word: "this-first", target: String(args.ref ?? "").toUpperCase(), given: (said) => ({ ref: said.target }), text: () => "" }),
  tell_lead: (args) => (["line", "goal", "to", "links", "evidence"].some((name) => args[name] !== undefined && args[name] !== null && args[name].length !== 0) ? null : { act: "say", word: "say", target: "lead", words: args.text, given: (said) => ({ text: said.words }), text: (said) => said.words }),
}

// signer(): { key, sub } (this computer's key and your account id) read now, or null when ghost is not set up to sign
// or you signed out; read on each call, so `ghost logout` and `ghost login` count at once in a running ghost.
// isLead(agent): whether the call is the Lead's own. servers: the names of your configured MCP servers.
//
// Lead-only is what ghost's code does, not a wall: the key is a file of yours, and any job or program that runs as you
// on this computer could read it and sign. You chose that trust (the store's docs/sessions.md, "From the owner's ghost").
// onSigned({ op, company, session, on, call }): a call was signed; `on` and `call` (its id) for a builder call.
// agentOf(sessionID): the session's agent, for a tool event that doesn't carry one (read from OpenCode).
// said: what the person typed (said.js createSaid). companyOf(sessionID): the company the session's folder belongs to.
export function ownerProofHook({ signer, server = "bromigos", servers = [], isLead, agentOf = async () => null, said = null, companyOf = async () => null, now, onSigned = () => {} }) {
  const read = typeof signer === "function" ? signer : () => signer
  const known = (tool) => Object.hasOwn(BUILDER_OPS, tool) || Object.hasOwn(ACTS, tool)
  const direct = new Map([...Object.keys(BUILDER_OPS), ...Object.keys(ACTS)].map((tool) => [mcpAction(server, tool), tool]))
  const act = mcpAction(server, "act")
  return async (event) => {
    let tool = direct.get(event.tool)
    let args = tool ? event.input : null
    if (!tool && event.tool === act && isObject(event.input) && typeof event.input.tool === "string" && known(event.input.tool)) {
      tool = event.input.tool
      args = event.input.arguments
    }
    if (!tool || !isObject(args)) return
    const op = BUILDER_OPS[tool]
    const clean = { ...args }
    delete clean.owner_proof
    const agent = event.agent ?? (await agentOf(event.sessionID).catch(() => null))
    const turn = event.messageID ?? event.id ?? event.callID
    const me = !byAutomation(turn) && !ambiguous(event.tool, server, servers) && isLead(agent) ? read() : null
    if (me && !op) {
      const asked = said && ACTS[tool](clean)
      const own = asked ? await companyOf(event.sessionID).catch(() => null) : null
      if (asked) said.take({ session: event.sessionID, act: asked.act, word: asked.word, target: asked.target, company: clean.company, own, words: asked.words }, (order) => {
        const actKey = newActKey()
        const proof = signOwnerAct({ key: me.key, sub: me.sub, company: clean.company, op: asked.act, actKey, target: order.target, word: order.word, text: asked.text(order), session: event.sessionID, turn, ...(now ? { now } : {}) })
        if (proof) {
          Object.assign(clean, asked.given(order), { key: actKey, owner_proof: proof })
          onSigned({ op: asked.act, company: clean.company, session: event.sessionID })
        }
        return proof
      })
    } else if (me) {
      const other = said?.program(event.sessionID) ?? null
      const on = other && `${other.sender}:${other.by}`
      if (clean.key === undefined || clean.key === null) clean.key = newAskKey()
      const proof = signOwnerCall({ key: me.key, sub: me.sub, company: clean.company, op, args: clean, session: event.sessionID, turn, on, ...(now ? { now } : {}) })
      if (proof) {
        clean.owner_proof = proof
        onSigned({ op, company: clean.company, session: event.sessionID, on, call: event.id })
      }
    }
    event.input = event.input === args ? clean : { ...event.input, arguments: clean }
  }
}
