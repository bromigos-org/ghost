// The live feed behind "Work I started": where each thing this session started stands, read from the company's
// session store with the sign-in ghost keeps, again whenever the store says one of them changed (its change
// stream, GET /v1/t/<company>/changes/stream), and once a minute besides. Only while someone looks and there is
// something to follow. Like the Company feed it never blocks the screen (every file and network read is in the
// background), it shows nothing one account read to another, and a store that can't be reached leaves the last
// word with its time.
//
//   const feed = createWorkFeed({ folder })
//   feed.follow(items)                 what the session started (work.js sessionWork), whenever it changes
//   feed.subscribe((state) => ...)     { state: "off" | "loading" | "ok" | "unavailable", items, at, why }
//   feed.onChange((item, change) => …) one call when a thing reaches merged or live, or becomes blocked

import fs from "node:fs"
import { CompanyError, get, placeOf, readToken, userConfigFile } from "./index.js"
import { changeOf, readWork } from "./work.js"

export const WORK_REFRESH_MS = 60_000
const SETTLE_MS = 1_500 // a burst of events is one read
const RECONNECT_MS = 5_000 // then doubling, to at most RECONNECT_MAX_MS
const RECONNECT_MAX_MS = 5 * 60_000
const MAX_EVENT_BYTES = 256 * 1024 // a stream that sends no event boundary in this much is not one

const readConfig = async (file) => {
  try {
    const config = JSON.parse(await fs.promises.readFile(file, "utf8"))
    return config && typeof config === "object" && !Array.isArray(config) ? config : {}
  } catch {
    return {}
  }
}

// The events of one company's change stream, as { session_id, type }, until `signal` aborts or the stream ends
// (the token ran out, or the store ended it). LF or CRLF line ends.
export async function* changes({ store, token, company, fetchImpl = fetch, signal }) {
  const answer = await fetchImpl(`${store}/v1/t/${encodeURIComponent(company)}/changes/stream`, { headers: { authorization: `Bearer ${token}`, accept: "text/event-stream" }, signal })
  if (answer.status === 401 || answer.status === 403) throw new CompanyError("signed_out", "the store did not take your sign-in")
  if (answer.status === 404) throw new CompanyError("not_found", "this store has no change stream")
  if (!answer.ok || !answer.body) throw new CompanyError("unreachable", `the change stream answered ${answer.status}`)
  const decoder = new TextDecoder()
  let buffer = ""
  for await (const chunk of answer.body) {
    buffer += decoder.decode(chunk, { stream: true }).replace(/\r\n?/g, "\n")
    let at
    while ((at = buffer.indexOf("\n\n")) >= 0) {
      const block = buffer.slice(0, at)
      buffer = buffer.slice(at + 2)
      const type = block.match(/^event: ?(.*)$/m)?.[1]?.trim() ?? "message"
      const data = block.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n")
      if (type === "token-expired" || type === "end") return
      if (!data || type === "ready" || type === "reset") continue
      try {
        const event = JSON.parse(data)
        yield { session_id: event.session_id ?? null, type: event.type ?? type }
      } catch {}
    }
    if (buffer.length > MAX_EVENT_BYTES) throw new CompanyError("unreachable", "the change stream sent no events")
  }
}

