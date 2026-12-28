// In a turn that a message from the company's lab began (packages/talk lab.js) everything waits for the person, whatever the
// session's own mode or rules allow, except what is known to only read. A tool nobody knows waits too. A helper started in
// such a turn is under the same rule, so starting one (`delegate`) and the task list don't wait. Nor does going on with one
// (`continue_job`); with a helper of the person's own work it does: that one is not under the rule, and would do the lab's words
// unasked.
//
// OpenCode's own tools and every MCP tool ask OpenCode's permissions themselves, each call by itself, also from a script
// (the `execute` tool): `guard` turns their yes into a question. A plugin's tool, ghost's own `ticket` too, asks nobody:
// `before` asks for it. So a script starts without a question, and stops at its first call that isn't known to only read.
//
// One call that changes something goes without a question: the Lead's start of a builder that ghost has just signed as the
// Lead's own act on such a message (lib/ownerproof.js, `on`). What is not signed so, asks: another job's start, one on a
// member's message, a steer, a stop, a queue call.
//
// Whose turn it is comes from the session's log, so a ghost that just started knows it too. It is the lab's from the moment
// its message came until the model has the person's next one, or until the turn ended well and had only read: then what
// the session does next (a helper of the person's own work is back) is the person's work again.
//
// Nobody there to say yes: after UNANSWERED_MS the request is turned down, so a ghost's question at night doesn't hold up
// the person's own work until morning.

import { actionOf, mcpAction } from "../../../packages/jobs/src/index.js"
import { byAutomation } from "../../../packages/account/src/said.js"
import { askRules } from "./permissions.js"

export const UNANSWERED_MS = 10 * 60_000
const LAB = new Set(["ghost", "vector", "member"])
// What leaves nothing behind that could go on after the turn (a list of things to do would).
const ONLY_READ = new Set(["read", "glob", "grep", "list", "question", "webfetch", "websearch", "message_session"])
// external_directory: where a call reaches, asked beside the call's own question.
const FREE = new Set([...ONLY_READ, "delegate", "tasks", "todowrite", "external_directory"])
// They ask for themselves, and say what for better than ghost could: a file, a command. A script's calls each do.
const ASKS_ITSELF = new Set(["edit", "shell", "monitor", "execute"])

// The MCP tools that only read, as the person listed them in ghost.json: { "<server>": ["<tool>", ...] }.
const readsOf = (mcp) => new Set(Object.entries(mcp).flatMap(([server, tools]) => tools.map((tool) => mcpAction(server, tool))))

// true: the lab's; false: the person's; null: neither has written here (a helper's session).
export function labHolds(events, reads = new Set()) {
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
      if ((data?.by || byAutomation(data?.inbox)) && !lab) continue // another program here frees nothing
      if (data?.inbox) waiting.set(data.inbox, lab)
      else take(lab)
    } else if (type === "message.taken" && waiting.has(data?.inbox)) {
      if (data.read) take(waiting.get(data.inbox))
      // They are given out in order: one that came before it and never was is lost.
      for (const id of [...waiting.keys()]) {
        waiting.delete(id)
        if (id === data.inbox) break
      }
    } else if (type === "tool.started" && held) did ||= !ONLY_READ.has(actionOf(data?.tool)) && !reads.has(data?.tool)
    else if (type === "run.ended" && data?.outcome === "succeeded" && !did) held = false
  }
  if (held || [...waiting.values()].includes(true)) return true
  return person ? false : null
}

// events(session): its log. metadata(session): what ghost wrote on it when it made it (`lab`: started in a lab's turn).
// deny(session, request, why): turns a request down, when it still waits. mcp: the MCP tools that only read (readsOf).
export function createLabTurn({ events, metadata = async () => null, deny = async () => {}, mcp = {}, afterMs = UNANSWERED_MS }) {
  const timers = new Map()
  const reads = readsOf(mcp)
  const scripts = new Set() // the messages whose script began in a lab's turn: its later calls stay the lab's
  const allowed = new Map() // session, message and tool -> calls `before` let through, which OpenCode asks about again
  const started = new Set() // session and call id of a start ghost signed as the Lead's own act
  const place = (session, message, action) => `${session} ${message} ${action}`
  const free = (action, metadata) => (FREE.has(action) || reads.has(action)) && !(action === "webfetch" && !["GET", "HEAD"].includes(String(metadata?.method ?? "GET").toUpperCase()))
  const held = async (session, message) => scripts.has(message) || labTurn.holds(session)
  const startedByLab = async (helper) => (await Promise.resolve(metadata(String(helper ?? "").trim())).catch(() => null))?.lab === true
  const drop = (request) => (clearTimeout(timers.get(request)), timers.delete(request))
  const labTurn = {
    // What can't be found out is the lab's: a yes too many asked for, never one too few.
    async holds(session) {
      try {
        const own = labHolds(events(session), reads)
        return own ?? (await metadata(session))?.lab === true
      } catch {
        return true
      }
    },
    // OpenCode's permission "evaluate" hook, after the denies.
    guard: async (event) => {
      if (event?.effect !== "allow" || free(event.action, event.metadata)) return
      const message = event.source?.messageID
      if (!(await held(event.sessionID, message))) return
      const key = place(event.sessionID, message, event.action)
      const calls = event.metadata?.labTurn ? 0 : (allowed.get(key) ?? 0)
      if (calls) allowed.set(key, calls - 1)
      else event.effect = "ask"
    },
    // OpenCode's tool "execute.before" hook, after ghost's others. ask(request): that OpenCode's ctx.permission.assert,
    // which throws when the answer is no.
    before: (ask) => async (event) => {
      const action = actionOf(event?.tool)
      const { sessionID, messageID } = event
      const leads = started.delete(`${sessionID} ${event.id}`) || (action === "continue_job" && (await startedByLab(event.input?.session)))
      if (free(action) || (ASKS_ITSELF.has(action) && action !== "execute") || !(await held(sessionID, messageID))) return
      if (action === "execute") return void (messageID && scripts.add(messageID))
      if (!leads && typeof ask !== "function") throw new Error(`A message from your company's lab began this turn, and ${action} can't be asked for here. Go on without it, and say so in your answer.`)
      if (!leads) await ask({ sessionID, agent: event.agent, action, resources: ["*"], metadata: { input: event.input ?? {}, labTurn: true }, source: { type: "tool", messageID, id: event.id } })
      const key = place(sessionID, messageID, action)
      allowed.set(key, (allowed.get(key) ?? 0) + 1)
    },
    // ghost signed this very call, a start, as the Lead's own act (the hook before `before`).
    signed: (session, call) => void (call && started.add(`${session} ${call}`)),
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
