// The trail: from the person's sentence to what came of it, one path under the answer that started the work. Every stop is a
// recorded link (the message the tool was called in, the call a helper was started by, the ticket's own session in the
// company's store); where a link is missing the path stops, and what isn't known yet is a hollow end, never a guess.
// Pure: tui.jsx draws it.
import { STEPS } from "../../../packages/company/src/index.js"
import { getJob } from "../../../packages/jobs/src/index.js"
import { sentBy, wroteIt } from "./senders.js"

const AT = Object.fromEntries(STEPS.map((step, index) => [step.key, index]))
const opens = (message) => message?.type === "user" || message?.type === "synthetic"

// Who asked for what was done in a message: { who, session, message, at }, `who` null for the person, else the program's or
// member's name; null when no recorded link leads to somebody. `sessions`: Map id -> { messages, parentID, call }, `call`
// the tool call a helper was started by.
export function askOf(sessions, id, messageID, seen = new Set()) {
  const { messages = [], parentID = null } = sessions.get(id) ?? {}
  const at = messages.findIndex((message) => message.id === messageID)
  if (at < 0 || seen.has(`${id} ${messageID}`)) return null
  seen.add(`${id} ${messageID}`)
  // What opened the turn: everything said right before the answer began, the person's word first.
  let end = at
  while (end >= 0 && !opens(messages[end])) end--
  const openers = []
  while (end >= 0 && messages[end].type !== "assistant") {
    if (opens(messages[end])) openers.push(messages[end])
    end--
  }
  const first = parentID ? messages.find(opens) : null
  const found = (message, who) => ({ who, session: id, message: message.id, at: message.time?.created ?? null })
  for (const message of openers) if (message.type === "user" && message !== first && wroteIt(message).from.kind === "person") return found(message, null)
  for (const message of openers) {
    const sent = message.type === "synthetic" ? sentBy(message.metadata) : null
    if (sent && ["session", "script", "member"].includes(sent.from.kind)) return found(message, sent.from.name)
    // A helper's brief leads to who started it, its result too.
    const helper = message === first ? id : sent?.note?.session ?? (message.metadata?.source === "subagent" ? message.metadata.childID : null)
    const up = helper && startOf(sessions, helper)
    const asked = up && askOf(sessions, up.session, up.message, seen)
    if (asked) return asked
  }
  return null
}

// The message a helper was started in, by the call its session keeps.
function startOf(sessions, helper) {
  const { parentID, call } = sessions.get(helper) ?? {}
  const message = call && sessions.get(parentID)?.messages.find((one) => one.type === "assistant" && (one.content ?? []).some((part) => part.type === "tool" && (part.id === call || part.callID === call)))
  return message ? { session: parentID, message: message.id } : null
}

// The answer a thing stands under in the session on the screen: the one that ended the turn it was started in, by the Lead
// or by a helper the Lead started then. Null while that turn goes on.
function answerOf(sessions, root, id, messageID) {
  for (let up = 0; id !== root && up < 4; up++) {
    const start = startOf(sessions, id)
    if (!start) return null
    ;({ session: id, message: messageID } = start)
  }
  const messages = sessions.get(root)?.messages ?? []
  const at = messages.findIndex((message) => message.id === messageID)
  if (id !== root || at < 0) return null
  return messages.slice(at).find((message) => message.type === "assistant" && (message.error || (message.finish && !["tool-calls", "unknown"].includes(message.finish))))?.id ?? null
}

// [{ under, ask, items }]: the work this session started, by the answer it stands under. `items`: the work feed's.
export function trailsOf(sessions, root, items) {
  const trails = new Map()
  for (const item of items) {
    const session = [...sessions].find(([, { messages }]) => messages.some((message) => message.id === item.message))?.[0]
    const under = session && answerOf(sessions, root, session, item.message)
    if (!under) continue
    if (!trails.has(under)) trails.set(under, { under, ask: askOf(sessions, session, item.message), items: [] })
    trails.get(under).items.push(item)
  }
  return [...trails.values()]
}

const capital = (word) => word.charAt(0).toUpperCase() + word.slice(1)
const builderOf = (item) => (item.kind === "builder" ? "A builder" : getJob(String(item.ghost ?? "").replaceAll("_", "-"))?.character ?? null)

