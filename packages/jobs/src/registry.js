// The ghost jobs: what each one does, who may play it, which models it runs on and what it may touch.
//
// This file is data. It imports nothing from any host program, so the fleet engine, the OpenCode
// adapter and any later adapter read the same list. Written from our own reports ("Own coding harness
// strategy", "Local first routing and bursting"); the first rung of each chain follows the local-first
// jobs table, the rest follows the strategy's chains.
//
// A rung is a role name ("chatgpt-main", "local"), or "CC:<model>" for a job that runs as a child of the
// unmodified Claude Code program on a Claude plan sign-in (never through the gateway). A role names what a
// model is for, never a model or route of anyone's own: the `models` map in the plugin config says which of
// your models plays each role (`{ "local": "qwen3:8b", "chatgpt-main": "chatgpt-main" }`). A role with no
// entry is asked for by its own name, so a gateway that serves the role names needs no map.
//
// The roles: local, local-coder (your own models, on no plan); chatgpt-main, chatgpt-previous, chatgpt-deep,
// chatgpt-small (a ChatGPT plan); copilot-gpt-main, copilot-gpt-deep, copilot-gpt-small, copilot-claude-main,
// copilot-claude-deep, copilot-claude-alt, copilot-claude-small, copilot-gemini (a Copilot plan); gemini-deep,
// gemini-main, gemini-long, gemini-small (Google's Gemini API on a paid key, billed per token).
//
// The Gemini API roles come after the plans in every chain: a plan is paid whether or not it is used, the
// API by the token. Gemini reviews and never writes, so it is a third family for reviews: gemini-deep (the
// strongest, for plan and risk reviews), gemini-main (reviews and the design judge; it reads pictures),
// gemini-long (a 1M-token context, for the Researcher on large inputs) and gemini-small (fast, cheap
// background jobs after your own models and the plans).
//
// `strict`: at the end of its chain the job reports "unavailable" instead of dropping to a weaker family
// or to the lab model. `firstPass`: a lab pass that may only reject or pre-sort; it never decides alone.

import { actionsFor, TOOLS, validateTools } from "./tools.js"

// Your own models: short structured answers, and coding with thinking on.
export const LAB_CODING = "local-coder"
export const LAB_SHORT = "local"

export const ROLES = [
  LAB_SHORT,
  LAB_CODING,
  "chatgpt-main",
  "chatgpt-previous",
  "chatgpt-deep",
  "chatgpt-small",
  "copilot-gpt-main",
  "copilot-gpt-deep",
  "copilot-gpt-small",
  "copilot-claude-main",
  "copilot-claude-deep",
  "copilot-claude-alt",
  "copilot-claude-small",
  "copilot-gemini",
  "gemini-deep",
  "gemini-main",
  "gemini-long",
  "gemini-small",
]

// Tool policies, in host-neutral words. Adapters translate them into their host's permission rules.
//   files:  none | plans | notes | docs | changelog | worktree | all
//   shell:  none | search | run | full
//   web:    whether web search and fetch are allowed
//   delegate: whether the job may hand work to other jobs (only the Lead; children are depth 1)
//   tickets: whether it may file or label tickets
//   readOnly: a read-only job: every tool it can reach is read-only (tools.js); checked by validateRegistry
export const POLICIES = {
  lead: { files: "none", shell: "search", web: true, delegate: true, tickets: true, readOnly: false },
  readOnly: { files: "none", shell: "search", web: false, delegate: false, tickets: false, readOnly: true },
  // Also reads what ran elsewhere: GitHub's runs, pull requests and issues, with gh's own read commands.
  readOnlyRecords: { files: "none", shell: "search", records: true, web: false, delegate: false, tickets: false, readOnly: true },
  readOnlyWeb: { files: "none", shell: "search", web: true, delegate: false, tickets: false, readOnly: true },
  // Writes no file, but runs commands (tests, builds): its shell is labelled destructive, so it is not a
  // read-only job, and its commands are marked as such in the session's record.
  readOnlyRun: { files: "none", shell: "run", web: false, delegate: false, tickets: false, readOnly: false },
  plans: { files: "plans", shell: "search", web: false, delegate: false, tickets: false, readOnly: false },
  notes: { files: "notes", shell: "search", web: false, delegate: false, tickets: false, readOnly: false },
  docs: { files: "docs", shell: "search", web: true, delegate: false, tickets: false, readOnly: false },
  changelog: { files: "changelog", shell: "search", web: false, delegate: false, tickets: false, readOnly: false },
  worktree: { files: "worktree", shell: "full", web: false, delegate: false, tickets: false, readOnly: false },
  tester: { files: "worktree", shell: "full", web: false, delegate: false, tickets: false, productCode: false, readOnly: false },
  triage: { files: "none", shell: "none", web: false, delegate: false, tickets: true, readOnly: false },
}

