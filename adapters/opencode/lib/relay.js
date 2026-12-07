// A delegated job in a worktree of its own runs as a session in that folder. OpenCode keeps a child session
// in its parent's folder, so this one is not made a child, and ghost brings its answer back to the caller
// itself when its run ends, the way OpenCode does for a child: the caller's next turn starts with it.

export function createRelay({ ctx, translator, log }) {
  const watched = new Map() // job session -> { caller, name, tree }
  return {
    watch(session, info) {
      watched.set(session, info)
    },
    watching: (session) => watched.has(session),
    async ended(session, outcome) {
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
      await ctx().session.prompt({ sessionID: info.caller, text })
      return true
    },
  }
}
