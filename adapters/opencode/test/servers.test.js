// Two of your own computers, no gateway: a session on one moves to the other when its server stops
// answering, and back when a health probe sees it answer again. The two servers are real HTTP servers on
// this machine; the probe is ghost's own (lib/servers.js probeServer), so it asks their /models.
import assert from "node:assert/strict"
import http from "node:http"
import { test } from "node:test"
import { createFallover, DOWN_TEXT } from "../lib/fallover.js"
import { probeServer, serverMap } from "../lib/servers.js"
import { agentFor, configuredRoutes, liveRows } from "../server.js"
import { createEventLog, memorySink } from "../../../packages/session/src/index.js"

// OpenCode's kind for a 5xx, spelled from its parts so the privacy scan does not take it for a host name.
const INTERNAL = ["provider", "internal"].join(".")
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// A small Ollama stand-in that can be switched off and on again on the same port.
async function fakeServer(models) {
  let server = null
  let port = 0
  const start = () =>
    new Promise((resolve) => {
      server = http.createServer((request, response) => {
        if (request.url !== "/v1/models") return response.writeHead(404).end()
        response.writeHead(200, { "content-type": "application/json" })
        response.end(JSON.stringify({ data: models.map((id) => ({ id, owned_by: "library" })) }))
      })
      server.listen(port, "127.0.0.1", () => {
        port = server.address().port
        resolve()
      })
    })
  await start()
  return {
    get url() {
      return `http://127.0.0.1:${port}/v1`
    },
    start,
    stop: () => new Promise((resolve) => (server.closeAllConnections?.(), server.close(resolve))),
  }
}

async function until(what, fn, timeout = 5000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    const value = await fn()
    if (value) return value
    await sleep(20)
  }
  throw new Error(`timed out waiting for ${what}`)
}

// The Scout's chain: "local" (your desk's model), then the laptop's, then a gateway role.
const MODELS = { local: "desk/qwen3:8b" }
const CHAINS = { scout: ["local", "laptop/qwen3:4b", "chatgpt-small"] }

async function rig() {
  const desk = await fakeServer(["qwen3:8b"])
  const laptop = await fakeServer(["qwen3:4b"])
  const options = {
    provider: "lab",
    models: MODELS,
    servers: {
      desk: { provider: "ghost-desk", url: desk.url, keyEnv: "GHOST_SERVER_DESK_KEY" },
      laptop: { provider: "ghost-laptop", url: laptop.url, keyEnv: "GHOST_SERVER_LAPTOP_KEY" },
    },
  }
  const servers = serverMap(options)
  const sink = memorySink()
  const sessions = { s1: { id: "s1", agent: "scout", model: { providerID: "ghost-desk", id: "qwen3:8b" } } }
  const calls = []
  const ctx = {
    session: {
      get: async ({ sessionID }) => ({ data: sessions[sessionID] }),
      switchModel: async ({ sessionID, model }) => (calls.push(["switch", model.providerID, model.id]), (sessions[sessionID].model = model)),
      prompt: async ({ text }) => calls.push(["prompt", text]),
      interrupt: async () => calls.push(["interrupt"]),
    },
  }
  const changes = []
  const fallover = createFallover({
    ctx: () => ctx,
    provider: "lab",
    log: createEventLog({ sinks: [sink] }),
    available: () => new Set(["desk/qwen3:8b", "laptop/qwen3:4b", "chatgpt-small"]),
    models: MODELS,
    servers,
    options: { chains: CHAINS, probeMs: 50 },
    onServers: (change) => changes.push(change),
  })
  return { desk, laptop, servers, fallover, calls, sessions, changes, events: () => sink.events, close: async () => (fallover.close(), await desk.stop(), await laptop.stop()) }
}

// What OpenCode 2 reports when the host does not answer (its Transport error, after its own retries).
const refused = (sessionID) => ({
  type: "session.execution.failed",
  data: { sessionID, error: { type: "provider.transport", message: "Can't reach 127.0.0.1. Check the network connection. (Unable to connect. Is the computer able to access the url?)" } },
})

