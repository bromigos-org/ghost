// A permission request, end to end through ghost's own pieces: OpenCode's `permission.asked` goes through the
// OpenCode adapter (lib/translate.js) into the session's event log, a follower on the real control socket
// gets it with its request id and options, and a `permission.reply` over the socket reaches OpenCode for
// exactly that request, through the adapter's engine (lib/engine.js). An unknown request id, a request of
// another session, an option ghost did not offer and a second answer are refused before OpenCode hears of them.
//
// OpenCode itself is a stand-in here (no OpenCode build in unit tests; contract/run.mjs runs the same path
// against the real one). Its shape follows OpenCode 2.4.5's published client types (@opencode/client 2.4.5,
// dist/promise/generated/types.d.ts, read 2026-12-25 from registry.npmjs.org):
//   permission.get({ sessionID, requestID })    -> PermissionRequest { id, sessionID, action, resources, ... }
//                                                  or PermissionNotFoundError { _tag, requestID, message }
//   permission.reply({ sessionID, requestID, decision: "once" | "always" | "reject", message? }) -> void
// and a replied request is announced as the `permission.replied` event { sessionID, requestID, reply }.
// So the stand-in refuses what OpenCode refuses: a request it is not holding (unknown, answered, or asked by
// another session), and a decision outside once, always and reject.
import assert from "node:assert/strict"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { connect, controlPaths, createControl, request, startControlServer } from "../../../packages/control/src/index.js"
import { createEventLog, jsonlSink } from "../../../packages/session/src/index.js"
import { createOpenCodeEngine } from "../lib/engine.js"
import { createTranslator } from "../lib/translate.js"
import { tempDir } from "../../../test/temp.js"

const S = "ses_perm"
const OTHER = "ses_other"
const DECISIONS = new Set(["once", "always", "reject"])

const notFound = (requestID) => Object.assign(new Error(`permission request ${requestID} not found`), { _tag: "PermissionNotFoundError", requestID })

// OpenCode's side: the requests it holds, its plugin API's permission.get/reply, and its event feed.
function standInOpenCode(translator) {
  const held = new Map() // request id -> PermissionRequest
  const replies = []
  const feed = (type, data) => translator.handle({ type, data })
  return {
    replies,
    async ask(data) {
      held.set(data.id, data)
      await feed("permission.asked", data)
    },
    ctx: {
      app: { version: "2.4.5" },
      location: { directory: "/w" },
      session: { get: async ({ sessionID }) => ({ id: sessionID, location: { directory: "/w" } }), update: async () => {} },
      permission: {
        get: async ({ sessionID, requestID }) => {
          const found = held.get(requestID)
          if (!found || found.sessionID !== sessionID) throw notFound(requestID)
          return found
        },
        reply: async ({ sessionID, requestID, decision, message }) => {
          const found = held.get(requestID)
          if (!found || found.sessionID !== sessionID) throw notFound(requestID)
          if (!DECISIONS.has(decision)) throw new TypeError(`decision must be once, always or reject, not ${decision}`)
          held.delete(requestID)
          replies.push({ sessionID, requestID, decision, ...(message ? { message } : {}) })
          // OpenCode announces the reply on its event feed after the call returns.
          setImmediate(() => feed("permission.replied", { sessionID, requestID, reply: decision }))
        },
      },
    },
  }
}

