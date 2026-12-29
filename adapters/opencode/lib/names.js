import { getJob, helperName } from "../../../packages/jobs/src/index.js"
import { folded } from "./crew.js"

// The caller records who it started; each child records its own runs. Keep the last run by
// session ID, not by name: a continued job can come back after its name has been reused.
export function createNames({ eventsOf = () => [], now = Date.now } = {}) {
  const crews = new Map()
  const children = new Map()
  function run(helper, { type, at, data }) {
    if (type === "run.started") helper.state = "working"
    if (type === "run.ended") {
      helper.state = data?.outcome === "succeeded" ? "done" : "failed"
      helper.ended = Date.parse(at)
    }
  }
  function update(crew, { type, data, at }) {
    if (type === "message.assistant") crew.turned = Date.parse(at)
    if (type !== "job.delegated" && type !== "job.continued") return
    const id = data?.child
    const name = data?.name ?? getJob(data?.job)?.character
    if (!id) return crew.legacy.add(name)
    const helper = { name, state: "working", started: Date.parse(at) }
    crew.jobs.set(id, helper)
    children.set(id, helper)
  }
  function load(caller) {
    const crew = { jobs: new Map(), pending: new Set(), legacy: new Set(), turned: 0 }
    for (const event of eventsOf(caller)) update(crew, event)
    for (const [id, helper] of crew.jobs) {
      const last = eventsOf(id).findLast(({ type }) => type === "run.started" || type === "run.ended")
      // A continuation may have been logged before its new run started.
      if (last && Date.parse(last.at) >= helper.started) run(helper, last)
    }
    crews.set(caller, crew)
    return crew
  }
  return {
    seen(event) {
      const helper = children.get(event.session)
      if (helper) run(helper, event)
      const crew = crews.get(event.session)
      if (crew) update(crew, event)
    },
    created(caller, name, id) {
      const crew = crews.get(caller)
      crew.pending.delete(name)
      if (id) update(crew, { type: "job.delegated", data: { child: id, name } })
    },
    next(caller, job) {
      const crew = crews.get(caller) ?? load(caller)
      const used = new Set([...crew.pending, ...crew.legacy])
      const time = now()
      for (const helper of crew.jobs.values()) {
        if (!folded({ ...helper, taken: crew.turned > helper.ended }, time)) used.add(helper.name)
      }
      const name = helperName(job, used)
      crew.pending.add(name) // reserve synchronously across session.create
      return name
    },
  }
}
