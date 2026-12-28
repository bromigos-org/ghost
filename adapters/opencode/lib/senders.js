// A message that isn't the person's, as OpenCode keeps it: a synthetic message ("the model reads it as input, the user didn't
// type it"). The model reads the text in ghost's mark (packages/session sender.js), the screen shows its description, and
// the metadata, which the model never sees, says who it is from: ghost's screen draws the badge from it (tui.jsx).
import { badgeOf, clock } from "../../../packages/brand/src/senders.js"
import { firstLine, isProgram, isSender, markedText, moreLines } from "../../../packages/session/src/index.js"

export const sendersMessage = (sessionID, text, from, { now = Date.now, before = "" } = {}) => {
  const { symbol, name } = badgeOf(from)
  const more = moreLines(text)
  return {
    sessionID,
    text: `${before ? `${before}\n\n` : ""}${markedText(from, text)}`,
    description: `${symbol} ${name} · ${clock(now())}  ${firstLine(text)}${more ? `  + ${more} line${more === 1 ? "" : "s"}` : ""}`,
    metadata: { ghostShift: { from, said: text } },
    delivery: "steer",
  }
}

// The metadata of what ghost itself writes to a session in the person's place (a task for a job, a job's result, a limit).
export const ownWords = (name = "ghost") => ({ ghostShift: { from: { kind: "ghost", name } } })

const fromIn = (metadata) => {
  const from = metadata?.ghostShift?.from
  return from && isSender(from.kind) && isProgram(from.name) ? { kind: from.kind, name: from.name } : null
}

// ghost up to 0.1.31 put a program's name into the text itself, and into the session's record beside it.
export const OLD_LABEL = /^From .{1,40}, a program on this computer\. The person did not type this\.\n\n/
const saidSo = (by) => `From ${by}, a program on this computer. The person did not type this.\n\n`

// Who wrote a user message on the screen: { from }, the person unless something says otherwise, and `said`, the message
// without the old sentence. `first`: it opens a job's session, where the task is never the person's. `by`: the program the
// session's record names for this message; a text that only looks like such a message stays the person's, whole.
export function wroteIt({ text = "", metadata }, { first = false, by = null } = {}) {
  if (by && text.startsWith(saidSo(by))) return { from: { kind: /^(Claude Code|Codex)\b/.test(by) ? "session" : "script", name: by }, said: text.slice(saidSo(by).length) }
  return { from: fromIn(metadata) ?? (first ? { kind: "ghost", name: "Lead" } : { kind: "person" }) }
}

// The record's names, by message: a message's id is the one it waited in the inbox with.
export const namedIn = (events) => new Map(events.flatMap(({ type, data }) => (type === "message.user" && data?.by && data.inbox ? [[data.inbox, data.by]] : [])))

// { from, said } of such a message's metadata, or null: any other message.
export function sentBy(metadata) {
  const from = fromIn(metadata)
  const said = metadata?.ghostShift?.said
  return from && typeof said === "string" ? { from, said } : null
}
