// The end-to-end proof that handing off a live ghost session to the fleet keeps a signed bundle: the
// session's history as an ATIF trajectory and a written brief (ghost#274). It goes through the control
// socket's `session.handoff`, as `ghost handoff` does, and checks the result with node's own crypto, not
// only with the package's verifier.
import assert from "node:assert/strict"
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { ATIF_SCHEMA, createEventLog, jsonlSink, validateSteer } from "../../session/src/index.js"
import { createControl } from "../../control/src/index.js"
import { HANDOFF_DOMAIN, handoffKey, verifyHandoff } from "../src/index.js"
import { tempDir } from "../../../test/temp.js"

// A running ghost that holds one session. Like the real one (adapters/opencode/lib/engine.js, `owns` and
// `steer`), it says it owns only the sessions it runs, and it takes only a steer that validateSteer passes
// (packages/session/src/index.js) for a session it owns: anything else throws instead of being recorded.
function liveEngine(owned) {
  const steers = []
  return {
    steers,
    info: () => ({ name: "stand-in" }),
    owns: async (session) => session === owned,
    steer: async (steer) => {
      const problems = validateSteer(steer)
      if (problems.length) throw Object.assign(new Error(problems.join("; ")), { code: "bad_request" })
      if (steer.session !== owned) throw Object.assign(new Error(`no session ${steer.session}`), { code: "not_found" })
      steers.push(steer)
    },
  }
}

async function liveSession(eventsDir) {
  const log = createEventLog({ sinks: [jsonlSink(eventsDir)] })
  const session = "ses_export"
  await log.emit(session, "session.started", { job: "lead", folder: "/work/shop", title: "Fix the cart total", model: "test-model" }, { actor: "engine" })
  await log.emit(session, "message.user", { text: "Fix the cart total: it adds the shipping twice." }, { actor: "person" })
  await log.emit(session, "message.assistant", { text: "I'll look at cart.js." }, { actor: "agent" })
  await log.emit(session, "tool.started", { call: "call_1", tool: "read", summary: "cart.js" }, { actor: "agent" })
  await log.emit(session, "tool.finished", { call: "call_1", ok: true, summary: "read 120 lines" }, { actor: "agent" })
  await log.emit(session, "message.assistant", { text: "Shipping is now added once; the cart tests pass." }, { actor: "agent" })
  return { log, session }
}

test(`a live session handed off keeps a signed bundle: its trajectory is ${ATIF_SCHEMA} with the session's steps, and its brief has a goal`, async () => {
  assert.equal(ATIF_SCHEMA, "ATIF-v1.8")
  const state = tempDir("handoff-export-")
  const eventsDir = path.join(state, "sessions")
  const { log, session } = await liveSession(eventsDir)
  const engine = liveEngine(session)
  const control = createControl({ engine, eventsDir, log })

  const made = await control.handle({ id: 1, method: "session.handoff", params: { session, company: "acme" } })
  assert.equal(made.ok, true, JSON.stringify(made))
  const { handoff } = made.result
  assert.equal(made.result.stopped, true)
  assert.deepEqual(engine.steers.map((steer) => [steer.kind, steer.session]), [["stop", session]], "the live session is stopped once handed off")

  // The Ed25519 signature: over the domain and the payload's bytes, by this machine's key, checked with
  // node's crypto directly and then by the verifier the lead uses, pinned to that key.
  const key = handoffKey(path.join(state, "handoff"), { create: false })
  assert.ok(key, "the hand-off made this machine's key")
  assert.equal(handoff.key, key.key)
  assert.match(handoff.sig, /^ed25519:/)
  const signed = Buffer.concat([Buffer.from(HANDOFF_DOMAIN), Buffer.from(handoff.payload)])
  const publicKey = crypto.createPublicKey(key.privateKey)
  assert.equal(publicKey.asymmetricKeyType, "ed25519")
  assert.ok(crypto.verify(null, signed, publicKey, Buffer.from(handoff.sig.slice("ed25519:".length), "base64")), "the signature verifies")
  const tampered = Buffer.concat([Buffer.from(HANDOFF_DOMAIN), Buffer.from(handoff.payload.replace("cart total", "cart totals"))])
  assert.equal(crypto.verify(null, tampered, publicKey, Buffer.from(handoff.sig.slice("ed25519:".length), "base64")), false, "a changed payload does not")
  const payload = verifyHandoff(handoff, { keys: [key.key] })
  assert.deepEqual([payload.session, payload.company], [session, "acme"])

  // The kept bundle is the one the signature covers: its bytes hash to the signed sha256.
  const file = path.join(state, "bundles", "acme", `${payload.bundle.id}.json`)
  assert.ok(fs.existsSync(file), "the bundle is kept with the company's")
  const bytes = fs.readFileSync(file)
  assert.equal(crypto.createHash("sha256").update(bytes).digest("hex"), payload.bundle.sha256)
  const bundle = JSON.parse(bytes)
  const changed = JSON.stringify({ ...bundle, brief: { ...bundle.brief, goal: "something else" } })
  assert.notEqual(crypto.createHash("sha256").update(changed).digest("hex"), payload.bundle.sha256, "a bundle changed after signing no longer matches")

  // The trajectory: ATIF-v1.8, one step per message of the session, the tool call and its result on the
  // step that made it, and the step count the signed payload names.
  const { trajectory, brief } = bundle
  assert.equal(trajectory.schema_version, "ATIF-v1.8")
  assert.equal(trajectory.session_id, session)
  assert.deepEqual(trajectory.steps.map((step) => [step.step_id, step.source, step.message]), [
    [1, "user", "Fix the cart total: it adds the shipping twice."],
    [2, "agent", "I'll look at cart.js."],
    [3, "agent", "Shipping is now added once; the cart tests pass."],
  ])
  assert.deepEqual(trajectory.steps[1].tool_calls.map((call) => [call.tool_call_id, call.function_name]), [["call_1", "read"]])
  assert.deepEqual(trajectory.steps[1].observation.results, [{ source_call_id: "call_1", content: "read 120 lines" }])
  assert.equal(payload.bundle.steps, trajectory.steps.length)

  // The brief: a non-empty goal from the person's ask, the same in the bundle and in the signed payload.
  assert.equal(typeof brief.goal, "string")
  assert.ok(brief.goal.trim().length > 0, "brief.goal is not empty")
  assert.match(brief.goal, /^Fix the cart total/)
  assert.equal(payload.brief.goal, brief.goal)
  assert.match(brief.text, /Goal: Fix the cart total/)
})
