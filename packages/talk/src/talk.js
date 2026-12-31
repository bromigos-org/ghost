// One session's side of the talk: who it can reach, sending, waiting for an answer, starting and stopping. Used by
// `ghost mcp serve` for Claude Code, Codex and other tools (serve.js) and by ghost's own sessions (adapters/opencode).
//
// Who a message is from is decided here, never by the model that writes it. A message goes as `sender: "session"` (one from
// the company's lab as what the store says its sender is, lab.js), so
// nothing it says counts as the person's (docs/control-socket.md "A program's message"), and there is no way here to answer
// a permission request or a question.

import path from "node:path"
import { request, sessionInfo } from "../../control/src/index.js"
import { PERSONAL } from "../../transfer/src/mirror.js"
import { doors, handToTool } from "./doors.js"
import { followAnswer } from "./follow.js"
import { companyBy, describe, folderThere, partsOf, people, pick, reachBy, toolName } from "./people.js"
import { messagesDir, messageStore } from "./store.js"
import { about, cleanText, forGhost, MAX_TEXT, workIn, workRef } from "./words.js"

// Two sessions that answer each other without end cost both their plans: past this many in an hour, one way, they stop.
export const HOURLY = 30
const NO_GHOST = new Set(["ENOENT", "ECONNREFUSED"])

