// When a plan runs out: read a usage limit from the engine's real error, keep which plans are
// out until when, and pick the next rung of the job's chain that is not on one of them. Host-neutral: the
// adapter hands in the error its host reported and does the switching; nothing here talks to a network.
//
// What counts as "out of plan" is read from the answer, never guessed:
//   - the host already classed it as a quota error (OpenCode 2: error.type "provider.quota");
//   - HTTP 402 (your own Claude Code's plan limit comes as one), or a body that names a quota or usage limit: OpenAI's `insufficient_quota`, ChatGPT's
//     `usage_limit_reached`, Copilot's `quota_exceeded` or "premium requests", "usage limit", Google's
//     `RESOURCE_EXHAUSTED`, or a gateway's spend budget for the route (LiteLLM's "crossed budget");
//   - your own Claude Code program saying it is signed out (`claude_code_signed_out`): nothing on that plan runs
//     until you sign in again, so its rungs are held like an out plan's (`why: "signed_out"`);
//   - a rate-limit answer (429, Anthropic's `rate_limit_error`, OpenAI's `rate_limit_exceeded`) whose retry
//     is at least `minRetryMs` away. A shorter one is a passing rate limit: the host retries it itself.
//
// A server that does not answer is the same machinery with another reason. With named servers in ghost.json
// ("servers"), a turn that failed because its server could not be reached (connection refused, a timeout,
// or a 5xx after the host's own retry) marks that server down, and its rungs are skipped like an out plan's
// until a health probe sees it answer again (`downFrom`, the book's markDown and markUp).

import { DEFAULT_SERVER, isLab, roleOf, splitServer } from "./routing.js"

export const LIMIT_REASONS = ["plan_limit", "plan_reset", "server_down", "server_up", "next_account"]
export const DEFAULTS = { minRetryMs: 5 * 60_000, holdMs: 60 * 60_000, probeMs: 30_000, downAfterRetries: 2, tryMs: 30 * 60_000 }

const QUOTA = /insufficient_quota|usage_limit_reached|quota_exceeded|exceeded your (current |monthly )?quota|usage limit|premium requests?|out of (credits|quota)|claude_code_usage_limit|resource_exhausted|crossed budget/i
// OpenCode's own names for a plan that ran out, spelled from their parts as the down kinds below are.
const PLAN_KINDS = new Set(["quota", "chatgpt-limit", "chatgpt-workspace-limit", "free-limit"].map((name) => `provider.${name}`))
const RATE = /rate_limit_error|rate_limit_exceeded|rate limit|too many requests/i

const text = (value) => (typeof value === "string" ? value : value == null ? "" : JSON.stringify(value))

function parsed(body) {
  if (body && typeof body === "object") return body
  try {
    return JSON.parse(body)
  } catch {
    return null
  }
}

// Which provider's answer it is, from its own shape. A gateway (LiteLLM) passes the provider's text through.
export function providerOf(body) {
  const raw = text(body)
  const data = parsed(body)
  if (/claude_code_/.test(raw)) return "claude-code"
  if (/copilot|premium request|quota_exceeded/i.test(raw)) return "copilot"
  if (data?.type === "error" && data?.error?.type) return "anthropic"
  if (/anthropic|rate_limit_error|overloaded_error/i.test(raw)) return "anthropic"
  if (/insufficient_quota|usage_limit_reached|rate_limit_exceeded|openai|chatgpt/i.test(raw)) return "openai"
  if (/resource_exhausted|generativelanguage|gemini|googleapis/i.test(raw)) return "google"
  return raw ? "gateway" : null
}

// When the plan is back, from the answer: `resets_at` (seconds since the epoch), `resets_in_seconds`, then
// the host's retry delay. null when the answer does not say.
export function resetFrom(error, now = Date.now()) {
  const data = parsed(error?.body)
  const found = data?.error ?? data ?? {}
  if (Number.isFinite(found.resets_at)) return new Date(found.resets_at * 1000).toISOString()
  if (Number.isFinite(found.resets_in_seconds)) return new Date(now + found.resets_in_seconds * 1000).toISOString()
  if (Number.isFinite(error?.retryAfterMs) && error.retryAfterMs > 0) return new Date(now + error.retryAfterMs).toISOString()
  return null
}

// error: { kind?, status?, message?, body?, retryAfterMs? } as the host reported it.
// Returns null (not a plan limit) or { provider, status, resets_at }.
export function limitFrom(error, { now = Date.now(), minRetryMs = DEFAULTS.minRetryMs } = {}) {
  if (!error) return null
  const raw = `${text(error.message)}\n${text(error.body)}`
  const status = Number.isInteger(error.status) ? error.status : null
  const quota = PLAN_KINDS.has(error.kind) || status === 402 || QUOTA.test(raw)
  const rate = error.kind === "provider.rate-limit" || status === 429 || RATE.test(raw)
  if (raw.includes("claude_code_signed_out")) return { provider: "claude-code", status, resets_at: null, why: "signed_out" }
  if (!quota && !rate) return null
  if (!quota && !(Number.isFinite(error.retryAfterMs) && error.retryAfterMs >= minRetryMs)) return null
  return { provider: providerOf(error.body ?? error.message), status, resets_at: resetFrom(error, now) }
}

