// A turn a message from the company's lab began gets no more than ASK mode gives (lib/labturn.js).
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { tempDir } from "../../../test/temp.js"
import { permissionRules, effectOf } from "../lib/permissions.js"
import { createLabTurn, labHolds } from "../lib/labturn.js"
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
  assert.equal(labHolds([...lab(), used("bash"), over(), ...person()]), false, "the person's own word does")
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
  const noop = async () => ({ dispose: async () => {} })
  const created = []
  const session = {
    hook: noop,
    get: async ({ sessionID }) => ({ id: sessionID, location: { directory: root }, metadata: {} }),
    create: async (spec) => (created.push(spec), { id: "ses_child" }),
    prompt: async () => {},
  }
  const clean = await plugin.setup({
    options: { available: ["local"], events, control: false, mirror: false },
    agent: { transform: noop, reload: async () => {} },
    tool: { transform: noop },
    permission: { hook: async (_, fn) => (hooks.push(fn), { dispose: async () => {} }) },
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
  await clean()

  const live = liveRows(new Set(["local"]), {})
  const brief = { job: "scout", goal: "Find the port", deliverable: "Find the port", scope: "Find the port", check: "Find the port", stopWhen: "Find the port" }
  for (const held of [true, false]) await delegate({ session }, live, "lab", brief, { sessionID: "ses_a", agent: "lead" }, null, null, null, { worktrees: false, lab: held })
  assert.deepEqual(created.map((spec) => spec.metadata.ghostShift.lab), [true, undefined])
})