// The stops of one thing, each step by the word Work I started has for it: [{ key, state: "done" | "now" | "part" (some of several) | "open", label, at, note, bad, wait, open }], `open` what a click
// goes to; `short` a label for a narrow window. `known`: whether the store said where it stands.
export function stopsOf(item, ask = null, { known = true } = {}) {
  const status = known ? item.status : null
  const step = status ? AT[status.step] : -1
  const stop = (key, state, label, more = {}) => ({ key, state, label, at: null, note: null, bad: false, wait: false, open: null, ...more })
  const pr = item.times?.prs?.[item.pr]
  const session = item.open?.route ? { route: item.open.route } : null
  const change = item.pr && item.open?.url ? { url: item.open.url } : null
  const stops = []
  if (ask) stops.push(stop("asked", "done", `${ask.who ?? "You"} asked`, { at: ask.at, open: { ask } }))
  if (item.kind !== "pr") stops.push(stop("filed", "done", item.kind === "builder" && !item.filed ? "Builder started" : "Filed", { at: item.at, open: session }))
  const who = builderOf(item)
  const now = (key, label, note = null) => stop(key, "now", label, { note, bad: Boolean(status.blocked), wait: Boolean(status.waiting), open: key === "built" ? session : change ?? session })
  if (item.kind === "pr") stops.push(stop("built", "done", "Change opened", { short: "Opened", at: item.at, open: change }))
  else if (step >= AT.pr) stops.push(stop("built", "done", who ? `${who} built it` : "Built", { at: pr?.opened ?? null, open: change }))
  else if (step >= AT.started) stops.push({ ...now("built", who ? `${who} ${status.step === "writing" ? "is writing" : "started"}` : capital(status.label)), at: item.times?.started ?? null })
  else stops.push(status?.blocked ? now("built", "Not started") : stop("built", "open", "Built", { note: status ? "not picked up yet" : null }))
  // Between the change and the lab, the step it stands at has the stop's place.
  if (step === AT.live || (step === AT.pinned && item.flow === "check")) stops.push(stop("lab", "done", capital(status.label === "live" ? "lab started" : status.label), { at: item.times?.lab ?? null, open: session }))
  else if (step >= AT.pr) {
    const note = status.detail && status.detail.toLowerCase() !== status.label.toLowerCase() ? status.detail : null
    stops.push(step >= AT.merged ? { ...now("lab", capital(status.label), note), at: pr?.merged ?? null } : now("lab", capital(status.label), step === AT.pr ? "open" : note))
  } else stops.push(stop("lab", "open", "Lab"))
  stops.push(step === AT.live ? stop("result", "done", "Live", { note: null, at: item.times?.live ?? null, open: session })
    : step === AT.pinned && item.flow === "check" ? { ...now("result", "Result", status.detail), state: status.blocked ? "now" : "open" }
    : stop("result", "open", "Result", { note: "not in yet" }))
  return stops
}

// Several things from one sentence: one path with how many got to each stop.
export function stopsOfAll(lists) {
  const n = lists.length
  const asked = lists[0].find((stop) => stop.key === "asked")
  const at = (key) => lists.map((list) => list.find((stop) => stop.key === key) ?? { state: "done", at: null })
  const WORDS = { built: (d) => (d ? `${d} of ${n} built` : "Built"), lab: (d) => (d ? `${d} of ${n} in the lab` : "Lab"), result: (d) => (d ? `${d} of ${n} live` : "Result") }
  const SHORT = { built: "built", lab: "in the lab", result: "live" }
  const several = (key, label = WORDS[key]) => {
    const all = at(key)
    const done = all.filter((stop) => stop.state === "done")
    const now = all.filter((stop) => stop.state === "now")
    const bad = all.filter((stop) => stop.bad).length
    return {
      key, label: label(done.length), short: SHORT[key] && done.length ? `${done.length} ${SHORT[key]}` : null, state: done.length === n ? "done" : done.length ? "part" : now.length ? "now" : "open",
      at: done.length === n ? Math.max(...done.map((stop) => stop.at ?? 0)) || null : null,
      note: bad ? `${bad} blocked` : key === "result" ? (done.length === n ? null : done.length ? `${n - done.length} not in yet` : "not in yet") : now.length ? `${now.length} on the way` : null,
      bad: bad > 0, wait: false, open: null,
    }
  }
  return [...(asked ? [asked] : []), several("filed", () => `${n} ${at("filed").every((stop) => stop.label === "Filed") ? "filed" : "started"}`), several("built"), several("lab"), several("result")]
}

const MARK = { done: "●", now: "◉", part: "◐", open: "○" }
export const markOfStop = (stop) => (stop.bad ? "!" : MARK[stop.state])

// The path in `width` columns: { cell, cells: [{ stop, mark, label, line }] }, a cell's own width, the mark at its start and the line
// to the next stop: whole up to where the work stands, dotted after it.
export function pathOf(stops, width) {
  const cell = Math.min(24, Math.floor(width / stops.length))
  return {
    cell,
    cells: stops.map((stop, i) => ({ stop, mark: markOfStop(stop), label: stop.short && stop.label.length >= cell ? stop.short : stop.label, line: i === stops.length - 1 ? "" : (["done", "now"].includes(stops[i + 1].state) ? "━" : "┄").repeat(cell - 1) })),
  }
}

// Where one thing stands, in a line: its last stop that is reached, and what the next one waits for.
export function standing(stops) {
  const at = stops.findLastIndex((stop) => stop.state !== "open")
  const { label, note, at: time } = stops[at]
  return { label, note: note ?? (stops[at + 1]?.key === "built" ? stops[at + 1].note : null), at: time }
}

export const finished = (stops) => stops.at(-1).state === "done"
