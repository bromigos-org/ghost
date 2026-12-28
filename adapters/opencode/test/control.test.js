import assert from "node:assert/strict"
import { test } from "node:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { createControl } from "../../../packages/control/src/index.js"
import { createGuard } from "../../../packages/guard/src/index.js"
import { createEventLog, memorySink } from "../../../packages/session/src/index.js"
import { createOpenCodeEngine } from "../lib/engine.js"
import { goesThere, openedFor } from "../lib/opened.js"
import { askRules, hardDenyAskRules, isHardDeny, permissionRules } from "../lib/permissions.js"
import { checkKind, createTranslator } from "../lib/translate.js"

const S = "ses_1"
const FAKE_KEY = ["sk", "abcdefghijklmnopqrstuvwx"].join("-")
const opencodeEvents = [
  { type: "session.created", data: { sessionID: S, agent: "builder", model: { id: "chatgpt-main", providerID: "lab" }, location: { directory: "/w" }, title: "fix", permissions: [] } },
  { type: "session.inbox.enqueued", data: { sessionID: S, item: { type: "user", payload: { text: "add a file" } } } },
  { type: "session.execution.started", data: { sessionID: S } },
  { type: "session.reasoning.ended", data: { sessionID: S, text: "private thinking" } },
  { type: "session.tool.input.started", data: { sessionID: S, id: "call_1", name: "write" } },
  { type: "session.tool.called", data: { sessionID: S, id: "call_1", input: { path: "a.txt", content: "a" } } },
  { type: "permission.asked", data: { id: "per_1", sessionID: S, action: "edit", resources: ["a.txt"], save: ["*"], source: { type: "tool", messageID: "m", id: "call_1" } } },
  { type: "permission.replied", data: { sessionID: S, requestID: "per_1", reply: "once" } },
  { type: "session.tool.success", data: { sessionID: S, id: "call_1", content: [{ type: "text", text: "Created a.txt" }] } },
  { type: "session.tool.input.started", data: { sessionID: S, id: "call_2", name: "shell" } },
  { type: "session.tool.called", data: { sessionID: S, id: "call_2", input: { command: "npm test" } } },
  { type: "session.tool.success", data: { sessionID: S, id: "call_2", content: [{ type: "text", text: "1 failing" }], metadata: { exit: 1 } } },
  { type: "form.created", data: { form: { id: "frm_1", sessionID: S, title: "Questions", metadata: { kind: "question" }, fields: [{ key: "q0", title: "Colour", description: "Which?", options: [{ value: "red", label: "Red" }], custom: true }] } } },
  { type: "form.replied", data: { id: "frm_1", sessionID: S, answer: { q0: "red" } } },
  { type: "session.text.ended", data: { sessionID: S, assistantMessageID: "m2", text: `Done. key ${FAKE_KEY}` } },
  { type: "session.execution.succeeded", data: { sessionID: S } },
]

test("OpenCode's events become the v1 stream: messages, tools, permission, question, diff, check, state", async () => {
  const memory = memorySink()
  const log = createEventLog({ sinks: [memory] })
  const translator = createTranslator({ log, engine: () => ({ name: "opencode", pid: 1, socket: "/run/x.sock" }) })
  for (const event of opencodeEvents) await translator.handle(event)
  const seen = memory.events.map((e) => `${e.type}${e.data.state ? `:${e.data.state}` : ""}`)
  assert.deepEqual(seen, [
    "session.started",
    "message.user",
    "run.started",
    "state.changed:working",
    "tool.started",
    "permission.asked",
    "state.changed:blocked",
    "permission.answered",
    "state.changed:working",
    "tool.finished",
    "diff.changed",
    "tool.started",
    "tool.finished",
    "check.finished",
    "question.asked",
    "state.changed:blocked",
    "question.answered",
    "state.changed:working",
    "message.assistant",
    "run.ended",
    "state.changed:idle",
  ])
  const by = (type) => memory.events.find((e) => e.type === type)
  assert.deepEqual(memory.events.map((e) => e.seq), memory.events.map((_, i) => i + 1))
  assert.deepEqual(by("session.started").data.engine, { name: "opencode", pid: 1, socket: "/run/x.sock" })
  assert.equal(by("session.started").data.job, "builder")
  assert.equal(by("message.user").actor, "person")
  assert.equal(by("permission.asked").data.request_id, "per_1")
  assert.equal(by("permission.asked").data.tool, "write")
  assert.deepEqual(by("permission.asked").data.options.map((o) => o.id), ["once", "always", "deny"])
  assert.deepEqual(by("diff.changed").data.files, ["a.txt"])
  assert.deepEqual([by("check.finished").data.kind, by("check.finished").data.ok, by("check.finished").data.exit_code], ["test", false, 1])
  assert.deepEqual(by("question.asked").data.questions[0], { key: "q0", header: "Colour", question: "Which?", options: ["Red"], multiple: false, custom: true })
  assert.doesNotMatch(JSON.stringify(memory.events), /private thinking|abcdefghijklmnop/, "no thinking, no secrets")
  assert.equal(translator.permissions.size, 0)
})