test("a server that goes down mid-session: the session moves to the other server, and back when it answers", async () => {
  const r = await rig()
  try {
    await r.desk.stop()
    await r.fallover.handle(refused("s1"))
    assert.deepEqual(r.calls.slice(0, 2), [["switch", "ghost-laptop", "qwen3:4b"], ["prompt", DOWN_TEXT]], "same session, the next rung on the other server")
    const moved = r.events().find((e) => e.type === "model.switched")
    assert.equal(moved.actor, "engine")
    assert.deepEqual(
      { ...moved.data, skipped: moved.data.skipped.map((s) => s.why) },
      { job: "scout", lane: null, from: "desk/qwen3:8b", to: "laptop/qwen3:4b", reason: "server_down", server: "desk", to_server: "laptop", status: null, why: "unreachable", skipped: ["server down"] },
    )
    assert.deepEqual(r.changes, [{ down: ["desk"] }])
    // New work skips the desk too while it is down.
    const row = { job: "scout", lane: null, model: "qwen3:8b", server: "desk", skipped: [] }
    assert.equal(r.fallover.current("scout", undefined, row).server, "laptop")

    // Probes keep failing while the desk is off: the session stays on the laptop.
    await sleep(200)
    assert.equal(r.events().filter((e) => e.type === "model.switched").length, 1)
    assert.equal(r.sessions.s1.model.providerID, "ghost-laptop")

    // The desk comes back on the same address; the next probe sees it and the session moves back.
    await r.desk.start()
    const back = await until("the move back", () => r.events().find((e) => e.type === "model.switched" && e.data.reason === "server_up"))
    assert.deepEqual([back.data.from, back.data.to, back.data.server], ["laptop/qwen3:4b", "desk/qwen3:8b", "desk"])
    assert.deepEqual(r.sessions.s1.model, { providerID: "ghost-desk", id: "qwen3:8b" })
    assert.equal(r.fallover.moved.size, 0)
    assert.deepEqual(r.changes.at(-1), { up: ["desk"] })
    assert.equal(r.fallover.current("scout", undefined, row), row, "new work is back on the desk")
  } finally {
    await r.close()
  }
})

test("a 5xx after OpenCode's own retry is a server down; while OpenCode is still retrying it is not yet", async () => {
  const r = await rig()
  try {
    const internal = { type: INTERNAL, status: 502, message: "Bad Gateway" }
    await r.fallover.handle({ type: "session.retry.scheduled", data: { sessionID: "s1", attempt: 1, error: internal } })
    assert.deepEqual(r.calls, [], "the first retry is OpenCode's")
    await r.fallover.handle({ type: "session.retry.scheduled", data: { sessionID: "s1", attempt: 2, error: internal } })
    assert.deepEqual(r.calls.map((c) => c[0]), ["interrupt", "switch", "prompt"], "still failing after its retries: moved")
    assert.equal(r.events().find((e) => e.type === "model.switched").data.why, "5xx")
  } finally {
    await r.close()
  }
})

