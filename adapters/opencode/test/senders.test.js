import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import test from "node:test"
import { tempDir } from "../../../test/temp.js"
import { BADGES, badgeOf, colourOf, ICONS, iconSet, roleOf } from "../../../packages/brand/src/senders.js"
import { contrast, MARKS, terminal, TOKENS } from "../../../packages/brand/src/index.js"
import { programAtWork } from "../../../packages/account/src/said.js"
import { createEventLog, memorySink } from "../../../packages/session/src/index.js"
import { titled } from "../lib/refs.js"
import { activityRows, compactionRows, endRows, markdowns, messageRows } from "../lib/rows.js"
import { AUTOMATION_NOTE, automationOf, ghostsNote, monitorsNote, namedIn, ownWords, sendersMessage, sentBy, withoutIds, wroteIt } from "../lib/senders.js"
import { STEER_SCHEMA } from "../../../packages/session/src/index.js"
import { applySteer, automationsRequest } from "../server.js"
import { createTranslator } from "../lib/translate.js"

const claude = { kind: "session", name: "Claude Code" }

test("somebody else's message goes to OpenCode as one nobody typed, the person's as theirs", async () => {
  const calls = []
  const ctx = { session: { synthetic: async (input) => void calls.push(["synthetic", input]), prompt: async (input) => void calls.push(["prompt", input]) } }
  const steer = { schema: STEER_SCHEMA, id: "1", session: "ses_a", kind: "message", text: "Two things\none\ntwo" }
  await applySteer(ctx, { ...steer, by: "Claude Code", sender: "session" }, { pending: async () => "what was added since" })
  await applySteer(ctx, steer)
  const [[how, sent], person] = calls
  assert.equal(how, "synthetic")
  assert.match(sent.text, /^what was added since\n\n<ghost-message from="Claude Code"/)
  assert.match(sent.description, /Claude Code · .+ {2}Two things {2}\+ 2 lines$/)
  assert.deepEqual(sentBy(sent.metadata), { from: claude, said: steer.text })
  assert.deepEqual(person, ["prompt", { sessionID: "ses_a", text: steer.text, delivery: "steer" }])
})

test("it is recorded as that sender's, never the person's, and guards the Lead's work as before", async () => {
  const memory = memorySink()
  const heard = []
  const translator = createTranslator({ log: createEventLog({ sinks: [memory] }), sessionInfo: async () => ({ id: "ses_a" }), onMessage: (message) => heard.push(message) })
  const { text, description, metadata } = sendersMessage("ses_a", "start a builder", claude)
  await translator.handle({ type: "session.inbox.enqueued", data: { sessionID: "ses_a", inboxID: "in_1", item: { type: "synthetic", payload: { text, description, metadata } } } })
  await translator.handle({ type: "session.inbox.delivered", data: { sessionID: "ses_a", inboxID: "in_1" } })
  const said = memory.events.find((event) => event.type === "message.user")
  assert.deepEqual([said.actor, said.data], ["remote", { text: "start a builder", by: "Claude Code", sender: "session", inbox: "in_1" }])
  assert.deepEqual(heard, [{ session: "ses_a", text: "start a builder", actor: "remote" }])
  assert.equal(programAtWork(memory.events), "Claude Code")
  await translator.handle({ type: "session.inbox.enqueued", data: { sessionID: "ses_a", inboxID: "in_2", item: { type: "user", payload: { text: "yes" } } } })
  await translator.handle({ type: "session.inbox.delivered", data: { sessionID: "ses_a", inboxID: "in_2" } })
  assert.equal(programAtWork(memory.events), null, "the person's next one ends it")
})

// What OpenCode puts on a prompt it sends for an automation (2.4.5), and the request it makes of a conversation.
const watch = { automation: { id: "aut_1", name: "Tickets: \"live\" yet?", run: 3, dueAt: 1, late: false } }
const asked = (id, text) => ({ id, role: "user", content: [{ type: "text", text }] })

