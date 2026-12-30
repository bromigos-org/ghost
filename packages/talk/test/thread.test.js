import assert from "node:assert/strict"
import fs from "node:fs"
import http from "node:http"
import path from "node:path"
import test from "node:test"
import { tempDir } from "../../../test/temp.js"
import { anchorOf } from "../../account/src/sync.js"
import { createEventLog, jsonlSink } from "../../session/src/index.js"
import { anchorAt, createTalk, createThread, messageStore, workIn, workRef } from "../src/index.js"

const MACHINE = "m0123456789abcdef0123"
const GHOST = "ses_shelf"
const ID = "0a0a0a0a-1111-4222-8333-444444444444"
const CLAUDE = `mirror_claude-code_${ID}`
const ENDS = { [GHOST]: { anchor: anchorOf(GHOST, MACHINE) }, [CLAUDE]: { anchor: `claude:${MACHINE}/${ID}` } }

// The store's side: it writes a message down once by its key, and gives it an id.
async function store(t) {
  const is = { status: 200, refuse: null }
  const kept = new Map()
  const server = http.createServer((req, res) => {
    let raw = ""
    req.on("data", (chunk) => (raw += chunk))
    req.on("end", () => {
      const body = JSON.parse(raw)
      const status = is.refuse?.(body) ?? is.status
      const had = kept.has(body.key)
      if (status === 200 && !had) kept.set(body.key, { ...body, path: req.url, message_id: `msg_${String(kept.size + 1).padStart(26, "0")}` })
      res.writeHead(status, { "content-type": "application/json" })
      res.end(JSON.stringify(status === 200 ? { status: had ? "duplicate" : "sent", message_id: kept.get(body.key).message_id } : {}))
    })
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  t.after(() => (server.closeAllConnections(), server.close()))
  return { url: `http://127.0.0.1:${server.address().port}`, is, sent: () => [...kept.values()] }
}

// A computer with a ghost session and a Claude Code session of "acme", and two in a private folder.
async function computer(lab, { localMessages = true } = {}) {
  const root = tempDir("gth-")
  const dir = (name) => (fs.mkdirSync(path.join(root, name), { recursive: true }), path.join(root, name))
  const [acme, own, stateDir] = [dir("acme"), dir("own"), dir("state")]
  const log = createEventLog({ sinks: [jsonlSink(path.join(stateDir, "sessions"))] })
  await log.emit(GHOST, "session.started", { job: "lead", folder: acme, title: "Lead: tidy the shelf", mode: "ask" })
  await log.emit(CLAUDE, "session.started", { folder: acme, title: "the website", mirror: { from: "claude-code", ref: `claude-code:${ID}`, company: "acme", updated: new Date().toISOString() } })
  await log.emit("ses_letters", "session.started", { job: "lead", folder: own, title: "Lead: letters", mode: "ask" })
  await log.emit("ses_bills", "session.started", { job: "lead", folder: own, title: "Lead: bills", mode: "ask" })
  const talk = createTalk({ stateDir, paths: null, config: { companyFolders: { [acme]: "acme" } }, env: { HOME: root } })
  const problems = []
  const make = (more = {}) => createThread({ stateDir, account: { store: lab.url, localMessages }, token: async () => "tok", machine: () => MACHINE, talk, onError: (error) => problems.push(error.message), everyMs: 10, retry: [10, 20], ...more })
  const claude = { address: CLAUDE, name: "Claude Code · acme", tool: "Claude Code", folder: acme }
  const ghost = { address: GHOST, name: "Lead · tidy the shelf", tool: "ghost", folder: acme }
  // Sent and handed over; `answer`: what the other one's turn says.
  const say = async (me, to, text, { answer, ...more } = {}) => {
    const { message, error } = await talk.send(me, { to, text, ...more })
    assert.equal(error, undefined)
    return talk.store.update(message.id, { state: "handed", ...(answer ? { answer } : {}) })
  }
  return { root, acme, own, stateDir, talk, log, problems, make, say, claude, ghost }
}

test("a message and its answer go up once each: who, to whom, when, the words, what it answers and the work", async (t) => {
  const lab = await store(t)
  const here = await computer(lab)
  const before = await here.say(here.claude, GHOST, "Said before it was turned on")
  await new Promise((resolve) => setTimeout(resolve, 5))
  const thread = here.make()
  assert.equal(await thread.pass(), true)
  const at = new Date(Date.now() + 1000).toISOString()
  const asked = await here.say(here.claude, GHOST, "Is the shelf tidy?", { work: "acme-12", answer: { text: `It is. ghp_${"a".repeat(36)}`, outcome: "succeeded", at } })
  assert.equal(asked.toName, "Lead · tidy the shelf")
  // Late, the answer lies there a second time, as the message that took it over.
  here.talk.store.add({ from: { address: GHOST, name: "ghost", tool: "ghost" }, to: CLAUDE, text: "It is.", answers: asked.id, state: "handed", company: "acme" })
  await thread.pass()
  await thread.pass()
  await here.make().pass()
  const [question, answer, ...more] = lab.sent()
  assert.deepEqual(more, [], `once, and not ${before.id}`)
  assert.deepEqual(question, { schema: 1, key: question.key, from: ENDS[CLAUDE], to: ENDS[GHOST], kind: "ask", text: "Is the shelf tidy?", at: asked.at, reply_to: null, work: "ACME-12", path: "/v1/t/acme/own/messages", message_id: question.message_id })
  assert.deepEqual([answer.from, answer.to, answer.kind, answer.at, answer.reply_to, answer.work], [ENDS[GHOST], ENDS[CLAUDE], "note", at, question.message_id, "ACME-12"])
  assert.match(answer.text, /^It is\. /)
  assert.doesNotMatch(answer.text, /ghp_/)
  assert.doesNotMatch(JSON.stringify(lab.sent()), /tidy the shelf|the website|Lead ·|gth-/, "no title, no name of a session or folder")
})

test("Claude Code's own answer to ghost is linked to the question, and has its work", async (t) => {
  const lab = await store(t)
  const here = await computer(lab)
  const thread = here.make()
  await thread.pass()
  const asked = await here.say(here.ghost, CLAUDE, "Does acme/site#7 build?")
  await here.say(here.claude, GHOST, "It does.", { answers: asked.id })
  await thread.pass()
  assert.deepEqual(lab.sent().map((one) => [one.from.anchor.split(":")[0], one.kind, one.work, one.reply_to]), [["ghost", "ask", "acme/site#7", null], ["claude", "note", "acme/site#7", lab.sent()[0].message_id]])
})

test("messages written within one millisecond are read in the order they were written", () => {
  const clock = Date.now()
  const store = messageStore(path.join(tempDir("gth-"), "messages"), { now: () => clock })
  const written = Array.from({ length: 12 }, (_, n) => store.add({ from: { address: GHOST }, to: CLAUDE, text: `${n}` }))
  assert.deepEqual(store.list().map((one) => one.text), written.map((one) => one.text))
  assert.equal(written[0].at, new Date(clock).toISOString(), "the first has the clock's own time")
})

test("nothing goes up of a private folder, of one that was not delivered, or with the setting off", async (t) => {
  const lab = await store(t)
  const here = await computer(lab)
  const thread = here.make()
  await thread.pass()
  await here.say({ address: "ses_letters", name: "Lead · letters", tool: "ghost", folder: here.own }, "ses_bills", "A private word")
  const { message } = await here.talk.send(here.claude, { to: GHOST, text: "Nobody has it yet" })
  assert.equal(message.state, "kept")
  await thread.pass()
  assert.deepEqual(lab.sent(), [])
  here.talk.store.update(message.id, { state: "handed" })
  assert.equal(await here.make({ active: () => false }).pass(), false)
  await here.make({ account: { store: lab.url } }).watch()
  assert.deepEqual(lab.sent(), [])
  assert.equal(fs.existsSync(path.join(here.stateDir, "thread.json")), false, "on again, it starts afresh")
})

test("a store that can't keep them yet, or is away, gets them later; one it refuses holds up no other", async (t) => {
  const lab = await store(t)
  const here = await computer(lab)
  lab.is.status = 404
  const thread = here.make()
  const watching = thread.watch()
  t.after(() => (thread.stop(), watching))
  const until = async (find) => {
    for (let i = 0; i < 500 && !find(); i++) await new Promise((resolve) => setTimeout(resolve, 10))
    assert.ok(find())
  }
  await until(() => fs.existsSync(path.join(here.stateDir, "thread.json")))
  await new Promise((resolve) => setTimeout(resolve, 5))
  await here.say(here.claude, GHOST, "One")
  await until(() => here.problems.length)
  assert.match(here.problems[0], /does not keep the messages between your sessions yet/)
  lab.is.status = 503
  await until(() => here.problems.length > 1)
  lab.is.refuse = (body) => (body.text === "One" ? 422 : 200)
  await here.say(here.claude, GHOST, "Two")
  await until(() => lab.sent().length)
  assert.deepEqual(lab.sent().map((one) => one.text), ["Two"])
  const said = here.problems.length
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.deepEqual([lab.sent().length, here.problems.length], [1, said])
})

test("the work: a ticket or a pull request as named, else the one pull request in the words", async (t) => {
  assert.deepEqual(["acme-12", " ACME-12 ", "a/b#3", "https://git.example.org/a/b/pulls/3", "https://github.com/a/b/pull/3/files", "the gate", "a#3", "", null].map(workRef), ["ACME-12", "ACME-12", "a/b#3", "a/b#3", "a/b#3", null, null, null, null])
  assert.deepEqual(["See a/b#3 and https://github.com/a/b/pull/3", "a/b#3 or a/b#4", "SHA-256 and UTF-8", ""].map(workIn), ["a/b#3", null, null, null])
  assert.equal(anchorAt("mirror_codex_not-a-uuid", MACHINE), null)
  const here = await computer(await store(t))
  assert.match((await here.talk.send(here.claude, { to: GHOST, text: "x", work: "the gate" })).error, /no ticket \(ACME-12\)/)
  // A session handed over to a ticket is that ticket's.
  await here.log.emit(GHOST, "handoff.made", { handoff: "ho_1", to: "acme", company: "acme" })
  await here.log.emit(GHOST, "handoff.linked", { handoff: "ho_1", ref: "ACME-9", url: "https://t.example.org/9" })
  assert.equal((await here.say(here.claude, GHOST, "How far is it?")).work, "ACME-9")
})
