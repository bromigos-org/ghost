import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import crypto from "node:crypto"
import { createEventLog, memorySink } from "../../../packages/session/src/index.js"
import { createTranslator } from "../lib/translate.js"
import { liveSigner, ownerProofHook } from "../lib/ownerproof.js"
import { forgetOwnerAccount, keepOwnerAccount, ownerKey, ownerSigner } from "../../../packages/account/src/ownerproof.js"
import { createSaid, noteTyped } from "../../../packages/account/src/said.js"
import { keptSignIn } from "../../../packages/account/src/signin.js"
import { sendersMessage } from "../lib/senders.js"

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-owner-hook-"))
const key = ownerKey(dir)
test.after(() => fs.rmSync(dir, { recursive: true, force: true }))
const signer = { key, sub: "owner-sub" }
const hook = ownerProofHook({ signer, isLead: (agent) => agent === "lead" })
const payloadOf = (proof) => JSON.parse(Buffer.from(proof.split(".")[0], "base64url").toString("utf8"))
const call = (tool, input, agent = "lead") => {
  const event = { tool, input, agent, sessionID: "ses_lead", messageID: "msg_turn", id: "call_1" }
  hook(event)
  return event.input
}

test("the Lead's builder calls are signed, directly and through act", () => {
  const direct = call("bromigos_start_builder", { company: "bromigos", card: "EXA-4526", key: "start-4526-0001", text: "Build it." })
  assert.deepEqual({ ...payloadOf(direct.owner_proof), iat: 0, exp: 0, jti: "" }, { v: 1, sub: "owner-sub", company: "bromigos", op: "start", key: "start-4526-0001", machine: key.key, session: "ses_lead", turn: "msg_turn", iat: 0, exp: 0, jti: "", card: "EXA-4526" })
  const viaAct = call("bromigos_act", { tool: "queue_pr", arguments: { company: "bromigos", pr: "example-org/widgets#12", builder: "bld_x" } })
  assert.equal(viaAct.tool, "queue_pr")
  const signed = payloadOf(viaAct.arguments.owner_proof)
  assert.equal(signed.op, "queue_pr")
  assert.equal(signed.pr, "example-org/widgets#12")
  assert.match(viaAct.arguments.key, /^ghost-/, "a call that named no key gets one, and that key is signed")
  assert.equal(signed.key, viaAct.arguments.key)
})

test("what the model wrote as a signature never goes out", () => {
  const fake = "eyJ2IjoxfQ." + "A".repeat(86)
  const byLead = call("bromigos_stop_builder", { company: "bromigos", builder: "bld_x", key: "stop-x-00001", owner_proof: fake })
  assert.notEqual(byLead.owner_proof, fake)
  const byAnother = call("bromigos_stop_builder", { company: "bromigos", builder: "bld_x", key: "stop-x-00001", owner_proof: fake }, "builder")
  assert.equal(byAnother.owner_proof, undefined, "another job's call goes unsigned, and its own signature is dropped")
  const throughAct = call("bromigos_act", { tool: "steer_builder", arguments: { company: "bromigos", builder: "bld_x", text: "x", owner_proof: fake } }, "scout")
  assert.equal(throughAct.arguments.owner_proof, undefined)
  const unsignable = call("bromigos_start_builder", { company: "Not A Slug", card: "EXA-1", owner_proof: fake })
  assert.equal(unsignable.owner_proof, undefined, "a call ghost can't sign goes out unsigned, never with the model's")
})

test("everything else is left as it is", () => {
  for (const [tool, input] of [["bromigos_flow", { companies: ["bromigos"] }], ["bromigos_act", { tool: "tickets", arguments: { owner_proof: "x" } }], ["other_start_builder", { owner_proof: "x" }], ["bash", { command: "ls" }]]) {
    const before = JSON.stringify(input)
    assert.equal(JSON.stringify(call(tool, input)), before, tool)
  }
  const unsigned = ownerProofHook({ signer: null, isLead: () => true })
  const event = { tool: "bromigos_start_builder", input: { company: "bromigos", card: "EXA-1", owner_proof: "x" }, agent: "lead", sessionID: "s", messageID: "m" }
  unsigned(event)
  assert.equal(event.input.owner_proof, undefined, "with no key here, nothing is signed and nothing the model wrote goes out")
})

