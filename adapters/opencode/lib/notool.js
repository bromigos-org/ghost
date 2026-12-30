// A job without the tool its work needs, said at once and not after the work (packages/delegate files.js):
//   asked    a brief that wants a file from a job that can't write one is not handed out; the Lead hears the two ways out.
//            Asked again word for word, the job starts, told to give the content in its answer
//   told     a helper that calls a tool its job doesn't have hears once who has it, and to answer with the content
//   mayEnd   a helper whose last write failed is told so before its task counts as done
//   ended    one whose answer says a file was not written: its tasks are open again, and the Lead reads why

import { fileIn, saysUnwritten, whoHas, writesFiles } from "../../../packages/delegate/src/index.js"
import { actionOf, actionsFor, displayName, getJob, policyOf, TOOLS } from "../../../packages/jobs/src/index.js"
import { ghostsNote, ownWords } from "./senders.js"

// OpenCode's words for a tool the job wasn't given and for one it was denied, and ghost's own (lib/permissions.js).
const LACKS = /no tool named|permission denied|is not something the/i

export function createNoTool({ ctx, translator = null, jobs = {}, tasks = null, log = null }) {
  const refused = new Set() // the briefs the Lead was told about, by its session
  const told = new Set() // session + tool
  const failed = new Map() // session -> the write tool whose last call failed
  const tried = new Set() // the sessions of which one failed and none worked after it
  const helper = async (sessionID) => {
    const info = await ctx().session.get({ sessionID }).catch(() => null)
    const meta = (info?.data ?? info)?.metadata?.ghostShift
    return meta?.depth && meta.job && getJob(meta.job) ? meta : null
  }

  async function tell(session, tool, action) {
    const meta = await helper(session)
    if (!meta || actionsFor(policyOf(meta.job, jobs)).includes(action)) return
    const { name } = getJob(meta.job)
    const file = action === "edit"
    const text = `The ${name} has no \`${tool}\` tool, so don't try it again or another way: ${whoHas(action, jobs)} ${/ and /.test(whoHas(action, jobs)) ? "have" : "has"} it. ${file ? "Give the whole content that was to go into the file in your answer, and say plainly that no file was written." : "Do what you can without it, and say in your answer what is left for them."}`
    translator?.expectMessage(session, text, "ghost")
    await ctx().session.prompt({ sessionID: session, text, metadata: ownWords() })
  }

  return {
    // -> { stop: what the Lead hears } or { note: what the job's brief says besides } or {}
    asked(input, sessionID) {
      const file = !writesFiles(input.job, jobs) && fileIn(input)
      if (!file) return {}
      const key = JSON.stringify([sessionID, input.job, input.goal, input.deliverable, input.scope])
      const { name } = getJob(input.job)
      if (refused.delete(key)) return { note: `You have no tool to write files. Give the whole content of ${file} in your answer; no file is expected from you.` }
      refused.add(key)
      return {
        stop: `the ${name} can't write files, and this brief asks for ${file}. Either hand it to a job that may: ${whoHas("edit", jobs)}. Or ask the ${name} for the whole content in its answer (say so in the deliverable), and have it saved from there. If no file is meant, send the same brief again: it starts then.`,
      }
    },
    seen({ type, session, data }) {
      if (type !== "tool.finished" || !data?.tool) return
      const action = actionOf(data.tool)
      if (action === "edit") data.ok ? (failed.delete(session), tried.delete(session)) : (failed.set(session, data.tool), tried.add(session))
      if (data.ok || !Object.hasOwn(TOOLS, action) || !LACKS.test(data.error ?? "") || told.has(`${session} ${action}`)) return
      told.add(`${session} ${action}`)
      void tell(session, data.tool, action).catch((error) => console.error(`ghost: a job was not told which tool it lacks: ${error.message}`))
    },
    // Before a task is marked done: why not, or null. Once: a write it only tried on the way doesn't hold it for good.
    mayEnd(session, note) {
      const tool = failed.get(session)
      failed.delete(session)
      if (!tool && !saysUnwritten(note, { tried: tried.has(session) })) return null
      return `Not marked done: ${tool ? `your last \`${tool}\` call failed` : "you say a file was not written"}. If the task is that file, write it, or release the task and give the content in your answer. If the file is no part of the task, mark it done again${tool ? "" : " without that note"}.`
    },
    // A helper's run is over.
    async ended(session) {
      const answer = translator?.lastText?.(session)
      const unwritten = saysUnwritten(answer, { tried: tried.has(session) })
      failed.delete(session)
      tried.delete(session)
      if (!unwritten) return
      const meta = await helper(session)
      if (!meta?.caller) return
      const open = (await tasks?.reopen(meta.caller, session)) ?? []
      const name = displayName(meta.job, null, { name: meta.name })
      const said = `Its answer says that a file was not written${open.length ? `, so ${open.map(({ title }) => `"${title}"`).join(", ")} ${open.length > 1 ? "are" : "is"} open again on the list` : ""}.`
      await log?.emit(session, "note", { text: `${name}: ${said}` }, { actor: "ghost" }).catch(() => {})
      await ctx().session.synthetic(ghostsNote(meta.caller, `ghost: ${name} (session ${session}): ${said} Don't count it as done, on the task list or your own: have the content saved by a job that may write (${whoHas("edit", jobs)}), and look that the file is there.`, { name, job: meta.job, session, said, quiet: true }))
    },
  }
}
