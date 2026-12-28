// The session a ghost's screen was opened for (`ghost FOLDER --session ID`, GHOST_OPENED in bin/ghost.mjs). OpenCode makes
// it only when something is said in it; a program's message may be that (engine.js), and the screen then goes there.

export function openedFor(env = process.env) {
  try {
    const { session, folder } = JSON.parse(env.GHOST_OPENED)
    return typeof session === "string" && typeof folder === "string" ? { session, folder } : null
  } catch {
    return null
  }
}

// Whether the screen goes to a session just made: the one it was opened for, from the home screen, and never away from
// something half typed there. Sent, that text goes into the same session.
export const goesThere = ({ opened, session, route, draft }) => Boolean(opened && session === opened.session && route?.type === "home" && !draft?.trim())
