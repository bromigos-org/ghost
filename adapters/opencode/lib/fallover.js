// A session whose plan runs out, or whose server stops answering, moves to the next model of its job's
// chain, with no human step. The rules are the core's (packages/jobs/src/plans.js); this file reads
// OpenCode 2's own events and acts through its documented API:
//   session.execution.failed   a turn ended on an error; OpenCode classes quota answers as "provider.quota",
//                              an unreachable host as "provider.transport", a 5xx as an internal error
//   session.retry.scheduled    OpenCode will retry a rate-limited turn at `at`; a retry an hour away is a
//                              plan limit, so the turn is interrupted and moved instead of waiting. A server
//                              still down after `downAfterRetries` of OpenCode's own retries is moved too.
//   ctx.session.switchModel    the session's next turn runs on the new model; its history stays
//   ctx.session.prompt         the turn is asked again on the new model, so nobody has to say "go on"
// Each move is a `model.switched` event on the session's stream: reason plan_limit, and plan_reset when the
// plan's reset time passes and the session moves back to its first choice. With named servers (ghost.json
// "servers"), reason server_down when its server did not answer, and server_up when a health probe of that
// server (every `probeMs`) sees it answer again and the session moves back. A plan that is out is tried
// again at most every `tryMs` (default 30 minutes) with one cheap call on one of its models; when it answers,
// it is no longer out, and its sessions move back (plan_reset) before the reset time the provider gave.

import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { BILLED, createPlanBook, DEFAULTS, downFrom, downNote, fromAgentId, getJob, limitFrom, noteSpent, parseRung, pausedNote, pickId, qualify, readSpent, resolve, resolveAll, spentRungs, takesMore } from "../../../packages/jobs/src/index.js"
import { probeServer, serverMap, tryModel } from "./servers.js"
import { routeOf } from "../../../packages/keys/src/index.js"
import { TRY_TEXT } from "./claude.js"
import { ownWords } from "./senders.js"

export const FALLOVER_EVENTS = ["session.execution.failed", "session.retry.scheduled", "session.execution.succeeded"]
export const CONTINUE_TEXT = "Your previous model hit its plan limit, so this session moved to another model. Carry on from where you stopped."
export const SIGNED_OUT_TEXT = "Your previous model's account is signed out, so this session moved to another model. Carry on from where you stopped."
export const DOWN_TEXT = "Your previous model's server stopped answering, so this session moved to a model on another server. Carry on from where you stopped."
// OpenCode's word for a refused sign-in or key.
const SIGN_IN_KIND = ["provider", "auth"].join(".")
const MAX_TIMER = 2 ** 31 - 1
const ENDS_MARK = ["session.execution.started", "session.execution.failed", "session.execution.succeeded"]

// OpenCode 2.4.5's POST /api/session/:sessionID/interrupt answers { interrupted: boolean }: "Whether an
// active execution owned by this OpenCode process was interrupted"; false means nothing was running. The
// plugin's client may hand it back bare or under `data`.
function interruptedOf(answer) {
  const flag = answer?.interrupted ?? answer?.data?.interrupted
  return typeof flag === "boolean" ? flag : null
}

// A reset time as the owner reads it: "3:00 PM" in this machine's time zone (or `timeZone`), with the
// date when it is not today.
export function clockTime(iso, timeZone, now = Date.now()) {
  if (!iso) return null
  const at = new Date(iso)
  const day = (d) => d.toLocaleDateString("en-US", { timeZone, month: "short", day: "numeric" })
  const time = at.toLocaleTimeString("en-US", { timeZone, hour: "numeric", minute: "2-digit" })
  return day(at) === day(new Date(now)) ? time : `${day(at)}, ${time}`
}

