// Your ghost sessions in your company's session store, the one BRODEC reads, under your Bromigos account.
//
// The durable log is the source: each pass reads what every ghost session wrote to its JSON Lines file since
// the last pass, and sends it as the store's device events (POST <store>/v1/t/<company>/own/append, with your
// own token, scope ghosts:send; the agents repository's docs/sessions.md, "Your own sessions"). So nothing is
// lost while the store or the network is down, and a restarted ghost carries on where it stopped.
//
// What goes up, per ghost session (not the Claude Code and Codex sessions ghost mirrors: their own hooks
// register those):
//   session.started -> session.registered { engine: "ghost", engine_session: <uuid>,
//                                           endpoint: { adapter: "ghost", machine_id, pane_id: <session> } }
//   state.changed   -> state.changed { lane: idle | working | needs_you | done, plain } (LANES)
// on the anchor ghost:<machine>/<uuid>, kind "interactive". The uuid is derived from ghost's session id, so
// a session always lands on the same card. Ids and state only: the session's title goes up only with
// "shareTitles": true, and nothing else of what was said or done ever does. The store puts your account on
// every event (the token's), and the first account to open a session owns it.
//
// With "transcripts": true (off by default), each session's words go up too, so you can continue it on another
// of your computers (continue.js): what you typed (`note`) and what ghost answered (`say`), as the store's
// transcript lines for your own session (POST <store>/v1/t/<company>/own/transcript, ghosts:send), which only
// your own account reads back. Scrubbed of secret shapes here and again by the store.
//
// A session's company is the one its folder belongs to (ghost.json "companyFolders", GHOST_COMPANY, then
// "company"); a "personal" session goes nowhere.

import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { attributed, readJsonl, redact } from "../../session/src/index.js"
import { companyResolver, PERSONAL } from "../../transfer/src/mirror.js"

export const ENGINE = "ghost"
export const MAX_BATCH = 50 // the store's cap per batch
export const MAX_BATCH_BYTES = 60 * 1024 // under the store's 64 KB
export const MACHINE_FILE = "/etc/machine-id"
// ghost's state as the store's lane, the words BRODEC's boards group by (working, needs_you, done), and
// the sentence they print.
export const LANES = {
  idle: { lane: "idle", plain: "Waiting for you in ghost." },
  working: { lane: "working", plain: "Working in ghost." },
  blocked: { lane: "needs_you", plain: "Needs you in ghost: a question or a permission." },
  done: { lane: "done", plain: "Finished in ghost." },
}

// What a ghost session offers on every screen, in the words they print.
export const CAPABILITIES = {
  events: { state: "available", say: "Ids and state, from your computer.", open: null },
  transcript: { state: "elsewhere", say: "On your computer, in ghost. It never leaves it.", open: null },
  terminal: { state: "elsewhere", say: "In ghost, in your terminal.", open: null },
  message: { state: "not_enabled", say: "Not enabled yet.", open: null },
  control: { state: "not_enabled", say: "Not enabled.", open: null },
}

const MESSAGES = { state: "available", say: "It reads a message as soon as its turn is over, and the answer comes back.", open: null }

