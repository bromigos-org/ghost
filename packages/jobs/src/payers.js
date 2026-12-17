// Who pays for a model, in words a person reads in the model picker and under the prompt: "chatgpt-main ·
// ChatGPT plan". Read from the role a model plays, never guessed from a model's own name: a gateway's
// "gpt-6.3-astra" may be on a plan or on a key, and ghost can't tell which, so it is shown by its name alone.

import { LAB_CODING, LAB_SHORT, ROLES } from "./registry.js"
import { roleOf } from "./routing.js"

// A role's prefix says who pays (registry.js names the roles).
export const PAYERS = [
  { prefix: "chatgpt-", plan: "ChatGPT plan", billing: "flat" },
  { prefix: "copilot-", plan: "Copilot plan", billing: "flat" },
  { prefix: "gemini-", plan: "Gemini API", billing: "per token" },
]

// { plan, billing } for a role, or null when nothing says. Your own models are free.
export function payerOf(role) {
  if (role === LAB_SHORT || role === LAB_CODING) return { plan: "own model", billing: "free" }
  if (typeof role === "string" && role.startsWith("CC:")) return { plan: "Claude plan", billing: "flat" }
  return PAYERS.find((payer) => typeof role === "string" && role.startsWith(payer.prefix)) ?? null
}

// The display name of a model id: the id, then who pays for it when its role says so. A model that is a
// role's own name is that role; one the `models` map gives a role is that role's.
export function modelLabel(id, models = {}) {
  const role = ROLES.includes(id) ? id : roleOf(id, models)
  const payer = payerOf(role)
  return payer ? `${id} · ${payer.plan}` : id
}

// Models a gateway lists that a chat can't use: embedding and speech models.
export const NOT_CHAT = /embed|rerank|whisper|tts|transcri/i