// options (the plugin's `fallover`): { enabled, minRetryMs, holdMs, plans, chains, timeZone, probeMs,
// downAfterRetries, tryMs }. `servers`: lib/servers.js serverMap; `down`: servers known down at start; `probe`:
// (server) => Promise<boolean>, by default its /models; `modelError`: (session) => the last error of a model
// ghost itself runs (lib/claude.js errorOf), for what OpenCode left out of its own; `onServers`: called when a server goes down or up,
// or a remembered plan is no longer held; `tryPlan`: (plan) => Promise<{ ok, error } | null>, one cheap call on
// the plan (packages/jobs plans.js tryOut), by default a one-token completion on the first of its models whose
// server has an address (lib/servers.js tryModel; the gateway's from packages/keys routeOf), one turn of your own
// Claude Code for a CC: plan (`claude`: () => lib/claude.js createClaudeModels, its tryPlan), and one turn of a
// throwaway OpenCode session for an account's plan; `spentFile`: where plans that ran out are remembered for the next ghost.
export function createFallover({
  ctx,
  provider,
  log,
  translator,
  liveModel = () => null,
  available = () => null,
  engines = () => new Set(),
  models = {},
  options = {},
  now = () => Date.now(),
  servers = serverMap({}, provider),
  down = [],
  probe = null,
  onServers = null,
  modelError = null,
  tryPlan = null,
  claude = () => null,
  spentFile = null,
}) {
  // tryWaitMs: how long a try of an account or of your own Claude Code waits for its turn to end.
  const settings = { ...DEFAULTS, tryWaitMs: 60_000, ...options }
  const book = createPlanBook({ holdMs: settings.holdMs, tryMs: settings.tryMs, plans: settings.plans ?? {}, models, servers: servers.names })
  const moved = new Map() // session -> { job, lane, home, current, paused, why }
  const busy = new Set()
  // Sessions fallover interrupted only to move them to another model: their next interruption is not their end.
  const moving = new Set()
  const probeOne = probe ?? ((server) => probeServer(servers.info(server), { timeoutMs: Math.min(5000, settings.probeMs) }))
  // What a plan is tried on: the first rung of any job's chain (or a moved session's first model) that spends
  // that plan and that ghost can ask: a model on a server it has the address of, a CC: rung when your own Claude
  // Code is set up, or a model of an account (OpenCode holds its sign-in).
  const tryRung = (plan) => {
    const rungs = [...[...moved.values()].map((entry) => entry.home), ...resolveAll({ chains: settings.chains ?? {}, models, servers: servers.names }).flatMap((row) => row.chain)]
    for (const rung of new Set(rungs)) {
      if (!rung || book.planOf(rung) !== plan) continue
      if (rung.startsWith("CC:")) {
        if (claude()?.tryPlan) return { kind: "claude", model: rung.slice(3) }
        continue
      }
      const { server, model } = parseRung(rung, models, servers.names)
      if (servers.info(server)?.account) return { kind: "account", ref: servers.refOf(qualify(server, model)) }
      const entry = addressOf(server)
      if (entry) return { kind: "http", entry, model }
    }
    return null
  }
  // A named server's address, or the one ghost offered the plugin for that server's provider (the gateway when
  // it is the only one: packages/keys routeOf).
  const addressOf = (server) => {
    const named = servers.info(server)
    if (named?.url) return named
    const route = routeOf(servers.providerOf(server))
    return route ? { provider: servers.providerOf(server), url: route.url, keyEnv: route.key } : null
  }
  // An account's try: a session of its own on that model, asked one short turn, then removed. Its end comes as
  // OpenCode's own events (handle, below), never as a session of the job's.
  const trying = new Map() // try session -> settle({ ok, error })
  const noAnswer = () => ({ ok: false, error: { message: `no answer within ${Math.round(settings.tryWaitMs / 1000)} s` } })
  // One turn of your own Claude Code, bounded the same way: a program that never answers is stopped, and one that
  // only starts after that ends at once.
  async function tryClaude(model) {
    const stop = new AbortController()
    let timer = null
    const timedOut = new Promise((settle) => {
      // Not unref'd, as below.
      timer = setTimeout(() => (settle(noAnswer()), stop.abort()), settings.tryWaitMs)
    })
    try {
      return await Promise.race([claude().tryPlan(model, { signal: stop.signal }), timedOut])
    } finally {
      clearTimeout(timer)
    }
  }
  // The whole try (making the session, asking it, its answer) is bounded by tryWaitMs: a call OpenCode never
  // settles does not hold up the tick. A session made after that is removed as soon as it exists.
  async function tryAccount(ref) {
    let id = null
    let over = false
    let timer = null
    const removeTry = (sessionID) => {
      trying.delete(sessionID)
      const failed = (error) => console.error(`ghost: the plan's try session ${sessionID} was not removed: ${error.message}`)
      try {
        Promise.resolve(ctx().session.remove?.({ sessionID })).catch(failed)
      } catch (error) {
        failed(error)
      }
    }
    const timedOut = new Promise((settle) => {
      // Not unref'd: while a try waits on OpenCode, this timer is what keeps Node running until the deadline
      // (Node 22 ends a run whose only pending work is a promise). It is always cleared when the try settles.
      timer = setTimeout(() => settle(noAnswer()), settings.tryWaitMs)
    })
    const attempt = (async () => {
      const created = await ctx().session.create({ model: ref, title: "ghost: is this plan back?", location: { directory: os.tmpdir() } })
      const made = created?.id ?? created?.data?.id ?? null
      if (!made) return { ok: false, error: { message: "OpenCode made no session for the try" } }
      if (over) return void removeTry(made)
      id = made
      const answered = new Promise((settle) => trying.set(made, settle))
      await ctx().session.prompt({ sessionID: made, text: TRY_TEXT })
      return await answered
    })().catch((error) => ({ ok: false, error: { message: error.message } }))
    try {
      return await Promise.race([attempt, timedOut])
    } finally {
      over = true
      clearTimeout(timer)
      if (id) removeTry(id)
    }
  }
  const tryOne =
    tryPlan ??
    ((plan) => {
      const found = tryRung(plan)
      if (!found) return null
      if (found.kind === "claude") return tryClaude(found.model)
      if (found.kind === "account") return tryAccount(found.ref)
      return tryModel(found.entry, found.model)
    })
  let timer = null
  for (const server of servers.on ? down : []) book.markDown(server, now())
  // What an earlier ghost learned: new sessions start past those plans (server.js liveRows), as long as they are held.
  for (const [plan, entry] of readSpent(spentFile, now())) book.remember(plan, entry, now())
  let held = book.remembered(now()).size
  const heldChanged = () => {
    const left = book.remembered(now()).size
    if (left === held) return
    held = left
    onServers?.({ plans: true })
  }
  const forget = (plan) => {
    book.forget(plan)
    noteSpent(spentFile, plan, null, now())
  }

  const sessionOf = async (sessionID) => {
    const info = await ctx().session.get({ sessionID }).catch(() => null)
    return info?.data ?? info
  }

  // `writer`: a review's, the model that wrote the change: none of its company's takes it, now or when a plan runs out.
  const route = (job, lane, exclude, writer = null) =>
    resolve(job, { lane, writer, available: available(), engines: engines(), chains: settings.chains ?? {}, models, servers: servers.names, ...(exclude ? { exclude } : {}) })
  const chainFor = (job, lane, writer) => route(job, lane, undefined, writer).chain
  // `own`: the job's work is private (its brief said so): only models of your own, never a plan's.
  const excluded = (job, lane, own = false, writer = null) => {
    const chain = chainFor(job, lane, writer)
    const skip = book.excluded(chain, now())
    if (own) for (const rung of chain) if (book.planOf(rung) !== null) skip.set(rung, "private work")
    return skip
  }
  const pick = (job, lane, own = false, writer = null) => route(job, lane, excluded(job, lane, own, writer), writer)
  const idOf = (row) => pickId(row)
  const isHeld = (id) => book.isOut(book.planOf(id), now()) || book.isDown(book.serverOf(id))

  // OpenCode's error as the core reads it (plans.js limitFrom, downFrom).
  function reportedOf(data) {
    const error = data.error ?? {}
    const own = modelError?.(data.sessionID)
    return { kind: error.type, status: error.status ?? own?.statusCode, message: error.message, body: error.response?.body ?? own?.responseBody, retryAfterMs: error.retryAfterMs, code: error.code ?? error.cause?.code }
  }

  // What went wrong, from OpenCode's error: a plan limit, a server that did not answer, or neither.
  function reasonOf(data, retrying) {
    const reported = reportedOf(data)
    const limit = limitFrom(reported, { now: now(), minRetryMs: settings.minRetryMs })
    if (limit) return { why: "plan_limit", limit }
    if (!servers.on) return null
    const gone = downFrom(reported)
    // OpenCode retries a failed request itself; a server is down once those retries did not reach it.
    if (!gone || (retrying && !((data.attempt ?? 0) >= settings.downAfterRetries))) return null
    return { why: "server_down", gone }
  }

  // A failure fallover tells the session about; the session's own log failing too is added to what is thrown.
  async function noteOn(sessionID, text) {
    return log.emit(sessionID, "note", { text }, { actor: "engine" }).then(
      () => "",
      (error) => ` (and the session's note was not written: ${error.message})`,
    )
  }

  async function onFailure(data, retrying) {
    const sessionID = data.sessionID
    let reason = reasonOf(data, retrying)
    const refused = data.error?.type === SIGN_IN_KIND || data.error?.status === 401
    if ((!reason && !refused) || busy.has(sessionID)) return null
    const info = await sessionOf(sessionID)
    const agent = fromAgentId(String(info?.agent ?? ""))
    // A session started on its agent has no model of its own: it runs on the agent's live pick.
    const from = moved.get(sessionID)?.current ?? servers.idOf(info?.model) ?? liveModel(String(info?.agent ?? "")) ?? null
    if (!agent || !from) return null
    const own = Boolean(info?.metadata?.ghostShift?.private)
    const writer = info?.metadata?.ghostShift?.writer ?? null
    // An account of yours that no longer takes its sign-in or key: held like a plan that ran out.
    if (!reason) {
      if (!servers.info(book.serverOf(from))?.account) return null
      reason = { why: "plan_limit", limit: { provider: book.serverOf(from), status: data.error.status ?? null, resets_at: null, why: "signed_out" } }
    }
    busy.add(sessionID)
    try {
      const plan = book.planOf(from)
      const server = book.serverOf(from)
      if (reason.limit) {
        const until = book.markOut(plan, reason.limit.resets_at, now())
        if (reason.limit.why !== "signed_out") noteSpent(spentFile, plan, { until, resets_at: reason.limit.resets_at }, now())
      } else if (!server) return null
      else if (book.markDown(server, now())) onServers?.({ down: [server] })
      arm()
      let next = pick(agent.job, agent.lane, own, writer)
      // Nothing left but a plan only an earlier ghost saw run out: it may be back, so it is asked before pausing.
      if (next.unavailable && book.remembered(now()).size) {
        for (const known of book.remembered(now()).keys()) forget(known)
        next = pick(agent.job, agent.lane, own, writer)
      }
      if (retrying) {
        let answer
        try {
          answer = await ctx().session.interrupt({ sessionID })
        } catch (error) {
          // The turn was not stopped: it still waits on OpenCode's own retry, keeps its place, and is not moved.
          const unsaid = await noteOn(sessionID, `ghost could not stop this session's retry to move it to another model (${error.message}); it waits for the retry on ${from}.`)
          throw new Error(`could not interrupt ${sessionID} to move it off ${from}: ${error.message}${unsaid}`)
        }
        // OpenCode answers { interrupted }: false when nothing was running, so the turn had already ended
        // (a person's stop, say, whose event the hub reads next). That end stands: nothing is moved or asked
        // to carry on. An answer without the flag still moves the session, as before OpenCode said so, but
        // nothing confirms an interruption of ghost's own, so none is passed over: the next one is its end.
        const stopped = interruptedOf(answer)
        if (stopped === false) return { ended: true }
        // The interruption ghost just made and OpenCode confirmed: the hub, which reads the next event only once
        // this call returns, passes over that one event. A paused session has stopped for good, so its
        // interruption is its end.
        if (stopped === true && !next.unavailable) moving.add(sessionID)
      }
      if (next.unavailable) {
        await log.emit(sessionID, "state.changed", { state: "blocked", why: reason.why }, { actor: "ghost" })
        const name = getJob(agent.job).name
        const text = reason.limit ? pausedNote(name, clockTime(book.nextReset(now())?.resets_at, settings.timeZone, now())) : downNote(name, book.downServers(), settings.probeMs)
        await log.emit(sessionID, "note", { text }, { actor: "engine" })
        moved.set(sessionID, { ...agent, home: moved.get(sessionID)?.home ?? from, current: from, paused: true, why: reason.why, own, writer })
        return { paused: true }
      }
      const to = idOf(next)
      try {
        await ctx().session.switchModel({ sessionID, model: servers.ref(next) })
        const home = moved.get(sessionID)?.home ?? from
        moved.set(sessionID, { ...agent, home, current: to, paused: false, why: reason.why, own, writer })
        const { limit, gone } = reason
        await log.emit(
          sessionID,
          "model.switched",
          limit
            ? { job: agent.job, lane: agent.lane ?? null, from, to, reason: "plan_limit", plan, provider: limit.provider, status: limit.status, resets_at: limit.resets_at, ...(limit.why ? { why: limit.why } : {}), skipped: next.skipped }
            : { job: agent.job, lane: agent.lane ?? null, from, to, reason: "server_down", server, to_server: next.server, status: gone.status, why: gone.why, skipped: next.skipped },
          { actor: "engine" },
        )
        const text = limit?.why === "signed_out" ? SIGNED_OUT_TEXT : limit ? CONTINUE_TEXT : DOWN_TEXT
        translator?.expectMessage(sessionID, text, "ghost")
        await ctx().session.prompt({ sessionID, text, metadata: ownWords() })
      } catch (error) {
        // The move failed after the turn was stopped: nothing carries the job on, so the interruption is its
        // end after all. The hub has not read it yet, and reads it as the end once this mark is gone.
        const unsaid = moving.delete(sessionID) ? await noteOn(sessionID, `ghost stopped this session to move it to ${to}, but the move failed (${error.message}); the session has ended.`) : ""
        throw new Error(`could not move ${sessionID} from ${from} to ${to}: ${error.message}${unsaid}`)
      }
      return { to }
    } finally {
      busy.delete(sessionID)
    }
  }

  // Sessions whose first choice is usable again go back to it.
  async function restoreDue() {
    const done = []
    for (const [sessionID, entry] of moved) {
      const back = entry.why === "server_down"
      // A session paused because every server was down takes the first one that answers again.
      const anyServer = back && entry.paused
      if (busy.has(sessionID) || (isHeld(entry.home) && !anyServer)) continue
      const best = pick(entry.job, entry.lane, entry.own, entry.writer)
      if (best.unavailable) continue
      const to = idOf(best)
      const home = to === entry.home
      if (!home && !anyServer) continue
      busy.add(sessionID)
      try {
        await ctx().session.switchModel({ sessionID, model: servers.ref(best) })
        await log.emit(
          sessionID,
          "model.switched",
          back
            ? { job: entry.job, lane: entry.lane ?? null, from: entry.current, to, reason: "server_up", server: book.serverOf(to), skipped: best.skipped }
            : { job: entry.job, lane: entry.lane ?? null, from: entry.current, to: entry.home, reason: "plan_reset", plan: book.planOf(entry.home), provider: null, status: null, resets_at: null, skipped: [] },
          { actor: "engine" },
        )
        if (entry.paused) {
          const text = back
            ? `This session's server answers again, so it carries on ${home ? "on its first model" : `on ${to}`}. Carry on from where you stopped.`
            : CONTINUE_TEXT.replace("moved to another model", "is back on its first model")
          translator?.expectMessage(sessionID, text, "ghost")
          await ctx().session.prompt({ sessionID, text, metadata: ownWords() })
        }
        if (home) done.push(sessionID)
        else moved.set(sessionID, { ...entry, current: to, paused: false })
      } catch {
        // The session is gone or busy; the next event tries again.
      } finally {
        busy.delete(sessionID)
      }
    }
    for (const sessionID of done) moved.delete(sessionID)
    arm()
    return done
  }

  // Ask each down server whether it answers again; those that do are marked up.
  async function probeDown() {
    const up = []
    for (const server of book.downServers()) {
      if (await Promise.resolve(probeOne(server)).catch(() => false)) {
        book.markUp(server)
        up.push(server)
      }
    }
    if (up.length) onServers?.({ up })
    return up
  }

  // A session that ran on a remembered plan: it is back.
  async function worked(sessionID) {
    const known = book.remembered(now())
    if (!known.size) return
    const info = await sessionOf(sessionID)
    const plan = book.planOf(moved.get(sessionID)?.current ?? servers.idOf(info?.model) ?? liveModel(String(info?.agent ?? "")))
    if (!known.has(plan)) return
    forget(plan)
    heldChanged()
  }

  // For `ghost run` (bin/ghost.mjs): the model its own session finished on after a move, or that it didn't.
  async function noteRun(sessionID, ok) {
    const file = process.env.GHOST_RUN_NOTE
    if (!file || !moved.has(sessionID)) return
    const current = moved.get(sessionID).current
    const info = await sessionOf(sessionID)
    if (!info || info.parentID) return
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
      fs.writeFileSync(file, JSON.stringify({ finished_on: ok ? current : null }), { mode: 0o600 })
    } catch {}
  }

  // Try each plan that is out and due a try; those that answer are no longer out, here or for the next ghost.
  async function tryOut() {
    const result = await book.tryOut(tryOne, now)
    const failed = result.still.filter(({ why }) => why === "failed").length
    if (failed) console.error(`ghost: plan recovery probe failed (${failed} plan(s))`)
    // A plan that ran out again after its try answered (while another plan was tried) keeps its note.
    for (const plan of result.back) if (!book.isOut(plan, now())) noteSpent(spentFile, plan, null, now())
    if (result.back.length) heldChanged()
    return result
  }

  async function tick() {
    heldChanged()
    if (book.downServers().size) await probeDown()
    if (book.nextReset(now())) await tryOut()
    await restoreDue()
  }

  function arm() {
    if (timer) clearTimeout(timer)
    timer = null
    const first = book.nextReset(now())
    const anyDown = book.downServers().size > 0
    if (!first && !moved.size && !anyDown) return
    let wait = first ? Math.min(Math.max(first.until - now(), 0) + 1000, MAX_TIMER) : 60_000
    if (anyDown) wait = Math.min(wait, settings.probeMs)
    const due = book.nextTry(now())
    if (due !== null) wait = Math.min(wait, Math.max(due - now(), 1))
    const scheduled = setTimeout(() => {
      void tick().catch(() => {
        console.error("ghost: fallover timer tick failed")
        if (timer === scheduled) arm()
      })
    }, wait)
    timer = scheduled
    timer.unref?.()
  }
  arm()

  return {
    book,
    moved,
    models,
    settings,
    servers,
    // The live pick for new work while a plan is out or a server is down: the row as it is when nothing in
    // it is held.
    current(job, lane, row, writer = null) {
      if (!row || !isHeld(pickId(row))) return row
      const next = pick(job, lane, false, writer)
      return next.unavailable ? null : { ...row, ...next, job, lane: lane ?? row.lane }
    },
    // Every model new work of this job may start on now, first choice first: `row` (its live pick), then the rest of its
    // own chain for when that one's places are taken: another model of your own, or a plan paid by the month that `room`
    // does not hold back ((plan) => why not, or null). `own`: private work, your own models alone.
    // -> { rows, not: [{ rung, why }] }
    choices(job, lane, row, { own = false, writer = null, room = () => null } = {}) {
      const skip = excluded(job, lane, own, writer)
      const rows = row && !(own && book.planOf(pickId(row)) !== null) ? [row] : []
      const not = [...skip].map(([rung, why]) => ({ rung, why }))
      for (;;) {
        const next = route(job, lane, skip, writer)
        if (next.unavailable) return { rows, not: [...not, ...next.skipped.filter(({ why }) => why === BILLED)] }
        skip.set(next.rung, "taken")
        if (rows.some((other) => pickId(other) === pickId(next))) continue
        const plan = book.planOf(next.rung)
        const why = !rows.length ? null : !takesMore(plan) ? "billed by use" : plan ? room(plan) : null
        if (why) not.push({ rung: next.rung, why })
        else rows.push({ ...row, ...next, job, lane: lane ?? row?.lane ?? null })
      }
    },
    // Why each model of a job's chain can't take it now, a spent plan with its reset: [{ rung, why }].
    reasons(job, lane, writer = null) {
      return pick(job, lane, false, writer).skipped.map(({ rung, why }) => {
        const reset = why === "plan limit" ? book.resetOf(book.planOf(rung)) : null
        return { rung, why: reset ? `${why} until ${clockTime(reset, settings.timeZone, now())}` : why }
      })
    },
    // The rungs of the plans an earlier ghost saw run out, still held: what new sessions start past.
    spent: () => spentRungs(book.remembered(now()), { plans: settings.plans ?? {}, models, servers: servers.names }),
    restoreDue,
    probeDown,
    tryOut,
    tick,
    // The hub asks this of each `session.execution.interrupted`: true once, for the interruption fallover asked
    // for to move the session, which goes on; any other interruption is the session's end.
    tookOver(sessionID) {
      return moving.delete(sessionID)
    },
    async handle(event) {
      // A plan's try session: its end answers the try, and nothing else is done with it.
      const settle = trying.get(event?.data?.sessionID)
      if (settle) {
        if (event.type === "session.execution.succeeded") settle({ ok: true })
        else if (event.type === "session.execution.failed") settle({ ok: false, error: reportedOf(event.data) })
        else if (event.type === "session.retry.scheduled") {
          // OpenCode would wait out its retry: the try's answer is the error it retries.
          settle({ ok: false, error: reportedOf(event.data) })
          await Promise.resolve(ctx().session.interrupt({ sessionID: event.data.sessionID })).catch((error) => console.error(`ghost: the plan's try was not stopped: ${error.message}`))
        }
        return null
      }
      // A run that ended by itself, or the next run started: the interruption fallover made, published before
      // its interrupt answered, is behind it, so any later interruption is the session's end.
      if (ENDS_MARK.includes(event?.type)) moving.delete(event.data?.sessionID)
      if (event?.type === "session.execution.failed") {
        const did = await onFailure(event.data ?? {}, false)
        if (!did?.to) await noteRun(event.data?.sessionID, false)
        return did
      }
      if (event?.type === "session.retry.scheduled") return onFailure(event.data ?? {}, true)
      if (event?.type === "session.execution.succeeded") {
        await noteRun(event.data?.sessionID, true)
        await worked(event.data?.sessionID)
        if (moved.size) return restoreDue()
      }
      return null
    },
    close() {
      if (timer) clearTimeout(timer)
      timer = null
    },
  }
}
