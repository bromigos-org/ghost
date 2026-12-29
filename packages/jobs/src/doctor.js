// `doctor --models`: every role with its server and model and whether that server answers now, then every
// job (and Builder lane) with the model it would run on right now.

import { MARKS, TONE_ROLES } from "../../brand/src/index.js"
import { displayName, getJob, JOBS, POLICIES, ROLES } from "./registry.js"
import { planOf } from "./plans.js"
import { chainOf, companyName, companyOf, DEFAULT_SERVER, parseRung, pickId, qualify, resolve, resolveAll, served } from "./routing.js"
import { spentRungs } from "./spent.js"

// gateway: { checked: boolean, models: string[] | null, error?: string, url? }
// servers: the named servers (ghost.json "servers"), { <name>: { url, checked, models | null, error? } };
//          none means the gateway is the only server, as before
// claude: packages/claude claudeStatus(), when ghost.json connects your Claude Code
// spent: the plans that ran out (readSpent), which jobs are not started on; plans: the config's own rung -> plan map
// models: the config's role -> model id map; chains: the config's own chains
export function doctorModels({ gateway = { checked: false, models: null }, servers = null, engines = new Set(), claude = null, models = {}, chains = {}, plans = {}, spent = null } = {}) {
  const names = Object.keys(servers ?? {}).filter((name) => name !== DEFAULT_SERVER)
  let available = gateway.checked && gateway.models ? new Set(gateway.models) : null
  let down = null
  // Nothing was asked (ghost doctor --models without --check): every route is taken to answer.
  const asked = gateway.checked || names.some((name) => servers[name]?.checked && !servers[name]?.account)
  if (names.length && asked) {
    // With several servers, one that does not answer is skipped, so the doctor shows where each job runs
    // while it is off.
    available = new Set(gateway.models ?? [])
    down = new Set(gateway.checked && !gateway.models ? [DEFAULT_SERVER] : [])
    for (const name of names) {
      const state = servers[name]
      if (state?.models) for (const id of state.models) available.add(qualify(name, id))
      else down.add(name)
    }
  }
  const options = { available, engines, models, chains, servers: names, ...(down ? { down } : {}), spent: spentRungs(spent, { plans, models, servers: names }) }
  const rows = resolveAll(options)
  const stateOf = (server) => (server === DEFAULT_SERVER ? gateway : servers?.[server])
  const upOf = (server) => {
    const state = stateOf(server)
    return state?.checked ? Boolean(state.models) : null
  }
  const roleNames = [...ROLES, ...Object.keys(models ?? {}).filter((role) => !ROLES.includes(role))]
  const roles = roleNames.map((role) => {
    const { server, model } = parseRung(role, models, names)
    const state = stateOf(server)
    const out = spent?.get(planOf(role, plans, models, names))
    return { role, server, model, up: upOf(server), served: state?.models ? served(model, new Set(state.models)) : null, ...(out ? { spent: { resets_at: out.resets_at } } : {}) }
  })
  const serverRows = [
    { name: DEFAULT_SERVER, url: gateway.url ?? null, checked: Boolean(gateway.checked), up: upOf(DEFAULT_SERVER), models: gateway.models?.length ?? null, error: gateway.error ?? null },
    ...names.map((name) => ({ name, ...(servers[name]?.account ? { account: true } : {}), url: servers[name]?.url ?? null, checked: Boolean(servers[name]?.checked), up: upOf(name), models: servers[name]?.models?.length ?? null, error: servers[name]?.error ?? null })),
  ]
  return { gateway, reviews: reviewsOf(options, (rung) => spent?.get(planOf(rung, plans, models, names))?.resets_at ?? null), servers: serverRows, engines: [...engines], claude, models, roles, rows, unavailable: rows.filter((row) => row.unavailable).map((row) => row.address) }
}

