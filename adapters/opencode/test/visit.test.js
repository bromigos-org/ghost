import assert from "node:assert/strict"
import test from "node:test"
import { ownWords } from "../lib/senders.js"
import { aboutHelper, deliver, keepDraft, recipient, send, visitOf, wroteTo } from "../lib/visit.js"

const brief = { type: "user", text: "Goal: Find why the proof files are missing\nin the last three runs\nDeliverable: a list\nCheck: read session ses_1234567890", metadata: ownWords("Lead") }
const says = (text, completed) => ({ type: "assistant", time: { created: 1, completed }, content: [{ type: "text", text }] })

test("a visit says what the helper was asked, what it said last and what it waits for, with no id in it", () => {
  const visit = visitOf({ messages: [brief, says("I look.", 5), { type: "assistant", time: { created: 6 }, content: [{ type: "tool" }] }, says("**Two** are missing in session ses_1234567890.\n\n- one", 9)] })
  assert.deepEqual(visit, { goal: "Find why the proof files are missing in the last three runs", last: { text: "Two are missing in a session. one", at: 9 }, asks: null })
  assert.deepEqual(visitOf({}), { goal: "", last: null, asks: null })
  assert.equal(visitOf({ permissions: [{}] }).asks, "your yes to go on")
  assert.equal(visitOf({ forms: [{ title: "Which of the two?" }] }).asks, "Which of the two?")
  assert.equal(visitOf({ messages: [{ type: "user", text: "Just look at it" }] }).goal, "Just look at it")
})

test("what is written to a helper that has ended never goes on by itself", () => {
  assert.deepEqual([recipient(true), recipient(false)], ["helper", "lead"])
  assert.deepEqual(send("helper", true), { send: "helper" })
  assert.deepEqual(send("helper", false), { ask: "lead" }, "it ended meanwhile: nothing goes out")
  assert.deepEqual(send("lead", false), { send: "lead" }, "sent again, told who gets it")
  assert.deepEqual(send("lead", true), { send: "lead" }, "the one on the screen gets it")
  assert.equal(aboutHelper({ short: "Analyst · Priya", topic: "Proof files" }, "try again"), "About Analyst · Priya (Proof files): try again")
})

test("drafts are kept by helper, an emptied one is gone; the person's own messages are counted, not the brief", () => {
  let drafts = keepDraft(keepDraft({}, "a", "one"), "b", "two")
  assert.deepEqual(drafts, { a: "one", b: "two" })
  assert.deepEqual(keepDraft(drafts, "a", "  "), { b: "two" })
  for (let i = 0; i < 40; i++) drafts = keepDraft(drafts, `s${i}`, "x")
  assert.equal(Object.keys(drafts).length, 30)
  assert.equal(wroteTo([brief, { type: "user", text: "look at b too" }, { type: "user", text: "x", metadata: ownWords() }]), 1)
})

test("a message counts as sent once the helper has it, whatever becomes of the Lead's note", async () => {
  const run = async (prompt, note) => {
    const did = []
    const end = await deliver({ prompt: () => (did.push("prompt"), prompt()), note: () => (did.push("note"), note()) }).catch((error) => error.message)
    return [did, end]
  }
  const ok = async () => {}, no = async () => { throw new Error("refused") }, thrown = () => { throw new Error("broken") }
  assert.deepEqual(await run(ok, ok), [["prompt", "note"], { told: true }])
  assert.deepEqual(await run(ok, no), [["prompt", "note"], { told: false }], "sent, and VECTOR couldn't be told")
  assert.deepEqual(await run(ok, thrown), [["prompt", "note"], { told: false }], "the same when the note breaks before it goes out")
  assert.deepEqual(await run(no, ok), [["prompt"], "refused"], "not sent: the Lead hears of nothing")
})
