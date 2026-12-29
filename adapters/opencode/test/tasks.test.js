// The `tasks` tool: the goal's shared task list, stored with the Lead's session, for the Lead and every job
// it started; each change on the Lead's stream, and a holding job's activity renews its claim.
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import plugin from "../server.js"
import { createTasks } from "../lib/tasks.js"
import { sessionInfo } from "../../../packages/control/src/index.js"
import { createEventLog, jsonlSink } from "../../../packages/session/src/index.js"

const sessions = {
  ses_lead: { id: "ses_lead" },
  // A job OpenCode keeps as the Lead's child, and one in a worktree of its own (ghost's metadata names the caller).
  ses_a: { id: "ses_a", parentID: "ses_lead" },
  ses_b: { id: "ses_b", metadata: { ghostShift: { caller: "ses_lead", depth: 1 } } },
  ses_c: { id: "ses_c", parentID: "ses_lead" },
}
const ctx = { session: { get: async ({ sessionID }) => sessions[sessionID] ?? { id: sessionID } } }
const as = (sessionID, agent) => ({ sessionID, agent })

test("only unchanged reads in the same job and permission scope share a snapshot across compaction", async (t) => {
  let at = 1000
  let permissions = []
  const host = { session: { get: async ({ sessionID }) => ({ ...sessions[sessionID], permissions }) } }
  const tasks = createTasks({ now: () => at })
  const list = tasks.listFor("ses_lead")
  const reads = t.mock.method(list, "snapshot")
  const a = as("ses_a", "builder")
  const b = as("ses_b", "builder")
  const read = (who = a, fresh = false) => tasks.execute(host, { action: "list", fresh }, who)
  const index = async (who) => {
    const system = []
    await tasks.compact(host, { ...who, system })
    return system.map((part) => part.text).join("")
  }
  const add = () => tasks.execute(host, { action: "add", titles: ["Synthetic title"] }, a)
  assert.notEqual((await add()).content, (await add()).content)
  await Promise.all([read(), read(), read()])
  assert.equal(reads.mock.callCount(), 1)
  assert.match(await index(a), /count: 1/)
  assert.doesNotMatch(await index(a), /Synthetic title/)
  assert.equal(await index(b), "")
  await read()
  assert.equal(reads.mock.callCount(), 1)
  await read(b)
  await read(as("ses_a", "tester"))
  await read(a, true)
  assert.equal(reads.mock.callCount(), 4)
  permissions = [{ action: "edit", effect: "deny" }]
  assert.equal(await index(a), "")
  await read()
  at += 30_000
  assert.equal(await index(a), "")
  await read()
  assert.equal(reads.mock.callCount(), 6)
  await tasks.execute(host, { action: "claim" }, b)
  assert.equal(await index(a), "")
  assert.match((await read()).content, /claimed/)
  assert.equal(reads.mock.callCount(), 7)
})

test("a second writer, claim expiry, errors and sensitive results never reuse stale snapshots", async (t) => {
  const events = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-snapshot-"))
  t.after(() => fs.rmSync(events, { recursive: true, force: true }))
  let at = 1000
  const options = { events, now: () => at, claimMs: 100 }
  const tasks = createTasks(options)
  const writer = createTasks(options).listFor("ses_lead")
  const read = () => tasks.execute(ctx, { action: "list" }, as("ses_a", "builder"))
  writer.add(["One"])
  await read()
  writer.claim({ session: "ses_b", job: "builder" })
  assert.match((await read()).content, /claimed/)
  at += 100
  assert.match((await read()).content, /open/)
  assert.equal(writer.list().changes.length, 0)
  const reads = t.mock.method(tasks.listFor("ses_lead"), "snapshot")
  reads.mock.mockImplementationOnce(() => { throw new Error("temporary failure") })
  await assert.rejects(read(), /temporary failure/)
  await read()
  writer.add(["password=synthetic"])
  await read()
  await read()
  assert.equal(reads.mock.callCount(), 4)
})

test("read reuse is bounded by scope count and output bytes", async (t) => {
  const tasks = createTasks()
  const list = tasks.listFor("ses_lead")
  const reads = t.mock.method(list, "snapshot")
  const read = (agent) => tasks.execute(ctx, { action: "list" }, as("ses_a", agent))
  for (let i = 0; i <= 64; i++) await read(`agent${i}`)
  await read("agent64")
  await read("agent0")
  assert.equal(reads.mock.callCount(), 66)
  list.add(["x".repeat(8192)])
  await read("agent0")
  await read("agent0")
  assert.equal(reads.mock.callCount(), 68)
})

