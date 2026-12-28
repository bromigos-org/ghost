// Every tool a job can reach, by the permission action the adapters write rules for, with three labels:
//
//   readOnly      it changes nothing outside the session (no file, no command with effects, no ticket, no job)
//   destructive   it can change or remove something a person would have to put back (files, a shell command)
//   parallelSafe  it may run at the same time as the job's other calls
//
// This file is data, like registry.js: no host program is imported. A tool without all three labels, or one
// that says it is both read-only and destructive, is refused by validateTools, and the registry test holds
// the list to it. A read-only job (POLICIES, readOnly: true) never gets a tool that is not read-only: the
// adapters deny it (adapters/opencode/lib/permissions.js), and validateRegistry checks that every job's
// policy allows only what its own readOnly says.

export const TOOL_TRAITS = ["readOnly", "destructive", "parallelSafe"]

const reads = { readOnly: true, destructive: false, parallelSafe: true }

export const TOOLS = {
  // Reading the checkout and the session's own notes.
  read: reads,
  glob: reads,
  grep: reads,
  list: reads,
  todowrite: { readOnly: true, destructive: false, parallelSafe: false }, // the session's own list, one writer
  question: { readOnly: true, destructive: false, parallelSafe: false }, // waits for a person
  // The web: reads only, at the same time as anything.
  webfetch: reads,
  websearch: reads,
  // Files: write, edit, patch, multiedit and apply_patch are all the host's `edit` action.
  edit: { readOnly: false, destructive: true, parallelSafe: false },
  // A shell command, any. A search command (SHELL_SEARCH) is read-only; see traitsOf.
  shell: { readOnly: false, destructive: true, parallelSafe: false },
  // Handing work to another job: it changes nothing itself, but starts a job that may.
  delegate: { readOnly: false, destructive: false, parallelSafe: true },
  // The host's own subagent tool, which every job is denied (work goes through delegate).
  subagent: { readOnly: false, destructive: false, parallelSafe: true },
  // The goal's shared task list (packages/tasks): claims live with the session, and every change takes the
  // list's lock, so jobs may use it at once.
  tasks: { readOnly: true, destructive: false, parallelSafe: true },
  // Filing a ticket: an outside record, never two at once (the service dedupes on one request at a time).
  ticket: { readOnly: false, destructive: false, parallelSafe: false },
  // A command left running that wakes the session with what it prints (adapters/opencode/lib/monitor.js):
  // a shell command, so only for a job whose shell runs commands.
  monitor: { readOnly: false, destructive: true, parallelSafe: true },
}

// Shell commands that only read: what a job with `shell: "search"` may run.
export const SHELL_SEARCH = ["rg *", "grep *", "git grep *", "git log*", "git show *", "git diff*", "git status*", "ls*", "find *", "cat *", "head *", "tail *", "wc *"]
// And what a job that reads our own records may run too (`records: true`): GitHub's runs, pull requests, issues and
// releases, read with the person's own gh. Each only reads.
export const SHELL_RECORDS = ["gh run list*", "gh run view*", "gh workflow list*", "gh workflow view*", "gh pr list*", "gh pr view*", "gh pr checks*", "gh pr diff*", "gh issue list*", "gh issue view*", "gh release list*", "gh release view*"]
const SEARCH_TRAITS = { readOnly: true, destructive: false, parallelSafe: true }

// A host's tool name on the action its rules use (OpenCode's write, patch, ... are all `edit`; bash is `shell`).
const ALIASES = { write: "edit", patch: "edit", multiedit: "edit", apply_patch: "edit", bash: "shell" }
export const actionOf = (tool) => ALIASES[tool] ?? tool

function matches(glob, line) {
  return glob.endsWith("*") ? line.startsWith(glob.slice(0, -1)) : line === glob
}

