// One hub per ghost process and events folder. OpenCode loads a plugin instance per location (folder), but
// the event stream, the session log and the control socket belong to the process: the hub subscribes to
// the event stream once, through one attached instance, and serves the control socket once.

import { createCopies, readRepositories } from "../../../packages/copies/src/index.js"
import { blankKeys } from "../../../packages/keys/src/index.js"
import { answersWakes, createEventLog, jsonlSink, readEvents } from "../../../packages/session/src/index.js"
import { controlPaths, createControl, isLive, makeForwarder, sessionInfo, startControlServer } from "../../../packages/control/src/index.js"
import { createOpenCodeEngine } from "./engine.js"
import { accountSwitched, createClaudeModels } from "./claude.js"
import { createFallover, FALLOVER_EVENTS } from "./fallover.js"
import { createGuardRunner } from "./guard.js"
import { createTranslator, SUBSCRIBED } from "./translate.js"
import { createChildren, maxChildren, PLAN_PLACES } from "./children.js"
import { CARRY_EVENTS, createCarry } from "./carry.js"
import { createUsual } from "./usual.js"
import { rankOf } from "./asked.js"
import { createNames } from "./names.js"
import { createRelay } from "./relay.js"
import { createTitler } from "./title.js"
import { createPerson } from "./yes.js"
import { createTasks } from "./tasks.js"
import { createNoTool } from "./notool.js"
import { createReviews } from "./review.js"
import { createMonitors } from "./monitor.js"
import { createCutOff } from "./cutoff.js"
import { createTalkTool } from "./talk.js"
import { waitsInRun } from "./runwait.js"
import { createLabTurn } from "./labturn.js"
import { permissionRules } from "./permissions.js"
import { fromAgentId, isLab, planOf, policyOf, seatOf } from "../../../packages/jobs/src/index.js"
import { serverMap } from "./servers.js"
import fs from "node:fs"
import path from "node:path"
import { materialize, startMirror } from "./mirror.js"
import { createImporter } from "./native.js"
import { createPlanRoom } from "../../../packages/company/src/index.js"
import { createAccountSync } from "../../../packages/account/src/index.js"
import { createSaid, TYPED } from "../../../packages/account/src/said.js"
import { keyFor } from "../../../packages/keys/src/index.js"

const HUBS = Symbol.for("ghost-shift.harness.hubs")
// ghost's own version, as `hello` on the control socket says it.
export const VERSION = JSON.parse(fs.readFileSync(new URL("../../../package.json", import.meta.url), "utf8")).version

export function hubFor(options, { applySteer, tool }) {
  const hubs = (globalThis[HUBS] ??= new Map())
  // Hubs are shared by events folder; an instance with no folder (tests, custom sinks) gets its own.
  const key = options.events ? `events:${options.events}` : Symbol("hub")
  if (!hubs.has(key)) hubs.set(key, createHub(options, { applySteer, tool, forget: () => hubs.delete(key) }))
  return hubs.get(key)
}

// A run's end: the session's delegate slot goes to the next job in line.
const ENDED = ["session.execution.succeeded", "session.execution.failed", "session.execution.interrupted"]

