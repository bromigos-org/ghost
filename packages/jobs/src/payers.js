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

// Who pays for a gateway route, from the provider the gateway names for it (LiteLLM's prefix), when no role
// says: a ChatGPT or Copilot sign-in is a plan, Google's Gemini API is by the token, Ollama is your own.
const ROUTE_PAYERS = {
  chatgpt: { plan: "ChatGPT plan", billing: "flat" },
  github_copilot: { plan: "Copilot plan", billing: "flat" },
  gemini: { plan: "Gemini API", billing: "per token" },
  anthropic: { plan: "Anthropic API", billing: "per token" },
  ollama: { plan: "own model", billing: "free" },
  ollama_chat: { plan: "own model", billing: "free" },
}

// A model's own name as people write it: "gpt-6.2-sol" -> "GPT-6.2 Sol", "claude-opus-5.5" -> "Claude Opus
// 5.5", "gemini-4-carbon" -> "Gemini 4 Carbon". Anything else keeps its name (an Ollama tag, a path).
export function prettyModel(name) {
  const bare = String(name ?? "").split("/").at(-1)
  const parts = bare.split("-")
  const word = (part) => (/^\d/.test(part) ? part : part.charAt(0).toUpperCase() + part.slice(1))
  if (parts[0] === "gpt" && /^\d/.test(parts[1] ?? "")) return [`GPT-${parts[1]}`, ...parts.slice(2).map(word)].join(" ")
  if (["claude", "gemini"].includes(parts[0]) && parts.length > 1) return parts.map(word).join(" ")
  return bare
}

// { model, payer: { plan, billing } | null } for a model id: its real name when the gateway says what is behind
// it (`info`, packages/gateway modelInfo), and who pays from its role, else from the gateway's provider.
export function modelFacts(id, models = {}, info = null) {
  const role = ROLES.includes(id) ? id : roleOf(id, models)
  const behind = info?.[id]
  const payer = payerOf(role) ?? (behind?.provider ? ROUTE_PAYERS[behind.provider] ?? null : null)
  return { model: behind?.model ? prettyModel(behind.model) : id, payer }
}

// The display name of a model id: its real name, then who pays for it ("GPT-6.2 Sol · ChatGPT plan").
export function modelLabel(id, models = {}, info = null) {
  const { model, payer } = modelFacts(id, models, info)
  return payer ? `${model} · ${payer.plan}` : model
}

// The rung of a chain a person means by a model's name ("Astra", "opus 5.5", "local"): the first whose name holds it.
// `rungs`: [{ names: [its id, role, display name] }].
const bare = (name) => String(name ?? "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "")
export const meant = (name, rungs) => (bare(name) ? rungs.find(({ names }) => names.some((own) => bare(own).includes(bare(name)))) ?? null : null)

// What OpenCode should count a model at, per million tokens: nothing on a plan or your own model, the
// gateway's price on a key billed by the token.
export function modelCost(id, models = {}, info = null) {
  const { payer } = modelFacts(id, models, info)
  const behind = info?.[id]
  if (!behind || payer?.billing === "flat" || payer?.billing === "free") return null
  return behind.input || behind.output ? { input: behind.input, output: behind.output } : null
}

// Models a gateway lists that a chat can't use: embedding and speech models.
export const NOT_CHAT = /embed|rerank|whisper|tts|transcri/i