// Path globs a files policy covers; "worktree" and "all" mean every path in the session's checkout.
export const FILE_SCOPES = {
  plans: ["**/plans/**", "**/*.plan.md", "PLAN.md"],
  notes: ["**/notes/**", "**/briefs/**", "**/decisions/**", "HANDOFF*.md"],
  docs: ["**/*.md", "**/*.mdx", "docs/**", "site/**", "manual/**"],
  changelog: ["CHANGELOG*", "**/CHANGELOG*", "**/package.json", "**/Cargo.toml", "**/pyproject.toml", "VERSION"],
}

// `others`: the names of the next helpers of a job in one session, after its character (helperName). No name is in the
// registry twice.
const job = (id, name, fields) => ({ id, name, character: null, others: [], strict: false, firstPass: null, ...fields })

// The largest model ghost runs on anyone's own Claude Code: Opus, up to this version. Sonnet and Haiku are smaller.
const OPUS_MAX = [5, 5]

// Claude Code's own name for a CC: rung's model ("opus-5.5" -> "claude-opus-5-5"), or null for one ghost never runs
// there: any other family, a newer Opus, and a name with no version ("opus", "best", "default"), which Claude
// Code could turn into any model.
export function claudeModel(model) {
  const [, family, major, minor, date] = /^(?:claude-)?(opus|sonnet|haiku)-(\d{1,2})(?:[.-](\d{1,2}))?(-\d{8})?$/.exec(model ?? "") ?? []
  if (!family) return null
  if (family === "opus" && (Number(major) > OPUS_MAX[0] || (Number(major) === OPUS_MAX[0] && Number(minor ?? 0) > OPUS_MAX[1]))) return null
  return `claude-${family}-${major}${minor === undefined ? "" : `-${minor}`}${date ?? ""}`
}

// The Builder has three lanes; `@builder` means the standard lane.
export const BUILDER_LANES = {
  quick: [LAB_CODING, LAB_SHORT, "chatgpt-small", "copilot-gpt-main"],
  standard: ["chatgpt-main", "CC:opus-5.5", "copilot-claude-main", "copilot-gpt-main"],
  deep: ["CC:opus-5.5", "chatgpt-deep"],
}

// How a job is shown: its job, then its character ("Builder · Max"), then a lane other than the standard
// one ("Builder · Max · quick"). People call it by its job (@builder). One helper at work also has a name of its
// own and what it is on: "Researcher · Nora · review logs".
export function displayName(jobId, lane = null, { name = null, topic = null } = {}) {
  const entry = JOBS.find((job) => job.id === jobId)
  if (!entry) return jobId
  return [entry.name, name ?? entry.character, lane && lane !== "standard" ? lane : null, topic].filter(Boolean).join(" · ")
}

