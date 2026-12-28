// Whose ask a job is, for its place in line (lib/children.js), read from the caller's log, so it holds after a restart:
//   2  the person's: handed out in the turn their message began
//   1  what follows from it in later turns: a check, the next step once a job is back
//   0  a program's: the message the session works on is not the person's
import { programAtWork } from "../../../packages/account/src/said.js"

export function rankOf(events) {
  if (programAtWork(events)) return 0
  const inboxes = new Set()
  let direct = true
  for (const { type, actor, data } of events) {
    if (type === "message.user" && actor !== "ghost") {
      if (data?.inbox) inboxes.add(data.inbox)
      else direct = true
    } else if (type === "message.taken" && data?.read && inboxes.has(data.inbox)) direct = true
    else if (type === "run.ended") direct = false
  }
  return direct ? 2 : 1
}
