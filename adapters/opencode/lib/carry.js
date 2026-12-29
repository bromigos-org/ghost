// How many of a session's jobs run at once on your own models: what their server carries, read from its answers. No
// gateway shows a person's key how many requests a server works on (LiteLLM keeps /metrics and /health/backlog for its
// administrator), but every answer says how fast it was: how long until its first word, and how many tokens a second
// after that. Everybody who uses the server is in those numbers, so when others need it, fewer jobs start here.
//
// Measured 22 to 29 December 2026 on a vLLM server of two small machines, a 4-bit mixture-of-experts model, ten requests
// at once at most, from its own counters in 2,013 windows of five minutes:
//   requests running   2-4   4-6   6-8   8-10
//   tokens/s in all     60    71    77     80
//   tokens/s each       21    15    11      9
//   first word, s      1.6   1.9   2.3    9.5   (the middle one)
// Six write a quarter more than three; from there on nothing is gained, and past eight they wait for each other.

export const START = 6
export const LEAST = 3
export const MOST = 12
export const SLOW = 9 // tokens a second of one answer: one job fewer
const LATE_MS = 10_000 // until its first word: likewise
export const ENOUGH = 12 // at least this fast: one job more, up to START
export const QUICK = 20 // this fast with every place taken: one more, up to MOST
const ANSWERS = 10 // the newest, judged together: one long prompt slows whatever is being written beside it
const WORDS = 30 // tokens; a shorter answer says nothing about speed
const IDLE_MS = 15 * 60_000 // no answer for so long: what was measured is old

export const CARRY_EVENTS = ["session.step.started", "session.step.first-token", "session.step.streamed", "session.step.ended", "session.step.failed"]

const middle = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)]

// `seatOf`: OpenCode's { providerID, id } -> the seat of a model of your own, or null for any other. `taken`: whether a
// session's places there are all in use. `onMore`: called when there are more places than before.
export function createCarry({ seatOf, taken = () => false, onMore = () => {}, now = Date.now }) {
  const seats = new Map() // seat -> { limit, answers: [{ wait, speed }], at }
  const steps = new Map() // message -> { seat, started, first, streamed }

  const of = (seat) => {
    const known = seats.get(seat)
    if (known && now() - known.at < IDLE_MS) return known
    const fresh = { limit: START, answers: [], at: now() }
    seats.set(seat, fresh)
    return fresh
  }

  function judge(seat) {
    const here = of(seat)
    if (here.answers.length < ANSWERS) return
    const speeds = here.answers.flatMap(({ speed }) => speed ?? [])
    const wait = middle(here.answers.map((answer) => answer.wait))
    const speed = speeds.length >= ANSWERS / 3 ? middle(speeds) : null
    const before = here.limit
    if (wait > LATE_MS || (speed !== null && speed < SLOW)) here.limit = Math.max(LEAST, before - 1)
    else if (speed >= ENOUGH && before < START) here.limit++
    else if (speed >= QUICK && before < MOST && taken(seat)) here.limit++
    // The next judgement is of answers given after this one.
    here.answers = []
    if (here.limit > before) onMore()
  }

  return {
    limit: (seat) => of(seat).limit,
    heard({ type, data = {}, created }) {
      const id = data.assistantMessageID
      const at = Number.isFinite(created) ? created : now()
      if (type === "session.step.started") {
        const seat = data.model ? seatOf(data.model) : null
        // OpenCode writes this event with the answer's first word; `started` in it is when the model was asked.
        if (seat) steps.set(id, { seat, started: Number.isFinite(data.started) ? data.started : at })
        return
      }
      const step = steps.get(id)
      if (!step) return
      if (type === "session.step.first-token") step.first = at
      else if (type === "session.step.streamed") step.streamed = at
      else {
        steps.delete(id)
        if (type !== "session.step.ended" || !step.first) return
        const wrote = (data.tokens?.output ?? 0) + (data.tokens?.reasoning ?? 0)
        const seconds = ((step.streamed ?? at) - step.first) / 1000
        const here = of(step.seat)
        here.at = now()
        here.answers.push({ wait: step.first - step.started, speed: wrote >= WORDS && seconds > 0 ? wrote / seconds : null })
        judge(step.seat)
      }
    },
  }
}