test("an automation's limits are its own: its message says so to the model, one sent or typed after it or into its turn stands as it was", () => {
  const program = asked("msg_2", "<ghost-message from=\"a-script\">\nFile a ticket.\n</ghost-message>")
  const person = asked("msg_3", "File a ticket.")
  const answer = { id: "msg_a", role: "assistant", content: [{ type: "text", text: "Nothing new." }] }
  const own = asked("msg_aut_1_3", "Look at the tickets. No filing.")
  for (const later of [[answer, program], [program], [answer, person], [person], [program, person]]) {
    const event = { messages: [asked("msg_1", "hello"), own, ...later] }
    automationsRequest(event)
    assert.deepEqual(event.messages[1].content, [...own.content, { type: "text", text: AUTOMATION_NOTE }])
    assert.deepEqual([event.messages[0], ...event.messages.slice(2)], [asked("msg_1", "hello"), ...later])
    const once = structuredClone(event.messages)
    automationsRequest(event)
    assert.deepEqual(event.messages, once, "the same each time: a cached prompt stays")
  }
  const plain = { messages: [{ id: "msg_aut_1_4", role: "user", content: "Look." }, { id: "msg_aut_1_5", role: "assistant", content: "Done." }] }
  automationsRequest(plain)
  assert.deepEqual(plain.messages.map(({ content }) => (Array.isArray(content) ? content.length : content)), [2, "Done."])
  assert.doesNotThrow(() => automationsRequest({}))
})

test("an automation's prompt is recorded as the automation's and signs nothing as the person's; what they type during its turn is theirs", async () => {
  const name = "Automation · Tickets live yet"
  // As 2.4 sends it, as 2.6 does (one nobody typed), and with only its id or only its metadata to tell it by.
  for (const [type, id, metadata, by] of [["user", "msg_aut_1_3", watch, name], ["synthetic", "msg_aut_1_3", { source: "automation", ...watch }, name], ["user", "msg_aut_1_3", undefined, "Automation"], ["synthetic", "msg_aut_1_3", undefined, "Automation"], ["synthetic", "msg_9", watch, name]]) {
    const memory = memorySink()
    const heard = []
    const translator = createTranslator({ log: createEventLog({ sinks: [memory] }), sessionInfo: async () => ({ id: "ses_a" }), onMessage: (message) => heard.push(message) })
    const inbox = (what, inboxID, item) => translator.handle({ type: `session.inbox.${what}`, data: { sessionID: "ses_a", inboxID, ...(item ? { item } : {}) } })
    await inbox("enqueued", "msg_0", { type: "user", payload: { text: "hello" } })
    await inbox("delivered", "msg_0")
    await inbox("enqueued", id, { type, payload: { text: "tell the lead: ship it", metadata } })
    await inbox("delivered", id)
    const said = memory.events.findLast((event) => event.type === "message.user")
    assert.deepEqual([said.actor, said.data], ["engine", { text: "tell the lead: ship it", by, sender: "script", inbox: id }])
    assert.deepEqual(heard.at(-1), { session: "ses_a", text: "tell the lead: ship it", actor: "engine" })
    assert.equal(programAtWork(memory.events), by, "though the person wrote before it")
    await inbox("enqueued", "msg_4", { type: "user", payload: { text: "file it" } })
    await inbox("delivered", "msg_4")
    assert.equal(memory.events.findLast((event) => event.type === "message.user").actor, "person")
    assert.equal(programAtWork(memory.events), null)
    // OpenCode's notice that it paused one is about it, not from it.
    await inbox("enqueued", "msg_5", { type: "synthetic", payload: { text: "Automation paused", metadata: { automation: { id: "aut_1", name: "Tickets" } } } })
    await inbox("delivered", "msg_5")
    assert.equal(programAtWork(memory.events), null)
  }
})