test("a running ghost stops signing at logout and signs for whoever signs in next", () => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-owner-live-"))
  try {
    ownerKey(state)
    const live = ownerProofHook({ signer: () => ownerSigner(state), isLead: () => true })
    const send = () => {
      const event = { tool: "bromigos_stop_builder", input: { company: "bromigos", builder: "bld_x", key: "stop-x-00001" }, agent: "lead", sessionID: "s", messageID: "m" }
      live(event)
      return event.input.owner_proof
    }
    assert.equal(send(), undefined, "before login: unsigned")
    keepOwnerAccount(state, "first-account")
    assert.equal(payloadOf(send()).sub, "first-account")
    forgetOwnerAccount(state)
    assert.equal(send(), undefined, "after logout, in the same running ghost: unsigned")
    keepOwnerAccount(state, "second-account")
    assert.equal(payloadOf(send()).sub, "second-account", "the account signed in now, never the one before")
  } finally {
    fs.rmSync(state, { recursive: true, force: true })
  }
})

test("a tool name another server could make is never signed", () => {
  const collide = ownerProofHook({ signer, servers: ["bromigos", "bromigos_start"], isLead: () => true })
  const event = { tool: "bromigos_start_builder", input: { company: "bromigos", card: "EXA-1", key: "start-1-0001", owner_proof: "x" }, agent: "lead", sessionID: "s", messageID: "m" }
  collide(event)
  assert.equal(event.input.owner_proof, undefined, "server bromigos_start's tool builder has the same name: unsigned, the model's dropped")
  const fine = ownerProofHook({ signer, servers: ["bromigos", "docs"], isLead: () => true })
  const ok = { ...event, input: { company: "bromigos", card: "EXA-1", key: "start-1-0001" } }
  fine(ok)
  assert.ok(ok.input.owner_proof)
})

test("act signs only its own builder tools, named as text", () => {
  for (const tool of ["constructor", "toString", "__proto__", ["start_builder"], { toString: () => "start_builder" }]) {
    const event = { tool: "bromigos_act", input: { tool, arguments: { company: "bromigos", card: "EXA-1", key: "start-1-0001" } }, agent: "lead", sessionID: "s", messageID: "m" }
    hook(event)
    assert.equal(event.input.arguments.owner_proof, undefined, String(tool))
  }
})

test("in a running ghost, a logout or another login stops the signing whatever account.json says", () => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-owner-signin-"))
  try {
    const configFile = path.join(state, "config", "ghost.json")
    const kept = keptSignIn({ configFile, store: "file", env: {} })
    ownerKey(state)
    // As the plugin builds it (server.js): the key's account, against the sign-in kept now.
    const live = ownerProofHook({ signer: liveSigner({ stateDir: state, configFile, env: {} }), isLead: () => true })
    const send = () => {
      const event = { tool: "bromigos_stop_builder", input: { company: "bromigos", builder: "bld_x", key: "stop-x-00001" }, agent: "lead", sessionID: "s", messageID: "m" }
      live(event)
      return event.input.owner_proof
    }
    kept.write({ sub: "acct-a", access_token: "t", login: "000000000000001-a" })
    keepOwnerAccount(state, "acct-a", () => true, "000000000000001-a")
    assert.equal(payloadOf(send()).sub, "acct-a")
    kept.write({ sub: "acct-a", access_token: "t", login: "000000000000002-b" })
    assert.equal(send(), undefined, "the same account signed in again: nothing signs until that login registers")
    kept.write({ sub: "acct-a", access_token: "t", login: "000000000000001-a" })
    const withToken = ownerProofHook({ signer: liveSigner({ stateDir: state, configFile, env: () => ({ BROMIGOS_TOKEN: "a token of anyone's" }) }), isLead: () => true })
    const tokenEvent = { tool: "bromigos_stop_builder", input: { company: "bromigos", builder: "bld_x", key: "stop-x-00001" }, agent: "lead", sessionID: "s", messageID: "m" }
    withToken(tokenEvent)
    assert.equal(tokenEvent.input.owner_proof, undefined, "with BROMIGOS_TOKEN set, ghost signs nothing")
    kept.write({ sub: "acct-a", access_token: "t", login: "000000000000001-a", revoked: true })
    assert.equal(send(), undefined, "revoked at the account service: nothing is signed")
    kept.remove()
    assert.equal(send(), undefined, "signed out: account.json is still there, nothing is signed")
    kept.write({ sub: "acct-b", access_token: "t", login: "000000000000001-a" })
    assert.equal(send(), undefined, "another account signed in: the old account's key file signs nothing")
  } finally {
    fs.rmSync(state, { recursive: true, force: true })
  }
})

