// Monitors (lib/monitor.js): a command left running whose lines wake its session, decided by the session's
// rules like a shell call; and the shell tool's background commands in the session's record (lib/translate.js).
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { spawn } from "node:child_process"
import { createMonitors, MAX_MINUTES, monitorStore } from "../lib/monitor.js"
import { effectOf, permissionRules } from "../lib/permissions.js"
import { backgroundShell, createTranslator } from "../lib/translate.js"
import { policyOf, systemPrompt, validateJobOverrides } from "../../../packages/jobs/src/index.js"
import { requireSealed } from "../../../test/sealed.js"

// It starts and signals processes: only in CI or a pid namespace of its own.
requireSealed(import.meta.url)

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function setup({ rules = [{ action: "*", resource: "*", effect: "allow" }], assert: permit, options = {}, ...more } = {}) {
  const woken = []
  const events = []
  const ctx = { session: { synthetic: async (input) => woken.push(input) }, ...(permit ? { permission: { assert: permit } } : {}) }
  const monitors = createMonitors({ ctx: () => ctx, log: { emit: async (session, type, data) => events.push({ session, type, data }) }, rulesFor: () => typeof rules === "function" ? rules() : rules, options: { batchMs: 50, ...options }, ...more })
  return { monitors, woken, events }
}

