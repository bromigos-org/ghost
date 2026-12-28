// A turn that a message from the company's lab began (packages/talk lab.js) gets no more than ASK mode gives: every edit,
// every shell command and every monitor waits for the person, whatever the session's own mode or rules allow. Reading goes
// on as ever. A helper started in such a turn is under the same rule.
//
// Whose turn it is comes from the session's log, so a ghost that just started knows it too. It is the lab's from the moment
// its message came until the model has the person's next one, or until the turn ended well and had only read: then what
// the session does next (a helper of the person's own work is back) is the person's work again.
//
// Nobody there to say yes: after UNANSWERED_MS the request is turned down, so a ghost's question at night doesn't hold up
// the person's own work until morning.

import { actionOf } from "../../../packages/jobs/src/index.js"
import { askRules } from "./permissions.js"

export const UNANSWERED_MS = 10 * 60_000
const LAB = new Set(["ghost", "vector", "member"])
// What leaves nothing behind that could go on after the turn (a list of things to do would).
const ONLY_READ = new Set(["read", "glob", "grep", "list", "question", "webfetch", "websearch", "message_session"])

// true: the lab's; false: the person's; null: neither has written here (a helper's session).
export function labHolds(events) {
  const waiting = new Map() // inbox id -> from the lab?
  let held = false
  let did = false // more than reading, in the lab's turn
  let person = false
  const take = (lab) => {
    if (lab && !held) [held, did] = [true, false]
    if (!lab) [held, person] = [false, true]
  }
  for (const { type, actor, data } of events) {
    if (type === "message.user" && actor !== "ghost") {
      const lab = Boolean(data?.by) && LAB.has(data.sender)
      if (data?.by && !lab) continue // another program here frees nothing
      if (data?.inbox) waiting.set(data.inbox, lab)
      else take(lab)
    } else if (type === "message.taken" && waiting.has(data?.inbox)) {
      if (data.read) take(waiting.get(data.inbox))
      // They are given out in order: one that came before it and never was is lost.
      for (const id of [...waiting.keys()]) {
        waiting.delete(id)
        if (id === data.inbox) break
      }
    } else if (type === "tool.started" && held) did ||= !ONLY_READ.has(actionOf(data?.tool))
    else if (type === "run.ended" && data?.outcome === "succeeded" && !did) held = false
  }
  if (held || [...waiting.values()].includes(true)) return true
  return person ? false : null
}

// events(session): its log. metadata(session): what ghost wrote on it when it made it (`lab`: started in a lab's turn).
// deny(session, request, why): turns a request down, when it still waits.
export function createLabTurn({ events, metadata = async () => null, deny = async () => {}, afterMs = UNANSWERED_MS }) {
  const timers = new Map()
  const drop = (request) => (clearTimeout(timers.get(request)), timers.delete(request))
  const labTurn = {
    // What can't be found out is the lab's: a yes too many asked for, never one too few.
    async holds(session) {
      try {
        const own = labHolds(events(session))
        return own ?? (await metadata(session))?.lab === true
      } catch {
        return true
      }
    },
    // OpenCode's permission "evaluate" hook, after the denies.
    guard: async (event) => {
      if (event?.effect !== "allow" || !["edit", "shell", "monitor"].includes(event.action)) return
      if (await labTurn.holds(event.sessionID)) event.effect = "ask"
    },
    // The rules a monitor's command is decided by.
    rules: async (session, rules) => ((await labTurn.holds(session)) ? askRules(rules) : rules),
    // The session's events, as they come.
    async seen({ type, session, data }) {
      if (type === "permission.answered") return drop(data?.request_id)
      if (type !== "permission.asked" || !(await labTurn.holds(session))) return
      const timer = setTimeout(() => {
        timers.delete(data.request_id)
        void deny(session, data.request_id, "Nobody was there to allow it, and it was asked for in a turn a message from your company's lab began. Go on without it, and say so in your answer.").catch(() => {})
      }, afterMs)
      timer.unref?.()
      timers.set(data.request_id, timer)
    },
    stop: () => [...timers.keys()].forEach(drop),
  }
  return labTurn
}
