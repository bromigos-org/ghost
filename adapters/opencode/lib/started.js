// "Work I started" in few lines: what moves, or waits for somebody, has its own bar always; those that stand still at the
// same place ("filed, not picked up yet", or live) share one heading and have a line each. Pure: tui.jsx draws the lines.

export const FEW = 3 // up to so many things each has its own bar
export const SHOWN = 4 // titles under a heading until the person opens it

const still = ({ status }) => !status.blocked && ["filed", "live"].includes(status.step)

// items: [{ key, title, at, status: { step, label, blocked } }], oldest first; words(item): what its bar says beside the step;
// open: the headings the person opened. ->
//   { kind: "item", item }            its own bar
//   { kind: "group", key, words }     "6 filed, not picked up yet"
//   { kind: "title", item }           one of them, newest first
//   { kind: "more", key, count, open }
export function workLines(items, { words = () => "", open = new Set() } = {}) {
  if (items.length <= FEW) return items.map((item) => ({ kind: "item", item }))
  const groups = new Map()
  for (const item of items.filter(still)) {
    const key = [item.status.label, words(item)].filter(Boolean).join(", ")
    groups.set(key, [item, ...(groups.get(key) ?? [])])
  }
  const alone = items.filter((item) => !still(item) || groups.get([item.status.label, words(item)].filter(Boolean).join(", ")).length === 1)
  const lines = alone.map((item) => ({ kind: "item", item }))
  for (const [key, same] of groups) {
    if (same.length === 1) continue
    lines.push({ kind: "group", key, words: `${same.length} ${key}` })
    const isOpen = open.has(key)
    // One more than fits is shown rather than counted.
    const shown = isOpen || same.length === SHOWN + 1 ? same : same.slice(0, SHOWN)
    lines.push(...shown.map((item) => ({ kind: "title", item })))
    if (same.length > SHOWN + 1) lines.push({ kind: "more", key, count: same.length - SHOWN, open: isOpen })
  }
  return lines
}
