// Who wrote a message to a session: the person, or a sender that is not the person. As data ({ kind, name }), which the
// screen draws as a badge (packages/brand senders.js) and the model reads as a mark ghost puts around the message.

import crypto from "node:crypto"
import os from "node:os"

// What each kind is, for the model. The person is none of them: nobody can say over the control socket that they are.
export const SENDERS = {
  session: "another coding session on this computer",
  vector: "the company's coordinator, an AI",
  ghost: "a ghost of the company's, an AI",
  member: "somebody of the company, through its lab",
  script: "a program on this computer",
}

const BY = /^[\p{L}\p{N}][\p{L}\p{N} ._·-]{0,39}$/u
export const BY_RULE = "by names the program a message is from: at most 40 letters, digits, spaces, dots, ·, _ and -; never one that reads as the person's own"
// A name that reads as the person's at the screen: "You", or their login here. The badge would still say it's a program's.
const PERSONS = new Set(["you", "me", "person", "theperson", "user", "theuser", "human", "owner", "theowner"])
const plain = (name) => name.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "")
const login = (() => {
  try {
    return plain(os.userInfo().username)
  } catch {
    return null
  }
})()
// A name ghost itself wrote down, for a helper of its own: the login says nothing about it (somebody's login can be
// "builder", or "lead").
export const isHelper = (name) => typeof name === "string" && BY.test(name) && !PERSONS.has(plain(name))
// A name somebody else gives for themselves (the control socket, a steer, a note): never the person's login either.
export const isProgram = (by) => isHelper(by) && plain(by) !== login
export const SENDER_RULE = `sender says what \`by\` is: ${Object.keys(SENDERS).join(", ")}`
export const isSender = (kind) => typeof kind === "string" && Object.hasOwn(SENDERS, kind)
// The coding tool whose session runs this command, by what it sets for the commands it starts, or null.
export const toolHere = (env = process.env) => (env.CLAUDECODE ? "Claude Code" : env.CODEX_THREAD_ID || env.CODEX_SANDBOX ? "Codex" : null)

// Who a message over the control socket is from. The phone's side says so (`person: "phone"`); a program names itself (`by`).
// One that says neither is a program that doesn't say who it is: never the person.
export const UNNAMED = "unnamed program"
export const PERSON_RULE = "person says the message is the person's own, from their phone: phone, and then no `by` or `sender`"
export const isPersons = ({ person, by, sender }) => person === undefined || (person === "phone" && by === undefined && sender === undefined)
export const named = ({ person, by, sender }) => (person === "phone" ? {} : { by: by === undefined && sender === undefined ? UNNAMED : by, ...(sender === undefined ? {} : { sender }) })

export const senderOf = ({ by, sender = "script" }) => (by ? { kind: sender, name: by } : null)

// The mark. Only ghost writes it: one inside a message's own text is taken apart, so no message can end its own mark,
// or carry one that names somebody else. Its two ends share an id made anew for each message: a lookalike of the tag, which
// a reader may take for it (a Cyrillic o), can't have the right one.
const MARK = "ghost-message"
// What a reader would take for its tag: only the letters count, however they are written and whatever invisible or odd
// characters stand between them, or on them (an accent).
const letters = (text) => text.normalize("NFKD").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "")
const NAME = letters(MARK)
// Up to the next sign: a comparison before a tag is not part of it.
const apart = (text) => text.replace(/([<\uFF1C\uFE64])([^<\uFF1C\uFE64]*)/g, (all, sign, rest) => (letters(rest).startsWith(NAME) ? `&lt;${rest}` : all))
export const markedText = ({ kind, name }, text, id = crypto.randomBytes(6).toString("hex")) =>
  `<${MARK} from="${name}" sender="${SENDERS[kind]}; the person did not type this" id="${id}">\n${apart(String(text))}\n</${MARK} id="${id}">`

// One text for a reader with no place for the sender (a transcript, a hand-off).
export const attributed = ({ text = "", by } = {}) => (by ? `From ${by}, not typed by the person:\n${text}` : text)

export const firstLine = (text) => String(text).split("\n").map((line) => line.trim()).find(Boolean) ?? ""
const LONG = 240
export const folds = (text) => moreLines(text) > 0 || String(text).length > LONG
export const moreLines = (text) => Math.max(0, String(text).trim().split("\n").length - 1)
