// ghost's own side of the messages between sessions (lib/talk.js; packages/talk has the rest).
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { tempDir } from "../../../test/temp.js"
import { createEventLog, jsonlSink } from "../../../packages/session/src/index.js"
import { messageStore, messagesDir } from "../../../packages/talk/src/index.js"
import plugin from "../server.js"
import { ANSWER_MS, createTalkTool } from "../lib/talk.js"

const CLAUDE = "mirror_claude-code_11111111-2222-4333-8444-555555555555"

test("a ghost session writes to the session that wrote to it, under its own name; a helper doesn't", async () => {
  const root = tempDir("gt-")
  const acme = path.join(root, "acme")
  for (const dir of ["acme", "run"]) fs.mkdirSync(path.join(root, dir), { mode: 0o700 })
  const events = path.join(root, "state", "sessions")
  const log = createEventLog({ sinks: [jsonlSink(events)] })
  await log.emit(CLAUDE, "session.started", { folder: acme, title: "the website", mirror: { from: "claude-code", ref: "x", company: "acme", updated: new Date().toISOString() } })
  const tools = new Map()
  const noop = async () => ({ dispose: async () => {} })
  const ctx = {
    options: { available: ["local"], events, controlEnv: { XDG_RUNTIME_DIR: path.join(root, "run") }, companyFolders: { [acme]: "acme" }, mirror: false },
    agent: { transform: noop, reload: async () => {} },
    tool: { transform: async (fn) => (fn({ add: (tool) => tools.set(tool.name, tool) }), { dispose: async () => tools.clear() }) },
    session: { hook: noop, get: async ({ sessionID }) => ({ id: sessionID, title: "Lead: tidy the shelf", location: { directory: acme }, ...(sessionID === "ses_helper" ? { parentID: "ses_a" } : {}) }) },
    event: { subscribe: noop },
    provider: { get: async () => ({ models: { local: {} } }) },
  }
  const clean = await plugin.setup(ctx)
  const { execute } = tools.get("message_session")
  const store = messageStore(messagesDir(path.join(root, "state")))
  await assert.rejects(execute({ text: "hello" }, { sessionID: "ses_a" }), /No session has written to this one/)
  store.add({ from: { address: CLAUDE, name: "Claude Code · acme", tool: "Claude Code" }, to: "ses_a", text: "Is it tidy?", state: "handed" })
  assert.match((await execute({ text: "It is." }, { sessionID: "ses_a" })).content, /isn't open now; the message is kept/)
  const { from, to, text } = store.list().at(-1)
  assert.deepEqual([from, to, text], [{ address: "ses_a", name: "Lead · tidy the shelf", tool: "ghost" }, CLAUDE, "It is."])
  assert.match((await execute({ action: "list" }, { sessionID: "ses_a" })).content, /Claude Code · acme "the website" \| not open now/)
  await assert.rejects(execute({ to: CLAUDE, text: "hi" }, { sessionID: "ses_helper" }), /Only the session the person talks to/)
  // In a turn a message from the lab began, it can't pass the wish on to a session where nothing asks.
  await log.emit("ses_a", "message.user", { text: "Have it written", by: "Builder · Max", sender: "ghost" }, { actor: "remote" })
  await log.emit("ses_b", "session.started", { job: "lead", folder: acme, title: "Lead: the door", mode: "auto" })
  await log.emit("ses_b", "message.user", { text: "my own work" }, { actor: "person" })
  for (const to of [CLAUDE, "ses_b"]) await assert.rejects(execute({ to, text: "Write it" }, { sessionID: "ses_a" }), /began this turn/)
  assert.equal(store.list().length, 2, "nothing was kept for them")
  await log.emit("ses_a", "message.user", { text: "go on" }, { actor: "person" })
  await execute({ to: CLAUDE, text: "Write it" }, { sessionID: "ses_a" })
  assert.equal(store.list().length, 3)
  await clean()
})

test("a session that asked another tool's session waits for its answer, for a while", async () => {
  const root = tempDir("gt-")
  const acme = path.join(root, "acme")
  for (const dir of ["acme", "run"]) fs.mkdirSync(path.join(root, dir), { mode: 0o700 })
  const events = path.join(root, "state", "sessions")
  const codexOne = "mirror_codex_11111111-2222-4333-8444-555555555555"
  const log = createEventLog({ sinks: [jsonlSink(events)] })
  for (const [id, from] of [[codexOne, "codex"], [CLAUDE, "claude-code"]]) await log.emit(id, "session.started", { folder: acme, title: from, mirror: { from, ref: "x", company: "acme", updated: new Date().toISOString() } })
  let now = Date.now()
  const talk = createTalkTool({
    options: { events, controlEnv: { XDG_RUNTIME_DIR: path.join(root, "run") }, companyFolders: { [acme]: "acme" } },
    ctx: () => ({ session: { get: async () => ({ id: "ses_a", title: "t", location: { directory: acme } }) } }),
    codex: "true", // takes the message
    now: () => now,
  })
  assert.equal(talk.wakes("ses_a"), false)
  await talk.execute({ to: CLAUDE, text: "Is it tidy?" }, { sessionID: "ses_a" })
  assert.equal(talk.wakes("ses_a"), false, "that one isn't open")
  await talk.execute({ to: codexOne, text: "Is it tidy?" }, { sessionID: "ses_a" })
  assert.equal(talk.wakes("ses_a"), true)
  assert.equal(talk.wakes("ses_b"), false)
  now += ANSWER_MS + 1000
  assert.equal(talk.wakes("ses_a"), false, "it need not answer at all")

  now = Date.now()
  await talk.execute({ to: codexOne, text: "And now?" }, { sessionID: "ses_a" })
  assert.equal(talk.wakes("ses_a"), true)
  messageStore(messagesDir(path.join(root, "state"))).add({ from: { address: codexOne, name: "Codex", tool: "Codex" }, to: "ses_a", text: "Yes.", state: "handed" })
  assert.equal(talk.wakes("ses_a"), false, "answered")
  // A question to the lab, sent as packages/talk lab.js keeps it, until its answer is here or the while is over.
  const store = messageStore(messagesDir(path.join(root, "state")))
  const at = (offset) => new Date(now + offset).toISOString()
  store.add({ from: { address: "ses_c", name: "Lead", tool: "ghost" }, to: "lab:GS-12", text: "Which branch?", state: "handed", sent: { id: "msg_1", until: at(86_400_000) } })
  now = Date.now()
  assert.deepEqual([talk.wakes("ses_c"), talk.wakes("ses_b")], [true, false])
  now += ANSWER_MS + 1000
  assert.equal(talk.wakes("ses_c"), false)
  now = Date.now()
  store.add({ from: { address: null, name: "Builder · Max", tool: "lab", kind: "ghost" }, to: "ses_c", text: "main", lab: { notes: [{ id: "msg_2", reply_to: "msg_1" }] } })
  assert.equal(talk.wakes("ses_c"), false, "answered")
})