function createHub(options, { applySteer, tool, forget }) {
  const instances = [] // { ctx, live: () => Map }
  const provider = options.provider ?? "lab"
  const servers = serverMap(options, provider)
  const serverListeners = new Set()
  // No key ghost holds goes into a session's log, or out to what reads it (BRODEC, the desktop): a tool's output with a
  // key in it is blanked there too.
  const log = createEventLog({ sinks: [...(options.events ? [jsonlSink(options.events)] : []), ...(options.sinks ?? [])], scrub: (data) => blankKeys(data) })
  let control = null
  let subscription = null
  const hub = {
    log,
    provider,
    servers,
    tool,
    jobs: options.jobs ?? {},
    // Current copies of the repositories ghost.json names (packages/copies), or null.
    copies: options.repositories ? createCopies({ list: readRepositories(options.repositories) }) : null,
    // Called when a named server goes down or answers again, or a remembered plan is no longer held, so each instance can re-pick its agents' models.
    onServers(listener) {
      serverListeners.add(listener)
      return () => serverListeners.delete(listener)
    },
    ctx: () => instances[0]?.ctx,
    live: () => instances[0]?.live() ?? new Map(),
    // Whether this process has read that folder's settings already: it does not read them again.
    loaded: (folder) => instances.some((instance) => instance.ctx.location?.directory === folder),
    ctxFor: (folder) => (instances.find((instance) => folder && instance.ctx.location?.directory === folder) ?? instances[0]).ctx,
    applySteer: (steer) => applySteer(hub.ctx(), steer, { provider, log, servers, pending: (session) => hub.mirror?.pending(session).catch((error) => (console.error(`ghost: ${error.message}`), null)) }),
    engineSocket: () => control?.engineSocket ?? null,
    async ownedElsewhere(session) {
      const socket = options.events ? sessionInfo(options.events, session)?.engine?.socket : null
      return Boolean(socket && socket !== control?.engineSocket && (await isLive(socket)))
    },
  }
  // The Claude Code and Codex sessions ghost mirrors (lib/mirror.js): one per process, kept in step by
  // the process that holds the control socket.
  hub.mirror = null
  let mirrorWatch = null
  let offMade = () => {}
  let importer = null
  let engine = null
  // Your ghost sessions in your company's session store, with ghost.json "account" and a sign-in
  // (packages/account): only the process holding the control socket sends, after each change and every 30 s.
  let accountWatch = null
  let offAccount = () => {}
  hub.engine = () => (engine ??= createOpenCodeEngine({ hub }))
  // What the person typed in ghost's screen that may go to their company as theirs (packages/account said.js).
  hub.said = createSaid({
    file: () => process.env[TYPED] || null,
events: (session) => (options.events ? readEvents(options.events, session, { limit: Infinity }).events : []),
  })
  const titler = createTitler({ ctx: hub.ctx })
  hub.translator = createTranslator({
    log,
    onMessage: (message) => (hub.said.heard(message), void titler(message)),
    sessionInfo: async (sessionID) => {
      const info = await hub.ctx()?.session.get({ sessionID })
      return info?.data ?? info
    },
    engine: () => ({ name: "opencode", version: hub.ctx()?.app?.version ?? null, pid: process.pid, socket: hub.engineSocket() }),
  })

  // Your own Claude Code program, one per session that runs on it (lib/claude.js).
  // In `ghost --sandbox`, Claude Code runs outside, in a Claude box of its own: the relay there starts it
  // (packages/box claude.js), and is all this side talks to.
  hub.claude = options.claude?.file
    ? createClaudeModels({
        file: options.claude.file,
        identity: options.claude.identity ?? null,
        ...(options.claude.relay ? { startChild: async (asked) => (await import("../../../packages/box/src/claude.js")).claudeClient(options.claude.relay)(asked) } : {}),
        node: options.claude.node ?? "node",
        ...(Array.isArray(options.claude.accounts) && options.claude.accounts.length ? { accounts: options.claude.accounts } : {}),
        folderOf: async (sessionID) => {
          const info = await hub.ctx()?.session.get({ sessionID }).catch(() => null)
          return (info?.data ?? info)?.location?.directory ?? null
        },
        // The move to your next Claude sign-in is written down like every other move (model.switched, next_account).
        onAccount: accountSwitched({ ctx: hub.ctx, log }),
      })
    : null

  hub.person = createPerson({ ctx: hub.ctx })
  hub.relay = createRelay({ ctx: hub.ctx, translator: hub.translator, log })
  hub.names = createNames({ eventsOf: (session) => (options.events ? readEvents(options.events, session, { limit: Infinity }).events : []) })
  const offNames = log.subscribe(hub.names.seen)
  // How long jobs take here (lib/usual.js); the guard below times them.
  hub.usual = createUsual({ file: options.events ? path.join(path.dirname(options.events), "usual.json") : null, own: (model) => isLab(model, options.models ?? {}) })
  // Delegated jobs running at once per caller (lib/children.js): delegation.maxChildren on one model when the person set
  // it, else what a server of their own carries (lib/carry.js) and three on a plan's model. And whose ask a new one is
  // (lib/asked.js), and which plans have room for more (packages/company room.js).
  hub.rank = (session) => rankOf(options.events ? readEvents(options.events, session, { limit: Infinity }).events : [])
  const offMoves = log.subscribe(({ type, session, data }) => type === "model.switched" && data?.to && hub.children.moved(session, data.to))
  const seat = (model) => seatOf(model, options.models ?? {}, servers.names)
  const set = maxChildren(options.delegation)
  hub.carry = set
    ? null
    : createCarry({
        seatOf: (ref) => {
          const model = servers.idOf(ref)
          return isLab(model, options.models ?? {}) ? seat(model) : null
        },
        taken: (place) => hub.children.taken(place),
        onMore: () => hub.children.look(),
      })
  hub.room = createPlanRoom()
  // A model on no plan: one of the person's own.
  hub.isOwn = (model) => planOf(model, (typeof options.fallover === "object" && options.fallover?.plans) || {}, options.models ?? {}, servers.names) === null
  hub.children = createChildren({ max: set ?? ((place) => (place?.startsWith("own:") ? hub.carry.limit(place) : PLAN_PLACES)), seat, onError: (error) => console.error(`ghost: a queued job did not start: ${error.message}`) })

  // The goals' shared task lists (lib/tasks.js): a holding job's every event renews its claims.
  hub.tasks = createTasks({ events: options.events ?? null, log, claimMs: options.tasks?.claimMs, mayEnd: (session, note) => hub.noTool.mayEnd(session, note) })
  // A job without the tool its work needs (lib/notool.js).
  hub.noTool = createNoTool({ ctx: hub.ctx, translator: hub.translator, jobs: options.jobs ?? {}, tasks: hub.tasks, log })
  const offNoTool = log.subscribe((event) => hub.noTool.seen(event))
  const offTasks = log.subscribe((event) => void hub.tasks.activity(event).catch(() => {}))

  // A turn a message from the company's lab began asks before everything but reading (lib/labturn.js).
  hub.labTurn = createLabTurn({
    mcp: options.mcpReadOnly ?? {},
    events: (session) => (options.events ? readEvents(options.events, session, { limit: Infinity }).events : []),
    metadata: async (sessionID) => {
      const info = await hub.ctx()?.session.get({ sessionID })
      return (info?.data ?? info)?.metadata?.ghostShift ?? null
    },
    deny: async (session, request_id, message) => {
      if (await hub.engine().pendingPermission(session, request_id)) await hub.engine().replyPermission({ session, request_id, option: "deny", message })
    },
  })
  const offLabTurn = log.subscribe((event) => void hub.labTurn.seen(event))

  // Monitors: shell commands left running whose output wakes their session (lib/monitor.js). The command is
  // decided by the rules the session runs under: its job's (with ghost.json's "jobs") and its own.
  hub.monitors = createMonitors({
    ctx: hub.ctx,
    log,
    rulesFor: (session, agent) => {
      const job = fromAgentId(String(agent ?? ""))?.job
      const own = hub.translator.rules.get(session) ?? []
      if (!job) return hub.labTurn.rules(session, own)
      return hub.labTurn.rules(session, [...permissionRules(policyOf(job, options.jobs), { delegateTool: tool, mcp: options.mcpReadOnly ?? {} }), ...own])
    },
    // Written down beside the sessions folder, so the next ghost starts them again after this one closes.
    options: { ...(options.events ? { store: path.join(path.dirname(options.events), "monitors.json") } : {}), ...(options.monitor ?? {}) },
    // The session's mode as its record says: a session in ASK mode never has a monitor started again silently.
    modeOf: (session) => {
      try {
        return options.events ? (sessionInfo(options.events, session)?.mode ?? null) : null
      } catch {
        return "ask"
      }
    },
    // A monitor is started again only for a session OpenCode still has; null while that can't be asked.
    sessionExists: async (sessionID) => {
      const ctx = hub.ctx()
      if (!ctx) return null
      try {
        const info = await ctx.session.get({ sessionID })
        if (info?.error) return info.response?.status === 404 || /not ?found/i.test(JSON.stringify(info.error)) ? false : null
        return Boolean(info && ("data" in info ? info.data : info))
      } catch (error) {
        return error?.status === 404 || /not ?found/i.test(String(error?.message ?? "")) ? false : null
      }
    },
  })
  // The ghost holding the control socket starts again the monitors a closed or crashed ghost left: when it
  // starts, and each minute after (it may take the socket over from another ghost later).
  let monitorResume = null
  const primary = () => Boolean(control?.isPrimary())
  const resumeMonitors = () =>
    void (primary() ? hub.monitors.resume({ may: () => primary() && monitorResume !== null }) : Promise.resolve(null))
      .then((done) => {
        if (done?.resumed.length) console.error(`ghost: ${done.resumed.length} monitor${done.resumed.length === 1 ? "" : "s"} started again where ${done.resumed.length === 1 ? "it" : "they"} left off`)
      })
      .catch((error) => console.error(`ghost: monitors could not be started again: ${error.message}`))

  // Sessions a ghost that is gone left in the middle of a turn say so (lib/cutoff.js), at the same moments.
  const cutOff = options.events ? createCutOff({ events: options.events, own: hub.engineSocket, may: () => primary() && monitorResume !== null, onCut: () => accountWatch?.nudge() }) : null
  const sayCutOff = () =>
    void (primary() && cutOff ? cutOff.look() : Promise.resolve([]))
      .then((cut) => {
        if (cut.length) console.error(`ghost: ${cut.length} session${cut.length === 1 ? " was" : "s were"} cut off when ghost ended; send ${cut.length === 1 ? "it" : "them"} on with a message`)
      })
      .catch((error) => console.error(`ghost: sessions cut off could not be marked: ${error.message}`))

  // Messages between this computer's sessions (lib/talk.js); what waited while no ghost ran goes to ghost's sessions now.
  // With an account, also those of the company's lab (packages/talk lab.js): kept by the process with the control socket.
  const account = options.account ? createAccountSync(options, { env: { ...process.env, BROMIGOS_TOKEN: keyFor("BROMIGOS_TOKEN", options.account.store) } }) : null
  hub.talk = createTalkTool({ options, ctx: hub.ctx, account, held: (session) => hub.labTurn.holds(session), active: () => !control || control.isPrimary(), onError: (error) => console.error(`ghost: messages from your lab: ${error.message}`) })
  let labWatch = null
  let threadWatch = null

  // What will wake a session that has gone quiet (packages/session wakes.js), the one place that knows it. OpenCode's own
  // background shells and child sessions are the asker's to see; a job in line, one still starting, or one that runs in
  // its own worktree without being a child is known only here.
  const offWakes = answersWakes((session) => {
    if (hub.monitors.wakes(session)) return "a monitor"
    if (hub.children.running(session) + hub.children.queued(session) > 0) return "a job it handed out"
    if (hub.talk?.wakes(session)) return "an answer from another session"
    return null
  })

  // Reviews sized to their change (lib/review.js); it learns each job's returned branch from the stream.
  hub.reviews = createReviews({ log, options: options.review ?? {}, events: (session) => (options.events ? readEvents(options.events, session, { limit: Infinity }).events : []) })
  const offReviews = log.subscribe((event) => hub.reviews.seen(event))

  // A session whose plan runs out moves to the next model (lib/fallover.js); on unless `fallover: false`.
  const falloverOn = options.fallover !== false && options.fallover?.enabled !== false
  hub.fallover = falloverOn
    ? createFallover({
        ctx: hub.ctx,
        provider,
        log,
        translator: hub.translator,
        liveModel: (agent) => servers.idOfRow(hub.live().get(agent)),
        available: () => instances[0]?.routes?.() ?? null,
        engines: () => new Set(options.engines ?? []),
        models: options.models ?? {},
        options: typeof options.fallover === "object" ? options.fallover : {},
        servers,
        down: Array.isArray(options.serversDown) ? options.serversDown : [],
        modelError: (session) => hub.claude?.errorOf(session),
        claude: () => hub.claude,
        spentFile: options.spentFile ?? null,
        onServers: (change) => {
          for (const listener of serverListeners) Promise.resolve(listener(change)).catch(() => {})
          hub.children.look()
        },
      })
    : null
  // The loop guard and claim checks (lib/guard.js); on unless `guard: false`.
  hub.guard =
    options.guard === false || options.guard?.enabled === false
      ? null
      : createGuardRunner({
          ctx: hub.ctx,
          provider,
          log,
          translator: hub.translator,
          fallover: hub.fallover,
          servers,
          available: () => instances[0]?.routes?.() ?? null,
          engines: () => new Set(options.engines ?? []),
          models: options.models ?? {},
          options: typeof options.guard === "object" ? options.guard : {},
          usual: hub.usual,
        })
  const types = [...new Set([...SUBSCRIBED, ...(hub.carry ? CARRY_EVENTS : []), ...(hub.fallover ? FALLOVER_EVENTS : [])])]

  const subscribe = () => {
    subscription?.abort()
    const first = instances[0]
    if (!first) return
    const controller = new AbortController()
    subscription = controller
    ;(async () => {
      for await (const event of first.ctx.event.subscribe({ types, signal: controller.signal })) {
        if (CARRY_EVENTS.includes(event.type)) {
          hub.carry?.heard(event)
          continue
        }
        if (SUBSCRIBED.includes(event.type)) await hub.translator.handle(event).catch(() => {})
        // An interruption fallover asked for only to move a job to another model is not its end: the job goes on, keeps
        // its slot, and its answer is still brought back when it really ends. Only that one interruption is passed over.
        const moving = event.type === "session.execution.interrupted" && Boolean(hub.fallover?.tookOver(event.data?.sessionID))
        if (ENDED.includes(event.type) && !moving) {
          await hub.relay.ended(event.data?.sessionID, event.type.split(".").at(-1)).catch((error) => console.error(`ghost: a job's answer did not reach its caller: ${error.message}`))
          await hub.noTool.ended(event.data?.sessionID).catch((error) => console.error(`ghost: a file that was not written was not told: ${error.message}`))
          // The slot is freed in every mode; `ghost run` also learns an answer is on its way.
          const caller = hub.children.finished(event.data?.sessionID)
          hub.runWait?.ended(caller)
        }
        if (hub.fallover) await hub.fallover.handle(event).catch((error) => console.error(`ghost: plan fallover: ${error.message}`))
      }
    })().catch(() => {})
  }

  const startControl = async () => {
    const paths = options.control === false || !options.events ? null : controlPaths(options.controlEnv ?? process.env)
    if (!paths) return
    let serving = null
    const forward = (...args) => serving.forward(...args)
    const protocol = createControl({ engine: hub.engine(), eventsDir: options.events, version: VERSION, forward, mirror: hub.mirror, log })
    try {
      control = await startControlServer({ paths, control: protocol })
      serving = { forward: makeForwarder({ eventsDir: options.events, enginesDir: paths.engines, ownSocket: control.engineSocket }) }
    } catch (error) {
      control = null
      console.error(`ghost: control socket off: ${error.message}`)
    }
  }
  let controlStarted = null

  hub.attach = async (instance) => {
    instances.push(instance)
    if (instances.length === 1) {
      // GHOST_MIRROR=off where ghost runs turns it off too (the unit tests do, so they never read the tester's own sessions).
      if (options.events && options.mirror !== false && process.env.GHOST_MIRROR !== "off" && !hub.mirror) {
        try {
          hub.mirror = startMirror({ options, log })
        } catch (error) {
          console.error(`ghost: sessions from Claude Code and Codex are off: ${error.message}`)
        }
      }
      controlStarted ??= startControl()
      await controlStarted
      if (!monitorResume && options.events) {
        monitorResume = setInterval(() => {
          resumeMonitors()
          sayCutOff()
        }, 60_000)
        monitorResume.unref?.()
        resumeMonitors()
        sayCutOff()
        if (primary()) void hub.talk?.deliverKept().catch((error) => console.error(`ghost: messages kept for your sessions were not delivered: ${error.message}`))
      }
      // Watched once the control socket is settled: only the process holding it keeps the mirror.
      if (hub.mirror && !mirrorWatch) {
        const active = () => !control || control.isPrimary()
        // The newest mirrored sessions in OpenCode's own session list, after each pass that changed something.
        let making = Promise.resolve()
        const native = options.mirror?.native
        importer = native === 0 ? null : createImporter({ binary: process.env.GHOST_OPENCODE_BIN || process.execPath })
        const make = () =>
          (making = making
            .then(() => (importer && active() && hub.ctx() ? materialize({ mirror: hub.mirror, engine: hub.engine(), importer, ...(Number.isInteger(native) ? { limit: native } : {}) }) : null))
            .catch((error) => console.error(`ghost: listing Claude Code and Codex sessions in OpenCode: ${error.message}`)))
        offMade = hub.mirror.onChange(make)
        mirrorWatch = hub.mirror.watch({ active })
        mirrorWatch.first.then(make)
      }
      if (account && !accountWatch) {
        accountWatch = account.watch({
          active: () => !control || control.isPrimary(),
          onResult: (result) => {
            if (result?.message) console.error(`ghost: sessions to your account: ${result.message}`)
          },
          onError: (error) => console.error(`ghost: sessions to your account: ${error.message}`),
        })
        offAccount = log.subscribe((event) => {
          accountWatch?.nudge()
          if (labWatch) hub.talk.lab.seen(event)
        })
        // `ghost run` ends with its own work; it takes no messages.
        if (hub.talk?.lab && !waitsInRun()) labWatch = hub.talk.lab.watch()
        if (hub.talk?.thread && !waitsInRun()) threadWatch = hub.talk.thread.watch()
      }
      subscribe()
    }
    return async () => {
      const index = instances.indexOf(instance)
      if (index >= 0) instances.splice(index, 1)
      if (index === 0) subscribe()
      if (instances.length === 0) {
        subscription?.abort()
        clearInterval(monitorResume)
        monitorResume = null
        hub.monitors.stopAll()
        hub.claude?.close()
        offTasks()
        offNoTool()
        offLabTurn()
        hub.labTurn.stop()
        offReviews()
        offMoves()
        offNames()
        offWakes()
        hub.fallover?.close()
        hub.guard?.close()
        hub.runWait?.close()
        hub.runWait = null
        offMade()
        offAccount()
        hub.talk?.lab?.stop()
        hub.talk?.thread?.stop()
        await Promise.all([labWatch, threadWatch])
        labWatch = threadWatch = null
        await accountWatch?.stop()
        accountWatch = null
        importer?.stop()
        await mirrorWatch?.stop()
        mirrorWatch = null
        hub.mirror = null
        await control?.close()
        control = null
        controlStarted = null
        forget()
      }
    }
  }
  return hub
}
