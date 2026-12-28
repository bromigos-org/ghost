// Each helper of a session gets a name of its own (packages/jobs helperName): the first of a job the one it is known by
// (Ian), the next ones others (Nora, Felix). A name is given once in a session, so no two helpers there share one, at work
// or done, also after a restart: the names given before are in the session's record (job.delegated).

import { getJob, helperName } from "../../../packages/jobs/src/index.js"

export function createNames({ eventsOf = () => [] } = {}) {
  const given = new Map() // the session that hands work out -> Set of names
  return {
    next(caller, job) {
      // A helper from before helpers had names is shown by its job's.
      if (!given.has(caller)) given.set(caller, new Set(eventsOf(caller).flatMap(({ type, data }) => (type === "job.delegated" ? [data?.name ?? getJob(data?.job)?.character] : []))))
      const name = helperName(job, given.get(caller))
      given.get(caller).add(name)
      return name
    },
  }
}
