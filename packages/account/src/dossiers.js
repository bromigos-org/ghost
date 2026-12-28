// Your company's Dossiers from ghost: list them, open one, write one. A Dossier is a page in your company's
// session store (the agents repository's docs/pages.md); BRODEC shows the company's pages as its Dossiers,
// so one ghost writes is there too, as yours. Through the store's people's port with your own sign-in:
//   GET  <store>/v1/t/<company>/pages?q=        the shelf (lab:read)
//   GET  <store>/v1/t/<company>/pages/<pg_…>    one page: its latest declaration
//   POST <store>/v1/t/<company>/pages           a save (ghosts:send): a new page, or with `page` and `base`
//                                               its next version, widget by widget
// ghost writes a document: one `note` widget of Markdown, laid out to read as a page. A Dossier that already
// has other parts keeps them; ghost writes only its own note (id "ghost"), so a person's edit in between
// stands. What a page reads from its live sources stays in BRODEC; ghost shows its words and parts.

import crypto from "node:crypto"

export const NOTE_ID = "ghost"
export const MAX_TEXT = 20_000
const PAGE_RE = /^pg_[0-9a-hjkmnp-tv-z]{26}$/
const COMPANY_RE = /^[a-z0-9][a-z0-9-]*$/

export class DossierError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

// One request to the store's people's port with your sign-in; its answer, or a DossierError in plain words.
export async function storeCall(options) {
  return call(options)
}

async function call({ store, token, method = "GET", path, body = null, fetchImpl = fetch }) {
  let answer
  try {
    answer = await fetchImpl(`${store}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(20_000),
    })
  } catch (error) {
    throw new DossierError("unreachable", `the session store at ${new URL(store).host} did not answer (${error.cause?.code ?? error.name})`)
  }
  const data = await answer.json().catch(() => ({}))
  if (answer.status === 401) throw new DossierError("signed_out", "the store did not take your sign-in: run ghost login")
  if (answer.status === 403) throw new DossierError("refused", `the store refused: ${data?.error?.message ?? "your sign-in may not do that"}`)
  if (answer.status === 404) throw new DossierError("not_found", "no such Dossier, or not one your account can open")
  if (answer.status === 409) throw new DossierError("conflict", `someone changed it first (${data?.error?.message ?? "a newer version"}): open it again and write again`)
  if (!answer.ok) throw new DossierError(answer.status === 400 ? "refused" : "unreachable", `the store answered ${answer.status}${data?.error?.message ? `: ${data.error.message}` : ""}`)
  return data
}

const checkCompany = (company) => {
  if (!COMPANY_RE.test(company ?? "")) throw new DossierError("bad_request", "name the company: --company <name>, or ghost.json \"company\"")
  return company
}

// The company's Dossiers, pinned first: [{ page_id, title, audience, pinned, version, updated_at, made_by }].
export async function listDossiers({ store, token, company, words = "", fetchImpl }) {
  const q = words.trim() ? `?q=${encodeURIComponent(words.trim())}` : ""
  const data = await call({ store, token, path: `/v1/t/${checkCompany(company)}/pages${q}`, fetchImpl })
  return (Array.isArray(data.pages) ? data.pages : []).map((page) => ({
    page_id: page.page_id,
    title: page.title,
    audience: page.audience,
    pinned: Boolean(page.pinned),
    version: page.version,
    updated_at: page.updated_at,
    made_by: page.made_by ?? null,
  }))
}

// A Dossier by its id, or the first whose title, about line or topics hold all of `ref`'s words.
export async function findDossier({ store, token, company, ref, fetchImpl }) {
  if (PAGE_RE.test(ref)) return ref
  const found = await listDossiers({ store, token, company, words: ref, fetchImpl })
  if (!found.length) throw new DossierError("not_found", `no Dossier of ${company} matches "${ref}"`)
  return found[0].page_id
}

// A new page's name (the store's `[a-z0-9][a-z0-9-]{0,59}`): its title's words and a short random tail, so it
// never lands on another page of the same name.
export const nameOf = (title) => `${String(title).toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50).replace(/-+$/, "") || "dossier"}-${crypto.randomBytes(3).toString("hex")}`

// One Dossier, as readDossier has it.
export async function openDossier({ store, token, company, ref, fetchImpl }) {
  const id = await findDossier({ store, token, company, ref, fetchImpl })
  return readDossier(id, await call({ store, token, path: dossierPath(company, id), fetchImpl }))
}
export const dossierPath = (company, id) => `/v1/t/${checkCompany(company)}/pages/${id}`

// The store's answer as { page_id, title, version, about, layout, widgets, text }, where `text` is it as plain lines.
export function readDossier(id, data) {
  const declaration = data.declaration ?? {}
  const widgets = Array.isArray(declaration.widgets) ? declaration.widgets : []
  const title = declaration.title ?? data.page?.title ?? ""
  const lines = [`# ${title}`]
  if (declaration.about) lines.push("", declaration.about)
  for (const widget of widgets) {
    lines.push("")
    if (widget.kind === "note") lines.push(String(widget.options?.text ?? ""))
    else if (widget.kind === "checklist") {
      if (widget.title) lines.push(`## ${widget.title}`)
      for (const item of widget.options?.items ?? []) lines.push(`- [${item.done ? "x" : " "}] ${item.text ?? item.title ?? ""}`)
    } else lines.push(`[${widget.kind}${widget.title ? `: ${widget.title}` : ""}${widget.source?.name ? ` (live, from ${widget.source.name}; open it in BRODEC)` : ""}]`)
  }
  return { page_id: id, title, version: data.version ?? data.page?.version ?? null, about: declaration.about ?? null, layout: declaration.layout ?? null, widgets, text: lines.join("\n") }
}

// Write a Dossier: a new one with `title`, or the next version of `ref` (its id or words of its title), with
// `text` (Markdown) as ghost's note. Answers the store's { status, page_id, version }.
export async function writeDossier({ store, token, company, title = null, ref = null, text, why = "Written from ghost", audience = "members", key = crypto.randomBytes(16).toString("hex"), fetchImpl }) {
  checkCompany(company)
  const words = String(text ?? "").replace(/\r\n/g, "\n").trim()
  if (!words) throw new DossierError("bad_request", "a Dossier needs words: give the text, or - to read it from standard input")
  if (words.length > MAX_TEXT) throw new DossierError("bad_request", `a Dossier's text is at most ${MAX_TEXT} characters here`)
  const note = { id: NOTE_ID, kind: "note", size: "wide", options: { text: words } }
  let body
  if (ref) {
    const page = await openDossier({ store, token, company, ref, fetchImpl })
    const widgets = page.widgets.some((widget) => widget.id === NOTE_ID) ? page.widgets.map((widget) => (widget.id === NOTE_ID ? { ...widget, options: { ...widget.options, text: words } } : widget)) : [...page.widgets, note]
    body = { schema: 1, key, page: page.page_id, base: page.version, why, title: title ?? page.title, layout: page.layout ?? "document", widgets }
  } else {
    const named = String(title ?? "").trim()
    if (named.length < 3 || named.length > 120) throw new DossierError("bad_request", "a new Dossier needs a title of 3 to 120 characters: --title \"…\"")
    body = { schema: 1, key, name: nameOf(named), home: { kind: "company" }, title: named, audience, pinned: false, why, state: "final", layout: "document", widgets: [note] }
  }
  const saved = await call({ store, token, method: "POST", path: `/v1/t/${company}/pages`, body, fetchImpl })
  return { status: saved.status, page_id: saved.page_id, version: saved.version, screened: saved.screened ?? null }
}
