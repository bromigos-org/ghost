// What you typed yourself in ghost's screen, when it is an order ghost may carry to your company as yours: stop, pause or
// resume a ghost's run, put a ticket first, tell the lead something (docs/reference.md, "Your own word, by your ghost").
//
// A text the model read (a page, a mail, a ticket, a file, a command of a repository, a job's answer) can never be the
// start of one, whatever it talks the model into:
//   1. ghost's screen notes an order as you press Enter on it in OpenCode's prompt (adapters/opencode/tui.jsx), and only
//      a message that is an order as a whole (orderIn). A command's text, an MCP prompt, `ghost run`, `ghost serve`, the
//      phone and other programs' messages are never pressed there, so there is no note for them.
//      The order itself has to be typed there, key by key (createKeys): "stop", "start", "tell the lead". What follows it
//      may be pasted, for then your own words ask for it; a message pasted whole, or taken from the prompt's history,
//      is not yours to ghost.
//   2. The session's own message has to arrive with exactly those words, within NOTED_MS, by nobody ghost knows as
//      another sender (createSaid.heard). The note is used up then.
//   3. The Lead's call has to ask for exactly that: the same act, the same GS or ticket number, your company
//      (createSaid.take). Each message carries one act once. The words sent along are yours, letter for letter, never
//      the model's (adapters/opencode/lib/ownerproof.js).
//
// What this is not: a wall against a program that runs as you on this computer (it could type, too, or read the key).

import fs from "node:fs"
import path from "node:path"

// The variable that says where ghost's screen notes an order; empty in every other ghost, and in one started inside another.
export const TYPED = "GHOST_TYPED"
export const NOTED_MS = 60_000
export const SAID_MS = 10 * 60_000
const ORDER_MAX = 300
const WORDS_MAX = 1000

const COMPANY = "[a-z0-9][a-z0-9-]{0,62}"
const POLITE = "(?:(?:ok|okay|hey|hi|yes|yeah|please|now|ghost|vector)[,!.]?\\s+)*(?:(?:can|could|would|will)\\s+you\\s+(?:please\\s+)?)?"
const TAIL = "(?:\\s+(?:please|now|for\\s+now|right\\s+now))*\\s*[.!?]*"
const WHERE = `(?:\\s+(?:at|in|for)\\s+(?!now\\b)(${COMPANY}))?`
const WHY = "(?:[\\s,.;:–—-]+(?:because|since|reason:)\\s+\\S.*)?"
const RUN = new RegExp(`^${POLITE}(stop|pause|resume)\\s+(?:(?:the\\s+)?(?:run|session)\\s+)?GS-0*([1-9][0-9]{0,8})${WHERE}${TAIL}${WHY}$`, "i")
const FIRST = new RegExp(`^${POLITE}(?:start|do|take|put|run)\\s+(?!GS-)([A-Z][A-Z0-9]{0,11}-[1-9][0-9]{0,8})(?:\\s+(?:first|next))?${WHERE}${TAIL}${WHY}$`, "i")
const SAY = new RegExp(`^${POLITE}(?:tell|ask|message)\\s+(?:the\\s+)?(?:(${COMPANY})(?:'s)?\\s+)?lead(?:\\s*[:,]\\s*|\\s+(?:(?:that|to)\\s+)?)(\\S.*)$`, "i")

// The one order a message is, as a whole: { act, target, word, company (when it names one), text, words }, or null. A
// message of several lines is none, nor one with anything before, between or after that is not of the order itself.
export function orderIn(message) {
  const text = String(message ?? "").trim()
  if (!text || text.length > WORDS_MAX || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(text)) return null
  if (text.length <= ORDER_MAX) {
    const run = RUN.exec(text)
    if (run) return { act: "order", target: `GS-${Number(run[2])}`, word: run[1].toLowerCase(), company: run[3]?.toLowerCase() ?? null, text }
    const first = FIRST.exec(text)
    if (first) return { act: "first", target: first[1].toUpperCase(), word: "this-first", company: first[2]?.toLowerCase() ?? null, text }
  }
  const say = SAY.exec(text)
  return say ? { act: "say", target: "lead", word: "say", company: say[1]?.toLowerCase() ?? null, text, words: say[2] } : null
}

