// From a job's chain to the model it runs on now. Host-neutral: the caller says which gateway routes
// answer and which engines exist; nothing here talks to a network.

import { chainFor, claudeModel, getJob, JOBS, LAB_CODING, LAB_SHORT } from "./registry.js"

// The server a rung runs on when it names none: the gateway `ghost setup` keeps (OpenCode provider "lab").
export const DEFAULT_SERVER = "gateway"

// "desk/qwen3:8b" -> { server: "desk", model: "qwen3:8b" } when "desk" is one of `servers` (the names in
// ghost.json "servers"); anything else is a model id on the default server, slashes and all, so a gateway
// id such as "openai/gpt-5" or "Qwen/Qwen3-8B" is never taken for a server.
export function splitServer(id, servers = []) {
  const cut = typeof id === "string" ? id.indexOf("/") : -1
  if (cut > 0 && servers?.length) {
    const name = id.slice(0, cut)
    if (name === DEFAULT_SERVER || servers.includes(name)) return { server: name, model: id.slice(cut + 1) }
  }
  return { server: DEFAULT_SERVER, model: id }
}

// The one name for a model on a server: the bare id on the default server, "server/id" on any other.
export const qualify = (server, model) => (!server || server === DEFAULT_SERVER ? model : `${server}/${model}`)

// The one name for a resolved pick: its model on its server, or the rung itself ("CC:opus-5.5") on a child engine.
export const pickId = (pick) => (pick.engine === "claude-code" ? `CC:${pick.model}` : qualify(pick.server, pick.model))

// "CC:opus-5.5" -> a Claude Code child; anything else -> a model on an OpenAI-compatible server: the id the
// `models` map gives the role, or the role's own name when the map has none, on the server its
// "server/" prefix names (`servers`: the named servers; none means everything is on the gateway).
export function parseRung(rung, models = {}, servers = []) {
  if (rung.startsWith("CC:")) return { rung, engine: "claude-code", model: rung.slice(3), server: null }
  const own = models?.[rung]
  const id = typeof own === "string" && own.trim() ? own.trim() : rung
  const { server, model } = splitServer(id, servers)
  return { rung, engine: "gateway", model, server }
}

// Whether the gateway serves a model. Ollama lists every model with its tag ("qwen3:8b", "hive:latest")
// and answers a name without one as its ":latest", so "hive" counts as served when "hive:latest" is.
// On a named server the id is "server/model" (`qualify`).
export function served(model, available) {
  if (!available) return true
  return available.has(model) || (!model.includes(":") && available.has(`${model}:latest`))
}

// A key billed by the token on your gateway. Nothing goes there because the plans before it ran out or are full: only when a
// chain in ghost.json names it, or you name the model. (One you connected in ghost itself is an account of yours: its role is
// mapped to that account's server.)
export const BILLED = "billed by use"
export const billed = (rung, models = {}, servers = []) => rung.startsWith("gemini-") && parseRung(rung, models, servers).server === DEFAULT_SERVER

// The role a model id plays under the `models` map (for plans and the lab rule), or null.
export function roleOf(model, models = {}) {
  if (!model) return null
  const roles = Object.entries(models ?? {}).filter(([, id]) => id === model || `${id}:latest` === model || id === `${model}:latest`)
  if (!roles.length) return null
  // One model mapped to several roles is one model: if it is one of your own, it is on no plan.
  return (roles.find(([role]) => role === LAB_SHORT || role === LAB_CODING) ?? roles[0])[0]
}

// The model family decides the prompt preset and the "other family" rule for review.
export function familyOf(rung) {
  const model = parseRung(rung).model.toLowerCase()
  if (rung.startsWith("CC:") || model.includes("claude") || /^(opus|fable|sonnet|haiku)-/.test(model)) return "claude"
  if (model.includes("gpt")) return "gpt"
  if (model.includes("gemini")) return "gemini"
  if (model === LAB_SHORT || model === LAB_CODING || /qwen|kimi|glm|deepseek|minimax|mimo|nemotron|llama/.test(model)) return "open"
  return "other"
}

// Whose model it is, for the rule that nobody reviews their own company's work: "claude", "gpt", "gemini", the maker's word
// for an open one ("qwen"), else the model's own id. `id`: a rung, a role, or a model as `pickId` names it.
const MAKERS = [["claude", /claude|\b(opus|sonnet|haiku|fable)\b/], ["gpt", /gpt|codex|openai/], ["gemini", /gemini|google/], ...["qwen", "kimi", "glm", "deepseek", "minimax", "mimo", "nemotron", "llama", "mistral"].map((word) => [word, new RegExp(word)])]
// The company some words name ("GPT-6.3 Astra", "Claude Opus"), or null.
export const companyNamed = (words) => (/^cc:/i.test(words ?? "") ? "claude" : (MAKERS.find(([, says]) => says.test(String(words ?? "").toLowerCase()))?.[0] ?? null))
export function companyOf(id, models = {}) {
  if (!id) return null
  const own = String(models?.[id] ?? id)
  return companyNamed(own) ?? (isLab(id, models) ? null : companyNamed(roleOf(id, models) ?? id)) ?? `own:${own.replace(/:latest$/, "")}`
}
const COMPANY_NAMES = { claude: "Claude", gpt: "GPT", gemini: "Gemini" }
export const companyName = (company) => COMPANY_NAMES[company] ?? (company?.startsWith("own:") ? company.slice(4) : company)

