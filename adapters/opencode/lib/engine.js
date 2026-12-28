// The control socket's engine for OpenCode 2: the acts a remote client asks for, done through OpenCode's
// plugin API (ctx.session, ctx.permission, ctx.vcs). The control package has already checked the request,
// including that a permission answer is one of the options ghost offered.
//
// Permission answers:
//   once    ctx.permission.reply(decision "once")
//   always  a session-only rule for this exact action and resource (ctx.session.update with the session's
//           rules plus the new allow), then decision "once". OpenCode's own "always" would save an approval
//           for the whole project, so ghost never sends it.
//   deny    decision "reject". OpenCode rejects the session's other waiting requests with it, which is why
//           the option's label says so.

import { openedFor } from "./opened.js"
import { sendersMessage } from "./senders.js"
import { firstLine } from "../../../packages/session/src/sender.js"
import { beforeWaking, needsYes } from "./yes.js"
import { paneHere } from "../../../packages/herdr/src/index.js"
import { agentId, chainFor, pickId, policyOf } from "../../../packages/jobs/src/index.js"
import { redactDeep } from "../../../packages/session/src/index.js"
import { askRules, hardDenyAskRules, permissionRules } from "./permissions.js"

const idOf = (value) => value?.id ?? value?.data?.id

// Why a job cannot start here, in words a person can act on: which job, which roles its chain needs, and
// that a model named in the request is not enough.
export function unavailableText({ job, lane, jobName, model = null, down = false }) {
  const name = `the ${jobName}${lane && lane !== "standard" ? ` (${lane} lane)` : ""}`
  if (down) return `${name} cannot start now: every model in its chain is on a plan that ran out or a server that is down. ghost carries on when one is back.`
  const roles = [...new Set(chainFor(job, lane ? { lane } : {}).filter((rung) => !rung.startsWith("CC:")))]
  const engines = chainFor(job, lane ? { lane } : {}).filter((rung) => rung.startsWith("CC:"))
  return [
    `${name} has no live agent on this machine: none of its chain's roles (${roles.join(", ") || "none"}) maps to a model this ghost can reach${engines.length ? `, and the Claude Code rungs (${engines.join(", ")}) need your own Claude Code, signed in and connected (ghost.json "claude": true)` : ""}.`,
    model ? `Naming a model (${model}) does not start a job without one.` : null,
    `Map one of those roles to a model in ghost.json "models", e.g. { "models": { "${roles[0] ?? "local"}": "<model id>" } }; ghost doctor --models shows what each job runs on.`,
  ]
    .filter(Boolean)
    .join(" ")
}