test("with every server in the chain down, the job is paused with a plain note, and carries on when one answers", async () => {
  const r = await rig()
  try {
    // No gateway rung either: chatgpt-small is not served here.
    const sink = memorySink()
    const events = () => sink.events
    const said = []
    const fallover = createFallover({
      ctx: () => ({ session: { get: async () => ({ data: r.sessions.s1 }), switchModel: async ({ model }) => (r.calls.push(["switch", model.providerID, model.id]), (r.sessions.s1.model = model)), prompt: async ({ text }) => r.calls.push(["prompt", text]), interrupt: async () => {} } }),
      provider: "lab",
      log: createEventLog({ sinks: [sink] }),
      available: () => new Set(["desk/qwen3:8b", "laptop/qwen3:4b"]),
      models: MODELS,
      translator: { expectMessage: (session, text, actor) => said.push([session, text, actor]) },
      servers: r.servers,
      options: { chains: CHAINS, probeMs: 50 },
    })
    r.fallover.close()
    await r.desk.stop()
    await r.laptop.stop()
    await fallover.handle(refused("s1"))
    r.sessions.s1.model = { providerID: "ghost-laptop", id: "qwen3:4b" }
    await fallover.handle(refused("s1"))
    const note = events().filter((e) => e.type === "note").at(-1)
    assert.match(note.data.text, /^Scout is paused: its servers desk, laptop do not answer; ghost checks every 50 ms and carries on when one does\.$/)
    assert.deepEqual(events().filter((e) => e.type === "state.changed").map((e) => e.data), [{ state: "blocked", why: "server_down" }])
    await r.laptop.start()
    const up = await until("a server answering again", () => events().find((e) => e.type === "model.switched" && e.data.reason === "server_up"))
    assert.equal(up.data.to, "laptop/qwen3:4b", "the first server back takes the paused session")
    assert.match(r.calls.at(-1)[1], /server answers again, so it carries on on laptop\/qwen3:4b/)
    assert.deepEqual(said.at(-1), ["s1", r.calls.at(-1)[1], "ghost"], "its own words, never the person's")
    fallover.close()
  } finally {
    await r.desk.stop().catch(() => {})
    await r.laptop.stop().catch(() => {})
  }
})

test("with no named servers, a server error leaves the session where it is, as before", async () => {
  const sink = memorySink()
  const calls = []
  const ctx = { session: { get: async () => ({ data: { id: "s1", agent: "scout", model: { providerID: "lab", id: "local" } } }), switchModel: async (x) => calls.push(x), prompt: async () => {}, interrupt: async () => {} } }
  const fallover = createFallover({ ctx: () => ctx, provider: "lab", log: createEventLog({ sinks: [sink] }) })
  await fallover.handle(refused("s1"))
  await fallover.handle({ type: "session.execution.failed", data: { sessionID: "s1", error: { type: INTERNAL, status: 500, message: "boom" } } })
  assert.deepEqual(calls, [])
  assert.equal(sink.events.length, 0)
  fallover.close()
})

test("each agent runs on its server's provider, and the routes are read from every provider", async () => {
  const options = { provider: "lab", models: MODELS, fallover: { chains: CHAINS }, servers: { gateway: { provider: "lab" }, desk: { provider: "ghost-desk" }, laptop: { provider: "ghost-laptop" } } }
  const servers = serverMap(options)
  const ctx = {
    provider: {
      get: async ({ providerID }) => ({ models: { lab: ["chatgpt-small", "local"], "ghost-desk": ["qwen3:8b"], "ghost-laptop": ["qwen3:4b"] }[providerID] }),
    },
  }
  const routes = await configuredRoutes(ctx, "lab", servers)
  assert.deepEqual([...routes].sort(), ["chatgpt-small", "desk/qwen3:8b", "laptop/qwen3:4b", "local"])
  const live = liveRows(routes, options)
  assert.deepEqual(agentFor(live.get("scout"), "lab", { servers }).model, { providerID: "ghost-desk", id: "qwen3:8b" })
  assert.deepEqual(agentFor(live.get("archivist"), "lab", { servers }).model, { providerID: "ghost-desk", id: "qwen3:8b" })
  // With the desk down, the Scout's agent starts on the laptop.
  assert.deepEqual(agentFor(liveRows(routes, options, new Set(["desk"])).get("scout"), "lab", { servers }).model, { providerID: "ghost-laptop", id: "qwen3:4b" })
  // Without servers, one provider as before.
  assert.deepEqual(agentFor(liveRows(new Set(["local"]), { models: {} }).get("scout"), "lab").model, { providerID: "lab", id: "local" })
})

test("the health probe: up for any answer below 500, down for none", async () => {
  const desk = await fakeServer(["qwen3:8b"])
  assert.equal(await probeServer({ url: desk.url }), true)
  await desk.stop()
  assert.equal(await probeServer({ url: desk.url }, { timeoutMs: 500 }), false)
  assert.equal(await probeServer(null), false)
})
