// Your own accounts, with no gateway and no server of yours in between: a ChatGPT plan, GitHub Copilot, or an
// API key of OpenAI, Anthropic, Gemini or OpenRouter. The host program (OpenCode) signs in to them and keeps the
// sign-in or key in ghost's own database, which only you can read; ghost.json says only which models do what:
//
//   "accounts": { "openai": { "main": "gpt-6.2-sol", "deep": "gpt-6.3-astra", "small": "gpt-6-luna" } }
//
// `ghost setup accounts` writes that from the models the account lists (pickModels), never from names of ghost's
// own. An account is then a named server with no address (packages/servers): "openai/gpt-6.2-sol" in a chain, a plan
// of its own that can run out, a line in the doctor.

import { billed, chainOf, claudeModel, getJob, JOBS, LAB_CODING, LAB_SHORT, resolve, served } from "../../jobs/src/index.js"
import { serverNames } from "../../servers/src/index.js"

// id: OpenCode's integration and provider. roles: the chains' roles this account plays, and with which pick.
export const ACCOUNTS = {
  openai: {
    name: "ChatGPT or OpenAI",
    needs: "ChatGPT",
    roles: { "chatgpt-main": "main", "chatgpt-previous": "previous", "chatgpt-deep": "deep", "chatgpt-small": "small" },
  },
  "github-copilot": {
    name: "GitHub Copilot",
    needs: "Copilot",
    roles: {
      "copilot-gpt-main": "main", "copilot-gpt-deep": "deep", "copilot-gpt-small": "small",
      "copilot-claude-main": "claude-main", "copilot-claude-deep": "claude-deep", "copilot-claude-alt": "claude-deep", "copilot-claude-small": "claude-small",
      "copilot-gemini": "gemini-main",
    },
  },
  google: {
    name: "Gemini",
    needs: "a Gemini key",
    roles: { "gemini-main": "gemini-main", "gemini-deep": "gemini-deep", "gemini-long": "gemini-main", "gemini-small": "gemini-small" },
  },
  anthropic: { name: "Anthropic", needs: "an Anthropic key", roles: {} },
  openrouter: { name: "OpenRouter", needs: "an OpenRouter key", roles: {} },
}
export const PICKS = ["main", "previous", "deep", "small", "claude-main", "claude-deep", "claude-small", "gemini-main", "gemini-deep", "gemini-small"]

// Problems with ghost.json's "accounts" ([] when sound).
export function validateAccounts(accounts) {
  if (accounts === undefined) return []
  if (!accounts || typeof accounts !== "object" || Array.isArray(accounts)) return ['"accounts" is written by ghost setup accounts, e.g. { "openai": { "main": "<model>" } }']
  return Object.entries(accounts).flatMap(([id, picks]) => {
    if (!Object.hasOwn(ACCOUNTS, id)) return [`accounts.${id}: one of ${Object.keys(ACCOUNTS).join(", ")}`]
    const sound = picks && typeof picks === "object" && !Array.isArray(picks) && Object.entries(picks).every(([pick, model]) => PICKS.includes(pick) && typeof model === "string" && model.trim())
    return sound ? [] : [`accounts.${id}: maps ${PICKS.slice(0, 4).join(", ")} ... to a model the account has; a key or sign-in never goes here`]
  })
}

// ------------------------------------------------------------------ which model does what

// Variants of a model (a speed, a price, an industry) and models that are not for general work.
const ASIDE = /(^|\/)gpt-[^/]*-pro(-|$)|-(fast|flex|ultrafast|healthcare|cyber|codex|audio|search-api|robotics|latest|customtools|exp|free|live)(-|$)|deep-research|(^|\/)chat-latest|:/
const bare = (id) => id.split("/").at(-1)
const version = (id) => Number(bare(id).replace(/(\d)-(\d{1,2})(?!\d)/, "$1.$2").match(/\d+(\.\d+)?/)?.[0] ?? 0)
const price = (model) => model.cost?.[0]?.input ?? model.cost?.input ?? 0
const newest = (a, b) => version(b.id) - version(a.id) || (b.time?.released ?? 0) - (a.time?.released ?? 0) || a.id.length - b.id.length

// models: OpenCode's list for one provider, [{ id, family, capabilities, status, cost, time }]; `serves`: the ids
// the account's own service listed for the key, when it was asked. -> { main, previous, deep, small, ... }, only
// what is really there. Claude: never Fable, and no Opus past the limit (packages/jobs claudeModel).
export function pickModels(models, { serves = null } = {}) {
  const usable = models.filter((model) => model.capabilities?.tools !== false && model.status !== "deprecated" && !ASIDE.test(model.id) && (!serves || serves.has(model.id) || serves.has(bare(model.id))))
  const of = (...families) => {
    for (const family of families) {
      const found = usable.filter((model) => family.test(model.family ?? bare(model.id))).sort(newest)
      if (found.length) return found
    }
    return []
  }
  const claude = (family) => usable.filter((model) => new RegExp(`^claude-${family}`).test(model.family ?? "") && claudeModel(bare(model.id))).sort(newest)
  const gpt = of(/^gpt-sol$/, /^gpt-terra$/, /^gpt$/)
  const opus = claude("opus")
  const sonnet = claude("sonnet")
  const haiku = claude("haiku")
  // Gemini's newest generation, dearest first.
  const flash = of(/^gemini-flash$/, /^gemini-flash-lite$/)
  const large = of(/^gemini$/, /^gemini-pro$/)
  const gemini = large.filter((model) => version(model.id) === version(large[0].id)).sort((a, b) => price(b) - price(a))
  const picks = {
    main: gpt[0],
    previous: gpt.find((model) => version(model.id) < version(gpt[0].id)),
    deep: of(/^gpt-astra$/)[0] ?? gpt[0],
    small: of(/^gpt-luna$/, /^gpt-mini$/, /^gpt-nano$/)[0] ?? gpt[0],
    "claude-main": sonnet[0] ?? opus[0],
    "claude-deep": opus[0] ?? sonnet[0],
    "claude-small": haiku[0] ?? sonnet[0],
    "gemini-main": gemini[1] ?? gemini[0] ?? flash[0],
    "gemini-deep": gemini[0] ?? flash[0],
    "gemini-small": flash[0] ?? gemini.at(-1),
  }
  return Object.fromEntries(Object.entries(picks).flatMap(([pick, model]) => (model ? [[pick, model.id]] : [])))
}