test("checks are recognised by their command", () => {
  assert.equal(checkKind("cd harness && npm test"), "test")
  assert.equal(checkKind("python3 -m pytest -q"), "test")
  assert.equal(checkKind("cargo build --release"), "build")
  assert.equal(checkKind("ruff check ."), "lint")
  assert.equal(checkKind("ls -la"), null)
})

test("ASK mode asks for every edit and command and never turns a deny into a question", () => {
  const last = (rules, action, resource) => rules.filter((r) => r.action === action && (r.resource === resource || r.resource === "*")).at(-1)?.effect
  const builder = [...permissionRules("worktree"), ...askRules(permissionRules("worktree"))]
  assert.equal(last(builder, "edit", "src/a.js"), "ask")
  assert.equal(last(builder, "shell", "ls"), "ask")
  assert.equal(last(builder, "shell", "git push*"), "deny")
  const scout = [...permissionRules("readOnly"), ...askRules(permissionRules("readOnly"))]
  assert.equal(last(scout, "edit", "src/a.js"), "deny")
  assert.equal(last(scout, "shell", "rm -rf x"), "deny")
})

test("hard_denies ask makes push and merge ask, only for jobs that may run commands, and never always", () => {
  const last = (rules, action, resource) => rules.filter((r) => r.action === action && (r.resource === resource || r.resource === "*")).at(-1)?.effect
  const builder = [...permissionRules("worktree"), ...askRules(permissionRules("worktree")), ...hardDenyAskRules("worktree")]
  assert.equal(last(builder, "shell", "git push*"), "ask")
  assert.equal(last(builder, "shell", "gh pr merge*"), "ask")
  const auto = [...permissionRules("worktree"), ...hardDenyAskRules("worktree")]
  assert.equal(last(auto, "shell", "git push*"), "ask")
  assert.deepEqual(hardDenyAskRules("readOnly"), [])
  assert.deepEqual(hardDenyAskRules("lead"), [])
  assert.ok(isHardDeny("git push origin HEAD") && isHardDeny("  gh pr merge 12 --squash") && isHardDeny("git reset --hard HEAD~1"))
  assert.ok(!isHardDeny("git status") && !isHardDeny("npm test") && !isHardDeny(""))
  const translator = createTranslator({ log: createEventLog({ sinks: [memorySink()] }) })
  return translator.handle({ type: "permission.asked", data: { id: "per_h", sessionID: S, action: "shell", resources: ["git push origin HEAD"], metadata: { command: "git push origin HEAD" } } }).then(() => {
    const offered = translator.permissions.get("per_h").offered
    assert.equal(offered.hard_deny, true)
    assert.deepEqual(offered.options.map((o) => o.id), ["once", "deny"])
  })
})

