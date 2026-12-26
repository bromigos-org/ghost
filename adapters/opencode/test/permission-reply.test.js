// A permission request, end to end through ghost's own pieces: OpenCode's `permission.asked` goes through the
// OpenCode adapter (lib/translate.js) into the session's event log, a follower on the real control socket
// gets it with its request id and options, and a `permission.reply` over the socket reaches OpenCode for
// exactly that request, through the adapter's engine (lib/engine.js). An unknown request id, a request of
// another session, an option ghost did not offer and a second answer are refused before OpenCode hears of them.
//
// OpenCode itself is a stand-in here (no OpenCode build in unit tests; contract/run.mjs runs the same path
// against the real one, pinned at contract/hosts.json). Where its behaviour is defined: OpenCode 2.4.5's
// published client, @opencode/client 2.4.5 (https://registry.npmjs.org/@opencode/client/-/client-2.4.5.tgz,
// read 2026-12-25):
//   get    GET  /api/session/{sessionID}/permission/{requestID}        200 PermissionRequest; declared 400, 401, 404
//   reply  POST /api/session/{sessionID}/permission/{requestID}/reply  204, body { decision, message };
//                                                                      declared 400, 401, 404
//          (dist/chunks/mcp-yz0gktnv.js, `permission.get` and `permission.reply`)
//   PermissionReplyInput { sessionID, requestID, decision: "once" | "always" | "reject", message? }
//          (dist/promise/generated/types.d.ts:5758; PermissionReply at :450)
//   404 -> PermissionNotFoundError { _tag, requestID, message }   (types.d.ts:4439)
//   400 -> InvalidRequestError { _tag, message, kind?, field? }   (types.d.ts:4237)
// The route is keyed by session and request, so a request asked in another session is not found there either.
// A replied request is announced as the `permission.replied` event { sessionID, requestID, reply }.
//
// OpenCode's decisions are once, always and reject; ghost's options are once, always and deny. ghost never
// passes its option through: lib/engine.js (replyPermission) sends "once" for once and always (always adds a
// session rule first) and "reject" for deny. So the stand-in takes exactly OpenCode's three decisions and
// refuses "deny" and anything else with InvalidRequestError, as OpenCode's 400 does; the last subtest shows
// each of its refusals.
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

// OpenCode's 404 and 400 answers, in the client's error shapes (types.d.ts:4439 and :4237).
const notFound = (requestID) => Object.assign(new Error(`permission request ${requestID} not found`), { _tag: "PermissionNotFoundError", requestID })
const invalid = (field, message) => Object.assign(new Error(message), { _tag: "InvalidRequestError", field })

