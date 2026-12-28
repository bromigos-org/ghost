// A job's interruption, through the hub as OpenCode delivers it: one ghost asked for only to move the job to another
// model (lib/fallover.js, a long rate-limit retry) is not the job's end; any other interruption is.
//
// The events are OpenCode 2.4.5's own (contract/hosts.json pin), as its event schema defines them, read from the
// published @opencode/cli-linux-x64@2.4.5 program on 2026-12-22:
//   session.execution.interrupted  { sessionID, reason: "user" | "shutdown" | "superseded" | "inactivity" }
//   session.execution.succeeded    { sessionID }
//   session.retry.scheduled        as test/fallover.test.js sends it
//   POST /api/session/:sessionID/interrupt  answers { interrupted: boolean }, "Whether an active execution owned by
//                                           this OpenCode process was interrupted"; false means nothing was running;
//                                           an unknown session is refused: HTTP 404 with the body
//                                           { _tag: "SessionNotFoundError", sessionID, message: "Session not found: <id>" }
// and the promise client a plugin's ctx calls (same program) hands back the parsed body bare on 200 and, on a
// declared status such as that 404, throws `Object.assign(Error(body.message), body)` named after `_tag`.
// Read from https://registry.npmjs.org/@opencode/cli-linux-x64/-/cli-linux-x64-2.4.5.tgz (sha256 b8267b62...c7e),
// the route "session.interrupt" (SessionInterruptResponse, error SessionNotFoundError, httpApiStatus 404) and the
// client's `declaredStatuses` handling, on 2026-12-22. No live OpenCode was called.
// The stand-in's interrupt publishes that event only for a session that is running, as OpenCode's coordinator does
// when it settles a run it stopped; a session that is not running has no run to stop, nothing is published, and it
// answers { interrupted: false }.
import assert from "node:assert/strict"
import { test } from "node:test"
import { hubFor } from "../lib/hub.js"
import { CONTINUE_TEXT } from "../lib/fallover.js"
import { memorySink } from "../../../packages/session/src/index.js"

process.env.GHOST_MIRROR = "off"

const LIMIT_BODY = JSON.stringify({ type: "error", error: { type: "rate_limit_error", message: "This request would exceed your account's rate limit." } })
const longRetry = (sessionID) => ({ type: "session.retry.scheduled", data: { sessionID, error: { type: "provider.rate-limit", status: 429, message: "rate limit", response: { body: LIMIT_BODY }, retryAfterMs: 3600_000 } } })
const tree = { directory: "/state/worktrees/repo-1/builder-abc123", branch: "ghost/builder-abc123" }

// What OpenCode 2.4.5's client throws for its 404 body (see the head of this file).
function sessionNotFound(sessionID) {
  const body = { _tag: "SessionNotFoundError", sessionID, message: `Session not found: ${sessionID}` }
  const error = Object.assign(new Error(body.message), body)
  error.name = body._tag
  return error
}

function fakeOpenCode() {
  // What a call fails with, set by a test: { switch, prompt (to the job), interrupt, unflagged }.
  const fail = {}
  const queue = []
  let wake = null
  const running = new Set()
  const prompts = []
  const calls = []
  const sessions = { ses_lead: { id: "ses_lead", agent: "lead" }, ses_job: { id: "ses_job", agent: "builder", model: { providerID: "lab", id: "chatgpt-main" } } }
  const publish = (event) => (queue.push(event), wake?.())
  const ctx = {
    session: {
      get: async ({ sessionID }) => ({ data: sessions[sessionID] }),
      prompt: async (input) => {
        if (fail.prompt && input.sessionID === "ses_job") throw new Error(fail.prompt)
        prompts.push(input)
        running.add(input.sessionID)
        return { id: "msg" }
      },
      synthetic: async (input) => void prompts.push(input),
      switchModel: async ({ sessionID, model }) => {
        calls.push(["switch", model.id])
        if (fail.switch) throw new Error(fail.switch)
        sessions[sessionID].model = model
      },
      interrupt: async ({ sessionID }) => {
        calls.push(["interrupt", sessionID])
        if (fail.interrupt) throw new Error(fail.interrupt)
        if (!Object.hasOwn(sessions, sessionID)) throw sessionNotFound(sessionID)
        const interrupted = running.delete(sessionID)
        if (interrupted) publish({ type: "session.execution.interrupted", data: { sessionID, reason: "user" } })
        // `fail.unflagged`: an answer that carries no flag, as the older tests' stand-ins give; OpenCode 2.4.5's
        // own always carries it (see the head of this file).
        return fail.unflagged ? {} : { interrupted }
      },
    },
    event: {
      subscribe: ({ signal }) => ({
        async *[Symbol.asyncIterator]() {
          while (!signal.aborted) {
            while (queue.length) yield queue.shift()
            await new Promise((resolve) => {
              wake = resolve
              signal.addEventListener("abort", resolve, { once: true })
            })
          }
        },
      }),
    },
  }
  return {
    ctx,
    fail,
    prompts,
    calls,
    running,
    publish,
    // The run ends on its own, with its last text.
    finish: (sessionID, text) => {
      running.delete(sessionID)
      publish({ type: "session.text.ended", data: { sessionID, text } })
      publish({ type: "session.execution.succeeded", data: { sessionID } })
    },
  }
}