function engineWith({ guard } = {}) {
  const calls = []
  const memory = memorySink()
  const log = createEventLog({ sinks: [memory] })
  const translator = createTranslator({ log })
  const ctx = {
    app: { version: "2.4.5" },
    location: { directory: "/w" },
    permission: { get: async ({ requestID }) => (translator.permissions.has(requestID) ? { id: requestID } : null), reply: async (input) => void calls.push(["reply", input]) },
    session: {
      get: async () => ({ location: { directory: "/w" } }),
      update: async (input) => void calls.push(["update", input]),
      create: async (input) => (calls.push(["create", input]), { id: "ses_new" }),
      prompt: async (input) => void calls.push(["prompt", input]),
      synthetic: async (input) => void calls.push(["synthetic", input]),
      form: { reply: async (input) => void calls.push(["form", input]) },
    },
    vcs: { diff: async () => ({ data: [{ file: "a.txt", patch: "+a" }] }) },
  }
  const hub = { translator, provider: "lab", tool: "delegate", ctx: () => ctx, ctxFor: () => ctx, live: () => new Map([["builder", { model: "chatgpt-main" }]]), ownedElsewhere: async () => false, applySteer: async () => {}, guard: guard ?? null }
  return { engine: createOpenCodeEngine({ hub }), translator, calls, memory }
}

test("always = a session-only rule for the exact resource, then once; deny = reject", async () => {
  const { engine, translator, calls } = engineWith()
  await translator.handle({ type: "session.created", data: { sessionID: S, permissions: [{ action: "edit", resource: "*", effect: "ask" }] } })
  await translator.handle({ type: "permission.asked", data: { id: "per_1", sessionID: S, action: "edit", resources: ["a.txt"], save: ["*"] } })
  const offered = await engine.pendingPermission(S, "per_1")
  assert.ok(offered)
  assert.equal(await engine.pendingPermission("ses_other", "per_1"), null, "a request belongs to its session")
  const result = await engine.replyPermission({ session: S, request_id: "per_1", option: "always" })
  assert.deepEqual(result, { option: "always", reply: "once", saved: "this session only" })
  assert.deepEqual(calls[0], ["update", { sessionID: S, permissions: [{ action: "edit", resource: "*", effect: "ask" }, { action: "edit", resource: "a.txt", effect: "allow" }] }])
  assert.deepEqual(calls[1], ["reply", { sessionID: S, requestID: "per_1", decision: "once" }])

  await translator.handle({ type: "permission.replied", data: { sessionID: S, requestID: "per_1", reply: "once" } })
  await translator.handle({ type: "permission.asked", data: { id: "per_2", sessionID: S, action: "shell", resources: ["rm -rf build"] } })
  await engine.replyPermission({ session: S, request_id: "per_2", option: "deny", message: "not that" })
  assert.deepEqual(calls.at(-1), ["reply", { sessionID: S, requestID: "per_2", decision: "reject", message: "not that" }])
  assert.ok(!calls.some((c) => c[1].decision === "always"), "ghost never sends OpenCode's project-wide always")
})

test("a remotely started session runs the job's agent in ASK mode, and its first message is marked remote", async () => {
  const { engine, translator, calls, memory } = engineWith()
  const started = await engine.startSession({ folder: "/w", job: "builder", jobName: "Builder", mode: "ask", text: "add a test" })
  assert.equal(started.session, "ses_new")
  const create = calls.find((c) => c[0] === "create")[1]
  assert.deepEqual([create.agent, create.model, create.location], ["builder", { providerID: "lab", id: "chatgpt-main" }, { directory: "/w" }])
  assert.equal(create.permissions[0].effect, "ask")
  assert.equal(create.metadata.ghostShift.startedBy, "remote")
  await translator.handle({ type: "session.inbox.enqueued", data: { sessionID: "ses_new", item: { type: "user", payload: { text: "add a test" } } } })
  assert.equal(memory.events.find((e) => e.type === "message.user").actor, "remote")
  assert.deepEqual((await engine.diff("ses_new")).diff, [{ file: "a.txt", patch: "+a" }])
})

