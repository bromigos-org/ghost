// The move to your next Claude sign-in, written down (issue #187): when a CC: session's sign-in runs out (or is
// signed out) and another sign-in is free, the session's stream gets a `model.switched` event, reason
// "next_account", from and to the same CC: rung, naming the sign-in left and the one taken; plan fallover does
// not move it to ChatGPT. Against the stand-in Claude Code program the other Claude tests use
// (packages/claude/test/fake-claude.mjs) and the real event log (packages/session).
//
// The OpenCode stand-in answers session.get({ sessionID }) with { data: Session.Info }, the shape plan fallover
// reads (lib/fallover.js sessionOf, test/fallover.test.js rig); an unknown session answers { data: undefined }.
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { programIdentity } from "../../../packages/claude/src/child.js"
import { createEventLog, memorySink } from "../../../packages/session/src/index.js"
import { accountLabel, accountSwitched, createClaudeModels } from "../lib/claude.js"
import { createFallover } from "../lib/fallover.js"
import { serverMap } from "../lib/servers.js"

const FAKE = fileURLToPath(new URL("../../../packages/claude/test/fake-claude.mjs", import.meta.url))
const tool = (name) => ({ type: "function", name, description: `The ${name} tool.`, inputSchema: { type: "object", properties: {} } })
const TOOLS = [tool("shell"), tool("read")]
const user = (text) => ({ role: "user", content: [{ type: "text", text }] })
const fake = (...steps) => user(`FAKE:${JSON.stringify(steps)}`)

