// The harness's OpenCode 2 adapter: a server plugin that puts the ghost jobs into an unmodified OpenCode.
//
// All the rules live in the core packages (packages/jobs, packages/delegate), which never import OpenCode.
// This file only translates them into OpenCode's documented plugin API (server plugin docs, 2.4.x):
//   ctx.agent.transform      one agent per job and Builder lane, with its live model, prompt and permissions
//   ctx.tool.transform       the `delegate` tool (a review is sized to its change first, lib/review.js),
//                            and `tasks`: the goal's shared task list (lib/tasks.js)
//   ctx.session.create/prompt/get   a delegated job runs as a child session of the caller
//   ctx.session.hook("prompt")      `@job` in the person's message is turned into a delegate instruction
//   ctx.aisdk.hook("sdk")     your own Claude Code program as a model, for the CC: rungs (lib/claude.js)
//   ctx.provider.get         which gateway routes this OpenCode is configured with
//   ctx.event.subscribe      the session's happenings, written to the core's session event stream (lib/translate.js)
//   ctx.permission.hook("evaluate")  a read-only job's call to an MCP tool not listed read-only is denied
//   session import API       the newest Claude Code and Codex sessions ghost mirrors, as real sessions with
//                            their history in OpenCode's own list (lib/native.js, through a private
//                            `opencode serve`: the plugin API has no import call); ctx.session.update retitles
//                            them; the prompt hook puts what their tool added since before the person's message
//   ctx.permission.get/reply, ctx.session.update/form, ctx.vcs.diff
//                            the control socket's acts (lib/engine.js): answer a permission request or a
//                            question, add a session-only rule, read the working diff
// No experimental hooks. The control socket itself lives in packages/control; lib/hub.js serves it once
// per ghost process.

import fs from "node:fs"
import path from "node:path"
import {
  agentId,
  chainOf,
  companyName,
  companyNamed,
  companyOf,
  displayName,
  fromAgentId,
  getJob,
  meant,
  parseMentions,
  pickId,
  policyOf,
  qualify,
  resolve,
  resolveAll,
  systemPrompt,
} from "../../packages/jobs/src/index.js"
import { authorize, blankRequest, blankShellFiles, blankToolOutput, heldEnv, keyFor, nonDumpable, putBack, settleMark, takeKeys } from "../../packages/keys/src/index.js"
import { behindNote, copiesNote, copiesWords, copyLine } from "../../packages/copies/src/index.js"
import { delegateInput, minutesOf, renderBrief, REVIEW_JOBS, timeFor, topicOf, untilOf, validateBrief } from "../../packages/delegate/src/index.js"
import { senderOf, STEER_SCHEMA, validateSteer } from "../../packages/session/src/index.js"
import { AUTOMATION_NOTE, ghostsNote, isAutomations, ownWords, sendersMessage } from "./lib/senders.js"
import { instructionText, real, rootOf } from "../../packages/trust/src/index.js"
import { CLAUDE_PACKAGE } from "./lib/claude.js"
import { hubFor } from "./lib/hub.js"
import { createRunWait, waitsInRun } from "./lib/runwait.js"
import { serverMap } from "./lib/servers.js"
import { denyGuard, permissionRules, readOnlyGuard, searchGuard } from "./lib/permissions.js"
import { CONTINUE_DESCRIPTION, CONTINUE_INPUT, CONTINUE_TOOL, continueJob } from "./lib/onward.js"
import { TASKS_DESCRIPTION, TASKS_INPUT, TASKS_TOOL } from "./lib/tasks.js"
import { TICKET_DESCRIPTION, TICKET_INPUT, TICKET_TOOL, ticket } from "./lib/ticket.js"
import { TALK_INPUT, TALK_TOOL } from "./lib/talk.js"
import { makeWorktree, worktreeNote } from "./lib/worktree.js"
import { leaveOut, needsYes } from "./lib/yes.js"
import { MONITOR_DESCRIPTION, MONITOR_INPUT, MONITOR_TOOL } from "./lib/monitor.js"
import { currentToolHealth } from "./lib/tool-health.js"
import { companyResolver, PERSONAL } from "../../packages/transfer/src/mirror.js"
import { liveSigner, ownerProofHook } from "./lib/ownerproof.js"

export const id = "ghost-shift.harness"
export const TOOL = "delegate"

// options:
//   provider:  OpenCode provider id of the lab gateway (default "lab", as the fleet configures it)
//   available: gateway route names to treat as live; default: the models that provider is configured with
//   engines:   child engines this host can start: "claude-code" once `claude` is set (the CC: rungs need it)
//   claude:    { file, node }: your own signed-in Claude Code program and the Node that runs its tool bridge
//              (ghost.json "claude"; lib/claude.js, packages/claude)
//   lead:      make the Lead the session's default agent (default true)
//   events:    a folder for the session event stream, one JSON Lines file per session (default: none)
//   control:   serve the control socket at $XDG_RUNTIME_DIR/ghost-shift/control.sock (default: on when
//              `events` is set; false turns it off)
//   sinks:     extra event sinks (tests, a later account sync)
//   models:    which of your models plays each role: { "<role>": "<model id>" } (packages/jobs/src/registry.js
//              lists the roles); a role with no entry is asked for by its own name
//   tickets:   the ticket service and company map from ghost.json's "tickets" ({ url, companies }): adds the
//              Lead's `ticket` tool (lib/ticket.js); absent, there is no such tool. ghost's plugin holds its key (packages/keys).
//   fallover:  when a plan runs out, move the session to the next model of its job's chain (default on;
//              false turns it off): { minRetryMs, holdMs, plans: { "<rung or prefix*>": plan }, chains:
//              { "<job>" or "<job>:<lane>": [rungs] } } (lib/fallover.js, packages/jobs/src/plans.js)
//   spentFile: where the plans that ran out are remembered between ghosts (packages/jobs/src/spent.js)
//   mcpReadOnly: { "<server>": ["<tool>"] }: the MCP tools read-only jobs may call (ghost.json readOnlyTools);
//              every other MCP tool is denied to them
//   jobs:      { "<job>": { shell } }: ghost.json's changes to a job's shell (packages/jobs policyOf), such as
//              { "lead": { "shell": "full" } } for a Lead that runs long waits itself
//   monitor:   { batchMs, timeoutMinutes, maxPerSession, maxWakesPerMinute }: the monitor tool (lib/monitor.js)
//   ownerProof: { stateDir, configFile, server, servers }: where this computer's key for your ghost's builder calls is
//              (`ghost login` makes and registers it), ghost.json (beside it, the sign-in that must still be the key's
//              account), which MCP server is your companies' tools (default "bromigos"), and the names of all your MCP
//              servers (to tell a tool's server apart); lib/ownerproof.js
//   delegation: { maxChildren, overflow, worktrees }: how many delegated jobs run at once on one model for one caller
//              (default: what your own server carries, lib/carry.js, and 3 on a plan's model; more go to the job's next
//              model, or wait in line, lib/children.js; `overflow: false`: they always wait), and whether a job that writes code gets a git worktree
//              of its own (default true, lib/worktree.js)
//   tasks:     { claimMs }: how long a job's claim on a shared task lasts after its last activity (default
//              10 minutes; lib/tasks.js)
//   review:    { lightMaxLines, lightMaxFiles, riskyPaths }: when a review is light (default 150 changed
//              lines and 6 files at most, no risky path) and extra risky paths (regular expressions);
//              packages/review, lib/review.js
//   servers:   named OpenAI-compatible servers besides the gateway, from ghost.json "servers":
//              { "<name>": { provider, url, keyEnv } } (the gateway's own entry is "gateway", provider
//              `provider`). A role mapped to "<name>/<model>" runs on that server's provider; a server that
//              stops answering moves its sessions to another server (lib/fallover.js, reason server_down)
//   serversDown: the servers that did not answer when ghost started; skipped until a probe sees them answer
//   available: with servers, a model on a named server is listed as "<name>/<model>"
//   mirror:    false turns off mirroring Claude Code and Codex sessions (so does GHOST_MIRROR=off);
//              { maxMb, intervalMs, native } tunes it (native: how many are imported into OpenCode's list,
//              default 20; 0 for none)
//   company, companyFolders: which company a mirrored session's project belongs to (ghost.json; else
//              GHOST_COMPANY, else "personal"; packages/transfer/src/mirror.js)
export function liveRows(available, options = {}, down = null, spent = null, writer = null) {
  const names = serverMap(options).names
  const rows = resolveAll({ writer, available, engines: new Set(options.engines ?? []), chains: (typeof options.fallover === "object" && options.fallover?.chains) || {}, models: options.models ?? {}, servers: names, ...(down?.size ? { down } : {}), ...(spent ? { spent } : {}) })
  return new Map(rows.filter((row) => !row.unavailable).map((row) => [agentId(row.job, row.lane), row]))
}