test("a message can be the first in the session a screen is open for: it is made as the screen makes it, once, and no other is", async () => {
  const made = []
  const calls = []
  const memory = memorySink()
  const translator = createTranslator({ log: createEventLog({ sinks: [memory] }), sessionInfo: async (id) => made.find((one) => one.id === id) })
  const session = {
    get: async ({ sessionID }) => made.find((one) => one.id === sessionID) ?? Promise.reject(new Error("no session")),
    create: async (input) => (made.push(input), input),
  }
  const hub = { translator, provider: "lab", ctx: () => ({ session }), live: () => new Map([["lead", { model: "chatgpt-main" }]]), ownedElsewhere: async () => false, applySteer: async (steer) => void calls.push([steer.session, steer.by, steer.text]) }
  const engine = createOpenCodeEngine({ hub, opened: openedFor({ GHOST_OPENED: JSON.stringify({ session: "ses_open", folder: "/w" }) }) })
  assert.deepEqual([await engine.owns("ses_open"), await engine.owns("ses_other")], [true, false])
  const control = createControl({ engine, eventsDir: "/nowhere" })
  const say = (session, text) => control.handle({ id: 1, method: "steer", params: { session, kind: "message", by: "night-script", text } })
  assert.equal((await control.handle({ id: 1, method: "hello" })).result.first, true)
  assert.equal((await say("ses_other", "x")).error.code, "not_found")
  assert.equal((await say("ses_open", "Read the handoff\nIt is long")).ok, true)
  assert.equal((await say("ses_open", "And this")).ok, true)
  assert.deepEqual(made, [{ id: "ses_open", agent: "lead", model: { providerID: "lab", id: "chatgpt-main" }, title: "Lead: Read the handoff", location: { directory: "/w" } }], "with no rules of its own, and nothing that says it was started from elsewhere")
  assert.deepEqual(calls, [["ses_open", "night-script", "Read the handoff\nIt is long"], ["ses_open", "night-script", "And this"]])
  assert.equal(memory.events.find((event) => event.type === "session.started").data.folder, "/w")
  assert.deepEqual([openedFor({}), openedFor({ GHOST_OPENED: "" })], [null, null])
  const there = { opened: { session: "ses_open", folder: "/w" }, session: "ses_open", route: { type: "home" }, draft: "" }
  const moves = (change) => goesThere({ ...there, ...change })
  assert.deepEqual([moves(), moves({ session: "ses_x" }), moves({ route: { type: "session" } }), moves({ draft: "half ty" }), moves({ opened: null })], [true, false, false, false, false])
})

test("an MCP server's question reaches the session calling its tool, typed, and is answered at the machine", async () => {
  const memory = memorySink()
  const translator = createTranslator({ log: createEventLog({ sinks: [memory] }) })
  const A = "ses_mcp_a"
  const B = "ses_mcp_b"
  for (const id of [A, B]) {
    await translator.handle({ type: "session.created", data: { sessionID: id, agent: "builder", model: { id: "m", providerID: "p" }, location: { directory: "/w" }, title: "t", permissions: [] } })
    await translator.handle({ type: "session.execution.started", data: { sessionID: id } })
  }
  await translator.handle({ type: "session.tool.input.started", data: { sessionID: B, id: "c1", name: "my_db_migrate" } })
  await translator.handle({ type: "session.tool.called", data: { sessionID: B, id: "c1", input: {} } })
  const form = {
    id: "frm_mcp",
    sessionID: "global",
    title: "my.db is requesting input",
    metadata: { kind: "mcp-elicitation", server: "my.db", message: "Which schema?" },
    fields: [
      { key: "schema", title: "Schema", type: "select", options: [{ value: "pub", label: "public" }], required: true },
      { key: "rows", title: "Rows", type: "integer" },
    ],
  }
  await translator.handle({ type: "form.created", data: { form } })
  const asked = memory.events.filter((e) => e.type === "question.asked")
  assert.deepEqual(asked.map((e) => e.session), [B], "only the session calling my.db's tool")
  const data = asked[0].data
  assert.deepEqual(data.source, { kind: "mcp", server: "my.db" })
  assert.equal(data.message, "Which schema?")
  assert.equal(data.answer_at, "machine")
  assert.deepEqual(data.questions.map((q) => [q.key, q.options, q.custom, q.type ?? null, q.required ?? false]), [["schema", ["public"], false, null, true], ["rows", [], true, "integer", false]])
  const engine = createOpenCodeEngine({ hub: { translator, ctx: () => ({ session: { form: { reply: async () => assert.fail("not answerable from a plugin"), cancel: async () => assert.fail() } } }) } })
  assert.deepEqual(await engine.pendingQuestion(B, "frm_mcp"), data)
  await assert.rejects(engine.replyQuestion({ session: B, request_id: "frm_mcp", answers: { schema: "public" } }), (error) => error.code === "unavailable" && /at the machine/.test(error.message))
  await assert.rejects(engine.cancelQuestion({ session: B, request_id: "frm_mcp" }), (error) => error.code === "unavailable")
  await translator.handle({ type: "form.replied", data: { id: "frm_mcp", sessionID: "global", answer: { schema: "pub" } } })
  const answered = memory.events.filter((e) => e.type === "question.answered")
  assert.deepEqual(answered.map((e) => [e.session, e.data.request_id]), [[B, "frm_mcp"]])
  assert.equal(memory.events.filter((e) => e.session === B && e.type === "state.changed").at(-1).data.state, "working")

  // URL mode, with no call running: every working session sees it, with the URL in full.
  await translator.handle({ type: "session.tool.success", data: { sessionID: B, id: "c1", content: [] } })
  await translator.handle({ type: "form.created", data: { form: { id: "frm_url", sessionID: "global", metadata: { kind: "mcp-elicitation", server: "pay", message: "Approve the charge" }, fields: [{ key: "elicitation", type: "external", url: "https://pay.example/approve?id=42" }] } } })
  const urls = memory.events.filter((e) => e.type === "question.asked" && e.data.request_id === "frm_url")
  assert.deepEqual(urls.map((e) => e.session).sort(), [A, B])
  assert.equal(urls[0].data.url, "https://pay.example/approve?id=42")
  assert.deepEqual(urls[0].data.questions, [])
})

