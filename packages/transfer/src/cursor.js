// Cursor's agent keeps a plain transcript of each chat: one JSON line per message,
// <~/.cursor>/projects/<project>/agent-transcripts/<id>/<id>.jsonl (older versions: <id>.jsonl).
// A message line is { role: "user" | "assistant" | "tool", message: { content: [part] } }: one
// { type: "text", text } part first (its reasoning is written into that text), then a { type: "tool_use",
// name, input } part per call. Other lines are { type: "metadata", metadata: { overview } } (the first line)
// and { type: "turn_ended", status, error }. Cursor writes no system line, no tool result and no time. The
// project folder's name is Cursor's lossy spelling of the workspace path (every other character than a
// letter or digit made a dash), so it is never turned back into a path. A subagent's transcript,
// <id>/subagents/<sub-id>.jsonl, belongs to its parent's chat.
// Shape: Cursor's own writer, @cursor/sdk 1.7.0 dist/esm/858.js (TranscriptStore), recorded in
// test/cursor-sdk-transcript-writer.json, read 2026-12-23. The <user_query> wrapper is the editor's
// (cursor-history 0.19.1, MIT, dist/core/store-stack/merge.js:18-21).
// Cursor's SQLite stores (its editor's state.vscdb, which also holds its sign-in, and chats/*/store.db)
// are never opened.
export const CURSOR = "cursor"

// The person's words: Cursor wraps a prompt it sends in <user_query>; the wrapper is not the person's.
export const unwrapQuery = (text) => /^\s*<user_query>\s*([\s\S]*?)\s*<\/user_query>\s*$/i.exec(text)?.[1] ?? text

// A conversation line's role and parts, or null for anything that is not one: Cursor's metadata and
// turn_ended lines, a tool line, and what Cursor never writes (a system line, an unknown role, content that
// is not a list).
export function cursorMessage(record) {
  if (!record || typeof record !== "object" || Array.isArray(record)) return null
  if (record.role !== "user" && record.role !== "assistant") return null
  const content = record.message?.content
  if (!Array.isArray(content)) return null
  const text = content.filter((part) => part?.type === "text" && typeof part.text === "string").map((part) => part.text).join("")
  const tools = content.filter((part) => part?.type === "tool_use" && typeof part.name === "string")
  return { role: record.role, text: record.role === "user" ? unwrapQuery(text) : text, tools }
}