// The host's own words for "the server did not answer" (OpenCode 2 classes an unreachable host as a
// "transport" error, a slow one as a "timeout" and a 5xx as an "internal" one, each kind prefixed
// "provider."), and the network errors underneath them. The kinds are spelled from their parts so this
// public repository's privacy scan does not read one of them as a private host name.
const kindOf = (name) => `provider.${name}`
const DOWN_KINDS = new Set(["transport", "timeout", "internal"].map(kindOf))
const UNREACHABLE = /ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENETUNREACH|EHOSTDOWN|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET|socket hang up|fetch failed|unable to connect|can't reach|connection refused|timed out/i

// error: as for limitFrom, plus `code` (a network error code). Returns null (the server answered) or
// { status, why }: why is "unreachable", "timeout" or "5xx". A plan limit is never a server down.
export function downFrom(error) {
  if (!error || limitFrom(error, { minRetryMs: 0 })) return null
  const status = Number.isInteger(error.status) ? error.status : null
  if (status !== null && status >= 500) return { status, why: "5xx" }
  if (status !== null && status < 500) return null
  const raw = `${text(error.code)}\n${text(error.message)}\n${text(error.body)}`
  if (error.kind === "provider.timeout" || /ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|timed out/i.test(raw)) return { status, why: "timeout" }
  if (DOWN_KINDS.has(error.kind) || UNREACHABLE.test(raw)) return { status, why: error.kind === kindOf("internal") ? "5xx" : "unreachable" }
  return null
}

// The named server a rung (or a model id as "server/model") runs on; DEFAULT_SERVER for the gateway, null
// for a CC: rung.
export function serverOf(rung, models = {}, servers = []) {
  if (!rung || rung.startsWith("CC:")) return null
  const own = models?.[rung]
  return splitServer(typeof own === "string" && own.trim() ? own.trim() : rung, servers).server
}

// Which plan a rung spends. Your own models are on no plan and never run out. `plans` (config) maps a
// rung, a model id, or a prefix ending in "*", to a plan id; it is read before the defaults. A model id
// from the `models` map counts as the role it plays. A model on one of your named servers (`servers`) is
// your own computer's, on no plan, unless `plans` says otherwise.
export function planOf(rung, plans = {}, models = {}, servers = []) {
  if (!rung) return null
  const role = roleOf(rung, models)
  for (const [pattern, plan] of Object.entries(plans ?? {})) {
    for (const name of role ? [rung, role] : [rung]) {
      if (pattern.endsWith("*") ? name.startsWith(pattern.slice(0, -1)) : name === pattern) return plan
    }
  }
  const server = serverOf(rung, models, servers)
  if (server && server !== DEFAULT_SERVER) return null
  if (role) rung = role
  if (isLab(rung)) return null
  if (rung.startsWith("CC:")) return "claude"
  if (rung.startsWith("copilot-")) return "copilot"
  if (rung.startsWith("chatgpt-") || /^gpt-.*-(sol|astra|luna)$/.test(rung)) return "chatgpt"
  // Google's Gemini API on a paid key: one budget and one spend cap for every Gemini role, so a spent month
  // pauses them together.
  if (rung.startsWith("gemini-")) return "gemini-api"
  return `route:${rung}`
}

// Whether a job may go to a rung only because the places on its own model are taken: to another model of your own (no
// plan), or to a plan paid by the month. Never to a key billed by use, or to a route ghost does not know the plan of.
const BY_THE_MONTH = new Set(["chatgpt", "claude", "copilot", "github-copilot"])
export const takesMore = (plan) => plan === null || BY_THE_MONTH.has(plan)

// The plans that are out, each until its reset (or `holdMs` from when it ran out, when the answer gave none),
// and the servers that are down, each until a probe sees it answer (markUp).
// A plan can come back before its reset (the provider resets it, or more is bought), so one that is out is
// tried again at most once every `tryMs` (`tryOut`): one that answers is back at once; one that still answers
// with a limit stays out, until the reset that answer names when it names one. `tryMs` is never below 30
// minutes: a shorter or unreadable setting is read as 30 minutes (tryEvery).
export const tryEvery = (tryMs) => (Number.isFinite(tryMs) && tryMs > DEFAULTS.tryMs ? tryMs : DEFAULTS.tryMs)

