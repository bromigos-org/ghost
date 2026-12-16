// Monitors (lib/monitor.js): a command left running whose lines wake its session, decided by the session's
// rules like a shell call; and the shell tool's background commands in the session's record (lib/translate.js).
import assert from "node:assert/strict"
import { test } from "node:test"
import { createMonitors } from "../lib/monitor.js"
import { effectOf, permissionRules } from "../lib/permissions.js"
import { backgroundShell, createTranslator } from "../lib/translate.js"
import { policyOf, systemPrompt, validateJobOverrides } from "../../../packages/jobs/src/index.js"

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function setup({ rules = [{ action: "*", resource: "*", effect: "allow" }], assert: permit, options = {} } = {}) {
  const woken = []
  const events = []
  const ctx = { session: { synthetic: async (input) => woken.push(input) }, ...(permit ? { permission: { assert: permit } } : {}) }
  const monitors = createMonitors({ ctx: () => ctx, log: { emit: async (session, type, data) => events.push({ session, type, data }) }, rulesFor: () => rules, options: { batchMs: 50, ...options } })
  return { monitors, woken, events }
}

test("a monitor's lines wake its session, close ones as one message, and its end once more", async () => {
  const { monitors, woken, events } = setup()
  const started = await monitors.execute({ action: "start", command: "echo one; echo two; sleep 0.3; echo three", description: "ticks" }, { sessionID: "ses_1", agent: "lead", folder: process.cwd() })
  assert.match(started, /^Started monitor mon_[0-9a-f]{8} \(ticks\)/)
  assert.match(started, /do not sleep or check on it/)
  for (let i = 0; i < 100 && !events.some((e) => e.type === "monitor.ended"); i++) await wait(30)
  await wait(20)
  assert.deepEqual(events.map((e) => e.type), ["monitor.started", "monitor.event", "monitor.event", "monitor.ended"])
  assert.deepEqual(events[1].data.lines, ["one", "two"], "lines close together are one wake")
  assert.deepEqual(events[3].data, { monitor: events[0].data.monitor, reason: "exited", exit_code: 0, events: 3 })
  assert.equal(woken.length, 3)
  assert.equal(woken[0].sessionID, "ses_1")
  assert.match(woken[0].text, /^<monitor id="mon_[0-9a-f]+" description="ticks">\none\ntwo\n<\/monitor>$/)
  assert.match(woken[2].text, /ended="exited 0">\nThe monitor exited 0 after 3 events\./)
  assert.equal(await monitors.execute({ action: "list" }, { sessionID: "ses_1" }), "No monitors are running for this session.")
})

test("stop ends it and everything it started, quietly; another session cannot stop it", async () => {
  const { monitors, woken, events } = setup()
  await monitors.execute({ action: "start", command: "sleep 30 & sleep 30; echo never", description: "long wait" }, { sessionID: "ses_1", agent: "lead", folder: process.cwd() })
  const id = events[0].data.monitor
  assert.match(await monitors.execute({ action: "list" }, { sessionID: "ses_1" }), new RegExp(`^${id}: long wait`))
  assert.match(await monitors.execute({ action: "stop", id }, { sessionID: "ses_other" }), /No monitor/)
  assert.match(await monitors.execute({ action: "stop", id }, { sessionID: "ses_1" }), /^Stopped monitor/)
  for (let i = 0; i < 100 && !events.some((e) => e.type === "monitor.ended"); i++) await wait(30)
  assert.equal(events.at(-1).data.reason, "stopped")
  assert.equal(woken.length, 0, "a stop the session asked for wakes nobody")
})

test("a monitor's time runs out, and one that floods is stopped with a reason", async () => {
  const { monitors, events, woken } = setup({ options: { maxWakesPerMinute: 2, batchMs: 5 } })
  await monitors.execute({ action: "start", command: "for i in $(seq 1 50); do echo $i; sleep 0.05; done", description: "noisy" }, { sessionID: "ses_1", agent: "builder", folder: process.cwd() })
  for (let i = 0; i < 200 && !events.some((e) => e.type === "monitor.ended"); i++) await wait(30)
  assert.equal(events.at(-1).data.reason, "too_many_events")
  assert.match(woken.at(-1).text, /more than 2 messages a minute; start it again with a tighter filter/)
  assert.match(await monitors.execute({ action: "start", command: "true", description: "x", timeoutMinutes: 0 }, { sessionID: "ses_1" }), /timeoutMinutes/)
})