export function createOpenCodeEngine({ hub, opened = openedFor() }) {
  const ctx = () => hub.ctx()
  const translator = hub.translator

  // OpenCode's plugin API has session.form (answer a question) from 2.4.5; on older builds a question can
  // only be answered at the machine.
  const canAnswerQuestions = () => typeof ctx()?.session?.form?.reply === "function"
  // An MCP server's question is a "global" form in OpenCode, which its plugin API cannot answer (2.4.5).
  const machineOnly = () => Object.assign(new Error("an MCP server's question is answered at the machine, on OpenCode's own screen"), { code: "unavailable" })
  const noQuestions = () => Object.assign(new Error("this OpenCode cannot answer questions from a plugin (needs 2.4.5 or later); answer it at the machine"), { code: "unavailable" })

  const folderOf = async (session) => (await ctx().session.get({ sessionID: session }).catch(() => null))?.location?.directory ?? null

  // The session on the screen, made as the screen makes it: the Lead's, with no rules but its own. One that is there stays as it is.
  async function makeOpened(text) {
    if (await ctx().session.get({ sessionID: opened.session }).catch(() => null)) return
    const need = needsYes(opened.folder)
    if (need) throw Object.assign(new Error(need.why), { code: "unavailable" })
    const key = agentId("lead")
    const row = hub.fallover ? hub.fallover.current("lead", undefined, hub.live().get(key)) : hub.live().get(key)
    if (!row) throw Object.assign(new Error(unavailableText({ job: "lead", jobName: "Lead", down: Boolean(hub.live().get(key)) })), { code: "unavailable" })
    const model = hub.servers?.ref(row) ?? { providerID: hub.provider, id: row.model }
    await ctx().session.create({ id: opened.session, agent: key, model, title: `Lead: ${firstLine(text)}`.slice(0, 80), location: { directory: opened.folder } })
  }

  return {
    info: () => ({ name: "opencode", version: ctx().app?.version ?? null, answers_questions: canAnswerQuestions() }),

    async owns(session) {
      if (translator.known.has(session)) return true
      // A session this process has not seen since it started: adopt it only if the ghost that ran it is gone.
      if (await hub.ownedElsewhere(session)) return false
      return session === opened?.session || Boolean(await ctx().session.get({ sessionID: session }).catch(() => null))
    },

    async startSession({ folder, job, lane, model, mode, text, from, title, jobName, hardDenies = "deny", guard }) {
      const key = agentId(job, lane)
      // A plan that is out or a server that is down is skipped for a new session too.
      const row = hub.fallover ? hub.fallover.current(job, lane, hub.live().get(key)) : hub.live().get(key)
      // No live agent, no session: naming a model does not register the job's agent, and a session on an agent
      // OpenCode does not have runs a step or two and dies "Agent not found" (the bench's b2, 2026-12-11).
      if (!row) throw Object.assign(new Error(unavailableText({ job, lane, jobName, model, down: Boolean(hub.live().get(key)) })), { code: "unavailable" })
      const need = needsYes(folder)
      if (need) throw Object.assign(new Error(need.why), { code: "unavailable" })
      const policy = policyOf(job, hub.jobs ?? {})
      const asks = hardDenies === "ask" ? hardDenyAskRules(policy) : []
      const rules = [...(mode === "ask" ? askRules(permissionRules(policy, { delegateTool: hub.tool })) : []), ...asks]
      const permissions = rules.length ? rules : undefined
      const created = await ctx().session.create({
        agent: key,
        model: model ? (hub.servers ? hub.servers.refOf(model) : { providerID: hub.provider, id: model }) : (hub.servers?.ref(row) ?? { providerID: hub.provider, id: row.model }),
        title: (title ?? `${jobName}: ${firstLine(text)}`).slice(0, 80),
        location: { directory: folder },
        ...(permissions ? { permissions } : {}),
        metadata: { ghostShift: { job, lane: lane ?? null, mode, hardDenies: asks.length ? "ask" : "deny", startedBy: "remote" } },
      })
      const session = idOf(created)
      if (permissions) translator.rules.set(session, permissions)
      // The loop guard's mode for this session alone, before its first message (packages/guard GUARD_MODES).
      const guarding = hub.guard ? (guard ? hub.guard.setMode(session, guard) : hub.guard.guard.settings.mode) : "off"
      if (from) await ctx().session.synthetic(sendersMessage(session, text, from))
      else {
        translator.expectMessage(session, text, "remote")
        await ctx().session.prompt({ sessionID: session, text })
      }
      return { session, job, model: model ?? pickId(row), mode, hard_denies: asks.length ? "ask" : "deny", guard: guarding }
    },

    // What a session of ghost's own that stands for a mirrored Claude Code or Codex one runs as: the Lead,
    // on its live model, in ASK mode.
    nativeSpec({ job = "lead", sourceModel = null } = {}) {
      const key = agentId(job)
      const row = hub.fallover ? hub.fallover.current(job, undefined, hub.live().get(key)) : hub.live().get(key)
      const permissions = askRules(permissionRules(policyOf(job, hub.jobs ?? {}), { delegateTool: hub.tool }))
      return {
        agent: key,
        model: row ? (hub.servers?.ref(row) ?? { providerID: hub.provider, id: row.model }) : null,
        permissions,
        sourceModel,
        metadata: { job, lane: null, mode: "ask", hardDenies: "deny", startedBy: "ghost" },
      }
    },

    // A session's info, or null when it is gone.
    async sessionInfo(session) {
      const info = await ctx().session.get({ sessionID: session }).catch(() => null)
      return info?.data ?? info ?? null
    },

    async retitle(session, title) {
      await ctx().session.update({ sessionID: session, title })
    },

    // A session the control socket hands out before OpenCode has run anything in it (a continued Claude
    // Code or Codex session, imported with its history): give it its event stream now.
    async track(session) {
      await translator.track(session)
    },

    async steer(steer) {
      if (steer.kind === "message" && steer.session === opened?.session) await makeOpened(steer.text)
      // Its stream starts with session.started even when a steer is the first thing that happens in it.
      await translator.track(steer.session)
      if (steer.kind === "message") {
        const info = await ctx().session.get?.({ sessionID: steer.session }).catch(() => null)
        const folder = (info?.data ?? info)?.location?.directory
        const line = folder && !hub.loaded?.(folder) ? await beforeWaking(folder) : null
        if (line) steer = { ...steer, text: `${steer.text}\n\n${line}` }
      }
      if (steer.kind === "message" && !steer.by) translator.expectMessage(steer.session, steer.text, "remote")
      await hub.applySteer(steer)
    },

    async pendingPermission(session, requestId) {
      const pending = translator.permissions.get(requestId)
      if (!pending || pending.session !== session) return null
      const live = await ctx().permission.get({ sessionID: session, requestID: requestId }).catch(() => null)
      if (!live) {
        translator.permissions.delete(requestId)
        return null
      }
      return { ...pending.offered, request: pending.request }
    },

    async replyPermission({ session, request_id, option, message }) {
      const pending = translator.permissions.get(request_id)
      translator.answering(request_id, "remote", option)
      if (option === "always") {
        const current = translator.rules.get(session) ?? []
        const added = pending.request.resources.map((resource) => ({ action: pending.request.action, resource, effect: "allow" }))
        const next = [...current, ...added]
        await ctx().session.update({ sessionID: session, permissions: next })
        translator.rules.set(session, next)
      }
      const decision = option === "deny" ? "reject" : "once"
      await ctx().permission.reply({ sessionID: session, requestID: request_id, decision, ...(message ? { message } : {}) })
      return { option, reply: decision, ...(option === "always" ? { saved: "this session only" } : {}) }
    },

    async pendingQuestion(session, requestId) {
      const pending = translator.questions.get(requestId)
      return pending && (pending.sessions ?? [pending.session]).includes(session) ? pending.offered : null
    },

    async replyQuestion({ session, request_id, answers }) {
      if (!canAnswerQuestions()) throw noQuestions()
      const pending = translator.questions.get(request_id)
      if (pending?.machineOnly) throw machineOnly()
      const answer = Object.fromEntries(
        Object.entries(answers).map(([key, value]) => {
          const map = pending.values[key] ?? {}
          const pick = (label) => map[label] ?? label
          return [key, Array.isArray(value) ? value.map(pick) : pick(value)]
        }),
      )
      translator.answering(request_id, "remote")
      await ctx().session.form.reply({ sessionID: session, formID: request_id, answer })
      return { answered: request_id }
    },

    async cancelQuestion({ session, request_id, message }) {
      if (!canAnswerQuestions()) throw noQuestions()
      if (translator.questions.get(request_id)?.machineOnly) throw machineOnly()
      translator.answering(request_id, "remote")
      await ctx().session.form.cancel({ sessionID: session, formID: request_id, ...(message ? { message } : {}) })
      return { cancelled: request_id }
    },

    async diff(session) {
      const folder = await folderOf(session)
      const host = hub.ctxFor(folder)
      const diff = await host.vcs.diff({ mode: "working", context: 3 })
      return { session, folder, diff: redactDeep(diff?.data ?? diff, 200_000) }
    },

    async attachInfo(session) {
      const folder = await folderOf(session)
      const at = paneHere() // null in tmux, where the session may be shown in any pane, or in none
      return {
        session,
        folder,
        pid: process.pid,
        herdr: at ? { pane: at.pane, tab: at.tab, workspace: at.workspace } : null,
        // Without a pane the session runs headless in this ghost; open it in a terminal with this command.
        command: folder ? ["ghost", folder, "--session", session] : null,
      }
    },
  }
}
