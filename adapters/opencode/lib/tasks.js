// The `tasks` tool: the goal's shared task list (packages/tasks) for the Lead and every job it starts.
//
// The goal is the session that handed the work out: a delegated job's caller, or the session itself for the
// Lead. Its list is stored with that session, next to its event log (<events>/<session>.tasks.json); with no
// events folder it lives in this process's memory. Each change is recorded on the goal session's stream
// (task.added, task.claimed, task.released, task.done), so the control socket's session row, and the phone
// and desktop that read it, show who holds what.
//
// A claim lasts `claimMs` (ghost.json "tasks": { "claimMs": ... }, default 10 minutes) from the holding job's
// last activity: every event the job's session records renews it, at most once every tenth of that time.

import path from "node:path"
import { createHash } from "node:crypto"
import { blankKeys } from "../../../packages/keys/src/index.js"
import { redact } from "../../../packages/session/src/redact.js"
import { fromAgentId } from "../../../packages/jobs/src/index.js"
import { createTaskList, DEFAULT_CLAIM_MS, describeTasks, fileStore, memoryStore, TASKS_INPUT, tasksFileName } from "../../../packages/tasks/src/index.js"

export const TASKS_TOOL = "tasks"

export const TASKS_DESCRIPTION =
  "The shared task list for this session's goal, one list for the Lead and every job it started. " +
  "Lead: when a goal has several pieces that jobs could work on at once, `add` them, then tell each job in its brief to take its work from the list. " +
  "Any job: `claim` a task before you start it (without `task` you get the first open one; you hold one at a time), work only on the task you hold, " +
  "then `done` with a one-line note, or `release` it if you cannot finish. A claim held by a job that goes quiet is given back after a while. `list` shows who holds what."

export { TASKS_INPUT }

export function createTasks({ events = null, log = null, claimMs = DEFAULT_CLAIM_MS, now = Date.now } = {}) {
  // Only the pure tasks.list snapshot, never the locked sweep or a tool invocation.
  // Lookup through publication is synchronous so concurrent callers share one read.
  const reads = new Map()
  const snapshot = (list, scope, fresh) => {
    const at = now()
    const revision = list.revision()
    const hit = reads.get(scope)
    if (!fresh && hit && hit.revision === revision && at >= hit.at && at < hit.until) return hit.content
    reads.delete(scope)
    if (revision === null) return null
    const tasks = list.snapshot()
    let until = at + 30_000
    for (const task of tasks) if (task.state === "claimed") until = Math.min(until, Date.parse(task.until))
    if (!(until > at)) return null // expired claims need the real sweep and its events
    const content = `The task list.\n\n${describeTasks(tasks)}`
    if (Buffer.byteLength(content) <= 8192 && !content.includes("[secret]") && redact(content, 8192) === content && blankKeys(content) === content && list.revision() === revision) {
      if (reads.size >= 64) reads.delete(reads.keys().next().value)
      reads.set(scope, { at, until, revision, content, count: tasks.length, list })
    }
    return content
  }
  const lists = new Map() // goal session -> task list
  const holders = new Map() // holding session -> goal session
  const renewed = new Map() // holding session -> when it was last renewed
  const listFor = (goal) => {
    if (!lists.has(goal)) {
      const store = events ? fileStore(path.join(events, tasksFileName(goal)), goal) : memoryStore(goal)
      lists.set(goal, createTaskList({ store, claimMs, now }))
    }
    return lists.get(goal)
  }
  const record = async (goal, changes) => {
    for (const change of changes ?? []) await log?.emit(goal, change.type, change.data).catch(() => {})
  }

  return {
    listFor,
    // The goal a session works on: a delegated job's caller (OpenCode's parent, or ghost's metadata for a job
    // in a worktree of its own), else the session itself.
    async scopeOf(ctx, { sessionID, agent }) {
      const info = await ctx.session.get({ sessionID }).catch(() => null)
      const data = info?.data ?? info ?? {}
      const goal = data.metadata?.ghostShift?.caller ?? data.parentID ?? sessionID
      const scope = data.id === sessionID && sessionID && agent ? createHash("sha256").update(JSON.stringify([sessionID, agent, goal, data.location, data.permissions])).digest("hex") : null
      return { goal, scope }
    },
    async goalOf(ctx, sessionID) {
      return (await this.scopeOf(ctx, { sessionID })).goal
    },
    async compact(ctx, event) {
      if (!reads.size || !event?.agent || !event.sessionID || !Array.isArray(event.system)) return
      const { scope } = await this.scopeOf(ctx, event)
      const hit = reads.get(scope)
      const at = now()
      if (!hit || at < hit.at || at >= hit.until || hit.list.revision() !== hit.revision) return
      event.system.push({ type: "text", text: `Recent read index: tasks list (count: ${hit.count}). For verification call tasks list with fresh=true. This index is not current evidence.` })
    },
    async execute(ctx, input, context) {
      const { goal, scope } = await this.scopeOf(ctx, context)
      const list = listFor(goal)
      const holder = { session: context.sessionID, job: fromAgentId(String(context.agent ?? ""))?.job ?? String(context.agent ?? "job") }
      const action = input?.action
      let result
      if (action === "list") {
        if (scope && Object.keys(input).every((key) => key === "action" || key === "fresh")) {
          const content = snapshot(list, scope, input.fresh)
          if (content !== null) return { content }
        }
        result = list.list()
      } else if (action === "add") result = list.add(input.titles ?? [], { by: holder.job })
      else if (action === "claim") result = list.claim(holder, input.task || null)
      else if (action === "done") result = input.task ? list.done(holder, input.task, { note: input.note ?? null }) : { ok: false, text: "Say which task is done (`task`).", changes: [], tasks: [] }
      else if (action === "release") result = input.task ? list.release(holder, input.task) : { ok: false, text: "Say which task to release (`task`).", changes: [], tasks: [] }
      else return { content: `Unknown action "${action}": use list, add, claim, done or release.` }
      if (result.changes?.some((change) => change.type === "task.claimed" && change.data.session === holder.session)) holders.set(holder.session, goal)
      await record(goal, result.changes)
      return { content: `${result.text}\n\n${describeTasks(result.tasks)}` }
    },
    // Any event a holding job's session records is a sign of life: its claims last claimMs from now.
    async activity(event) {
      const goal = holders.get(event?.session)
      if (!goal || String(event.type).startsWith("task.")) return
      const at = now ? now() : Date.now()
      if (at - (renewed.get(event.session) ?? 0) < claimMs / 10) return
      renewed.set(event.session, at)
      const result = listFor(goal).renew(event.session)
      if (!result.ok) {
        holders.delete(event.session)
        renewed.delete(event.session)
      }
      await record(goal, result.changes)
    },
  }
}
