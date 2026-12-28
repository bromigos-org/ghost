// Behaviour 1 (LAYER-SPEC A1): keep going while the model's own todo list has open items.
//
// The todo list is whatever the model last sent to `todowrite` (core/src/tool/plugin/todo.ts:12-22:
// `{ todos: [{ content, status }] }`, status pending | in_progress | completed | cancelled), seen in
// tool `execute.after`. When a session's run ends (the documented `session.execution.succeeded` event,
// read in lib/idle-watch.js), a synthetic message starts the next run. A plugin that always admits input
// must bound its own loop, so this one stops after
// `maxIdleWithoutProgress` idles in a row with nothing done, or `maxInjections` reminders. Both counts start anew when the
// person or another session writes, and when work was done since: an item of the list closed, or a file changed. Another
// kind of tool call is no such work, or a model that reads one file after each reminder would never be let go.

import { hasTool, MARK } from "./util.js"

const OPEN = new Set(["pending", "in_progress"])

export function todoContinuation(options, tools, host) {
  const anew = (state) => Object.assign(state, { stopped: false, injections: 0, idleWithoutProgress: 0 })
  return {
    message: (event, state) => void anew(state),

    after(event, state) {
      // Any finished tool call is progress; a todowrite also replaces the list we watch.
      state.progress = true
      if (event.status !== "completed") return
      if ([tools.write, tools.edit, tools.patch].some((names) => hasTool(names, event.tool))) anew(state)
      if (!hasTool(tools.todo, event.tool)) return
      const todos = todosOf(event)
      if (!todos) return
      const closed = todos.filter((todo) => !OPEN.has(todo.status)).length
      if (closed > state.closed) anew(state)
      Object.assign(state, { todos, closed })
    },

    async idle(event, state) {
      if (state.stopped) return
      // Whatever it waits for wakes it: its own shells and subagents, and what ghost knows of (a monitor, a job in
      // line, a session it asked). This runs again then, or when that is gone (lib/idle-watch.js).
      const waiting = (event.background ?? []).some((work) => work && work.sessionID === event.sessionID)
      if (waiting) return
      const open = state.todos.filter((todo) => OPEN.has(todo.status))
      if (open.length === 0) {
        state.idleWithoutProgress = 0
        state.progress = false
        return
      }
      state.idleWithoutProgress = state.progress ? 0 : state.idleWithoutProgress + 1
      state.progress = false
      if (state.idleWithoutProgress >= options.maxIdleWithoutProgress || state.injections >= options.maxInjections) {
        state.stopped = true
        state.stops += 1
        const why =
          state.injections >= options.maxInjections
            ? `${state.injections} reminders sent, the most allowed`
            : `${state.idleWithoutProgress} idles in a row with nothing done`
        host.notice(
          `todo-stop:${event.sessionID}:${state.stops}`,
          `stopped reminding about ${open.length} open todo${open.length === 1 ? "" : "s"} (${why}); the run may end with them open.`,
        )
        host.log("todo continuation stopped", {
          sessionID: event.sessionID,
          injections: state.injections,
          idleWithoutProgress: state.idleWithoutProgress,
        })
        return
      }
      state.injections += 1
      await host.synthetic({
        sessionID: event.sessionID,
        text: continuationText(open, options.maxListed),
        description: `${MARK} continue: ${open.length} open todo${open.length === 1 ? "" : "s"}`,
        metadata: { source: "opencode-layer", kind: "todo-continuation", injection: state.injections },
      })
    },
  }
}

function todosOf(event) {
  const candidates = [event.input?.todos, event.result?.metadata?.todos, event.result?.output?.todos]
  const list = candidates.find(Array.isArray)
  if (!list) return undefined
  return list
    .filter((todo) => todo && typeof todo === "object")
    .map((todo) => ({ content: String(todo.content ?? ""), status: String(todo.status ?? "pending") }))
}

export function continuationText(open, maxListed = 12) {
  const shown = open.slice(0, maxListed)
  const more = open.length - shown.length
  return [
    "continue: these todos are still open:",
    ...shown.map((todo) => `- [${todo.status.replace("_", " ")}] ${todo.content}`),
    ...(more > 0 ? [`- …and ${more} more`] : []),
    "Work on the next one now. Mark each one completed in the todo list as soon as it is done. If one cannot be done, mark it cancelled and say why.",
  ].join("\n")
}
