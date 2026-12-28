// The `message_session` tool: a ghost session writes to another session on this computer, Claude Code's and Codex's among
// them (packages/talk, docs/messages.md). And the messages kept for ghost's sessions while no ghost ran.

import path from "node:path"
import { controlPaths } from "../../../packages/control/src/index.js"
import { createTalk, current, nameOf } from "../../../packages/talk/src/index.js"
import { waitsInRun } from "./runwait.js"

export const TALK_TOOL = "message_session"

export const TALK_DESCRIPTION = [
  "Write to another coding session on this computer that belongs to the same company: ghost's, Claude Code's or Codex's. `list` shows them;",
  "`send` delivers `text` under this session's name, never as the person's. Leave `to` out to write to the session that wrote to you last.",
  "What it answers wakes you later as a message: don't wait or check. Its session sees nothing of this one, so say all it needs. A session that isn't open",
  "gets it at its next start. Don't use it to answer a message you were just sent: what you say in your turn goes back by itself.",
].join(" ")

export const TALK_INPUT = {
  type: "object",
  properties: {
    action: { type: "string", enum: ["send", "list"], description: "default send" },
    to: { type: "string", description: "send: the session's id, or a part of its name that fits only one (default: the one that wrote to you last)" },
    text: { type: "string", description: "send: the message" },
  },
  additionalProperties: false,
}

export function createTalkTool({ options, ctx, controlEnv = options.controlEnv ?? process.env, codex }) {
  if (!options.events) return null
  const talk = createTalk({ stateDir: path.dirname(options.events), paths: controlPaths(controlEnv), config: { company: options.company ?? null, companyFolders: options.companyFolders ?? {} }, codex })

  return {
    async execute({ action = "send", to, text }, { sessionID }) {
      const info = await ctx().session.get({ sessionID }).catch(() => null)
      const session = info?.data ?? info
      const folder = session?.location?.directory
      if (!folder) throw new Error("This session has no folder, so ghost can't tell which sessions are its company's.")
      if (session.parentID) throw new Error("Only the session the person talks to writes to other sessions. Put it in your answer instead.")
      const me = { address: sessionID, tool: "ghost", folder, name: nameOf({ tool: "ghost", job: "lead", title: session.title }) }
      if (action === "list") {
        const shown = current(await talk.all(me)).slice(0, 40)
        return shown.map((one) => talk.describe(one, me)).join("\n")
      }
      const wrote = to ? null : talk.store.list().findLast((message) => message.to === sessionID && message.from.address)
      if (!to && !wrote) throw new Error("No session has written to this one. Say which one in `to`; `list` shows them.")
      const sent = await talk.send(me, { to: to ?? wrote.from.address, text })
      if (sent.error) throw new Error(sent.error)
      const where = `${sent.one.address} (${sent.one.name})`
      if (sent.state === "failed") throw new Error(`Message ${sent.message.id} to ${where} was not delivered: ${sent.why}`)
      return `Message ${sent.message.id} to ${where}: ${sent.state === "kept" ? "that session isn't open now; the message is kept and handed over at its next start" : sent.read ? "it has read it" : "delivered"}. What it answers wakes you as a message.`
    },

    // A ghost that stays open hands ghost's sessions what waited for them; `ghost run` ends with its own work, so it doesn't.
    deliverKept: async () => (waitsInRun() ? 0 : talk.deliverKept((to) => !to.startsWith("mirror_"))),
  }
}
