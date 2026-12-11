import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { createTaskList, describeTasks, fileStore, foldTasks, memoryStore, tasksFileName } from "../src/index.js"

const here = path.dirname(fileURLToPath(import.meta.url))
const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-tasks-"))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}
const run = (args) =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(here, "builder.mjs"), ...args], { stdio: ["ignore", "inherit", "pipe"] })
    let err = ""
    child.stderr.on("data", (chunk) => (err += chunk))
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`builder exited ${code}: ${err}`))))
  })

test("two Builders in their own processes share one list of three tasks: no task is worked twice", async (t) => {
  const dir = tmp(t)
  const file = path.join(dir, tasksFileName("ses_lead"))
  const worked = path.join(dir, "worked.log")
  // Several rounds, so the two really race for the same tasks.
  for (let round = 0; round < 5; round++) {
    fs.writeFileSync(file, JSON.stringify({ schema: "ghost-shift.tasks/1", goal: "ses_lead", next: 1, tasks: [] }))
    fs.rmSync(worked, { force: true })
    createTaskList({ store: fileStore(file, "ses_lead") }).add(["Parse the config", "Write the loader", "Test the loader"], { by: "lead" })
    await Promise.all([run([file, "ses_builder_a", worked]), run([file, "ses_builder_b", worked])])
    const lines = fs.readFileSync(worked, "utf8").trim().split("\n")
    const ids = lines.map((line) => line.split(" ")[0])
    assert.deepEqual([...ids].sort(), ["t1", "t2", "t3"], `round ${round}: each task worked exactly once (${lines.join("; ")})`)
    const final = JSON.parse(fs.readFileSync(file, "utf8")).tasks
    assert.ok(final.every((task) => task.state === "done" && task.attempts === 1))
    assert.ok(!fs.existsSync(`${file}.lock`))
  }
})

test("a claim held by a stopped job is released after its timeout, and another job takes the task", () => {
  let now = Date.parse("2026-12-11T10:00:00Z")
  const list = createTaskList({ store: memoryStore("ses_lead"), claimMs: 60_000, now: () => now })
  list.add(["Parse the config", "Write the loader", "Test the loader"], { by: "lead" })
  const a = { session: "ses_a", job: "builder" }
  const b = { session: "ses_b", job: "builder" }
  assert.equal(list.claim(a, "t1").ok, true)
  // A works on it no more (stopped). B cannot have it while the claim lasts.
  now += 30_000
  const refused = list.claim(b, "t1")
  assert.equal(refused.ok, false)
  assert.match(refused.text, /t1 is held by builder \(session ses_a\) until 2026-12-11T10:01:00.000Z/)
  // Past the timeout the claim is released, said as such, and B takes it.
  now += 31_000
  const taken = list.claim(b)
  assert.equal(taken.ok, true)
  assert.equal(taken.task.id, "t1")
  assert.deepEqual(taken.task.holder, b)
  assert.deepEqual(taken.changes.map((change) => [change.type, change.data.task, change.data.session, change.data.why ?? null]), [
    ["task.released", "t1", "ses_a", "expired"],
    ["task.claimed", "t1", "ses_b", null],
  ])
  // A comes back too late: the task is not its own any more.
  assert.equal(list.done(a, "t1").ok, false)
  assert.equal(list.done(b, "t1").ok, true)
})

test("a working job's activity renews its claim past the first timeout", () => {
  let now = 0
  const list = createTaskList({ store: memoryStore("g"), claimMs: 60_000, now: () => now })
  list.add(["One"])
  const a = { session: "ses_a", job: "builder" }
  list.claim(a)
  for (let minute = 0; minute < 5; minute++) {
    now += 50_000
    assert.deepEqual(list.renew("ses_a").renewed, ["t1"])
  }
  const other = list.claim({ session: "ses_b", job: "builder" }, "t1")
  assert.equal(other.ok, false)
  assert.equal(list.list().tasks[0].holder.session, "ses_a")
})

test("one task at a time; done and release only by the holder; titles added once", () => {
  const list = createTaskList({ store: memoryStore("g") })
  assert.deepEqual(list.add(["A", "B", "A", " "]).added, ["t1", "t2"])
  assert.equal(list.add(["B"]).ok, false)
  const a = { session: "ses_a", job: "builder" }
  const b = { session: "ses_b", job: "tester" }
  assert.equal(list.claim(a).task.id, "t1")
  // Asking again gives back the task it holds; a second one is refused until it finishes.
  assert.match(list.claim(a).text, /^You still hold t1/)
  assert.match(list.claim(a, "t2").text, /already hold t1/)
  assert.equal(list.release(b, "t1").ok, false)
  assert.equal(list.done(b, "t1").ok, false)
  assert.equal(list.claim(b).task.id, "t2")
  assert.equal(list.release(a, "t1").ok, true)
  assert.equal(list.done(b, "t2", { note: "npm test: 12 passed" }).ok, true)
  assert.match(list.claim(b, "t2").text, /already done by tester/)
  const all = list.claim(b, "t1")
  assert.equal(all.task.id, "t1")
  assert.match(describeTasks(all.tasks), /t1 \[claimed\] A \(held by tester, session ses_b/)
  assert.match(describeTasks(all.tasks), /t2 \[done\] B \(done by tester\)/)
})

test("the session's task events fold into who holds what", () => {
  const events = [
    { type: "task.added", data: { task: "t1", title: "A" } },
    { type: "task.added", data: { task: "t2", title: "B" } },
    { type: "task.claimed", data: { task: "t1", session: "ses_a", job: "builder", until: "2026-12-11T10:10:00.000Z" } },
    { type: "task.claimed", data: { task: "t2", session: "ses_b", job: "builder", until: "2026-12-11T10:10:00.000Z" } },
    { type: "task.done", data: { task: "t2", session: "ses_b", job: "builder" } },
    { type: "note", data: { text: "x" } },
  ]
  assert.deepEqual(foldTasks(events), [
    { id: "t1", title: "A", state: "claimed", holder: { session: "ses_a", job: "builder" }, until: "2026-12-11T10:10:00.000Z" },
    { id: "t2", title: "B", state: "done", holder: null, until: null, done_by: { session: "ses_b", job: "builder" } },
  ])
})
