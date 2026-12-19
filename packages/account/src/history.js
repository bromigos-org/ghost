// Your sessions' whole history in your company's session store, for `ghost continue` on another of your
// computers: every turn, its tool calls and its subagents, read back only by your own account. Only with
// ghost.json "account.history" on ("account.transcripts" alone sends words, sync.js). What goes up, of the folders that belong to a company:
//
//   ghost sessions      from ghost's own log
//   Claude Code and     from their own files: the ones you continued in ghost, and the ones worked in during
//   Codex sessions      the last RECENT_DAYS; a session needs no continuing here first
//
// It goes in parts (packages/transfer/src/parts.js: scrubbed, compressed, the settled ones sent once), so a
// session of gigabytes goes up once and then only what it grew by. Where each stream got to is kept in
// <state>/history-sync/, saved as it goes: a run cut off carries on from there, and one that lost its state
// asks the store what it has. Reading gigabytes takes a while, so while ghost runs this is a process of its own
// at low priority (watchHistory), never the one that draws the screen; one at a time (a lock).
//
//   POST <store>/v1/t/<company>/own/history?anchor&stream&epoch&part&first_turn&turns&sha256   a part, gzip
//   GET  <store>/v1/t/<company>/own/history[/<session>[/<stream>/<part>]]                     what is there
// (the agents repository's docs/sessions.md, "Your own sessions' history"). A store without it, or not set up
// for it, gets the words alone, as before (sync.js).

import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { readJsonl, redact } from "../../session/src/index.js"
import { createCutter, PART_LIMITS, partsOfTurns, readGhost, readRecords } from "../../transfer/src/index.js"
import { PERSONAL } from "../../transfer/src/mirror.js"
import { anchorOf, SyncError } from "./sync.js"

export const RECENT_DAYS = 30
const WINDOW = 64 * 1024 * 1024 // of a source file, read at a time
const SCHEME = { "claude-code": "claude", codex: "codex" }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const AGAIN = new Set(["older_epoch", "part_settled", "part_missing"])
const DAY = 24 * 3600 * 1000

