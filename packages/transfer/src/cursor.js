// Cursor's agent keeps a plain transcript of each chat: one JSON line per message,
// <~/.cursor>/projects/<project>/agent-transcripts/<id>.jsonl, or <id>/<id>.jsonl in a folder of its own.
// A line is { role: "user" | "assistant" | "system", message: { content: [part] } }, a part
// { type: "text", text } or { type: "tool_use", name, input }; an error is { type: "error" }. The project
// folder's name is Cursor's lossy spelling of the workspace path (slashes made dashes), so it is never
// turned back into a path. The transcript keeps no tool results and no times.
// Shape: cursor-history 0.19.1 (MIT), dist/core/store-stack/transcript.js `mapLine` and `extractContent`,
// and dist/core/store-stack/discover.js:469-520 (both layouts), read 2026-12-22.
// Cursor's SQLite stores (its editor's state.vscdb, which also holds its sign-in, and chats/*/store.db)
// are never opened.
export const CURSOR = "cursor"

// The person's words: Cursor wraps a prompt it sends in <user_query>; the wrapper is not the person's.
export const unwrapQuery = (text) => /^\s*<user_query>\s*([\s\S]*?)\s*<\/user_query>\s*$/i.exec(text)?.[1] ?? text

// A message line's role and parts, or null for anything Cursor's transcript does not hold as a message
// (system lines, errors, an unknown role, content that is not a list).
export function cursorMessage(record) {
  if (!record || typeof record !== "object" || Array.isArray(record)) return null
  if (record.role !== "user" && record.role !== "assistant") return null
  const content = record.message?.content
  if (!Array.isArray(content)) return null
  const text = content.filter((part) => part?.type === "text" && typeof part.text === "string").map((part) => part.text).join("")
  const tools = content.filter((part) => part?.type === "tool_use" && typeof part.name === "string")
  return { role: record.role, text: record.role === "user" ? unwrapQuery(text) : text, tools }
}
