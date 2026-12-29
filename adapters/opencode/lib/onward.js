// The `continue_job` tool: more words to a job this session handed out. Its session is still there with all it found, so
// a result with gaps is finished by the one who began it, not begun again by another. OpenCode tells the caller of a
// child's every later round of work, as of its first (2.4.5, the subagent tool's own text); a job that is no child is
// brought back by lib/relay.js.

import fs from "node:fs"
import { fromAgentId, getJob, POLICIES } from "../../../packages/jobs/src/index.js"
import { ownWords } from "./senders.js"

export const CONTINUE_TOOL = "continue_job"
export const CONTINUE_DESCRIPTION =
  "Go on with a job you handed out: it still has everything it read and found. For an answer with gaps, one ended by its time, or a question about its result. Prefer this over a new order for the same work, and over dropping it. Its new answer comes back to you like the first."
export const CONTINUE_INPUT = {
  type: "object",
  properties: {
    session: { type: "string", description: "The job's session id, from the delegate tool's answer or from the message that brought its result." },
    text: { type: "string", description: "What is still missing or wrong, and what you want back. It knows its brief; don't repeat it." },
  },
  required: ["session", "text"],
  additionalProperties: false,
}

export async function continueJob({ ctx, children, relay, translator, log, rank = () => 0 }, { session, text }, { sessionID, agent }) {
  const no = (why) => ({ content: `Not continued: ${why}` })
  const caller = fromAgentId(String(agent ?? ""))?.job
  if (caller && !POLICIES[getJob(caller)?.policy]?.delegate) return no("only the Lead hands out work.")
  if (typeof text !== "string" || text.trim().length < 3) return no("say what is still missing.")
  const found = await ctx.session.get({ sessionID: String(session ?? "").trim() }).catch(() => null)
  const job = found?.data ?? found
  const { ghostShift: meta } = job?.metadata ?? {}
  if (!meta?.job || meta.caller !== sessionID) return no(`${session} is no job this session handed out. The delegate tool's answer and the message with a job's result name its session.`)
  const name = `the ${getJob(meta.job)?.name ?? meta.job}${meta.name ? ` ${meta.name}` : ""}`
  if (meta.worktree && !fs.existsSync(meta.worktree)) return no(`${name}'s worktree ${meta.worktree} is gone. Hand out a new job${meta.branch ? `; its commits are on ${meta.branch} if that branch is still there` : ""}.`)
  const said = `More on your brief from the ${getJob("lead").name}:\n\n${text.trim()}\n\nYou still have what you read and found; don't do it again. Answer with the whole deliverable, what was missing included, and say what is still open.`
  const send = async () => {
    await log?.emit(sessionID, "job.continued", { child: job.id, job: meta.job, name: meta.name ?? null, text: text.trim() }).catch(() => {})
    translator?.expectMessage(job.id, said, "ghost")
    await ctx.session.prompt({ sessionID: job.id, text: said, metadata: ownWords(getJob("lead").name) })
    return job.id
  }
  if (children.callerOf(job.id)) {
    await send()
    return { content: `${name[0].toUpperCase()}${name.slice(1)} is still at it and reads this next. Its answer comes back here as before.` }
  }
  const start = () => {
    // Its end is written down, or its answer brought back, as at its first run.
    const tree = meta.worktree ? { directory: meta.worktree, branch: meta.branch } : null
    if (tree) (job.parentID ? relay?.note(job.id, { caller: sessionID, tree }) : relay?.watch(job.id, { caller: sessionID, name, from: `${getJob(meta.job)?.name}${meta.name ? ` · ${meta.name}` : ""}`, job: meta.job, tree }))
    return send()
  }
  const admitted = children.admit(sessionID, start, { model: meta.model ?? null, rank: rank(sessionID) })
  if (admitted.queued) return { content: `${name[0].toUpperCase()}${name.slice(1)} goes on when one of the ${admitted.running} jobs running on its model finishes${admitted.minutes ? `, in about ${admitted.minutes} min` : ""}. Its answer comes back here.` }
  await admitted.started
  return { content: `${name[0].toUpperCase()}${name.slice(1)} goes on (session ${job.id}). Its answer comes back here when it finishes; carry on meanwhile or end your turn.` }
}