// The name of a job's next helper in a session: the first of its names not in `used`; once all are, the same names with a
// number ("Skye 2").
export function helperName(jobId, used = new Set()) {
  const entry = JOBS.find((job) => job.id === jobId)
  const names = [entry?.character ?? entry?.name ?? jobId, ...(entry?.others ?? [])]
  for (let round = 1; ; round++) {
    const free = names.map((name) => (round > 1 ? `${name} ${round}` : name)).find((name) => !used.has(name))
    if (free) return free
  }
}

export const JOBS = [
  job("lead", "Lead", {
    character: "VECTOR",
    purpose: "Talks with the person, sizes the work, writes briefs, delegates one goal per job, steers and stops jobs, files tickets. Writes no code.",
    // The best model, then another company's plan (Claude, once you connected it), then your own model: a second
    // model of the same plan runs out with the first.
    chain: ["chatgpt-main", "CC:opus-5.5", LAB_SHORT],
    policy: "lead",
    when: "Every session; the seat the person talks to.",
    primary: true,
  }),
  job("planner", "Planner", {
    character: "Owen",
    others: ["Nell", "Arlo"],
    purpose: "Turns heavy work into a contract: who is affected, what is true now, what must become true, and an exact check for each row.",
    chain: ["CC:opus-5.5", "copilot-claude-deep"],
    strict: true,
    policy: "plans",
    when: "Heavy tickets and size-check splits; quick tickets skip planning.",
  }),
  job("plan-reviewer", "Plan Reviewer", {
    character: "Lena",
    others: ["Enid", "Joel"],
    purpose: "Blocks a plan only on verified gaps: a missing reference, a row with no starting point or no exact check.",
    chain: ["chatgpt-deep", "copilot-gpt-deep", "gemini-deep"],
    firstPass: { model: LAB_SHORT, may: "reject" },
    strict: true,
    otherFamilyThan: "planner",
    policy: "readOnly",
    when: "After every heavy plan, before any build starts.",
  }),
  job("architect", "Architect", {
    character: "Hugo",
    others: ["Inga", "Saul"],
    purpose: "Settles hard design and debugging decisions and answers an ESCALATE.",
    chain: ["chatgpt-deep", "CC:opus-5.5", "copilot-claude-alt", "gemini-deep"],
    strict: true,
    policy: "readOnly",
    when: "When a Builder escalates, or on the Lead's call.",
  }),
  job("scout", "Scout", {
    character: "Skye",
    others: ["Finn", "Mae", "Theo", "Cleo", "Reid", "Wren", "Jude", "Lark"],
    purpose: "Fast search inside our own code: where things are and what calls what. Short answers with paths.",
    chain: [LAB_SHORT, "chatgpt-small", "copilot-gpt-small", "copilot-claude-small", "gemini-small"],
    policy: "readOnly",
    when: "Start of almost every job; many run at once.",
  }),
  job("researcher", "Researcher", {
    character: "Ian",
    others: ["Nora", "Felix", "Ivy", "Miles", "Elsa", "Hank", "Lucy"],
    purpose: "Outside knowledge: library docs, other projects' code and the web, with pinned links.",
    chain: [LAB_SHORT, "chatgpt-small", "chatgpt-main", "gemini-long"],
    policy: "readOnlyWeb",
    when: "Unfamiliar libraries, reference projects, how others do something.",
  }),
  job("builder", "Builder", {
    character: "Max",
    others: ["Rosa", "Gus", "Lars", "Kira", "Abel", "Sven", "Lou"],
    purpose: "Writes the code for one goal in its own worktree. Never pushes or merges.",
    chain: BUILDER_LANES.standard,
    lanes: BUILDER_LANES,
    policy: "worktree",
    when: "All implementation work: quick, standard or deep lane.",
  }),
  job("designer", "Designer", {
    character: "Diego",
    others: ["Luz", "Remy"],
    purpose: "Screens, icons and motion to the approved design, with before and after renders.",
    chain: ["chatgpt-main", "CC:opus-5.5", "copilot-gemini"],
    policy: "worktree",
    when: "UI tickets.",
  }),
  job("writer", "Writer", {
    character: "Paige",
    others: ["Anna", "Simon"],
    purpose: "Docs, manual and site pages kept current with every feature.",
    chain: [LAB_CODING, "CC:opus-5.5", "chatgpt-main", "copilot-claude-main"],
    frontierFor: "public pages, canon and lore",
    policy: "docs",
    when: "Every feature that changes what a user sees; doc audits.",
  }),
  job("tester", "Tester", {
    character: "Tess",
    others: ["Milo", "Greta", "Sam", "Faye"],
    purpose: "Runs the contract's checks for real and returns evidence for every pass. Writes tests and reports, never product code.",
    chain: [LAB_SHORT, "chatgpt-main", "copilot-gpt-main"],
    policy: "tester",
    when: "After a Builder finishes, before review.",
  }),
  job("reviewer", "Reviewer", {
    character: "Ruth",
    others: ["Paul", "Edith", "Amos"],
    purpose: "Gate review: approves unless a contract line fails, citing evidence; rejects faked or overfit tests (rule test_faked). A light review reads the change and its tests; a heavy one also runs the checks.",
    chain: ["chatgpt-main", "CC:opus-5.5", "copilot-gpt-main", "gemini-main"],
    // Never the company that wrote the change: routing.js `writer` holds that, for a chain of your own too.
    byWriterFamily: {
      claude: ["chatgpt-main", "copilot-gpt-main", "gemini-main"],
      gpt: ["CC:opus-5.5", "copilot-claude-deep", "gemini-main"],
      open: ["CC:opus-5.5", "chatgpt-main", "copilot-claude-deep", "copilot-gpt-main", "gemini-main"],
    },
    firstPass: { model: LAB_SHORT, may: "reject" },
    strict: true,
    policy: "readOnlyRun",
    when: "Every change, at most two rounds, then the Lead. Light for small changes, heavy for large or risky ones.",
  }),
  job("risk-reviewer", "Risk Reviewer", {
    character: "Zoe",
    others: ["Rhea", "Karl"],
    purpose: "Second review on payments, sign-in, data deletion and other wide-impact paths.",
    chain: ["CC:opus-5.5", "chatgpt-deep", "gemini-deep"],
    strict: true,
    policy: "readOnlyRun",
    when: "Heavy reviews: large changes and risky paths, which always go heavy.",
  }),
  job("verifier", "Verifier", {
    character: "Vera",
    others: ["Olga", "Dean"],
    purpose: "Claim receipts: matches 'tests pass' or 'done' against the commands that actually ran.",
    chain: [LAB_SHORT, "chatgpt-small", "gemini-small"],
    policy: "readOnly",
    when: "After every answer that claims success.",
  }),
  job("judge", "Design Judge", {
    character: "June",
    others: ["Mona", "Kurt"],
    purpose: "Scores renders against the approved design, never with the model that made them.",
    chain: ["chatgpt-deep", "copilot-gemini", "gemini-main", "copilot-claude-deep"],
    strict: true,
    policy: "readOnly",
    when: "Every UI change before merge.",
  }),
  job("ci-doctor", "CI Doctor", {
    character: "Cole",
    others: ["Beth", "Ray"],
    purpose: "Red builds, flaky tests and broken dependencies, one fix at a time.",
    chain: [LAB_SHORT, "chatgpt-main", "CC:opus-5.5"],
    policy: "worktree",
    when: "On a CI failure.",
  }),
  job("security", "Security", {
    character: "Kai",
    others: ["Tara", "Ned"],
    purpose: "Leaked secrets, odd outbound traffic, risky dependencies and per-job access.",
    chain: ["chatgpt-main", "CC:opus-5.5"],
    firstPass: { model: LAB_SHORT, may: "presort" },
    strict: true,
    policy: "readOnlyRun",
    when: "Dependency changes, new outbound hosts, a schedule.",
  }),
  job("archivist", "Archivist", {
    character: "Ada",
    others: ["Alma", "Hal"],
    purpose: "Handoff briefs, decision records, session export briefs and notes kept current.",
    chain: [LAB_SHORT, "chatgpt-small", "gemini-small"],
    policy: "notes",
    when: "End of every session; on switch, handoff or export.",
  }),
  job("triage", "Triage", {
    character: "Tom",
    others: ["Jill", "Abe"],
    purpose: "Sorts new tickets: priority, duplicates, vague ones sent back.",
    chain: [LAB_SHORT, LAB_CODING, "chatgpt-main"],
    policy: "triage",
    when: "Every new ticket.",
  }),
  job("ops", "Ops", {
    character: "Otto",
    others: ["Erik", "Pam"],
    purpose: "Lab changes through the infrastructure repository, applied only from merged config.",
    chain: [LAB_SHORT, "CC:opus-5.5", "chatgpt-main"],
    frontierFor: "any change to the lab's config",
    policy: "worktree",
    when: "Fleet only.",
  }),
  job("release", "Release", {
    character: "Leo",
    others: ["Jess", "Carl"],
    purpose: "Changelogs, release notes and version rules.",
    chain: [LAB_SHORT, "chatgpt-main"],
    policy: "changelog",
    when: "On release.",
  }),
  job("analyst", "Analyst", {
    character: "Nate",
    others: ["Clara", "Oscar", "Priya", "Emil", "Gwen", "Walt"],
    purpose: "Our own numbers: reads logs, runs, session records, counts, cost and plan headroom, and compares before and after a change (keep or revert). Says how each number was made: its source, the command or count, the time it covers and what is missing.",
    chain: [LAB_SHORT, "chatgpt-main"],
    policy: "readOnlyRecords",
    when: "Any question our own logs and records answer: how many, how often, how long, what it cost, what failed and why.",
  }),
]