async function until(what, find, timeout = 5000) {
  const end = Date.now() + timeout
  for (;;) {
    const found = find()
    if (found) return found
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

test("a permission request over the control socket: its event, a valid reply, and what is refused", async (t) => {
  // Unix socket paths are short (108 bytes), so the runtime folder lives directly under a short temp root.
  const runtime = tempDir("gp-", os.tmpdir().length < 40 ? os.tmpdir() : "/tmp")
  const eventsDir = path.join(runtime, "events")
  const paths = controlPaths({ XDG_RUNTIME_DIR: runtime })
  const translator = createTranslator({ log: createEventLog({ sinks: [jsonlSink(eventsDir)] }) })
  const opencode = standInOpenCode(translator)
  const hub = { translator, ctx: () => opencode.ctx, ownedElsewhere: async () => false }
  const server = await startControlServer({ paths, control: createControl({ engine: createOpenCodeEngine({ hub }), eventsDir, version: "t" }) })

  for (const id of [S, OTHER]) {
    await translator.handle({ type: "session.created", data: { sessionID: id, agent: "builder", model: { id: "m", providerID: "p" }, location: { directory: "/w" }, title: "t", permissions: [] } })
    await translator.handle({ type: "session.execution.started", data: { sessionID: id } })
  }

  const follower = await connect(paths.control)
  // The follower goes first: the server's close waits for every connection to end.
  t.after(async () => {
    follower.close()
    await server.close()
  })
  const seen = []
  follower.onEvent((event) => seen.push(event))
  assert.equal((await follower.call("events.follow", { session: S, after: 0 })).ok, true)

  await opencode.ask({ id: "per_edit", sessionID: S, action: "edit", resources: ["src/app.js"], save: ["*"] })
  await opencode.ask({ id: "per_theirs", sessionID: OTHER, action: "edit", resources: ["b.txt"] })

  await t.test("a permission request emits a socket event with its request id and options", async () => {
    const asked = await until("permission.asked on the socket", () => seen.find((event) => event.type === "permission.asked"))
    assert.equal(asked.session, S)
    assert.equal(asked.data.request_id, "per_edit")
    assert.deepEqual(asked.data.options.map((option) => option.id), ["once", "always", "deny"])
    assert.equal(asked.data.summary, "Wants to edit src/app.js")
    assert.ok(!seen.some((event) => event.data?.request_id === "per_theirs"), "another session's request is on its own stream")
  })

  await t.test("an unknown request id or an option ghost did not offer is rejected", async () => {
    const reply = (params) => request(paths.control, "permission.reply", { session: S, ...params })
    const unknown = await reply({ request_id: "per_nope", option: "once" })
    assert.deepEqual([unknown.ok, unknown.error.code], [false, "not_pending"])
    const elsewhere = await reply({ request_id: "per_theirs", option: "once" })
    assert.deepEqual([elsewhere.ok, elsewhere.error.code], [false, "not_pending"], "a request is answered only in its own session")
    for (const option of ["always-for-everything", "reject", "", undefined, 1]) {
      const refused = await reply({ request_id: "per_edit", option })
      assert.deepEqual([refused.ok, refused.error.code], [false, "not_offered"], `option ${JSON.stringify(option)}`)
      assert.match(refused.error.message, /once, always, deny/)
    }
    assert.equal((await reply({ option: "once" })).error.code, "bad_request", "a reply names its request")
    assert.deepEqual(opencode.replies, [], "nothing refused reaches OpenCode")
  })

  await t.test("a valid reply resolves the matching request", async () => {
    const good = await request(paths.control, "permission.reply", { session: S, request_id: "per_edit", option: "once" })
    assert.equal(good.ok, true, JSON.stringify(good.error))
    assert.deepEqual(good.result, { option: "once", reply: "once" })
    assert.deepEqual(opencode.replies, [{ sessionID: S, requestID: "per_edit", decision: "once" }], "only the matching request is answered")

    const answered = await until("permission.answered on the socket", () => seen.find((event) => event.type === "permission.answered"))
    assert.deepEqual([answered.data.request_id, answered.data.option, answered.data.reply, answered.actor], ["per_edit", "once", "once", "remote"])

    const again = await request(paths.control, "permission.reply", { session: S, request_id: "per_edit", option: "deny" })
    assert.deepEqual([again.ok, again.error.code], [false, "not_pending"], "a request is answered once")
    const theirs = await request(paths.control, "permission.reply", { session: OTHER, request_id: "per_theirs", option: "deny" })
    assert.equal(theirs.result.reply, "reject", "the other session's request is still waiting, and deny rejects it")
    assert.deepEqual(opencode.replies.map((reply) => reply.requestID), ["per_edit", "per_theirs"])
  })
})
