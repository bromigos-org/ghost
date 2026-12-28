// The answer to exactly one message, from the ghost session's own events (nothing is polled, no screen is read):
//   steer.received { steer: { id } }   the message, by the id it was sent with
//   message.user { by, inbox }         where it waits; a session's messages from programs come in the order they were sent
//   message.taken { inbox }            the model has it now
//   message.assistant …                what it says from there on, until its turn ends
// A turn that breaks off goes on by itself when its model's plan ran out (another one takes over), so an end that isn't a
// success counts only when nothing follows it for `graceMs`.

import { followEvents } from "../../control/src/index.js"

const GRACE_MS = 8000

// message: { id, to, after, started? } (started: it opened its session). Resolves with
//   { text, outcome, shared, at }   text: the last thing said in that turn (null: nothing); shared: another message came into
//                                   the same turn, so the answer may be to both
//   { gone: true }                  taken back before the model had it, or `signal` ended the wait
// onStage(stage) hears "waiting", "working", "asks" (it waits for the person's yes or answer).
export function followAnswer(eventsDir, message, { signal, onStage = () => {}, graceMs = GRACE_MS } = {}) {
  return new Promise((resolve) => {
    const own = new AbortController()
    const queue = message.started ? [message.id] : []
    let inbox = null
    let reading = false
    let text = null
    let shared = false
    let ending = null
    const done = (result) => {
      clearTimeout(ending)
      own.abort()
      resolve(result)
    }
    if (signal?.aborted) return done({ gone: true })
    signal?.addEventListener("abort", () => done({ gone: true }), { once: true })
    const take = () => {
      reading = true
      onStage("working")
    }
    const on = ({ type, data = {}, at }) => {
      if (type === "steer.received") {
        if (data.steer?.kind === "message" && data.steer.by) queue.push(data.steer.id)
      } else if (type === "message.user") {
        if (data.by && queue.shift() === message.id) {
          inbox = data.inbox ?? null
          onStage("waiting")
          if (!inbox) take()
        } else if (reading) shared = true
      } else if (type === "message.taken") {
        if (inbox && data.inbox === inbox) data.read === false ? done({ gone: true }) : take()
      } else if (!reading) return
      else if (type === "message.assistant") text = data.text
      else if (type === "permission.asked" || type === "question.asked") onStage("asks")
      else if (type === "permission.answered" || type === "question.answered") onStage("working")
      else if (type === "run.started") clearTimeout(ending)
      else if (type === "run.ended") {
        const result = { text, outcome: data.outcome, shared, at, ...(data.error ? { error: data.error } : {}) }
        if (data.outcome === "succeeded" || data.reason === "cut_off") done(result)
        else {
          clearTimeout(ending)
          ending = setTimeout(done, graceMs, result)
        }
      }
    }
    followEvents(eventsDir, message.to, { after: message.after ?? 0, signal: own.signal, onEvent: (event) => own.signal.aborted || on(event) })
  })
}
