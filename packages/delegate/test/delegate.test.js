import assert from "node:assert/strict"
import { test } from "node:test"
import { getJob, JOB_IDS } from "../../jobs/src/index.js"
import { DELEGATE_INPUT, minutesOf, renderBrief, topicOf, validateBrief } from "../src/index.js"

const brief = {
  job: "scout",
  goal: "Find where the gateway key is read.",
  deliverable: "File paths with line numbers.",
  scope: "scripts/ only.",
  check: "Each path exists.",
  stopWhen: "After ten minutes or one full search.",
}

test("a complete brief from the Lead passes", () => {
  assert.deepEqual(validateBrief(brief, { depth: 0, callerJob: "lead" }), [])
  assert.deepEqual(validateBrief(brief, { depth: 0, callerJob: null }), [])
})

test("depth 1: a child cannot delegate, and only the Lead hands out work", () => {
  assert.match(validateBrief(brief, { depth: 1 }).join(), /one level deep/)
  assert.match(validateBrief(brief, { depth: 0, callerJob: "builder" }).join(), /cannot delegate/)
})

test("every brief field is required", () => {
  const { check, ...rest } = brief
  assert.match(validateBrief(rest).join(), /needs a check/)
})

test("one goal per call", () => {
  for (const goal of ["1. find x\n2. fix y", "- find x\n- fix y", "Find x and then fix y", "find x; fix y; test z"])
    assert.match(validateBrief({ ...brief, goal }).join(), /one goal per delegate call/, goal)
})

test("unknown jobs, the Lead itself and bad lanes are refused", () => {
  assert.match(validateBrief({ ...brief, job: "wizard" }).join(), /unknown job/)
  assert.match(validateBrief({ ...brief, job: "lead" }).join(), /own seat/)
  assert.match(validateBrief({ ...brief, lane: "deep" }).join(), /no lane/)
  assert.deepEqual(validateBrief({ ...brief, job: "builder", lane: "deep" }), [])
})

test("the brief text names every field", () => {
  const text = renderBrief({ ...brief, job: "builder", lane: "quick" })
  for (const label of ["Brief for the Builder (quick lane)", "Goal:", "Deliverable:", "Scope:", "Check:", "Stop when:"]) assert.ok(text.includes(label), label)
})

test("what a helper is on: the brief's topic, else its goal's first words, never more than a side bar holds", () => {
  assert.equal(topicOf({ ...brief, topic: "review logs" }), "review logs")
  assert.equal(topicOf(brief), "Find where the gateway")
  assert.equal(topicOf({ topic: "  ", goal: "Count: the runs · since\nMonday, by day" }), "Count the runs since")
  assert.equal(topicOf({ topic: "x".repeat(60) }).length, 24)
  assert.equal(topicOf({}), "")
  assert.match(validateBrief({ ...brief, topic: 7 }).join(), /topic/)
  assert.deepEqual(validateBrief({ ...brief, topic: "gateway key" }), [])
})

test("a helper with a name of its own reads it in its brief; the job's known one needs no word", () => {
  assert.match(renderBrief(brief, { name: "Finn" }), /^Brief for the Scout\. You are called Finn in this session\n/)
  assert.match(renderBrief(brief, { name: "Skye" }), /^Brief for the Scout\n/)
})

test("the Lead is told every job it can hand work to and what each is for: it sees nothing else of its crew", () => {
  const { enum: ids, description } = DELEGATE_INPUT.properties.job
  assert.deepEqual(ids, JOB_IDS.filter((id) => id !== "lead"))
  for (const id of ids) assert.ok(description.includes(`- ${id}: ${getJob(id).purpose}`), id)
})

test("the time a brief's stop-when gives", () => {
  for (const [text, minutes] of [
    ["After review or 3 minutes", 3], ["Report after trace, max 5 minutes.", 5], ["After ten minutes.", 10], ["Access blocker or 8 minutes", 8], ["8 min", 8],
    ["When done; no more than 1.5 hours", 90], ["After half an hour", 30], ["After one pass or 20 minutes of work, at most 30 minutes", 30],
    ["After 40 tool calls", null], ["When the test passes", null], ["Escalate when a command hangs for 5 minutes", null], ["No reply within 2 minutes", null], ["Look at the last 24 hours of logs", null], [undefined, null],
  ]) assert.equal(minutesOf(text), minutes, text)
})