async function rig({ fail = {} } = {}) {
  const opencode = fakeOpenCode()
  const sink = memorySink()
  const hub = hubFor({ sinks: [sink], fallover: { timeZone: "America/Los_Angeles" }, guard: false }, { applySteer: async () => {}, tool: "delegate" })
  const detach = await hub.attach({ ctx: opencode.ctx, live: () => new Map() })
  // The Lead handed the Builder its work: it runs in its own worktree, and ghost brings its answer back.
  await hub.children.admit("ses_lead", async () => "ses_job").started
  hub.relay.watch("ses_job", { caller: "ses_lead", name: "the Builder", tree })
  await opencode.ctx.session.prompt({ sessionID: "ses_job", text: "Build it." })
  opencode.prompts.length = 0
  Object.assign(opencode.fail, fail)
  const returned = () => sink.events.filter((e) => e.type === "job.returned")
  const toLead = () => opencode.prompts.filter((p) => p.sessionID === "ses_lead")
  const notes = () => sink.events.filter((e) => e.type === "note" && e.session === "ses_job").map((e) => e.data.text)
  // The job's run as the hub recorded it, from the events OpenCode published (lib/translate.js).
  const runs = () => sink.events.filter((e) => e.session === "ses_job" && (e.type === "run.started" || e.type === "run.ended")).map((e) => (e.type === "run.ended" ? `ended:${e.data.outcome}` : "started"))
  return { opencode, hub, detach, returned, toLead, notes, runs }
}

