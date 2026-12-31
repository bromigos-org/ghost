import assert from "node:assert/strict"
import crypto from "node:crypto"
import http from "node:http"
import zlib from "node:zlib"

// The store's own rules for a device's events (agents sessions/sessions.py and agentlib/sessionids.py):
// the anchor, the interactive key, and the registration's endpoint.
export const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
const MACHINE = "[A-Za-z0-9][A-Za-z0-9._-]{0,63}"
export const ANCHOR_RE = new RegExp(`^ghost:${MACHINE}/${UUID}$`)
export const KEY_RE = new RegExp(`^(?:claude|codex|ghost)/${MACHINE}/${UUID}/[a-z0-9][a-z0-9._-]{0,40}$`)
export const PANE_RE = /^[A-Za-z0-9%][A-Za-z0-9._:%-]{0,63}$/
export const TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/

// The store names a session after its anchor: the same one for its events, its words and its history.
export const sessionIdOf = (anchor) => `ses_${crypto.createHash("sha256").update(anchor).digest("hex").slice(0, 26)}`

// "The same event" for the store: everything it says, whatever the order of its fields, and not its title.
const canonical = (value) => JSON.stringify(value, (key, one) => (one && typeof one === "object" && !Array.isArray(one) ? Object.fromEntries(Object.entries(one).sort(([a], [b]) => (a < b ? -1 : 1))) : one))
const saysOf = (event) => canonical([event.type, event.session.anchor, event.session.kind, event.occurred_at, event.actor, event.attempt ?? null, event.parent_seq ?? null, event.class, event.payload, event.evidence ?? []])

