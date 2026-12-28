// What the person reads for a page, a ticket or a session: its title, as a link, never its id. The model writes ids
// ("page:acme/pg_…", "ACME-12") and needs them; the screen looks each one up. Pure, but for `lookup`.
import { IDS, withoutIds } from "./senders.js"

const PAGE = String.raw`(?:page:)?(?:([a-z0-9][a-z0-9-]{0,62})\/)?(pg_[0-9a-z]{20,40})\b`
const TICKET = String.raw`\b([A-Z][A-Z0-9]{1,11}-[1-9][0-9]{0,8})\b`

// "a page:acme/pg_1… and ACME-12" -> [{ text }, { page: { company, id }, text }, { ticket, text }], every character of it once.
export function refsIn(text) {
  const found = []
  let at = 0
  for (const match of String(text).matchAll(new RegExp(`${PAGE}|${TICKET}`, "g"))) {
    if (match.index > at) found.push({ text: text.slice(at, match.index) })
    found.push(match[2] ? { page: { company: match[1] ?? null, id: match[2] }, text: match[0] } : { ticket: match[3], text: match[0] })
    at = match.index + match[0].length
  }
  if (at < text.length) found.push({ text: text.slice(at) })
  return found
}

// titles: { page({ company, id }) -> its title or null, ticket(key) -> its title or null }
// A line for the screen: titles for what has one, a word for what has none ("a page"); a ticket without one keeps its number.
export const titled = (text, titles) =>
  withoutIds(
    refsIn(String(text))
      .map((ref) => {
        const title = ref.page ? titles.page(ref.page) : ref.ticket ? titles.ticket(ref.ticket) : null
        return title && !String(text).includes(title) ? `“${title}”` : ref.text
      })
      .join(""),
  )

export const targetOf = (ref) => (ref.page ? `ghost-page:${ref.page.company ?? ""}/${ref.page.id}` : `ghost-ticket:${ref.ticket}`)
export function refOf(target) {
  const page = /^ghost-page:([a-z0-9-]*)\/(pg_\w+)$/.exec(target ?? "")
  if (page) return { page: { company: page[1] || null, id: page[2] } }
  const ticket = /^ghost-ticket:(.+)$/.exec(target ?? "")
  return ticket ? { ticket: ticket[1] } : null
}

// OpenCode's words of one paragraph ({ text, code?, link?, target? }), with the ids in them as titles. `context`: OpenTUI's
// { conceal, tableCell }; `style`: { fg, attributes } of a link. A command in `code` stays as it is, to be copied.
export function titledSpans(spans, { titles, style = {}, conceal = true, tableCell = false }) {
  if (!conceal) return spans // the source, as written
  const whole = spans.map((span) => span.text).join("")
  return joined(spans).flatMap((span) => {
    if (span.link || span.target) return [span]
    const refs = refsIn(span.code ? span.text.replace(/^`+\s?|\s?`+$/g, "") : span.text)
    const only = refs.length === 1 && !("text" in refs[0] && Object.keys(refs[0]).length === 1)
    if (span.code && !only) return [new RegExp(`^\`*\\s?${IDS.source}\\s?\`*$`, "i").test(span.text) ? { ...span, text: withoutIds(span.text) } : span]
    return refs.flatMap((ref) => {
      const title = ref.page ? titles.page(ref.page) : ref.ticket ? titles.ticket(ref.ticket) : null
      // A title that stands beside its number already is not said twice.
      const text = ref.page ? (title ?? "a page") : ref.ticket ? (title && !whole.includes(title) ? title : ref.text) : withoutIds(ref.text)
      if (!text) return []
      if ((!ref.page && !(ref.ticket && title)) || tableCell) return [{ ...span, text }]
      return [{ ...span, text, fg: style.fg ?? span.fg, attributes: style.attributes ?? span.attributes, target: targetOf(ref) }]
    })
  })
}

// Words cut in two though they look the same ("session " and its id) are one span again, so that an id is seen with them.
function joined(spans) {
  const same = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].every((key) => key === "text" || a[key] === b[key])
  const out = []
  for (const span of spans) {
    if (out.length && !span.code && same(out.at(-1), span)) out[out.length - 1] = { ...span, text: out.at(-1).text + span.text }
    else out.push(span)
  }
  return out
}

// Titles found once and kept: `loadPage({ company, id })` reads a page's from the store; what can't be read stays "a page".
// `changed` is called when one arrived.
export function createTitles({ loadPage = async () => null, tickets = () => new Map(), changed = () => {} } = {}) {
  const pages = new Map()
  return {
    page(ref) {
      const key = `${ref.company ?? ""}/${ref.id}`
      if (!pages.has(key)) {
        pages.set(key, null)
        void Promise.resolve()
          .then(() => loadPage(ref))
          .catch(() => null)
          .then((title) => {
            if (typeof title !== "string" || !title.trim()) return
            pages.set(key, title.trim())
            changed()
          })
      }
      return pages.get(key)
    },
    ticket: (key) => tickets().get(key) ?? null,
  }
}

// The titles ghost has at hand, by the ticket's key: of the company's open cards and of the work this session started.
export function ticketTitles(groups = [], items = []) {
  const titles = new Map()
  const add = (key, title) => key && title && title !== key && titles.set(key, title)
  for (const group of groups) for (const card of [...(group.cards ?? []), ...(group.movers ?? []).flatMap((mover) => mover.cards ?? [])]) add(card.ref, card.title)
  for (const item of items) add(item.card, item.title)
  return titles
}