// The rung of a job's chain that is the model a person named: { row: it, resolved, or null; runs: the names of those the
// job can run on now }. A model has the name OpenCode shows for it ("GPT-6.3 Astra") beside its id and its role.
export async function namedRow(ctx, { available, options = {}, servers }, job, lane, name) {
  const listed = await Promise.resolve(ctx.model?.list?.()).catch(() => null)
  const shown = new Map((listed?.data ?? listed ?? []).map((model) => [`${model.providerID}/${model.id}`, model.name]))
  const chains = (typeof options.fallover === "object" && options.fallover?.chains) || {}
  const rungs = chainOf(job, { lane, chains }).flatMap((rung) => {
    const row = resolve(job, { lane, available, engines: new Set(options.engines ?? []), chains: { [lane ? `${job}:${lane}` : job]: [rung] }, models: options.models ?? {}, servers: servers.names })
    if (row.unavailable) return []
    const { providerID, id } = servers.ref(row)
    const label = shown.get(`${providerID}/${id}`) ?? pickId(row)
    return [{ row, label, names: [label, pickId(row), rung] }]
  })
  return { row: meant(name, rungs)?.row ?? null, runs: rungs.map(({ label }) => label) }
}

// The models one OpenCode provider is configured with. Read after setup: OpenCode is still loading plugins
// during setup, and asking for providers then waits on ourselves.
// OpenCode 2.4 lists a provider's models through ctx.model.list, not on the provider; older builds put them
// on the provider. Null until the provider is loaded.
async function providerModels(ctx, provider) {
  const info = await ctx.provider.get({ providerID: provider })
  const models = info?.models ?? info?.data?.models
  if (models) return new Set(models instanceof Map ? models.keys() : Array.isArray(models) ? models.map((m) => m.id ?? m) : Object.keys(models))
  const listed = await ctx.model?.list?.()
  const all = listed?.data ?? listed
  if (!Array.isArray(all)) return null
  const mine = all.filter((m) => (m.providerID ?? m.provider ?? m.model?.providerID) === provider).map((m) => m.id ?? m.modelID ?? m.model?.id).filter(Boolean)
  return mine.length ? new Set(mine) : null
}

// The routes this OpenCode is configured with: the gateway provider's model ids, and with named servers
// (`servers`, lib/servers.js) each server's as "<name>/<model>". Null until a provider is loaded.
export async function configuredRoutes(ctx, provider, servers = null) {
  if (!servers?.on) return providerModels(ctx, provider)
  const all = new Set()
  for (const { server, provider: id } of servers.providers()) {
    const found = await providerModels(ctx, id).catch(() => null)
    for (const model of found ?? []) all.add(qualify(server, model))
  }
  return all.size ? all : null
}

export function agentFor(row, provider, { mcp = {}, servers = null, jobs = {} } = {}) {
  const entry = getJob(row.job)
  return {
    id: agentId(row.job, row.lane),
    name: displayName(row.job, row.lane),
    description: `${entry.purpose} When: ${entry.when}`,
    mode: entry.primary ? "primary" : "subagent",
    model: servers ? servers.ref(row) : { providerID: provider, id: row.model },
    system: systemPrompt(row.job, row.family, { lane: row.lane && row.lane !== "standard" ? row.lane : undefined, jobs }),
    permissions: permissionRules(policyOf(row.job, jobs), { delegateTool: TOOL, mcp }),
  }
}

export function addressNote(mentions) {
  const names = [...new Set(mentions.map((mention) => mention.text))]
  return `\n\n(Addressed to ${names.join(", ")}: hand that part to the job with the ${TOOL} tool, one goal per call, with a full brief.)`
}

// The note goes to the model, never into what the person wrote: each user message that names a job gets it
// in the request just before it is sent (the "context" hook), so the transcript shows the message as typed.
// The same message always gets the same note, so a cached prompt stays the same.
export function addressRequest(event) {
  const messages = event?.messages
  if (!Array.isArray(messages)) return
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index]
    if (message?.role !== "user") continue
    const parts = typeof message.content === "string" ? [{ type: "text", text: message.content }] : Array.isArray(message.content) ? message.content : null
    if (!parts) continue
    const text = parts.filter((part) => part?.type === "text").map((part) => part.text).join("\n")
    const mentions = parseMentions(text)
    if (!mentions.length || text.includes("(Addressed to ")) continue
    messages[index] = withContent(message, [...parts, { type: "text", text: addressNote(mentions).trim() }])
  }
}

