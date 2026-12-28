// What the person reads for a ticket: its title, where ghost knows it, not its number. The model writes and needs the number.
import { withoutIds } from "./senders.js"

const TICKET = /\b[A-Z][A-Z0-9]{1,11}-[1-9][0-9]{0,8}\b/g

// A line for the screen: no ids, and tickets by their titles (`titleOf(key)` -> its title or null). A title that stands in the
// line already is not said twice, and a ticket without one keeps its number.
export const titled = (text, titleOf) =>
  withoutIds(
    String(text).replace(TICKET, (key) => {
      const title = titleOf(key)
      return title && !String(text).includes(title) ? `“${title}”` : key
    }),
  )

// The titles ghost has at hand, by the ticket's key: of the company's open cards and of the work this session started.
export function ticketTitles(groups = [], items = []) {
  const titles = new Map()
  const add = (key, title) => key && title && title !== key && titles.set(key, title)
  for (const group of groups) for (const card of [...(group.cards ?? []), ...(group.movers ?? []).flatMap((mover) => mover.cards ?? [])]) add(card.ref, card.title)
  for (const item of items) add(item.card, item.title)
  return titles
}