const until = async (check, what) => {
  for (let i = 0; i < 200; i++) {
    if (check()) return
    await wait(25)
  }
  assert.fail(`never: ${what}`)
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

test("a monitor closed with its ghost is written down and the next ghost starts it again where it left off", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mon-"))
  try {
    const store = path.join(dir, "monitors.json")
    const first = setup({ options: { store }, self: 1111 })
    assert.match(await first.monitors.execute({ action: "start", command: "sleep 30", description: "merge queue", timeoutMinutes: 2880 }, { sessionID: "ses_1", agent: "lead", folder: dir }), /for up to 2880 min/)
    const id = first.events[0].data.monitor
    assert.equal(first.events[0].data.timeout_minutes, 2880, "past a day is allowed")
    const written = JSON.parse(fs.readFileSync(store, "utf8")).monitors
    assert.deepEqual(written.map((m) => [m.id, m.session, m.command, m.owner, m.resumable]), [[id, "ses_1", "sleep 30", 1111, true]])
    assert.equal((fs.statSync(store).mode & 0o777).toString(8), "600")
    first.monitors.stopAll() // ghost closes
    await until(() => first.events.some((e) => e.type === "monitor.ended"), "it ends with ghost")
    assert.deepEqual(first.events.at(-1).data, { monitor: id, reason: "closed", exit_code: null, events: 0, resumes: true })
    assert.equal(monitorStore(store).all().length, 1, "still written down")
    assert.equal(first.woken.length, 0)

    // The next ghost: the one that wrote it is gone.
    const next = setup({ options: { store }, alive: () => false, orphansOf: () => [], self: 2222 })
    const done = await next.monitors.resume()
    assert.deepEqual(done, { resumed: [id], ended: [], left: [] })
    assert.equal(next.events[0].type, "monitor.resumed")
    assert.equal(next.events[0].data.monitor, id)
    assert.ok(next.events[0].data.remaining_minutes > 2870 && next.events[0].data.remaining_minutes <= 2880)
    assert.equal(next.woken.length, 0, "starting it again wakes nobody")
    assert.match(await next.monitors.execute({ action: "list" }, { sessionID: "ses_1" }), new RegExp(`^${id}: merge queue \\(since `))
    assert.deepEqual(await next.monitors.resume(), { resumed: [], ended: [], left: [] }, "once only")
    assert.match(await next.monitors.execute({ action: "stop", id }, { sessionID: "ses_1" }), /^Stopped/)
    await until(() => next.events.some((e) => e.type === "monitor.ended"), "it stops")
    assert.deepEqual(monitorStore(store).all(), [], "a monitor that ends for good is taken off")
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("starting again: time run out or rules that now ask wake the session once; another live ghost's are left alone", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mon-"))
  try {
    const store = path.join(dir, "monitors.json")
    const record = (id, minutes, { owner = 999999, resumable = true } = {}) => ({ id, session: `ses_${id}`, agent: "lead", folder: dir, command: "sleep 30", description: id, timeoutMinutes: 60, started: new Date().toISOString(), until: new Date(Date.now() + minutes * 60_000).toISOString(), resumable, owner, pid: null })
    const kept = monitorStore(store)
    kept.put(record("mon_late", -5))
    kept.put(record("mon_asks", 30))
    kept.put(record("mon_said_yes", 30, { resumable: false }))
    kept.put(record("mon_gone", 30))
    kept.put(record("mon_other", 30, { owner: 424242 }))
    let rules = [{ action: "shell", resource: "*", effect: "ask" }]
    const next = setup({ options: { store }, rules: () => rules, alive: (pid) => pid === 424242, orphansOf: () => [], sessionExists: async (session) => session !== "ses_mon_gone" })
    rules = [{ action: "shell", resource: "*", effect: "ask" }]
    const done = await next.monitors.resume()
    assert.deepEqual(done, { resumed: [], ended: ["mon_late", "mon_asks", "mon_said_yes", "mon_gone"], left: ["mon_other"] })
    assert.deepEqual(next.woken.map((w) => w.sessionID), ["ses_mon_late", "ses_mon_asks", "ses_mon_said_yes"], "a gone session is not woken")
    assert.match(next.woken[0].text, /ran out of time \(60 min\) while ghost was not running, so it was not started again\. Start it again if the wait goes on\./)
    assert.match(next.woken[1].text, /needs a yes for its command now/)
    assert.match(next.woken[2].text, /needs a yes for its command now/)
    assert.deepEqual(next.events.map((e) => [e.session, e.type, e.data.reason]), [["ses_mon_late", "monitor.ended", "timed_out"], ["ses_mon_asks", "monitor.ended", "stopped"], ["ses_mon_said_yes", "monitor.ended", "stopped"]])
    assert.deepEqual(monitorStore(store).all().map((m) => m.id), ["mon_other"])
    assert.equal(next.monitors.running.size, 0)

    // Once the person allows it outright, the one they had said yes to still is not started silently.
    rules = [{ action: "*", resource: "*", effect: "allow" }]
    kept.put(record("mon_yes_again", 30, { resumable: false }))
    assert.deepEqual((await next.monitors.resume()).ended, ["mon_yes_again"])
    // Unknown whether its session exists: left for the next sweep, nothing said.
    const unsure = setup({ options: { store }, alive: (pid) => pid === 424242, orphansOf: () => [], sessionExists: async () => null })
    kept.put(record("mon_unsure", 30))
    assert.deepEqual(await unsure.monitors.resume(), { resumed: [], ended: [], left: ["mon_other", "mon_unsure"] })
    assert.equal(unsure.woken.length, 0)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("a monitor may run up to a week, no longer; without a store nothing is written and ghost closing ends it", async () => {
  const { monitors, events } = setup()
  assert.equal(MAX_MINUTES, 10080)
  assert.match(await monitors.execute({ action: "start", command: "true", description: "x", timeoutMinutes: MAX_MINUTES + 1 }, { sessionID: "s" }), /from 1 to 10080/)
  await monitors.execute({ action: "start", command: "sleep 30", description: "y", timeoutMinutes: MAX_MINUTES }, { sessionID: "s", agent: "lead", folder: process.cwd() })
  monitors.stopAll()
  await until(() => events.some((e) => e.type === "monitor.ended"), "it ends")
  assert.equal(events.at(-1).data.resumes, undefined)
  assert.deepEqual(await monitors.resume(), { resumed: [], ended: [], left: [] })
})

test("a monitor the person said yes to (ASK mode) is written down only until ghost closes, and never started again", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mon-"))
  try {
    const store = path.join(dir, "monitors.json")
    const ask = setup({ options: { store }, rules: [{ action: "shell", resource: "*", effect: "ask" }], assert: async () => ({ effect: "allow" }) })
    assert.match(await ask.monitors.execute({ action: "start", command: "sleep 30", description: "asked" }, { sessionID: "s", agent: "lead", folder: dir }), /^Started/)
    assert.deepEqual(monitorStore(store).all().map((m) => m.resumable), [false], "a crash leaves it findable")
    ask.monitors.stopAll()
    await until(() => ask.events.some((e) => e.type === "monitor.ended"), "it ends")
    assert.equal(ask.events.at(-1).data.resumes, undefined)
    assert.deepEqual(monitorStore(store).all(), [], "closed, it is taken off")
    assert.match(await ask.monitors.execute({ action: "start", command: "true", description: "late" }, { sessionID: "s", agent: "lead", folder: dir }), /^Not started: ghost is closing/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("a crashed ghost's command still running is ended before the monitor starts again; one that won't end is left", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mon-"))
  try {
    const store = path.join(dir, "monitors.json")
    const record = { id: "mon_orphan", session: "ses_1", agent: "lead", folder: dir, command: "sleep 30", description: "orphan", timeoutMinutes: 60, started: new Date().toISOString(), until: new Date(Date.now() + 30 * 60_000).toISOString(), resumable: true, owner: 999999, pid: null }
    monitorStore(store).put(record)
    const ended = []
    const stuck = setup({ options: { store }, alive: () => false, orphansOf: (id) => (id === "mon_orphan" ? [4321, 4400] : []), endGroup: async (pgid) => (ended.push(pgid), pgid !== 4400) })
    assert.deepEqual(await stuck.monitors.resume(), { resumed: [], ended: [], left: ["mon_orphan"] })
    assert.deepEqual(ended, [4321, 4400], "every group still running it, even with no pid written down")
    assert.equal(monitorStore(store).all().length, 1, "kept for the next sweep")
    const next = setup({ options: { store }, alive: () => false, orphansOf: () => [4321], endGroup: async () => true })
    assert.deepEqual((await next.monitors.resume()).resumed, ["mon_orphan"])
    next.monitors.stopAll()
    await until(() => next.events.some((e) => e.type === "monitor.ended"), "it ends")
    // A sweep after ghost began closing starts nothing.
    monitorStore(store).put({ ...record, id: "mon_after", pid: null })
    assert.deepEqual((await next.monitors.resume()).resumed, [])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("the store is changed under a lock: a dead ghost's lock is taken over, a live one's waited for and then given up", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mon-"))
  try {
    const file = path.join(dir, "monitors.json")
    fs.writeFileSync(`${file}.lock`, "999999")
    const taken = monitorStore(file, { alive: () => false })
    assert.equal(taken.put({ id: "mon_a", session: "s", command: "x" }), true)
    assert.equal(fs.existsSync(`${file}.lock`), false, "the lock goes when done")
    fs.writeFileSync(`${file}.lock`, "4242")
    const busy = monitorStore(file, { alive: () => true, waitMs: 60 })
    const errors = []
    const write = console.error
    console.error = (line) => errors.push(line)
    try {
      assert.equal(busy.put({ id: "mon_b", session: "s", command: "y" }), false)
      assert.equal(busy.remove("mon_a"), false)
    } finally {
      console.error = write
    }
    assert.match(errors[0], /another ghost holds its lock/)
    assert.deepEqual(busy.all().map((m) => m.id), ["mon_a"], "nothing lost")
    fs.rmSync(`${file}.lock`)
    assert.equal(busy.remove("mon_a"), true)
    assert.deepEqual(busy.all(), [])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("starting again: a session in ASK mode never; this ghost's own ended ones are taken off; a gone session's command is ended", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mon-"))
  try {
    const store = path.join(dir, "monitors.json")
    const record = (id, more = {}) => ({ id, session: `ses_${id}`, agent: "lead", folder: dir, command: "sleep 30", description: id, timeoutMinutes: 60, started: new Date().toISOString(), until: new Date(Date.now() + 30 * 60_000).toISOString(), resumable: true, owner: 999999, pid: null, ...more })
    const kept = monitorStore(store)
    const ended = []
    const next = setup({ options: { store }, alive: (pid) => pid === process.pid, modeOf: (session) => (session === "ses_mon_askmode" ? "ask" : "auto"), orphansOf: (id) => (id === "mon_gone" ? [5150] : []), endGroup: async (g) => (ended.push(g), true), sessionExists: async (session) => session !== "ses_mon_gone" })
    // One of this ghost's own that ended for good but stayed written down (as when its removal failed then).
    await next.monitors.execute({ action: "start", command: "sleep 30", description: "mine" }, { sessionID: "ses_mine", agent: "lead", folder: dir })
    const mine = kept.all()[0]
    await next.monitors.execute({ action: "stop", id: mine.id }, { sessionID: "ses_mine" })
    await until(() => next.events.some((e) => e.type === "monitor.ended"), "it ends")
    kept.put(mine)
    kept.put(record("mon_askmode"))
    kept.put(record("mon_gone"))
    // This pid, but another ghost's (an earlier one whose pid was reused): started again.
    kept.put(record("mon_reused_pid", { owner: process.pid, instance: "another" }))
    next.events.length = 0
    const done = await next.monitors.resume()
    assert.deepEqual(done, { resumed: ["mon_reused_pid"], ended: ["mon_askmode", "mon_gone"], left: [] })
    assert.deepEqual(ended, [5150], "a gone session's command is ended before its record goes")
    assert.deepEqual(next.woken.map((w) => w.sessionID), ["ses_mon_askmode"])
    assert.match(next.woken[0].text, /needs a yes for its command now/)
    assert.deepEqual(kept.all().map((m) => m.id), ["mon_reused_pid"], "this ghost's own ended record is taken off, never started")
    next.monitors.stopAll()
    await until(() => next.events.some((e) => e.type === "monitor.ended"), "it ends")
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("the store takes over a lock left empty by a crash once it is old", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mon-"))
  try {
    const file = path.join(dir, "monitors.json")
    fs.writeFileSync(`${file}.lock`, "")
    const old = new Date(Date.now() - 60_000)
    fs.utimesSync(`${file}.lock`, old, old)
    assert.equal(monitorStore(file, { alive: () => true }).put({ id: "mon_a", session: "s", command: "x" }), true)
    assert.equal(fs.existsSync(`${file}.lock`), false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("a store file that isn't the store's JSON is kept aside, never written over silently", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mon-"))
  try {
    const file = path.join(dir, "monitors.json")
    fs.writeFileSync(file, "{ half a file")
    const errors = []
    const write = console.error
    console.error = (line) => errors.push(line)
    try {
      assert.equal(monitorStore(file).put({ id: "mon_a", session: "s", command: "x" }), true)
    } finally {
      console.error = write
    }
    assert.match(errors[0], /could not be read .*kept as .*monitors\.json\.broken-\d+/)
    const aside = fs.readdirSync(dir).find((name) => name.startsWith("monitors.json.broken-"))
    assert.equal(fs.readFileSync(path.join(dir, aside), "utf8"), "{ half a file")
    assert.deepEqual(monitorStore(file).all().map((m) => m.id), ["mon_a"])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("stopped on purpose then closed with ghost stays stopped; a record finished meanwhile is not brought back; unseen processes are waited out", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mon-"))
  const sleeper = spawn("sleep", ["30"], { detached: true, stdio: "ignore" })
  try {
    const store = path.join(dir, "monitors.json")
    const one = setup({ options: { store } })
    await one.monitors.execute({ action: "start", command: "sleep 30", description: "x" }, { sessionID: "s", agent: "lead", folder: dir })
    const id = one.events[0].data.monitor
    one.monitors.stop(id)
    one.monitors.stopAll()
    await until(() => one.events.some((e) => e.type === "monitor.ended"), "it ends")
    assert.equal(one.events.at(-1).data.reason, "stopped")
    assert.deepEqual(monitorStore(store).all(), [], "stopped is for good")

    const kept = monitorStore(store)
    assert.equal(kept.replace({ id: "mon_none", session: "s", command: "x" }), false, "nothing to write over")
    const record = { id: "mon_hidden", session: "s", agent: "lead", folder: dir, command: "sleep 30", description: "hidden", timeoutMinutes: 60, started: new Date().toISOString(), until: new Date(Date.now() + 30 * 60_000).toISOString(), resumable: true, owner: 999999, pid: sleeper.pid }
    kept.put(record)
    const blind = setup({ options: { store }, alive: () => false, orphansOf: () => null })
    assert.deepEqual(await blind.monitors.resume(), { resumed: [], ended: [], left: ["mon_hidden"] }, "its old group still runs and can't be looked into")
    process.kill(-sleeper.pid, "SIGKILL")
    await until(() => sleeper.exitCode !== null || sleeper.signalCode !== null, "the old group ends")
    assert.deepEqual((await blind.monitors.resume()).resumed, ["mon_hidden"])
    blind.monitors.stopAll()
    await until(() => blind.events.some((e) => e.type === "monitor.ended"), "it ends")
  } finally {
    try {
      process.kill(-sleeper.pid, "SIGKILL")
    } catch {}
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("a monitor whose time runs out while it is being started again is ended and its session told", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mon-"))
  try {
    const store = path.join(dir, "monitors.json")
    let clock = Date.now()
    const record = { id: "mon_edge", session: "ses_edge", agent: "lead", folder: dir, command: "sleep 30", description: "edge", timeoutMinutes: 60, started: new Date(clock).toISOString(), until: new Date(clock + 60_000).toISOString(), resumable: true, owner: 999999, pid: null }
    monitorStore(store).put(record)
    // Its rules take two minutes to read: by the time it would start, its time is up.
    const next = setup({ options: { store }, alive: () => false, orphansOf: () => [], now: () => clock, rules: () => ((clock += 120_000), [{ action: "*", resource: "*", effect: "allow" }]) })
    assert.deepEqual(await next.monitors.resume(), { resumed: [], ended: ["mon_edge"], left: [] })
    assert.match(next.woken[0].text, /ran out of time \(60 min\)/)
    assert.deepEqual(monitorStore(store).all(), [])
    assert.equal(next.monitors.running.size, 0)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("a running monitor will wake its session; one that ended or was stopped will not", async () => {
  const { monitors, events } = setup()
  const start = (command) => monitors.execute({ action: "start", command, description: "x" }, { sessionID: "ses_1", agent: "lead", folder: process.cwd() })
  await start("sleep 0.2")
  assert.equal(monitors.wakes("ses_1"), true)
  assert.equal(monitors.wakes("ses_2"), false)
  await until(() => !monitors.wakes("ses_1"), "the monitor ended")
  await start("trap '' TERM; sleep 30")
  assert.equal(monitors.wakes("ses_1"), true)
  await monitors.execute({ action: "stop", id: events.at(-1).data.monitor }, { sessionID: "ses_1" })
  assert.equal(monitors.wakes("ses_1"), false, "at once, though its command still ends")
  monitors.stopAll()
})