// The same way, for the messages OpenCode's automations sent (lib/senders.js).
export function automationsRequest(event) {
  const messages = event?.messages
  if (!Array.isArray(messages)) return
  for (const [index, message] of messages.entries()) {
    if (!isAutomations(message)) continue
    const parts = typeof message.content === "string" ? [{ type: "text", text: message.content }] : Array.isArray(message.content) ? message.content : null
    if (parts && !parts.some((part) => part?.text === AUTOMATION_NOTE)) messages[index] = withContent(message, [...parts, { type: "text", text: AUTOMATION_NOTE }])
  }
}

// Request messages may be class instances; a copy with the same class when it takes the fields, else plain.
function withContent(message, content) {
  const plain = { ...message, content }
  const Made = message.constructor
  if (typeof Made === "function" && Made !== Object) {
    try {
      const copy = new Made(plain)
      if (Array.isArray(copy?.content) && copy.content.length === content.length) return copy
    } catch {}
  }
  return plain
}

// A prompt that was typed before ghost's jobs were there (`ghost --prompt`, or a quick typist) is sent by the
// screen to OpenCode's own agent, which has none of ghost's rules. Nobody chose it: the Lead takes such a session,
// before its first turn. One created after the jobs were there keeps the agent it was given.
const started = Date.now() - process.uptime() * 1000
async function leadAnswers(ctx, sessionID, jobsReady) {
  const found = sessionID && (await ctx.session.get({ sessionID }))
  const session = found?.data ?? found
  if (!session || session.parentID || (session.agent && session.agent !== "build")) return
  const { created } = session.time ?? {}
  if (!(created >= started && created <= jobsReady + 2000) || session.tokens?.input) return
  await ctx.session.switchAgent({ sessionID, agent: agentId("lead") })
}

