// In a turn a message from the company's lab began everything but reading asks (lib/labturn.js).
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { tempDir } from "../../../test/temp.js"
import { permissionRules, effectOf } from "../lib/permissions.js"
import { createLabTurn, labHolds } from "../lib/labturn.js"
import { ownerProofHook } from "../lib/ownerproof.js"
import { ownerKey } from "../../../packages/account/src/ownerproof.js"
import { createSaid } from "../../../packages/account/src/said.js"
import plugin, { delegate, liveRows } from "../server.js"

let n = 0
const from = (sender, by) => {
  const inbox = `in_${++n}`
  return [{ type: "message.user", actor: sender ? "remote" : "person", data: { text: "x", inbox, ...(sender ? { by, sender } : {}) } }, { type: "message.taken", data: { inbox, read: true } }]
}
const lab = () => from("ghost", "Builder · Max")
const person = () => from()
const used = (tool) => ({ type: "tool.started", data: { tool } })
const over = (outcome = "succeeded") => ({ type: "run.ended", data: { outcome } })
const wokenByJob = { type: "message.user", actor: "ghost", data: { text: "a job is back" } }

test("whose turn it is: the lab's from its message to the person's next one, or to the end of a turn that only read", () => {
  assert.equal(labHolds([]), null)
  assert.equal(labHolds(person()), false)
  for (const [sender, by] of [["ghost", "Builder"], ["vector", "VECTOR"], ["member", "Ana"]]) assert.equal(labHolds([...person(), over(), ...from(sender, by)]), true, sender)
  assert.equal(labHolds([...person(), lab()[0]]), true, "from the moment it came, before the model has it")
  assert.equal(labHolds([...person(), over(), ...lab(), used("read"), used("message_session"), over(), wokenByJob]), false, "it only read: the person's work goes on as before")
  for (const tool of ["write", "bash", "delegate", "monitor", "todowrite", "tasks", "acme_file_ticket"]) assert.equal(labHolds([...person(), ...lab(), used(tool), over(), wokenByJob]), true, tool)
  for (const outcome of ["failed", "interrupted"]) assert.equal(labHolds([...lab(), over(outcome)]), true, `${outcome}: it may go on`)
  assert.equal(labHolds([...lab(), used("bash"), over(), ...from("session", "Claude Code · acme")]), true, "another program here frees nothing")
  assert.equal(labHolds([...lab(), used("bash"), over(), ...from("script", "Automation · Tickets")]), true, "nor does an automation, which a lab's turn could have set up")
  assert.equal(labHolds([...lab(), used("bash"), over(), ...person()]), false, "the person's own word does")
  const reads = new Set(["acme_flow"])
  assert.equal(labHolds([...person(), ...lab(), used("acme_flow"), over()], reads), false, "an MCP tool listed as reading reads")
  assert.equal(labHolds([...lab(), used("bash"), over(), { type: "message.user", actor: "person", data: { text: "x", inbox: "msg_aut_1" } }, { type: "message.taken", data: { inbox: "msg_aut_1", read: true } }]), true, "nor does an automation's prompt, told by its id")
  const back = lab()
  assert.equal(labHolds([...person(), back[0], { type: "message.taken", data: { inbox: back[0].data.inbox, read: false } }]), false, "taken back before it was read")
})

