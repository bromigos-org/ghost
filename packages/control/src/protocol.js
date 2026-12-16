// The control protocol, independent of the transport and of the engine. One request, one response:
//   request   { id, method, params }
//   response  { id, ok: true, result }  or  { id, ok: false, error: { code, message } }
// `events.follow` answers once and then pushes { id, event } lines until the connection closes.
//
// The engine (an adapter, such as the OpenCode one) does the acts; this file checks every request first,
// including that a remote answer picks only an option ghost offered for that request.

import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { GUARD_MODES } from "../../guard/src/index.js"
import { getJob, JOB_IDS } from "../../jobs/src/index.js"
import { EVENT_SCHEMA, STEER_SCHEMA, validateSteer } from "../../session/src/index.js"
import { checkPermissionAnswer, checkQuestionAnswer } from "./permission.js"
import { followEvents, listSessions, readEvents, sessionInfo } from "./store.js"

export const PROTOCOL = "ghost-shift.control/1"
export const METHODS = [
  "hello",
  "sessions.list",
  "sessions.continue",
  "events.read",
  "events.follow",
  "session.start",
  "steer",
  "permission.reply",
  "question.reply",
  "diff",
  "attach.info",
]
export const MODES = ["ask", "auto"]
export const HARD_DENIES = ["deny", "ask"]
export const LANES = ["quick", "standard", "deep"]

export class ControlError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

const need = (condition, message) => {
  if (!condition) throw new ControlError("bad_request", message)
}
const sessionParam = (params) => {
  need(typeof params.session === "string" && params.session.length > 0 && params.session.length < 200, "params.session names a session")
  return params.session
}