export const JOB_IDS = JOBS.map((entry) => entry.id)

export function getJob(id) {
  return JOBS.find((entry) => entry.id === id)
}

// How far a job's shell reaches, least first: none, search commands only, commands with effects, everything.
export const SHELLS = ["none", "search", "run", "full"]

// A job's policy with ghost.json's "jobs" overrides: { "<job>": { "shell": "none" | "search" | "run" | "full" } }.
// Only the shell can be changed, and a read-only job's only narrowed (it stays read-only). The coordinator's
// Lead, for one, runs the long waits itself: { "jobs": { "lead": { "shell": "full" } } }.
export function policyOf(jobId, overrides = {}) {
  const entry = getJob(jobId)
  if (!entry) throw new Error(`unknown job: ${jobId}`)
  const base = POLICIES[entry.policy]
  const shell = overrides?.[jobId]?.shell
  if (!shell || shell === base.shell) return base
  return { ...base, shell }
}

// Problems with ghost.json's "jobs" ([] when sound).
export function validateJobOverrides(jobs) {
  if (jobs === undefined) return []
  if (!jobs || typeof jobs !== "object" || Array.isArray(jobs)) return ['"jobs" maps a job to its changes, e.g. { "lead": { "shell": "full" } }']
  const problems = []
  for (const [id, change] of Object.entries(jobs)) {
    const entry = getJob(id)
    if (!entry) {
      problems.push(`"jobs.${id}": no such job (${JOB_IDS.join(", ")})`)
      continue
    }
    if (!change || typeof change !== "object" || Array.isArray(change) || Object.keys(change).some((key) => key !== "shell")) {
      problems.push(`"jobs.${id}" is { "shell": "none" | "search" | "run" | "full" }`)
      continue
    }
    if (change.shell === undefined) continue
    if (!SHELLS.includes(change.shell)) problems.push(`"jobs.${id}.shell" is one of ${SHELLS.join(", ")}`)
    else if (POLICIES[entry.policy].readOnly && SHELLS.indexOf(change.shell) > SHELLS.indexOf("search")) problems.push(`"jobs.${id}.shell": the ${entry.name} is read-only, so its shell can only be narrowed (none or search)`)
  }
  return problems
}

