// How many delegated jobs run at once for one caller: at most `max` (ghost.json `delegation.maxChildren`,
// default 3). A delegate call past the cap waits in line and starts, in order, when one of the caller's
// running jobs finishes its run. A slot is taken before anything is awaited, so several delegate calls in
// one reply cannot all slip under the cap.

export const DEFAULT_MAX_CHILDREN = 3

export function maxChildren(delegation) {
  const value = delegation?.maxChildren
  return Number.isInteger(value) && value >= 1 ? value : DEFAULT_MAX_CHILDREN
}

export function createChildren({ max = DEFAULT_MAX_CHILDREN, onError = () => {} } = {}) {
  const running = new Map() // caller -> Set of child ids (or a slot's placeholder while it starts)
  const waiting = new Map() // caller -> [start]
  const callerOf = new Map() // child -> caller

  const slots = (caller) => {
    if (!running.has(caller)) running.set(caller, new Set())
    return running.get(caller)
  }

  // start() creates and prompts the child and resolves to its id.
  function launch(caller, start) {
    const placeholder = Symbol("starting")
    slots(caller).add(placeholder)
    return start().then(
      (child) => {
        slots(caller).delete(placeholder)
        if (child) {
          slots(caller).add(child)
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
    const line = waiting.get(caller)
    while (line?.length && slots(caller).size < max) {
      const start = line.shift()
      launch(caller, start).catch(onError)
    }
  }

  return {
    max,
    // -> { started: Promise<child id> } or { queued: its place in line (1 = next) }
    admit(caller, start) {
      if (slots(caller).size < max) return { started: launch(caller, start) }
      if (!waiting.has(caller)) waiting.set(caller, [])
      waiting.get(caller).push(start)
      return { queued: waiting.get(caller).length }
    },
    running: (caller) => slots(caller).size,
    queued: (caller) => waiting.get(caller)?.length ?? 0,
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
