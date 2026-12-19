// Accounts connected with `ghost setup accounts`, for `ghost --sandbox`. Their sign-ins and keys are in OpenCode's
// database (ghost.db), which stays outside the box. An API key is read from there here, outside, and only the
// sender (outside.js) puts it on a request; the box's OpenCode has the sender's address and a placeholder.
//
// Plans (ChatGPT, Copilot) sign in with tokens that OpenCode refreshes itself, and are not in the sandbox yet.

import fs from "node:fs"

// Each service: its one address, and how a key goes on a request. The paths a request may take are outside.js's.
export const SERVICES = {
  openai: { url: "https://api.openai.com/v1" },
  anthropic: { url: "https://api.anthropic.com/v1" },
  google: { url: "https://generativelanguage.googleapis.com/v1beta" },
  openrouter: { url: "https://openrouter.ai/api/v1" },
}

// The API key of each of `ids` that has one, from ghost.db, read-only: { keys: { id: key }, problem }. A plan's
// sign-in is not a key and is left out; `problem` says why none could be read at all.
export async function accountKeys(file, ids) {
  const wanted = ids.filter((id) => Object.hasOwn(SERVICES, id))
  if (!wanted.length) return { keys: {}, problem: null }
  if (!fs.existsSync(file)) return { keys: {}, problem: "ghost.db isn't there" }
  const { DatabaseSync } = await import("node:sqlite")
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    // The active sign-in of each, as OpenCode uses it: when that is a plan, the account is a plan, whatever older
    // keys are kept beside it.
    const rows = db.prepare("SELECT integration_id AS id, value FROM credential WHERE active = 1 AND integration_id IN (" + wanted.map(() => "?").join(",") + ") ORDER BY time_updated DESC").all(...wanted)
    const keys = {}
    for (const row of rows) {
      if (keys[row.id]) continue
      let value
      try {
        value = JSON.parse(row.value)
      } catch {
        continue
      }
      if (value?.type === "key" && typeof value.key === "string" && value.key.trim()) keys[row.id] = value.key.trim()
    }
    return { keys, problem: null }
  } catch {
    return { keys: {}, problem: "ghost.db couldn't be read" }
  } finally {
    db.close()
  }
}

// The routes the sender gets for them: `acct-<id>`, of kind <id>. For ghost's own checks with stand-in services
// (GHOST_TEST=1), GHOST_SANDBOX_ACCOUNT_URL_<ID> moves one to an address on this computer (127.0.0.1); a key never
// goes to another host because of it, and without GHOST_TEST it is not read at all.
export function accountRoutes(keys, env = process.env) {
  return Object.fromEntries(
    Object.entries(keys).map(([id, key]) => {
      const moved = env.GHOST_TEST === "1" ? env[`GHOST_SANDBOX_ACCOUNT_URL_${id.toUpperCase()}`] : null
      const url = moved && /^http:\/\/127\.0\.0\.1:\d+(\/|$)/.test(moved) ? moved.replace(/\/+$/, "") : SERVICES[id].url
      return [`acct-${id}`, { url, key, kind: id }]
    }),
  )
}