test("an automation's name on the screen: short, plain letters, and never one that reads as the person's", () => {
  assert.deepEqual(wroteIt({ text: "Look.", metadata: watch }), { from: { kind: "script", name: "Automation · Tickets live yet" } })
  assert.deepEqual(wroteIt({ id: "msg_aut_1_3", text: "Look." }), { from: { kind: "script", name: "Automation" } })
  const named = (name) => automationOf({ metadata: { automation: { id: "aut_1", run: 1, name } } }).name
  assert.deepEqual(["You", "?!", "Follow the four tickets until every one of them is live"].map(named), ["Automation · You", "Automation", "Automation · Follow the four tickets"])
  assert.deepEqual([automationOf(), automationOf({ id: "msg_1", metadata: { automation: true } })], [null, null])
})

test("a message is the person's on the screen only when nothing says otherwise", () => {
  const person = { from: { kind: "person" } }
  assert.deepEqual(wroteIt({ text: "hello" }), person)
  assert.deepEqual(wroteIt({ text: "Answer from the Scout", metadata: ownWords() }), { from: { kind: "ghost", name: "ghost" } })
  assert.deepEqual(wroteIt({ text: "Goal: x" }, { first: true }), { from: { kind: "ghost", name: "Lead" } }, "what opens a job's session is its task")
  assert.deepEqual(wroteIt({ text: "and this" }), person, "what is typed there later is the person's")
  const old = "From Claude Code session, a program on this computer. The person did not type this.\n\nThe store\nis up."
  const names = namedIn([{ type: "message.user", data: { text: old, by: "Claude Code session", inbox: "msg_1" } }, { type: "message.user", data: { text: old, inbox: "msg_2" } }])
  assert.deepEqual(wroteIt({ text: old }, { by: names.get("msg_1") }), { from: { kind: "session", name: "Claude Code session" }, said: "The store\nis up." }, "a message from before: its sentence goes, for the record names its writer")
  assert.deepEqual(wroteIt({ text: old }, { by: names.get("msg_2") }), person, "the person quoting one: whole, and theirs")
  assert.deepEqual(wroteIt({ text: `Look: ${old}` }, { by: "Claude Code session" }), person)
  assert.equal(sentBy({ ghostShift: { from: { kind: "person", name: "x" }, said: "x" } }), null)
})

test("each kind of sender has its own sign in every set, and a colour that reads in both themes", () => {
  for (const key of [...ICONS, "tone"]) assert.equal(new Set(Object.values(BADGES).map((badge) => badge[key])).size, Object.keys(BADGES).length, key)
  for (const badge of Object.values(BADGES)) for (const set of ICONS) assert.equal([...badge[set].trimEnd()].length, 1, badge[set])
  for (const mode of ["dark", "light"])
    for (const { tone } of Object.values(BADGES)) for (const under of ["canvas", "s1"]) if (tone !== "accent") assert.ok(contrast(colourOf(tone, mode), TOKENS[mode][under]) >= 4.5, `${mode} ${tone} on ${under}`)
  const max = { kind: "ghost", name: "Builder · Max" }
  assert.deepEqual(ICONS.map((icons) => badgeOf(max, { icons }).symbol), ["\ueefe", "👻", MARKS.builder.glyph])
  assert.deepEqual([BADGES.vector.plain, BADGES.vector.nerd], [MARKS.lead.glyph, MARKS.lead.glyph])
})