export const isLab = (rung, models = {}) => {
  const role = roleOf(rung, models) ?? rung
  return role === LAB_SHORT || role === LAB_CODING
}

// What a model shares its places with when jobs run at once: your own models on one server are one machine's work; any
// other model has places of its own.
export const seatOf = (id, models = {}, servers = []) => (id && isLab(id, models) ? `own:${splitServer(id, servers).server}` : id)

// Pick the first rung this host can run now.
//   available: Set of gateway route names that answer, or null when unknown (then every gateway rung counts);
//              a model on a named server is in it as "server/model"
//   servers:   the named servers' names (ghost.json "servers"), for "server/model" rungs and map entries
//   down:      Set of server names that do not answer now; their rungs are skipped
//   engines:   Set of child engines this host can start, e.g. new Set(["claude-code"])
//   chains:    config's own chains, by "job" or "job:lane", read before the registry's
//   exclude:   Map of rung -> why to skip it now (a plan that ran out: plans.js)
//   models:    the config's map of role -> your own model id
//   writer:    a review's: the model that wrote the change. No model of its company takes the review, whatever the chain says
//   spent:     { has(rung), get(rung) }: the rungs of a plan known to have run out (spent.js), skipped too unless
//              nothing else in the chain can run
// Returns { model, server, rung, engine, family, skipped: [{rung, why}], unavailable }.
export function resolve(jobId, { spent = null, ...options } = {}) {
  if (!spent) return pick(jobId, options)
  const found = pick(jobId, { ...options, exclude: { has: (rung) => Boolean(options.exclude?.has(rung)) || spent.has(rung), get: (rung) => options.exclude?.get(rung) ?? spent.get(rung) } })
  return found.unavailable ? pick(jobId, options) : found
}

function pick(jobId, { lane, writer = null, available = null, engines = new Set(), chains = {}, exclude = null, models = {}, servers = [], down = null }) {
  const entry = getJob(jobId)
  if (!entry) throw new Error(`unknown job: ${jobId}`)
  const wrote = companyOf(writer, models)
  const chain = chainOf(jobId, { lane, writerFamily: wrote && (COMPANY_NAMES[wrote] ? wrote : "open"), chains })
  const skipped = []
  const own = chain === (chains[lane ? `${jobId}:${lane}` : jobId] ?? (lane ? undefined : chains[jobId]))
  for (const rung of chain) {
    if (!own && billed(rung, models, servers)) {
      skipped.push({ rung, why: BILLED })
      continue
    }
    if (wrote && companyOf(rung, models) === wrote) {
      skipped.push({ rung, why: `${companyName(wrote)} wrote the change` })
      continue
    }
    if (exclude?.has(rung)) {
      skipped.push({ rung, why: exclude.get(rung) })
      continue
    }
    const parsed = parseRung(rung, models, servers)
    if (parsed.engine === "gateway") {
      if (down?.has(parsed.server)) {
        skipped.push({ rung, why: `server ${parsed.server} is down` })
        continue
      }
      if (!served(qualify(parsed.server, parsed.model), available)) {
        skipped.push({ rung, why: parsed.server === DEFAULT_SERVER ? "route not served by the gateway" : `not served by ${parsed.server}` })
        continue
      }
    } else if (!claudeModel(parsed.model)) {
      skipped.push({ rung, why: "not a model ghost runs on Claude Code: Opus 5.5 and smaller, by version, such as CC:opus-5.5" })
      continue
    } else if (!engines.has(parsed.engine)) {
      skipped.push({ rung, why: `${parsed.engine} child jobs are not available on this host` })
      continue
    }
    return { ...parsed, family: familyOf(rung), chain, skipped, unavailable: false }
  }
  // A strict job stops here. A non-strict one also stops: its chain already ends on its weakest rung.
  return { rung: null, model: null, server: null, engine: null, family: null, chain, skipped, unavailable: true }
}

// A job's chain: config's own for "job:lane" or "job" when it gives one, else the registry's.
export function chainOf(jobId, { lane, writerFamily, chains = {} } = {}) {
  const own = chains[lane ? `${jobId}:${lane}` : jobId] ?? (lane ? undefined : chains[jobId])
  if (Array.isArray(own) && own.length && own.every((rung) => typeof rung === "string" && rung)) return own
  return chainFor(jobId, { lane, writerFamily })
}

// Every job and lane with its live pick, for the doctor and for the adapter's agent list.
export function resolveAll(options = {}) {
  const rows = []
  for (const entry of JOBS) {
    if (entry.lanes) {
      for (const lane of Object.keys(entry.lanes)) rows.push(row(entry, lane, options))
    } else rows.push(row(entry, undefined, options))
  }
  return rows
}

function row(entry, lane, options) {
  const pick = resolve(entry.id, { ...options, lane })
  return {
    job: entry.id,
    lane: lane ?? null,
    address: lane && lane !== "standard" ? `@${entry.id}:${lane}` : `@${entry.id}`,
    name: entry.name,
    character: entry.character,
    strict: entry.strict,
    firstPass: entry.firstPass,
    policy: entry.policy,
    ...pick,
  }
}
