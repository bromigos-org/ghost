import assert from "node:assert/strict"
import { test } from "node:test"
import { delegate } from "../server.js"
import { createNoTool } from "../lib/notool.js"
import { createTasks } from "../lib/tasks.js"
import { agentId, resolveAll } from "../../../packages/jobs/src/index.js"
import { createEventLog, memorySink } from "../../../packages/session/src/index.js"

const live = new Map(resolveAll({}).filter((row) => !row.unavailable).map((row) => [agentId(row.job, row.lane), row]))
const brief = (extra = {}) => ({ job: "analyst", goal: "Count the runs and write the table to notes/runs.md.", deliverable: "The table.", scope: "The logs.", check: "Each run is in it.", stopWhen: "All are counted.", ...extra })
const settled = () => new Promise((resolve) => setTimeout(resolve, 5))

function rig() {
  const said = []
  const prompts = []
  const sessions = { ses_lead: { id: "ses_lead" }, ses_help: { id: "ses_help", parentID: "ses_lead", metadata: { ghostShift: { job: "analyst", name: "Clara", depth: 1, caller: "ses_lead" } } } }
  const host = {
    session: {
      get: async ({ sessionID }) => sessions[sessionID] ?? { id: sessionID, location: { directory: "/work" } },
      create: async (input) => ({ id: "ses_new", input }),
      prompt: async (input) => (prompts.push(input), { id: "msg" }),
      synthetic: async (note) => said.push(note),
    },
  }
  const sink = memorySink()
  const log = createEventLog({ sinks: [sink] })
  let answer = null
  const tasks = createTasks({ log, mayEnd: (session, note) => noTool.mayEnd(session, note) })
  const noTool = createNoTool({ ctx: () => host, tasks, log, translator: { expectMessage() {}, lastText: () => answer } })
  log.subscribe((event) => noTool.seen(event))
  return {
    said, prompts, tasks, noTool,
    events: sink.events,
    ask: (input) => delegate(host, live, "lab", input, { sessionID: "ses_lead", agent: "lead" }, log, null, null, { noTool }),
    used: async (tool, error, session = "ses_help") => (await log.emit(session, "tool.finished", { call: "c", tool, ok: !error, ...(error ? { error } : {}) }), settled()),
    end: (text) => ((answer = text), noTool.ended("ses_help")),
    task: (input, session = "ses_help") => tasks.execute(host, input, { sessionID: session, agent: session === "ses_lead" ? "lead" : "analyst" }),
  }
}

test("a file asked of a job that can't write one: the Lead hears both ways out, and the same brief again starts it", async () => {
  const r = rig()
  const { content } = await r.ask(brief())
  assert.match(content, /^Not delegated: the Analyst can't write files, and this brief asks for notes\/runs\.md\. Either hand it to a job that may: the Writer .* the Builder .*\. Or ask the Analyst for the whole content in its answer/)
  assert.equal(r.prompts.length, 0)
  assert.match((await r.ask(brief())).content, /^Started the Analyst/)
  assert.match(r.prompts[0].text, /You have no tool to write files\. Give the whole content of notes\/runs\.md in your answer/)
  for (const other of [brief({ deliverable: "The table, inline." }), brief({ job: "writer" }), brief({ goal: "Count the runs in logs/a.log." })]) assert.match((await r.ask(other)).content, /^Started/)
  assert.doesNotMatch(r.prompts.at(-1).text, /no tool to write/)
})

test("a helper that calls a tool its job lacks hears once who has it, and to answer with the content", async () => {
  const r = rig()
  await r.used("write", 'No tool named "write" is currently available. Please use a tool from the available tool list.')
  await r.used("edit", "Permission denied: edit")
  await r.used("shell", "Permission denied: shell")
  await r.used("shell", "Permission denied: shell")
  assert.deepEqual(r.prompts.map(({ sessionID }) => sessionID), ["ses_help", "ses_help"])
  assert.match(r.prompts[0].text, /^The Analyst has no `write` tool, .*the Writer \(documents\) and the Builder \(any file\) have it\. Give the whole content/)
  assert.match(r.prompts[1].text, /^The Analyst has no `shell` tool, .*say in your answer what is left for them/)
  const other = rig()
  await other.used("read", "Permission denied: read")
  await other.used("write", "the disk is full")
  await other.used("write", "No tool named", "ses_lead")
  assert.equal(other.prompts.length, 0, "a tool it has, another failure, and the Lead's own session")
})

test("a task whose file was not written isn't done: not when marked, and open again when the answer says so", async () => {
  const r = rig()
  await r.task({ action: "add", titles: ["Table of the runs", "Second"] }, "ses_lead")
  await r.task({ action: "claim", task: "t1" })
  await r.used("write", "No tool named")
  assert.match((await r.task({ action: "done", task: "t1", note: "table made" })).content, /^Not marked done: your last `write` call failed\..*t1/s)
  assert.match((await r.task({ action: "done", task: "t1", note: "table made" })).content, /^Marked t1 done/, "it may say the file was no part of it")
  await r.end("Here is the table. No file was written.")
  assert.match((await r.task({ action: "list" }, "ses_lead")).content, /t1[^\n]*open/)
  assert.equal(r.events.findLast((event) => event.type === "task.released").data.why, "not_written")
  assert.equal(r.said.length, 1)
  assert.match(r.said[0].text, /a file was not written, so "Table of the runs" is open again on the list\. Don't count it as done/)
  assert.deepEqual([r.said[0].sessionID, r.said[0].resume], ["ses_lead", false], "read with the Lead's next turn")
})

test("a written file, and an answer about somebody else's files, change nothing", async () => {
  const r = rig()
  await r.task({ action: "add", titles: ["One"] }, "ses_lead")
  await r.task({ action: "claim" })
  await r.used("write", "the disk is full")
  await r.used("write", null)
  assert.match((await r.task({ action: "done", task: "t1", note: "written" })).content, /^Marked t1 done/)
  await r.end("The config file is not saved between runs.")
  assert.equal(r.said.length, 0)
  assert.match((await r.task({ action: "list" }, "ses_lead")).content, /t1[^\n]*done/)
})