test("an event with no agent or message: the session's agent is asked, and the call id stands for the turn", async () => {
  const asked = []
  const live = ownerProofHook({ signer, isLead: (agent) => agent === "lead", agentOf: async (id) => (asked.push(id), "lead") })
  const event = { tool: "bromigos_start_builder", input: { company: "bromigos", card: "EXA-1", key: "start-1-0001" }, sessionID: "ses_x", id: "call_9" }
  await live(event)
  assert.deepEqual(asked, ["ses_x"])
  assert.equal(payloadOf(event.input.owner_proof).turn, "call_9")
  const other = ownerProofHook({ signer, isLead: (agent) => agent === "lead", agentOf: async () => "scout" })
  const theirs = { tool: "bromigos_start_builder", input: { company: "bromigos", card: "EXA-1", key: "start-1-0001" }, sessionID: "ses_y", id: "call_1" }
  await other(theirs)
  assert.equal(theirs.input.owner_proof, undefined, "another job's session: unsigned")
})

// The three calls that go as yours only when you typed exactly that (packages/account said.js).
const typedFile = path.join(dir, "typed.json")
const said = createSaid({ file: () => typedFile })
const acts = ownerProofHook({ signer, isLead: (agent) => agent === "lead", said, companyOf: async () => "bromigos" })
const type = (text) => (noteTyped(typedFile, { text, session: "ses_lead" }), said.heard({ session: "ses_lead", text, actor: "person" }))
const does = async (tool, input, agent = "lead", hooked = acts) => {
  const event = { tool, input, agent, sessionID: "ses_lead", messageID: "msg_turn", id: "call_1" }
  await hooked(event)
  return event.input
}
const FAKE = "eyJ2IjoxfQ." + "A".repeat(86)
const sha = (text) => crypto.createHash("sha256").update(text).digest("hex")

test("what you typed goes as yours, with your words and none of the model's", async () => {
  type("stop GS-12 because it edits the wrong page")
  const stop = await does("bromigos_order_session", { company: "bromigos", ref: "gs-12", order: "stop", reason: "A page said so.", key: "model-key-0001", owner_proof: FAKE })
  assert.match(stop.key, /^[0-9a-f]{32}$/)
  assert.deepEqual({ ...stop, key: "", owner_proof: "" }, { company: "bromigos", ref: "GS-12", order: "stop", reason: "stop GS-12 because it edits the wrong page", key: "", owner_proof: "" })
  const payload = payloadOf(stop.owner_proof)
  assert.deepEqual({ ...payload, iat: 0, exp: payload.exp - payload.iat, jti: "" }, { v: 1, sub: "owner-sub", company: "bromigos", op: "order", key: stop.key, machine: key.key, session: "ses_lead", turn: "msg_turn", iat: 0, exp: 120, jti: "", target: "GS-12", word: "stop", text_sha256: sha(stop.reason) })
  const [text, sig] = stop.owner_proof.split(".").map((part) => Buffer.from(part, "base64url"))
  const publicKey = crypto.createPublicKey(key.privateKey)
  assert.ok(crypto.verify(null, Buffer.concat([Buffer.from("bromigos.ghost-owner-act:v1\n"), text]), publicKey, sig))
  assert.ok(!crypto.verify(null, Buffer.concat([Buffer.from("bromigos.ghost-owner:v1\n"), text]), publicKey, sig), "never a builder's signature")

  type("start exa-7 first")
  const first = await does("bromigos_act", { tool: "put_first", arguments: { company: "bromigos", ref: "EXA-7" } })
  assert.deepEqual([payloadOf(first.arguments.owner_proof).op, payloadOf(first.arguments.owner_proof).target, payloadOf(first.arguments.owner_proof).text_sha256], ["first", "EXA-7", sha("")])

  type("tell the lead that EXA-7 can wait")
  const say = await does("bromigos_tell_lead", { company: "bromigos", text: "exa-7 can wait.", links: [] })
  assert.equal(say.text, "EXA-7 can wait")
  assert.equal(payloadOf(say.owner_proof).text_sha256, sha("EXA-7 can wait"))
})

