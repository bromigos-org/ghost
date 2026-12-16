import assert from "node:assert/strict"
import http from "node:http"

// The store's own rules for a device's events (agents sessions/sessions.py and agentlib/sessionids.py):
// the anchor, the interactive key, and the registration's endpoint.
export const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
const MACHINE = "[A-Za-z0-9][A-Za-z0-9._-]{0,63}"
export const ANCHOR_RE = new RegExp(`^ghost:${MACHINE}/${UUID}$`)
export const KEY_RE = new RegExp(`^(?:claude|codex|ghost)/${MACHINE}/${UUID}/[a-z0-9][a-z0-9._-]{0,40}$`)
export const PANE_RE = /^[A-Za-z0-9%][A-Za-z0-9._:%-]{0,63}$/
export const TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/

// A stand-in for the session store's people's port: POST /v1/t/<company>/own/append with a person's token.
// Like the store, it puts the token's account on every event, lets the first account own an anchor, keeps
// one event per key, and is 404 for a company the account is not a member of.
export async function fakeStore({ accounts = { "tok-ana": "acct-ana", "tok-bo": "acct-bo" }, members = { acme: ["acct-ana", "acct-bo"] } } = {}) {
  const sessions = new Map() // anchor -> { company, opened_by, events: [] }
  const keys = new Set()
  const requests = []
  const server = http.createServer((req, res) => {
    let body = ""
    req.on("data", (chunk) => (body += chunk))
    req.on("end", () => {
      const reply = (status, value) => {
        res.writeHead(status, { "content-type": "application/json" })
        res.end(JSON.stringify(value))
      }
      const sub = accounts[(req.headers.authorization ?? "").replace(/^Bearer /, "")]
      requests.push({ url: req.url, sub })
      if (!sub) return reply(401, { error: { code: "unauthorized", message: "unauthorized" } })
      const notFound = () => reply(404, { error: { code: "not_found", message: "not found" } })
      const tenant = /^\/v1\/t\/([a-z0-9-]+)\//.exec(req.url)?.[1]
      if (tenant && !(members[tenant] ?? []).includes(sub)) return notFound()
      const idOf = (anchor) => `ses_${anchor}`
      const byId = (id) => [...sessions.entries()].find(([anchor]) => idOf(anchor) === id)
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
        if (keys.has(event.source.key)) return { status: "duplicate", session_id: `ses_${anchor}` }
        keys.add(event.source.key)
        const session = kept ?? { company: match[1], opened_by: sub, title: null, events: [] }
        if (event.session.title) session.title = event.session.title
        session.events.push({ type: event.type, payload: event.payload, actor: { kind: "person", id: sub } })
        sessions.set(anchor, session)
        return { status: "appended", session_id: `ses_${anchor}` }
      })
      reply(200, { receipts })
    })
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  return { url: `http://127.0.0.1:${server.address().port}`, sessions, requests, close: () => new Promise((resolve) => server.close(resolve)) }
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
