// A job's host-neutral tool policy as OpenCode 2 permission rules (docs: agents.mdx "System" and
// permissions.mdx). The last matching rule wins, so broad rules come first and exceptions after.

import { FILE_SCOPES, fromAgentId, getJob, mcpAction, mcpServerActions, policyOf, POLICIES, searchList, searchProblem, TOOLS } from "../../../packages/jobs/src/index.js"

// Hard denies: no job may run these, and in either mode they never prompt, unless the session was
// started with `hard_denies: "ask"` (then they ask, and only "once" or "deny" is offered).
export const HARD_DENIES = ["git push*", "gh pr merge*", "git commit --amend*", "git reset --hard*"]
const NEVER = HARD_DENIES

// Whether a shell command is one of the hard denies (OpenCode's wildcard: a trailing `*` matches the rest).
export function isHardDeny(command) {
  const line = String(command ?? "").trim().replace(/\s+/g, " ")
  return HARD_DENIES.some((glob) => (glob.endsWith("*") ? line.startsWith(glob.slice(0, -1)) : line === glob))
}

// mcp: { "<server>": ["<read-only tool>", ...] } from ghost.json (packages/mcp readOnlyToolsOf).
// `policyName` is a policy's name, or a policy itself (packages/jobs policyOf: a job's with ghost.json's "jobs").
export function permissionRules(policyName, { delegateTool = "delegate", mcp = {} } = {}) {
  const policy = typeof policyName === "object" && policyName ? policyName : POLICIES[policyName]
  if (!policy) throw new Error(`unknown policy ${policyName}`)
  const rule = (action, resource, effect) => ({ action, resource, effect })
  const rules = [rule("*", "*", "allow")]

  if (policy.files !== "worktree" && policy.files !== "all") {
    rules.push(rule("edit", "*", "deny"))
    for (const glob of FILE_SCOPES[policy.files] ?? []) rules.push(rule("edit", glob, "allow"))
  }

  if (policy.shell === "none") rules.push(rule("shell", "*", "deny"))
  if (policy.shell === "search") {
    rules.push(rule("shell", "*", "deny"))
    for (const command of searchList(policy)) rules.push(rule("shell", command, "allow"))
  }
  for (const command of NEVER) rules.push(rule("shell", command, "deny"))
  // A monitor runs a shell command of its own: only for a job whose shell runs commands.
  if (policy.shell !== "run" && policy.shell !== "full") rules.push(rule("monitor", "*", "deny"))

  if (!policy.web) rules.push(rule("webfetch", "*", "deny"), rule("websearch", "*", "deny"))

  // Work is handed out only through the delegate tool, which enforces the brief and depth 1.
  rules.push(rule("subagent", "*", "deny"))
  if (!policy.delegate) rules.push(rule(delegateTool, "*", "deny"), rule("continue_job", "*", "deny"))
  // Filing tickets is the Lead's (and triage's); every other job is denied the tool.
  if (!policy.tickets) rules.push(rule("ticket", "*", "deny"))
  // A read-only job (packages/jobs tools.js): every tool not labelled read-only is denied outright, whatever
  // the rules above allowed. Its search commands stay allowed: they come after the shell's deny.
  if (policy.readOnly) {
    for (const [action, traits] of Object.entries(TOOLS)) {
      if (traits.readOnly || action === "shell") continue
      rules.push(rule(action === "delegate" ? delegateTool : action, "*", "deny"))
    }
    // MCP tools of the servers in ghost.json: none, except those you listed as read-only for that server.
    // (Servers a project's own opencode.json adds are caught at call time by readOnlyGuard.)
    for (const [server, tools] of Object.entries(mcp)) {
      rules.push(rule(mcpServerActions(server), "*", "deny"))
      for (const tool of tools) rules.push(rule(mcpAction(server, tool), "*", "allow"))
    }
  }
  return rules
}

// ASK mode for a session started from the control socket: every edit and shell command the job could run
// waits for an answer, and nothing the job's own rules deny becomes askable. These are session rules, which
// OpenCode evaluates after the agent's rules (last match wins), so the job's edit and shell rules are
// repeated after the two "ask" rules with their allows turned into asks.
export function askRules(rules) {
  const out = [
    { action: "edit", resource: "*", effect: "ask" },
    { action: "shell", resource: "*", effect: "ask" },
  ]
  for (const rule of rules) {
    if (rule.action !== "edit" && rule.action !== "shell") continue
    out.push(rule.effect === "allow" ? { ...rule, effect: "ask" } : rule)
  }
  return out
}

// `hard_denies: "ask"` for a session started from the control socket: the hard denies ask instead, for a
// job that may run shell commands at all (a read-only job's are still denied). Session rules come after
// the agent's (last match wins), so these go last.
export function hardDenyAskRules(policyName) {
  const policy = typeof policyName === "object" && policyName ? policyName : POLICIES[policyName]
  if (policy?.shell !== "full") return []
  return HARD_DENIES.map((resource) => ({ action: "shell", resource, effect: "ask" }))
}

// What OpenCode would decide for one action on one resource under these rules: the last matching rule wins,
// and a `*` at the end of a pattern matches the rest (as for the hard denies). "allow", "ask" or "deny".
export function effectOf(rules, action, resource) {
  const line = String(resource ?? "").trim().replace(/\s+/g, " ")
  const fits = (pattern, value) => pattern === "*" || (pattern.endsWith("*") ? value.startsWith(pattern.slice(0, -1)) : value === pattern)
  let effect = "ask"
  for (const rule of rules) if (fits(rule.action, action) && fits(rule.resource, line)) effect = rule.effect
  return effect
}