// The store's uuid for a ghost session: the same for the same session on every pass and every computer.
export function sessionUuid(session) {
  const hex = crypto.createHash("sha256").update(`ghost.session.v1|${session}`).digest("hex")
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${((parseInt(hex[16], 16) & 3) | 8).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

// This computer's id for the store, the same one `bromigos ghosts register` uses: a hash of /etc/machine-id,
// never the id itself and never a host name. Without one, a random id made once and kept in `stateDir`.
export function machineId({ file = MACHINE_FILE, stateDir }) {
  try {
    const raw = fs.readFileSync(file, "utf8").slice(0, 128).trim()
    if (raw) return `m${crypto.createHash("sha256").update(`bromigos.ghosts.machine.v1|${raw}`).digest("hex").slice(0, 20)}`
  } catch {}
  const kept = path.join(stateDir, "machine")
  try {
    const got = fs.readFileSync(kept, "utf8").trim()
    if (/^m[0-9a-f]{20}$/.test(got)) return got
  } catch {}
  const made = `m${crypto.randomBytes(10).toString("hex")}`
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  fs.writeFileSync(kept, `${made}\n`, { mode: 0o600 })
  return made
}

const seconds = (at) => {
  const time = new Date(at)
  return Number.isNaN(time.getTime()) ? null : `${time.toISOString().slice(0, 19)}Z`
}
const paneOf = (session) => session.replace(/[^A-Za-z0-9._:%-]/g, "-").replace(/^[^A-Za-z0-9%]+/, "").slice(0, 64) || "ghost"

// The store's events for one session's new log events. `started` is the session.started event (from this
// pass or an earlier one); null when the log has none, so nothing goes up for it yet.
// Nothing is built on an anchor the store would refuse (parseAnchor).
export function storeEvents(events, { started, machine, shareTitles = false, messages = false }) {
  if (!started || started.data?.mirror) return []
  const anchor = checkedAnchor(started.session, machine)
  if (!anchor) return []
  const uuid = parseAnchor(anchor).session
  const session = { anchor, kind: "interactive", origin: "interactive", capabilities: messages ? { ...CAPABILITIES, message: MESSAGES } : CAPABILITIES }
  if (shareTitles) {
    session.share_titles = true
    const title = typeof started.data?.title === "string" ? started.data.title.trim().slice(0, 120) : ""
    if (title) session.title = title
  }
  const out = []
  for (const event of events) {
    const at = seconds(event.at)
    if (!at) continue
    const base = { session, occurred_at: at, actor: { kind: "person", id: "me" }, class: "index" }
    if (event.type === "session.started") {
      // Said once: ghost writes session.started again each time the session is opened, and the store keeps one per key.
      if (event.seq !== started.seq) continue
      out.push({
        ...base,
        type: "session.registered",
        source: { adapter: "interactive", key: `${ENGINE}/${machine}/${uuid}/registered` },
        payload: { engine: ENGINE, engine_session: uuid, endpoint: { adapter: ENGINE, machine_id: machine, pane_id: paneOf(started.session) } },
      })
    } else if (event.type === "state.changed" && LANES[event.data?.state]) {
      out.push({
        ...base,
        type: "state.changed",
        source: { adapter: "interactive", key: `${ENGINE}/${machine}/${uuid}/s${event.seq}` },
        payload: { ...LANES[event.data.state] },
      })
    }
  }
  return out
}

// The place in the log of the event that `sent` was made of; the registration is `first`'s.
const seqOf = (sent, first) => Number(/\/s(\d+)$/.exec(sent.source.key)?.[1] ?? first)

// The store's anchor for one of ghost's sessions on this computer.
export const anchorOf = (session, machine) => `${ENGINE}:${machine}/${sessionUuid(session)}`

// A ghost session's anchor as the store takes it (the agents repository's sessions/sessions.py and
// agentlib/sessionids.py): ghost:<machine>/<uuid>, the machine 1 to 64 of [A-Za-z0-9._-] starting with a
// letter or digit, the uuid lowercase 8-4-4-4-12 hex. Its parts, ids only, or null for anything else.
const ANCHOR = /^ghost:([A-Za-z0-9][A-Za-z0-9._-]{0,63})\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/
export function parseAnchor(anchor) {
  const match = typeof anchor === "string" ? ANCHOR.exec(anchor) : null
  return match ? { engine: ENGINE, machine: match[1], session: match[2] } : null
}

// The anchor of one of ghost's sessions on `machine`, or null when the store would refuse it (a machine id
// that is not a string, or not one the anchor allows). Every upload (events, words) goes on this one.
export function checkedAnchor(session, machine) {
  if (typeof machine !== "string") return null
  const anchor = anchorOf(session, machine)
  return parseAnchor(anchor)?.machine === machine ? anchor : null
}

// The store's transcript: a line at most 8,000 characters (longer keeps its head and tail), 200 lines and
// 64 KB a batch. One run per ghost session: its lines are keyed by the log's seq.
export const TRANSCRIPT = { run: "1.1", maxText: 8000, maxLines: 200, maxBytes: 60 * 1024 }
const atOf = (at) => {
  const time = new Date(at)
  return Number.isNaN(time.getTime()) ? null : time.toISOString()
}
const clip = (text, most = TRANSCRIPT.maxText) => {
  if (text.length <= most) return { text }
  const cut = text.length - most + 40
  const head = Math.floor((most - 40) * 0.6)
  return { text: `${text.slice(0, head)}\n… ${cut} characters cut …\n${text.slice(text.length - (most - 40 - head))}`, cut }
}

// The transcript lines for one session's log events: what the person (or a remote client) typed, as `note`,
// and what ghost answered, as `say`; secret shapes masked (redact, the same as the log's own).
export function transcriptLines(events) {
  const out = []
  for (const event of events) {
    const kind = event.type === "message.user" ? "note" : event.type === "message.assistant" ? "say" : null
    const text = typeof event.data?.text === "string" ? redact(attributed(event.data), 1_000_000) : ""
    const at = atOf(event.at)
    if (!kind || !text.trim() || !at || !Number.isInteger(event.seq)) continue
    out.push({ k: event.seq, at, kind, ...clip(text) })
  }
  return out
}

// One POST of transcript lines: the store's answer, or a SyncError.
export async function sendTranscript({ store, company, token, anchor, lines, fetchImpl = fetch, timeoutMs = 20_000 }) {
  let answer
  try {
    answer = await fetchImpl(`${store}/v1/t/${encodeURIComponent(company)}/own/transcript`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ anchor, run: TRANSCRIPT.run, lines }),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (error) {
    throw new SyncError("unreachable", `the session store at ${new URL(store).host} did not answer (${error.cause?.code ?? error.name})`)
  }
  const body = await answer.json().catch(() => ({}))
  if (answer.status === 401) throw new SyncError("signed_out", "the store did not take your sign-in: sign in to your Bromigos account again")
  if (answer.status === 404) throw new SyncError("no_transcripts", "the store keeps no transcript for this session (a store without own transcripts, or one not registered yet)")
  if (!answer.ok) throw new SyncError("refused", `the store refused the transcript (${answer.status}${body?.error?.code ? `, ${body.error.code}` : ""})`)
  return body
}

// Transcript lines in batches the store takes.
export function lineBatches(lines) {
  const out = []
  let batch = []
  let bytes = 0
  for (const line of lines) {
    const size = Buffer.byteLength(JSON.stringify(line))
    if (batch.length && (batch.length >= TRANSCRIPT.maxLines || bytes + size > TRANSCRIPT.maxBytes)) {
      out.push(batch)
      batch = []
      bytes = 0
    }
    batch.push(line)
    bytes += size
  }
  if (batch.length) out.push(batch)
  return out
}

// Batches the store takes: at most MAX_BATCH events and MAX_BATCH_BYTES each.
export function batches(events) {
  const out = []
  let batch = []
  let bytes = 0
  for (const event of events) {
    const size = Buffer.byteLength(JSON.stringify(event))
    if (batch.length && (batch.length >= MAX_BATCH || bytes + size > MAX_BATCH_BYTES)) {
      out.push(batch)
      batch = []
      bytes = 0
    }
    batch.push(event)
    bytes += size
  }
  if (batch.length) out.push(batch)
  return out
}

const readCursor = (file) => {
  try {
    const kept = JSON.parse(fs.readFileSync(file, "utf8"))
    if (kept?.schema === 1 && kept.sessions && typeof kept.sessions === "object") return kept
  } catch {}
  return { schema: 1, sessions: {} }
}
const writeCursor = (file, cursor) => {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(cursor)}\n`, { mode: 0o600 })
  fs.renameSync(`${file}.tmp`, file)
}

export class SyncError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

// Answers that say the batch itself is wrong: the same again gets the same.
const NEVER = new Set([400, 409, 413, 422])

// What a receipt can say of an event, each of them for good: written, there already, nothing new, or never taken.
const ANSWERS = new Set(["appended", "duplicate", "unchanged", "kept", "conflict", "refused"])

// One POST of one batch: the receipts, or a SyncError that says what to do.
export async function sendBatch({ store, company, token, events, fetchImpl = fetch, timeoutMs = 20_000 }) {
  let answer
  try {
    answer = await fetchImpl(`${store}/v1/t/${encodeURIComponent(company)}/own/append`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ schema: 1, events }),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (error) {
    throw new SyncError("unreachable", `the session store at ${new URL(store).host} did not answer (${error.cause?.code ?? error.name})`)
  }
  const body = await answer.json().catch(() => ({}))
  if (answer.status === 401) throw new SyncError("signed_out", "the store did not take your sign-in: sign in to your Bromigos account again")
  if (answer.status === 403) throw new SyncError("refused", `the store refused: ${body?.error?.message ?? "your sign-in may not send sessions (ghosts:send)"}`)
  if (answer.status === 404) throw new SyncError("not_a_member", `your account is not a member of ${company} in this store`)
  // 409 with receipts is the store's answer to a batch that holds an event it keeps otherwise: that one is `conflict`, for
  // good, and the others count. Until 0.1.39 it passed for a store that didn't answer: every pass ended at that session, and
  // no session after it was ever sent.
  if ((answer.ok || answer.status === 409) && Array.isArray(body?.receipts)) {
    // One receipt per event, in order, each with a word of the store's: without that, some event has no answer and doesn't
    // count as taken.
    const said = body.receipts.filter((receipt) => ANSWERS.has(receipt?.status)).length
    if (body.receipts.length === events.length && said === events.length) return body.receipts
    throw new SyncError("batch_refused", `the session store answered for ${said} of ${events.length} events (${answer.status})`)
  }
  if (NEVER.has(answer.status)) throw new SyncError("batch_refused", `the session store did not take what this session holds (${answer.status}${body?.error?.code ? `, ${body.error.code}` : ""})`)
  throw new SyncError("unreachable", `the session store answered ${answer.status}`)
}

// One pass over the events folder. Answers { sent, sessions, refused: [{ session, reason }], skipped, error }.
// `token()` answers the access token to send (or null: nothing is sent). The cursor file keeps, per session,
// the log's size and the last seq sent (by the log's file name), so an unchanged session costs one stat.
export async function syncOnce({ eventsDir, cursorFile, store, token, machine, companyOf = companyResolver(), shareTitles = false, transcripts = false, messages = false, fetchImpl = fetch }) {
  const result = { sent: 0, sessions: 0, refused: [], skipped: 0, error: null, ...(transcripts ? { lines: 0 } : {}) }
  const bearer = await token()
  if (!store || !bearer) return { ...result, error: bearer ? null : "signed_out" }
  let names
  try {
    names = fs.readdirSync(eventsDir).filter((name) => name.endsWith(".jsonl"))
  } catch (error) {
    if (error.code === "ENOENT") return result
    throw error
  }
  const cursor = readCursor(cursorFile)
  const work = new Map() // company -> [{ session, events, upTo, size }]
  for (const name of names) {
    const file = path.join(eventsDir, name)
    let size
    try {
      size = fs.statSync(file).size
    } catch {
      continue
    }
    const kept = cursor.sessions[name]
    // Words not sent yet (transcripts turned on later, or the store took none): due again once the log grows.
    const linesDue = transcripts && kept && !kept.done && (kept.lines ?? 0) < (kept.seq ?? 0) && kept.linesTried !== size
    // `tried`: the store didn't take this very log, so neither its events nor the words after them go again.
    if (kept && (kept.tried === size || ((kept.size === size || kept.done) && !linesDue))) continue
    const events = readJsonl(file)
    const started = events.find((event) => event.type === "session.started")
    if (!started) continue
    const session = started.session
    // Nothing goes up on an anchor the store would refuse; the cursor stays, so a fixed machine id sends it all.
    const anchor = checkedAnchor(session, machine)
    if (!anchor) {
      result.skipped++
      continue
    }
    const entry = (cursor.sessions[name] ??= { session, size: 0, seq: 0 })
    if (started.data?.mirror) {
      Object.assign(entry, { size, done: "mirror" })
      continue
    }
    const company = companyOf(started.data?.folder ?? null)
    if (!company || company === PERSONAL) {
      Object.assign(entry, { size })
      result.skipped++
      continue
    }
    const fresh = events.filter((event) => event.seq > entry.seq)
    const upTo = events.reduce((max, event) => Math.max(max, event.seq ?? 0), entry.seq)
    const out = storeEvents(fresh, { started, machine, shareTitles, messages })
    const lines = transcripts ? transcriptLines(events.filter((event) => event.seq > (entry.lines ?? 0))) : []
    if (!work.has(company)) work.set(company, [])
    work.get(company).push({ name, session, anchor, first: started.seq, out, upTo, size, lines })
  }
  try {
    for (const [company, sessions] of work) {
      try {
        for (const item of sessions) {
          let taken = true
          for (const batch of batches(item.out)) {
            let receipts
            try {
              receipts = await sendBatch({ store, company, token: bearer, events: batch, fetchImpl })
            } catch (error) {
              if (error.code !== "batch_refused") throw error
              // This session alone waits, until its log grows; the others go on.
              cursor.sessions[item.name].tried = item.size
              result.refused.push({ session: item.session, reason: error.message })
              taken = false
              break
            }
            for (const receipt of receipts) {
              if (receipt?.status === "appended") result.sent++
              else if (receipt?.status === "refused" || receipt?.status === "conflict") result.refused.push({ session: item.session, reason: receipt.reason ?? null })
            }
            if (receipts.some((receipt) => receipt?.reason === "anchor_not_yours")) cursor.sessions[item.name].done = "not_yours"
            // What this batch held is answered for, whatever comes of the next one.
            cursor.sessions[item.name].seq = Math.max(cursor.sessions[item.name].seq, seqOf(batch.at(-1), item.first))
          }
          if (!taken) continue
          Object.assign(cursor.sessions[item.name], { seq: item.upTo, size: item.size, company })
          delete cursor.sessions[item.name].tried
          // Its words after its registration, so the store knows the session is this account's.
          if (transcripts && !cursor.sessions[item.name].done) {
            try {
              for (const batch of lineBatches(item.lines)) {
                const answer = await sendTranscript({ store, company, token: bearer, anchor: item.anchor, lines: batch, fetchImpl })
                result.lines += answer?.kept ?? 0
              }
              cursor.sessions[item.name].lines = item.upTo
            } catch (error) {
              if (!(error instanceof SyncError) || !["no_transcripts", "refused"].includes(error.code)) throw error
              cursor.sessions[item.name].linesTried = item.size
              result.transcripts ??= error.message
            }
          }
          result.sessions++
        }
      } catch (error) {
        if (error.code !== "not_a_member") throw error
        result.skipped += sessions.length
        result.error ??= error.code
      }
    }
  } catch (error) {
    if (!(error instanceof SyncError)) throw error
    result.error = error.code
    result.message = error.message
  } finally {
    writeCursor(cursorFile, cursor)
  }
  return result
}

// Keep syncing while ghost runs: a pass soon after the log changes (`nudge()`), and one every `intervalMs` as a
// backstop. Only one pass at a time; a nudge during a pass runs one more after it.
export function watchSync({ intervalMs = 30_000, debounceMs = 2_000, pass, active = () => true, onResult = () => {}, onError = () => {} }) {
  let running = null
  let again = false
  let timer = null
  let stopped = false
  const run = async () => {
    if (stopped || !active()) return
    if (running) {
      again = true
      return running
    }
    running = (async () => {
      try {
        onResult(await pass())
      } catch (error) {
        onError(error)
      }
    })()
    await running
    running = null
    if (again && !stopped) {
      again = false
      await run()
    }
  }
  const interval = setInterval(run, intervalMs)
  interval.unref?.()
  const first = run()
  return {
    first,
    nudge() {
      if (stopped || timer) return
      timer = setTimeout(() => {
        timer = null
        run()
      }, debounceMs)
      timer.unref?.()
    },
    async stop() {
      stopped = true
      clearInterval(interval)
      if (timer) clearTimeout(timer)
      await running
    },
  }
}

export const defaultStateDir = (env = process.env, home = os.homedir()) => path.join(env.XDG_STATE_HOME || path.join(home, ".local", "state"), "ghost-shift")
