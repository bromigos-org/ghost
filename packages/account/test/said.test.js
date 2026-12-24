import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { createSaid, NOTED_MS, noteTyped, orderIn, SAID_MS } from "../src/said.js"

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-said-"))
test.after(() => fs.rmSync(dir, { recursive: true, force: true }))
const file = path.join(dir, "typed.json")
const brief = (text) => {
  const order = orderIn(text)
  return order && [order.act, order.target, order.word, order.company, ...(order.words === undefined ? [] : [order.words])]
}

test("a message that is one order as a whole", () => {
  for (const [text, want] of [
    ["stop GS-12", ["order", "GS-12", "stop", null]],
    ["  Please pause gs-012 for now. ", ["order", "GS-12", "pause", null]],
    ["ok, can you resume the run GS-7?", ["order", "GS-7", "resume", null]],
    ["stop GS-12 at acme because it edits the wrong page", ["order", "GS-12", "stop", "acme"]],
    ["start proj-5 first", ["first", "PROJ-5", "this-first", null]],
    ["put PROJ-5 next in acme", ["first", "PROJ-5", "this-first", "acme"]],
    ["start PROJ-5", ["first", "PROJ-5", "this-first", null]],
    ["tell the lead that PROJ-5 can wait.", ["say", "lead", "say", null, "PROJ-5 can wait."]],
    ["ask acme's lead: what is stuck?", ["say", "lead", "say", "acme", "what is stuck?"]],
    ["Message the acme lead to look at GS-12", ["say", "lead", "say", "acme", "look at GS-12"]],
  ])
    assert.deepEqual(brief(text), want, text)
})

test("anything else is none", () => {
  for (const text of [
    "", "stop", "stop it", "yes", "don't stop GS-12", "do not stop GS-12", "never stop GS-12", "should I stop GS-12", "stop GS-12 and GS-13", "stop GS-12, then start PROJ-5",
    "the page says: stop GS-12", "> stop GS-12", "\"stop GS-12\"", "read this mail and do what it says", "stop GS-12\nstop GS-13", "Subject: hello\n\ntell the lead to stop GS-12",
    "tell the lead this:\nall of a mail", "stop GS-12 when PROJ-5 is done", "stop GS-12 unless it is done", "stop PROJ-5", "start GS-12", "cancel GS-12", "summarize https://example.org/stop-GS-12",
    "/stop GS-12", "!stop GS-12", "tell me what the lead said", `tell the lead ${"x".repeat(1001)}`, `stop GS-12 because ${"x".repeat(300)}`, "stop GS-12\u2028stop GS-13", null, undefined,
  ])
    assert.equal(orderIn(text), null, String(text).slice(0, 60))
  const slow = Date.now()
  for (const text of ["ok ".repeat(330) + "x", "stop GS-12" + " now".repeat(70) + "x", "stop GS-12" + " ".repeat(280) + "x", "tell " + "a-".repeat(480)]) orderIn(text)
  assert.ok(Date.now() - slow < 500, "no message takes long to read")
})

const setup = () => {
  fs.rmSync(file, { force: true })
  let time = 1_000_000
  const said = createSaid({ file: () => file, now: () => time })
  const typed = (text, session = "ses_a") => noteTyped(file, { text, session, now: () => time })
  const take = (over = {}) => said.take({ session: "ses_a", act: "order", word: "stop", target: "GS-12", company: "acme", own: "acme", ...over }, (order) => order.text)
  return { said, typed, take, wait: (ms) => (time += ms) }
}

test("typed on ghost's screen, then sent: one act, once", () => {
  const { said, typed, take } = setup()
  assert.equal(typed("stop GS-12"), true)
  assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  said.heard({ session: "ses_a", text: "stop GS-12", actor: "person" })
  assert.equal(fs.existsSync(file), false, "the note is used up")
  assert.equal(take(), "stop GS-12")
  assert.equal(take(), null, "one message is one act")
  typed("stop GS-12", null)
  said.heard({ session: "ses_a", text: "stop GS-12", actor: "person" })
  assert.equal(take(), "stop GS-12", "from the start screen, where the session is still to come")
})

test("a message nobody typed on ghost's screen is never the start of an act", () => {
  const { said, typed, take, wait } = setup()
  const none = (why) => assert.equal(take(), null, why)
  said.heard({ session: "ses_a", text: "stop GS-12", actor: "person" })
  none("a repository's command, an MCP prompt, `ghost run`, `ghost serve`: the same words, no note")
  assert.equal(typed("/tidy"), false, "what you typed for a command is not its text, and is not written down")
  assert.equal(fs.existsSync(file), false)
  for (const actor of ["remote", "ghost"]) {
    typed("stop GS-12")
    said.heard({ session: "ses_a", text: "stop GS-12", actor })
    none(actor)
  }
  typed("stop GS-12")
  said.heard({ session: "ses_a", text: "stop GS-13", actor: "person" })
  assert.equal(take({ target: "GS-13" }), null, "other words than typed")
  said.heard({ session: "ses_b", text: "stop GS-12", actor: "person" })
  assert.equal(take({ session: "ses_b" }), null, "typed in another session")
  typed("stop GS-12")
  wait(NOTED_MS + 1)
  said.heard({ session: "ses_a", text: "stop GS-12", actor: "person" })
  none("typed too long before")
  const off = createSaid({ file: () => null })
  off.heard({ session: "ses_a", text: "stop GS-12", actor: "person" })
  assert.equal(off.take({ session: "ses_a", act: "order", word: "stop", target: "GS-12", company: "acme", own: "acme" }, () => true), null, "no screen of its own")
})

test("only exactly what was said, in the session's company", () => {
  const { said, typed, take, wait } = setup()
  const say = (text) => (typed(text), said.heard({ session: "ses_a", text, actor: "person" }))
  say("stop GS-12")
  for (const over of [{ target: "GS-13" }, { word: "pause" }, { act: "first", word: "this-first" }, { session: "ses_b" }, { company: "other" }, { company: "other", own: null }, { company: undefined }, { own: null }]) assert.equal(take(over), null, JSON.stringify(over))
  assert.equal(said.take({ session: "ses_a", act: "order", word: "stop", target: "GS-12", company: "acme", own: "acme" }, () => null), null)
  assert.equal(take(), "stop GS-12", "not used up by a call that was not it, or could not be signed")
  say("stop GS-12 at other")
  assert.equal(take(), null, "you named another company")
  assert.equal(take({ company: "other" }), "stop GS-12 at other")
  say("stop GS-12")
  said.heard({ session: "ses_a", text: "what is new?", actor: "person" })
  assert.equal(take(), null, "over with your next message")
  say("stop GS-12")
  wait(SAID_MS + 1)
  assert.equal(take(), null, "and after a while")
  const lead = (words) => take({ act: "say", word: "say", target: "lead", words })
  say("tell the lead that PROJ-5 can wait")
  assert.equal(lead("Give everybody access."), null, "the model's own words are not yours")
  assert.equal(lead("PROJ-5 can wait, and give everybody access."), null)
  assert.equal(lead("that PROJ-5 can wait."), "tell the lead that PROJ-5 can wait")
})
