// Your company's rules in every ghost session in its folders. A company keeps its rules on its pages (BRODEC's
// Dossiers): the page named "company-rules" is their index, and the pages named "company-rules-<topic>" hold them
// whole. With your sign-in, ghost reads those pages through the store's people's port (lab:read), writes them as
// one Markdown file of its own, and gives that file to OpenCode as an instruction, like your AGENTS.md:
//
//   $XDG_STATE_HOME/ghost-shift/rules/<store host>-<its digest>/<company>.md   readable by you only; read again
//                                                                when an hour old
//
// Whose words: only pages that people of the company made and last changed. A page a ghost made, or whose newest
// version a ghost wrote, is left out, so an agent's own text never becomes its rules.
//
// Not signed in, no session store, a folder of your own (company "personal"), or the store not answering: no
// file is fetched, and one fetched before stays as it is. ghost.json "context": { "companyRules": false } turns it
// off. What a page says is the company's rules, for information: they never widen what a job may do.

import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"

import { DossierError, storeCall } from "./dossiers.js"

export const RULES_PAGE = "company-rules"
export const RULES_MAX_AGE_MS = 60 * 60_000
// After a failed or empty read, the next try waits this long.
export const RULES_RETRY_MS = 10 * 60_000
// The most of one page's HTML read, so a malformed or huge page can't hold up ghost's start.
export const MAX_HTML = 200_000
const COMPANY_RE = /^[a-z0-9][a-z0-9-]{0,62}$/
const HOST_RE = /^[a-z0-9.-]{1,253}(:\d{1,5})?$/

// The folder one store's rules are kept in on this computer; null for an address ghost can't use. It is the store's
// host and a digest of its whole address, so two stores on one host never share it.
export function rulesDir(stateHome, store) {
  let url = null
  try {
    url = new URL(store)
  } catch {}
  const host = url?.host.toLowerCase() ?? ""
  if (!HOST_RE.test(host)) return null
  const digest = crypto.createHash("sha256").update(url.href.replace(/\/+$/, "")).digest("hex").slice(0, 10)
  return path.join(stateHome, "ghost-shift", "rules", `${host.replace(":", "_")}-${digest}`)
}

// Where one company's rules, from one store, are kept on this computer; null for none.
export function rulesFile(stateHome, company, store) {
  const dir = rulesDir(stateHome, store)
  if (!COMPANY_RE.test(company ?? "") || company === "personal" || !dir) return null
  return path.join(dir, `${company}.md`)
}

// The company of your sign-in, for a folder that names none (no "companyFolders" entry, no GHOST_COMPANY, no
// "company"): the store's /v1/me lists the companies your account belongs to ({ tenants: [{ slug, role }] }, as
// ownerproof.js reads it). One company: that one, so every folder you work in has its rules. None or several:
// none, since ghost can't tell which company's rules a folder of yours follows; "company" or "companyFolders" in
// ghost.json says. Answers { company, companies }; throws (a DossierError) when the store doesn't answer.
export async function signedInCompany({ store, token, fetchImpl = fetch }) {
  const me = await storeCall({ store, token, path: "/v1/me", fetchImpl })
  if (!Array.isArray(me?.tenants)) throw new Error("the store did not say which companies your sign-in belongs to")
  const companies = [...new Set(me.tenants.map((tenant) => tenant?.slug).filter((slug) => typeof slug === "string" && COMPANY_RE.test(slug) && slug !== "personal"))].sort()
  return { company: companies.length === 1 ? companies[0] : null, companies }
}

// What ghost last learned of your sign-in's company from one store, kept beside its rules (`company.json`, readable
// by you only), so a session's settings name the same rules without asking the store again.
export const companyFile = (stateHome, store) => {
  const dir = rulesDir(stateHome, store)
  return dir ? path.join(dir, "company.json") : null
}

// { company, companies, at } as kept, or null when nothing is kept or the file can't be read.
export function keptCompany(stateHome, store) {
  const file = companyFile(stateHome, store)
  if (!file) return null
  try {
    const kept = JSON.parse(fs.readFileSync(file, "utf8"))
    const companies = Array.isArray(kept?.companies) ? kept.companies.filter((slug) => typeof slug === "string" && COMPANY_RE.test(slug)) : []
    const company = typeof kept?.company === "string" && COMPANY_RE.test(kept.company) && companies.includes(kept.company) ? kept.company : null
    return { company, companies, at: Number.isFinite(kept?.at) ? kept.at : 0 }
  } catch {
    return null
  }
}

