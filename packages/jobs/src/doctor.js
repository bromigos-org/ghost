// `doctor --models`: every role with its server and model and whether that server answers now, then every
// job (and Builder lane) with the model it would run on right now.

import { MARKS } from "../../brand/src/index.js"
import { displayName, ROLES } from "./registry.js"
import { DEFAULT_SERVER, parseRung, qualify, resolveAll, served } from "./routing.js"

// gateway: { checked: boolean, models: string[] | null, error?: string, url? }
// servers: the named servers (ghost.json "servers"), { <name>: { url, checked, models | null, error? } };
//          none means the gateway is the only server, as before
// claude: packages/claude claudeStatus(), when ghost.json connects your Claude Code
// models: the config's role -> model id map; chains: the config's own chains
export function doctorModels({ gateway = { checked: false, models: null }, servers = null, engines = new Set(), claude = null, models = {}, chains = {} } = {}) {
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
  const rows = resolveAll({ available, engines, models, chains, servers: names, ...(down ? { down } : {}) })
  const stateOf = (server) => (server === DEFAULT_SERVER ? gateway : servers?.[server])
  const upOf = (server) => {
    const state = stateOf(server)
    return state?.checked ? Boolean(state.models) : null
  }
  const roleNames = [...ROLES, ...Object.keys(models ?? {}).filter((role) => !ROLES.includes(role))]
  const roles = roleNames.map((role) => {
    const { server, model } = parseRung(role, models, names)
    const state = stateOf(server)
    return { role, server, model, up: upOf(server), served: state?.models ? served(model, new Set(state.models)) : null }
  })
  const serverRows = [
    { name: DEFAULT_SERVER, url: gateway.url ?? null, checked: Boolean(gateway.checked), up: upOf(DEFAULT_SERVER), models: gateway.models?.length ?? null, error: gateway.error ?? null },
    ...names.map((name) => ({ name, ...(servers[name]?.account ? { account: true } : {}), url: servers[name]?.url ?? null, checked: Boolean(servers[name]?.checked), up: upOf(name), models: servers[name]?.models?.length ?? null, error: servers[name]?.error ?? null })),
  ]
  return { gateway, servers: serverRows, engines: [...engines], claude, models, roles, rows, unavailable: rows.filter((row) => row.unavailable).map((row) => row.address) }
}

const count = (n, one, many) => `${n} ${n === 1 ? one : many}`

function table(header, body) {
  const widths = header.map((_, i) => Math.max(header[i].length, ...body.map((cells) => cells[i].length)))
  return [header, ...body].map((cells) => cells.map((cell, i) => (i === cells.length - 1 ? cell : cell.padEnd(widths[i]))).join("  "))
}

// `unicode`: the marks themselves, else their ASCII stand-ins.
export function formatDoctor(report, { unicode = true } = {}) {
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
  out.push("")
  const noGateway = named.length && !g.checked && !g.url
  const up = (role) =>
    role.up === null ? (noGateway && role.server === DEFAULT_SERVER ? "no gateway set" : "not checked") : !role.up ? "no" : role.served === false ? "yes, but it does not list this model" : "yes"
  const roles = (report.roles ?? []).filter((role) => role.server !== null)
  if (roles.length) {
    out.push(...table(["ROLE", "SERVER", "MODEL", "UP NOW"], roles.map((role) => [role.role, role.server, role.model, up(role)])))
    out.push("")
  }
  // Each job by its call (@builder:quick) and by who it is: its mark and "Builder · Max · quick".
  const mark = (job) => (unicode ? MARKS[job]?.glyph : MARKS[job]?.ascii) ?? "."
  const body = report.rows.map((row) => [
    row.address,
    `${mark(row.job)} ${displayName(row.job, row.lane)}`,
    row.unavailable ? "unavailable" : qualify(row.server, row.model),
    row.unavailable ? "-" : row.engine === "gateway" ? (row.server ?? DEFAULT_SERVER) : row.engine,
    row.strict ? "yes" : "",
    row.chain.map((rung) => (report.models?.[rung] ? `${rung} (${report.models[rung]})` : rung)).join(" > ") + (row.firstPass ? `  (first pass: ${row.firstPass.model}, ${row.firstPass.may} only)` : ""),
  ])
  out.push(...table(["JOB", "CREW", "LIVE MODEL", "VIA", "STRICT", "CHAIN"], body))
  if (report.unavailable.length) out.push("", `unavailable now: ${report.unavailable.join(", ")}`)
  return out.join("\n")
}
