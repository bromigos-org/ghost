// Work I started: the builders, the tickets and the pull requests this session's jobs started, read from the
// session's own messages (the Lead's and every job it handed work to), and where each stands now, step by step,
// from the company's session store. `opened` and `stepOf` are pure; `readWork` asks the store.
//
// What counts as started here, by the tool call that did it:
//   an MCP `act` call to start_builder        a builder on a card ({ card, builder_id } in its answer); the call
//                                             made directly, or from JavaScript in OpenCode's Code Mode `execute`
//   an MCP `act` call to file_ticket          a ticket a ghost will pick up ({ ref, url, title }); from JavaScript, each
//                                             one it filed, also when the code returned no more than their numbers
//   ghost's own `ticket` tool                 the same, filed through ghost's ticket service
//   a shell command that runs `gh pr create`  the pull request it opened (the address gh prints)
// Nothing else a tool printed is taken for this session's work: a pull request a command only read about is
// not one the session started.
//
// The steps, in order (STEPS). Each item stands at one, or is blocked with its reason in one line, or waits
// (`waiting`: the queue, a parked card) at the step it reached.

import { readTimes } from "./trail.js"
import { plainWords } from "./view.js"

export const STEPS = [
  { key: "filed", label: "filed" },
  { key: "started", label: "started" },
  { key: "writing", label: "writing" },
  { key: "pr", label: "PR" },
  { key: "review", label: "in review" },
  { key: "ci", label: "CI" },
  { key: "line", label: "merge line" },
  { key: "merged", label: "merged" },
  { key: "pinned", label: "lab started" },
  { key: "live", label: "live" },
]
const AT = Object.fromEntries(STEPS.map((step, index) => [step.key, index]))

