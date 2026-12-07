// Tickets from a ghost session: the Lead's `ticket` tool and `ghost ticket` both come through fileTicket.
// Off unless ghost.json has "tickets" (a ticket service and your company map); ghost works the same without.

import crypto from "node:crypto"
import { checkTicket, renderTicket } from "./style.js"
import { folderRemote, loadCompanies, rememberPlace, rememberedPlace, resolvePlace } from "./places.js"
import { sendTicket } from "./service.js"

export * from "./style.js"
export * from "./places.js"
export * from "./service.js"

// The fields a ticket is made of, as a tool's input schema.
export const TICKET_INPUT = {
  type: "object",
  properties: {
    title: { type: "string", description: "The outcome a person would notice, starting with a verb; 8 to 70 characters; no code, paths, flags, ids or references." },
    what: { type: "string", description: "What this is, in everyday words: one to three short sentences." },
    why: { type: "string", description: "Why it matters: what is wrong or missing, how we know, who it affects." },
    if_accepted: { type: "string", description: "If you accept: what happens next, who does it, what changes for the reader." },
    if_declined: { type: "string", description: "If you decline: what stays as it is, and what that costs." },
    risk: { type: "string", description: "Size and risk: small, medium or large in time or lines, and the risk in everyday words." },
    done_when: { type: "string", description: "One check someone can run or read: the command or page action, and what it shows when done." },
    files: { type: "array", items: { type: "string" }, description: "The paths the change may touch." },
    evidence: { type: "array", items: { type: "string" }, description: "Where it was seen: path:line, a run or page link, an item." },
    start: { type: "string", description: "Optional: a starting point, if you know one." },
    not_in_scope: { type: "string", description: "Optional: what this does not cover, if a reader might think so." },
    kind: { type: "string", description: "fix, feature, test, docs, chore, ..." },
    size: { type: "integer", description: "About how many lines change." },
    project: { type: "string", description: "Only when the person said where it goes, or answered your question: the project id (or company/project) from the options ghost gave." },
    ready: { type: "boolean", description: "Only when the person asked for it: hand the ticket to the company's ghosts as soon as it is filed. Default false." },
  },
  required: ["title", "what", "why", "if_accepted", "if_declined", "risk", "done_when", "kind"],
  additionalProperties: false,
}

const short = (text) => crypto.createHash("sha256").update(text).digest("hex").slice(0, 12)

// The ticket's identity: the same ticket from the same session (or folder) is filed once.
export function ticketKey({ session, folder, title }) {
  const words = String(title).toLowerCase().replace(/\s+/g, " ").trim()
  return session ? `ghost-session/${session}/${short(words)}` : `ghost-cli/${short(`${folder}\n${words}`)}`
}

// Find a place among the map's projects by "PROJECT" or "company/PROJECT".
export function pickPlace(companies, wanted) {
  const [a, b] = String(wanted).split("/")
  const matches = companies.flatMap((company) =>
    company.projects
      .filter((project) => (b ? company.id.toLowerCase() === a.toLowerCase() && project.id.toLowerCase() === b.toLowerCase() : project.id.toLowerCase() === a.toLowerCase()))
      .map((project) => ({ company: company.id, project: project.id, label: `${company.name ?? company.id} / ${project.name ? `${project.name} (${project.id})` : project.id}`, how: "chosen" })),
  )
  return matches.length === 1 ? matches[0] : null
}

// -> one of
//   { result: "off", why }                        tickets are not set up
//   { result: "ask", options, why }               which project: ask the person, then call again with project
//   { result: "below-standard", problems, place }  the ticket does not meet the standard; nothing was sent
//   { result: "preview", place, title, text }      dryRun
//   { result: created | present | refused | failed, place, ref, url, why, title, text }
export async function fileTicket({ fields, folder, session = null, who, config, key, ready = false, dryRun = false, placesFile, remote = undefined, fetchImpl }) {
  if (!config) return { result: "off", why: "tickets are off: ghost.json has no \"tickets\" (docs/tickets.md)" }
  const companies = loadCompanies(config.companies)
  const options = placesFile ? { file: placesFile } : {}
  let place
  if (fields.project) {
    place = pickPlace(companies, fields.project)
    if (!place) {
      const all = resolvePlace({ companies, remote: null }).ask
      return { result: "ask", options: all, why: `no single project in the company map is "${fields.project}"` }
    }
    rememberPlace(folder, place, options)
  } else {
    const found = resolvePlace({ companies, remote: remote === undefined ? folderRemote(folder) : remote, remembered: rememberedPlace(folder, options) })
    if (found.ask) return { result: "ask", options: found.ask, why: found.why }
    place = found.place
  }
  const problems = checkTicket(fields)
  if (problems.length) return { result: "below-standard", problems, place }
  const repoOf = remote === undefined ? folderRemote(folder) : remote
  const repo = repoOf ? `${repoOf.owner}/${repoOf.repo}` : null
  const keyText = ticketKey({ session, folder, title: fields.title })
  const text = renderTicket({ ...fields, repo }, { who, key: keyText })
  if (dryRun) return { result: "preview", place, title: fields.title, text, ready: Boolean(ready) }
  if (!key) return { result: "failed", place, why: "no key for the ticket service: run ghost tickets setup, or set GHOST_TICKETS_KEY", title: fields.title, text }
  const sent = await sendTicket({
    url: config.url,
    key,
    ticket: { company: place.company, project: place.project, key: keyText, title: fields.title, text, ready: Boolean(ready), origin: { repo } },
    fetchImpl,
  })
  return { ...sent, place, title: fields.title, text, ready: Boolean(ready) }
}

// One line for a person or the Lead, always naming the company and project.
export function describeResult(outcome) {
  const where = outcome.place ? ` in ${outcome.place.label}` : ""
  const ready = outcome.ready ? ", handed to the company's ghosts" : ""
  switch (outcome.result) {
    case "off":
      return outcome.why
    case "ask":
      return `Which project does this go to? ${outcome.why}. Options: ${outcome.options.map((o) => `${o.company}/${o.project} (${o.label})`).join("; ")}. Ask the person once, then file it again with project set; ghost remembers the answer for this folder.`
    case "below-standard":
      return `Not filed${where}: the ticket falls short of the ticket standard:\n- ${outcome.problems.join("\n- ")}\nFix those fields and file it again.`
    case "preview":
      return `Would file${where}${ready}:\n\n${outcome.title}\n\n${outcome.text}`
    case "created":
      return `Filed ${outcome.ref ?? "a ticket"}${where}${ready}: ${outcome.title}${outcome.url ? ` (${outcome.url})` : ""}`
    case "present":
      return `Already filed${where}${outcome.ref ? ` as ${outcome.ref}` : ""}: ${outcome.title}${outcome.url ? ` (${outcome.url})` : ""}; nothing new was filed`
    case "refused":
      return `The ticket service refused it${where}: ${outcome.why ?? "no reason given"}`
    default:
      return `Not filed${where}: ${outcome.why ?? "unknown error"}`
  }
}