// The part of an order that must be typed, as letters and digits: from the message's start to the end of its verb.
const VERBS = { order: "stop|pause|resume", first: "start|do|take|put|run", say: "(?:tell|ask|message)\\s.*?\\blead" }
const letters = (text) => String(text ?? "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "")
const headOf = (order) => letters(new RegExp(`^${POLITE}(?:${VERBS[order.act]})\\b`, "i").exec(order.text)?.[0])

// The keys pressed in the prompt since it was last sent or emptied: what was typed there, never what was pasted, taken
// from the history or completed. pressed(key) for each key of the terminal's; typed(message): the message's order was.
// A terminal that doesn't mark a paste sends it as keys, all at once. So up to the key behind the order's word no three
// may come at once; keys that waited for a busy screen do too, and then the order isn't taken as yours.
const STAYS = new Set(["left", "right", "home", "end", "delete", "shift", "leftshift", "rightshift", "capslock"])
const AT_ONCE_MS = 8
export function createKeys({ now = () => performance.now() } = {}) {
  let keys = []
  return {
    pressed(key) {
      const name = key?.name === "space" ? " " : String(key?.name ?? "")
      if (STAYS.has(name) && !key.ctrl && !key.meta && !key.option) return
      if (key?.ctrl || key?.meta || key?.option || key?.super) keys = []
      else if (name === "backspace") keys.pop()
      else if ([...name].length === 1) keys.push({ name, at: now() })
      else keys = []
    },
    typed(message) {
      const order = orderIn(message)
      const head = order && headOf(order)
      if (!head) return false
      let last = 0
      for (let seen = ""; last < keys.length && seen.length < head.length; last++) {
        seen += letters(keys[last].name)
        if (!head.startsWith(seen) || (last === keys.length - 1 && seen !== head)) return false
      }
      if (!last) return false
      const atOnce = keys.slice(1, last + 1).map((key, n) => key.at - keys[n].at < AT_ONCE_MS)
      return !atOnce.some((quick, n) => quick && atOnce[n - 1])
    },
    sent: () => (keys = []),
  }
}

// ghost's screen: the note of an order you pressed Enter on, the newest only. Anything else you type is never written.
export function noteTyped(file, { text, session = null, now = Date.now }) {
  if (!file || !orderIn(text)) return false
  const temp = `${file}.${process.pid}.tmp`
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  fs.rmSync(temp, { force: true })
  fs.writeFileSync(temp, JSON.stringify({ v: 1, text: String(text).trim(), session, at: now() }), { mode: 0o600, flag: "wx" })
  fs.renameSync(temp, file)
  return true
}

// Whether the Lead passes on what the person said and nothing of its own: the same letters and digits.
const sameWords = (words, order) => [order.words, order.text, /\blead\W+(.*)$/is.exec(order.text)?.[1]].some((own) => own && letters(own) === letters(words))

// Whether OpenCode made this message itself, for one of its automations: a prompt it sent, or the turn a script of one runs
// under. It says so in the id. Never the person's: whoever set the automation up, nobody typed this when it came.
export const byAutomation = (id) => /^msg_aut_/.test(String(id ?? ""))

// The program whose message a session works on, by that program's own word (the control socket's `by`), or null: the
// person's, typed here or on their phone. Read from the session's log (oldest event first), so a ghost that just started,
// and a second one on the same session, know it too.
//   A program's message counts from the moment it came. The person's counts once the model has it (`message.taken`):
//   until then the model works on the one before. ghost's own words (a job is back, the loop guard) change nothing.
//   A log written before ghost noted that has no `inbox` in its messages: each counts at once.
export function programAtWork(events) {
  return messageAtWork(events)?.by ?? null
}

// The same with what the program said it is (the control socket's `sender`): { by, sender }, or null for the person's.
export function messageAtWork(events) {
  const waiting = new Map() // inbox id -> { by, sender, place }, for each message the model has not been given yet
  let works = { by: null, place: -1 }
  for (const [place, { type, actor, data }] of events.entries()) {
    if (type === "message.user" && actor !== "ghost") {
      const message = { by: data?.by ?? (byAutomation(data?.inbox) ? "Automation" : null), sender: data?.sender ?? "script", place }
      if (data?.inbox) waiting.set(data.inbox, message)
      else works = message
    } else if (type === "message.taken" && waiting.has(data?.inbox)) {
      if (data.read) works = waiting.get(data.inbox)
      waiting.delete(data.inbox)
    }
  }
  // The inbox gives messages out in order: one that came before the message at work and was never given out is lost.
  const next = [...waiting.values()].find((message) => message.by && message.place > works.place)
  const { by, sender } = next ?? works
  return by ? { by, sender } : null
}

// ghost's side in the session: `file()` is where the screen notes (null: nothing was typed here, so nothing is yours).
// `events(session)`: the session's log.
export function createSaid({ file, events = () => [], now = Date.now }) {
  const said = new Map() // session -> { order, at }
  return {
    // Each message a session gets, whoever sent it. The one before it is over: one message, one act.
    heard({ session, text, actor }) {
      said.delete(session)
      const order = actor === "person" ? orderIn(text) : null
      const where = order ? file() : null
      if (!where) return
      try {
        const note = JSON.parse(fs.readFileSync(where, "utf8"))
        const fresh = now() - note.at >= 0 && now() - note.at <= NOTED_MS
        if (!fresh || note.text !== order.text || (note.session !== null && note.session !== session)) return
        fs.rmSync(where)
        said.set(session, { order, at: now() })
      } catch {}
    },
    program: (session) => messageAtWork(events(session)),
    // The order the person gave in this session, if it is this one and `use` does it (returns something): then it is used up.
    take({ session, act, word, target, company, own, words }, use) {
      const kept = said.get(session)
      if (!kept || now() - kept.at > SAID_MS) return null
      const { order } = kept
      if (order.words !== undefined && !sameWords(words, order)) return null
      if (order.act !== act || order.word !== word || order.target !== target || !company || company !== (order.company ?? own)) return null
      const done = use(order)
      if (done) said.delete(session)
      return done
    },
  }
}