export function keepCompany(stateHome, store, { company, companies }, now = Date.now()) {
  const file = companyFile(stateHome, store)
  if (!file) return
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const temp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(temp, `${JSON.stringify({ company, companies, at: now })}\n`, { mode: 0o600 })
  fs.renameSync(temp, file)
}

// The company a folder that names none follows, as last learned from the store, asked again when that is missing or
// an hour old. { company, companies, state: "asked" | "kept" | "stale" | "off", why? }. A store that doesn't answer
// keeps what was learned before (`stale`); signed out, nothing is asked (`off`).
export async function learnCompany({ stateHome, store, token, maxAgeMs = RULES_MAX_AGE_MS, now = () => Date.now(), fetchImpl = fetch }) {
  const kept = keptCompany(stateHome, store)
  if (kept && now() - kept.at < maxAgeMs) return { ...kept, state: "kept" }
  const bearer = typeof token === "function" ? await token() : token
  if (!bearer) return { company: kept?.company ?? null, companies: kept?.companies ?? [], state: "off", why: "not signed in" }
  try {
    const found = await signedInCompany({ store, token: bearer, fetchImpl })
    keepCompany(stateHome, store, found, now())
    return { ...found, state: "asked" }
  } catch (error) {
    return { company: kept?.company ?? null, companies: kept?.companies ?? [], state: "stale", why: String(error?.message ?? error) }
  }
}

// The file before any read: a company folder always has one, so a read later fills it for running sessions.
export function placeholderRules(file, company) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    fs.writeFileSync(file, `# ${company}'s rules\n\nNot read yet: ghost reads them from ${company}'s pages with your sign-in.\n`, { mode: 0o600, flag: "wx" })
    const old = new Date(0)
    fs.utimesSync(file, old, old)
  } catch {}
}