// The model an account gives a job of one size, whatever families it has.
const SIZES = { main: ["main", "claude-deep", "gemini-main"], deep: ["deep", "claude-deep", "gemini-deep"], small: ["small", "claude-small", "gemini-small", "main"] }
const pickFor = (picks, size) => SIZES[size].map((name) => picks[name]).find(Boolean) ?? Object.values(picks)[0] ?? null

// How large a job's work is, from the roles its chain already names.
function sizeOf(chain) {
  const first = chain[0] ?? ""
  if (/-deep$|^CC:/.test(first)) return "deep"
  return first === LAB_SHORT || first === LAB_CODING || /-small$/.test(first) ? "small" : "main"
}

// ------------------------------------------------------------------ what the jobs run on

// ghost.json with your accounts in it, as the chains, servers and plans are read from it. Yours always wins: a
// role you mapped in "models" and a chain you wrote stay as they are.
//   gateway: whether a gateway is set; live: the models it serves, when it was asked; claude: claudeStatus()
// An account plays its roles (ChatGPT: the chatgpt- ones) where no gateway serves them, and stands at the end of
// every chain that is not strict, so one account is enough for a Lead and a Builder. A strict job keeps to its own
// chain and is reported as having no model. Your Claude Code takes the jobs nothing else here can run.
export function withAccounts(user = {}, { gateway = false, live = null, claude = null } = {}) {
  const accounts = Object.entries(user.accounts ?? {}).filter(([id]) => Object.hasOwn(ACCOUNTS, id))
  if (!accounts.length && !claude?.ready) return user
  const taken = new Set(serverNames(user))
  const servers = { ...(user.servers ?? {}) }
  const models = { ...(user.models ?? {}) }
  const own = typeof user.fallover === "object" && user.fallover ? user.fallover : user.fallover === false ? { enabled: false } : {}
  const plans = { ...(own.plans ?? {}) }
  const chains = { ...(own.chains ?? {}) }
  const offers = accounts.map(([id, picks]) => {
    const name = taken.has(id) ? `${id}-account` : id
    servers[name] = { account: id, models: [...new Set(Object.values(picks))] }
    plans[`${name}/*`] ??= name
    for (const [role, pick] of Object.entries(ACCOUNTS[id].roles)) {
      if (models[role] || !picks[pick] || (gateway && (!live || served(role, new Set(live))))) continue
      models[role] = `${name}/${picks[pick]}`
      plans[role] ??= name
    }
    return { name, picks }
  })
  const names = Object.keys(servers)
  const available = new Set([...(gateway ? (live ?? []) : []), ...offers.flatMap(({ name }) => servers[name].models.map((model) => `${name}/${model}`)), ...serverNames(user).flatMap((name) => Object.values(models).filter((model) => model.startsWith(`${name}/`)))])
  const known = gateway && !live ? null : available
  for (const entry of JOBS) {
    for (const lane of entry.lanes ? Object.keys(entry.lanes) : [undefined]) {
      const key = lane ? `${entry.id}:${lane}` : entry.id
      if (entry.strict || chains[key] || (!lane && chains[entry.id])) continue
      const chain = chainOf(entry.id, { lane, chains: {} }).filter((rung) => !billed(rung, models, names))
      const size = entry.primary ? "main" : sizeOf(chain)
      const has = new Set(chain.map((rung) => models[rung] ?? rung))
      const extra = offers.map(({ name, picks }) => `${name}/${pickFor(picks, size)}`).filter((rung) => !has.has(rung))
      const next = [...chain, ...extra]
      const engines = new Set(claude?.ready ? ["claude-code"] : [])
      const without = resolve(entry.id, { lane, available: known, models, servers: names, engines, chains: { [key]: next } })
      if (without.unavailable && claude?.ready) next.push(size === "small" ? "CC:haiku-5.5" : "CC:opus-5.5")
      if (next.length > chain.length) chains[key] = next
    }
  }
  return { ...user, servers, models, fallover: { ...own, plans, chains } }
}

// What a job without a model is waiting for, from its chain: ["ChatGPT", "Copilot"].
export function wants(row) {
  const found = row.chain.map((rung) => {
    if (rung.startsWith("CC:")) return "Claude Code"
    if (rung === LAB_SHORT || rung === LAB_CODING) return "a local model"
    return Object.values(ACCOUNTS).find(({ roles }) => Object.hasOwn(roles, rung))?.needs
  })
  return [...new Set(found.filter(Boolean))]
}

// One plain line about the jobs that have no model, or null when every job has one.
export function withoutModel(rows) {
  const out = rows.filter((row) => row.unavailable)
  if (!out.length) return null
  const list = out.map((row) => `${getJob(row.job).name}${row.lane && row.lane !== "standard" ? ` (${row.lane})` : ""}: ${wants(row).join(" or ") || "a model"}`)
  return `No model yet for ${out.length} ${out.length === 1 ? "job" : "jobs"}; they stay off until you connect what they need (${list.join("; ")}).`
}
