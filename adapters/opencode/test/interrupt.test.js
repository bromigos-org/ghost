// A job's interruption, through the hub as OpenCode delivers it: one ghost asked for only to move the job to another
// model (lib/fallover.js, a long rate-limit retry) is not the job's end; any other interruption is.
//
// The events are OpenCode 2.4.5's own (contract/hosts.json pin), as its event schema defines them, read from the
// published @opencode/cli-linux-x64@2.4.5 program on 2026-12-22:
//   session.execution.interrupted  { sessionID, reason: "user" | "shutdown" | "superseded" | "inactivity" }
//   session.execution.succeeded    { sessionID }
//   session.retry.scheduled        as test/fallover.test.js sends it
// The stand-in's interrupt publishes that event only for a session that is running, as OpenCode's coordinator does
// when it settles a run it stopped; a session that is not running has no run to stop, and nothing is published.
import assert from "node:assert/strict"
import { test } from "node:test"
import { hubFor } from "../lib/hub.js"
import { CONTINUE_TEXT } from "../lib/fallover.js"
import { memorySink } from "../../../packages/session/src/index.js"

process.env.GHOST_MIRROR = "off"

const LIMIT_BODY = JSON.stringify({ type: "error", error: { type: "rate_limit_error", message: "This request would exceed your account's rate limit." } })
const longRetry = (sessionID) => ({ type: "session.retry.scheduled", data: { sessionID, error: { type: "provider.rate-limit", status: 429, message: "rate limit", response: { body: LIMIT_BODY }, retryAfterMs: 3600_000 } } })
const tree = { directory: "/state/worktrees/repo-1/builder-abc123", branch: "ghost/builder-abc123" }

function fakeOpenCode() {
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
      prompt: async (input) => (prompts.push(input), running.add(input.sessionID), { id: "msg" }),
      switchModel: async ({ sessionID, model }) => (calls.push(["switch", model.id]), (sessions[sessionID].model = model)),
      interrupt: async ({ sessionID }) => {
        calls.push(["interrupt", sessionID])
        if (running.delete(sessionID)) publish({ type: "session.execution.interrupted", data: { sessionID, reason: "user" } })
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

async function rig() {
  const opencode = fakeOpenCode()
  const sink = memorySink()
  const hub = hubFor({ sinks: [sink], fallover: { timeZone: "America/Los_Angeles" }, guard: false }, { applySteer: async () => {}, tool: "delegate" })
  const detach = await hub.attach({ ctx: opencode.ctx, live: () => new Map() })
  // The Lead handed the Builder its work: it runs in its own worktree, and ghost brings its answer back.
  await hub.children.admit("ses_lead", async () => "ses_job").started
  hub.relay.watch("ses_job", { caller: "ses_lead", name: "the Builder", tree })
  await opencode.ctx.session.prompt({ sessionID: "ses_job", text: "Build it." })
  opencode.prompts.length = 0
  const returned = () => sink.events.filter((e) => e.type === "job.returned")
  const toLead = () => opencode.prompts.filter((p) => p.sessionID === "ses_lead")
  return { opencode, hub, detach, returned, toLead }
}

const settle = async (until, ms = 2000) => {
  const end = Date.now() + ms
  while (!until() && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 5))
}

test("an interruption ghost requested to move a job to another model is not the job's end; its real end is returned once", async () => {
  const r = await rig()
  r.opencode.publish(longRetry("ses_job"))
  await settle(() => r.opencode.prompts.some((p) => p.sessionID === "ses_job"))
  assert.deepEqual(r.opencode.calls.map((c) => c[0]), ["interrupt", "switch"], "fallover stopped the retry and moved the job")
  assert.deepEqual(r.opencode.prompts.map((p) => [p.sessionID, p.text]), [["ses_job", CONTINUE_TEXT]], "and asked it to carry on")
  // Let the hub read the interrupted event OpenCode published.
  r.opencode.publish({ type: "session.execution.started", data: { sessionID: "ses_job" } })
  await new Promise((resolve) => setTimeout(resolve, 50))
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
  await new Promise((resolve) => setTimeout(resolve, 50))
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