// Who reviews what each company's models write now: every model a job that writes code may run on, by its company, and
// what the reviewers would run on for it: [{ company, name, models, reviewer, risk, why }] (null: nobody; `why`: per rung).
function reviewsOf({ spent, ...options }, resetOf) {
  const now = { ...options, exclude: spent } // out of its plan: nothing runs on it now, no reviewer either
  const writers = new Map()
  for (const { id, lanes, policy } of JOBS) {
    if (POLICIES[policy].files !== "worktree") continue
    for (const lane of lanes ? Object.keys(lanes) : [undefined])
      for (const rung of chainOf(id, { lane, chains: options.chains })) {
        const pick = resolve(id, { ...now, lane, chains: { [lane ? `${id}:${lane}` : id]: [rung] } })
        if (pick.unavailable) continue
        const company = companyOf(rung, options.models)
        if (!writers.has(company)) writers.set(company, new Set())
        writers.get(company).add(pickId(pick))
      }
  }
  return [...writers].map(([company, models]) => {
    const [writer] = models
    const [reviewer, risk] = ["reviewer", "risk-reviewer"].map((job) => resolve(job, { ...now, writer }))
    const id = (pick) => (pick.unavailable ? null : pickId(pick))
    return { company, name: companyName(company), models: [...models], reviewer: id(reviewer), risk: id(risk), why: [...reviewer.skipped, ...risk.skipped].filter(({ rung }, at, all) => companyOf(rung, options.models) !== company && all.findIndex((one) => one.rung === rung) === at).map(({ rung, why }) => ({ rung, why, ...(why === "plan limit" && resetOf(rung) ? { resets_at: resetOf(rung) } : {}) })) }
  })
}

const clock = (iso) => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
const count = (n, one, many) => `${n} ${n === 1 ? one : many}`

// `text` on lines no wider than `columns`, broken only between words; the lines after the first start after
// `indent` spaces. With colour codes in it, or no width, as it is.
export function fit(text, columns, indent = 0) {
  if (!columns || text.length <= columns || text.includes("\x1b")) return text
  const lines = []
  let current = ""
  for (const word of text.split(/(?<= )/)) {
    if (current && (current + word).trimEnd().length > (lines.length ? columns - indent : columns)) {
      lines.push(current.trimEnd())
      current = word.trimStart()
    } else current += word
  }
  lines.push(current.trimEnd())
  return lines.map((line, at) => (at ? " ".repeat(indent) + line : line)).join("\n")
}

function table(header, body) {
  const widths = header.map((_, i) => Math.max(header[i].length, ...body.map((cells) => cells[i].length)))
  return [header, ...body].map((cells) => cells.map((cell, i) => (i === cells.length - 1 ? cell : cell.padEnd(widths[i]))).join("  "))
}

