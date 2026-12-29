// The messages between the sessions on this computer, kept in the company's session store too, so BRODEC shows them as a
// thread: who wrote, to whom, when, the words, what it answers and the work it belongs to. Nothing else of a session goes
// up. Off until ghost.json's "account" says "localMessages": true, and from then on only: older messages stay here.
//
//   POST /v1/t/<company>/own/messages   { schema, key, from: { anchor }, to: { anchor }, kind, text, at, reply_to, work }
//
// The store only writes it down: the message was handed over here already, so nothing is delivered by it. The same key is the
// same message, sent again or not.

import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { checkedAnchor } from "../../account/src/sync.js"
import { CLAUDE, CODEX, partsOf } from "./people.js"
import { cleanText } from "./words.js"
import { createWire, LabError, storePath } from "./wire.js"

const SCHEME = { [CLAUDE]: "claude", [CODEX]: "codex" }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

// A session as the store names it, or null for one it can't.
export function anchorAt(address, machine) {
  const { tool, id } = partsOf(address)
  if (tool === "ghost") return checkedAnchor(id, machine)
  return SCHEME[tool] && UUID.test(id) && checkedAnchor(id, machine) ? `${SCHEME[tool]}:${machine}/${id}` : null
}

const keyOf = (...parts) => crypto.createHash("sha256").update(["ghost.thread.v1", ...parts].join("|")).digest("hex").slice(0, 32)

// talk: createTalk's. active(): only the ghost that holds the control socket sends, the messages of Claude Code and Codex too.
export function createThread({ stateDir, account, token, machine, talk, active = () => true, fetchImpl = fetch, onError = () => {}, now = Date.now, everyMs = 5000, retry = [30_000, 3_600_000] }) {
  const on = account.localMessages === true
  const file = path.join(stateDir, "thread.json")
  let stopped = new AbortController()
  const api = createWire({ base: account.store, token, fetchImpl, signal: () => stopped.signal })

  // { schema, store, since, sent: { message's id: { id, answer } } }: the store's ids, or "refused <status>".
  const read = () => {
    try {
      const said = JSON.parse(fs.readFileSync(file, "utf8"))
      if (said?.schema === 1 && said.store === account.store) return said
    } catch {}
    return null
  }
  const write = (kept) => {
    fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 })
    fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(kept)}\n`, { mode: 0o600 })
    fs.renameSync(`${file}.tmp`, file)
  }

  let last = null
  function problem(error) {
    if (stopped.signal.aborted || error.message === last) return
    last = error.message
    onError(error)
  }

  // One message, once: the store's id for it. One it won't have is let go, and the others go on.
  async function put(company, one) {
    try {
      const { body } = await api("POST", storePath(company, "own/messages"), { schema: 1, ...one })
      return body.message_id ?? "kept"
    } catch (error) {
      if (![400, 403, 409, 413, 422].includes(error.status)) throw error
      problem(error)
      return `refused ${error.status}`
    }
  }
  const idOf = (said) => (said?.startsWith("msg_") ? said : null)

  // What is not up yet, the oldest first. -> whether it got to the end
  async function pass() {
    const kept = read() ?? { schema: 1, store: account.store, since: new Date(now()).toISOString(), sent: {} }
    const all = talk.store.list()
    const known = new Map(all.map((message) => [message.id, message]))
    kept.sent = Object.fromEntries(Object.entries(kept.sent).filter(([id]) => known.has(id)))
    write(kept)
    for (const message of all) {
      if (stopped.signal.aborted || !active()) return false
      const { id, company } = message
      if (message.lab || message.state !== "handed" || !company || message.at < kept.since) continue
      const question = known.get(message.answers)
      // An answer that came late lies here twice: beside its question, and as the message that took it to the one who asked.
      if (question?.answer && question.to === message.from.address) continue
      const [from, to] = [message.from.address, message.to].map((address) => address && anchorAt(address, machine()))
      if (!from || !to) continue
      const entry = (kept.sent[id] ??= {})
      const work = message.work ?? null
      if (!entry.id) {
        entry.id = await put(company, { key: keyOf(id), from: { anchor: from }, to: { anchor: to }, kind: message.answers ? "note" : "ask", text: message.text, at: message.at, reply_to: idOf(kept.sent[message.answers]?.id), work })
        write(kept)
      }
      const words = message.answer?.text && cleanText(message.answer.text)
      if (words && !entry.answer) {
        entry.answer = await put(company, { key: keyOf(id, "answer"), from: { anchor: to }, to: { anchor: from }, kind: "note", text: words, at: message.answer.at ?? message.at, reply_to: idOf(entry.id), work })
        write(kept)
      }
    }
    return true
  }

  const pause = (ms) =>
    stopped.signal.aborted ? null : new Promise((resolve) => {
      const timer = setTimeout(resolve, ms)
      timer.unref?.()
      stopped.signal.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true })
    })
  const changed = () => fs.statSync(talk.store.dir, { throwIfNoEntry: false })?.mtimeMs ?? 0

  return {
    on,
    pass,
    // Every message is written into one folder, whichever program writes it: that folder says when there is something new.
    async watch() {
      if (stopped.signal.aborted) stopped = new AbortController()
      const { signal } = stopped
      if (!on) return fs.rmSync(file, { force: true }) // turned on again, it starts with what is said from then on
      let seen = null
      let tries = 0
      while (!signal.aborted) {
        const at = changed()
        let wait = everyMs
        if (at !== seen && active()) {
          let whole = false
          try {
            // Not signed in: `ghost login` turns it on, and nothing is said until then.
            whole = Boolean(await token()) && (await pass())
          } catch (error) {
            problem([404, 405].includes(error.status) ? new LabError("your company's session store does not keep the messages between your sessions yet; they go up once it does") : error)
          }
          if (whole) (seen = at), (tries = 0), (last = null)
          else wait = Math.min(retry[1], retry[0] * 2 ** Math.min(tries++, 10))
        }
        await pause(wait)
      }
    },
    stop: () => stopped.abort(),
  }
}
