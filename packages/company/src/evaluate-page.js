// The evaluation as a company page: the plain reading and one table a chart. Saved under one name, so each save is the
// page's next version and days can be compared. Every figure is written in, nothing on it reads a live source.

import crypto from "node:crypto"
import { evaluationOf, evaluationTimes, readingOf, took } from "./evaluate.js"

export const EVALUATION_PAGE = "system-evaluation"
const UNKNOWN = "not known"
const MAX_NOTE = 4000
const list = (value) => (Array.isArray(value) ? value : [])
const plain = (text, most = 200) => {
  const line = String(text ?? "").replace(/[\p{Cc}\p{Cf}]+/gu, " ").replace(/\s+/g, " ").trim()
  return line.length > most ? `${line.slice(0, most - 1).trimEnd()}…` : line
}
const figure = (value) => (Number.isFinite(value) ? value : UNKNOWN)
const share = (value) => (Number.isFinite(value) ? `${Math.round(value * 100)}%` : UNKNOWN)
const table = (id, title, hint, columns, rows) => (rows.length ? [{ id, kind: "table", title, size: "wide", ...(hint ? { hint } : {}), options: { columns, rows } }] : [])

export function evaluationWidgets(answer, company) {
  const part = evaluationOf(answer, company)
  if (part?.state !== "ok") return null
  const { time, date } = evaluationTimes(part.timezone ?? "UTC")
  const days = list(part.landed?.days)
  const where = list(part.landed?.others_split?.repos).map((repo) => plain(repo, 40))
  const step = (rows, key) => list(rows).find((row) => row.step === key)
  const text = [`Read ${time(answer.generated_at)}.`, ...readingOf(part, { date }).map((line) => `- ${line}`)].join("\n")
  return [
    { id: "reading", kind: "note", title: "How it is going", size: "wide", options: { text: text.length > MAX_NOTE ? `${text.slice(0, MAX_NOTE - 1)}…` : text } },
    ...table("places", "Where the places' hours went", "", ["Window", "Ghost at work", "Its run's other steps", "Waiting for a machine", "Empty, work ready", "Empty, none ready", "All"],
      [["24 h", part.places?.day?.now], ["24 h before", part.places?.day?.before], ["7 days", part.places?.week?.now], ["7 days before", part.places?.week?.before]].filter(([, one]) => one)
        .map(([label, one]) => [label, ...[one.ghost_h, one.other_steps_h, one.waiting_machine_h, one.empty_ready_h, one.empty_h, one.places_h].map(figure)])),
    ...table("landed", "Landed a day", where.length ? plain(`Ghosts in every repository, everyone else in ${where.join(", ")}`, 160) : "",
      ["Day", "Ghosts", "People and builders", "Version updates", "Everyone else"],
      days.map((day) => [`${date(day.at)}${day.partial ? " (so far)" : ""}`, ...[day.ghosts, day.builders, day.updates, day.others].map(figure)])),
    ...table("at-work", "Ghosts at work, by hour", part.at_work?.day?.now?.untold > 0 ? "An estimate: some runs never told their end" : "", ["Hour", "At work", "Limit"],
      list(part.at_work?.hours).map((hour) => [time(hour.at), figure(hour.at_work), figure(hour.limit)])),
    ...table("steps", "From ready to live", "How many reached each step, and the median time from the one before",
      ["Step", "24 h", "24 h before", "Time", "7 days", "7 days before", "Time, 7 days"],
      list(part.funnel?.steps).map(({ step: key, label }) => [plain(label, 60),
        ...["day", "week"].flatMap((window) => {
          const now = step(part.funnel[window]?.now, key)
          return [figure(now?.count), figure(step(part.funnel[window]?.before, key)?.count), Number.isFinite(now?.p50_s) ? took(now.p50_s) : key === "ready" ? null : UNKNOWN]
        })])),
    ...table("runs", "How runs ended, 7 days", "", ["End", "Runs", "Hours", "Gave something"],
      list(part.runs?.week?.now).map((one) => [plain(one.words), figure(one.runs), figure(one.hours), one.gave ? "yes" : one.how === "no_end" ? UNKNOWN : "no"])),
    ...table("held", "What holds the open cards", "", ["Waits for", "Cards"], list(part.held?.now).map((one) => [plain(one.waits_for), figure(one.count)])),
    ...table("machines", "Machines, 24 hours", "", ["Machine", "Processor", "Memory", "Processor booked now", "Memory booked now"],
      list(part.machines?.machines).map((one) => [plain(one.name, 60), ...[one.cpu, one.memory, one.cpu_booked, one.memory_booked].map(share)])),
    ...table("plans", "Plans", "", ["Plan", "Window", "Used %", "Resets"],
      list(answer.plans).filter((plan) => plan.family !== "lab").flatMap((plan) => {
        const windows = list(plan.windows)
        return windows.length ? windows.map((one) => [plain(plan.name, 60), plain(one.kind, 20), figure(one.used_pct), one.resets_at ? time(one.resets_at) : null]) : [[plain(plan.name, 60), null, UNKNOWN, null]]
      })),
    ...table("unlocks", "The next unlocks", "By hours lost in 7 days", ["What", "Hours", "Of", "Ticket"],
      list(part.unlocks?.next).map((one) => [plain(one.label), figure(one.hours), one.loss === "wait" ? "finished work waiting" : "ghosts' places", one.ticket ? plain(one.ticket.title) : "none yet"])),
  ]
}

// Saves it: a new page the first time, its next version after. `save(body)` posts to the company's pages.
export async function saveEvaluation({ answer, company, save, key = crypto.randomBytes(16).toString("hex") }) {
  const widgets = evaluationWidgets(answer, company)
  if (!widgets) return null
  const zone = evaluationOf(answer, company).timezone
  return save({ schema: 1, key, name: EVALUATION_PAGE, home: { kind: "company" }, title: "How the system is doing", audience: "members", why: "An evaluation, saved from ghost",
    state: "final", layout: "document", ...(zone ? { time_zone: zone } : {}), widgets })
}