export function createTalk({ stateDir, paths, config = {}, env = process.env, codex, now = Date.now }) {
  const eventsDir = path.join(stateDir, "sessions")
  const store = messageStore(messagesDir(stateDir), { now })
  const companyOf = companyBy(config, env)
  const reaches = reachBy(companyOf, env.HOME)
  // What the company's store is told of a message beside its words (thread.js). A private folder's says no company.
  const belongs = (folder, work) => {
    const company = companyOf(folder)
    return { ...(company && company !== PERSONAL ? { company } : {}), ...(work ? { work } : {}) }
  }
  // The ticket a session was handed over to.
  const handed = (address) => workRef(sessionInfo(eventsDir, address)?.handoff?.ref)

  const control = async (method, params) => {
    if (!paths) return { ok: false, away: true }
    try {
      return await request(paths.control, method, params, { timeout: 60_000 })
    } catch (error) {
      if (NO_GHOST.has(error.code)) return { ok: false, away: true }
      throw error
    }
  }

  const all = async (me) => people({ eventsDir, folder: me.folder, reaches, open: await doors(paths) })

  // Hands a message over, once, whoever tries: { state, why?, via? }.
  async function deliver(id) {
    const release = store.claim(id)
    if (!release) return { state: store.read(id)?.state ?? "failed" }
    try {
      const message = store.read(id)
      if (message?.state !== "kept") return { state: message?.state ?? "failed", why: message?.why }
      let result
      if (partsOf(message.to).tool === "ghost") {
        const answer = await control("steer", { session: message.to, kind: "message", id, text: forGhost(message), by: message.from.name, sender: message.from.kind ?? "session" })
        // `not_found`: no ghost that runs now has it.
        result = answer.ok ? { state: "handed" } : answer.away || answer.error?.code === "not_found" ? { state: "kept" } : { state: "failed", why: answer.error?.message }
      } else result = await handToTool({ message, paths, env, codex })
      if (result.state !== "kept") store.update(id, result)
      // Handed in after all, though whoever does that answered too late.
      else if (store.read(id)?.state === "handed") return { state: "handed", via: store.read(id).via }
      return result
    } finally {
      release()
    }
  }

  return {
    store,
    eventsDir,
    all,
    deliver,
    describe: (one, me) => describe(eventsDir, one, { me: me.address, now: now() }),

    // The session `wanted` names, among those `me` can reach: { one } or { error }.
    async find(me, wanted) {
      return pick(await all(me), wanted, me.address)
    },

    // work: the ticket or pull request it is about, when the sender names one. -> { message, one, state, why } or { error }
    async send(me, { to, text, answers = null, work = null }) {
      const clean = cleanText(text)
      if (!clean) return { error: "There is no text to send." }
      if (clean.length > MAX_TEXT) return { error: `That is more than ${MAX_TEXT} characters. Write it to a file in the folder you share and send its path.` }
      const { one, error } = await this.find(me, to)
      if (error) return { error }
      if (one.address === me.address) return { error: "That is this session itself." }
      const asked = answers ? store.read(answers) : null
      if (answers && !(asked && asked.to === me.address && asked.from.address === one.address)) return { error: `${answers} is not a message from ${one.address} to this session.` }
      if (work && !workRef(work)) return { error: `"${work}" is no ticket (ACME-12) and no pull request (owner/repo#12).` }
      const concerns = workRef(work) ?? asked?.work ?? workIn(clean) ?? (me.address && handed(me.address)) ?? handed(one.address)
      const lately = store.list().filter((message) => message.to === one.address && message.from.address === me.address && message.from.name === me.name && now() - Date.parse(message.at) < 3_600_000)
      if (lately.length >= HOURLY) return { error: `${HOURLY} messages went from here to that session within an hour. Nothing was sent: tell the person, in case the two are only answering each other.` }
      const message = store.add({ from: { address: me.address ?? null, name: me.name, tool: me.tool }, to: one.address, toName: one.name, text: clean, after: one.seq, ...belongs(me.folder, concerns), ...(answers ? { answers, about: about(asked.text) } : {}) })
      return { message, one, ...(await deliver(message.id)) }
    },

    // The answer to a message, when it has come: waits until `signal` ends it. onStage: see follow.js.
    async answer(message, { signal, onStage, graceMs } = {}) {
      const kept = store.read(message.id)?.answer
      if (kept) return kept
      const answer = await followAnswer(eventsDir, message, { signal, onStage, graceMs })
      if (answer.gone) return signal?.aborted ? null : answer
      store.update(message.id, { answer })
      return answer
    },

    // A session of its own for a piece of work, in ASK mode: a program can't give the leave that AUTO is.
    async start(me, { folder, job = "lead", text, title }) {
      const clean = cleanText(text)
      if (!clean) return { error: "There is no text: say what the session is to do." }
      const where = path.resolve(me.folder, folder ?? ".")
      if (!folderThere(where)) return { error: `There is no folder ${where}.` }
      if (!reaches(me.folder, where)) return { error: `${where} is not a folder of this session's company, so nothing was started.` }
      const answer = await control("session.start", { folder: where, job, mode: "ask", text: forGhost({ text: clean }), ...(title ? { title: cleanText(title).slice(0, 80) } : {}), by: me.name, sender: "session" })
      if (answer.away) return { error: "No ghost is running here. The person can open one with `ghost`, or leave one running with `ghost serve`." }
      if (!answer.ok) return { error: answer.error?.message ?? "ghost did not start it." }
      const message = store.add({ from: { address: me.address ?? null, name: me.name, tool: me.tool }, to: answer.result.session, text: clean, after: 0, started: true, state: "handed", ...belongs(me.folder, workIn(clean)) })
      return { message, session: answer.result.session, model: answer.result.model }
    },

    // Ends the turn of a helper, or of a session a program started. The person's own is theirs to stop.
    async stop(me, wanted) {
      const { one, error } = await this.find(me, wanted)
      if (error) return { error }
      if (one.tool !== "ghost") return { error: `ghost can't stop a ${toolName(one.address)} session.` }
      if (!one.parent && !store.list().some((message) => message.started && message.to === one.address)) return { error: `${one.address} is the person's own session. Only a helper, or a session started from here, can be stopped.` }
      const answer = await control("steer", { session: one.address, kind: "stop" })
      return answer.ok ? { one } : { error: answer.away || answer.error?.code === "not_found" ? "It isn't running." : answer.error?.message }
    },

    // Messages kept for sessions `wants` takes, handed over now that they are there: how many.
    // Not those of the lab: lab.js hands them in, each in its own time.
    async deliverKept(wants) {
      let count = 0
      for (const message of store.list()) if (message.state === "kept" && !message.lab && wants(message.to, message) && (await deliver(message.id)).state === "handed") count++
      return count
    },
  }
}
