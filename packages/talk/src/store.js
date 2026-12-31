// Every message, one file each, in ghost's state folder ($XDG_STATE_HOME/ghost-shift/messages, this user only). A message
// is written down before anything is tried with it, so one that can't be handed over now is still there: `state` is
//   kept     nobody is there to take it; it is handed over at that session's next start
//   handed   the other tool has it (ghost's inbox, Claude Code's inbox, Codex's queue)
//   failed   it can't be handed over, and `why`
// A message to a ghost session gets its `answer` written beside it, and `given` once its sender has read that.

import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { privateDir } from "../../control/src/index.js"

const ID = /^m_[0-9a-f]{12}$/
const KEEP_DAYS = 30
const DAY = 24 * 60 * 60 * 1000

export const messagesDir = (stateDir) => path.join(stateDir, "messages")

export function messageStore(dir, { now = Date.now } = {}) {
  const file = (id) => path.join(dir, `${id}.json`)
  const read = (id) => {
    if (!ID.test(String(id))) return null
    try {
      return JSON.parse(fs.readFileSync(file(id), "utf8"))
    } catch {
      return null
    }
  }
  const write = (message) => {
    privateDir(dir)
    const temp = path.join(dir, `.${message.id}.${process.pid}.${crypto.randomUUID().slice(0, 8)}`)
    fs.writeFileSync(temp, `${JSON.stringify(message)}\n`, { mode: 0o600 })
    fs.renameSync(temp, file(message.id))
    return message
  }
  const list = () => {
    let names = []
    try {
      names = fs.readdirSync(dir)
    } catch {}
    return names
      .filter((name) => ID.test(name.slice(0, -5)) && name.endsWith(".json"))
      .map((name) => read(name.slice(0, -5)))
      .filter(Boolean)
      .sort((a, b) => a.at.localeCompare(b.at))
  }
  return {
    dir,
    read,
    list,
    add(message) {
      // Old ones go when a new one comes; one still waiting stays.
      const all = list()
      for (const old of all) if (old.state !== "kept" && now() - Date.parse(old.at) > KEEP_DAYS * DAY) fs.rmSync(file(old.id), { force: true })
      // No two at the same millisecond: they are read in the order of their times, and an answer comes after its question.
      const taken = new Set(all.map((one) => one.at))
      let at = now()
      while (taken.has(new Date(at).toISOString())) at += 1
      // noted: by a ghost that writes down where in a transcript a message went in, and "handed" as soon as it did. One without it may have been
      // left as kept by an older ghost although its session has it (serve.js).
      return write({ id: `m_${crypto.randomBytes(6).toString("hex")}`, at: new Date(at).toISOString(), state: "kept", noted: true, ...message })
    },
    update: (id, change) => {
      const message = read(id)
      return message ? write({ ...message, ...change }) : null
    },
    // One process hands a message over at a time: the claim is a file that only one can make. A claim a process left
    // behind when it ended counts for a minute.
    claim(id) {
      const claim = path.join(dir, `.${id}.claim`)
      try {
        if (now() - fs.statSync(claim).mtimeMs > 60_000) fs.rmSync(claim, { force: true })
      } catch {}
      try {
        fs.closeSync(fs.openSync(claim, "wx", 0o600))
      } catch {
        return null
      }
      return () => fs.rmSync(claim, { force: true })
    },
    waitingFor: (address) => list().filter((message) => message.state === "kept" && message.to === address),
  }
}
