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

const COUNTS = /^\d+ (?:command|edit|thought|read|tool|instruction)s?(?:, \d+ (?:command|edit|thought|read|tool|instruction)s?)*$/
// [{ run, node, text }]: OpenCode's one line for a run of tool calls ("1 command, 73 tools"), by its count, newest first.
// `runs`: doing.js's activityRuns.
export function activityRows(root, runs) {
  const left = [...runs]
  const rows = []
  for (const text of all(root, (node) => COUNTS.test(node.plainText), []).reverse()) {
    const at = left.findLastIndex((run) => run.label === text.plainText)
    if (at < 0 || !text.parent) continue
    rows.push({ run: left[at], node: text.parent, text })
    left.length = at // what stands above it on the screen came before it
  }
  return rows
}

// [{ message, node, parts }]: where OpenCode says it made the conversation shorter, newest first: its heading and, below it,
// the whole summary. `node` is the box around both, `parts` what is in it.
export function compactionRows(root, messages) {
  const left = messages.filter((message) => message.type === "compaction" && message.status !== "failed")
  if (!left.length) return []
  const rows = []
  for (const text of all(root, (node) => /^(?:Provider compaction|Compaction)$/.test(node.plainText), []).reverse()) {
    const node = text.parent?.parent?.parent
    const message = node && left.pop()
    if (message) rows.push({ message, node, parts: children(node) })
  }
  return rows
}

// The row that ends an answer ("Lead · gpt-6 · 24s"), or null: OpenCode names the answer's first row by its message, or by its
// part, and the last line is the first after it that starts with who answered.
export function answerEnd(root, message) {
  const named = (id) => typeof id === "string" && (id === message.id || id.startsWith(`session-part:${message.id}:`))
  const first = find(root, (node) => named(node.id))
  const rows = children(first?.parent)
  const signed = `${String(message.agent ?? "").toLowerCase()} · `
  for (const row of rows.slice(rows.indexOf(first))) if (find(row, (node) => typeof node.plainText === "string" && node.plainText.toLowerCase().startsWith(signed))) return row
  return null
}

function find(node, fits, depth = 0) {
  if (!node || depth > 60 || typeof node.placeholder === "string") return null
  if (fits(node)) return node
  for (const child of children(node)) {
    const found = find(child, fits, depth + 1)
    if (found) return found
  }
  return null
}

// OpenCode's text of a message, in Markdown: the nodes whose words ghost may change (refs.js).
export function markdowns(node, found = [], depth = 0) {
  if (!node || depth > 60 || typeof node.placeholder === "string") return found
  if (typeof node.rerunInlineHook === "function") found.push(node)
  else for (const child of children(node)) markdowns(child, found, depth + 1)
  return found
}

function all(node, fits, found, depth = 0) {
  if (!node || depth > 60 || typeof node.placeholder === "string") return found
  if (typeof node.plainText === "string" && fits(node)) found.push(node)
  for (const child of children(node)) all(child, fits, found, depth + 1)
  return found
}

export const barred = (node) => Array.isArray(node?.border) && node.border.length === 1 && node.border[0] === "left"