// A stand-in for the session store's people's port: POST /v1/t/<company>/own/append with a person's token.
// Like the store (its docs, "Your own sessions"), it puts the token's account on every event, lets the first account own an anchor,
// and is 404 for a company the account is not a member of. It keeps one event per key: the same again is a duplicate, another
// under that key a conflict, and a batch with one answers 409 with every receipt. recorded/own-append.json holds what the real
// store answered, and what it compares; sync.test.js puts the same requests to this one.
export async function fakeStore({ accounts = { "tok-ana": "acct-ana", "tok-bo": "acct-bo" }, members = { acme: ["acct-ana", "acct-bo"] }, histories: keepsHistories = true, failPut = null, refusePut = null, away = null, refuseBatch = null, receiptsOf = (receipts) => receipts } = {}) {
  const histories = new Map() // anchor -> { session_id, sub, label, streams }
  const historyPuts = []
  const sessions = new Map() // anchor -> { company, opened_by, events: [] }
  const keys = new Map() // key -> what the store compares (`saysOf`)
  const requests = []
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on("data", (chunk) => chunks.push(chunk))
    req.on("end", () => {
      const sent = Buffer.concat(chunks)
      const body = sent.toString("utf8")
      const reply = (status, value) => {
        res.writeHead(status, { "content-type": "application/json" })
        res.end(JSON.stringify(value))
      }
      const sub = accounts[(req.headers.authorization ?? "").replace(/^Bearer /, "")]
      requests.push({ url: req.url, sub })
      if (away?.(req)) return reply(503, { error: { code: "unavailable", message: "starting" } })
      if (!sub) return reply(401, { error: { code: "unauthorized", message: "unauthorized" } })
      const notFound = () => reply(404, { error: { code: "not_found", message: "not found" } })
      const tenant = /^\/v1\/t\/([a-z0-9-]+)\//.exec(req.url)?.[1]
      if (tenant && !(members[tenant] ?? []).includes(sub)) return notFound()
      const idOf = sessionIdOf
      const byId = (id) => [...sessions.entries()].find(([anchor]) => idOf(anchor) === id)
      // Your sessions' whole histories (own/history; agents sessions/history.py), with the store's own rules.
      const url = new URL(req.url, "http://x")
      const own = new RegExp(`^/v1/t/${tenant}/own/history(?:/([^/]+)(?:/([^/]+)(?:/(\\d+))?)?)?$`).exec(url.pathname)
      if (own) {
        if (!keepsHistories) return reply(409, { error: { code: "not_enabled", message: "this lab keeps no full histories yet" } })
        const mine = own[1] ? [...histories.values()].find((entry) => entry.session_id === own[1] && entry.sub === sub) : null
        if (own[1] && !mine) return notFound()
        if (req.method === "POST" && own[1] && own[2] === "forget") {
          histories.delete(mine.anchor)
          return reply(200, { status: "forgotten" })
        }
        if (req.method === "POST") {
          const q = Object.fromEntries(url.searchParams)
          assert.deepEqual(Object.keys(q).sort(), ["anchor", "epoch", "first_turn", "part", "sha256", "stream", "turns"])
          assert.match(q.anchor, new RegExp(`^(?:claude|codex|ghost):${MACHINE}/${UUID}$`))
          assert.match(q.stream, /^(main|sub-[A-Za-z0-9][A-Za-z0-9_-]{0,90})$/)
          assert.equal(crypto.createHash("sha256").update(sent).digest("hex"), q.sha256)
          assert.ok(sent.length <= 8 * 1024 * 1024)
          const [epoch, part, first_turn, turns] = [q.epoch, q.part, q.first_turn, q.turns].map(Number)
          historyPuts.push({ anchor: q.anchor, stream: q.stream, epoch, part, bytes: sent.length })
          if (failPut?.(historyPuts.length)) return reply(503, { error: { code: "unavailable", message: "the history's storage did not answer" } })
          if (refusePut?.(q)) return reply(400, { error: { code: "bad_request", message: "not this one" } })
          const entry = histories.get(q.anchor) ?? { anchor: q.anchor, session_id: sessionIdOf(q.anchor), sub, label: null, streams: {} }
          if (entry.sub !== sub) return notFound()
          let stream = entry.streams[q.stream] ?? { epoch: 0, parts: [] }
          const refuse = (code) => reply(409, { error: { code, message: code, epoch: stream.epoch, next: stream.parts.length + 1 } })
          if (epoch < stream.epoch) return refuse("older_epoch")
          if (epoch > stream.epoch) {
            if (part !== 1) return refuse("part_missing")
            stream = { epoch, parts: [] }
          }
          if (part > stream.parts.length + 1) return refuse("part_missing")
          const there = stream.parts[part - 1]
          if (there?.sha256 === q.sha256) return reply(200, { session_id: entry.session_id, status: "present" })
          if (there && part !== stream.parts.length) return refuse("part_settled")
          if (there && first_turn + turns < there.first_turn + there.turns) return refuse("part_behind")
          stream.parts[part - 1] = { part, sha256: q.sha256, bytes: sent.length, raw_bytes: zlib.gunzipSync(sent).length, first_turn, turns, body: sent }
          entry.streams[q.stream] = stream
          if (q.stream === "main" && part === 1) entry.label = JSON.parse(zlib.gunzipSync(sent).toString("utf8").split("\n")[0]).label ?? null
          histories.set(q.anchor, entry)
          return reply(200, { session_id: entry.session_id, status: "kept", bytes: sent.length })
        }
        if (own[3]) {
          const part = mine.streams[own[2]]?.parts[Number(own[3]) - 1]
          if (!part) return notFound()
          res.writeHead(200, { "content-type": "application/gzip" })
          return res.end(part.body)
        }
        if (own[1]) return reply(200, { session_id: mine.session_id, anchor: mine.anchor, label: mine.label, streams: Object.fromEntries(Object.entries(mine.streams).map(([name, { epoch, parts }]) => [name, { epoch, parts: parts.map(({ body: _, ...part }) => part) }])) })
        const rows = [...histories.values()].filter((entry) => entry.sub === sub)
        return reply(200, { histories: rows.map((entry) => ({ session_id: entry.session_id, short_id: null, engine: entry.anchor.split(":")[0], anchor: entry.anchor, label: entry.label, turns: entry.streams.main?.parts.reduce((sum, part) => sum + part.turns, 0) ?? 0, bytes: 1, subagents: Object.keys(entry.streams).filter((name) => name !== "main").length, updated_at: "2026-12-16T20:00:00Z" })) })
      }
      // Your own session's transcript (own/transcript): a ghost: anchor this account opened; read back by it alone.
      if (req.method === "POST" && req.url === `/v1/t/${tenant}/own/transcript`) {
        const { anchor, run, lines, ...rest } = JSON.parse(body)
        assert.deepEqual(rest, {})
        assert.match(anchor, ANCHOR_RE)
        assert.match(run, /^[0-9]{1,15}\.[0-9]{1,4}$/)
        assert.ok(lines.length >= 1 && lines.length <= 200 && Buffer.byteLength(body) <= 72 * 1024)
        const kept = sessions.get(anchor)
        if (!kept || kept.opened_by !== sub) return notFound()
        kept.lines ??= []
        let added = 0
        let duplicate = 0
        for (const line of lines) {
          assert.ok(["note", "say", "run", "output", "edit", "read", "tool", "system"].includes(line.kind))
          assert.ok(line.text.length <= 8000)
          assert.match(line.at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/)
          if (kept.lines.some((have) => have.key === `${run}/${line.k}`)) {
            duplicate++
            continue
          }
          kept.lines.push({ key: `${run}/${line.k}`, n: kept.lines.length + 1, at: line.at, kind: line.kind, text: line.text })
          added++
        }
        return reply(200, { schema: 1, status: "kept", kept: added, duplicate, last_n: kept.lines.length })
      }
      if (req.method === "GET" && req.url.startsWith(`/v1/t/${tenant}/sessions?`)) {
        const rows = [...sessions.entries()].filter(([, kept]) => kept.company === tenant).map(([anchor, kept], i) => ({ session_id: idOf(anchor), short_id: `GS-${100 + i}`, title: kept.title ?? "Interactive session", snapshot: { lane: kept.events.findLast((event) => event.type === "state.changed")?.payload.lane ?? null }, updated_at: "2026-12-16T20:00:00Z", engine: "ghost", kind: "interactive" }))
        return reply(200, { schema: 1, sessions: rows })
      }
      const reading = /^\/v1\/t\/[a-z0-9-]+\/sessions\/([^/?]+)\/transcript\?after=(\d+)&limit=(\d+)$/.exec(req.url)
      if (req.method === "GET" && reading) {
        const found = byId(decodeURIComponent(reading[1]))
        if (!found || found[1].opened_by !== sub) return notFound()
        const all = found[1].lines ?? []
        const page = all.filter((line) => line.n > Number(reading[2])).slice(0, Number(reading[3]))
        return reply(200, { schema: 1, lines: page.map(({ key, ...line }) => line), next: page.length && page.at(-1).n < all.length ? page.at(-1).n : null, state: { lines: all.length } })
      }
      const match = /^\/v1\/t\/([a-z0-9-]+)\/own\/append$/.exec(req.url)
      if (req.method !== "POST" || !match) return reply(404, { error: { code: "not_found", message: "not found" } })
      if (!(members[match[1]] ?? []).includes(sub)) return reply(404, { error: { code: "not_found", message: "not found" } })
      const batch = JSON.parse(body)
      assert.equal(batch.schema, 1)
      if (refuseBatch?.(batch)) return reply(400, { error: { code: "bad_request", message: "bad request" } })
      assert.ok(batch.events.length >= 1 && batch.events.length <= 50)
      assert.ok(Buffer.byteLength(body) <= 64 * 1024)
      const receipts = batch.events.map((event) => {
        const anchor = event.session.anchor
        assert.match(anchor, ANCHOR_RE)
        assert.match(event.source.key, KEY_RE)
        assert.equal(event.source.key.split("/").slice(0, 3).join("/"), `ghost/${anchor.slice("ghost:".length)}`, "the key names its own session")
        assert.match(event.occurred_at, TIME_RE)
        assert.equal(event.session.kind, "interactive")
        if (!event.session.share_titles) assert.equal(event.session.title, undefined, "no task text without share_titles")
        if (event.type === "session.registered") {
          assert.equal(event.payload.engine, "ghost")
          assert.equal(event.payload.engine_session, anchor.split("/").at(-1))
          assert.match(event.payload.endpoint.pane_id, PANE_RE)
        }
        const kept = sessions.get(anchor)
        if (kept && kept.opened_by !== sub) return { status: "refused", reason: "anchor_not_yours" }
        const says = saysOf(event)
        const state = kept?.events.findLast((one) => one.type === "state.changed")
        // The state it has already is not written again, whatever its key.
        if (event.type === "state.changed" && state && canonical(state.payload) === canonical(event.payload)) return { status: "unchanged", session_id: sessionIdOf(anchor) }
        if (keys.has(event.source.key)) return keys.get(event.source.key) === says ? { status: "duplicate", session_id: sessionIdOf(anchor) } : { status: "conflict", reason: "same_key_other_content", session_id: sessionIdOf(anchor) }
        keys.set(event.source.key, says)
        const session = kept ?? { company: match[1], opened_by: sub, title: null, events: [] }
        if (event.session.title) session.title = event.session.title
        session.events.push({ type: event.type, payload: event.payload, actor: { kind: "person", id: sub } })
        sessions.set(anchor, session)
        return { status: "appended", session_id: sessionIdOf(anchor) }
      })
      reply(receipts.some((receipt) => receipt.status === "conflict") ? 409 : 200, { schema: 1, receipts: receiptsOf(receipts, batch) })
    })
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  return { url: `http://127.0.0.1:${server.address().port}`, sessions, histories, historyPuts, requests, close: () => new Promise((resolve) => server.close(resolve)) }
}


