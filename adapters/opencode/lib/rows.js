// Where a session's messages are on OpenCode's screen, so ghost can draw each one's badge there (tui.jsx): OpenCode gives
// plugins no slot for a message. ghost knows a row by the very text of a message in the session, never by its looks alone;
// a row it doesn't find stays as OpenCode draws it, and that says who wrote it too (senders.js, `description`).
// Pure: it reads any tree of { getChildren(), plainText, parent } nodes, as OpenTUI's renderables are.
import { sentBy } from "./senders.js"

const children = (node) => node?.getChildren?.() ?? []

function texts(node, wanted, found, depth = 0) {
  if (!node || depth > 60 || typeof node.placeholder === "string") return found
  if (typeof node.plainText === "string" && wanted.has(node.plainText)) found.push(node)
  for (const child of children(node)) texts(child, wanted, found, depth + 1)
  return found
}

// [{ message, sent, node }]: the newest messages first. `node` is the row's own box: the person's words' box, or the box around
// OpenCode's one line for a message somebody else sent. Two messages with the same words are told apart by their order.
export function messageRows(root, messages) {
  const byText = new Map()
  for (const message of messages) {
    const sent = message.type === "synthetic" ? sentBy(message.metadata) : null
    const text = sent ? message.description : message.type === "user" ? message.text : null
    if (typeof text !== "string" || !text.trim()) continue
    byText.set(text, [...(byText.get(text) ?? []), { message, sent }])
  }
  const rows = []
  for (const node of texts(root, byText, []).reverse()) {
    const next = byText.get(node.plainText).at(-1)
    // OpenCode's line for somebody else's: an icon and the text in a row, in a box of their own. The person's: the text in a
    // box, in a box with a bar on its left.
    const row = next && (next.sent ? node.parent?.parent : node.parent)
    if (!row || (next.sent ? children(node.parent).length !== 2 : !children(row.parent).includes(row) || !barred(row.parent))) continue
    byText.get(node.plainText).pop()
    rows.push({ ...next, node: row })
  }
  return rows
}

// [{ message, node, text }]: OpenCode's one line for a job that ended ("↳ Scout finished · Scout · Finn · How to attach…"),
// newest first. It is cut to the screen's width, so what it starts with has to do; `text` is the node that holds it.
export function endRows(root, messages) {
  const ends = messages.filter((message) => message.type === "synthetic" && message.metadata?.source === "subagent" && message.description)
  if (!ends.length) return []
  const rows = []
  const nodes = all(root, (node) => /^[↳!] /.test(node.plainText ?? ""), [])
  for (const node of nodes.reverse()) {
    const said = /^[↳!] .+? (?:finished|failed|cancelled|\w+)(?: · (.*?)…?)?$/su.exec(node.plainText)?.[1]
    const at = said === undefined ? -1 : ends.findLastIndex((message) => message.description.startsWith(said.trimEnd()))
    if (at < 0 || !node.parent) continue
    rows.push({ message: ends.splice(at, 1)[0], node: node.parent, text: node })
  }
  return rows
}

function all(node, fits, found, depth = 0) {
  if (!node || depth > 60 || typeof node.placeholder === "string") return found
  if (typeof node.plainText === "string" && fits(node)) found.push(node)
  for (const child of children(node)) all(child, fits, found, depth + 1)
  return found
}

export const barred = (node) => Array.isArray(node?.border) && node.border.length === 1 && node.border[0] === "left"