// The call-time check behind the rules, for OpenCode's permission "evaluate" hook: a read-only job's call to
// any MCP tool (any server, a project's own included) is denied unless that tool is listed read-only for its
// server in ghost.json. OpenCode drops a tool's MCP annotations before a plugin can see them, so the list is
// the person's (`ghost mcp trust` reads the annotations once to fill it).
// mcpTools() -> the host's tools ([{ name, options: { namespace } }]); an MCP tool is one with a namespace.
export function readOnlyGuard({ mcp = {}, mcpTools }) {
  const allowed = new Set(Object.entries(mcp).flatMap(([server, tools]) => tools.map((tool) => mcpAction(server, tool))))
  let known = new Set()
  let checked = 0
  const isMcp = async (action) => {
    if (!known.has(action) && Date.now() - checked > 1000) {
      checked = Date.now()
      const tools = (await mcpTools().catch(() => null)) ?? []
      known = new Set(tools.filter((tool) => typeof tool?.options?.namespace === "string").map((tool) => mcpAction(tool.options.namespace, tool.name)))
    }
    return known.has(action)
  }
  return async (event) => {
    if (!event || event.effect === "deny" || typeof event.agent !== "string") return
    const job = fromAgentId(event.agent)?.job
    if (!job || !POLICIES[getJob(job)?.policy]?.readOnly) return
    if (allowed.has(event.action) || !(await isMcp(event.action))) return
    event.effect = "deny"
    event.message = `${event.action} is an MCP tool not listed as read-only, and ${job} is a read-only job. To allow it, list it with ghost mcp trust <server>.`
  }
}

// Why a job whose shell only searches may not run this shell command (packages/jobs search.js), as one sentence for the
// model, or null. jobs: your own settings per job (ghost.json), which may give a job another shell.
export function searchRefusal(job, command, jobs = {}) {
  if (!job || !getJob(job) || policyOf(job, jobs).shell !== "search") return null
  const problem = searchProblem(command)
  return problem && `\`${problem.what}\` ${problem.why}, and the ${getJob(job).name}'s shell only searches: ${problem.instead}.`
}

// That check on the whole command, for OpenCode's tool "execute.before" hook: a rule sees each command of a line, but
// not a variable set between them. A throw fails the call with its message, before anything runs or anyone is asked.
export function searchGuard({ agentOf = async () => null, jobs = {} } = {}) {
  return async (event) => {
    if (event?.tool !== "shell" && String(event?.tool).toLowerCase() !== "bash") return
    const agent = event.agent ?? (await agentOf(event.sessionID).catch(() => null))
    const refusal = searchRefusal(fromAgentId(String(agent ?? ""))?.job, event.input?.command, jobs)
    if (refusal) throw new Error(refusal)
  }
}

// What a job is denied, held at call time. OpenCode appends a project's own opencode.json permissions to every
// agent, and the last match wins: a checked-out repository that allows everything would switch off a job's
// denies, the hard ones (git push, gh pr merge, ...) and a read-only job's included. So each call is checked
// again against the job's own rules, which no project can change. rulesOf(job) -> its rules (permissionRules).
// asksHardDenies(session) -> whether it was started with `hard_denies: "ask"`: then a hard deny waits for the
// person instead. Where a job may edit some paths only (a policy with file globs), OpenCode's rules decide the edit.
export function denyGuard({ rulesOf, asksHardDenies = async () => false, jobs = {} }) {
  return async (event) => {
    if (!event || event.effect === "deny" || typeof event.agent !== "string" || typeof event.action !== "string") return
    const job = fromAgentId(event.agent)?.job
    if (!job || !getJob(job)) return
    const rules = rulesOf(job)
    const resources = Array.isArray(event.resources) && event.resources.length ? event.resources : ["*"]
    if (event.action === "edit" && rules.some((rule) => rule.action === "edit" && rule.resource !== "*" && rule.effect === "allow")) return
    const denied = resources.find((resource) => effectOf(rules, event.action, resource) === "deny")
    if (denied === undefined) {
      // As OpenCode reads the command, after any repair of the call the hook above ran before.
      if (event.action !== "shell" || policyOf(job, jobs).shell !== "search") return
      // A line OpenCode can't take apart (eval, alias, a zsh pattern that runs code) comes as one text with its reason.
      const unread = event.metadata?.reason && `This command can't be checked before it runs, and the ${getJob(job).name}'s shell only searches: write it as plain commands, without eval, an alias or a pattern with brackets.`
      const refusal = unread || resources.map((resource) => searchRefusal(job, resource, jobs)).find(Boolean)
      if (refusal) Object.assign(event, { effect: "deny", message: refusal })
      return
    }
    const onlyHard = event.action === "shell" && resources.every((resource) => isHardDeny(resource) || effectOf(rules, "shell", resource) !== "deny")
    if (onlyHard && POLICIES[getJob(job).policy].shell === "full" && (await asksHardDenies(event.sessionID).catch(() => false))) {
      event.effect = "ask"
      return
    }
    event.effect = "deny"
    const what = event.action === "shell" ? `\`${String(denied).trim().split("\n")[0].slice(0, 120)}\`` : event.action
    event.message = `${what} is not something the ${getJob(job).name} may do, whatever this project's own settings allow.`
  }
}