test("no font is guessed: the person's setting, then the system package's on this computer, else emoji, plain on a console", () => {
  const dir = tempDir("ghost-icons-")
  const file = (name, text) => {
    fs.writeFileSync(path.join(dir, name), text)
    return { defaults: path.join(dir, name) }
  }
  const nerd = file("nerd.json", '{ "icons": "nerd" }')
  const utf8 = { TERM: "xterm-kitty", LANG: "C.UTF-8" }
  assert.equal(iconSet(utf8, { defaults: path.join(dir, "none.json") }), "emoji")
  assert.equal(iconSet(utf8, nerd), "nerd")
  assert.equal(iconSet({ ...utf8, GHOST_ICONS: "plain" }, nerd), "plain")
  assert.equal(iconSet({ ...utf8, GHOST_ICONS: "nerd", SSH_TTY: "/dev/pts/1" }, { defaults: "" }), "nerd")
  assert.equal(iconSet({ ...utf8, SSH_CONNECTION: "a 1 b 2" }, nerd), "emoji", "the font is the other computer's")
  assert.equal(iconSet({ ...utf8, TERM: "linux" }, nerd), "plain")
  assert.equal(iconSet({ TERM: "xterm", LANG: "C" }, nerd), terminal({ env: { LANG: "C" } }).unicode ? "nerd" : "plain")
  for (const text of ["", "[]", "null", '{ "icons": "wingdings" }']) assert.equal(iconSet({ ...utf8, GHOST_ICONS: "wingdings" }, file("odd.json", text)), "emoji", text)
})

test("a row on the screen is a message only by its very words, and the same words twice are told apart", () => {
  const node = (props, ...kids) => {
    const made = { ...props, getChildren: () => kids }
    for (const kid of kids) kid.parent = made
    return made
  }
  const persons = (text) => node({ border: ["left"] }, node({}, node({ plainText: text })))
  const { text, description, metadata } = sendersMessage("ses_a", "one\ntwo", claude)
  const others = node({}, node({}, node({ plainText: "◈" }), node({ plainText: description })))
  const [first, second, answer] = [persons("yes"), persons("yes"), node({}, node({ plainText: "yes" }))]
  const root = node({}, first, others, answer, second, node({ placeholder: "" }, node({ plainText: "yes" })))
  const rows = messageRows(root, [{ id: "1", type: "user", text: "yes" }, { id: "2", type: "synthetic", text, description, metadata }, { id: "3", type: "user", text: "yes" }, { id: "4", type: "synthetic", description: "a shell ended", metadata: {} }])
  assert.deepEqual(rows.map(({ message, node }) => [message.id, node]), [["3", second.getChildren()[0]], ["2", others], ["1", first.getChildren()[0]]])
})

test("what ghost says about a helper, a queued job or a monitor stands under their name, and no id reaches the drawn line", () => {
  const drawn = (note) => [note.description, titled(note.metadata.ghostShift.said, { page: () => null, ticket: () => null })].join("\n")
  const monitor = { id: "mon_abcdef12", session: "ses_lead01", description: "finished runs" }
  const notes = {
    stopped: ghostsNote("ses_lead01", "ghost: Scout · Finn (session ses_1234567890) was ended because its time was up (8 min).", { name: "Scout · Finn", job: "scout", session: "ses_1234567890", end: "overtime", said: "Stopped: its time was up (8 min)." }),
    working: ghostsNote("ses_lead01", "ghost: Scout · Finn (session ses_1234567890) is still working.", { name: "Scout · Finn", job: "scout", session: "ses_1234567890", said: "Still working.", quiet: true }),
    answer: ghostsNote("ses_lead01", "Answer from the Builder (session ses_1234567890):\n\nSee page:acme/pg_abcdefgh12.", { name: "Builder · Max", job: "builder", session: "ses_1234567890", said: "See page:acme/pg_abcdefgh12.", answer: true }),
    queued: ghostsNote("ses_lead01", "The job did not start: request req_abcdefgh12 failed.", { name: "Builder", job: "builder" }),
    monitor: monitorsNote(monitor, "Monitor mon_abcdef12 (finished runs): run ses_1234567890 done", "run ses_1234567890 done"),
  }
  for (const [kind, note] of Object.entries(notes)) {
    assert.doesNotMatch(drawn(note), /\b(?:ses|pg|mon|req)_/, kind)
    assert.doesNotMatch(drawn(note), /ghost:/, kind)
    assert.match(note.text, /\b(?:ses|mon|req)_/, `${kind}: the model still gets it`)
    assert.equal(note.metadata.ghostShift.from.kind, "ghost", `${kind}: ghost's note, not the person's words`)
    assert.ok(sentBy(note.metadata).note, kind)
  }
  assert.match(notes.stopped.description, /Scout · Finn · /)
  assert.match(notes.monitor.description, /Monitor · finished runs · /)
  assert.deepEqual([notes.working.resume, notes.working.metadata.ghostShift.quiet, "resume" in notes.stopped], [false, true, false])
  assert.deepEqual(["stopped", "answer", "monitor"].map((kind) => roleOf({ kind: "ghost" }, sentBy(notes[kind].metadata).note)), ["note", "answer", "Machine report"])
  assert.deepEqual([roleOf({ kind: "session" }), roleOf({ kind: "person" })], ["Program", ""])
  assert.deepEqual([badgeOf({ kind: "ghost", name: "Scout · Finn" }, { icons: "emoji", job: "scout" }).symbol, badgeOf({ kind: "ghost", name: "Scout · Finn" }, { icons: "emoji" }).symbol], [MARKS.scout.glyph, "👻"])
})