// The chain a job runs on for one call: a Builder lane, or a Reviewer chosen against the writer's family.
export function chainFor(id, { lane, writerFamily } = {}) {
  const entry = getJob(id)
  if (!entry) throw new Error(`unknown job: ${id}`)
  if (lane) {
    if (!entry.lanes) throw new Error(`${entry.name} has no lanes`)
    if (!entry.lanes[lane]) throw new Error(`${entry.name} has no lane "${lane}" (lanes: ${Object.keys(entry.lanes).join(", ")})`)
    return entry.lanes[lane]
  }
  if (writerFamily && entry.byWriterFamily) return entry.byWriterFamily[writerFamily] ?? entry.chain
  return entry.chain
}

// The actions a policy lets a job use (tools.js actionsFor), by the policy's name.
export function toolsFor(policyName, tools = TOOLS) {
  const policy = POLICIES[policyName]
  if (!policy) throw new Error(`unknown policy ${policyName}`)
  return actionsFor(policy, tools)
}

// Problems with the policies against the tool list: each says whether it is read-only, and a read-only one
// reaches no tool that is not read-only.
export function validatePolicies(policies = POLICIES, tools = TOOLS) {
  const problems = []
  for (const [name, policy] of Object.entries(policies)) {
    if (typeof policy.readOnly !== "boolean") problems.push(`policy ${name}: readOnly is not true or false`)
    if (!policy.readOnly) continue
    for (const action of actionsFor(policy, tools)) {
      if (tools[action]?.readOnly !== true) problems.push(`policy ${name}: a read-only job reaches ${action}, which is not read-only`)
    }
  }
  return problems
}