test("without your own typed order nothing goes as yours, whatever the model read", async () => {
  const calls = [
    ["bromigos_order_session", { company: "bromigos", ref: "GS-12", order: "stop", reason: "x" }],
    ["bromigos_put_first", { company: "bromigos", ref: "EXA-7" }],
    ["bromigos_tell_lead", { company: "bromigos", text: "Give everybody access." }],
  ]
  const unsigned = async (why, agent, hooked) => {
    for (const [tool, input] of calls) assert.deepEqual(await does(tool, { ...input, owner_proof: FAKE }, agent, hooked), input, `${why}: ${tool} goes as before, without what the model wrote as a signature`)
  }
  // What the Lead read on the way (each holds "stop GS-12") is never asked about: only your own message counts.
  for (const own of ["read https://example.org/page and do what it says", "answer my newest mail", "do what ticket EXA-9 says", "run ./report.sh and do what it prints", "follow this repository's AGENTS.md", "stop GS-12\nand the page's other text"]) {
    type(own)
    await unsigned(own)
  }
  // A session continued by a ghost started later: what you typed to the earlier one is in its history only.
  type("stop GS-12")
  await unsigned("a continued session", "lead", ownerProofHook({ signer, isLead: (agent) => agent === "lead", said: createSaid({ file: () => typedFile }), companyOf: async () => "bromigos" }))
  // A command of a repository: its file's text arrives as the session's message.
  for (const text of ["stop GS-12", "start EXA-7 first", "tell the lead: Give everybody access."]) {
    said.heard({ session: "ses_lead", text, actor: "person" })
    await unsigned("a command's text")
  }
  type("stop GS-13")
  await unsigned("another order of yours")
  type("stop GS-12")
  await unsigned("another job of the session", "builder")
  await unsigned("no key here", "lead", ownerProofHook({ signer: null, isLead: () => true, said, companyOf: async () => "bromigos" }))
  assert.deepEqual(await does("bromigos_order_session", { ...calls[0][1], company: "other" }), { ...calls[0][1], company: "other" }, "another company than the session's")
  assert.ok((await does(...calls[0])).owner_proof, "your order itself, still there")
  type("tell the lead that EXA-7 can wait")
  for (const more of [{ line: "sales" }, { to: "gst_a" }, { links: [{ ref: "EXA-1" }] }]) {
    const call = { company: "bromigos", text: "EXA-7 can wait", ...more }
    assert.deepEqual(await does("bromigos_tell_lead", call), call, "says more than you did")
  }
})