const PR_URL = /https:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100})\/pull\/([1-9][0-9]{0,8})/g
const PR_REF = /^([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100})#([1-9][0-9]{0,8})$/
// A command whose last word is the GitHub CLI's pull request creation, so what it prints last is that pull request:
// with quoted text set aside, only steps joined by && before it (cd, a variable), and its own part starting with
// gh, a path to gh, or a wrapper script followed by gh. Anything else (; || | a newline, a quoted mention) is not.
const PR_RUN = /^\s*(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*(?:\S*\/)?(?:[\w.-]+\.sh\s+)?(?:\S*\/)?gh\s+pr\s+create\b/
const opensPr = (command) => {
  // Quoted text set aside first, then comments (a # that starts a word, to the end of its line).
  const bare = command.replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, "''").replace(/(^|\s)#.*$/gm, "$1")
  if (/;|\|\||\||\n|`|\$\(/.test(bare)) return false
  return PR_RUN.test(bare.split("&&").at(-1))
}
const PR_ALONE = /^https:\/\/github\.com\/[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}\/pull\/[1-9][0-9]{0,8}$/

// A company's id from a tool's input or answer: the store's own shape for one (as placeOf takes it), or nothing.
const companyOf = (...values) => values.find((value) => typeof value === "string" && /^[a-z0-9][a-z0-9-]{0,62}$/.test(value)) ?? null
// Words from a tool's input or answer: a string, short, or nothing (a model or a script can put anything there).
const words = (value) => (typeof value === "string" && value.trim() ? value.trim().slice(0, 300) : null)
const textOf = (part) => (part?.state?.content ?? []).filter((one) => one?.type === "text").map((one) => one.text).join("\n")
const jsonOf = (text) => {
  try {
    const value = JSON.parse(text)
    return value && typeof value === "object" ? (value.answer && typeof value.answer === "object" ? value.answer : value) : null
  } catch {
    return null
  }
}
export const prOfUrl = (url) => {
  const found = [...String(url ?? "").matchAll(PR_URL)].at(-1)
  return found ? `${found[1]}/${found[2]}#${found[3]}` : null
}
export const prNumber = (pr) => (PR_REF.exec(pr ?? "")?.[3] ? Number(PR_REF.exec(pr)[3]) : null)
export const prUrl = (pr) => {
  const found = PR_REF.exec(pr ?? "")
  return found ? `https://github.com/${found[1]}/${found[2]}/pull/${found[3]}` : null
}

// One tool call's contribution: [{ kind: "builder" | "ticket" | "pr", key, ... }].
export function opened(part) {
  if (part?.type !== "tool" || part.state?.status !== "completed") return []
  const name = String(part.name ?? "")
  const input = part.state.input ?? {}
  const text = textOf(part)
  const at = part.time?.completed ?? part.time?.created ?? null
  if (/(^|_)act$/.test(name) && typeof input.tool === "string") return fromAct(input, [jsonOf(text)], at)
  // The same tools called by their own names (bromigos_start_builder, bromigos_file_ticket).
  const own = name.match(/(?:^|_)(start_builder|file_ticket)$/)?.[1]
  if (own) return fromAct({ tool: own, arguments: input }, [jsonOf(text)], at)
  // OpenCode's Code Mode: MCP tools are called from JavaScript in `execute`. Its metadata lists each call made,
  // and what the code returned holds their answers, matched to each call by its card or title.
  if (name === "execute") {
    // `act` with the tool's name in its input, or the tool by its own name (ns.start_builder, ns.file_ticket).
    const calls = (part.state.metadata?.toolCalls ?? [])
      .filter((call) => call?.status === "completed" && typeof call.tool === "string")
      .map((call) => {
        const own = call.tool.match(/(?:^|\.)(start_builder|file_ticket)$/)?.[1]
        return own ? { tool: own, arguments: call.input ?? {} } : /(^|\.)act$/.test(call.tool) && typeof call.input?.tool === "string" ? call.input : null
      })
      .filter(Boolean)
    if (!calls.length) return []
    const answers = []
    collect(text, answers)
    // Each answer belongs to one call: two builders on one card in the same code are two answers, two builders.
    const used = new Set()
    const filed = ticketsFiled(calls.filter((call) => call.tool === "file_ticket"), answers, text)
    return calls.flatMap((call) => fromAct(call, filed.has(call) ? [filed.get(call)] : answers, at, used))
  }
  if (name === "ticket") {
    // Only a ticket it filed ("Filed ACME-12 in ..."): not a preview, one already there, or one refused.
    const filed = text.match(/^Filed ([A-Z][A-Z0-9]{0,11}-[1-9][0-9]{0,8}) in (.+?) \/ /)
    const ref = filed?.[1] ?? text.match(/^Filed ([A-Z][A-Z0-9]{0,11}-[1-9][0-9]{0,8})\b/)?.[1]
    // The company it went to, by the words its line names it with (its name, not its id): another company's
    // ticket with the same key is another thing.
    const where = filed?.[2]?.trim().slice(0, 100) || null
    // No address from its words: a title can hold one. Enter opens it through the store (its session, its PR).
    const url = null
    return ref ? [{ kind: "ticket", key: `card:${ref}`, card: ref, title: words(input.title), url, where, at }] : []
  }
  const command = typeof input.command === "string" ? input.command : ""
  if (opensPr(command)) {
    // The GitHub CLI ends by printing the pull request it opened, alone on its last line; nothing else counts. A
    // run that failed (an exit code other than 0, or the CLI saying one already exists) opened nothing.
    const meta = part.state.metadata ?? {}
    const code = [meta.exit, meta.exitCode, meta.exit_code].find((value) => typeof value === "number") ?? Number(text.match(/exit(?:ed with)? code:?\s*(-?\d+)/i)?.[1] ?? 0)
    if (code !== 0 || /already exists/i.test(text)) return []
    const last = text.trim().split("\n").at(-1)?.trim() ?? ""
    const pr = PR_ALONE.test(last) ? prOfUrl(last) : null
    return pr ? [{ kind: "pr", key: `pr:${pr}`, pr, title: null, url: prUrl(pr), at }] : []
  }
  return []
}

// Which ticket each filing of a script is: Map call -> { ref, title, ... }. By title first. A script often returns less than
// the answers, or only the numbers: what is left over is matched in the order it was filed, and only where there are as many
// tickets as filings left, so that a ticket the script merely read never passes for one it filed.
const TICKET_REF = /\b(?!(?:GPT|UTF|SHA|ISO|RFC)-)[A-Z][A-Z0-9]{0,11}-[1-9][0-9]{0,8}\b/g
const isRef = (value) => typeof value === "string" && new RegExp(`^(?:${TICKET_REF.source})$`).test(value)
function ticketsFiled(calls, answers, text) {
  const found = new Map()
  const seen = new Map() // ref -> its answer, the first with a title
  for (const one of answers) if (isRef(one?.ref) && !(seen.has(one.ref) && (seen.get(one.ref).title || !one.title))) seen.set(one.ref, one)
  const take = (call, one) => (found.set(call, { ...one, result: one.result ?? "filed" }), seen.delete(one.ref))
  for (const call of calls) {
    const one = [...seen.values()].find((answer) => call.arguments?.title && answer.title === call.arguments.title)
    if (one) take(call, one)
  }
  const left = calls.filter((call) => !found.has(call))
  const matched = new Set([...found.values()].map(({ ref }) => ref))
  const refs = seen.size ? [...seen.values()] : [...new Set(text.match(TICKET_REF) ?? [])].filter((ref) => !matched.has(ref)).map((ref) => ({ ref }))
  if (refs.length === left.length) left.forEach((call, index) => take(call, refs[index]))
  return found
}

// One `act` call's thing, from the answers seen ({ ref, title } for file_ticket, { card, status } for start_builder).
function fromAct(input, answers, at, used = new Set()) {
  const args = input.arguments ?? {}
  if (input.tool === "start_builder") {
    const answer = answers.find((one) => one && !used.has(one) && typeof one.card === "string" && /^[A-Za-z0-9:#/._-]{1,120}$/.test(one.card) && typeof one.status === "string" && (!args.card || one.card === args.card))
    if (answer) used.add(answer)
    return answer && answer.status !== "refused" ? [{ kind: "builder", key: `card:${answer.card}`, card: answer.card, company: companyOf(answer.company, args.company), builder: answer.builder_id ?? null, title: null, at }] : []
  }
  if (input.tool === "file_ticket") {
    // The answer with this call's title; one alone is this call's whatever its title (the tracker may tidy it).
    const filed = answers.filter((one) => !used.has(one) && typeof one?.ref === "string" && /^[A-Z][A-Z0-9]{0,11}-[1-9][0-9]{0,8}$/.test(one.ref) && (one.result || one.by))
    const answer = filed.find((one) => args.title && one.title === args.title) ?? (filed.length === 1 ? filed[0] : null)
    if (answer) used.add(answer)
    // No address from what the code returned (any object there could carry one): Enter goes through the store.
    return answer ? [{ kind: "ticket", key: `card:${answer.ref}`, card: answer.ref, company: companyOf(answer.company, args.company), title: words(answer.title) ?? words(args.title), url: null, at }] : []
  }
  return []
}

// Every object in a returned value, strings that hold JSON included (an MCP answer's text), at most 200.
function collect(value, out, depth = 0) {
  if (out.length >= 200 || depth > 8) return
  if (typeof value === "string") {
    if (/^\s*[[{]/.test(value)) {
      // The whole value, every object in it: an { answer } wrapper keeps its siblings.
      const parsed = (() => { try { return JSON.parse(value) } catch { return null } })()
      if (parsed) collect(parsed, out, depth + 1)
    }
    return
  }
  if (Array.isArray(value)) return value.forEach((one) => collect(one, out, depth + 1))
  if (value && typeof value === "object") {
    out.push(value)
    for (const one of Object.values(value)) collect(one, out, depth + 1)
  }
}

// Two things on one card are one only in one company: two companies' trackers can give the same key. A thing
// that names no company is taken for the one that does.
const sameCompany = (a, b) => (!a.company || !b.company || a.company === b.company) && (!a.where || !b.where || a.where === b.where)

// Every message of every session in the family, oldest first: one entry per thing. A builder started on a
// ticket this session filed is the same thing (the card, in the same company), now a builder's.
export function sessionWork(messageLists) {
  // Every thing started, in the order it happened across the family's sessions.
  const all = []
  for (const messages of messageLists) {
    for (const message of messages ?? []) {
      if (message?.type !== "assistant") continue
      // `message`: the one it was started in, which leads back to who asked for it (the trail).
      for (const part of message.content ?? []) all.push(...opened(part).map((item) => ({ ...item, message: message.id ?? null })))
    }
  }
  all.sort((a, b) => (a.at ?? 0) - (b.at ?? 0))
  const found = new Map()
  const merge = (key, before, item) => found.set(key, { ...before, ...Object.fromEntries(Object.entries(item).filter(([, value]) => value !== null)), key, kind: item.kind === "builder" ? "builder" : before.kind, at: before.at, message: before.message, ...(before.kind === "ticket" ? { filed: true } : {}) })
  // The card's thing in this item's company, if there is one yet (never a builder that took its own key).
  const onCard = (item) => [...found.values()].find((one) => one.card && one.card === item.card && one.key.startsWith("card:") && sameCompany(one, item))
  // A card's key; another company's thing on the same card gets its own.
  const cardKey = (item) => (found.has(item.key) ? `card:${item.company ?? item.where ?? "?"}/${item.card}` : item.key)
  for (const item of all) {
    if (item.kind === "builder" && item.builder) {
      // A builder is its own thing, by its id: the first one on a ticket this session filed takes that ticket's
      // place; another builder on the same card is another thing.
      const same = [...found.values()].find((one) => one.builder === item.builder)
      const ticket = onCard(item)
      if (same) merge(same.key, same, item)
      else if (ticket && !ticket.builder) merge(ticket.key, ticket, item)
      else {
        const key = ticket ? `builder:${item.builder}` : cardKey(item)
        found.set(key, { ...item, key })
      }
      continue
    }
    const before = item.card ? onCard(item) : found.get(item.key)
    if (before) merge(before.key, before, item)
    else {
      const key = item.card ? cardKey(item) : item.key
      found.set(key, { ...item, key })
    }
  }
  return [...found.values()].sort((a, b) => (a.at ?? 0) - (b.at ?? 0))
}

// A line for the screen without ids: the Company view's own wording, and a builder's id taken out.
// A ticket's key anywhere in such a line reads "a ticket" (two letters or more, two digits or more, so a version
// such as GPT-6 or UTF-8 stays).
const named = (text) => (text ? plainWords(String(text).replace(/\bbld_[0-9a-z]{4,}\b/g, "").replace(/\b[A-Z][A-Z0-9]{1,11}-[0-9]{2,}\b/g, "a ticket")) || null : text)

const firstClause = (text) => String(text ?? "").split(/\s*[(;:]\s*|\. /)[0].trim() || null
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`

// Where one item stands: { step, label, detail, waiting, blocked, pr, prNumber }, from what the store knows of
// it (any part may be missing):
//   session   its work session's row (GET /v1/t/{t}/sessions/{id}): snapshot { lane, phrase, flow_step, plain },
//             provider_refs, attempts
//   builder   its builder (GET /v1/t/{t}/builders): { state, line, pr }
//   runs      the checks on its pull request (GET /v1/checks, runs for that pull request)
//   entry     its place in the merge line (GET /v1/line, the repository's entry for it)
//   merged    whether the merge line merged it (its newest event in the line)
//   out       the line took it out or lost it, with why (its newest event in the line), while it is not back in
export function stepOf(item, { session = null, builder = null, runs = [], entry = null, merged = false, out = null } = {}) {
  const snap = session?.snapshot ?? {}
  const prRef = item.pr ?? builder?.pr ?? prFromSession(session)
  const number = prNumber(prRef)
  const prWords = number ? `PR #${number}` : "PR"
  const at = (key, detail = null, extra = {}) => {
    const label = key === "pr" ? prWords : STEPS[AT[key]].label
    // A detail that only says the step again ("Writing" at writing) says nothing.
    return { step: key, label, detail: detail && detail.toLowerCase() !== label.toLowerCase() ? detail : null, waiting: false, blocked: null, pr: prRef, prNumber: number, ...extra }
  }
  const flow = snap.flow_step
  // Blocked first: what a person or the lead must sort out, a builder that stopped, a red line or red checks.
  const blockedWhy =
    ["needs_you", "lead", "proposed"].includes(snap.lane) ? firstClause(snap.plain || snap.phrase) || "Waits for a person"
    : ["needs_you", "failed", "stopped"].includes(builder?.state) ? firstClause(builder.line) || `The builder ${builder.state === "needs_you" ? "asks a question" : builder.state}`
    : entry && ["red", "held"].includes(entry.verdict) ? `Merge line ${entry.verdict}${entry.failing?.length ? `: ${entry.failing.slice(0, 2).join(", ")}` : ""}`
    : !entry && !merged && out ? `Taken out of the merge line${out.why ? `: ${firstClause(out.why)}` : ""}`
    : null
  let found
  if (flow === "live") found = at("live", "its Done-when passed")
  else if (["roll", "publish", "check"].includes(flow)) found = flow === "check" ? at("pinned", "checking its Done-when") : at("pinned", flow === "roll" ? "rolling out" : "waiting for the next release", { label: "merged" })
  else if (flow === "pin" || merged || builder?.state === "merged") found = at("merged", flow === "pin" ? "waiting for the lab pin" : null)
  else if (entry) found = at("line", `${entry.doing === "testing" ? "testing" : "waiting"}${entry.position ? `, ${ordinal(entry.position)} in line` : ""}`, { position: entry.position ?? null })
  else if (flow === "merge") found = at("line", firstClause(snap.phrase), { position: null })
  else if (builder?.state === "queued" && !runs.length) found = at("line", "in review and the merge queue", { position: null })
  else if (runs.length) {
    const done = runs.filter((run) => run.status === "completed")
    const failed = done.filter((run) => !["success", "skipped", "neutral"].includes(run.conclusion))
    found = at("ci", `${done.length} of ${plural(runs.length, "check")}${failed.length ? `, ${failed.length} failed` : ""}`, { checks: { done: done.length, total: runs.length, failed: failed.length } })
    if (failed.length && done.length === runs.length && !blockedWhy) return { ...found, blocked: `CI failed: ${failed.slice(0, 2).map((run) => run.name).join(", ")}` }
  } else if (flow === "review" || /review/i.test(snap.phrase ?? "")) found = at("review", firstClause(snap.phrase))
  else if (prRef || builder?.state === "pr_open") found = at("pr", "open")
  else if (snap.lane === "working" || ["working", "idle"].includes(builder?.state)) found = at("writing", firstClause(snap.phrase) || (builder ? firstClause(builder.line) : null))
  else if (session?.attempts?.length || ["asked", "starting"].includes(builder?.state)) found = at("started", builder ? firstClause(builder.line) : null)
  else found = at("filed", session ? firstClause(snap.phrase) : "not picked up yet")
  if (blockedWhy && found.step !== "live") return { ...found, blocked: blockedWhy }
  // Waiting at the step it reached: the queue, a parked card, an account's reset.
  if (["queued", "not_yet"].includes(snap.lane) || snap.next_actor === "queue") return { ...found, waiting: true, detail: firstClause(snap.plain || snap.phrase) || found.detail }
  return found
}

const ordinal = (n) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" })[n % 10] ?? "th"}`
function prFromSession(session) {
  for (const ref of [...(session?.provider_refs ?? [])].reverse()) {
    if (PR_REF.test(ref?.display ?? "") && /pull/.test(`${ref.native_kind ?? ""} ${ref.url ?? ""}`)) return ref.display
  }
  return null
}

// Which changes are worth a toast: reaching merged or live, and becoming blocked.
export function changeOf(before, after) {
  if (!before || !after) return null
  if (after.blocked && !before.blocked) return { kind: "blocked", words: after.blocked }
  if (after.step === "live" && before.step !== "live") return { kind: "live", words: "live" }
  // Merged, or past it (pinned) in one jump between two readings: still the merge to tell.
  if (AT[after.step] >= AT.merged && AT[before.step] < AT.merged) return { kind: "merged", words: "merged" }
  return null
}

// ---- Reading it from the store -------------------------------------------------------------------------------

const cardRef = (card) => (/^[A-Z][A-Z0-9]{0,11}-[0-9]+$/.test(card ?? "") ? `plane:${card}` : card)

// Where each item stands now: [{ ...item, status, session, open }], `open` the address Enter takes: its pull
// request, else its session in the company's app. Each item is read in its own company (the one its tool call
// named; else `company`, the folder's), with the same sign-in. Asks the store for the builders, and for the
// checks and the merge line once per company, and for each item its session.
// `seen`: the times read before, kept by the caller (trail.js); without it none are asked for.
export async function readWork({ items, get, company, seen = null }) {
  if (!items.length) return []
  const companyOf = (item) => item.company ?? company
  const companies = [...new Set(items.map(companyOf))]
  // Something the store doesn't know is nothing to say (null); a store that is away or refuses says so.
  const quiet = (route) => get(route).catch((error) => (error.code === "not_found" ? null : Promise.reject(error)))
  // The checks and the line: a store without the route (404) or that keeps none (state unavailable) leaves those
  // steps out; one that is away fails the whole read, so the last word stays rather than a step going back.
  const read = Object.fromEntries(
    await Promise.all(
      companies.map(async (one) => {
        const c = encodeURIComponent(one)
        const [builders, checks, line] = await Promise.all([
          // Each card's own builders (the store narrows by card), so an older one is never out of a newest-50 window.
          Promise.all([...new Set(items.filter((item) => companyOf(item) === one && item.kind === "builder" && item.card).map((item) => item.card))].map((card) =>
            quiet(`/v1/t/${c}/builders?open=all&card=${encodeURIComponent(card)}&limit=50`))).then((lists) => lists.flatMap((list) => list?.builders ?? [])),
          quiet(`/v1/checks?companies=${c}`),
          quiet(`/v1/line?companies=${c}`),
        ])
        return [one, { rows: builders, runs: checks?.runs ?? [], repos: line?.state === "ok" ? (line.repos ?? []) : [] }]
      }),
    ),
  )
  return Promise.all(
    items.map(async (item) => {
      const company = companyOf(item)
      const c = encodeURIComponent(company)
      const { rows, runs, repos } = read[company]
      // Its own builder by id; else the newest on its card (the store lists the newest change first).
      // A builder whose id was recorded is that one or none (never another on the same card).
      const builder = item.builder ? rows.find((row) => row.builder_id === item.builder) ?? null : (item.card && rows.find((row) => row.card?.replace(/^(plane|linear):/, "") === item.card)) || null
      // A recorded builder is looked up only by what is its own (its session, its pull request), never by its card.
      const ref = item.pr ?? builder?.pr ?? (item.builder ? null : cardRef(item.card))
      let sessionId = builder?.session_id ?? null
      if (!sessionId && ref) sessionId = (await quiet(`/v1/t/${c}/resolve?ref=${encodeURIComponent(ref)}`))?.session_id ?? null
      const session = sessionId ? await quiet(`/v1/t/${c}/sessions/${encodeURIComponent(sessionId)}`) : null
      const pr = item.pr ?? builder?.pr ?? prFromSession(session)
      const url = prUrl(pr)
      const entry = url ? repos.flatMap((repo) => repo.entries ?? []).find((one) => one.pr_url === url) ?? null : null
      const newest = url ? repos.flatMap((repo) => repo.events ?? []).find((one) => one.pr_url === url) ?? null : null
      const prRuns = url ? (entry?.runs?.length ? entry.runs : runs.filter((run) => run.pr_url === url)) : []
      const found = stepOf({ ...item, pr }, { session, builder, runs: prRuns, entry, merged: newest?.what === "merged", out: newest && newest.what !== "merged" ? newest : null })
      // Words for the screen: names, never ids (a builder's, a session's, a ticket named in a sentence).
      const status = { ...found, detail: named(found.detail), blocked: named(found.blocked) }
      const title = item.title ?? session?.title ?? builder?.card_title ?? (pr ? `Pull request ${pr.split("/").at(-1)}` : item.card)
      const times = seen && sessionId ? await readTimes({ get, company, session: sessionId, lastSeq: session?.last_seq ?? null, seen }) : null
      const flow = session?.snapshot?.flow_step ?? null
      return { ...item, pr, title, status, sessionId, flow, times, ghost: session?.ghost?.id ?? null, open: { url: url ?? builder?.card_url ?? item.url ?? null, route: sessionId ? `/c/${company}/s/${sessionId}` : null } }
    }),
  )
}
