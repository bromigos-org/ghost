// Importing a session file kept outside Claude Code's and Codex's own folders (`ghost import <file>`): the
// import (a scrubbed bundle for the company, then the target), with a record per company of what was
// imported where, so the same session is not imported into the same place twice. The sessions in those
// folders need no import: ghost mirrors them by itself (mirror.js).

import path from "node:path"
import { leftoverSecrets, makeBundle } from "./bundle.js"
import { CURSOR, cursorId } from "./cursor.js"
import { idOfFile, refOf, TOOL_NAMES } from "./discover.js"
import { detectTool, readSession } from "./read.js"
import { toClaudeCode, toCodex, toGhostText } from "./write.js"

const OUT = { "claude-code": toClaudeCode, codex: toCodex }

// Where a session was imported to before, for this company: the newest record for that target, or null.
export function importedTo(store, company, ref, to) {
  if (!company || !ref) return null
  const entries = store.imported(company)[ref] ?? []
  return entries.filter((entry) => entry.to === to).at(-1) ?? null
}

// The newest record of any import of a session, for listing it as imported (null: not imported).
export function importedAny(imports, ref) {
  const entries = imports?.[ref] ?? []
  return entries.find((entry) => entry.to === "ghost") ?? entries.at(-1) ?? null
}

// { file, tool?, company, store, to ("ghost" | "claude-code" | "codex"), folder, ask?, again?, codexProvider?,
//   startSession(params) }
//   -> { already } when it was imported there before (and `again` is not set), else { bundle, saved, entry,
//      started?, written? }
export async function openSession({ file, tool, company, store, to = "ghost", folder, ask, again = false, codexProvider, startSession }) {
  const from = tool ?? detectTool(file)
  // A Cursor transcript's whole name is its id (cursor.js), which need not be a UUID.
  const name = path.basename(file)
  const fileId = from === CURSOR ? (name.endsWith(".jsonl") ? cursorId(name.slice(0, -6)) : null) : idOfFile(file)
  let ref = fileId && from ? refOf(from, fileId) : null
  if (!again) {
    const already = importedTo(store, company, ref, to)
    if (already) return { already, ref }
  }
  const history = readSession(file, from)
  if (!ref && history.source.id) {
    ref = refOf(from, from === CURSOR ? String(history.source.id) : String(history.source.id).toLowerCase())
    const already = again ? null : importedTo(store, company, ref, to)
    if (already) return { already, ref }
  }
  const bundle = makeBundle(history, { company })
  const left = leftoverSecrets(bundle)
  if (left.length) throw Object.assign(new Error(`not written: ${left.join("; ")}`), { code: "secret_left" })
  const saved = store.save(bundle)
  const at = new Date().toISOString()
  let entry
  let started = null
  let written = null
  if (to === "ghost") {
    const goal = bundle.brief.goal ? `: ${bundle.brief.goal}` : ""
    // Another tool's history is that tool's words, not the person's.
    const tool = TOOL_NAMES[bundle.source.tool]
    started = await startSession({ folder: path.resolve(folder), job: "lead", mode: "ask", title: `Imported from ${TOOL_NAMES[bundle.source.tool] ?? bundle.source.tool}${goal}`.slice(0, 80), text: toGhostText(bundle, ask), ...(tool ? { by: tool, sender: "session" } : {}) })
    entry = { to, bundle: bundle.id, session: started.session, at }
  } else {
    written = OUT[to](bundle, { cwd: path.resolve(folder), ...(codexProvider ? { modelProvider: codexProvider } : {}) })
    entry = { to, bundle: bundle.id, session: written.session, at }
  }
  if (ref) store.markImported(company, ref, entry)
  return { bundle, saved, entry, started, written, ref }
}
