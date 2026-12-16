import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { controlPaths, request } from "../../../packages/control/src/index.js"
import { hubFor } from "../lib/hub.js"

test("the plugin host emits typed shell permission prompts over the local socket without an account", { timeout: 5000 }, async (t) => {
  const runtime = await fs.mkdtemp(path.join(os.tmpdir(), "ghost-perm-"))
  const controlEnv = { XDG_RUNTIME_DIR: runtime }
  const sessionID = "ses_shell"
  const prompts = [
    { id: `per_${randomUUID()}`, command: "npm test", choices: ["once", "always", "deny"] },
    { id: `per_${randomUUID()}`, command: "printf invoice", choices: ["once", "deny"] },
  ]
  // OpenCode 2.4.5 API declarations (read 2026-12-16):
  // https://registry.npmjs.org/@opencode/client/-/client-2.4.5.tgz
  // dist/promise/generated/types.d.ts:2794 (PermissionAsked), :3567 (SessionCreated).
  // The real host's shell prompt and reply are exercised in contract/run.mjs:670-675.
  const created = Date.now()
  const events = [{
    id: `evt_${randomUUID()}`,
    created,
    type: "session.created",
    durable: { aggregateID: sessionID, seq: 1, version: 1 },
    data: {
      sessionID,
      projectID: "global",
      location: { directory: runtime },
      slug: "shell-permission",
      version: "2.4.5",
    },
  }]
  for (const { id, command } of prompts) {
    events.push({
      id: `evt_${randomUUID()}`,
      created,
      type: "permission.asked",
      data: { sessionID, id, action: "shell", resources: [command], save: [command], metadata: { command } },
    })
  }
  const drained = Promise.withResolvers()
  const hub = hubFor({ events: path.join(runtime, "events"), controlEnv, mirror: false, guard: false, fallover: false }, {})
  let detach
  t.after(async () => {
    try {
      await detach?.()
    } finally {
      await fs.rm(runtime, { recursive: true, force: true })
    }
  })
  detach = await hub.attach({
    ctx: {
      event: {
        // OpenCode 2.4.5 client package above, dist/shared-events.d.ts:6-15 (SubscribeOptions).
        async *subscribe({ types, signal } = {}) {
          for (const event of events) {
            if (signal?.aborted) break
            if (!types || types.includes(event.type)) yield event
          }
          drained.resolve()
        },
      },
    },
  })
  await drained.promise

  const response = await request(controlPaths(controlEnv).control, "events.read", { session: sessionID })
  assert.equal(response.ok, true, JSON.stringify(response.error))
  const asked = response.result.events.filter((event) => event.type === "permission.asked")
  assert.deepEqual(asked.map((event) => ({
    schema: event.schema,
    session: event.session,
    id: event.data.request_id,
    action: event.data.action,
    command: event.data.detail,
    choices: event.data.options.map((option) => option.id),
  })), prompts.map(({ id, command, choices }) => ({
    schema: "ghost-shift.session-event/1",
    session: sessionID,
    id,
    action: "shell",
    command,
    choices,
  })))
})
