import assert from "node:assert/strict"
import { test } from "node:test"
import { getJob, JOB_IDS } from "../../jobs/src/index.js"
import { DELEGATE_INPUT, delegateInput, minutesOf, renderBrief, timeFor, topicOf, untilOf, usualOf, validateBrief } from "../src/index.js"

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
  assert.equal(topicOf({ ...brief, topic: "review logs" }), "Review logs")
  assert.equal(topicOf(brief), "Find where the gateway key")
  assert.equal(topicOf({ topic: "  ", goal: "Count: the runs · since\nMonday, by day" }), "Count the runs since Monday")
  assert.equal(topicOf({ topic: "x".repeat(60) }).length, 32)
  assert.equal(topicOf({}), "")
  assert.equal(topicOf({ topic: "Claim t28; then read run_records of ses_1234567890" }), "Read run_records")
  assert.equal(topicOf({ goal: "Identify how to attach pictures to a page in the app" }), "Identify how to attach pictures")
  assert.match(validateBrief({ ...brief, topic: 7 }).join(), /topic/)
  assert.match(validateBrief({ ...brief, task: 7 }).join(), /task/)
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

test("what a job usually takes: this computer's own times once there are five, before that a measurement, for your own model only", () => {
  assert.deepEqual(usualOf({ job: "scout", model: "local", own: true }), { middle: 16, most: 30 })
  assert.deepEqual(usualOf({ job: "analyst", model: "local", own: true }), { middle: 3, most: 10 })
  assert.equal(usualOf({ job: "scout", model: "chatgpt-main" }), null)
  assert.equal(usualOf({ job: "builder", model: "local", own: true }), null)
  assert.deepEqual(usualOf({ job: "scout", model: "local", own: true, times: { "scout|local": [1, 2, 3, 4] } }), { middle: 16, most: 30 })
  assert.deepEqual(usualOf({ job: "scout", model: "chatgpt-main", times: { "scout|chatgpt-main": [5, 1, 2, 3, 4] } }), { middle: 3, most: 5 })
  assert.equal(usualOf({ job: "builder", lane: "deep", model: "m", times: { "builder|m": [1, 2, 3, 4, 5] } }), null)
})

test("a brief's time under what half of such jobs need is raised to what nine of ten need; one that gets on may take half as long again", () => {
  const scout = { middle: 16, most: 30 }
  assert.deepEqual(timeFor(3, scout), { minutes: 30, most: 45, raised: true })
  assert.deepEqual(timeFor(20, scout), { minutes: 20, most: 45, raised: false })
  assert.deepEqual(timeFor(90, scout), { minutes: 90, most: 90, raised: false })
  assert.deepEqual(timeFor(25, null), { minutes: 25, most: 50, raised: false })
})

test("a brief that names no time has one all the same: what such jobs take, else a wide one, wider for a job that writes", () => {
  assert.deepEqual(timeFor(null, null), { minutes: 30, most: 60, raised: false })
  assert.deepEqual(timeFor(null, { middle: 3, most: 10 }), { minutes: 10, most: 15, raised: false })
  assert.deepEqual(timeFor(null, { middle: 1, most: 2 }), { minutes: 10, most: 15, raised: false }, "a few quick ones cut nobody short")
  assert.deepEqual(timeFor(null, { middle: 16, most: 30 }), { minutes: 30, most: 45, raised: false })
  assert.deepEqual(timeFor(null, null, { writes: true }), { minutes: 60, most: 180, raised: false })
  assert.deepEqual(timeFor(null, { middle: 2, most: 4 }, { writes: true }), { minutes: 60, most: 180, raised: false })
  assert.deepEqual(timeFor(null, { middle: 90, most: 150 }, { writes: true }), { minutes: 150, most: 225, raised: false })
})

test("the tool says what jobs take here, and to end an order by its result", () => {
  const { description } = delegateInput(["Scout 16 min (9 of 10 within 30)"]).properties.stopWhen
  assert.match(description, /only when the person is waiting/)
  assert.match(description, /usually take here: Scout 16 min \(9 of 10 within 30\)/)
  assert.equal(delegateInput([]), DELEGATE_INPUT)
})

test("the end the person set: the next time it is that late, within twelve hours; anything else is no time", () => {
  const at = (hour, minute, day = 27) => new Date(2026, 11, day, hour, minute).getTime()
  assert.equal(untilOf(undefined), null)
  assert.equal(untilOf("19:45", at(19, 30)), at(19, 45))
  assert.equal(untilOf("0:10", at(23, 50)), at(0, 10, 28))
  for (const [text, now] of [["19:45", at(19, 50)], ["19:45", at(19, 45)], ["in ten minutes", at(9, 0)], ["25:00", at(9, 0)], ["", at(9, 0)], [5, at(9, 0)]]) assert.ok(Number.isNaN(untilOf(text, now)), String(text))
  assert.match(renderBrief({ job: "scout", goal: "g", deliverable: "d", scope: "s", check: "c", stopWhen: "w", until: "19:45" }), /Firm end: the person needs this by 19:45\./)
  assert.match(DELEGATE_INPUT.properties.until.description, /^Only when the person said/)
  assert.ok(!DELEGATE_INPUT.required.includes("until"))
})
