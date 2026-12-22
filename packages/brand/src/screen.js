// Finding OpenCode's own home-screen wordmark among the TUI's parts, so ghost can put its start screen there
// (adapters/opencode/tui.jsx). OpenCode gives plugins no slot for it; ghost recognises it by its drawing. Pure: it
// reads any tree of { getChildren(), plainText, height, width } nodes, as OpenTUI's renderables are.

// OpenCode 2.4.5's wordmark, its left half's top row with the spaces taken out ("█▀▀█ █▀▀█ █▀▀█ █▀▀▄").
export const WORDMARK = "█▀▀██▀▀██▀▀██▀▀▄"
// What the wordmark is drawn with: block glyphs and spaces, nothing else (its own markers _ ^ ~ included).
const DRAWING = /^[\s█▀▄_^~]*$/

export function textOf(node, depth = 0) {
  if (!node || depth > 8) return ""
  const own = typeof node.plainText === "string" ? node.plainText : ""
  return own + (node.getChildren?.() ?? []).map((child) => textOf(child, depth + 1)).join("")
}

// The node and its parents first, then its children, depth first.
export function findNode(node, test, depth = 0) {
  if (!node || depth > 40) return null
  if (test(node)) return node
  for (const child of node.getChildren?.() ?? []) {
    const found = findNode(child, test, depth + 1)
    if (found) return found
  }
  return null
}

// A part a person types in or moves to (a prompt, even an empty one, whose words are its placeholder): never inside it.
// A tree deeper than ghost looks counts as holding one: what it can't see, it doesn't hide.
const control = (node, depth = 0) =>
  !!node && (depth > 8 || typeof node.placeholder === "string" || node.focusable === true || (node.getChildren?.() ?? []).some((child) => control(child, depth + 1)))

// The wordmark's own box: three to five rows, about the wordmark's width (39 in 2.4.5), drawn with block glyphs only,
// holding its drawing. Never a box around it that holds anything else (words, a prompt).
export function isWordmark(node) {
  if (!(node?.height >= 3 && node.height <= 5 && node.width > 0 && node.width <= 45)) return false
  if (!(node.getChildren?.() ?? []).length || control(node)) return false
  const text = textOf(node)
  return DRAWING.test(text) && text.replace(/\s/g, "").includes(WORDMARK)
}

export const findWordmark = (root) => findNode(root, isWordmark)