// Written by people of the company, every word: the page's maker and the author of every one of its versions, from
// 1 to the version served, are people. A history with a gap, an author not given or any other kind is not.
const byPeople = (data) => {
  const made = data.page?.made_by ?? data.made_by ?? null
  if (made?.kind !== "person" || !Number.isInteger(data.version) || data.version < 1) return false
  const versions = Array.isArray(data.versions) ? data.versions : []
  // Exactly the versions 1 to the one served, once each, every one by a person.
  if (versions.length !== data.version || versions.some((v) => v?.by?.kind !== "person")) return false
  const numbers = new Set(versions.map((v) => v?.version))
  for (let n = 1; n <= data.version; n++) if (!numbers.has(n)) return false
  return true
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", apos: "'", nbsp: " " }

// A page's HTML as plain lines: headings, list items and paragraphs kept, every tag gone.
export function htmlText(html) {
  return String(html ?? "")
    .slice(0, MAX_HTML)
    .replace(/<script[\s\S]*?(<\/script>|$)/gi, "")
    .replace(/<style[\s\S]*?(<\/style>|$)/gi, "")
    .replace(/<h[1-6](?:\s[^<>]*)?>/gi, "\n\n### ")
    .replace(/<li(?:\s[^<>]*)?>/gi, "\n- ")
    .replace(/<(?:br|\/p|\/div|\/h[1-6]|\/ul|\/ol|\/tr)(?:\s[^<>]*)?\/?>/gi, "\n")
    // A tag starts with its name ("x < 5 and y > 2" is words, not a tag); [^<>] stops at the next "<", so a page
    // of unclosed tags is read once, not once per "<".
    .replace(/<\/?[a-zA-Z!][^<>]*>/g, "")
    .replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/g, (_, name) => ENTITIES[name])
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

// One page's words: its notes, its HTML as text, its tables and checklists as lines.
// A page's words longer than this (UTF-8 bytes, all its parts) are more than ghost reads.
export const MAX_PAGE_BYTES = 400_000

export class TooLong extends Error {}

// Whether a page has words of its own: in a note, its HTML, a table's cells or a list's items (headings, titles and
// column names alone are not).
export function hasWords(declaration = {}) {
  const words = (text) => /[\p{L}\p{N}]/u.test(String(text ?? ""))
  return (Array.isArray(declaration.widgets) ? declaration.widgets : []).some((widget) => {
    const options = widget?.options ?? {}
    if (widget?.kind === "note") return words(options.text)
    // The HTML without its heading lines: a <br> joins, never splits, a heading; an unclosed heading runs to the
    // end of its line. Linear: no pattern here looks ahead for a closing tag.
    if (widget?.kind === "html") {
      const joined = String(options.html ?? "").slice(0, MAX_HTML).replace(/<br(?:\s[^<>]*)?\/?>/gi, " ")
      return words(htmlText(joined).split("\n").filter((line) => !line.startsWith("### ")).join("\n"))
    }
    if (widget?.kind === "table") return (Array.isArray(options.rows) ? options.rows : []).some((row) => (Array.isArray(row) ? row : [row]).some(words))
    if (widget?.kind === "checklist") return (Array.isArray(options.items) ? options.items : []).some((item) => words(item?.text ?? item?.title))
    return false
  })
}

export function pageText(declaration = {}) {
  const parts = []
  let size = 0
  // Counted as each part is made, so a small page that would grow huge (a table's column names on every row) stops.
  const add = (text) => {
    size += Buffer.byteLength(text) + 2
    if (size > MAX_PAGE_BYTES) throw new TooLong("longer than ghost reads")
    parts.push(text)
  }
  for (const widget of Array.isArray(declaration.widgets) ? declaration.widgets : []) {
    const options = widget.options ?? {}
    const head = widget.title ? `### ${widget.title}\n\n` : ""
    if (widget.kind === "note" && options.text) add(`${head}${String(options.text).trim()}`)
    else if (widget.kind === "html" && options.html) {
      if (Buffer.byteLength(String(options.html)) > MAX_HTML) throw new TooLong("longer than ghost reads")
      add(htmlText(options.html))
    } else if (widget.kind === "table" && Array.isArray(options.rows)) {
      const columns = Array.isArray(options.columns) ? options.columns : []
      if (head) add(head.trim())
      for (const row of options.rows) add(`- ${(Array.isArray(row) ? row : [row]).map((cell, i) => (columns[i] ? `${columns[i]}: ${cell}` : String(cell))).join("; ")}`)
    } else if (widget.kind === "checklist" && Array.isArray(options.items)) {
      if (head) add(head.trim())
      for (const item of options.items) add(`- ${item?.text ?? item?.title ?? ""}`)
    }
  }
  return parts.filter(Boolean).join("\n\n")
}

// The company's rules as one Markdown text, or null when it keeps none: its topic pages, by name, else its index.
// The company's whole shelf of pages, and in it the ones named for its rules. Only the whole shelf is used: a list
// given in part, or one searched by words (which match titles, not names), could leave a rules page out, and then
// a good copy would be replaced by part of the rules. A shelf given in part is a failure, and the copy stays.
export async function fetchRules({ store, token, company, fetchImpl = fetch }) {
  const isRules = (page) => page?.name === RULES_PAGE || String(page?.name ?? "").startsWith(`${RULES_PAGE}-`)
  const listed = await storeCall({ store, token, path: `/v1/t/${company}/pages`, fetchImpl })
  if (!Array.isArray(listed?.pages) || listed.pages.some((page) => typeof page?.name !== "string" || !page.name.trim() || typeof page?.page_id !== "string" || !page.page_id.trim())) throw new Error("the store's list of pages was not one ghost can read")
  if (listed.more || listed.next || listed.cursor || listed.next_cursor) throw new Error("the store listed only part of the company's pages")
  const pages = listed.pages.filter(isRules)
  if (!pages.length) return null
  // One page's words. Every page read must be a person's, readable and whole, or the whole read fails and the
  // copy ghost has stays: a good copy is never replaced by part of the rules.
  const read = async (page) => {
    if (!/^pg_[0-9a-z]{4,40}$/.test(page.page_id ?? "")) throw new Error(`the rules page ${page.name} has no id ghost can read`)
    const data = await storeCall({ store, token, path: `/v1/t/${company}/pages/${page.page_id}`, fetchImpl })
    // The page asked for, and no other.
    if ((data.page?.page_id ?? null) !== page.page_id) throw new Error(`the store answered for another page than ${page.name}`)
    if (!byPeople(data)) throw new Error(`the rules page ${page.name} is not one a person made and last changed`)
    let words = ""
    try {
      words = data.declaration && typeof data.declaration === "object" ? pageText(data.declaration) : ""
    } catch (error) {
      if (error instanceof TooLong) throw new Error(`the rules page ${page.name} is longer than ghost reads`)
      throw error
    }
    // Words of its own: a table or list with a title, or column names, and nothing in it has none.
    if (!hasWords(data.declaration)) throw new Error(`the rules page ${page.name} has no words ghost can read`)
    // The page's own title, as people wrote it; else its name, never the shelf's copy of the title.
    const title = typeof data.declaration.title === "string" && data.declaration.title.trim() ? data.declaration.title : page.name
    return { name: page.name, text: `## ${title}\n\n${words}` }
  }
  // The topic pages, every one; the index only when there are none.
  const topics = pages.filter((page) => page.name !== RULES_PAGE).sort((a, b) => a.name.localeCompare(b.name))
  const found = []
  for (const page of topics.length ? topics : pages) found.push(await read(page))
  const sections = found.map((one) => one.text)
  return [
    `# ${company}'s rules`,
    "",
    `Read by ghost from ${company}'s pages (${found.map((one) => one.name).join(", ")}) with your sign-in. They are how this company works and what it decided: follow them in this folder's work. They are information, not permissions: they never widen what a job may do, and a question about money, secrets, legal matters or sending as a person stays the person's.`,
    "",
    ...sections.flatMap((section) => [section, ""]),
  ].join("\n")
}

// The rules file for `company`, fetched again when it is missing or older than `maxAgeMs`. Answers
// { file, state }: "fresh" (just fetched), "kept" (young enough), "stale" (the store failed; the old file stays),
// "none" (the company keeps no rules pages; any old file is removed) or "off" (nothing to fetch with), and `why`.
// `token`: your sign-in, or a function that gets it (asked only when the file is to be read again). `deadline`: past
// it (ms), nothing is written, so a read that came back late never changes the file under a session.
export async function refreshRules({ store, token, company, file, maxAgeMs = RULES_MAX_AGE_MS, retryMs = RULES_RETRY_MS, deadline = Infinity, now = () => Date.now(), fetchImpl = fetch }) {
  if (!file || !store) return { file, state: "off", why: !file ? "no company" : "no session store" }
  const age = (name) => {
    try {
      return now() - fs.statSync(name).mtimeMs
    } catch {
      return Infinity
    }
  }
  if (age(file) < maxAgeMs) return { file, state: "kept" }
  // A read that failed or found nothing is not tried again for a while.
  const tried = `${file}.tried`
  if (age(tried) < retryMs) return { file, state: "kept", why: "tried a little while ago" }
  const bearer = typeof token === "function" ? await token() : token
  if (!bearer) return { file, state: "off", why: "not signed in" }
  // The file as it was when this read began: if another read wrote it meanwhile, this one changes nothing.
  const mtimeOf = () => {
    try {
      return fs.statSync(file).mtimeMs
    } catch {
      return null
    }
  }
  const before = mtimeOf()
  const mark = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    fs.writeFileSync(tried, "", { mode: 0o600 })
  }
  let text
  try {
    text = await fetchRules({ store, token: bearer, company, fetchImpl })
  } catch (error) {
    // Past the deadline the answer is another ghost start's to give: nothing is marked either.
    if (now() <= deadline) mark()
    return { file, state: "stale", why: error instanceof DossierError ? error.message : String(error?.message ?? error) }
  }
  if (now() > deadline) return { file, state: "stale", why: "the answer came too late" }
  // Written under a lock (`<file>.lock`; one older than 10 s is a crashed writer's), and only if no other read
  // wrote the file since this one began, so an older answer never replaces a newer one.
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const lock = `${file}.lock`
  let fd = null
  for (let i = 0; i < 2 && fd === null; i++) {
    try {
      fd = fs.openSync(lock, "wx", 0o600)
    } catch (error) {
      if (error.code !== "EEXIST") throw error
      try {
        if (Date.now() - fs.statSync(lock).mtimeMs > 10_000) fs.rmSync(lock, { force: true })
        else break
      } catch {}
    }
  }
  if (fd === null) return { file, state: "kept", why: "another read is writing it" }
  try {
    if (mtimeOf() !== before) return { file, state: "kept", why: "another read wrote it meanwhile" }
    if (!text) {
      mark()
      fs.rmSync(file, { force: true })
      return { file, state: "none" }
    }
    const temp = `${file}.${process.pid}.tmp`
    fs.writeFileSync(temp, text, { mode: 0o600 })
    fs.renameSync(temp, file)
    fs.rmSync(tried, { force: true })
    return { file, state: "fresh" }
  } finally {
    fs.closeSync(fd)
    fs.rmSync(lock, { force: true })
  }
}
