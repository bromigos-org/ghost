// How many delegated jobs run at once for one caller. On your own models, as many as their server carries
// (lib/carry.js); on a plan's model, three. ghost.json's `delegation.maxChildren`, when you set it, is the number for
// every model instead. A job on your ChatGPT or Claude plan takes no place from the jobs on your own model; your own
// models on one server share theirs. A delegate call that finds its model's places taken goes to the next model it may
// run on that has one free (lib/fallover.js `choices`); with none free it waits in line, and starts when a place opens
// on any of them: what the person asked for first (`rank`, lib/asked.js), then in order.
// A place is taken before anything is awaited, so several delegate calls in one reply cannot all slip under the limit.

export const PLAN_PLACES = 3

// The number a person set, or null: then each model has its own.
export function maxChildren(delegation) {
  const value = delegation?.maxChildren
  return Number.isInteger(value) && value >= 1 ? value : null
}

// `max`: a number, or a seat -> its number now. `seat`: a model id -> what its jobs share places on (packages/jobs seatOf).
export function createChildren({ max = PLAN_PLACES, seat = (model) => model, onError = () => {}, now = Date.now } = {}) {
  const running = new Map() // caller -> Map of child id (or a slot's placeholder while it starts) -> { on, since, minutes }
  const waiting = new Map() // caller -> [{ start, picks, rank, minutes }], in the order they start
  const callerOf = new Map() // child -> caller
  const limit = typeof max === "function" ? max : () => max

  const slots = (caller) => {
    if (!running.has(caller)) running.set(caller, new Map())
    return running.get(caller)
  }
  const on = (caller, place) => [...slots(caller).values()].filter((job) => job.on === place)
  const free = (caller, picks) => picks.find(({ model }) => on(caller, seat(model)).length < limit(seat(model)))

  // start(pick) creates and prompts the child on that model and resolves to its id.
  function launch(caller, { start, minutes }, pick) {
    const placeholder = Symbol("starting")
    const slot = { on: seat(pick.model), since: now(), minutes: minutes(pick) }
    slots(caller).set(placeholder, slot)
    return start(pick).then(
      (child) => {
        slots(caller).delete(placeholder)
        if (child) {
          slots(caller).set(child, slot)
          callerOf.set(child, caller)
        } else next(caller)
        return child
      },
      (error) => {
        slots(caller).delete(placeholder)
        next(caller)
        throw error
      },
    )
  }

  function next(caller) {
    const line = waiting.get(caller) ?? []
    for (const job of [...line]) {
      const pick = free(caller, job.picks())
      if (!pick) continue
      line.splice(line.indexOf(job), 1)
      launch(caller, job, pick).catch(onError)
    }
  }

  // About how many minutes until a job in line starts on that model: its running jobs end after what such jobs take, and
  // those ahead take the places that open first. null when one of them is of a kind nobody has timed.
  function waitOn(caller, place, ahead) {
    const left = on(caller, place).map(({ since, minutes }) => (minutes ? Math.max(1, minutes - (now() - since) / 60_000) : null))
    const more = ahead.map((job) => job.minutes(job.picks()[0]))
    if (!left.length || [...left, ...more].some((minutes) => !minutes)) return null
    // Fewer places than jobs there (the number went down): that many must end before the first opens.
    const ends = left.sort((a, b) => a - b).slice(Math.max(0, left.length - limit(place)))
    for (const minutes of more) ends.push(ends.shift() + minutes), ends.sort((a, b) => a - b)
    return Math.ceil(ends[0])
  }

  return {
    seat,
    // How many jobs of one caller may run on this model now.
    max: (model) => limit(seat(model)),
    full: (caller, model) => on(caller, seat(model)).length >= limit(seat(model)),
    // `picks`: () => [{ model, ... }], the models it may run on now, first choice first; asked again for as long as it waits.
    // `model`: the one model, for a job with no other. `minutes`: (pick) => what such a job takes, or null.
    // A higher `rank` waits before a lower one.
    // -> { started: Promise<child id>, pick } or { queued: its place in line for its first choice (1 = next), running: the
    //    jobs on that one, max, minutes: about how long it waits, or null }
    admit(caller, start, { model = null, picks = () => [{ model }], rank = 0, minutes = () => null } = {}) {
      const job = { start, picks, rank, minutes }
      const all = picks()
      const pick = free(caller, all)
      if (pick) return { started: launch(caller, job, pick), pick }
      if (!waiting.has(caller)) waiting.set(caller, [])
      const line = waiting.get(caller)
      const behind = line.findIndex((other) => other.rank < rank)
      line.splice(behind < 0 ? line.length : behind, 0, job)
      const first = seat(all[0].model)
      const same = line.filter((other) => seat(other.picks()[0]?.model) === first)
      const ahead = same.slice(0, same.indexOf(job))
      return { queued: ahead.length + 1, running: on(caller, first).length, max: limit(first), minutes: waitOn(caller, first, ahead) }
    },
    // Whether some caller has every place of this seat in use.
    taken: (place) => [...running.keys()].some((caller) => on(caller, place).length >= limit(place)),
    running: (caller) => slots(caller).size,
    // Whose running job this session is, if it is one.
    callerOf: (child) => callerOf.get(child) ?? null,
    queued: (caller) => waiting.get(caller)?.length ?? 0,
    // Places may have opened without a job ending (a server carries more again, a plan is back): every line is looked at.
    look() {
      for (const caller of waiting.keys()) next(caller)
    },
    // A job went on with another model (its plan ran out, it was stuck): it takes a place there, past the limit if it must.
    moved(child, model) {
      const caller = callerOf.get(child)
      if (caller === undefined) return
      const slot = slots(caller).get(child)
      slots(caller).set(child, { ...slot, on: seat(model) })
      next(caller)
    },
    // A child's run ended (succeeded, failed or interrupted): its slot goes to the next in line. -> its caller
    finished(child) {
      const caller = callerOf.get(child)
      if (caller === undefined) return
      callerOf.delete(child)
      slots(caller).delete(child)
      next(caller)
      return caller
    },
  }
}
