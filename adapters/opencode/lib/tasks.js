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
import { fromAgentId } from "../../../packages/jobs/src/index.js"
import { createTaskList, DEFAULT_CLAIM_MS, describeTasks, fileStore, memoryStore, TASKS_INPUT, tasksFileName } from "../../../packages/tasks/src/index.js"

export const TASKS_TOOL = "tasks"

export const TASKS_DESCRIPTION =
  "The shared task list for this session's goal, one list for the Lead and every job it started. " +
  "Lead: when a goal has several pieces that jobs could work on at once, `add` them, then tell each job in its brief to take its work from the list. " +
  "Any job: `claim` a task before you start it (without `task` you get the first open one; you hold one at a time), work only on the task you hold, " +
  "then `done` with a one-line note, or `release` it if you cannot finish. A claim held by a job that goes quiet is given back after a while. `list` shows who holds what."

export { TASKS_INPUT }

export function createTasks({ events = null, log = null, claimMs = DEFAULT_CLAIM_MS, now, mayEnd = () => null } = {}) {
  const lists = new Map() // goal session -> task list
  const holders = new Map() // holding session -> goal session
  const renewed = new Map() // holding session -> when it was last renewed
  const listFor = (goal) => {
    if (!lists.has(goal)) {
      const store = events ? fileStore(path.join(events, tasksFileName(goal)), goal) : memoryStore(goal)
      lists.set(goal, createTaskList({ store, claimMs, ...(now ? { now } : {}) }))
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
    async goalOf(ctx, sessionID) {
      const info = await ctx.session.get({ sessionID }).catch(() => null)
      const data = info?.data ?? info ?? {}
      return data.metadata?.ghostShift?.caller ?? data.parentID ?? sessionID
    },
    async execute(ctx, input, context) {
      const goal = await this.goalOf(ctx, context.sessionID)
      const list = listFor(goal)
      const holder = { session: context.sessionID, job: fromAgentId(String(context.agent ?? ""))?.job ?? String(context.agent ?? "job") }
      const action = input?.action
      let result
      // A job whose file was not written hears that first (lib/notool.js).
      const not = action === "done" && goal !== context.sessionID ? mayEnd(context.sessionID, input.note) : null
      if (not) return { content: `${not}\n\n${describeTasks(list.list().tasks)}` }
      if (action === "list") result = list.list()
      else if (action === "add") result = list.add(input.titles ?? [], { by: holder.job })
      else if (action === "claim") result = list.claim(holder, input.task || null)
      else if (action === "done") result = input.task ? list.done(holder, input.task, { note: input.note ?? null }) : { ok: false, text: "Say which task is done (`task`).", changes: [], tasks: [] }
      else if (action === "release") result = input.task ? list.release(holder, input.task) : { ok: false, text: "Say which task to release (`task`).", changes: [], tasks: [] }
      else return { content: `Unknown action "${action}": use list, add, claim, done or release.` }
      if (result.changes?.some((change) => change.type === "task.claimed" && change.data.session === holder.session)) holders.set(holder.session, goal)
      await record(goal, result.changes)
      return { content: `${result.text}\n\n${describeTasks(result.tasks)}` }
    },
    // What a session marked done, open again: [task].
    async reopen(goal, session) {
      const result = listFor(goal).reopen(session)
      await record(goal, result.changes)
      return result.reopened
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