test("the session's rules decide the command: a hard deny is refused, ASK mode asks first", async () => {
  const lead = permissionRules(policyOf("lead", { lead: { shell: "full" } }))
  const denied = setup({ rules: lead })
  assert.match(await denied.monitors.execute({ action: "start", command: "gh pr merge 12 --squash", description: "merge" }, { sessionID: "s", agent: "lead" }), /^Not started: this session may not run `gh pr merge 12 --squash`/)
  const asked = []
  const ask = setup({ rules: [...lead, { action: "shell", resource: "*", effect: "ask" }], assert: async (input) => (asked.push(input), { effect: "allow" }) })
  assert.match(await ask.monitors.execute({ action: "start", command: "true", description: "ok" }, { sessionID: "s", agent: "lead", folder: process.cwd() }), /^Started/)
  assert.deepEqual([asked[0].sessionID, asked[0].action, asked[0].resources], ["s", "shell", ["true"]])
  const no = setup({ rules: [{ action: "shell", resource: "*", effect: "ask" }], assert: async () => Promise.reject(new Error("rejected by the person")) })
  assert.match(await no.monitors.execute({ action: "start", command: "true", description: "no" }, { sessionID: "s", agent: "lead" }), /not allowed \(rejected by the person\)/)
})

test("a job whose shell does not run commands has no monitor; ghost.json's jobs can give the Lead a full shell", () => {
  assert.equal(effectOf(permissionRules("lead"), "monitor", "*"), "deny")
  assert.equal(effectOf(permissionRules("lead"), "shell", "gh pr checks 1"), "deny")
  const full = permissionRules(policyOf("lead", { lead: { shell: "full" } }))
  assert.equal(effectOf(full, "monitor", "*"), "allow")
  assert.equal(effectOf(full, "shell", "gh pr checks 1 --watch"), "allow")
  assert.equal(effectOf(full, "shell", "git push origin main"), "deny", "the hard denies stay")
  assert.equal(effectOf(permissionRules("worktree"), "monitor", "*"), "allow")
  assert.match(systemPrompt("lead", "gpt", { jobs: { lead: { shell: "full" } } }), /shell tool's background option,\nor start a monitor/)
  assert.doesNotMatch(systemPrompt("lead", "gpt"), /monitor/)
  assert.deepEqual(validateJobOverrides({ lead: { shell: "full" } }), [])
  assert.match(validateJobOverrides({ scout: { shell: "full" } })[0], /read-only, so its shell can only be narrowed/)
  assert.match(validateJobOverrides({ nobody: { shell: "full" } })[0], /no such job/)
  assert.match(validateJobOverrides({ lead: { files: "all" } })[0], /is \{ "shell"/)
})

test("a shell command left in the background is in the record from its start to its end, and a check counts at its end", async () => {
  const written = []
  const translator = createTranslator({ log: { emit: async (session, type, data) => written.push({ session, type, data }) }, sessionInfo: async () => ({ agent: "lead" }) })
  assert.equal(backgroundShell({ metadata: { shellID: "sh_1", status: "running" } }), "sh_1")
  assert.equal(backgroundShell({ content: [{ type: "text", text: "Command moved to the background (shell ID: sh_Ab12)." }] }), "sh_Ab12")
  assert.equal(backgroundShell({ metadata: { exit: 0 } }), null)
  await translator.handle({ type: "session.tool.input.started", data: { sessionID: "s", id: "c1", name: "shell" } })
  await translator.handle({ type: "session.tool.called", data: { sessionID: "s", id: "c1", name: "shell", input: { command: "npm test", background: true } } })
  await translator.handle({ type: "session.tool.success", data: { sessionID: "s", id: "c1", metadata: { shellID: "sh_9", status: "running" }, content: [{ type: "text", text: "started" }] } })
  assert.deepEqual(written.filter((e) => e.type === "shell.started").map((e) => e.data), [{ shell: "sh_9", command: "npm test", background: true }])
  assert.equal(written.some((e) => e.type === "check.finished"), false, "not a check result while it still runs")
  // OpenCode 2.4.5 queues the result in the session's inbox as a synthetic item
  await translator.handle({ type: "session.inbox.enqueued", data: { sessionID: "s", inboxID: "msg_1", item: { type: "synthetic", payload: { text: "<background-result …>", description: "npm test", metadata: { source: "shell", shellID: "sh_9", state: "completed", exit: 0 } }, delivery: "steer" } } })
  await translator.handle({ type: "session.synthetic", data: { sessionID: "s", text: "<background-result …>", description: "npm test", metadata: { source: "shell", shellID: "sh_9", state: "completed", exit: 0 } } })
  assert.equal(written.filter((e) => e.type === "shell.ended").length, 1, "recorded once, by whichever route comes first")
  assert.equal(written.some((e) => e.type === "message.user"), false, "not a message from a person")
  assert.deepEqual(written.find((e) => e.type === "shell.ended").data, { shell: "sh_9", command: "npm test", status: "completed", exit_code: 0 })
  assert.deepEqual(written.find((e) => e.type === "check.finished").data, { call: "sh_9", kind: "test", command: "npm test", ok: true, exit_code: 0 })
})