// Checks the registry's own rules; returns a list of problems (empty when sound).
export function validateRegistry(jobs = JOBS) {
  const problems = [...validateTools(), ...validatePolicies()]
  const seen = new Set()
  const named = new Map() // name -> job
  for (const entry of jobs) {
    if (seen.has(entry.id)) problems.push(`${entry.id}: listed twice`)
    seen.add(entry.id)
    if (!/^[a-z][a-z-]*$/.test(entry.id)) problems.push(`${entry.id}: job ids are lower-case words joined by hyphens`)
    if (!POLICIES[entry.policy]) problems.push(`${entry.id}: unknown policy ${entry.policy}`)
    if (!Array.isArray(entry.chain) || entry.chain.length === 0) problems.push(`${entry.id}: empty chain`)
    if (entry.character !== null && typeof entry.character !== "string") problems.push(`${entry.id}: character is a name or null`)
    for (const name of [entry.character, ...(entry.others ?? [])].filter(Boolean)) {
      if (named.has(name)) problems.push(`${entry.id}: ${name} is already a name of the ${named.get(name)}`)
      named.set(name, entry.id)
    }
    const chains = [entry.chain, ...Object.values(entry.lanes ?? {}), ...Object.values(entry.byWriterFamily ?? {})]
    for (const chain of chains) {
      for (const rung of chain ?? []) {
        if (typeof rung !== "string" || !rung.trim()) problems.push(`${entry.id}: blank rung`)
        else if (rung.startsWith("CC:") && !claudeModel(rung.slice(3))) problems.push(`${entry.id}: ${rung} is not a model ghost runs on Claude Code`)
        else if (!rung.startsWith("CC:") && !ROLES.includes(rung)) problems.push(`${entry.id}: ${rung} is not a role name`)
      }
      // A strict job never ends on the lab model: it stops "unavailable" instead.
      if (entry.strict && [LAB_SHORT, LAB_CODING].includes(chain?.at(-1))) problems.push(`${entry.id}: strict chain ends on a lab model`)
    }
    if (POLICIES[entry.policy]?.delegate && !entry.primary) problems.push(`${entry.id}: only the Lead may delegate (depth 1)`)
  }
  return problems
}