// engine: { info(), owns(session), startSession(spec), track(session), steer(steer), pendingPermission(session, id),
//           replyPermission(answer), pendingQuestion(session, id), replyQuestion(answer), diff(session),
//           attachInfo(session) }
// forward(session, method, params): hands a request for a session another ghost process runs to that
//           process (the socket layer provides it); without it such requests answer not_found.
// mirror:   the Claude Code and Codex sessions ghost mirrors (packages/transfer/src/mirror.js). They are in
//           `sessions.list` already (each has its own event stream); `sessions.continue` opens one in ghost.
export function createControl({ engine, eventsDir, version = "0", pid = process.pid, forward = null, mirror = null }) {
  const routed = async (session, method, params, local) => {
    if (await engine.owns(session)) return local()
    if (params.forwarded || !forward) throw new ControlError("not_found", `no running ghost has session ${session}`)
    return forward(session, method, params)
  }

  const handlers = {
    hello: async () => ({
      protocol: PROTOCOL,
      schema: EVENT_SCHEMA,
      steer: STEER_SCHEMA,
      ghost: version,
      pid,
      engines: [await engine.info()],
      sessions: listSessions(eventsDir).length,
      account: null,
      methods: METHODS,
    }),

    // ghost's own sessions and the Claude Code and Codex sessions it mirrors (rows with `mirror`), newest
    // first; a ghost session that continues a mirrored one says so in `continues`.
    "sessions.list": async () => {
      const sessions = listSessions(eventsDir)
      if (mirror) for (const row of sessions) if (!row.mirror && row.session) row.continues = mirror.sourceOf(row.session) ?? undefined
      return { sessions }
    },

    // Continues a mirrored session in ghost: a new session in ASK mode from its brief and history, linked
    // to its source. One continued before answers with that session and how far the source has moved on
    // since (`behind`); `bring: true` hands those newer turns to it as context; `again: true` forks anew.
    "sessions.continue": async (params) => {
      if (!mirror) throw new ControlError("unavailable", "this ghost keeps no mirror of other tools' sessions")
      const key = typeof params.session === "string" ? params.session : params.ref
      need(typeof key === "string" && key.length < 200, "params.session names a mirrored session from sessions.list")
      need(params.folder === undefined || (typeof params.folder === "string" && path.isAbsolute(params.folder)), "params.folder is an absolute path")
      const meta = mirror.get(key)
      if (!meta) throw new ControlError("not_found", `no mirrored session ${key}`)
      if (params.bring === true) {
        const brought = await mirror.bringIn(key, { steer: (session, text) => engine.steer({ schema: STEER_SCHEMA, id: `st_${crypto.randomUUID()}`, session, kind: "message", text, from: "remote" }) })
        if (!brought) throw new ControlError("not_found", `${key} has not been continued in ghost yet`)
        return { session: brought.session, brought: brought.brought }
      }
      const folder = params.folder ?? (meta.folder && fs.statSync(meta.folder, { throwIfNoEntry: false })?.isDirectory() ? meta.folder : null)
      need(folder, "the session's own folder is not on this computer: name one (params.folder)")
      need(fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory(), `no folder ${folder}`)
      const opened = await mirror.fork(key, {
        folder,
        again: params.again === true,
        startSession: ({ folder: where, text, title }) => engine.startSession({ folder: where, job: "lead", jobName: getJob("lead").name, mode: "ask", text, title, hardDenies: "deny" }),
      })
      // The session handed back is one the socket answers for at once: its event stream exists, so
      // events.read, events.follow, steer and diff all find it (an imported one has run nothing yet).
      const session = opened.already ? opened.already.session : opened.session
      await engine.track?.(session)
      if (opened.already) return { session, continued: false, behind: opened.behind, ...(opened.already.native ? { native: true, delivered: opened.already.turns != null } : {}) }
      return { session, continued: true, mode: "ask", bundle: opened.bundle }
    },

    "events.read": async (params) => {
      const session = sessionParam(params)
      const after = params.after ?? 0
      const limit = params.limit ?? 500
      need(Number.isInteger(after) && after >= 0, "params.after is a seq (0 for the start)")
      need(Number.isInteger(limit) && limit > 0 && limit <= 5000, "params.limit is 1 to 5000")
      const page = readEvents(eventsDir, session, { after, limit })
      if (!page.found) throw new ControlError("not_found", `no session ${session}`)
      return { events: page.events, last_seq: page.last_seq, more: page.more }
    },

    "events.follow": async (params, { push, signal }) => {
      const session = sessionParam(params)
      const after = params.after ?? 0
      need(Number.isInteger(after) && after >= 0, "params.after is a seq (0 for the start)")
      if (!sessionInfo(eventsDir, session)) throw new ControlError("not_found", `no session ${session}`)
      followEvents(eventsDir, session, { after, signal, onEvent: push })
      return { following: session, after }
    },

    "session.start": async (params) => {
      need(typeof params.folder === "string" && path.isAbsolute(params.folder), "params.folder is an absolute path")
      need(fs.statSync(params.folder, { throwIfNoEntry: false })?.isDirectory(), `no folder ${params.folder}`)
      const job = params.job ?? "lead"
      need(JOB_IDS.includes(job), `params.job is one of ${JOB_IDS.join(", ")}`)
      need(params.lane === undefined || (job === "builder" && LANES.includes(params.lane)), "params.lane is quick, standard or deep, for the builder")
      need(params.model === undefined || (typeof params.model === "string" && params.model.trim()), "params.model names a model")
      const mode = params.mode ?? "ask"
      need(MODES.includes(mode), "params.mode is ask or auto")
      need(typeof params.text === "string" && params.text.trim(), "params.text is the first message")
      const hardDenies = params.hard_denies ?? "deny"
      need(HARD_DENIES.includes(hardDenies), "params.hard_denies is deny or ask")
      // The loop guard for this session alone (packages/guard GUARD_MODES); the install's own when not given.
      need(params.guard === undefined || Object.hasOwn(GUARD_MODES, params.guard), `params.guard is one of ${Object.keys(GUARD_MODES).join(", ")}`)
      return engine.startSession({ folder: params.folder, job, jobName: getJob(job).name, lane: params.lane, model: params.model, mode, text: params.text, title: params.title, hardDenies, guard: params.guard })
    },

    steer: async (params) => {
      const session = sessionParam(params)
      const steer = {
        schema: STEER_SCHEMA,
        id: params.id ?? `st_${crypto.randomUUID()}`,
        session,
        kind: params.kind,
        ...(params.text !== undefined ? { text: params.text } : {}),
        ...(params.model !== undefined ? { model: params.model } : {}),
        from: "remote",
      }
      const problems = validateSteer(steer)
      need(problems.length === 0, problems.join("; "))
      return routed(session, "steer", params, async () => {
        await engine.steer(steer)
        return { steer: steer.id }
      })
    },

    "permission.reply": async (params) => {
      const session = sessionParam(params)
      need(typeof params.request_id === "string" && params.request_id, "params.request_id names the request")
      need(params.message === undefined || typeof params.message === "string", "params.message is text")
      return routed(session, "permission.reply", params, async () => {
        const offered = await engine.pendingPermission(session, params.request_id)
        const problems = checkPermissionAnswer(offered, params.option)
        if (problems.length) throw new ControlError(offered ? "not_offered" : "not_pending", problems.join("; "))
        return engine.replyPermission({ session, request_id: params.request_id, option: params.option, message: params.message, offered })
      })
    },

    "question.reply": async (params) => {
      const session = sessionParam(params)
      need(typeof params.request_id === "string" && params.request_id, "params.request_id names the question")
      return routed(session, "question.reply", params, async () => {
        const offered = await engine.pendingQuestion(session, params.request_id)
        if (params.cancel === true) {
          if (!offered) throw new ControlError("not_pending", "that question is not waiting for an answer")
          return engine.cancelQuestion({ session, request_id: params.request_id, message: params.message })
        }
        const problems = checkQuestionAnswer(offered, params.answers)
        if (problems.length) throw new ControlError(offered ? "not_offered" : "not_pending", problems.join("; "))
        return engine.replyQuestion({ session, request_id: params.request_id, answers: params.answers, offered })
      })
    },

    diff: async (params) => {
      const session = sessionParam(params)
      return routed(session, "diff", params, () => engine.diff(session))
    },

    "attach.info": async (params) => {
      const session = sessionParam(params)
      return routed(session, "attach.info", params, () => engine.attachInfo(session))
    },
  }

  return {
    async handle(request, { push = () => {}, signal } = {}) {
      const id = request?.id ?? null
      try {
        need(request && typeof request === "object", "a request is a JSON object")
        need(typeof request.method === "string" && Object.hasOwn(handlers, request.method), `method is one of ${METHODS.join(", ")}`)
        const params = request.params ?? {}
        need(typeof params === "object" && !Array.isArray(params), "params is an object")
        const result = await handlers[request.method](params, { push: (event) => push({ id, event }), signal })
        return { id, ok: true, result: result ?? {} }
      } catch (error) {
        const code = error instanceof ControlError ? error.code : ["not_found", "unavailable"].includes(error.code) ? error.code : "failed"
        return { id, ok: false, error: { code, message: String(error.message ?? error).slice(0, 500) } }
      }
    },
  }
}