// The labels of one call: the tool (a host name or an action) and, for the shell, its command. A tool the
// list does not know gets null: callers treat it as neither read-only nor parallel-safe.
export function traitsOf(tool, command) {
  const action = actionOf(tool)
  if (action === "shell" && command !== undefined) {
    const line = String(command).trim().replace(/\s+/g, " ")
    // A command with a pipe, a redirect, a chain or a substitution is not a plain search.
    if (!/[|;&<>`$]/.test(line) && [...SHELL_SEARCH, ...SHELL_RECORDS].some((glob) => matches(glob, line))) return SEARCH_TRAITS
  }
  return TOOLS[action] ?? null
}

// Problems with a tool list ([] when sound): every tool carries all three labels as true or false, and
// nothing is read-only and destructive at once.
export function validateTools(tools = TOOLS) {
  const problems = []
  for (const [name, traits] of Object.entries(tools)) {
    if (!traits || typeof traits !== "object") {
      problems.push(`${name}: no labels`)
      continue
    }
    for (const trait of TOOL_TRAITS) if (typeof traits[trait] !== "boolean") problems.push(`${name}: ${trait} is not true or false`)
    for (const key of Object.keys(traits)) if (!TOOL_TRAITS.includes(key)) problems.push(`${name}: unknown label ${key}`)
    if (traits.readOnly === true && traits.destructive === true) problems.push(`${name}: read-only and destructive at once`)
  }
  return problems
}

// The actions a policy ({ files, shell, web, delegate, tickets }, registry.js POLICIES) lets a job use at all,
// before any command-level allow for the shell.
export function actionsFor(policy, tools = TOOLS) {
  return Object.keys(tools).filter((action) => {
    if (action === "edit") return policy.files !== "none"
    if (action === "shell" || action === "monitor") return policy.shell === "run" || policy.shell === "full"
    if (action === "webfetch" || action === "websearch") return policy.web
    if (action === "delegate") return policy.delegate
    if (action === "ticket") return policy.tickets
    if (action === "subagent") return false
    return true
  })
}

// Calls in the order the model made them, as groups that may run at once: a run of parallel-safe calls is
// one group, and every other call is a group of its own, so it waits for what came before it and holds back
// what comes after. Each call is { tool, command? }; an unknown tool runs alone.
export function batches(calls) {
  const out = []
  for (const call of calls) {
    const safe = traitsOf(call.tool, call.command)?.parallelSafe === true
    const last = out.at(-1)
    if (safe && last?.safe) last.calls.push(call)
    else out.push({ safe, calls: [call] })
  }
  return out.map((group) => group.calls)
}

// MCP tools. OpenCode names each one <server>_<tool>, with anything but letters, digits, _ and - made _
// (tool/runtime.ts effectiveName), and that name is also its permission action.
const mcpPart = (text) => String(text).replace(/[^a-zA-Z0-9_-]/g, "_")
export const mcpAction = (server, tool) => `${mcpPart(server)}_${mcpPart(tool)}`
export const mcpServerActions = (server) => `${mcpPart(server)}_*`

// An MCP tool's labels. Its annotations are hints from the server, untrusted unless you trust the server
// (MCP 2026-07-28, tools): so a tool counts as read-only only when you listed it as read-only for that server
// in ghost.json (by hand, or `ghost mcp trust`, which reads the annotations once and keeps what you accepted).
// Every other MCP tool is labelled the worst way: not read-only, destructive, not parallel-safe.
export const MCP_READ_ONLY = { readOnly: true, destructive: false, parallelSafe: true }
export const MCP_UNTRUSTED = { readOnly: false, destructive: true, parallelSafe: false }
export function mcpTraits(tool, readOnlyTools = []) {
  return readOnlyTools.includes(tool) ? MCP_READ_ONLY : MCP_UNTRUSTED
}

// What a server's own annotations say, for `ghost mcp trust`: read-only is readOnlyHint true and
// destructiveHint not true. Missing annotations mean the spec's defaults: not read-only, destructive.
export function readOnlyByAnnotations(tools) {
  const readOnly = []
  const other = []
  for (const tool of tools ?? []) {
    const hints = tool?.annotations ?? {}
    if (typeof tool?.name !== "string") continue
    if (hints.readOnlyHint === true && hints.destructiveHint !== true) readOnly.push(tool.name)
    else other.push({ name: tool.name, why: hints.readOnlyHint === true ? "read-only but also marked destructive" : hints.destructiveHint === false ? "writes (not destructive)" : "not marked read-only" })
  }
  return { readOnly, other }
}