// A stand-in for the account service (an OpenID Connect issuer with the device grant): discovery, device
// authorization, the token endpoint (pending until approved, then tokens; refresh tokens rotate and a spent
// one is refused), userinfo and revocation. Every access token it gives is added to `accounts`, so the
// stand-in store takes it as that account.
export async function fakeAccountService({ accounts, sub = "acct-ana", name = "ana", pendingPolls = 1, expiresIn = 3600, refuseScopes = false } = {}) {
  const state = { polls: 0, approved: false, refresh: new Set(), revoked: [], issued: 0, scopes: [], deviceAsks: 0 }
  const server = http.createServer((req, res) => {
    let body = ""
    req.on("data", (chunk) => (body += chunk))
    req.on("end", () => {
      const reply = (status, value) => {
        res.writeHead(status, { "content-type": "application/json" })
        res.end(JSON.stringify(value))
      }
      const base = `http://127.0.0.1:${server.address().port}`
      const fields = Object.fromEntries(new URLSearchParams(body))
      if (req.url === "/.well-known/openid-configuration")
        return reply(200, { issuer: base, device_authorization_endpoint: `${base}/device`, token_endpoint: `${base}/token`, userinfo_endpoint: `${base}/me`, revocation_endpoint: `${base}/revoke` })
      if (req.url === "/device") {
        state.deviceAsks++
        state.scopes.push(fields.scope)
        assert.equal(fields.client_id, "bromigos-cli")
        if (refuseScopes && fields.scope.includes("ghosts:send")) return reply(400, { error: "invalid_scope" })
        return reply(200, { device_code: "dev-1", user_code: "ABCD-EFGH", verification_uri: `${base}/activate`, verification_uri_complete: `${base}/activate?user_code=ABCD-EFGH`, expires_in: 600, interval: 1 })
      }
      const issue = () => {
        state.issued++
        const access = `acc-${state.issued}`
        const refresh = `ref-${state.issued}`
        accounts[access] = sub
        state.refresh.add(refresh)
        return { access_token: access, refresh_token: refresh, expires_in: expiresIn, token_type: "Bearer", scope: "openid lab:read ghosts:send" }
      }
      if (req.url === "/token" && fields.grant_type === "urn:ietf:params:oauth:grant-type:device_code") {
        state.polls++
        if (state.polls <= pendingPolls) return reply(400, { error: "authorization_pending" })
        return reply(200, issue())
      }
      if (req.url === "/token" && fields.grant_type === "refresh_token") {
        if (!state.refresh.delete(fields.refresh_token)) return reply(400, { error: "invalid_grant" })
        return reply(200, issue())
      }
      if (req.url === "/me") return accounts[(req.headers.authorization ?? "").replace(/^Bearer /, "")] ? reply(200, { sub, preferred_username: name }) : reply(401, {})
      if (req.url === "/revoke") {
        state.revoked.push(fields.token)
        state.refresh.delete(fields.token)
        return reply(200, {})
      }
      reply(404, {})
    })
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  return { url: `http://127.0.0.1:${server.address().port}`, state, close: () => new Promise((resolve) => server.close(resolve)) }
}