export async function setup(ctx) {
  const options = ctx.options ?? {}
  const provider = options.provider ?? "lab"
  // Before anything else: the keys leave OpenCode's environment before a job can start a program in it, its /proc
  // entries that would show its memory close to those programs, and the mark of a system-wide install stays ghost's own.
  await takeKeys()
  await nonDumpable()
  await settleMark()
  let routes = Array.isArray(options.available) ? new Set(options.available) : null
  const registrations = []
  const hub = hubFor(options, { applySteer, tool: TOOL })
  const servers = hub.servers
  // The company a folder belongs to, or null.
  const companyAt = (folder) => {
    const own = companyResolver({ company: options.company ?? null, folders: options.companyFolders ?? {} })(folder)
    return folder && own !== PERSONAL ? own : null
  }
  // Servers that are down now (at start, or since) are skipped for the agents' own picks too.
  const down = () => hub.fallover?.book.downServers() ?? new Set()
  // So are the plans an earlier ghost saw run out.
  const spent = () => hub.fallover?.spent() ?? null
  let live = liveRows(routes, options, down(), spent())
  const log = hub.log
  // A review's own pick: never a model of the writer's company (packages/jobs routing.js).
  const reviewer = (job, writer) => liveRows(routes, options, down(), spent(), writer).get(agentId(job)) ?? null
  const named = (job, lane, name) => namedRow(ctx, { available: routes, options, servers }, job, lane, name)
  const detach = await hub.attach({ ctx, live: () => live, routes: () => routes })
  // A server went down or answers again, or a remembered plan is no longer held: re-pick each agent's model, then
  // reload the agent list.
  const offServers = servers.on || spent()
    ? hub.onServers(async () => {
        live = liveRows(routes, options, down(), spent())
        await ctx.agent.reload()
      })
    : () => {}

  // Your own Claude Code as the models of the provider "claude-code" (lib/claude.js).
  if (hub.claude && typeof ctx.aisdk?.hook === "function")
    registrations.push(
      await ctx.aisdk.hook("sdk", (event) => {
        if (event.package === CLAUDE_PACKAGE) event.sdk = hub.claude.sdk
      }),
    )

  registrations.push(
    await ctx.agent.transform((editor) => {
      for (const row of live.values()) {
        const agent = agentFor(row, provider, { mcp: options.mcpReadOnly ?? {}, servers, jobs: options.jobs ?? {} })
        editor.update(agent.id, (target) => {
          target.name = agent.name
          target.description = agent.description
          target.mode = agent.mode
          target.model = agent.model
          target.system = agent.system
          target.permissions = agent.permissions
        })
      }
      if (options.lead !== false && live.has("lead")) editor.default("lead")
    }),
  )
  const jobsReady = Date.now()

  registrations.push(
    await ctx.tool.transform((editor) => {
      editor.add({
        name: TOOL,
        description:
          "Hand one goal to one ghost job (`job` lists them, with what each is for). The job runs in a child session on its own model and its answer comes back to you when it finishes. Give a full brief: goal, deliverable, scope, check, stopWhen. One goal per call; for several goals make several calls in the same reply: they run at the same time (a few at once on one model; the rest go to the job's next model or wait in line, what the person asked for first), and a job that writes code works in a git worktree of its own.",
        input: delegateInput(hub.usual.said([...live.values()].map((row) => ({ name: displayName(row.job, row.lane), job: row.job, lane: row.lane, model: pickId(row) })))),
        options: { codemode: false },
        execute: async (input, context) => delegate(ctx, live, provider, input, context, log, hub.translator, hub.fallover, { lab: await hub.labTurn.holds(context.sessionID), children: hub.children, rank: hub.rank, named, names: hub.names, relay: hub.relay, worktrees: options.delegation?.worktrees !== false, servers, reviews: hub.reviews, reviewer, person: hub.person, usual: hub.usual, copies: hub.copies, companyAt, room: hub.room, overflow: options.delegation?.overflow !== false, isOwn: hub.isOwn, models: options.models ?? {}, noTool: hub.noTool }),
      })
      // More words to a job it handed out before (lib/onward.js).
      editor.add({
        name: CONTINUE_TOOL,
        description: CONTINUE_DESCRIPTION,
        input: CONTINUE_INPUT,
        options: { codemode: false },
        execute: (input, context) => continueJob({ ctx, children: hub.children, relay: hub.relay, translator: hub.translator, log, rank: hub.rank }, input, context),
      })
      // The goal's shared task list: jobs claim a task before they work on it (lib/tasks.js).
      editor.add({
        name: TASKS_TOOL,
        description: TASKS_DESCRIPTION,
        input: TASKS_INPUT,
        options: { codemode: false },
        execute: (input, context) => hub.tasks.execute(ctx, input, context),
      })
      if (options.events) editor.add({
        name: "tool_health",
        description: "Aggregate this session's tool calls and nested operations separately: repeated inputs, failures, successful empty text, observed output bytes and summed durations, with missing observations counted separately.",
        input: { type: "object", properties: {}, additionalProperties: false },
        options: { codemode: false },
        execute: async (_, context) => ({ content: JSON.stringify(currentToolHealth(options.events, context.sessionID)) }),
      })
      // Monitors: a command left running whose output wakes the session (lib/monitor.js); a job whose shell
      // does not run commands is denied the tool (lib/permissions.js).
      editor.add({
        name: MONITOR_TOOL,
        description: MONITOR_DESCRIPTION,
        input: MONITOR_INPUT,
        options: { codemode: false },
        execute: async (input, context) => {
          const info = await ctx.session.get({ sessionID: context.sessionID }).catch(() => null)
          const folder = info?.location?.directory ?? info?.data?.location?.directory ?? ctx.location?.directory ?? null
          return { content: await hub.monitors.execute(input, { sessionID: context.sessionID, agent: context.agent, folder }) }
        },
      })
      // Messages to the other sessions on this computer (lib/talk.js).
      if (hub.talk) editor.add({ name: TALK_TOOL, description: hub.talk.description, input: TALK_INPUT, options: { codemode: false }, execute: async (input, context) => ({ content: await hub.talk.execute(input, context) }) })
      // Tickets are an optional connector: only with ghost.json's "tickets" (lib/ticket.js).
      if (options.tickets)
        editor.add({
          name: TICKET_TOOL,
          description: TICKET_DESCRIPTION,
          input: TICKET_INPUT,
          options: { codemode: false },
          execute: (input, context) => ticket(ctx, input, context, { tickets: options.tickets, log, env: { ...process.env, GHOST_TICKETS_KEY: keyFor("GHOST_TICKETS_KEY", options.tickets.url) } }),
        })
    }),
  )

  // What a job is denied stays denied whatever a project's own settings allow, and read-only jobs never call an
  // MCP tool you have not listed as read-only (lib/permissions.js).
  if (typeof ctx.permission?.hook === "function") {
    const asksHardDenies = async (sessionID) => {
      const info = await ctx.session.get({ sessionID })
      return (info?.data ?? info)?.metadata?.ghostShift?.hardDenies === "ask"
    }
    const rulesOf = (job) => permissionRules(policyOf(job, options.jobs ?? {}), { delegateTool: TOOL, mcp: options.mcpReadOnly ?? {} })
    registrations.push(await ctx.permission.hook("evaluate", denyGuard({ rulesOf, asksHardDenies, jobs: options.jobs ?? {} })))
    registrations.push(await ctx.permission.hook("evaluate", readOnlyGuard({ mcp: options.mcpReadOnly ?? {}, mcpTools: async () => (await ctx.tool?.list?.()) ?? [] })))
    // After the denies: in a turn the company's lab began, all but reading asks (lib/labturn.js).
    registrations.push(await ctx.permission.hook("evaluate", hub.labTurn.guard))
  }

  // A job whose shell only searches: a command that writes or starts something all the same is refused before it runs.
  if (typeof ctx.tool?.hook === "function") {
    const agentOf = async (sessionID) => {
      const info = await ctx.session.get({ sessionID })
      return (info?.data ?? info)?.agent ?? null
    }
    registrations.push(await ctx.tool.hook("execute.before", searchGuard({ agentOf, jobs: options.jobs ?? {} })))
  }

  // Your Lead's builder calls, signed by ghost with this computer's key; a signature the model wrote is dropped from
  // every job's call (lib/ownerproof.js; the owner's decision of 21 December 2026).
  if (typeof ctx.tool?.hook === "function") {
    const stateDir = options.ownerProof?.stateDir
    registrations.push(
      await ctx.tool.hook(
        "execute.before",
        ownerProofHook({
          // Read on each builder call, against the sign-in kept now (a logout or another login counts at once).
          signer: liveSigner({ stateDir, configFile: options.ownerProof?.configFile, env: () => ({ ...process.env, BROMIGOS_TOKEN: heldEnv().BROMIGOS_TOKEN ?? "" }) }),
          server: options.ownerProof?.server ?? "bromigos",
          servers: options.ownerProof?.servers ?? [],
          isLead: (agent) => agent === agentId("lead"),
          agentOf: async (sessionID) => {
            const info = await ctx.session.get({ sessionID })
            return (info?.data ?? info)?.agent ?? null
          },
          // What the person typed in this session themselves, and the company its folder belongs to.
          said: hub.said,
          companyOf: async (sessionID) => {
            const info = await ctx.session.get({ sessionID })
            return companyAt((info?.data ?? info)?.location?.directory)
          },
          // A start signed as the Lead's own act asks nobody (lib/labturn.js).
          onSigned: ({ on, session, call }) => on && hub.labTurn.signed(session, call),
        }),
      ),
    )
    // Last, on the call as it will run: a plugin's tool asks nobody by itself (lib/labturn.js).
    registrations.push(await ctx.tool.hook("execute.before", hub.labTurn.before(ctx.permission?.assert)))
  }

  // A command of a session that the window opened runs with the window's environment (packages/keys/src/mark.js).
  if (typeof ctx.shell?.hook === "function") registrations.push(await ctx.shell.hook("create.before", (event) => putBack(event.env)))

  // What a tool gives back carries no key ghost holds, to the model or into the session's history.
  // OpenCode's own copy of a shell's output on disk gets the same, in place.
  if (typeof ctx.tool?.hook === "function") registrations.push(await ctx.tool.hook("execute.after", (event) => (blankToolOutput(event), blankShellFiles())))

  registrations.push(await ctx.session.hook("context", (event) => addressRequest(event)))
  // Also as the conversation is summed up, or the summary has an automation's limits as everybody's.
  for (const at of ["context", "compaction"]) registrations.push(await ctx.session.hook(at, (event) => automationsRequest(event)))
  // With a repository's settings left out (packages/trust), OpenCode reads none of its AGENTS.md files either. They
  // are words for the model, not settings: ghost adds them, for each session's own folder.
  if (/^(1|true)$/i.test(process.env.OPENCODE_CONFIG_PROJECT_DISABLE ?? process.env.OPENCODE_DISABLE_PROJECT_CONFIG ?? "")) {
    const folder = ctx.location?.directory
    const text = folder ? instructionText(folder) : ""
    if (text)
      registrations.push(
        await ctx.session.hook("context", (event) => {
          event.system.push({ type: "text", text })
        }),
      )
  }
  // The current copies of the repositories you named: looked after while a session works here, and said to its model.
  // The words hold no commit and no age, which change: a job's brief has those (delegate, below).
  if (hub.copies) {
    const company = companyAt(ctx.location?.directory)
    const text = copiesWords(hub.copies.names(company).map((name) => ({ name, current: hub.copies.place(name) })), { tool: TOOL })
    if (text) {
      hub.copies.tend(company)
      registrations.push(
        await ctx.session.hook("context", (event) => {
          hub.copies.tend(company)
          event.system.push({ type: "text", text })
        }),
      )
    }
  }
  // The models on OpenCode's own host: only the ones ghost.json names are listed, and a request to any other is
  // refused as it is about to leave, whatever chose it.
  const hosted = new Set(options.opencodeModels ?? [])
  if (hosted.size && typeof ctx.model?.transform === "function")
    registrations.push(
      await ctx.model.transform((editor) => {
        for (const model of [...editor.list("opencode")]) if (!hosted.has(model.id)) editor.remove("opencode", model.id)
      }),
    )
  registrations.push(
    await ctx.session.hook("model.request", (event) => {
      if (event.model?.providerID === "opencode" && !hosted.has(event.model.id)) throw new Error(`ghost sent nothing: ${event.model.id} is a model on OpenCode's own host, and you have not connected it (ghost.json "opencodeModels")`)
    }, { providerID: "opencode" }),
  )
  // `ghost run` waits for the jobs the Lead handed work to (lib/runwait.js).
  if (waitsInRun()) {
    hub.runWait ??= createRunWait({ subscribe: (input) => ctx.event.subscribe(input), children: hub.children })
    registrations.push(await ctx.session.hook("experimental.idle", (event) => hub.runWait.idle(event)))
  }
  // Each server's key, on its way out, for that server only (packages/keys).
  const ids = new Set([provider, ...Object.values(options.servers ?? {}).filter((entry) => entry?.url).map((entry) => entry.provider)])
  for (const id of ids) registrations.push(await ctx.session.hook("http.request", (event) => authorize(event, id), { providerID: id }))
  // And no key ghost holds goes to any model inside a request: a monitor's output reaches the model as a message.
  registrations.push(await ctx.session.hook("http.request", (event) => blankRequest(event)))
  registrations.push(
    await ctx.session.hook("prompt", async (event) => {
      if (options.lead !== false && live.has("lead")) await leadAnswers(ctx, event.sessionID, jobsReady).catch((error) => console.error(`ghost: ${error.message}`))
      // A session that stands for a mirrored Claude Code or Codex one: what its tool added since it was
      // imported (or its whole history, if it was not), fenced as data, before the person's message.
      const before = hub.mirror && event.sessionID && typeof event.prompt?.text === "string" ? await hub.mirror.pending(event.sessionID).catch((error) => (console.error(`ghost: ${error.message}`), null)) : null
      if (before) event.prompt.text = `${before}\n\n${event.prompt.text}`
    }),
  )

  // Narrow the live picks to the routes the provider really has, then rebuild the agent list.
  let closed = false
  const refreshed = Array.isArray(options.available)
    ? Promise.resolve()
    : (async () => {
        // The provider loads after the plugins: ask again for up to 30 seconds.
        let found = null
        for (let attempt = 0; attempt < 60 && !closed && !found; attempt++) {
          await new Promise((resolve) => setTimeout(resolve, attempt ? 500 : 0))
          found = await configuredRoutes(ctx, provider, servers).catch(() => null)
        }
        if (closed || !found || found.size === 0) return
        routes = found
        live = liveRows(routes, options, down(), spent())
        await ctx.agent.reload()
      })().catch(() => {})

  return Object.assign(
    async () => {
      closed = true
      offServers()
      await detach()
      for (const registration of registrations.splice(0)) await registration.dispose()
    },
    { refreshed },
  )
}

