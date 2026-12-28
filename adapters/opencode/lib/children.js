// How many delegated jobs run at once for one caller: at most `max` (ghost.json `delegation.maxChildren`,
// default 3) on one model. A job on your ChatGPT or Claude plan takes no place from the jobs on your own model;
// your own models on one server share theirs. A delegate call past the cap waits in line and starts when one of the
// caller's jobs on that model finishes its run: what the person asked for first (`rank`, lib/asked.js), then in order.
// A slot is taken before anything is awaited, so several delegate calls in one reply cannot all slip under the cap.

export const DEFAULT_MAX_CHILDREN = 3

export function maxChildren(delegation) {
  const value = delegation?.maxChildren
  return Number.isInteger(value) && value >= 1 ? value : DEFAULT_MAX_CHILDREN
}

// `seat`: a model id -> what its jobs share places on (packages/jobs seatOf).
export function createChildren({ max = DEFAULT_MAX_CHILDREN, seat = (model) => model, onError = () => {} } = {}) {
  const running = new Map() // caller -> Map of child id (or a slot's placeholder while it starts) -> seat
  const waiting = new Map() // caller -> [{ start, on, rank }], in the order they start
  const callerOf = new Map() // child -> caller

  const slots = (caller) => {
    if (!running.has(caller)) running.set(caller, new Map())
    return running.get(caller)
  }
  const count = (caller, on) => [...slots(caller).values()].filter((other) => other === on).length

  // start() creates and prompts the child and resolves to its id.
  function launch(caller, { start, on }) {
    const placeholder = Symbol("starting")
    slots(caller).set(placeholder, on)
    return start().then(
      (child) => {
        slots(caller).delete(placeholder)
        if (child) {
          slots(caller).set(child, on)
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
      if (count(caller, job.on) >= max) continue
      line.splice(line.indexOf(job), 1)
      launch(caller, job).catch(onError)
    }
  }

  return {
    max,
    // `model`: the id it runs on; a higher `rank` waits before a lower one.
    // -> { started: Promise<child id> } or { queued: its place in line for that model (1 = next), running: the jobs on it }
    admit(caller, start, { model = null, rank = 0 } = {}) {
      const job = { start, on: seat(model), rank }
      const busy = count(caller, job.on)
      if (busy < max) return { started: launch(caller, job) }
      if (!waiting.has(caller)) waiting.set(caller, [])
      const line = waiting.get(caller)
      const behind = line.findIndex((other) => other.rank < rank)
      line.splice(behind < 0 ? line.length : behind, 0, job)
      return { queued: line.filter((other) => other.on === job.on).indexOf(job) + 1, running: busy }
    },
    running: (caller) => slots(caller).size,
    // Whose running job this session is, if it is one.
    callerOf: (child) => callerOf.get(child) ?? null,
    queued: (caller) => waiting.get(caller)?.length ?? 0,
    // A job went on with another model (its plan ran out, it was stuck): it takes a place there, past the cap if it must.
    moved(child, model) {
      const caller = callerOf.get(child)
      if (caller === undefined) return
      slots(caller).set(child, seat(model))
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