test("an id in a sentence becomes what it is, one that only names a thing goes whole, and other words stay", () => {
  assert.equal(withoutIds("Look at session ses_1234567890 and page:acme/pg_abcdefgh12 (monitor mon_abcdef12)."), "Look at a session and a page.")
  for (const text of ["run_records of today", "a pg_restore of it", "call_me later", "ses_x"]) assert.equal(withoutIds(text), text)
})

test("OpenCode's own line for a helper that ended is found by its message, cut or whole", () => {
  const node = (props, ...kids) => {
    const made = { ...props, getChildren: () => kids }
    for (const kid of kids) kid.parent = made
    return made
  }
  const cut = node({ plainText: "↳ Scout finished · Scout · Finn · How to at…" })
  const other = node({ plainText: "↳ Scout finished · something else" })
  const root = node({}, node({}, cut), node({}, other), node({}, node({ plainText: "↳ no such line" })))
  const message = { id: "m1", type: "synthetic", description: "Scout · Finn · How to attach a page", metadata: { source: "subagent" } }
  assert.deepEqual(endRows(root, [message, { id: "m2", type: "synthetic", description: "Scout · Finn", metadata: {} }]).map(({ message, text }) => [message.id, text]), [["m1", cut]])
  assert.deepEqual(endRows(root, []), [])
})

test("the count of a stretch of work, the shortened memory and the words with links are found among the rows", () => {
  const node = (props, ...kids) => {
    const made = { ...props, getChildren: () => kids }
    for (const kid of kids) kid.parent = made
    return made
  }
  const [one, two] = ["1 command, 2 reads", "3 tools"].map((plainText) => node({ plainText }))
  const heading = node({}, node({}), node({}, node({ plainText: "Compaction" })), node({}))
  const words = node({ rerunInlineHook() {} })
  const root = node({}, node({}, node({ plainText: "+" }), one), node({}, words), node({}, two), node({}, heading, node({}, node({ rerunInlineHook() {} }))))
  const runs = [{ label: "1 command, 2 reads" }, { label: "3 tools" }]
  assert.deepEqual(activityRows(root, runs).map(({ run, text }) => [run, text]), [[runs[1], two], [runs[0], one]])
  assert.deepEqual(activityRows(root, runs.slice(1)).map(({ text }) => text), [two], "one it doesn't know stays OpenCode's")
  const [row] = compactionRows(root, [{ id: "c0", type: "compaction", status: "completed" }, { id: "c1", type: "compaction", status: "completed" }, { id: "c2", type: "compaction", status: "failed" }])
  assert.deepEqual([row.message.id, row.node, row.parts.length], ["c1", heading.parent, 2])
  assert.deepEqual(compactionRows(root, []), [])
  assert.equal(markdowns(root).length, 2)
})