const readJson = (file, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) ?? fallback
  } catch {
    return fallback
  }
}
const writeJson = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(value)}\n`, { mode: 0o600 })
  fs.renameSync(`${file}.tmp`, file)
}
export const streamOf = (id) => `sub-${String(id).replace(/[^A-Za-z0-9_-]/g, "-").replace(/^[^A-Za-z0-9]+/, "").slice(0, 90)}`

// Sessions continued here from the store (history-pull.js): { <session here>: { session, company, turns } }.
export const linksFile = (stateDir) => path.join(stateDir, "histories", "links.json")

// Whether this store took whole histories the last time they were sent: then the words need not go up twice.
export const keepsHistory = (stateDir, store) => readJson(path.join(stateDir, "history-sync", "store.json"), {})[store] === true
const noteStore = (stateDir, store, keeps) => {
  const file = path.join(stateDir, "history-sync", "store.json")
  const known = readJson(file, {})
  if (known[store] !== keeps) writeJson(file, { ...known, [store]: keeps })
}

// One process at a time: the lock names it, and one that is gone does not count.
export function lockHistory(stateDir) {
  const file = path.join(stateDir, "history-sync", "lock")
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.writeFileSync(file, String(process.pid), { flag: "wx", mode: 0o600 })
      return () => fs.rmSync(file, { force: true })
    } catch (error) {
      if (error.code !== "EEXIST") throw error
    }
    const pid = Number(fs.readFileSync(file, "utf8"))
    try {
      if (pid > 0) process.kill(pid, 0)
      else throw Object.assign(new Error("no process"), { code: "ESRCH" })
      return null
    } catch (error) {
      if (error.code !== "ESRCH") return null
      fs.rmSync(file, { force: true })
    }
  }
  return null
}

// The store's side, for one company: each call a SyncError that says what to do, after a few tries when the
// store or the network is away. `token()` is asked again every minute: a first pass outlives an access token.
export function historyClient({ store, company, token, fetchImpl = fetch, tries = 4, waitMs = 1000, timeoutMs = 60_000 }) {
  const base = `${store}/v1/t/${encodeURIComponent(company)}/own/history`
  let bearer = null
  let asked = 0
  const call = async (route, { method = "GET", body = null, bytes = false } = {}) => {
    for (let attempt = 1; ; attempt++) {
      if (!bearer || Date.now() - asked > 60_000) {
        bearer = await token()
        asked = Date.now()
      }
      if (!bearer) throw new SyncError("signed_out", "not signed in to your Bromigos account: run ghost login")
      let answer
      try {
        answer = await fetchImpl(`${base}${route}`, { method, headers: { authorization: `Bearer ${bearer}`, accept: "application/json", ...(body ? { "content-type": "application/gzip" } : {}) }, ...(body ? { body } : {}), signal: AbortSignal.timeout(timeoutMs) })
        if (answer.ok) return bytes ? Buffer.from(await answer.arrayBuffer()) : await answer.json()
      } catch (error) {
        if (attempt < tries) {
          await new Promise((resolve) => setTimeout(resolve, waitMs * 2 ** (attempt - 1)))
          continue
        }
        throw new SyncError("unreachable", `the session store at ${new URL(store).host} did not answer (${error.cause?.code ?? error.name})`)
      }
      const said = (await answer.json().catch(() => ({})))?.error ?? {}
      if (answer.status >= 500 && attempt < tries) {
        await new Promise((resolve) => setTimeout(resolve, waitMs * 2 ** (attempt - 1)))
        continue
      }
      if (answer.status === 401) throw new SyncError("signed_out", "the store did not take your sign-in: sign in to your Bromigos account again")
      throw Object.assign(new SyncError(answer.status >= 500 ? "unreachable" : (said.code ?? `status_${answer.status}`), said.message ?? `the session store answered ${answer.status}`), { status: answer.status, epoch: said.epoch })
    }
  }
  return {
    list: async () => (await call("")).histories ?? [],
    manifest: (session) => call(`/${encodeURIComponent(session)}`),
    part: (session, stream, part) => call(`/${encodeURIComponent(session)}/${encodeURIComponent(stream)}/${part}`, { bytes: true }),
    forget: (session) => call(`/${encodeURIComponent(session)}/forget`, { method: "POST" }),
    put: ({ anchor, stream, epoch, part }) => call(`?${new URLSearchParams({ anchor, stream, epoch, part: part.part, first_turn: part.firstTurn, turns: part.turns, sha256: part.sha256 })}`, { method: "POST", body: part.body }),
  }
}

const oneLine = (text) => (text ? redact(String(text), 400).replace(/\s+/g, " ").trim().slice(0, 120) : null)

// One pass over every session that goes up. Answers { sessions, parts, bytes, full: [...], held: [...], error, message }.
// onProgress({ session, stream, parts, bytes }) after each part sent.
export async function syncHistory({ eventsDir, stateDir, store, token, machine, companyOf, discovery = null, mirrorsDir = path.join(stateDir, "mirrors"), fetchImpl = fetch, now = () => Date.now(), onProgress = () => {}, parallel = 4, limits = PART_LIMITS, clientOptions = {} }) {
  const result = { sessions: 0, parts: 0, bytes: 0, full: [], held: [], error: null }
  const clients = new Map()
  const client = async (company) => {
    if (!clients.has(company)) {
      const made = historyClient({ store, company, token, fetchImpl, ...clientOptions })
      const there = await made.list().then((list) => new Map(list.map((entry) => [entry.anchor, entry.session_id])), (error) => {
        if (!["not_enabled", "not_found"].includes(error.code)) throw error
        return null
      })
      if (there) noteStore(stateDir, store, true)
      clients.set(company, there ? { ...made, there } : null)
      // A company the account is not in is 404 too: only when none of them has any does the store keep none.
      if (![...clients.values()].some(Boolean)) noteStore(stateDir, store, false)
    }
    return clients.get(company)
  }

  // One session: its state file, and `send(stream, part)` for the streams' code below. The state is saved every
  // two seconds and at the end, whatever happens.
  const session = async ({ company, key, anchor }, work) => {
    const there = await client(company)
    if (!there) return false
    const file = path.join(stateDir, "history-sync", company, `${key}.json`)
    const state = readJson(file, null) ?? { session: null, streams: {} }
    if (state.store !== store) Object.assign(state, { store, session: null, streams: {} })
    if (state.full && now() - state.full < DAY) return false
    delete state.full
    // Nothing known here of one the store has: what it has is not sent again.
    const known = !Object.keys(state.streams).length && there.there.has(anchor) ? (await there.manifest(there.there.get(anchor))).streams : null
    if (known) state.session = there.there.get(anchor)
    let saved = Date.now()
    let sent = 0
    const save = (force = false) => {
      if (!force && Date.now() - saved < 2000) return
      writeJson(file, state)
      saved = Date.now()
    }
    const send = async (stream, part, at) => {
      const have = known?.[stream]
      if (have && !at.epoch) at.epoch = have.epoch
      at.epoch ??= 1
      if (have?.epoch === at.epoch && have.parts[part.part - 1]?.sha256 === part.sha256) return
      const answer = await there.put({ anchor, stream, epoch: at.epoch, part })
      state.session = answer.session_id
      sent++
      result.parts++
      result.bytes += part.body.length
      onProgress({ key, company, stream, parts: result.parts, bytes: result.bytes })
    }
    try {
      await work({ state, send, save })
      return true
    } catch (error) {
      if (error.code !== "history_full") throw error
      state.full = now()
      result.full.push({ key, message: error.message })
      return true
    } finally {
      writeJson(file, state)
      if (sent) result.sessions++
    }
  }

  // A stream that follows a file. `at`: { epoch, ino, size, offset, turn, part, open }: where its settled parts end.
  const follow = async ({ stream, source, tool, sidechain, head, state, send, save }) => {
    let at = state.streams[stream]
    if (at && (at.ino !== source.ino || source.size < at.offset)) at = state.streams[stream] = { epoch: at.epoch + 1 }
    if (!at) at = state.streams[stream] = {}
    if (at.size === source.size || at.held === source.size) return
    for (let attempt = 0; ; attempt++) {
      try {
        const cutter = createCutter({ tool, sidechain, limits, from: at.offset != null ? { offset: at.offset, turn: at.turn, part: at.part } : null, head, caps: sidechain ? { tool: PART_LIMITS.subagentTool } : {} })
        let offset = at.offset ?? 0
        for (let span = WINDOW; offset < source.size; ) {
          const end = Math.min(source.size, offset + span)
          const read = readRecords(source.file, (record, start) => cutter.push(record, start), { start: offset, end })
          for (const part of cutter.settled.splice(0)) {
            await send(stream, part, at)
            Object.assign(at, part.next, { ino: source.ino })
            save()
          }
          if (read === offset && end === source.size) break // a last line still being written
          span = read === offset ? span * 2 : WINDOW
          offset = read
        }
        const open = cutter.open()
        if (open && open.sha256 !== at.open) await send(stream, open, at)
        Object.assign(at, { ino: source.ino, size: source.size, open: open?.sha256 ?? null })
        save()
        return
      } catch (error) {
        if (AGAIN.has(error.code) && attempt < 2) {
          // The store has this stream otherwise (its state here was lost, or another ghost sent it): from the top.
          at = state.streams[stream] = { epoch: Math.max(error.epoch ?? 0, at.epoch ?? 0) + 1 }
          continue
        }
        if (error.code === "part_behind") return // another ghost on this computer is ahead with it
        if (!["holds_a_private_key", "part_too_large", "not_a_part"].includes(error.code)) throw error
        at.held = source.size
        result.held.push({ key: `${source.file}`, message: error.message })
        return
      }
    }
  }

  const forks = new Map() // ghost session -> { tool, id, turns }: the mirrored session it continues
  const continued = new Set() // refs of the mirrored sessions continued in ghost
  for (const company of fs.existsSync(mirrorsDir) ? fs.readdirSync(mirrorsDir) : [])
    for (const meta of Object.values(readJson(path.join(mirrorsDir, company, "index.json"), {})))
      for (const fork of meta?.forks ?? []) {
        forks.set(fork.session, { tool: meta.tool, id: meta.id, turns: fork.turns ?? 0 })
        if (fs.existsSync(path.join(eventsDir, `${fork.session}.jsonl`))) continued.add(meta.ref)
      }

  try {
    const { all, children } = discovery?.scanAll() ?? { all: [], children: new Map() }
    for (const source of all) {
      const ref = `${source.tool}:${source.id}`
      // Only the tools the store has a scheme for (Copilot CLI sessions are listed, not sent).
      if (!SCHEME[source.tool] || !UUID.test(source.id) || (!continued.has(ref) && now() - source.mtimeMs > RECENT_DAYS * DAY)) continue
      let row
      try {
        row = discovery.describe(source)
      } catch {
        continue
      }
      const company = companyOf(row.folder)
      if (!company || company === PERSONAL) continue
      const anchor = `${SCHEME[source.tool]}:${machine}/${source.id}`
      await session({ company, key: `${source.tool}-${source.id}`, anchor }, async ({ state, send, save }) => {
        const head = (from) => ({ history: 1, tool: source.tool, id: source.id, cwd: from.cwd ?? row.folder, model: from.model, started: from.started, label: oneLine(row.first) })
        await follow({ stream: "main", source, tool: source.tool, sidechain: false, head, state, send, save })
        const kids = [...(children.get(ref) ?? [])]
        let failed = null
        await Promise.all(
          Array.from({ length: parallel }, async () => {
            for (let kid; !failed && (kid = kids.shift()); ) await follow({ stream: streamOf(kid.id), source: kid, tool: source.tool, sidechain: true, state, send, save }).catch((error) => (failed ??= error))
          }),
        )
        if (failed) throw failed
      })
    }

    const links = readJson(linksFile(stateDir), {})
    for (const name of fs.existsSync(eventsDir) ? fs.readdirSync(eventsDir) : []) {
      if (!name.endsWith(".jsonl") || name.startsWith("mirror_")) continue
      const file = path.join(eventsDir, name)
      const { size, ino } = fs.statSync(file)
      const started = firstStarted(file)
      const company = started && !started.data?.mirror ? companyOf(started.data?.folder ?? null) : null
      if (!company || company === PERSONAL) continue
      const id = started.session
      await session({ company, key: `ghost-${id}`, anchor: anchorOf(id, machine) }, async ({ state, send }) => {
        const fork = forks.get(id)
        const source = fork ? readJson(path.join(stateDir, "history-sync", company, `${fork.tool}-${fork.id}.json`), {}).session : null
        const continues = links[id] ? { session: links[id].session, turns: links[id].turns } : source ? { session: source, turns: fork.turns } : null
        let at = (state.streams.main ??= {})
        if (at.size === size && at.ino === ino && JSON.stringify(at.continues ?? null) === JSON.stringify(continues)) return
        const { source: from, turns } = readGhost(eventsDir, id)
        const parts = partsOfTurns(turns, { limits, head: { history: 1, tool: "ghost", id, cwd: from.cwd, model: from.model, started: from.started, label: oneLine(started.data?.title), ...(continues ? { continues } : {}) } })
        for (let attempt = 0; ; attempt++) {
          const before = at.parts ?? []
          const same = parts.findIndex((part, i) => part.sha256 !== before[i])
          const first = same === -1 ? parts.length : same
          if (first < before.length - 1) at = state.streams.main = { epoch: at.epoch + 1 } // a settled part is not what it was
          try {
            for (const part of at.parts ? parts.slice(first) : parts) {
              await send("main", part, at)
              at.parts = [...(at.parts ?? []).slice(0, part.part - 1), part.sha256]
            }
            Object.assign(at, { size, ino, continues })
            return
          } catch (error) {
            if (!AGAIN.has(error.code) || attempt >= 2) throw error
            at = state.streams.main = { epoch: Math.max(error.epoch ?? 0, at.epoch ?? 0) + 1 }
          }
        }
      })
    }
  } catch (error) {
    if (!(error instanceof SyncError)) throw error
    result.error = error.code
    result.message = error.message
  }
  result.kept = [...clients.values()].some(Boolean)
  return result
}

// A log's session.started, from its first lines only.
function firstStarted(file) {
  const fd = fs.openSync(file, "r")
  try {
    const buffer = Buffer.alloc(64 * 1024)
    const text = buffer.subarray(0, fs.readSync(fd, buffer, 0, buffer.length, 0)).toString("utf8")
    for (const line of text.split("\n").slice(0, 20)) {
      try {
        const event = JSON.parse(line)
        if (event.type === "session.started") return event
      } catch {}
    }
  } finally {
    fs.closeSync(fd)
  }
  return readJsonl(file).find((event) => event.type === "session.started") ?? null
}

// While ghost runs: `ghost sync --history` as a process of its own, at low priority, every `everyMs`. It stops
// with ghost and carries on where it was the next time.
export function watchHistory({ everyMs = 120_000, active = () => true, env = process.env, spawnImpl = spawn, onError = () => {} } = {}) {
  let child = null
  let stopped = false
  const run = () => {
    if (stopped || child || !active()) return
    const program = fileURLToPath(new URL("../../../bin/ghost.mjs", import.meta.url))
    child = spawnImpl(env.GHOST_NODE || "node", [program, "sync", "--history", "--quiet"], { stdio: "ignore", env })
    child.on("error", (error) => ((child = null), onError(error)))
    child.on("exit", () => (child = null))
    try {
      os.setPriority(child.pid, 10)
    } catch {}
    child.unref?.()
  }
  const interval = setInterval(run, everyMs)
  interval.unref?.()
  const first = setTimeout(run, Math.min(everyMs, 5000))
  first.unref?.()
  return {
    stop() {
      stopped = true
      clearInterval(interval)
      clearTimeout(first)
      child?.kill()
    },
  }
}
