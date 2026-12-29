// The loop guard and claim checks in OpenCode 2. The rules are the core's
// (packages/guard/src/index.js); this file feeds it every session event the hub writes and acts through
// OpenCode's documented session API:
//   redirect   ctx.session.prompt: ghost's note joins the session's inbox, so the model reads it next
//   escalate   ctx.session.switchModel to the first rung of the job's chain that is not the lab's own, not
//              the current model and not on a plan that ran out; then the note
//   stop       ctx.session.interrupt; the session is blocked with a plain note for the owner (the default
//              mode, stop_first, stops at the first confirmed loop; packages/guard GUARD_MODES). A helper is ended
//              instead, and the session that sent it is told why
//   tell       a helper whose calls keep coming back with nothing is told so once (kind no_result)
//   finish     the next time it is asked for its answer with what it has, as is one past the time of its brief (kind overtime); a "stop" when it calls more tools
//              instead. Either way the session that sent it is told why, when its run ends
//   go_on      a helper past the time of its brief that gets on is left to it, and the session that sent it gets one line,
//              which waits there for its next turn: it starts none (OpenCode's `resume: false`)
//   claim      ctx.session.prompt with what the session's own check runs show
// Every act is an event: `run.guarded` and `claim.checked`, plus `model.switched` (reason "stuck") when
// it escalates.

import { createGuard, doneSoFar, guardMessage } from "../../../packages/guard/src/index.js"
import { displayName, getJob, isLab, parseRung, pickId, resolve } from "../../../packages/jobs/src/index.js"
import { serverMap } from "./servers.js"
import { waitsInRun } from "./runwait.js"
import { ghostsNote, ownWords } from "./senders.js"

// How long before an end the person set a helper is asked for its answer: the three that were cut on 27 December 2026 took 1.1
// to 1.9 minutes to give theirs.
const CLOSING_MS = 2 * 60_000