// OpenCode's side: the requests it holds, its plugin API's permission.get/reply, and its event feed.
function standInOpenCode(translator) {
  const held = new Map() // request id -> PermissionRequest
  const replies = [] // the replies OpenCode accepted
  const calls = [] // every permission.reply call, recorded before any check, refused ones included
  const feed = (type, data) => translator.handle({ type, data })
  return {
    replies,
    calls,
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
          if (typeof sessionID !== "string" || typeof requestID !== "string") throw invalid(typeof sessionID !== "string" ? "sessionID" : "requestID", "sessionID and requestID are required")
          const found = held.get(requestID)
          if (!found || found.sessionID !== sessionID) throw notFound(requestID)
          return found
        },
        reply: async (input) => {
          calls.push(input)
          const { sessionID, requestID, decision, message } = input ?? {}
          if (typeof sessionID !== "string" || typeof requestID !== "string") throw invalid(typeof sessionID !== "string" ? "sessionID" : "requestID", "sessionID and requestID are required")
          if (!DECISIONS.has(decision)) throw invalid("decision", `decision must be once, always or reject, not ${decision}`)
          if (message !== undefined && typeof message !== "string") throw invalid("message", "message is text")
          const found = held.get(requestID)
          if (!found || found.sessionID !== sessionID) throw notFound(requestID)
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
    assert.deepEqual(opencode.calls, [], "nothing refused reaches OpenCode: permission.reply was never called")
    assert.deepEqual(opencode.replies, [])
  })

  await t.test("a valid reply resolves the matching request", async () => {
    const good = await request(paths.control, "permission.reply", { session: S, request_id: "per_edit", option: "once" })
    assert.equal(good.ok, true, JSON.stringify(good.error))
    assert.deepEqual(good.result, { option: "once", reply: "once" })
    assert.deepEqual(opencode.calls, [{ sessionID: S, requestID: "per_edit", decision: "once" }], "OpenCode is called once, for the matching request only")
    assert.deepEqual(opencode.replies, [{ sessionID: S, requestID: "per_edit", decision: "once" }], "only the matching request is answered")

    const answered = await until("permission.answered on the socket", () => seen.find((event) => event.type === "permission.answered"))
    assert.deepEqual([answered.data.request_id, answered.data.option, answered.data.reply, answered.actor], ["per_edit", "once", "once", "remote"])

    const again = await request(paths.control, "permission.reply", { session: S, request_id: "per_edit", option: "deny" })
    assert.deepEqual([again.ok, again.error.code], [false, "not_pending"], "a request is answered once")
    assert.equal(opencode.calls.length, 1, "the second answer never reaches OpenCode")
    const theirs = await request(paths.control, "permission.reply", { session: OTHER, request_id: "per_theirs", option: "deny" })
    assert.equal(theirs.result.reply, "reject", "the other session's request is still waiting, and deny rejects it")
    assert.deepEqual(opencode.calls.map((call) => [call.sessionID, call.requestID, call.decision]), [[S, "per_edit", "once"], [OTHER, "per_theirs", "reject"]], "ghost's deny reaches OpenCode as its own decision, reject")
    assert.deepEqual(opencode.replies.map((reply) => [reply.requestID, reply.decision]), [["per_edit", "once"], ["per_theirs", "reject"]])
  })

  await t.test("the stand-in refuses what OpenCode 2.4.5 refuses", async () => {
    await opencode.ask({ id: "per_check", sessionID: S, action: "edit", resources: ["c.txt"] })
    const { permission } = opencode.ctx
    const tag = (tagName, field) => (error) => error._tag === tagName && (field === undefined || error.field === field)
    await assert.rejects(permission.reply({ sessionID: S, requestID: "per_check", decision: "deny" }), tag("InvalidRequestError", "decision"), "deny is ghost's option, not OpenCode's decision")
    await assert.rejects(permission.reply({ sessionID: S, requestID: "per_check" }), tag("InvalidRequestError", "decision"))
    await assert.rejects(permission.reply({ sessionID: S, decision: "once" }), tag("InvalidRequestError", "requestID"))
    await assert.rejects(permission.reply({ sessionID: S, requestID: "per_check", decision: "once", message: 1 }), tag("InvalidRequestError", "message"))
    await assert.rejects(permission.reply({ sessionID: S, requestID: "per_nope", decision: "once" }), tag("PermissionNotFoundError"))
    await assert.rejects(permission.reply({ sessionID: OTHER, requestID: "per_check", decision: "once" }), tag("PermissionNotFoundError"), "a request is found only in its own session")
    await assert.rejects(permission.reply({ sessionID: S, requestID: "per_edit", decision: "once" }), tag("PermissionNotFoundError"), "an answered request is gone")
    await assert.rejects(permission.get({ sessionID: S, requestID: "per_nope" }), tag("PermissionNotFoundError"))
    await assert.rejects(permission.get({ sessionID: OTHER, requestID: "per_check" }), tag("PermissionNotFoundError"))
    assert.equal((await permission.get({ sessionID: S, requestID: "per_check" })).id, "per_check")
    assert.ok(!opencode.replies.some((reply) => reply.requestID === "per_check"), "nothing refused was recorded as a reply")
  })
})