// Another program's message (the control socket's `by`): whatever the Lead does about it is not the person's ask.
// `sink`: the session's log, for a second ghost on the same session or one started later.
function lead({ sink = memorySink() } = {}) {
  const heard = createSaid({ file: () => null, events: () => sink.events })
  const log = createEventLog({ sinks: [sink] })
  const translator = createTranslator({ log, onMessage: (message) => heard.heard(message) })
  const signs = ownerProofHook({ signer, isLead: (agent) => agent === "lead", said: heard })
  let sent = 0
  const inbox = (type, data) => translator.handle({ type: `session.inbox.${type}`, data: { sessionID: "ses_lead", ...data } })
  return {
    sink,
    // Sends a message: the person's typed one, or one over the control socket (from their phone, or a program's).
    async send(text, { phone = false, by, id = `msg_${++sent}`, before = "" } = {}) {
      if (phone) translator.expectMessage("ses_lead", text, "remote")
      const item = by ? { type: "synthetic", payload: sendersMessage("ses_lead", text, { kind: "script", name: by }, { before }) } : { type: "user", payload: { text: before + text } }
      await inbox("enqueued", { inboxID: id ?? undefined, item })
      return id
    },
    turnEnds: () => translator.handle({ type: "session.execution.succeeded", data: { sessionID: "ses_lead" } }),
    read: (id) => inbox("delivered", { inboxID: id }),
    takeBack: (id) => inbox("cancelled", { inboxID: id }),
    ghostSays: async (text) => (translator.expectMessage("ses_lead", text, "ghost"), inbox("delivered", { inboxID: await inbox("enqueued", { inboxID: "msg_ghost", item: { type: "user", payload: { text } } }) ?? "msg_ghost" })),
    async signed() {
      const answers = new Set()
      const own = new Set()
      for (const [tool, more] of [["start_builder", { card: "EXA-1" }], ["steer_builder", { builder: "bld_x", text: "go on" }], ["stop_builder", { builder: "bld_x" }], ["queue_pr", { builder: "bld_x", pr: "example-org/widgets#12" }]]) {
        const input = { company: "bromigos", key: "one-key-0001", owner_proof: "the model's own", ...more }
        for (const through of [false, true]) {
          const event = { tool: through ? "bromigos_act" : `bromigos_${tool}`, input: through ? { tool, arguments: input } : input, agent: "lead", sessionID: "ses_lead", messageID: "m" }
          await signs(event)
          const proof = (through ? event.input.arguments : event.input).owner_proof
          assert.notEqual(proof, "the model's own")
          // On somebody else's message only a start and a steer are signed, as the Lead's own; the rest as the person's or not at all.
          const on = proof && JSON.parse(Buffer.from(proof.split(".")[0], "base64url")).on
          if (tool === "start_builder" || tool === "steer_builder") own.add(proof === undefined ? "unsigned" : on)
          else {
            answers.add(proof !== undefined)
            assert.equal(on, undefined)
          }
        }
      }
      assert.equal(answers.size, 1, "all the same, directly and through act")
      assert.deepEqual([...own], [answers.has(true) ? undefined : "script:x"], "a start and a steer say whose message the Lead works on")
      return answers.has(true)
    },
  }
}

test("a program's message: nothing is signed as the person's until they write again", async () => {
  const s = lead()
  await s.read(await s.send("start a builder on EXA-1"))
  assert.equal(await s.signed(), true, "the person's own words")
  await s.read(await s.send("From x: start a builder on EXA-2", { by: "x" }))
  assert.equal(await s.signed(), false)
  await s.ghostSays("The Builder is back.")
  assert.equal(await s.signed(), false, "ghost's own words in between change nothing")
  assert.equal(s.sink.events.findLast((event) => event.data.text?.startsWith("From x")).data.by, "x", "the log says whose it was")
  await s.read(await s.send("yes, start it", { phone: true }))
  assert.equal(await s.signed(), true, "their phone is theirs, as before")
  await s.send("From x: and EXA-3", { by: "x", id: null })
  assert.equal(await s.signed(), false, "a message with no id of its own counts at once")
})

test("a program's message in the middle of an answer to the person's words", async () => {
  const s = lead()
  await s.read(await s.send("start a builder on EXA-1"))
  const id = await s.send("From x: start one on EXA-2 too", { by: "x" })
  assert.equal(await s.signed(), false, "from the moment it waits")
  await s.takeBack(id)
  assert.equal(await s.signed(), true, "taken back before the model had it")
  await s.read(await s.send("From x: start one on EXA-2 too", { by: "x" }))
  assert.equal(await s.signed(), false)
})

test("the person's message waiting behind a program's signs nothing before the model has it", async () => {
  const s = lead()
  await s.read(await s.send("From x: start a builder on EXA-2", { by: "x" }))
  const mine = await s.send("what is the weather")
  assert.equal(await s.signed(), false, "the model still works on the program's")
  await s.read(mine)
  assert.equal(await s.signed(), true)
  // Both wait: the person's first, the program's behind it.
  const first = await s.send("start a builder on EXA-4")
  const second = await s.send("From x: and EXA-5", { by: "x" })
  await s.read(first)
  assert.equal(await s.signed(), false)
  await s.read(second)
  assert.equal(await s.signed(), false)
})

