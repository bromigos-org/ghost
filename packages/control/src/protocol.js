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
import { EVENT_SCHEMA, STEER_SCHEMA, BY_RULE, isProgram, isSender, named, isPersons, PERSON_RULE, SENDER_RULE, senderOf, UNNAMED, validateSteer } from "../../session/src/index.js"
import { bundleStore, makeBundle } from "../../transfer/src/bundle.js"
import { TOOL_NAMES } from "../../transfer/src/discover.js"
import { handoffKey, handoffStore, keyFingerprint, makeHandoff } from "../../transfer/src/handoff.js"
import { readGhost } from "../../transfer/src/read.js"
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
  "session.handoff",
  "handoff.link",
]
export const MODES = ["ask", "auto"]
export const HARD_DENIES = ["deny", "ask"]
export const LANES = ["quick", "standard", "deep"]
const COMPANY = /^[a-z0-9][a-z0-9-]{0,59}$/
const HANDOFF_ID = /^hnd_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const TICKET_REF = /^[A-Z][A-Z0-9]{0,11}-[1-9][0-9]{0,8}$/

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
// log:      the process's event log (packages/session createEventLog), for the events an act writes itself
//           (`handoff.made`, `handoff.linked`); without it those acts answer unavailable.
// stateDir: ghost-shift's state folder (default: the events folder's parent), where bundles, hand-offs and
//           this machine's hand-off key are kept.
export function createControl({ engine, eventsDir, version = "0", pid = process.pid, forward = null, mirror = null, log = null, stateDir = eventsDir ? path.dirname(eventsDir) : null }) {
  const routed = async (session, method, params, local) => {
    if (await engine.owns(session)) return local()
    if (params.forwarded || !forward) throw new ControlError("not_found", `no running ghost has session ${session}`)
    return forward(session, method, params)
  }
  // An act that writes to a session's stream is done by the process that runs the session, so one process
  // numbers each stream; a session no running ghost has (it ended, ghost restarted) is written here.
  const writer = async (session, method, params, local) => {
    if (params.forwarded || (await engine.owns(session)) || !forward) return local()
    try {
      return await forward(session, method, params)
    } catch (error) {
      if (error.code !== "not_found") throw error
      return local()
    }
  }
  const handoffs = () => {
    if (!log || !stateDir) throw new ControlError("unavailable", "this ghost keeps no event log here, so it cannot hand a session off")
    return handoffStore(path.join(stateDir, "handoffs"))
  }

  // HAND TO GHOSTS (packages/transfer/src/handoff.js): the session as a bundle, a brief and the newest turns,
  // signed with this machine's hand-off key, for the caller to send to the company's lead. The session
  // records `handoff.made` and stops. A session handed off before gives the same hand-off again (the lead
  // takes each hand-off once), unless `again: true`.
  const handOff = async (session, company, again) => {
    const store = handoffs()
    const info = sessionInfo(eventsDir, session)
    if (!info) throw new ControlError("not_found", `no session ${session}`)
    need(!info.mirror, "a Claude Code or Codex session is handed off once it is continued in ghost (sessions.continue)")
    if (info.handoff?.id && info.handoff.company === company && !again) {
      try {
        const content = store.load(company, info.handoff.id)
        return { handoff: content, id: info.handoff.id, fingerprint: keyFingerprint(content.key), bundle: info.handoff.bundle, ref: info.handoff.ref, url: info.handoff.url, again: true, stopped: false }
      } catch {}
    }
    const bundle = makeBundle(readGhost(eventsDir, session), { company })
    let made
    try {
      made = makeHandoff(bundle, { session, title: info.title ?? "", key: handoffKey(path.join(stateDir, "handoff")) })
    } catch (error) {
      if (error.code === "secret_left") throw new ControlError("failed", error.message)
      throw error
    }
    bundleStore(path.join(stateDir, "bundles")).save(bundle)
    store.save(made.content, made.payload)
    await log.emit(session, "handoff.made", { to: "fleet", company, handoff: made.payload.id, bundle: bundle.id, fingerprint: made.fingerprint }, { actor: "remote" })
    let stopped = false
    if (await engine.owns(session)) {
      await engine.steer({ schema: STEER_SCHEMA, id: `st_${crypto.randomUUID()}`, session, kind: "stop", from: "remote" })
      stopped = true
    }
    await log.emit(session, "state.changed", { state: "done", why: "handed_off" }, { actor: "ghost" })
    return { handoff: made.content, id: made.payload.id, fingerprint: made.fingerprint, bundle: bundle.id, stopped }
  }

  const handlers = {
    hello: async () => ({
      protocol: PROTOCOL,
      schema: EVENT_SCHEMA,
      steer: STEER_SCHEMA,
      by: true, // a message can say which program wrote it
      sender: true, // and what kind of sender that is
      person: true, // only a message that says it is the person's counts as theirs (`person: "phone"`)
      first: true, // a message can be the first in a session that is open on a screen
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
        const brought = await mirror.bringIn(key, {
          steer: (session, text) => engine.steer({ schema: STEER_SCHEMA, id: `st_${crypto.randomUUID()}`, session, kind: "message", text, by: TOOL_NAMES[meta.tool] ?? UNNAMED, sender: "session", from: "remote" }),
        })
        if (!brought) throw new ControlError("not_found", `${key} has not been continued in ghost yet`)
        return { session: brought.session, brought: brought.brought }
      }
      const folder = params.folder ?? (meta.folder && fs.statSync(meta.folder, { throwIfNoEntry: false })?.isDirectory() ? meta.folder : null)
      need(folder, "the session's own folder is not on this computer: name one (params.folder)")
      need(fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory(), `no folder ${folder}`)
      let started = null
      const opened = await mirror.fork(key, {
        folder,
        again: params.again === true,
        startSession: ({ folder: where, text, title }) => ((started = { folder: where, title }), engine.startSession({ folder: where, job: "lead", jobName: getJob("lead").name, mode: "ask", text, title, hardDenies: "deny", from: { kind: "session", name: TOOL_NAMES[meta.tool] ?? UNNAMED } })),
      })
      // The session handed back is one the socket answers for at once: its event stream exists, so
      // sessions.list lists it and events.read, events.follow, steer and diff all find it (an imported one
      // has run nothing yet). The engine starts the stream when it can (`track`); when it did not, the
      // stream starts here, so it never depends on which engine runs the session.
      const session = opened.already ? opened.already.session : opened.session
      await engine.track?.(session)
      if (log && !sessionInfo(eventsDir, session)) {
        await log.emit(session, "session.started", { job: "lead", folder: started?.folder ?? folder, title: started?.title ?? null, mode: "ask" }, { actor: "ghost" })
      }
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
      need(isPersons(params), PERSON_RULE)
      need(params.by === undefined || isProgram(params.by), BY_RULE)
      need(params.sender === undefined || (params.by !== undefined && isSender(params.sender)), SENDER_RULE)
      const jobName = getJob(job).name
      return engine.startSession({ folder: params.folder, job, from: senderOf(named(params)), jobName, lane: params.lane, model: params.model, mode, text: params.text, title: params.title, hardDenies, guard: params.guard })
    },

    steer: async (params) => {
      const session = sessionParam(params)
      need(isPersons(params) && (params.person === undefined || params.kind === "message"), PERSON_RULE)
      const from = params.kind === "message" ? named(params) : { by: params.by, sender: params.sender }
      const steer = {
        schema: STEER_SCHEMA,
        id: params.id ?? `st_${crypto.randomUUID()}`,
        session,
        kind: params.kind,
        ...(params.text !== undefined ? { text: params.text } : {}),
        ...(params.model !== undefined ? { model: params.model } : {}),
        ...from,
        from: "remote",
      }
      const problems = validateSteer(steer)
      need(problems.length === 0, problems.join("; "))
      return routed(session, "steer", { ...params, ...from }, async () => {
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

    "session.handoff": async (params) => {
      const session = sessionParam(params)
      need(typeof params.company === "string" && COMPANY.test(params.company), "params.company names the company the work is for (lower-case letters, digits, hyphens)")
      need(params.again === undefined || typeof params.again === "boolean", "params.again is true or false")
      return writer(session, "session.handoff", params, () => handOff(session, params.company, params.again === true))
    },

    // The ticket the company's lead filed for a hand-off, once its link is known: the session's row shows it.
    "handoff.link": async (params) => {
      const session = sessionParam(params)
      need(typeof params.handoff === "string" && HANDOFF_ID.test(params.handoff), "params.handoff is the hand-off's id")
      need(typeof params.ref === "string" && TICKET_REF.test(params.ref), "params.ref is the ticket's reference, such as ACME-12")
      need(params.url === undefined || params.url === null || (typeof params.url === "string" && /^https:\/\/[^\s]{1,500}$/.test(params.url)), "params.url is the ticket's https address")
      return writer(session, "handoff.link", params, async () => {
        handoffs()
        const info = sessionInfo(eventsDir, session)
        if (!info) throw new ControlError("not_found", `no session ${session}`)
        need(info.handoff?.id === params.handoff, "that hand-off is not this session's latest")
        if (info.handoff.ref === params.ref && (info.handoff.url ?? null) === (params.url ?? null)) return { linked: true, again: true }
        await log.emit(session, "handoff.linked", { handoff: params.handoff, ref: params.ref, url: params.url ?? null }, { actor: "remote" })
        return { linked: true }
      })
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