// An inbound steer (core/session's message) applied to a live session. The control socket's `steer`
// method calls this; a later account sync will too.
export async function applySteer(ctx, steer, { provider = "lab", log, servers = null, pending = null } = {}) {
  const problems = validateSteer(steer)
  if (problems.length) throw new Error(`bad steer: ${problems.join("; ")}`)
  await log?.emit(steer.session, "steer.received", { steer }, { actor: steer.from === "remote" ? "remote" : "person" })
  // What a mirrored session's own tool added since comes first, as before the person's message (the prompt hook, which these don't pass).
  if (steer.kind === "message" && steer.by) return ctx.session.synthetic(sendersMessage(steer.session, steer.text, senderOf(steer), { before: (await pending?.(steer.session)) ?? "" }))
  if (steer.kind === "message") return ctx.session.prompt({ sessionID: steer.session, text: steer.text, delivery: "steer" })
  if (steer.kind === "stop") return ctx.session.interrupt({ sessionID: steer.session })
  // With named servers, "desk/qwen3:8b" is that server's model.
  if (steer.kind === "model") return ctx.session.switchModel({ sessionID: steer.session, model: servers ? servers.refOf(steer.model) : { providerID: provider, id: steer.model } })
}

export { STEER_SCHEMA }

// Moves a session to another folder (OpenCode's session.move, as its "move to another working directory");
// true when the session now says it is there.
export async function moveSession(ctx, sessionID, directory) {
  if (typeof ctx.session.move !== "function") return false
  const there = async () => {
    const info = await ctx.session.get({ sessionID }).catch(() => null)
    return (info?.location?.directory ?? info?.data?.location?.directory) === directory
  }
  for (const shape of [{ sessionID, location: { directory } }, { sessionID, directory }]) {
    try {
      await ctx.session.move(shape)
      if (await there()) return true
    } catch {}
  }
  return false
}

const sentence = (text) => text[0].toUpperCase() + text.slice(1)
const runsOn = (row) => (row.engine === "claude-code" ? `${row.model} (your Claude Code)` : row.model)