test("a remote start of a job with no live agent is refused, naming the job and what is missing, even with a model named", async () => {
  const { engine, calls } = engineWith()
  await assert.rejects(engine.startSession({ folder: "/w", job: "builder", lane: "quick", jobName: "Builder", model: "hive", mode: "auto", text: "fix it" }), (error) => {
    assert.equal(error.code, "unavailable")
    assert.match(error.message, /^the Builder \(quick lane\) has no live agent on this machine: none of its chain's roles \(local-coder, local, chatgpt-small, copilot-gpt-main\) maps to a model/)
    assert.match(error.message, /Naming a model \(hive\) does not start a job without one\./)
    assert.match(error.message, /ghost\.json "models"/)
    return true
  })
  assert.ok(!calls.some((c) => c[0] === "create"), "no session is created")
})

test("BRODEC's control-socket reply carries the refusal: ok false, code unavailable, the same words", async (t) => {
  const { engine } = engineWith()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-unavailable-"))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const control = createControl({ engine, eventsDir: dir, version: "t" })
  const reply = await control.handle({ id: 7, method: "session.start", params: { folder: dir, job: "builder", lane: "quick", model: "hive", mode: "auto", text: "fix it" } })
  assert.equal(reply.id, 7)
  assert.equal(reply.ok, false)
  assert.equal(reply.error.code, "unavailable")
  assert.match(reply.error.message, /^the Builder \(quick lane\) has no live agent on this machine/)
  // A job that is live still starts, with or without a model named.
  const started = await control.handle({ id: 8, method: "session.start", params: { folder: dir, job: "builder", model: "other", mode: "auto", text: "fix it" } })
  assert.equal(started.ok, true)
})

test("session.start's guard: the install's stop_first by default, one session's own mode when named, an unknown one refused", async (t) => {
  const core = createGuard()
  const { engine } = engineWith({ guard: { guard: core, setMode: (session, mode) => core.setMode(session, mode) } })
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-guard-mode-"))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const control = createControl({ engine, eventsDir: dir, version: "t" })
  const start = (params) => control.handle({ id: 1, method: "session.start", params: { folder: dir, job: "builder", mode: "auto", text: "fix it", ...params } })
  assert.equal((await start({})).result.guard, "stop_first")
  const own = await start({ guard: "redirect" })
  assert.equal(own.result.guard, "redirect")
  assert.equal(core.settingsOf(own.result.session).mode, "redirect")
  const refused = await start({ guard: "sometimes" })
  assert.deepEqual([refused.ok, refused.error.code], [false, "bad_request"])
  assert.match(refused.error.message, /params\.guard is one of stop_first, redirect, off/)
  // With the guard off for the whole install, the reply says so.
  assert.equal((await engineWith().engine.startSession({ folder: dir, job: "builder", jobName: "Builder", mode: "auto", text: "x", guard: "redirect" })).guard, "off")
})