export function createGuardRunner({ ctx, provider, log, translator, fallover = null, servers = serverMap({}, provider), available = () => null, engines = () => new Set(), models = {}, options = {}, usual = null, now = Date.now }) {
  const guard = createGuard(options)
  const queue = []
  let draining = null
  const running = new Set() // sessions at work
  const ends = new Map() // helper session -> the timers of the end the person set
  const ending = new Map() // helper session -> the action that ends it

  const say = async (session, text) => {
    translator?.expectMessage(session, text, "ghost")
    await ctx().session.prompt({ sessionID: session, text, metadata: ownWords() })
  }

  // A stronger model for the job: its chain without the lab's models, the current one, or an out plan. Private work stays
  // on your own models, so it has none.
  async function stronger(session, action) {
    if (!action.job) return null
    const info = await ctx().session.get?.({ sessionID: session })?.catch(() => null)
    if ((info?.data ?? info)?.metadata?.ghostShift?.private) return null
    let chain
    try {
      chain = resolve(action.job, { lane: action.lane ?? undefined, available: available(), engines: engines(), chains: fallover?.settings?.chains ?? {}, models, servers: servers.names }).chain
    } catch {
      return null
    }
    const exclude = new Map(
      chain
        .filter((rung) => isLab(rung) || rung === action.model || parseRung(rung, models, servers.names).model === action.model || fallover?.book.isOut(fallover.book.planOf(rung)) || fallover?.book.isDown(fallover.book.serverOf(rung)))
        .map((rung) => [rung, "not stronger"]),
    )
    const pick = resolve(action.job, { lane: action.lane ?? undefined, available: available(), engines: engines(), chains: fallover?.settings?.chains ?? {}, models, servers: servers.names, exclude })
    return pick.unavailable ? null : pickId(pick)
  }

  const nameOf = (job) => (job ? getJob(job)?.name : null) ?? "The session"
  // A helper by its job and its own name in this session ("Scout · Finn").
  async function whoIs(session, action) {
    const info = await ctx().session.get?.({ sessionID: session })?.catch(() => null)
    const name = (info?.data ?? info)?.metadata?.ghostShift?.name
    return action.job && name ? displayName(action.job, null, { name }) : nameOf(action.job)
  }

  // About a helper, to whoever sent it: the model gets its session to go on with, and what to do; the person who it is and why.
  const about = (session, action, { name, text, ...note }) =>
    ctx().session.synthetic(ghostsNote(action.parent, `ghost: ${name} (session ${session}) ${text}`, { name, job: action.job, session, ...note }))

  // The two that end a helper: no_result and overtime.
  async function helperEnds(session, action) {
    await log.emit(session, "run.guarded", { kind: action.kind, tool: action.tool, count: action.count, ...(action.kind === "no_result" ? { of: action.of, how: action.how, since: action.since } : action.until ? { until: action.until } : { most: action.most }), action: action.action, to: null }, { actor: "ghost" })
    if (action.action === "go_on") return about(session, action, { name: await whoIs(session, action), text: `is still working: ${doneSoFar(action.done)}. ${goesOn(action)}`, said: `Still working: ${doneSoFar(action.done)}. Its ${action.count} min are over; it goes on, for ${action.most} min in all at most.`, quiet: true })
    if (action.action === "stop") return ctx().session.interrupt({ sessionID: session }).catch(() => {})
    if (action.action === "finish") ending.set(session, action)
    return say(session, guardMessage(action))
  }

  // What a session in a loop did, and what was tried before it was stopped: in stop_first nothing, in redirect a note.
  function loopOf(session, action) {
    const what = { repeat_call: `kept making the same ${action.tool} call`, repeat_failure: `kept hitting the same ${action.tool} failure`, no_progress: "stopped making progress" }[action.kind]
    const own = guard.settingsOf(session)
    return { what, tried: own.redirects === 0 && !own.escalate ? "" : `, and changing approach${own.escalate ? " and a stronger model" : ""} did not help` }
  }

  const goesOn = (action) => `Its ${action.count} min are over, but it gets on, so it goes on, for ${action.most} min in all at most. Nothing to do.`
  const whyEnded = (action) =>
    action.kind === "overtime"
      ? action.until
        ? `the person needed it by ${action.until}`
        : `its time was up (${action.count} min)${action.on ? "" : " and it got nothing new any more"}`
      : action.loop
        ? `it ${action.loop.what}${action.kind === "no_progress" ? "" : ` (${action.count} times in a row${action.how ? `: ${action.how}` : ""})`}${action.loop.tried}`
        : `it got nowhere: ${action.count} of its last ${action.of} calls came back with nothing, most of them the same way (${action.how}), and it wrote nothing down meanwhile`
  const whatNext = {
    overtime: "If something is missing, use what it has and go on with this same one for the rest (continue_job, with its session id): it still has all it found.",
    loop: "The same brief may well end the same way: change it, take another job or another model, or tell the person what stands in the way.",
    no_result: "The same brief will meet the same wall: take another way, another job or another model, or tell the person what stands in the way.",
  }

  // The end the person set for an order (delegate's `until`): the helper is asked for its answer a little before, and stopped
  // at it. By the clock, since a long call would let it pass; nothing moves it, a move to another model neither.
  function endAt(caller, { child, until, brief, job, lane, model }) {
    const end = Date.parse(until)
    const early = Math.min(CLOSING_MS, (end - now()) / 4)
    const action = { type: "loop", kind: "overtime", tool: null, count: Math.ceil(early / 60_000), until: brief.until.trim(), most: null, job, lane, model, parent: caller }
    const step = async (what) => {
      if (what === "stop" && !ending.has(child)) ending.set(child, action)
      if (running.has(child)) await helperEnds(child, { ...action, action: what })
    }
    const at = (when, what) => setTimeout(() => step(what).catch((error) => console.error(`ghost: guard: ${error.message}`)), Math.max(0, when - now())).unref()
    ends.set(child, [at(end - early, "finish"), at(end, "stop")])
  }
  const noEnd = (child) => {
    for (const timer of ends.get(child) ?? []) clearTimeout(timer)
    ends.delete(child)
  }

  // A helper the guard ended is done: whoever sent it hears why, beside whatever answer it gave.
  async function ended(session, outcome) {
    const action = ending.get(session)
    if (!action) return
    ending.delete(session)
    const last = outcome === "succeeded" ? null : translator?.lastText?.(session)
    const name = await whoIs(session, action)
    const left = outcome === "succeeded" ? "Its answer says what it had." : last ? `It did not finish an answer. Its last words: ${last}` : "It gave no answer."
    await log.emit(session, "note", { text: `${name} was ended: ${whyEnded(action)}.` }, { actor: "ghost" })
    await about(session, action, { name, end: action.kind, text: `was ended because ${whyEnded(action)}. ${left} ${whatNext[action.loop ? "loop" : action.kind]}`, said: `Stopped: ${action.until ? `you needed it by ${action.until}` : whyEnded(action)}. ${left}` })
  }

  async function act(session, action) {
    if (action.type === "took") return usual?.took(action)
    if (action.kind === "no_result" || action.kind === "overtime") return helperEnds(session, action)
    if (action.type === "claim") {
      await log.emit(session, "claim.checked", { claim: action.claim, verdict: action.verdict, evidence: action.evidence }, { actor: "ghost" })
      if (action.verdict !== "confirmed") await say(session, guardMessage(action))
      return
    }
    let step = action.action
    const to = step === "escalate" ? await stronger(session, action) : null
    if (step === "escalate" && !to) step = "stop"
    await log.emit(session, "run.guarded", { kind: action.kind, tool: action.tool, count: action.count, action: step, to }, { actor: "ghost" })
    if (step === "redirect") return say(session, guardMessage(action))
    if (step === "escalate") {
      await ctx().session.switchModel({ sessionID: session, model: servers.refOf(to) })
      await log.emit(session, "model.switched", { job: action.job, lane: action.lane ?? null, from: action.model, to, reason: "stuck", plan: null, provider: null, status: null, resets_at: null, skipped: [] }, { actor: "engine" })
      return say(session, `${guardMessage(action)} This session now runs on ${to}, a stronger model.`)
    }
    const name = nameOf(action.job)
    const { what, tried } = loopOf(session, action)
    // A helper has someone who waits for it: ended, not paused, and `ended` says why.
    if (action.parent) {
      ending.set(session, { ...action, loop: { what, tried } })
      await ctx().session.interrupt({ sessionID: session }).catch(() => {})
      return
    }
    // `ghost run`: said on the terminal before OpenCode's own "Session interrupted", which names no reason.
    if (waitsInRun()) process.stderr.write(`ghost: the loop guard stopped this run: ${name} ${what}${action.kind === "no_progress" ? "" : ` (${action.count} times in a row)`}${tried}.\n`)
    await ctx().session.interrupt({ sessionID: session }).catch(() => {})
    await log.emit(session, "state.changed", { state: "blocked", why: "loop" }, { actor: "ghost" })
    await log.emit(session, "note", { text: `${name} is paused: it ${what}${tried}. Look at the session and send it a new instruction to carry on.` }, { actor: "ghost" })
  }

  async function drain() {
    while (queue.length) {
      const event = queue.shift()
      if (event.type === "job.delegated" && event.data?.until) endAt(event.session, event.data)
      if (event.type === "run.started") running.add(event.session)
      if (event.type === "run.ended") running.delete(event.session)
      if (event.type === "run.ended" && event.data?.outcome === "succeeded") noEnd(event.session)
      for (const action of guard.observe(event)) await act(event.session, action).catch((error) => console.error(`ghost: guard: ${error.message}`))
      if (event.type === "run.ended") await ended(event.session, event.data?.outcome).catch((error) => console.error(`ghost: guard: ${error.message}`))
    }
    draining = null
  }

  // Every event the hub writes, in order, after it is written.
  const unsubscribe = log.subscribe((event) => {
    queue.push(event)
    draining ??= Promise.resolve().then(drain)
  })

  return {
    guard,
    // One session's own mode (session.start's `guard`); an unknown mode throws.
    setMode: (session, mode) => guard.setMode(session, mode),
    async idle() {
      while (draining) await draining
    },
    close() {
      unsubscribe()
      for (const child of [...ends.keys()]) noEnd(child)
    },
  }
}