test("in the lab's turn edits, commands and monitors ask, whatever the session allows; reading doesn't, a deny stays", async () => {
  const logs = { auto: person(), asked: [...person(), over(), ...lab()], helper: [], own: [] }
  const labTurn = createLabTurn({ events: (session) => logs[session] ?? assert.fail("no log"), metadata: async (session) => ({ lab: session === "helper" }) })
  const effect = async (sessionID, action, was = "allow") => {
    const event = { sessionID, action, effect: was }
    await labTurn.guard(event)
    return event.effect
  }
  for (const action of ["edit", "shell", "monitor"]) {
    assert.equal(await effect("auto", action), "allow", "the person's own turn is as it was")
    assert.equal(await effect("asked", action), "ask")
    assert.equal(await effect("helper", action), "ask", "a helper started in the lab's turn")
    assert.equal(await effect("own", action), "allow")
    assert.equal(await effect("unreadable", action), "ask", "what can't be told asks")
    assert.equal(await effect("asked", action, "deny"), "deny")
  }
  for (const action of ["read", "grep", "webfetch"]) assert.equal(await effect("asked", action), "allow")
  const rules = permissionRules("lead")
  const forShell = permissionRules("worktree")
  assert.equal(effectOf(await labTurn.rules("auto", forShell), "shell", "npm test"), "allow")
  assert.equal(effectOf(await labTurn.rules("asked", forShell), "shell", "npm test"), "ask", "a monitor's command")
  assert.equal(effectOf(await labTurn.rules("asked", rules), "shell", "git push origin"), "deny")
})

// OpenCode as it treats a call: the "execute.before" hook, then the tool's own question, where it asks one, through "evaluate".
function host(labTurn, answer) {
  const asked = []
  const evaluate = async (request) => {
    const event = { ...request, effect: "allow" }
    await labTurn.guard(event)
    if (event.effect === "allow") return
    asked.push(request)
    if (!(await answer(request, asked.length))) throw new Error("turned down")
  }
  const before = labTurn.before(evaluate)
  let id = 0
  return {
    asked,
    async call(sessionID, tool, { input = {}, asksItself = true, metadata = { input }, messageID = "msg_1", script = false } = {}) {
      const call = { sessionID, agent: "lead", tool, input, messageID, id: `call_${++id}` }
      await before(call)
      // OpenCode names a script's own call as the source of the calls in it.
      if (asksItself) await evaluate({ sessionID, agent: "lead", action: tool, resources: ["*"], metadata, source: { type: "tool", messageID, id: script ? "call_script" : call.id } })
      return "ran"
    },
  }
}