export async function delegate(ctx, live, provider, input, context, log, translator, fallover = null, { children = null, rank = () => 0, named = null, names = null, worktrees = true, relay = null, servers = null, reviews = null, reviewer = null, reviewed = null, writer = null, note = null, person = null, lab = false, usual = null, copies = null, companyAt = () => null, room = null, overflow = true, isOwn = () => false, models = {}, noTool = null } = {}) {
  const caller = await ctx.session.get({ sessionID: context.sessionID })
  // A review is sized to its change (lib/review.js): light, or heavy with the Risk Reviewer too; a faked
  // test is rejected before any reviewer is asked.
  if (input?.job === "reviewer" && reviews && note === null && !validateBrief(input, { depth: caller?.parentID || caller?.metadata?.ghostShift?.depth ? 1 : 0, callerJob: fromAgentId(String(context.agent ?? ""))?.job ?? null }).length) {
    const base = caller?.location?.directory ?? caller?.data?.location?.directory ?? null
    const plan = await reviews.size({ folder: input.repo && base ? path.resolve(base, input.repo) : base, branch: input.branch, caller: context.sessionID })
    if (plan.reject) return { content: plan.reject }
    const more = { children, rank, named, names, worktrees, relay, servers, reviewer, reviewed: plan.branch, writer: plan.writer, person, lab, usual, copies, companyAt, room, overflow, isOwn, models, noTool, note: plan.note }
    const first = await delegate(ctx, live, provider, input, context, log, translator, fallover, more)
    const unsure = plan.writer || input.writer ? "" : " Nothing here says which model wrote this change, so the reviewer may be its own company's: if you know it, ask again with `writer`."
    if (!plan.jobs.includes("risk-reviewer")) return { content: `A light review (${plan.sized.why.join("; ")}).${unsure}\n${first.content}` }
    const second = await delegate(ctx, live, provider, { ...input, job: "risk-reviewer", model: undefined }, context, log, translator, fallover, more)
    return { content: `A heavy review (${plan.sized.why.join("; ")}): the Reviewer runs the checks, and the Risk Reviewer reviews it too; both must approve.${unsure}\n${first.content}\n${second.content}` }
  }
  // A job is OpenCode's child, and also says its depth in its metadata (a job of an older ghost, or one in a
  // worktree on an OpenCode that cannot move sessions, is not a child: lib/relay.js).
  const depth = caller?.parentID || caller?.metadata?.ghostShift?.depth ? 1 : 0
  const callerJob = fromAgentId(String(context.agent ?? ""))?.job ?? null
  const problems = validateBrief(input, { depth, callerJob })
  if (problems.length) return { content: `Not delegated:\n- ${problems.join("\n- ")}` }

  // A file asked of a job that can't write one is said now, not found missing after the work.
  const pen = noTool?.asked(input, context.sessionID) ?? {}
  if (pen.stop) return { content: `Not delegated: ${pen.stop}` }

  const key = agentId(input.job, input.lane)
  const review = REVIEW_JOBS.includes(input.job)
  writer ??= (review && input.writer?.trim()) || null
  const wrote = companyOf(writer, models)
  if (writer && writer === input.writer?.trim() && !companyNamed(writer)) return { content: `Not delegated: \`writer\` is "${writer}", and ghost can't tell which company's model that is, so not who may review it either. Name the company with it, such as "Claude Opus" or "GPT-6.3 Astra".` }
  // What this job runs on by itself.
  const usualPick = () => (wrote && reviewer ? reviewer(input.job, writer) : live.get(key))
  // A plan that ran out is skipped for new work too, until it resets.
  let row = fallover ? fallover.current(input.job, input.lane, usualPick(), writer) : usualPick()
  const entry = getJob(input.job)
  // The model the person named, never another in its place: when the job can't run on it, the Lead is told.
  if (input.model && named) {
    const { row: own, runs } = await named(input.job, input.lane, input.model)
    const why = !own ? `does not run on ${input.model.trim()}; it can run on ${runs.join(", ") || "no model now"}` : fallover && fallover.current(input.job, input.lane, own) !== own ? `can't run on ${runsOn(own)} now: its plan ran out or its server is down` : null
    if (why) return { content: `Not delegated: the ${entry.name} ${why}. Say so to the person, or leave \`model\` out for the job's own choice.` }
    row = own
  }
  const callerFolder = caller?.location?.directory ?? caller?.data?.location?.directory ?? null
  // The models it may run on, first choice first; when that one's places are taken, the next of its own chain with a free
  // one takes it (lib/fallover.js `choices`). The one the person named stays the only one; private work has only their own.
  const only = Boolean(input.model && named)
  const choices = () => {
    const at = only ? row : fallover ? fallover.current(input.job, input.lane, usualPick(), writer) : usualPick()
    if (only || !fallover || !(overflow || input.private)) return { rows: at && !(input.private && !isOwn(pickId(at))) ? [at] : [], not: [] }
    const found = fallover.choices(input.job, input.lane, at, { own: Boolean(input.private), writer, room: (plan) => room?.why(callerFolder, plan) ?? null })
    return overflow ? found : { rows: found.rows.slice(0, 1), not: [] }
  }
  if (input.private && row) {
    const asked = row
    row = choices().rows[0] ?? null
    if (!row) return { content: `Not delegated: this work is private, and ${only ? `${runsOn(asked)} is not one of the person's own models` : `the ${entry.name} has none of the person's own models to run on now`}. Leave \`private\` out only when the person agrees.` }
  }
  if (!row && wrote) {
    const skipped = fallover ? fallover.reasons(input.job, input.lane, writer) : resolve(input.job, { writer, available: new Set(), models }).skipped
    const why = skipped.filter(({ rung }) => companyOf(rung, models) !== wrote).map(({ rung, why }) => `${rung}: ${why}`).join("; ")
    return { content: `Not delegated: NO REVIEWER. ${companyName(wrote)} (${writer}) wrote this change, and no model of another company can take the ${entry.name}'s part now (${why || "its chain names none"}). Nobody of ${companyName(wrote)}'s reviews it in their place: tell the person, with the time a plan is back when there is one.` }
  }
  if (!row) {
    const all = resolveAll({}).find((r) => agentId(r.job, r.lane) === key)
    return { content: `Not delegated: the ${entry.name} is unavailable on this host (chain: ${all?.chain.join(" > ")}).${entry.strict ? " It is strict, so it does not fall back to a weaker model." : ""}` }
  }
  const topic = topicOf(input)
  const task = input.task?.trim() ? topicOf({ topic: input.task }) : null
  // The time its brief names, or none, held against what such a job takes here (lib/usual.js).
  // The person's own end stands as it is.
  const until = untilOf(input.until)
  const clock = () => new Date().toTimeString().slice(0, 5)
  if (Number.isNaN(until)) return { content: `Not delegated: \`until\` is the time by which the person needs the answer, such as 19:45, within the next twelve hours (it is ${clock()} now). Leave it out when they named none.` }
  const usually = (on) => usual?.of(input.job, input.lane, pickId(on)) ?? null
  const timeOn = (on) => (until ? null : timeFor(minutesOf(input.stopWhen), usually(on), { writes: policyOf(input.job).files !== "none" }))
  let time = timeOn(row)
  const longer = () => until ? ` It is ended at ${input.until.trim()}, whatever it has by then.` : time?.raised ? ` Its time is ${time.minutes} min, not the ${minutesOf(input.stopWhen)} in your brief: nine of ten such jobs need up to that here.` : ""
  // Its own name in this session, once it starts (lib/names.js).
  let called = null
  const name = () => `the ${entry.name}${called ? ` ${called}` : ""}${input.lane && input.lane !== "standard" ? ` (${input.lane} lane)` : ""}`
  // A folder that holds several repositories (a coordinator's): the brief's `repo` says which one.
  const own = input.repo && callerFolder ? path.resolve(callerFolder, input.repo) : callerFolder
  const ownThere = Boolean(own && fs.statSync(own, { throwIfNoEntry: false })?.isDirectory())
  // A job that writes code gets its own worktree, so jobs running together never edit the same checkout.
  const writes = ["worktree", "tester"].includes(entry.policy)
  // Of a repository ghost keeps a current copy of (packages/copies), a job that only reads gets the copy: the checkout
  // here may be weeks old. A review reads the work, which is here. A job that writes starts from the copy when there is no
  // checkout; else in the checkout's repository, from the copy's commit, unless the checkout has something of its own.
  const company = copies ? companyAt(callerFolder) : null
  const wanted = input.repo?.trim().replace(/\/+$/, "")
  const fromCopy = Boolean(wanted && copies?.has(wanted, company) && (writes ? !ownThere : !(ownThere && REVIEW_JOBS.includes(input.job))))
  let seen = []
  let folder = own
  const lookAgain = async () => {
    seen = copies ? await copies.now(company) : []
    if (!fromCopy) return null
    const copy = seen.find(({ name }) => name === wanted)
    folder = copy.folder ?? own
    return copy.folder || ownThere ? null : copyLine(copy)
  }
  const missing = await lookAgain()
  if (missing) return { content: `Not delegated: there is no folder ${wanted} in ${callerFolder ?? "this session's folder"}, and ghost has no copy of it to work from: ${missing}.` }
  if (input.repo && !fromCopy && !ownThere) return { content: `Not delegated: there is no folder ${input.repo} in ${callerFolder ?? "this session's folder"}.` }
  const inCopy = () => fromCopy && folder !== own
  let tree = null
  // How the checkout stands to the copy, when a job that writes would start behind it; and why it does, if so.
  let stand = null
  const whyBehind = (whose) => tree?.late ?? (stand.own ? `${whose} checkout ${stand.own}` : "this job has no worktree of its own")
  // Settings there that nobody allowed (lib/yes.js), and whether this job works without them.
  // A job with a worktree starts at its top, where a subfolder's do not load.
  const topOf = () => (writes && worktrees ? rootOf(folder) : folder)
  const need = folder !== callerFolder ? needsYes(topOf()) : null
  let left = need

  const leftOut = (what) => (inCopy() ? `That repository's own settings for coding agents (${what.what}) were left out.` : leftNote(what))

  const start = async (pick) => {
    row = pick
    time = timeOn(row)
    if (until && until <= Date.now()) throw new NotDelegated(`the person needed it by ${input.until.trim()}, and it was still waiting in line then`)
    // It may have waited in line, and they may have changed; so may the copies.
    const before = folder
    const gone = await lookAgain()
    if (gone) throw new NotDelegated(gone)
    if (folder !== before) left = null
    if (!left && folder !== callerFolder) left = needsYes(topOf())
    // A review of a branch works in a copy of that branch: its tests run on the change, and nothing it does reaches the branch.
    const at = review && reviewed && worktrees ? reviewed : null
    const makes = (writes && worktrees) || at || left
    stand = writes && seen.length && !inCopy() ? await copies.stand(seen, folder, wanted) : null
    tree = makes ? await makeWorktree(folder, { job: input.job, lane: input.lane, from: stand && !stand.own ? stand : null, ...(at ? { at } : {}) }) : null
    if (!left && !tree?.directory && folder !== callerFolder) left = needsYes(folder)
    if (left && !tree?.directory) throw new NotDelegated(`${left.why}. They can't be left out for one job there: ${tree?.none}`)
    // Where in it the job works: a job that writes code at its top, another in the folder it was sent to.
    const below = tree?.directory && !writes ? path.relative(real(tree.repo), real(folder)) : ""
    // The commit it is made from may have other settings than the ones that were allowed.
    left ??= tree?.directory ? needsYes(tree.directory) : null
    if (left)
      await leaveOut(tree.directory, below).catch((error) => {
        throw new NotDelegated(`${left.why}. They can't be left out for one job there: ${error.message}`)
      })
    const place = tree?.directory ? path.join(tree.directory, below) : folder
    called = names?.next(context.sessionID, input.job) ?? entry.character
    const spec = {
      agent: key,
      model: servers ? servers.ref(row) : { providerID: provider, id: row.model },
      title: displayName(input.job, input.lane, { name: called, topic }),
      metadata: { ghostShift: { job: input.job, lane: input.lane ?? null, name: called, topic, ...(task ? { task } : {}), ...(context.callID ? { call: context.callID } : {}), depth: 1, caller: context.sessionID, model: pickId(row), ...(lab ? { lab: true } : {}), ...(input.private ? { private: true } : {}), ...(writer ? { writer } : {}), ...(tree?.directory ? { worktree: tree.directory, branch: tree.branch } : {}) } },
    }
    // Every job is OpenCode's own child of the caller, so OpenCode counts it as the caller's background work:
    // its answer wakes the caller when it finishes, and `ghost run` waits for it before it exits. OpenCode
    // starts a child in its parent's folder; a job with a worktree of its own is then moved there.
    let childID
    try {
      const created = await ctx.session.create({ ...spec, parentID: context.sessionID })
      childID = created?.id ?? created?.data?.id
      // A job that writes no code, sent to one repository of the Lead's folder, starts in it.
      if (!tree?.directory && folder !== callerFolder) await moveSession(ctx, childID, folder)
      if (tree?.directory && !(await moveSession(ctx, childID, place))) {
        // An OpenCode that cannot move a session: the job runs as a session of the worktree's folder, not a
        // child, and ghost brings its answer back to the caller itself (lib/relay.js).
        await ctx.session.remove?.({ sessionID: childID }).catch(() => {})
        childID = null
        const alone = await ctx.session.create({ ...spec, location: { directory: place } })
        childID = alone?.id ?? alone?.data?.id
        relay?.watch(childID, { caller: context.sessionID, name: name(), from: displayName(input.job, null, { name: called }), job: input.job, tree })
      } else if (tree?.directory && writes) relay?.note(childID, { caller: context.sessionID, tree })
    } finally {
      names?.created(context.sessionID, called, childID)
    }
    await log
      ?.emit(context.sessionID, "job.delegated", {
        child: childID,
        job: input.job,
        lane: input.lane ?? null,
        name: called,
        topic,
        model: pickId(row),
        skipped: row.skipped,
        brief: input,
        ...(writer ? { writer } : {}),
        ...(time ? { minutes: time.minutes, most: time.most } : {}),
        ...(until ? { until: new Date(until).toISOString() } : {}),
        ...(tree?.directory ? { worktree: tree.directory, branch: tree.branch } : {}),
      })
      .catch(() => {})
    const first = copiesNote(seen, inCopy() && !writes ? { start: wanted, own: ownThere ? own : null } : {})
    const text = renderBrief(input, { name: called, time, first }) + (pen.note ? `\n\n${pen.note}` : "") + (note && REVIEW_JOBS.includes(input.job) ? `\n\n${note}` : "") + (tree?.directory ? `\n${writes ? worktreeNote(tree, { copy: inCopy() ? wanted : null, stand, why: stand && whyBehind("the Lead's") }) : `Where you work: ${place}, ${review && reviewed && worktrees ? `a copy of ${reviewed} of your own: run the checks there` : "a copy of the repository at its last commit"}. Commit nothing and push nothing.`}` : stand ? `\nWhere you work: ${folder}, the Lead's own checkout. ${behindNote(stand, whyBehind("the Lead's"))}` : "") + (left ? `\n${leftOut(left)} Say so in your report.` : "")
    translator?.expectMessage(childID, text, "ghost")
    await ctx.session.prompt({ sessionID: childID, text, metadata: ownWords(getJob("lead").name) })
    return childID
  }

  const failed = (error) => {
    if (error instanceof NotDelegated) return `Not delegated: ${error.message}.`
    throw error
  }
  // To the Lead after its call has ended: why a job that waited did not start.
  const tell = async (said) => {
    await ctx.session.synthetic(ghostsNote(context.sessionID, said, { name: [entry.name, called].filter(Boolean).join(" · "), job: input.job }))
  }
  const go = async () => {
    let queued = false
    const starting = (pick) => start(pick.row).catch(async (error) => {
      if (queued && error instanceof NotDelegated) await tell(failed(error))
      throw error
    })
    // How far their plans are, before one of them may take it (at most every five minutes, lib/hub.js).
    if (overflow && !only && !input.private) await room?.look(callerFolder)
    const first = row
    const picks = () => {
      const { rows } = choices()
      return (rows.length ? rows : [first]).map((row) => ({ model: pickId(row), row }))
    }
    const admitted = children ? children.admit(context.sessionID, starting, { picks, minutes: ({ row }) => usually(row)?.middle ?? null, rank: input.asked ? 2 : rank(context.sessionID) }) : { started: start(row) }
    queued = Boolean(admitted.queued)
    if (admitted.queued) {
      const { rows, not } = choices()
      const why = [...rows.filter((other) => children.seat(pickId(other)) !== children.seat(pickId(first))).map((other) => ({ model: pickId(other), why: "its places are taken" })), ...not.map(({ rung, why }) => ({ model: rung, why }))]
      await log?.emit(context.sessionID, "job.queued", { job: input.job, lane: input.lane ?? null, model: pickId(row), place: admitted.queued, running: admitted.running, max: admitted.max, minutes: admitted.minutes, why }).catch(() => {})
      return `Queued ${name()}: ${admitted.running} job${admitted.running === 1 ? " of this session is" : "s of this session are"} already running on ${runsOn(row)} (at most ${admitted.max} at once there now).${why.length ? ` Its other models: ${why.map(({ model, why }) => `${model}, ${why}`).join("; ")}.` : ""} It starts when a place opens${admitted.queued > 1 ? ` (${admitted.queued - 1} ahead of it)` : ""}${admitted.minutes ? `, in about ${admitted.minutes} min` : ""}, and its answer comes back here like the others.${longer()}`
    }
    const childID = await admitted.started
    const place = tree?.directory ? ` in its own worktree ${tree.directory} (branch ${tree.branch})` : writes && worktrees && tree?.none ? ` in ${folder === callerFolder ? "this folder" : folder} (no worktree: ${tree.none}${tree.none === "not a git repository" && !input.repo ? "; when this folder holds several repositories, name the job's with `repo`" : ""})` : ""
    const instead = pickId(row) === pickId(first) ? "" : `, because the places on ${runsOn(first)} are taken`
    const same = wrote && companyOf(pickId(row), models) === wrote ? ` The person named that model, and ${companyName(wrote)} wrote the change too: say so with its verdict.` : ""
    return `Started ${name()} on ${runsOn(row)}${instead}${place} (session ${childID}). Its answer comes back to this session when it finishes, even after your turn ends; carry on meanwhile or end your turn. Do not check on it${tree?.directory && writes ? " (your folder does not show its changes; they are on its branch)" : ""}. When something is missing in it, go on with this same job (continue_job).${same}${longer()}${left ? ` ${leftOut(left)}` : ""}${stand ? (tree?.fresh ? ` It starts from the newest commit of ${stand.name} (${stand.commit.slice(0, 12)}), ${stand.behind} ahead of your checkout, which stays as it is: its change is \`git diff ${stand.commit.slice(0, 12)}...${tree.branch}\`.` : ` It starts at your checkout's commit, which is ${stand.behind} behind the newest of ${stand.name}: ${whyBehind("your")}.`) : ""}${inCopy() && !writes ? ` It reads ${wanted} as it is now, not a checkout in this folder.` : ""}`
  }
  // Somebody is at the screen: they are asked, once for these settings, and only this job waits for the answer.
  // Never for a copy: each commit's is another folder, and the job works without them.
  if (need && !inCopy() && need.state !== "no" && person?.here(caller?.data ?? caller)) {
    void person
      .ask(need, context.sessionID)
      .then((answer) => {
        if (answer) left = needsYes(topOf())
        return go()
      })
      .catch(failed)
      .then((said) => (said.startsWith("Not delegated") ? tell(`${sentence(name())}: ${said}`) : null))
      .catch((error) => console.error(`ghost: a job did not start: ${error.message}`))
    return { content: `${need.root} has settings of its own (${need.what}), and the person at the screen is being asked now whether they may load. ${sentence(name())} starts when they have answered, with them or without, and its answer comes back here like the others; other jobs don't wait for it. Carry on meanwhile or end your turn.` }
  }
  return { content: await go().catch(failed) }
}

class NotDelegated extends Error {}

const leftNote = ({ root, what, state }) =>
  `The settings of ${root} (${what}) were left out, because ${state === "no" ? "the person said no to them" : state === "changed" ? "they are not the ones that were allowed" : "nobody has allowed them"}; the job works from the last commit. \`ghost trust\` in ${root} shows them and allows them.`

export default { id, setup }
