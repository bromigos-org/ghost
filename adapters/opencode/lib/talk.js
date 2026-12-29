// The `message_session` tool: a ghost session writes to another session on this computer, Claude Code's and Codex's among
// them, and to the work of its company's ghosts in the lab (packages/talk, docs/messages.md). And the messages kept for ghost's sessions while no ghost ran.

import path from "node:path"
import { controlPaths } from "../../../packages/control/src/index.js"
import { createLab, createTalk, createThread, current, nameOf, SHARED, WORK } from "../../../packages/talk/src/index.js"
import { waitsInRun } from "./runwait.js"

export const TALK_TOOL = "message_session"

export const TALK_DESCRIPTION = [
  "Write to another coding session on this computer that belongs to the same company: ghost's, Claude Code's or Codex's. `list` shows them;",
  "`send` delivers `text` under this session's name, never as the person's. Leave `to` out to write to the session that wrote to you last.",
  "What it answers wakes you later as a message: don't wait or check. Its session sees nothing of this one, so say all it needs. A session that isn't open",
  "gets it at its next start. Don't use it to answer a message you were just sent: what you say in your turn goes back by itself.",
].join(" ")
const LAB_DESCRIPTION = " In the company's lab, `to` takes the work a ghost is on (GS-12, as `list` shows it): the ghost there reads it between its steps or at its next run. Ask only what it alone can know."
const LAB_WORK = /^GS-\d{1,9}$/i

export const TALK_INPUT = {
  type: "object",
  properties: {
    action: { type: "string", enum: ["send", "list"], description: "default send" },
    to: { type: "string", description: "send: the session's id, or a part of its name that fits only one (default: the one that wrote to you last)" },
    text: { type: "string", description: "send: the message" },
    answers: { type: "string", description: "send: the id (msg_…) of the question this answers, when several came at once" },
    work: { type: "string", description: `send: ${WORK[0].toLowerCase()}${WORK.slice(1)}` },
  },
  additionalProperties: false,
}

// How long a session counts as waiting for what another one says to its message: that one need not answer at all.
export const ANSWER_MS = 30 * 60_000

// account: createAccountSync's, with ghost.json's "account"; null without. held(session): whether a message from the lab began
// its turn (lib/labturn.js).
export function createTalkTool({ options, ctx, controlEnv = options.controlEnv ?? process.env, codex, account = null, active, onError, held = async () => false, now = Date.now }) {
  if (!options.events) return null
  const talk = createTalk({ stateDir: path.dirname(options.events), paths: controlPaths(controlEnv), config: { company: options.company ?? null, companyFolders: options.companyFolders ?? {} }, codex })
  const mail = account ? createLab({ stateDir: path.dirname(options.events), account: options.account, token: account.token, machine: account.machine, companyOf: account.companyOf, talk, active, onError }) : null
  const lab = mail?.on ? mail : null
  const thread = account ? createThread({ stateDir: path.dirname(options.events), account: options.account, token: account.token, machine: account.machine, talk, active, onError }) : null
  const asked = new Map() // session -> the messages it sent whose answer would wake it: [{ id, to, at }]

  return {
    lab: mail,
    thread,
    description: `${TALK_DESCRIPTION}${lab ? LAB_DESCRIPTION : ""}${thread?.on ? SHARED : ""}`,
    // Whether an answer to a message of this session is still to come: from a ghost of the lab it asked, or from another
    // tool's session, which alone here writes back by itself. One that isn't open has not even read it.
    wakes(sessionID) {
      const all = talk.store.list()
      const answered = new Set(all.flatMap((message) => message.lab?.notes.map((note) => note.reply_to) ?? []))
      if (all.some((message) => message.sent && !message.sent.over && message.from.address === sessionID && now() - Date.parse(message.at) < ANSWER_MS && !answered.has(message.sent.id))) return true
      const open = (asked.get(sessionID) ?? []).filter(({ at }) => now() - at < ANSWER_MS)
      const left = open.filter(({ id, to, at }) => talk.store.read(id)?.state === "handed" && !all.some((message) => message.to === sessionID && message.from.address === to && Date.parse(message.at) >= at))
      if (left.length) asked.set(sessionID, left)
      else asked.delete(sessionID)
      return left.length > 0
    },

    async execute({ action = "send", to, text, answers, work }, { sessionID }) {
      const info = await ctx().session.get({ sessionID }).catch(() => null)
      const session = info?.data ?? info
      const folder = session?.location?.directory
      if (!folder) throw new Error("This session has no folder, so ghost can't tell which sessions are its company's.")
      if (session.parentID) throw new Error("Only the session the person talks to writes to other sessions. Put it in your answer instead.")
      const me = { address: sessionID, tool: "ghost", folder, name: nameOf({ tool: "ghost", job: "lead", title: session.title }) }
      if (action === "list") {
        const shown = current(await talk.all(me)).slice(0, 40)
        // A lab that doesn't answer leaves this computer's sessions out of nothing.
        const work = lab ? await lab.work(folder).catch((error) => [`(The lab's work can't be listed now: ${error.message})`]) : []
        return [...shown.map((one) => talk.describe(one, me)), ...work].join("\n")
      }
      if (answers) {
        if (!lab) throw new Error("No question has come here from a lab.")
        return `Your answer went to ${await lab.answer(me, { answers, text })}.`
      }
      if (LAB_WORK.test(to ?? "")) {
        if (!lab) throw new Error("This ghost has no lab to write to: ghost.json's \"account\" needs \"messages\": true.")
        const sent = await lab.send(me, { to, text })
        if (sent.answered) return `It had asked this session: your message went to ${sent.answered} as the answer.`
        return `${sent.state === "held" ? "Too many messages went there lately: it is held until an owner lets it through." : (sent.say ?? "Sent. The ghost there reads it before its next step, or at its next run if that starts within a day.")} The answer wakes you as a message; without one you hear that after a day.`
      }
      const wrote = to ? null : talk.store.list().findLast((message) => message.to === sessionID && message.from.address)
      if (!to && !wrote) throw new Error("No session has written to this one. Say which one in `to`; `list` shows them.")
      let target = to ?? wrote.from.address
      // What the lab asks for would run without a yes in another session of the person's: not from here.
      if (await held(sessionID)) {
        const { one, error } = await talk.find(me, target)
        if (error) throw new Error(error)
        if (one.tool !== "ghost" || !(await held(one.address))) throw new Error("A message from your company's lab began this turn, so it can't write to the person's other sessions. Say in your answer what you would ask there.")
        target = one.address
      }
      const sent = await talk.send(me, { to: target, text, work })
      if (sent.error) throw new Error(sent.error)
      if (sent.state === "handed" && sent.one.tool !== "ghost") asked.set(sessionID, [...(asked.get(sessionID) ?? []), { id: sent.message.id, to: sent.one.address, at: Date.parse(sent.message.at) }])
      const where = `${sent.one.address} (${sent.one.name})`
      if (sent.state === "failed") throw new Error(`Message ${sent.message.id} to ${where} was not delivered: ${sent.why}`)
      return `Message ${sent.message.id} to ${where}: ${sent.state === "kept" ? "that session isn't open now; the message is kept and handed over at its next start" : sent.read ? "it has read it" : "delivered"}. What it answers wakes you as a message.`
    },

    // A ghost that stays open hands ghost's sessions what waited for them; `ghost run` ends with its own work, so it doesn't.
    deliverKept: async () => (waitsInRun() ? 0 : talk.deliverKept((to) => !to.startsWith("mirror_"))),
  }
}