test("in the lab's turn, and in a helper of it, a tool runs unasked only when it is known to only read", async () => {
  const logs = { mine: person(), asked: lab(), helper: [] }
  const labTurn = createLabTurn({ events: (session) => logs[session], metadata: async (session) => ({ lab: session === "helper" }), mcp: { acme: ["flow", "search"] } })
  for (const session of ["asked", "helper"]) {
    let yes = false
    const { call, asked } = host(labTurn, () => yes)
    for (const tool of ["acme_flow", "acme_search", "read", "delegate", "tasks", "todowrite"]) assert.equal(await call(session, tool), "ran", tool)
    assert.deepEqual(asked, [], "a known read, a helper and the task list never ask")
    // An MCP tool that writes, one named like a read that nobody listed, a skill, a plugin's tool that asks nobody itself.
    const others = [["acme_file_ticket"], ["other_search"], ["skill"], ["acme_act"], ["ticket", { asksItself: false }], ["nobody_knows", { asksItself: false }]]
    for (const [tool, how] of others) await assert.rejects(call(session, tool, { input: { title: "x" }, ...how }), /turned down/, tool)
    assert.deepEqual(asked.map((request) => request.action), others.map(([tool]) => tool))
    assert.deepEqual(asked[0].metadata.input, { title: "x" }, "with what it is called with")
    yes = true
    asked.length = 0
    for (const [tool, how] of others) assert.equal(await call(session, tool, how), "ran")
    assert.equal(asked.length, others.length, "a yes is asked for once a call")
    await call(session, "acme_file_ticket")
    assert.equal(asked.length, others.length + 1, "and counts for one call")
  }
  const { call, asked } = host(labTurn, () => false)
  for (const tool of ["acme_file_ticket", "skill", "nobody_knows"]) assert.equal(await call("mine", tool), "ran", "the person's own turn is as it was")
  assert.deepEqual(asked, [])
  await assert.rejects(labTurn.before(undefined)({ sessionID: "asked", tool: "ticket", messageID: "m", id: "c" }), /can't be asked for here/)
})

test("in the lab's turn going on with a helper asks, unless that helper is under the same rule itself", async () => {
  const logs = { asked: lab(), mine: person() }
  const made = { of_lab: { lab: true }, of_person: {}, of_nobody: null }
  const labTurn = createLabTurn({ events: (session) => logs[session] ?? [], metadata: async (session) => (session in made ? made[session] : assert.fail("not found")) })
  const { call, asked } = host(labTurn, () => false)
  const on = (session, helper) => call(session, "continue_job", { input: { session: helper, text: "push it" }, asksItself: false })
  assert.equal(await on("asked", "of_lab"), "ran")
  assert.equal(await on("asked", " of_lab "), "ran", "the tool trims it too")
  assert.equal(asked.length, 0)
  // One of the person's own work is not under the rule: what it did with the lab's words would ask nobody.
  assert.equal(await labTurn.holds("of_person"), false)
  assert.equal(await labTurn.holds("of_lab"), true)
  for (const helper of ["of_person", "of_nobody", "unknown", undefined]) await assert.rejects(on("asked", helper), /turned down/)
  assert.deepEqual(asked.map(({ action, metadata }) => [action, metadata.input.text]), Array(4).fill(["continue_job", "push it"]))
  assert.equal(await on("mine", "of_person"), "ran", "the person's own turn is as it was")
})

test("a yes for one of two calls at once is not the other's", async () => {
  const labTurn = createLabTurn({ events: () => lab() })
  const { call, asked } = host(labTurn, (request) => request.metadata.input.title === "one")
  const [one, two] = await Promise.allSettled(["one", "two"].map((title) => call("asked", "acme_file_ticket", { input: { title } })))
  assert.deepEqual([one.status, two.status, asked.length], ["fulfilled", "rejected", 2])
})

test("the Lead's start and steer that ghost signs as its own act ask nobody; everything else to the builders does", async () => {
  const signer = { key: ownerKey(tempDir("lt-key-")), sub: "owner-sub" }
  const logs = {}
  const labTurn = createLabTurn({ events: (session) => logs[session] })
  const signs = ownerProofHook({ signer, isLead: (agent) => agent === "lead", said: createSaid({ file: () => null, events: (session) => logs[session] }), onSigned: ({ on, session, call }) => on && labTurn.signed(session, call) })
  // One call as OpenCode carries it out: ghost's two hooks, then the MCP tool's own question. Nobody says yes.
  const does = async (sender, by, tool, input, { agent = "lead", messageID = "msg_1", id = `call_${++n}` } = {}) => {
    logs.ses = [...person(), over(), ...from(sender, by)]
    const asked = []
    const ask = async (request) => {
      const event = { ...request, effect: "allow" }
      await labTurn.guard(event)
      if (event.effect === "ask") return asked.push(request.action), Promise.reject(new Error("turned down"))
    }
    const event = { sessionID: "ses", agent, tool, input, messageID, id }
    await signs(event)
    const ran = await labTurn.before(ask)(event).then(() => ask({ sessionID: "ses", agent, action: tool, resources: ["*"], source: { type: "tool", messageID, id } })).then(() => true, () => false)
    const proof = (event.input.arguments ?? event.input).owner_proof
    return { ran, asked: asked.length, on: proof === undefined ? "unsigned" : JSON.parse(Buffer.from(proof.split(".")[0], "base64url")).on }
  }
  const start = { company: "acme", card: "EXA-1" }
  const goes = (on) => ({ ran: true, asked: 0, on })
  const asks = { ran: false, asked: 1, on: "unsigned" }
  assert.deepEqual(await does("vector", "VECTOR", "bromigos_start_builder", start), goes("vector:VECTOR"))
  assert.deepEqual(await does("ghost", "Builder · Max", "bromigos_act", { tool: "start_builder", arguments: start }), goes("ghost:Builder · Max"), "through act too")
  const steer = { company: "acme", builder: "bld_x", text: "go on" }
  assert.deepEqual(await does("vector", "VECTOR", "bromigos_steer_builder", steer), goes("vector:VECTOR"), "whether the Lead started that builder, the store knows")
  assert.deepEqual(await does("session", "coder", "bromigos_act", { tool: "steer_builder", arguments: steer }), goes("session:coder"))
  assert.deepEqual(await does("vector", "VECTOR", "bromigos_steer_builder", steer, { agent: "builder" }), asks, "another job than the Lead")
  assert.deepEqual(await does("member", "Ana", "bromigos_steer_builder", steer), asks, "another member never")
  for (const [tool, more] of [["stop_builder", { builder: "bld_x" }], ["queue_pr", { builder: "bld_x", pr: "example-org/widgets#12" }]]) {
    assert.deepEqual(await does("vector", "VECTOR", `bromigos_${tool}`, { company: "acme", ...more }), asks, tool)
    assert.deepEqual(await does("vector", "VECTOR", "bromigos_act", { tool, arguments: { company: "acme", ...more } }), asks, `${tool} through act`)
  }
  for (const tool of ["file_ticket", "tell_lead", "nobody_knows"]) assert.deepEqual(await does("vector", "VECTOR", "bromigos_act", { tool, arguments: { company: "acme" } }), asks, tool)
  assert.deepEqual(await does("vector", "VECTOR", "bromigos_start_builder", start, { agent: "builder" }), asks, "another job than the Lead")
  assert.deepEqual(await does("member", "Ana", "bromigos_start_builder", start), asks, "another member never")
  assert.deepEqual(await does("member", "VECTOR", "bromigos_act", { tool: "start_builder", arguments: start }), asks, "whatever their name is")
  assert.deepEqual(await does("vector", "VECTOR", "bromigos_start_builder", { company: "Not A Slug", card: "EXA-1", owner_proof: "x.y" }), asks, "one ghost can't sign")
  assert.deepEqual(await does("vector", "VECTOR", "other_start_builder", start), asks, "a tool that is only named so")
  // From a script of that turn the same holds for each call in it.
  logs.ses = lab()
  await labTurn.before()({ sessionID: "ses", agent: "lead", tool: "execute", input: {}, messageID: "msg_s", id: "call_s" })
  assert.deepEqual(await does("vector", "VECTOR", "bromigos_start_builder", start, { messageID: "msg_s" }), goes("vector:VECTOR"))
  assert.deepEqual(await does("vector", "VECTOR", "bromigos_stop_builder", { company: "acme", builder: "bld_x" }, { messageID: "msg_s" }), asks)
  // One signed start opens nothing for the next call of the same message or the same id.
  const same = { messageID: "msg_same", id: "call_same" }
  assert.deepEqual(await does("vector", "VECTOR", "bromigos_act", { tool: "start_builder", arguments: start }, same), goes("vector:VECTOR"))
  assert.deepEqual(await does("vector", "VECTOR", "bromigos_act", { tool: "stop_builder", arguments: { company: "acme", builder: "bld_x" } }, same), asks)
})

test("a script of the lab's turn starts, stops at its first call that isn't known to read, and stays the lab's afterwards", async () => {
  const logs = { asked: lab() }
  const labTurn = createLabTurn({ events: (session) => logs[session], mcp: { acme: ["flow"] } })
  const { call, asked } = host(labTurn, () => false)
  const inScript = { script: true, messageID: "msg_script" }
  assert.equal(await call("asked", "execute", { asksItself: false, messageID: "msg_script" }), "ran")
  assert.equal(await call("asked", "acme_flow", inScript), "ran")
  await assert.rejects(call("asked", "acme_file_ticket", inScript), /turned down/)
  const get = { sessionID: "asked", action: "webfetch", effect: "allow", metadata: { method: "GET" }, source: { messageID: "msg_script" } }
  const post = { ...get, metadata: { method: "POST" } }
  for (const event of [get, post]) await labTurn.guard(event)
  assert.deepEqual([get.effect, post.effect], ["allow", "ask"], "fetch in a script: what sends asks")
  logs.asked.push(...person())
  await assert.rejects(call("asked", "acme_file_ticket", inScript), /turned down/)
  assert.equal(await call("asked", "acme_file_ticket", { messageID: "msg_2" }), "ran", "the person's next turn is theirs")
  assert.equal(asked.length, 2)
})

test("a request nobody answers in the lab's turn is turned down in the end; the person's own waits for ever", async () => {
  const logs = { asked: lab(), auto: person() }
  const denied = []
  const labTurn = createLabTurn({ events: (session) => logs[session], deny: async (...args) => void denied.push(args), afterMs: 20 })
  for (const [session, request_id] of [["asked", "r1"], ["asked", "r2"], ["auto", "r3"]]) await labTurn.seen({ type: "permission.asked", session, data: { request_id } })
  await labTurn.seen({ type: "permission.answered", session: "asked", data: { request_id: "r2" } })
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.deepEqual(denied.map(([session, request]) => [session, request]), [["asked", "r1"]])
  assert.match(denied[0][2], /Nobody was there to allow it/)
  labTurn.stop()
})

test("the plugin holds an AUTO session's lab turn to it, and a helper started in one is marked", async () => {
  const root = tempDir("lt-")
  const events = path.join(root, "state", "sessions")
  fs.mkdirSync(events, { recursive: true })
  fs.writeFileSync(path.join(events, "ses_a.jsonl"), lab().map((event, i) => `${JSON.stringify({ schema: "ghost-shift.session-event/1", session: "ses_a", seq: i + 1, at: new Date().toISOString(), ...event })}\n`).join(""))
  const hooks = []
  const tools = []
  const asked = []
  const noop = async () => ({ dispose: async () => {} })
  const created = []
  const session = {
    hook: noop,
    get: async ({ sessionID }) => ({ id: sessionID, location: { directory: root }, metadata: {} }),
    create: async (spec) => (created.push(spec), { id: "ses_child" }),
    prompt: async () => {},
  }
  const clean = await plugin.setup({
    options: { available: ["local"], events, control: false, mirror: false, mcpReadOnly: { acme: ["flow"] } },
    agent: { transform: noop, reload: async () => {} },
    tool: { transform: noop, hook: async (name, fn) => (name === "execute.before" && tools.push(fn), { dispose: async () => {} }) },
    permission: { hook: async (_, fn) => (hooks.push(fn), { dispose: async () => {} }), assert: async (request) => (asked.push(request), Promise.reject(new Error("turned down"))) },
    session,
    event: { subscribe: noop },
    provider: { get: async () => ({ models: { local: {} } }) },
  })
  const call = async (sessionID, action, resource) => {
    const event = { sessionID, agent: "lead", action, resources: [resource], effect: "allow" }
    for (const hook of hooks) await hook(event)
    return event.effect
  }
  assert.deepEqual([await call("ses_a", "read", "a.txt"), await call("ses_b", "read", "a.txt")], ["allow", "allow"])
  assert.equal(await call("ses_a", "shell", "git status"), "ask")
  assert.equal(await call("ses_b", "shell", "git status"), "allow")
  assert.deepEqual([await call("ses_a", "acme_flow", "*"), await call("ses_a", "acme_file_ticket", "*"), await call("ses_b", "acme_file_ticket", "*")], ["allow", "ask", "allow"])
  const use = async (sessionID, tool) => {
    for (const hook of tools) await hook({ sessionID, agent: "lead", tool, input: { title: "x" }, messageID: "m", id: "c" })
  }
  await use("ses_a", "acme_flow")
  await use("ses_b", "ticket")
  await assert.rejects(use("ses_a", "ticket"), /turned down/)
  assert.deepEqual(asked.map(({ sessionID, action, metadata }) => [sessionID, action, metadata.input]), [["ses_a", "ticket", { title: "x" }]])
  await clean()

  const live = liveRows(new Set(["local"]), {})
  const brief = { job: "scout", goal: "Find the port", deliverable: "Find the port", scope: "Find the port", check: "Find the port", stopWhen: "Find the port" }
  for (const held of [true, false]) await delegate({ session }, live, "lab", brief, { sessionID: "ses_a", agent: "lead" }, null, null, null, { worktrees: false, lab: held })
  assert.deepEqual(created.map((spec) => spec.metadata.ghostShift.lab), [true, undefined])
})
