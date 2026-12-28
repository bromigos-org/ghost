// "Will something wake this session?" One question for whatever wants to act on a session that has gone quiet (the todo
// reminder of opencode-layer). Who can start work that ends in a message to a session answers it (adapters/opencode
// hub.js). The answers are the process's: OpenCode loads each plugin by itself, and all run in one process.

const answers = (globalThis[Symbol.for("ghost-shift.wakes")] ??= new Set())

// answer(session) -> what it waits for, in a few words, or null. Returns a function that takes the answer out again.
export function answersWakes(answer) {
  answers.add(answer)
  return () => void answers.delete(answer)
}

// What will wake the session, or null.
export function somethingWakes(session) {
  for (const answer of answers) {
    try {
      const waits = answer(session)
      if (waits) return waits
    } catch {
      // One that can't tell says nothing.
    }
  }
  return null
}
