// Behaviour 7: the loop guard for unattended runs. The rules are ghost's own (packages/guard), the same
// detector the bench measured: the same tool call with the same input 3 times in a row, the same failure 3
// times in a row, or 5 runs in a row that used no tool.
//
// By default (`mode: "stop_first"`) the first confirmed loop ends the run: that call is refused, every
// later call in the session is refused with the reason, and the session is interrupted
// (ctx.session.interrupt, as ghost's own guard does in adapters/opencode/lib/guard.js). On the lab's model
// that lost no passes and used about 28% fewer tokens (the b2 bench, ghost#26; 17 of its 30 cases could be
// scored). `mode: "redirect"` tells the model to change approach at the first loop and ends the run at the
// next; there is no stronger model to move to here, so it never escalates. `mode: "off"` (or
// `loopGuard: false`) leaves loops alone.
//
// Each act is said once on stderr, starting `opencode-layer:`, so the caller can tell a guard stop from
// any other end. Claim checks stay in ghost's own plugin: they need the session's check runs.

import { createGuard, guardMessage } from "../../packages/guard/src/index.js"
import { appendText, errorMessage, MARK, withErrorMessage } from "./util.js"

const WHAT = {
  repeat_call: (tool, count) => `made the same ${tool} call with the same input ${count} times in a row`,
  repeat_failure: (tool, count) => `hit the same ${tool} failure ${count} times in a row`,
  no_progress: (_tool, count) => `went ${count} runs in a row with no tool use`,
}

export const STOPPED = (what) =>
  `${MARK} This run is stopped: it ${what}, which is a loop. Make no more tool calls. Answer with a short summary of what is done, what is left, and what blocked you.`

export function loopGuard(options, _tools, host) {
  const { enabled: _enabled, ...rest } = options
  // No stronger model to move to inside one run: redirect mode redirects once, then stops.
  const guard = createGuard({ ...rest, escalate: false, claims: false })
  let seq = 0
  const observe = (sessionID, type, data, actor = "agent") => guard.observe({ session: String(sessionID ?? ""), seq: ++seq, type, data, actor })

  async function stop(event, state, action) {
    const what = WHAT[action.kind](action.tool, action.count)
    state.loopStopped = STOPPED(what)
    host.notice(`loop:${event.sessionID}`, `loop guard (${guard.settings.mode}) stopped the run: it ${what}.`)
    if (host.interrupt) await host.interrupt(event.sessionID)
  }

  // What the guard says about one event: a stop ends the run; a redirect is a note for the model.
  async function act(event, state, actions) {
    for (const action of actions) {
      if (action.type !== "loop") continue
      if (action.action === "stop") {
        await stop(event, state, action)
        return null
      }
      host.notice(`redirect:${event.sessionID}:${seq}`, `loop guard (${guard.settings.mode}) redirected the run: it ${WHAT[action.kind](action.tool, action.count)}.`)
      return `${MARK} ${guardMessage(action)}`
    }
    return null
  }

  return {
    async before(event, state) {
      if (state.loopStopped) throw new Error(state.loopStopped)
      const note = await act(event, state, observe(event.sessionID, "tool.started", { call: event.id, tool: event.tool, summary: inputKey(event.input) }))
      if (state.loopStopped) throw new Error(state.loopStopped)
      if (note) state.loopNote = note
    },

    async after(event, state) {
      if (state.loopStopped) return
      const ok = event.status === "completed"
      const note = (await act(event, state, observe(event.sessionID, "tool.finished", { call: event.id, tool: event.tool, ok, error: ok ? null : errorMessage(event.error) }))) ?? state.loopNote
      state.loopNote = null
      const said = state.loopStopped ?? note
      if (!said) return
      if (ok) event.result = appendText(event.result, said)
      else event.error = withErrorMessage(event.error, `${said}\n\n${errorMessage(event.error)}`)
    },

    async idle(event, state) {
      // `again`: a run that ended before, looked at once more; it is counted already.
      if (state.loopStopped || event.again) return
      const waiting = (event.background ?? []).some((work) => work && work.sessionID === event.sessionID)
      if (waiting) return
      const actions = observe(event.sessionID, "run.ended", { outcome: "succeeded" }, "engine")
      observe(event.sessionID, "run.started", {}, "engine")
      await act(event, state, actions)
    },
  }
}

// The same call is the same tool with the same input, whatever order its keys came in.
export function inputKey(input) {
  const sorted = (value) =>
    Array.isArray(value) ? value.map(sorted) : value && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])])) : value
  try {
    return JSON.stringify(sorted(input ?? null))
  } catch {
    return String(input)
  }
}
