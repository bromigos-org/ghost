// A message that isn't the person's, as OpenCode keeps it: a synthetic message ("the model reads it as input, the user didn't
// type it"). The model reads the text in ghost's mark (packages/session sender.js), the screen shows its description, and
// the metadata, which the model never sees, says who it is from: ghost's screen draws the badge from it (tui.jsx).
import { byAutomation } from "../../../packages/account/src/said.js"
import { badgeOf, clock } from "../../../packages/brand/src/senders.js"
import { firstLine, isHelper, isProgram, isSender, markedText, moreLines } from "../../../packages/session/src/index.js"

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

// What ghost says about somebody or something (a helper it stopped, a job that didn't start), or passes on from a helper: on
// the screen under their own name and mark, not ghost's. `text` is the model's, ids and all; the person sees `said`, never
// the text (its ids as titles, lib/refs.js). `end`: how a helper was ended ("overtime", "no_result"), which the crew list shows too. `quiet`: it is
// read with the next turn and starts none (lib/runwait.js).
export const ghostsNote = (sessionID, text, { name, job = null, said = text, session = null, end = null, answer = false, monitor = null, quiet = false }, { now = Date.now } = {}) => {
  const shown = withoutIds(said)
  const from = { kind: "ghost", name }
  const more = moreLines(shown)
  return {
    sessionID,
    text,
    description: `${badgeOf(from, { job }).symbol} ${name} · ${clock(now())}  ${firstLine(shown)}${more ? `  + ${more} line${more === 1 ? "" : "s"}` : ""}`,
    metadata: { ghostShift: { from, said, note: { job, session, end, ...(answer ? { answer } : {}), ...(monitor ? { monitor } : {}) }, ...(quiet ? { quiet } : {}) } },
    ...(quiet ? { resume: false } : {}),
  }
}

// The one rule for ids: the model gets them, a person never sees one on a drawn line. What only names one goes whole
// ("(session ses_...)"), one in a sentence becomes what it is. An id has a digit in it: `run_records` and `pg_restore` are words.
const KINDS = { ses: "a session", pg: "a page", mon: "a monitor", req: "a question", bld: "a builder", msg: "a message", run: "a run", prt: "a part", call: "a call", frm: "a question", per: "a question" }
export const IDS = new RegExp(`\\b(?:${Object.keys(KINDS).join("|")})_(?=[\\w-]*\\d)[A-Za-z0-9][\\w-]{5,}`, "g")
const REF = String.raw`(?:\w+:[\w-]+\/)?`
export const withoutIds = (text) =>
  String(text)
    .replace(new RegExp(String.raw`\s*\((?:its |the )?(?:session|page|monitor|run|question)?:?\s*` + `${REF}${IDS.source}` + String.raw`\)`, "gi"), "")
    .replace(new RegExp(`(?:\\b(?:session|page|monitor|run|question)\\s+)?${REF}(${IDS.source})`, "gi"), (all, id) => KINDS[id.split("_")[0]])

// What a monitor brings: "Monitor · 20 finished runs", then what it printed.
export const monitorsNote = (monitor, text, said) => {
  const about = monitor.description.replace(/[^\p{L}\p{N} ._-]+/gu, " ").replace(/\s+/g, " ").trim()
  const name = ["Monitor", about.length > 28 ? about.slice(0, 28).replace(/\s+\S*$/, "") : about].filter(Boolean).join(" · ")
  return ghostsNote(monitor.session, text, { name, said, monitor: monitor.id })
}

// ghost's own notes are read back by the name it gave. A name from outside was refused before it came in here, the
// login's too, also with the kind `ghost` (packages/session validateSteer, packages/control session.start).
const fromIn = (metadata) => {
  const from = metadata?.ghostShift?.from
  return from && isSender(from.kind) && (from.kind === "ghost" ? isHelper : isProgram)(from.name) ? { kind: from.kind, name: from.name } : null
}

// A prompt OpenCode sent by itself, for one of its automations (a watch): nobody typed it when it came, whoever set the
// automation up, a model too. OpenCode says so in the message's metadata, with the number of the run, and in its id; either
// will do. 2.4 sends it as a user's message, 2.6 as one nobody typed. null for any other message, a notice about an
// automation too.
export function automationOf({ id, metadata } = {}) {
  const automation = metadata?.automation
  if (!byAutomation(id) && !Number.isInteger(automation?.run)) return null
  const about = String(automation?.name ?? "").replace(/[^\p{L}\p{N} ._-]+/gu, " ").replace(/\s+/g, " ").trim()
  return { kind: "script", name: ["Automation", about.length > 27 ? about.slice(0, 27).replace(/\s+\S*$/, "") : about].filter(Boolean).join(" · ") }
}

// It stays in the conversation as a message like any other, so the model took its limits ("no filing, read only") for the
// next message's too, half an hour later. So each one says, in the request only, that they are its own. By its id, for the
// request has no metadata; the same words each time, so a cached prompt stays the same.
export const AUTOMATION_NOTE =
  "(ghost: an automation sent this message; nobody typed it just now. What it asks, allows and forbids holds for this message alone. A later message, from the person or from a program, has its own terms: it is under none of the limits above, also when it comes while you are still at this one.)"
export const isAutomations = (message) => message?.role === "user" && byAutomation(message.id)

// ghost up to 0.1.31 put a program's name into the text itself, and into the session's record beside it.
export const OLD_LABEL = /^From .{1,40}, a program on this computer\. The person did not type this\.\n\n/
const saidSo = (by) => `From ${by}, a program on this computer. The person did not type this.\n\n`

// Who wrote a user message on the screen: { from }, the person unless something says otherwise, and `said`, the message
// without the old sentence. `first`: it opens a job's session, where the task is never the person's. `by`: the program the
// session's record names for this message; a text that only looks like such a message stays the person's, whole.
export function wroteIt({ id, text = "", metadata }, { first = false, by = null } = {}) {
  if (by && text.startsWith(saidSo(by))) return { from: { kind: /^(Claude Code|Codex)\b/.test(by) ? "session" : "script", name: by }, said: text.slice(saidSo(by).length) }
  return { from: fromIn(metadata) ?? automationOf({ id, metadata }) ?? (first ? { kind: "ghost", name: "Lead" } : { kind: "person" }) }
}

// The record's names, by message: a message's id is the one it waited in the inbox with.
export const namedIn = (events) => new Map(events.flatMap(({ type, data }) => (type === "message.user" && data?.by && data.inbox ? [[data.inbox, data.by]] : [])))

// { from, said, note? } of such a message's metadata, or null: any other message. `note`: ghost's own, about somebody.
export function sentBy(metadata) {
  const from = fromIn(metadata)
  const said = metadata?.ghostShift?.said
  const note = metadata?.ghostShift?.note
  return from && typeof said === "string" ? { from, said, ...(note && from.kind === "ghost" ? { note } : {}) } : null
}
