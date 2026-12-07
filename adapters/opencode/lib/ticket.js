// The Lead's `ticket` tool: work found in a session becomes a ticket in the company's tracker, through the
// ticket service (packages/tickets). Registered only when ghost.json has "tickets"; the key that opens the
// service comes from the environment ghost started OpenCode with (GHOST_TICKETS_KEY), never from options.

import { TICKET_INPUT, describeResult, fileTicket } from "../../../packages/tickets/src/index.js"

export const TICKET_TOOL = "ticket"

export const TICKET_DESCRIPTION =
  "File one ticket in the company's tracker for work found in this session that should not be done now: a bug, a gap, a follow-up. " +
  "ghost picks the company and project from this folder's repository and says which; when it could be several it gives the options: ask the person once, then call again with `project`. " +
  "Write it for two readers: a title that names the outcome a person would notice (a verb first, no code), the five sections in everyday words for the person who decides, " +
  "then the files, evidence and one exact Done-when check for whoever does the work. Set `ready` only when the person asked for the ticket to go straight to the company's ghosts. One ticket per call."

export { TICKET_INPUT }

export async function ticket(ctx, input, context, { tickets, log, env = process.env, fetchImpl } = {}) {
  const caller = await ctx.session.get({ sessionID: context.sessionID })
  const folder = caller?.location?.directory ?? caller?.data?.location?.directory ?? null
  if (!folder) return { content: "Not filed: this session's folder is not known." }
  const { project, ready, ...fields } = input ?? {}
  const outcome = await fileTicket({
    fields: { ...fields, project },
    folder,
    session: context.sessionID,
    who: "The Lead of a ghost session noticed it while working in this repository.",
    config: tickets,
    key: env.GHOST_TICKETS_KEY ?? "",
    ready: ready === true,
    fetchImpl,
  }).catch((error) => ({ result: "failed", why: error.message }))
  if (["created", "present", "refused", "failed"].includes(outcome.result) && outcome.place) {
    await log
      ?.emit(context.sessionID, "ticket.filed", {
        result: outcome.result,
        company: outcome.place.company,
        project: outcome.place.project,
        ref: outcome.ref ?? null,
        url: outcome.url ?? null,
        title: outcome.title,
        ready: Boolean(outcome.ready),
        why: outcome.why ?? null,
      })
      .catch(() => {})
  }
  return { content: describeResult(outcome) }
}