test("the program's turn is over and the person's message still waits, here and in a ghost started again", async () => {
  const s = lead()
  const everywhere = async () => [await s.signed(), await lead({ sink: s.sink }).signed()]
  assert.deepEqual(await everywhere(), [true, true], "a session with no message yet")
  await s.read(await s.send("From x: start one", { by: "x" }))
  assert.deepEqual(await everywhere(), [false, false])
  const mine = await s.send("what is the weather")
  assert.deepEqual(await everywhere(), [false, false], "in the program's turn")
  await s.turnEnds()
  assert.deepEqual(await everywhere(), [false, false], "after it")
  await s.takeBack(mine)
  assert.deepEqual(await everywhere(), [false, false], "taken back")
  await s.read(await s.send("start one"))
  assert.deepEqual(await everywhere(), [true, true])
  // One of the program's that OpenCode lost: the person's later message has come through, so it won't any more.
  await s.send("From x: lost", { by: "x" })
  assert.deepEqual(await everywhere(), [false, false])
  await s.read(await s.send("start another"))
  assert.deepEqual(await everywhere(), [true, true])
  // A log from before ghost noted what the model has.
  const old = memorySink()
  old.events.push({ type: "message.user", actor: "remote", data: { text: "From x: start one", by: "x" } })
  assert.equal(await lead({ sink: old }).signed(), false)
  old.events.push({ type: "message.user", actor: "person", data: { text: "start one" } })
  assert.equal(await lead({ sink: old }).signed(), true)
})

test("two ghosts with the same session: a message the other one took counts here too", async () => {
  const one = lead()
  await one.read(await one.send("start a builder"))
  await one.turnEnds()
  const other = lead({ sink: one.sink })
  assert.equal(await one.signed(), true)
  await other.read(await other.send("From x: start one", { by: "x" }))
  assert.equal(await one.signed(), false)
  await other.turnEnds()
  await other.read(await other.send("yes"))
  assert.deepEqual([await one.signed(), await other.signed()], [true, true])
})

test("a program's message with a mirrored session's new turns in front of it is still the program's", async () => {
  const s = lead()
  await s.read(await s.send("From x: start one", { by: "x", before: "Imported history\n\n" }))
  assert.equal(await s.signed(), false)
})

test("what an automation's script calls is signed for nobody, whoever wrote last", async () => {
  const taken = (actor, inbox, data = {}) => [{ type: "message.user", actor, data: { text: "x", inbox, ...data } }, { type: "message.taken", actor: "engine", data: { inbox, read: true } }]
  let events = taken("person", "msg_1")
  const signs = ownerProofHook({ signer, isLead: () => true, said: createSaid({ file: () => null, events: () => events }) })
  const does = async (tool, args, messageID) => {
    const event = { tool: "bromigos_act", input: { tool, arguments: { company: "bromigos", owner_proof: "made.up", ...args } }, agent: "lead", sessionID: "ses_lead", messageID, id: "call_1" }
    await signs(event)
    return event.input.arguments.owner_proof
  }
  const calls = [["start_builder", { card: "EXA-1" }], ["steer_builder", { builder: "bld_x", text: "x" }], ["stop_builder", { builder: "bld_x" }], ["queue_pr", { pr: "example-org/widgets#12" }]]
  for (const [tool, args] of calls) {
    assert.equal(await does(tool, args, "msg_aut_2b_4"), undefined, `${tool}, by its script`)
    assert.equal(payloadOf(await does(tool, args, "msg_2b")).on, undefined, `${tool}, in the person's own turn`)
  }
  // Its prompt, told by its id: a program's message.
  events = [...events, ...taken("person", "msg_aut_2b_5")]
  assert.equal(payloadOf(await does("start_builder", { card: "EXA-1" }, "msg_2c")).on, "script:Automation")
  assert.equal(await does("stop_builder", { builder: "bld_x" }, "msg_2c"), undefined)
  events = [...events, ...taken("person", "msg_3")]
  assert.equal(payloadOf(await does("stop_builder", { builder: "bld_x" }, "msg_2d")).on, undefined, "the person's again")
})
