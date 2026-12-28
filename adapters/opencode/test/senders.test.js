import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import test from "node:test"
import { tempDir } from "../../../test/temp.js"
import { BADGES, badgeOf, colourOf, ICONS, iconSet } from "../../../packages/brand/src/senders.js"
import { contrast, MARKS, terminal, TOKENS } from "../../../packages/brand/src/index.js"
import { programAtWork } from "../../../packages/account/src/said.js"
import { createEventLog, memorySink } from "../../../packages/session/src/index.js"
import { messageRows } from "../lib/rows.js"
import { namedIn, ownWords, sendersMessage, sentBy, wroteIt } from "../lib/senders.js"
import { STEER_SCHEMA } from "../../../packages/session/src/index.js"
import { applySteer } from "../server.js"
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