function rig(t, { accounts, now, agent = "builder-deep", home } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-cc-next-"))
  const logFile = path.join(dir, "log")
  const sink = memorySink()
  const log = createEventLog({ sinks: [sink] })
  const sessions = { ses_1: { id: "ses_1", agent, model: { providerID: "claude-code", id: "opus-5.5" } } }
  const ctx = { session: { get: async ({ sessionID }) => ({ data: sessions[sessionID] }) } }
  const models = createClaudeModels({
    file: FAKE,
    identity: programIdentity(FAKE),
    node: process.execPath,
    folderOf: async () => dir,
    env: { PATH: process.env.PATH, HOME: dir, FAKE_CLAUDE_LOG: logFile },
    accounts,
    now,
    onAccount: accountSwitched({ ctx: () => ctx, log, home: home ?? dir }),
  })
  t.after(() => (models.close(), fs.rmSync(dir, { recursive: true, force: true })))
  const model = models.languageModel("opus-5.5")
  const history = []
  return {
    dir,
    ctx,
    models,
    switched: () => sink.events.filter((event) => event.type === "model.switched"),
    started: () => (fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []).filter((entry) => entry.argv).map((entry) => entry.account),
    async step(added = []) {
      history.push(...added)
      const { stream } = await model.doStream({ prompt: [{ role: "system", content: "You are the Builder." }, ...history], tools: TOOLS, headers: { "x-opencode-session-id": "ses_1" } })
      let text = ""
      for await (const part of stream) if (part.type === "text-delta") text += part.delta
      history.push({ role: "assistant", content: text ? [{ type: "text", text }] : [] })
      return text
    },
  }
}
const failure = (promise) => promise.then(() => assert.fail("no error"), (error) => error)
// The event is written after the step's error is handed back; wait for it, never longer than 5 s.
async function until(what, read) {
  for (let waited = 0; waited < 5000; waited += 20) {
    const found = read()
    if (found) return found
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  assert.fail(`no ${what}`)
}

test("next_account: a sign-in whose plan runs out writes model.switched to the next sign-in, not to ChatGPT", async (t) => {
  let clock = Date.now()
  const r = rig(t, { accounts: [null, "/accounts/work", "/accounts/third"], now: () => clock })
  const reset = Math.floor(clock / 1000) + 3600
  const error = await failure(r.step([fake({ limit: reset, account: "default" }, { text: "done on work" })]))
  assert.equal(error.statusCode, 503)
  const [moved] = await until("model.switched", () => (r.switched().length ? r.switched() : null))
  assert.equal(moved.actor, "engine")
  assert.deepEqual(moved.data, {
    job: "builder",
    lane: "deep",
    from: "CC:opus-5.5",
    to: "CC:opus-5.5",
    reason: "next_account",
    plan: "claude",
    provider: "claude-code",
    status: 402,
    resets_at: new Date(reset * 1000).toISOString(),
    account: { from: "your usual sign-in", to: "/accounts/work", number: 2, of: 3 },
    skipped: [],
  })

  // Plan fallover reads the same failure as OpenCode reports it, and leaves the session on its Claude rung.
  const chains = { "builder:deep": ["CC:opus-5.5", "chatgpt-deep"] }
  const calls = []
  const fallover = createFallover({
    ctx: () => ({ session: { get: r.ctx.session.get, switchModel: async (input) => calls.push(input), prompt: async () => {}, interrupt: async () => {} } }),
    provider: "lab",
    log: { emit: async () => calls.push("event") },
    engines: () => new Set(["claude-code"]),
    options: { chains },
    servers: serverMap({}, "lab"),
    modelError: (session) => r.models.errorOf(session),
  })
  t.after(() => fallover.close())
  await fallover.handle({ type: "session.execution.failed", data: { sessionID: "ses_1", error: { type: "provider.unknown", status: error.statusCode, message: error.message, response: { body: error.responseBody } } } })
  assert.deepEqual(calls, [], "no move to chatgpt-deep, no plan_limit event")

  // OpenCode tries the step again: it runs on the next sign-in.
  assert.equal(await r.step([]), "done on work")
  assert.deepEqual(r.started(), [null, "/accounts/work"])

  // That one runs out too: the third is next, and that is written down as well.
  await failure(r.step([fake({ limit: reset, account: "/accounts/work" })]))
  const second = await until("a second model.switched", () => r.switched()[1])
  assert.deepEqual(second.data.account, { from: "/accounts/work", to: "/accounts/third", number: 3, of: 3 })
})

test("next_account: a signed-out sign-in is written down as such; the last one out writes no next_account", async (t) => {
  let clock = Date.now()
  const r = rig(t, { accounts: [null, "/accounts/work"], now: () => clock })
  await failure(r.step([fake({ error: "authentication_failed", text: "Not logged in · Please run /login" })]))
  const [moved] = await until("model.switched", () => (r.switched().length ? r.switched() : null))
  assert.deepEqual([moved.data.reason, moved.data.status, moved.data.why, moved.data.resets_at, moved.data.account.to], ["next_account", 401, "signed_out", null, "/accounts/work"])
  // The next one out as well: nothing is left to go on with, so it is plan fallover's to move, not a next_account.
  const last = await failure(r.step([]))
  assert.equal(last.statusCode, 401)
  await new Promise((resolve) => setTimeout(resolve, 200))
  assert.equal(r.switched().length, 1)
})

test("next_account: with one sign-in, a plan running out writes no next_account", async (t) => {
  const r = rig(t, {})
  const error = await failure(r.step([fake({ limit: Math.floor(Date.now() / 1000) + 600 })]))
  assert.equal(error.statusCode, 402)
  await new Promise((resolve) => setTimeout(resolve, 200))
  assert.deepEqual(r.switched(), [])
})

test("next_account: a sign-in in your home is named by ~, your usual one in words, any other by its folder", () => {
  assert.equal(accountLabel(null, "/home/me"), "your usual sign-in")
  assert.equal(accountLabel("/home/me/.claude-work", "/home/me/"), "~/.claude-work")
  assert.equal(accountLabel("/home/meow/.claude", "/home/me"), "/home/meow/.claude")
  assert.equal(accountLabel("/srv/claude-3", "/home/me"), "/srv/claude-3")
})

test("next_account: a session OpenCode no longer knows is still written down, with no job", async () => {
  const sink = memorySink()
  const log = createEventLog({ sinks: [sink] })
  const write = accountSwitched({ ctx: () => ({ session: { get: async () => ({ data: undefined }) } }), log, home: "/home/me" })
  await write({ session: "gone", model: "opus-5.5", from: null, to: "/home/me/.claude-2", number: 2, of: 3, why: "limit", until: Date.parse("2026-12-24T00:00:00Z") })
  assert.deepEqual([sink.events[0].data.job, sink.events[0].data.account.to, sink.events[0].data.resets_at], [null, "~/.claude-2", "2026-12-24T00:00:00.000Z"])
})