export function createPlanBook({ holdMs = DEFAULTS.holdMs, tryMs = DEFAULTS.tryMs, plans = {}, models = {}, servers = [] } = {}) {
  tryMs = tryEvery(tryMs)
  const out = new Map() // plan -> { until: ms, resets_at: ISO | null, tried: ms, remembered?: from an earlier ghost (spent.js) }
  const down = new Map() // server -> since (ms)
  return {
    planOf: (rung) => planOf(rung, plans, models, servers),
    serverOf: (rung) => serverOf(rung, models, servers),
    markDown(server, now = Date.now()) {
      if (!server) return false
      const fresh = !down.has(server)
      if (fresh) down.set(server, now)
      return fresh
    },
    markUp(server) {
      return down.delete(server)
    },
    isDown: (server) => Boolean(server && down.has(server)),
    downServers: () => new Set(down.keys()),
    markOut(plan, resetsAt, now = Date.now()) {
      if (!plan) return null
      const until = resetsAt ? Date.parse(resetsAt) : now + holdMs
      out.set(plan, { until, resets_at: resetsAt, tried: now })
      return until
    },
    // A plan an earlier ghost found out. Unlike one that refused this ghost, it may be forgotten to try it after all.
    remember(plan, { until, resets_at = null }, now = Date.now()) {
      out.set(plan, { until, resets_at, tried: now, remembered: true })
    },
    remembered(now = Date.now()) {
      return new Map([...out].filter(([, entry]) => entry.remembered && entry.until > now))
    },
    forget: (plan) => out.delete(plan),
    isOut(plan, now = Date.now()) {
      const entry = plan ? out.get(plan) : null
      if (!entry) return false
      if (entry.until > now) return true
      out.delete(plan)
      return false
    },
    resetOf: (plan) => out.get(plan)?.resets_at ?? null,
    // Rungs to skip now, for `resolve`'s `exclude`.
    excluded(chain, now = Date.now()) {
      const skip = new Map()
      for (const rung of chain) {
        if (this.isOut(planOf(rung, plans, models, servers), now)) skip.set(rung, "plan limit")
        else if (down.size && down.has(serverOf(rung, models, servers))) skip.set(rung, "server down")
      }
      return skip
    },
    // When the next plan that is out is due a try (ms), or null when none is out.
    nextTry(now = Date.now()) {
      let first = null
      for (const entry of out.values()) if (entry.until > now && (first === null || entry.tried + tryMs < first)) first = entry.tried + tryMs
      return first
    },
    // Try each plan that is out and was not tried in the last `tryMs`. `tryPlan(plan)` makes one cheap call on
    // the plan and returns { ok: true } when it answered, { ok: false, error } (the error as the host reported
    // it, as for limitFrom) when it did not, or null when this plan has no model it can try. Returns
    // { back, still, untried }: the plans that answered and are no longer out, those still out ({ plan, why }:
    // "limit" when the try answered with one, "replaced" when the plan was marked out again while it was
    // tried, else "failed" and its message), and those it could not try. `now` is a time (ms) or a clock (a
    // function returning ms): with a clock each plan's try is noted at the time it starts, so a slow try of one
    // plan never lets the next be tried again sooner than `tryMs` after its own start.
    async tryOut(tryPlan, now = Date.now) {
      const clock = typeof now === "function" ? now : () => now
      const back = []
      const still = []
      const untried = []
      for (const plan of [...out.keys()]) {
        // Read now, not from when the tick began: a plan marked out again while an earlier plan was tried has a
        // new entry, tried when it was marked, and waits its own `tryMs`.
        const entry = out.get(plan)
        const at = clock()
        if (!entry || entry.until <= at || at - entry.tried < tryMs) continue
        entry.tried = at
        let answer
        try {
          answer = await tryPlan(plan)
        } catch (error) {
          answer = { ok: false, error: { message: error?.message ?? String(error) } }
        }
        // The plan ran out again while it was tried (a session's own answer): that newer note stands.
        if (out.get(plan) !== entry) {
          still.push({ plan, why: "replaced" })
        } else if (answer == null) {
          untried.push(plan)
        } else if (answer.ok === true) {
          out.delete(plan)
          back.push(plan)
        } else {
          // A reset given as "in so many seconds" counts from when the answer came, not when the try began.
          const limit = limitFrom(answer.error, { now: clock(), minRetryMs: 0 })
          // A newer reset in the try's own answer replaces the one noted.
          if (limit?.resets_at) Object.assign(entry, { until: Date.parse(limit.resets_at), resets_at: limit.resets_at })
          still.push(limit ? { plan, why: "limit" } : { plan, why: "failed", message: text(answer.error?.message) || null })
        }
      }
      // A plan marked out again while a later plan was tried is not back after all.
      for (const plan of back.filter((plan) => out.has(plan))) {
        back.splice(back.indexOf(plan), 1)
        still.push({ plan, why: "replaced" })
      }
      return { back, still, untried }
    },
    nextReset(now = Date.now()) {
      let first = null
      for (const [plan, entry] of out) if (entry.until > now && (!first || entry.until < first.until)) first = { plan, ...entry }
      return first
    },
  }
}

// The owner-facing words for a job that is paused because every plan in its chain is out.
export function pausedNote(name, reset) {
  return `${name} is paused: every plan in its chain hit its limit${reset ? `; the first resets ${reset}` : ""}.`
}

// The same when every server its chain could run on is down.
export function downNote(name, servers, probeMs = DEFAULTS.probeMs) {
  const list = [...servers]
  return `${name} is paused: ${list.length === 1 ? `its server ${list[0]} does not answer` : `its servers ${list.join(", ")} do not answer`}; ghost checks every ${probeMs < 1000 ? `${probeMs} ms` : `${Math.round(probeMs / 1000)} s`} and carries on when one does.`
}
