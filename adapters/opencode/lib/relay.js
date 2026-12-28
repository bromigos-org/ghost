// A delegated job is OpenCode's child of its caller, and one with a worktree of its own is moved there
// (server.js moveSession): OpenCode brings its answer back to the caller, and ghost only records
// `job.returned` with the worktree and branch (`note`). On an OpenCode that cannot move a session, the job
// runs as a session of the worktree's folder, not a child, and ghost brings its answer back to the caller
// itself when its run ends, the way OpenCode does for a child: the caller's next turn starts with it (`watch`).

import { ownWords } from "./senders.js"

export function createRelay({ ctx, translator, log }) {
  const watched = new Map() // job session -> { caller, name, from, tree }
  const noted = new Map() // child job session in a worktree -> { caller, tree }
  return {
    watch(session, info) {
      watched.set(session, info)
    },
    note(session, info) {
      noted.set(session, info)
    },
    watching: (session) => watched.has(session),
    async ended(session, outcome) {
      const child = noted.get(session)
      if (child) {
        noted.delete(session)
        await log?.emit(child.caller, "job.returned", { child: session, outcome, worktree: child.tree.directory, branch: child.tree.branch }).catch(() => {})
        return false
      }
      const info = watched.get(session)
      if (!info) return false
      watched.delete(session)
      const answer = translator?.lastText(session) ?? "(it ended without an answer)"
      const how = outcome === "succeeded" ? "finished" : `ended (${outcome})`
      const text = [
        `Answer from ${info.name} (session ${session}), which ${how}. It worked in its own git worktree ${info.tree.directory}, on the branch ${info.tree.branch}:`,
        "",
        answer,
      ].join("\n")
      translator?.expectMessage(info.caller, text, "ghost")
      await log?.emit(info.caller, "job.returned", { child: session, outcome, worktree: info.tree.directory, branch: info.tree.branch }).catch(() => {})
      await ctx().session.prompt({ sessionID: info.caller, text, metadata: ownWords(info.from) })
      return true
    },
  }
}