export function createWorkFeed({ folder, env = process.env, configFile = userConfigFile(env), fetchImpl = fetch, every = WORK_REFRESH_MS, now = () => Date.now(), token = readToken, stream = changes } = {}) {
  const listeners = new Set()
  const watchers = new Set()
  let times = { of: null, seen: new Map() } // when things happened, of one store and account
  let items = []
  let current = { state: "off", items: [] }
  let generation = 0
  let running = null
  let timer = null
  let settleTimer = null
  let reconnectTimer = null
  let reconnectMs = RECONNECT_MS
  let streaming = null // { abort, store, company, who }
  let streamRefused = false // the store refused the stream (no route, or the sign-in): not again until a fresh look

  // A toast only for a change on the same store, company and account: the first reading after any of those
  // changed is a new baseline, never a change.
  const set = (next) => {
    const same = next.store === current.store && next.company === current.company && next.who === current.who
    const before = same ? new Map((current.items ?? []).map((item) => [item.key, item.status])) : new Map()
    current = next
    for (const item of next.items ?? []) {
      const change = changeOf(before.get(item.key), item.status)
      if (change) for (const watcher of watchers) watcher(item, change)
    }
    for (const listener of listeners) listener(current)
  }
  const active = () => listeners.size > 0 && items.length > 0

  function stopStream() {
    streaming?.abort()
    streaming = null
    if (reconnectTimer) clearTimeout(reconnectTimer)
    reconnectTimer = null
  }
  // One stream per feed while there is something to follow: any event on a followed session reads again. It
  // comes back after a while when it drops (5 s, doubling to 5 minutes); a store that refuses it is not asked
  // again until the next fresh look.
  function watch(place, who, bearer) {
    // Refused, or waiting to come back after a drop: a read in between doesn't hurry it.
    if (streamRefused || reconnectTimer) return
    if (streaming && streaming.store === place.store && streaming.company === place.company && streaming.who === who) return
    stopStream()
    const control = new AbortController()
    const mine = { abort: () => control.abort(), ...place, who }
    streaming = mine
    void (async () => {
      let why = null
      try {
        for await (const event of stream({ ...place, token: bearer, fetchImpl, signal: control.signal })) {
          reconnectMs = RECONNECT_MS
          const followed = new Set((current.items ?? []).map((item) => item.sessionId).filter(Boolean))
          if (!event.session_id || followed.has(event.session_id) || /^(pr|builder)\./.test(event.type)) soon()
        }
      } catch (error) {
        why = error?.code ?? null
      }
      if (control.signal.aborted || streaming !== mine) return
      streaming = null
      if (why === "signed_out" || why === "refused" || why === "not_found") {
        streamRefused = true
        return
      }
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null
        if (active()) void refresh()
      }, reconnectMs)
      reconnectTimer.unref?.()
      reconnectMs = Math.min(RECONNECT_MAX_MS, reconnectMs * 2)
    })()
  }
  function soon() {
    if (settleTimer) return
    settleTimer = setTimeout(() => {
      settleTimer = null
      void refresh()
    }, SETTLE_MS)
    settleTimer.unref?.()
  }

  function refresh() {
    if (running) return running
    const mine = generation
    const here = async (place) => {
      const there = placeOf({ config: await readConfig(configFile), folder, env })
      return there?.store === place?.store && there?.company === place?.company
    }
    // Still this read's turn after a wait: the view not closed or moved meanwhile (checked after the file read too).
    const still = async (place) => mine === generation && (await here(place)) && mine === generation
    // After the store answered: also still the same account. One that signed in meanwhile sees nothing of what
    // the last one read, at once; a read for it follows.
    let got = null
    const afterRead = async (place) => {
      if (!(await still(place))) return false
      const now2 = await token({ configFile, env, now: now() })
      if (mine !== generation) return false
      if (now2.who === got.who) return true
      generation++
      stopStream()
      set({ state: "loading", ...place, who: now2.who, items: [] })
      soon()
      return false
    }
    const work = (async () => {
      if (!active()) return
      const place = placeOf({ config: await readConfig(configFile), folder, env })
      if (mine !== generation) return
      if (!place) {
        stopStream()
        return set({ state: "off", items: [] })
      }
      // Another store or company: what was shown goes at once.
      if (current.store !== place.store || current.company !== place.company) set({ state: "loading", ...place, who: null, items: [] })
      const following = items
      got = await token({ configFile, env, now: now() })
      if (!(await still(place))) return
      // Another account: nothing of the last one's stays, its stream included.
      if (current.who !== got.who) {
        if (streaming && streaming.who !== got.who) stopStream()
        set({ state: "loading", ...place, who: got.who, items: [] })
      }
      const last = current.items?.length ? current : null
      try {
        if (!got.token) throw new CompanyError(got.why === "expired" ? "renewing" : "signed_out", got.why === "expired" ? "your sign-in is being renewed" : "not signed in: run ghost login")
        const read = (route) => get({ store: place.store, token: got.token, route, fetchImpl })
        const of = `${place.store} ${got.who}`
        if (times.of !== of) times = { of, seen: new Map() }
        const found = await readWork({ items: following, get: read, company: place.company, seen: times.seen })
        // And still the same account: one that signed in meanwhile sees nothing this read found.
        if (!(await afterRead(place))) return
        set({ state: "ok", ...place, who: got.who, items: found, at: new Date(now()).toISOString() })
        watch(place, got.who, got.token)
      } catch (error) {
        if (!(await afterRead(place))) return
        const code = error.code ?? "unreachable"
        const keep = last && ["unreachable", "renewing"].includes(code)
        if (code === "signed_out" || code === "refused") stopStream()
        set({ state: "unavailable", ...place, who: got.who, code, why: error.message, items: keep ? last.items : [], at: keep ? last.at : null })
      }
    })().finally(() => {
      if (running === work) running = null
    })
    running = work
    return work
  }

  function start() {
    if (!timer && active()) {
      void refresh()
      timer = setInterval(() => void refresh(), every)
      timer.unref?.()
    }
  }
  function stop() {
    generation++
    running = null
    if (timer) clearInterval(timer)
    timer = null
    if (settleTimer) clearTimeout(settleTimer)
    settleTimer = null
    stopStream()
  }

  return {
    get: () => current,
    refresh,
    // What the session started, from its messages; a change of what is followed is read at once.
    follow(next) {
      const keys = (list) => list.map((item) => `${item.key}|${item.pr ?? ""}|${item.builder ?? ""}`).join(",")
      if (keys(next) === keys(items)) return
      items = next
      if (!items.length) {
        stop()
        return set({ state: "off", items: [] })
      }
      generation++
      running = null
      if (timer) void refresh()
      else start()
    },
    onChange(watcher) {
      watchers.add(watcher)
      return () => watchers.delete(watcher)
    },
    subscribe(listener) {
      // Nobody was looking: nothing kept from before is shown (the account, the company or the store may have
      // changed since), the stream may be tried again, and a fresh read starts now.
      if (!listeners.size) {
        stop()
        streamRefused = false
        reconnectMs = RECONNECT_MS
        current = { state: items.length ? "loading" : "off", items: [] }
      }
      listeners.add(listener)
      listener(current)
      start()
      return () => {
        listeners.delete(listener)
        if (!listeners.size) stop()
      }
    },
  }
}