// Waits until `until()` holds; a marker that never arrives fails the test here, naming what it waited for, so a
// later assertion never reads a state the hub did not reach (an event it never processed) as the expected one.
const settle = async (until, ms = 2000, what = String(until)) => {
  const end = Date.now() + ms
  while (!until()) {
    if (Date.now() >= end) throw new Error(`timed out after ${ms} ms waiting for: ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

// The hub has read the interruption fallover made and the job's next run: both are on the session's record.
const movedOn = (r) => {
  const seen = r.runs()
  const stop = seen.indexOf("ended:interrupted")
  return stop >= 0 && seen.indexOf("started", stop) > stop
}

test("the interruption tests' wait fails, naming what it waited for, when its marker never arrives", async () => {
  // Through the hub: a move whose next run's start OpenCode never publishes. No job.returned is recorded either way,
  // so only the wait tells "the hub read it and the job goes on" from "the hub never got that far".
  const r = await rig()
  r.opencode.publish(longRetry("ses_job"))
  await settle(() => r.opencode.prompts.some((p) => p.sessionID === "ses_job"), 2000, "fallover's carry-on prompt")
  await settle(() => r.runs().includes("ended:interrupted"), 2000, "the hub to record the interruption fallover made")
  await assert.rejects(settle(() => movedOn(r), 200, "the hub to record the job's interruption and its next run"), {
    message: "timed out after 200 ms waiting for: the hub to record the job's interruption and its next run",
  })
  assert.equal(r.returned().length, 0, "an absent return here proves nothing: the marker never came")
  // Once OpenCode publishes the start, the same wait sees it.
  r.opencode.publish({ type: "session.execution.started", data: { sessionID: "ses_job" } })
  await settle(() => movedOn(r), 2000, "the hub to record the job's interruption and its next run")
  await r.detach()
})

test("an interruption ghost requested to move a job to another model is not the job's end; its real end is returned once", async () => {
  const r = await rig()
  r.opencode.publish(longRetry("ses_job"))
  await settle(() => r.opencode.prompts.some((p) => p.sessionID === "ses_job"))
  assert.deepEqual(r.opencode.calls.map((c) => c[0]), ["interrupt", "switch"], "fallover stopped the retry and moved the job")
  assert.deepEqual(r.opencode.prompts.map((p) => [p.sessionID, p.text]), [["ses_job", CONTINUE_TEXT]], "and asked it to carry on")
  // Let the hub read the interrupted event OpenCode published, and the next run's start behind it.
  r.opencode.publish({ type: "session.execution.started", data: { sessionID: "ses_job" } })
  await settle(() => movedOn(r), 2000, "the hub to record the job's interruption and its next run")
  assert.equal(r.toLead().length, 0, "no answer goes to the Lead: the job is still working")
  assert.equal(r.returned().length, 0, "no job.returned for a job that goes on")
  assert.equal(r.hub.children.running("ses_lead"), 1, "the job keeps its slot")
  assert.ok(r.hub.relay.watching("ses_job"), "its answer is still awaited")

  r.opencode.finish("ses_job", "built.txt written and committed")
  await settle(() => r.toLead().length > 0 && r.hub.children.running("ses_lead") === 0)
  assert.equal(r.toLead().length, 1)
  assert.match(r.toLead()[0].text, /^Answer from the Builder \(session ses_job\), which finished\..*\n\nbuilt\.txt written and committed$/s)
  assert.deepEqual(r.returned().map((e) => e.data.outcome), ["succeeded"])
  assert.equal(r.hub.children.running("ses_lead"), 0, "the slot is free once it really ended")
  await r.detach()
})

test("an interruption ghost did not request (a person's stop) still ends the job, even after a move", async () => {
  const r = await rig()
  // A move first: its interruption is passed over, and only that one.
  r.opencode.publish(longRetry("ses_job"))
  await settle(() => r.opencode.prompts.some((p) => p.sessionID === "ses_job"))
  r.opencode.publish({ type: "session.execution.started", data: { sessionID: "ses_job" } })
  await settle(() => movedOn(r), 2000, "the hub to record the job's interruption and its next run")
  assert.equal(r.returned().length, 0)
  // Then the person stops the job on the new model.
  r.opencode.running.delete("ses_job")
  r.opencode.publish({ type: "session.execution.interrupted", data: { sessionID: "ses_job", reason: "user" } })
  await settle(() => r.toLead().length > 0 && r.hub.children.running("ses_lead") === 0)
  assert.equal(r.toLead().length, 1)
  assert.match(r.toLead()[0].text, /which ended \(interrupted\)\./)
  assert.deepEqual(r.returned().map((e) => e.data.outcome), ["interrupted"])
  assert.equal(r.hub.children.running("ses_lead"), 0)
  assert.equal(r.hub.relay.watching("ses_job"), false)
  await r.detach()
})

test("an interruption not requested by ghost ends the job at once", async () => {
  const r = await rig()
  r.opencode.running.delete("ses_job")
  r.opencode.publish({ type: "session.execution.interrupted", data: { sessionID: "ses_job", reason: "user" } })
  await settle(() => r.toLead().length > 0 && r.hub.children.running("ses_lead") === 0)
  assert.match(r.toLead()[0]?.text ?? "", /which ended \(interrupted\)\./)
  assert.deepEqual(r.returned().map((e) => e.data.outcome), ["interrupted"])
  assert.equal(r.hub.children.running("ses_lead"), 0)
  await r.detach()
})

// What the hub says on its own log, while `run` runs.
async function logged(run) {
  const lines = []
  const original = console.error
  console.error = (...args) => lines.push(args.join(" "))
  try {
    await run(lines)
  } finally {
    console.error = original
  }
  return lines
}

test("a person's stop queued behind the retry ends the job: fallover's interrupt finds nothing running and moves nothing", async () => {
  const r = await rig()
  // OpenCode published the long retry, then the person stopped the run; the hub reads both in that order.
  r.opencode.publish(longRetry("ses_job"))
  r.opencode.running.delete("ses_job")
  r.opencode.publish({ type: "session.execution.interrupted", data: { sessionID: "ses_job", reason: "user" } })
  await settle(() => r.toLead().length > 0 && r.hub.children.running("ses_lead") === 0)
  assert.deepEqual(r.opencode.calls.map((c) => c[0]), ["interrupt"], "nothing was running, so nothing was switched")
  assert.equal(r.opencode.prompts.filter((p) => p.sessionID === "ses_job").length, 0, "the stopped job is not asked to carry on")
  assert.equal(r.toLead().length, 1)
  assert.match(r.toLead()[0].text, /which ended \(interrupted\)\./)
  assert.deepEqual(r.returned().map((e) => e.data.outcome), ["interrupted"])
  assert.equal(r.hub.children.running("ses_lead"), 0, "the slot is free")
  assert.equal(r.hub.relay.watching("ses_job"), false)
  await r.detach()
})

for (const [step, fail] of [
  ["switch", { switch: "model not found" }],
  ["prompt", { prompt: "session busy" }],
]) {
  test(`a move that fails at its ${step} after the interrupt ends the job, and says why`, async () => {
    const r = await rig({ fail })
    const lines = await logged(async () => {
      r.opencode.publish(longRetry("ses_job"))
      await settle(() => r.toLead().length > 0 && r.hub.children.running("ses_lead") === 0)
    })
    assert.equal(r.opencode.calls[0][0], "interrupt")
    assert.equal(r.toLead().length, 1, "the answer goes to the Lead")
    assert.match(r.toLead()[0].text, /which ended \(interrupted\)\./)
    assert.deepEqual(r.returned().map((e) => e.data.outcome), ["interrupted"])
    assert.equal(r.hub.children.running("ses_lead"), 0, "the slot is free")
    assert.equal(r.hub.relay.watching("ses_job"), false)
    assert.ok(r.notes().some((text) => text.includes("the move failed") && text.includes(Object.values(fail)[0])), "the session says the move failed")
    assert.ok(lines.some((line) => line.includes("ghost: plan fallover: could not move ses_job") && line.includes(Object.values(fail)[0])), "and the hub's log says it")
    // Nothing of the failed move is left behind to pass over a later stop.
    assert.equal(r.hub.fallover.tookOver("ses_job"), false)
    await r.detach()
  })
}

test("when fallover's interrupt call fails, it says so and moves nothing; the job's turn was not stopped and keeps its slot", async () => {
  const r = await rig({ fail: { interrupt: "connection reset" } })
  const lines = await logged(async (said) => {
    r.opencode.publish(longRetry("ses_job"))
    await settle(() => r.notes().length > 0 && said.length > 0)
  })
  assert.deepEqual(r.opencode.calls.map((c) => c[0]), ["interrupt"], "no switch after a failed interrupt")
  assert.equal(r.opencode.prompts.filter((p) => p.sessionID === "ses_job").length, 0, "no carry-on prompt")
  assert.ok(r.notes().some((text) => text.includes("could not stop this session's retry") && text.includes("connection reset")))
  assert.ok(lines.some((line) => line.includes("ghost: plan fallover: could not interrupt ses_job") && line.includes("connection reset")))
  assert.equal(r.toLead().length, 0, "the job has not ended")
  assert.equal(r.hub.children.running("ses_lead"), 1, "and keeps its slot")
  assert.ok(r.hub.relay.watching("ses_job"))
  // Its real end, later, is returned as usual.
  r.opencode.finish("ses_job", "done after the retry")
  await settle(() => r.toLead().length > 0 && r.hub.children.running("ses_lead") === 0)
  assert.deepEqual(r.returned().map((e) => e.data.outcome), ["succeeded"])
  await r.detach()
})

test("the stand-in answers and refuses as OpenCode 2.4.5's client does", async () => {
  const opencode = fakeOpenCode()
  await assert.rejects(opencode.ctx.session.interrupt({ sessionID: "ses_gone" }), { name: "SessionNotFoundError", _tag: "SessionNotFoundError", sessionID: "ses_gone", message: "Session not found: ses_gone" })
  // A name an object inherits is no session either.
  for (const sessionID of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
    await assert.rejects(opencode.ctx.session.interrupt({ sessionID }), { name: "SessionNotFoundError", sessionID })
  }
  assert.deepEqual(await opencode.ctx.session.interrupt({ sessionID: "ses_job" }), { interrupted: false }, "nothing running: nothing interrupted, nothing published")
  await opencode.ctx.session.prompt({ sessionID: "ses_job", text: "Build it." })
  assert.deepEqual(await opencode.ctx.session.interrupt({ sessionID: "ses_job" }), { interrupted: true })
})

test("an interrupt answer that does not confirm the stop passes over nothing: the move goes on, and the interruption ends the job", async () => {
  const r = await rig({ fail: { unflagged: true } })
  r.opencode.publish(longRetry("ses_job"))
  await settle(() => r.toLead().length > 0 && r.hub.children.running("ses_lead") === 0)
  assert.deepEqual(r.opencode.calls.map((c) => c[0]), ["interrupt", "switch"], "the move itself goes on, as before")
  assert.deepEqual(r.opencode.prompts.filter((p) => p.sessionID === "ses_job").map((p) => p.text), [CONTINUE_TEXT])
  assert.equal(r.toLead().length, 1, "an unconfirmed interruption is the job's end")
  assert.match(r.toLead()[0].text, /which ended \(interrupted\)\./)
  assert.deepEqual(r.returned().map((e) => e.data.outcome), ["interrupted"])
  assert.equal(r.hub.children.running("ses_lead"), 0, "and frees its slot")
  assert.equal(r.hub.fallover.tookOver("ses_job"), false, "no mark is left to pass over a later stop")
  await r.detach()
})