test("the tool is there for every session, with the list's actions", async () => {
  const tools = new Map()
  const noop = async () => ({ dispose: async () => {} })
  const host = {
    options: { available: ["local"] },
    agent: { transform: noop, reload: async () => {} },
    tool: { transform: async (fn) => (fn({ add: (tool) => tools.set(tool.name, tool) }), { dispose: async () => tools.clear() }) },
    session: { hook: noop, get: async ({ sessionID }) => ({ id: sessionID }) },
    event: { subscribe: noop },
    provider: { get: async () => ({ models: { local: {} } }) },
  }
  const cleanup = await plugin.setup(host)
  assert.ok(tools.has("tasks"))
  assert.deepEqual(tools.get("tasks").input.properties.action.enum, ["list", "add", "claim", "done", "release"])
  const added = await tools.get("tasks").execute({ action: "add", titles: ["One"] }, as("ses_x", "lead"))
  assert.match(added.content, /^Added t1\./)
  await cleanup()
})

test("two Builders of one goal take its three tasks from the Lead's list; no task is worked twice; who holds what is on the Lead's row", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-tasks-tool-"))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const log = createEventLog({ sinks: [jsonlSink(dir)] })
  const tasks = createTasks({ events: dir, log })
  await tasks.execute(ctx, { action: "add", titles: ["Parse the config", "Write the loader", "Test the loader"] }, as("ses_lead", "lead"))
  assert.ok(fs.existsSync(path.join(dir, "ses_lead.tasks.json")), "the list is stored with the Lead's session")

  const worked = []
  const builder = async (session) => {
    for (;;) {
      const claimed = await tasks.execute(ctx, { action: "claim" }, as(session, "builder"))
      const id = /^(?:Claimed|You still hold) (t\d+)/.exec(claimed.content)?.[1]
      if (!id) return
      worked.push(id)
      await new Promise((resolve) => setImmediate(resolve))
      const done = await tasks.execute(ctx, { action: "done", task: id, note: "check passed" }, as(session, "builder"))
      assert.match(done.content, /^Marked t\d done\./)
    }
  }
  await Promise.all([builder("ses_a"), builder("ses_b")])
  assert.deepEqual([...worked].sort(), ["t1", "t2", "t3"])

  const row = sessionInfo(dir, "ses_lead")
  assert.deepEqual(row.tasks.map((task) => task.state), ["done", "done", "done"])
  const claimedBy = fs.readFileSync(path.join(dir, "ses_lead.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line)).filter((event) => event.type === "task.claimed").map((event) => event.data.session)
  assert.ok(claimedBy.includes("ses_a") && claimedBy.includes("ses_b"), "both Builders worked")
})

test("a stopped Builder's claim is released after its timeout; a working one's activity keeps it", async () => {
  let now = Date.parse("2026-12-11T10:00:00Z")
  const events = []
  const log = createEventLog({ sinks: [{ write: (event) => void events.push(event), lastSeq: () => 0 }] })
  const tasks = createTasks({ log, claimMs: 60_000, now: () => now })
  const off = log.subscribe((event) => void tasks.activity(event))
  await tasks.execute(ctx, { action: "add", titles: ["One", "Two"] }, as("ses_lead", "lead"))
  await tasks.execute(ctx, { action: "claim" }, as("ses_a", "builder"))
  await tasks.execute(ctx, { action: "claim" }, as("ses_b", "builder"))
  // A keeps working (its session records events); B has stopped.
  for (let step = 0; step < 4; step++) {
    now += 30_000
    await log.emit("ses_a", "note", { text: "working" })
    await new Promise((resolve) => setImmediate(resolve))
  }
  const listed = await tasks.execute(ctx, { action: "list" }, as("ses_lead", "lead"))
  assert.match(listed.content, /t1 \[claimed\] One \(held by builder, session ses_a/)
  assert.match(listed.content, /t2 \[open\] Two/)
  const released = events.find((event) => event.type === "task.released")
  assert.deepEqual([released.session, released.data.task, released.data.session, released.data.why], ["ses_lead", "t2", "ses_b", "expired"])
  const again = await tasks.execute(ctx, { action: "claim" }, as("ses_c", "builder"))
  assert.match(again.content, /^Claimed t2: Two/)
  off()
})