// `unicode`: the marks themselves, else their ASCII stand-ins. `paint`: brand painter() for colour, none by default.
// `columns`: the terminal's width, which the table fits; none for the whole table.
export function formatDoctor(report, { unicode = true, paint = (_role, text) => text, columns = null } = {}) {
  const out = []
  const g = report.gateway
  const named = (report.servers ?? []).filter((server) => server.name !== DEFAULT_SERVER)
  out.push(
    g.checked
      ? g.error
        ? named.length
          ? `gateway: not reachable (${g.error}); its roles are skipped until it answers`
          : `gateway: not reachable (${g.error}); live picks below assume every route answers`
        : `gateway: ${g.models.length} ${g.models.length === 1 ? "model answers" : "models answer"}`
      : g.url
        ? `gateway: ${g.url}, not checked`
        : named.length
        ? "gateway: not set (only roles on a named server can run)"
        : "gateway: not checked (set the gateway URL and key to check live routes)",
  )
  for (const server of named) {
    if (server.account) {
      out.push(`account ${server.name}: connected, ${count(server.models, "model", "models")} in use (ghost setup accounts)`)
      continue
    }
    if (!server.checked) {
      out.push(`server ${server.name}: ${server.url}, not checked`)
      continue
    }
    out.push(
      server.up
        ? `server ${server.name}: up, ${count(server.models, "model", "models")} (${server.url})`
        : `server ${server.name}: down (${server.error ?? "no answer"} at ${server.url}); its roles are skipped until it answers`,
    )
  }
  const { claude } = report
  if (claude?.checked === false) out.push("Claude Code: not checked; the CC: rungs are taken to run on it")
  else if (claude) out.push(claude.ready ? `Claude Code: ${claude.version}, signed in; the CC: rungs run on it` : `Claude Code: off (${claude.why}); the CC: rungs are skipped`)
  else out.push(`child engines: ${report.engines.length ? report.engines.join(", ") : "none on this host (CC: rungs are skipped)"}`)
  // With more than one sign-in: each in the order the CC: rungs take them, and why one is left out.
  if (claude?.accounts) {
    const signed = claude.accounts.filter((one) => one.ready)
    out.push(`  Claude sign-ins: ${signed.length} of ${claude.accounts.length}, used in this order: ${signed.map((one) => one.folder ?? "your usual one").join(", ") || "none"}`)
    for (const one of claude.accounts.filter((one) => !one.ready)) out.push(`  left out: ${one.folder ?? "your usual one"} (${one.why})`)
  }
  out.push("")
  const noGateway = named.length && !g.checked && !g.url
  const up = (role) =>
    role.spent ? `plan spent${role.spent.resets_at ? `, resets ${clock(role.spent.resets_at)}` : ""}` : role.up === null ? (noGateway && role.server === DEFAULT_SERVER ? "no gateway set" : "not checked") : !role.up ? "no" : role.served === false ? "yes, but it does not list this model" : "yes"
  const roles = (report.roles ?? []).filter((role) => role.server !== null)
  if (roles.length) {
    const lines = table(["ROLE", "SERVER", "MODEL", "UP NOW"], roles.map((role) => [role.role, role.server, role.model, up(role)]))
    const last = lines[0].indexOf("UP NOW")
    out.push(...lines.map((text) => fit(text, columns, last)))
    out.push("")
  }
  // Each job by who it is first (its mark and "Builder · Max · quick"), and last by its call (@builder:quick), which
  // is what you type. The table fits `columns`: chains are cut to their first two rungs and "+N" when it would not,
  // and a first-pass note goes on a line of its own; no word is broken.
  const mark = (job) => {
    const found = MARKS[job]
    const glyph = (unicode ? found?.glyph : found?.ascii) ?? "."
    return paint(TONE_ROLES[found?.tone] ?? "code", glyph)
  }
  const rung = (name) => (report.models?.[name] ? `${name} (${report.models[name]})` : name)
  const rows = report.rows.map((row) => ({
    row,
    cells: [
      `${unicode ? MARKS[row.job]?.glyph ?? "." : MARKS[row.job]?.ascii ?? "."} ${displayName(row.job, row.lane)}`,
      row.unavailable ? "unavailable" : qualify(row.server, row.model),
      row.unavailable ? "-" : row.engine === "gateway" ? (row.server ?? DEFAULT_SERVER) : row.engine,
      row.strict ? "yes" : "",
      row.chain.map(rung).join(" > "),
      row.address,
    ],
  }))
  let header = ["CREW", "LIVE MODEL", "VIA", "STRICT", "CHAIN", "CALL"]
  const widthOf = (bodies) => header.map((name, at) => Math.max(name.length, ...bodies.map((cells) => cells[at].length)))
  const total = () => widthOf(rows.map(({ cells }) => cells)).reduce((sum, width) => sum + width, 0) + 2 * (header.length - 1)
  const chains = (keep) => {
    for (const { row, cells } of rows) cells[4] = row.chain.length > keep ? `${row.chain.slice(0, keep).map(rung).join(" > ")} +${row.chain.length - keep}` : row.chain.map(rung).join(" > ")
  }
  const drop = (name) => {
    const at = header.indexOf(name)
    header = header.filter((_, i) => i !== at)
    for (const { cells } of rows) cells.splice(at, 1)
  }
  // Narrower, a step at a time: shorter chains, then without the call, then without STRICT.
  for (const step of [() => chains(2), () => chains(1), () => drop("CALL"), () => drop("STRICT")]) if (columns && total() > columns) step()
  const widths = widthOf(rows.map(({ cells }) => cells))
  const line = (cells, first = (text) => text) => cells.map((cell, at) => (at === 0 ? first(cell) : cell) + (at === cells.length - 1 ? "" : " ".repeat(widths[at] - cell.length))).join("  ")
  out.push(fit(line(header), columns))
  for (const { row, cells } of rows) {
    out.push(fit(line(cells, (cell) => `${mark(row.job)}${cell.slice(1)}`), columns))
    if (row.firstPass) out.push(paint("muted", fit(`  first pass: ${row.firstPass.model}, ${row.firstPass.may} only`, columns, 4)))
  }
  // Nobody reviews their own company's work.
  if (report.reviews?.length) {
    out.push("")
    for (const one of report.reviews) {
      const { name } = getJob("reviewer")
      const missing = [one.reviewer ? null : name, one.risk ? null : getJob("risk-reviewer").name].filter(Boolean)
      if (one.reviewer) out.push(fit(`what ${one.name} writes is reviewed by ${one.reviewer}${one.risk && one.risk !== one.reviewer ? `, and by ${one.risk} too when it is risky` : ""}`, columns, 2))
      if (missing.length) out.push(fit(`NO ${missing.join(" and no ").toUpperCase()} for what ${one.name} writes${missing.length > 1 ? "" : one.reviewer ? " when it is risky" : ""}: no model of another company can run now (${one.why.map(({ rung, why, resets_at }) => `${rung}: ${why}${resets_at ? ` until ${clock(resets_at)}` : ""}`).join("; ") || "their chains name none"})`, columns, 2))
    }
  }
  if (report.unavailable.length) out.push("", fit(`unavailable now: ${report.unavailable.join(", ")}`, columns, 2))
  return out.join("\n")
}
