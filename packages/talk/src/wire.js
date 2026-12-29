// The company's session store, as the messages here use it (lab.js, thread.js).

export class LabError extends Error {
  constructor(message, status = 0) {
    super(message)
    this.status = status
  }
}

export const storePath = (company, rest) => `/v1/t/${encodeURIComponent(company)}/${rest}`

// What this process writes goes one after the other, whoever writes it: two at once about one session can lock each other out
// in the store.
const writing = new Map() // store -> the last write

// signal(): the abort signal of the moment. A write the store failed at is sent once more; every write here is one it knows
// when it comes again.
export function createWire({ base, token, fetchImpl = fetch, signal }) {
  async function request(method, where, body, { allow = [] } = {}) {
    const bearer = await token()
    if (!bearer) throw new LabError("you are not signed in: `ghost login`", 401)
    let answer
    try {
      answer = await fetchImpl(`${base}${where}`, {
        method,
        headers: { authorization: `Bearer ${bearer}`, accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.any([signal(), AbortSignal.timeout(20_000)]),
      })
    } catch (error) {
      throw new LabError(`the session store at ${new URL(base).host} did not answer (${error.cause?.code ?? error.name})`)
    }
    const said = await answer.json().catch(() => ({}))
    if (!answer.ok && !allow.includes(answer.status)) throw new LabError(said?.say ?? said?.error?.message ?? `the session store answered ${answer.status}`, answer.status)
    return { status: answer.status, body: said }
  }
  return (method, where, body, options) => {
    if (method === "GET") return request(method, where, body, options)
    const next = (writing.get(base) ?? Promise.resolve()).then(() =>
      request(method, where, body, options).catch((error) => {
        if (!(error.status >= 500) || signal().aborted) throw error
        return request(method, where, body, options)
      }),
    )
    writing.set(base, next.catch(() => {}))
    return next
  }
}
