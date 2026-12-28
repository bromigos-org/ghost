// "Work I started": what a session's tool calls started, where each stands from the store's answers, which
// changes earn a toast, and the live feed (reads, the change stream, unavailable).
import assert from "node:assert/strict"
import fs from "node:fs"
import http from "node:http"
import path from "node:path"
import { test } from "node:test"
import { changeOf, changes, createWorkFeed, opened, prOfUrl, readWork, sessionWork, stepOf } from "../src/index.js"
import { tempDir } from "../../../test/temp.js"

const NOW = Date.parse("2026-12-21T21:00:00Z")
const done = (name, input, text, at = 1) => ({ type: "tool", name, time: { created: at, completed: at }, state: { status: "completed", input, content: [{ type: "text", text }] } })
const say = (...parts) => ({ type: "assistant", content: parts })

test("what a session started: builders, filed tickets and the pull requests gh opened; nothing it only read", () => {
  const builder = done("bromigos_act", { tool: "start_builder", arguments: { company: "acme", card: "ACME-12", kind: "engine" } }, JSON.stringify({ tool: "start_builder", answer: { company: "acme", card: "ACME-12", status: "queued", builder_id: "bld_x" } }), 3)
  const filed = done("bromigos_act", { tool: "file_ticket", arguments: { title: "Fix the cart" } }, JSON.stringify({ answer: { ref: "ACME-40", url: "https://tracker.example/ACME-40", title: "Fix the cart total", result: "filed", by: "vector" } }), 1)
  const pr = done("bash", { command: "/opt/as-me.sh gh pr create -R acme/app --title x" }, "https://github.com/acme/app/pull/77\n", 2)
  const read = done("bash", { command: "gh pr view 78" }, "https://github.com/acme/app/pull/78", 4)
  const refused = done("bromigos_act", { tool: "start_builder", arguments: { card: "ACME-13" } }, JSON.stringify({ answer: { card: "ACME-13", status: "refused" } }), 5)
  const ticket = done("ticket", { title: "Tidy the logs" }, "Filed ACME-41 in Acme / Web: Tidy the logs (https://tracker.example/ACME-41)", 6)
  const failed = { ...pr, state: { ...pr.state, status: "error" } }
  const items = sessionWork([[say(filed, pr), say(builder, read)], [say(refused, ticket, failed)]])
  assert.deepEqual(items.map((item) => [item.kind, item.card ?? item.pr]), [["ticket", "ACME-40"], ["pr", "acme/app#77"], ["builder", "ACME-12"], ["ticket", "ACME-41"]])
  // No address is taken from the tool's words, where a title can put one: Enter goes through the store.
  assert.equal(items[3].url, null)
  const tricky = done("ticket", { title: "x" }, "Filed ACME-42 in Acme / Web: see (https://evil.example/x)", 8)
  assert.equal(sessionWork([[say(tricky)]])[0].url, null)
  // A builder started on a ticket this session filed is that ticket, now a builder's.
  const again = sessionWork([[say(filed, done("bromigos_act", { tool: "start_builder", arguments: { card: "ACME-40" } }, JSON.stringify({ answer: { card: "ACME-40", status: "queued", builder_id: "bld_y", by: "vector" } }), 9))]])
  assert.deepEqual(again.map((item) => [item.kind, item.card, item.title, item.builder]), [["builder", "ACME-40", "Fix the cart total", "bld_y"]])
  // OpenCode's Code Mode: the act calls ran inside `execute`; its metadata lists them, its result holds the answers.
  const code = {
    type: "tool", name: "execute", time: { completed: 7 },
    state: {
      status: "completed",
      input: { code: "const a = await tools.bromigos.act({...}); const b = await tools.bromigos.act({...}); return [a, b]" },
      content: [{ type: "text", text: JSON.stringify([{ tool: "file_ticket", answer: { ref: "ACME-50", title: "Second", result: "filed", by: "vector" } }, JSON.stringify({ tool: "start_builder", answer: { card: "ACME-12", status: "queued", builder_id: "bld_z", by: "vector" } })]) }],
      metadata: { toolCalls: [
        { tool: "bromigos.act", status: "completed", input: { tool: "start_builder", arguments: { card: "ACME-12" } } },
        { tool: "bromigos.act", status: "completed", input: { tool: "file_ticket", arguments: { title: "Second" } } },
        { tool: "bromigos.act", status: "error", input: { tool: "file_ticket", arguments: { title: "Third" } } },
        { tool: "bromigos.search", status: "completed", input: { q: "x" } },
      ] },
    },
  }
  assert.deepEqual(opened(code).map((one) => [one.kind, one.card, one.title]), [["builder", "ACME-12", null], ["ticket", "ACME-50", "Second"]])
  assert.deepEqual(opened({ ...code, state: { ...code.state, metadata: {} } }), [])
  assert.equal(prOfUrl("see https://github.com/acme/app/pull/12 and https://github.com/acme/app/pull/13"), "acme/app#13")
  assert.deepEqual(opened({ type: "text" }), [])
})

const item = { kind: "ticket", key: "card:ACME-40", card: "ACME-40" }
const snap = (snapshot, more = {}) => ({ snapshot, attempts: [{}], provider_refs: [], ...more })

test("each step from ticket to live, from what the store knows", () => {
  const step = (parts) => stepOf(item, parts)
  assert.equal(step({}).step, "filed")
  assert.equal(step({ session: { snapshot: { lane: "queued", plain: "Queued: starts when a ghost is free" }, attempts: [] } }).waiting, true)
  assert.equal(step({ session: snap({ lane: "working", phrase: "Writing" }) }).step, "writing")
  const pr = { provider_refs: [{ display: "acme/app#77", native_kind: "pull_request", url: "https://github.com/acme/app/pull/77" }] }
  assert.deepEqual([step({ session: snap({ lane: "working", phrase: "Opening the pull request" }, pr) })].map((s) => [s.step, s.label]), [["pr", "PR #77"]])
  assert.equal(step({ session: snap({ lane: "working", phrase: "Reviewing", flow_step: "review" }, pr) }).step, "review")
  const ci = step({ session: snap({ lane: "working" }, pr), runs: [{ status: "completed", conclusion: "success" }, { status: "in_progress" }, { status: "queued" }] })
  assert.deepEqual([ci.step, ci.detail], ["ci", "1 of 3 checks"])
  const line = step({ session: snap({ lane: "working", flow_step: "merge" }, pr), entry: { position: 2, doing: "waiting" } })
  assert.deepEqual([line.step, line.detail, line.position], ["line", "waiting, 2nd in line", 2])
  assert.equal(step({ session: snap({ flow_step: "pin" }, pr) }).step, "merged")
  assert.equal(step({ session: snap({ flow_step: "publish" }, pr) }).detail, "waiting for the next release")
  assert.equal(step({ session: snap({ flow_step: "live" }, pr) }).step, "live")
})

test("blocked, with its reason in one line: a person or VECTOR, a stopped builder, red checks, a red line, taken out", () => {
  const pr = { provider_refs: [{ display: "acme/app#77", native_kind: "pull_request" }] }
  assert.equal(stepOf(item, { session: snap({ lane: "lead", plain: "Stuck · no pull request (the agent stopped)" }) }).blocked, "Stuck · no pull request")
  assert.equal(stepOf({ kind: "builder", card: "ACME-1" }, { builder: { state: "failed", line: "The builder failed: no worktree" } }).blocked, "The builder failed")
  const red = stepOf(item, { session: snap({ lane: "working" }, pr), runs: [{ status: "completed", conclusion: "success", name: "lint" }, { status: "completed", conclusion: "failure", name: "test" }] })
  assert.deepEqual([red.step, red.blocked], ["ci", "CI failed: test"])
  assert.equal(stepOf(item, { session: snap({}, pr), entry: { position: 1, doing: "testing", verdict: "red", failing: ["build"] } }).blocked, "Merge line red: build")
  assert.equal(stepOf(item, { session: snap({}, pr), out: { what: "dequeued", why: "a conflict with main; rebase it" } }).blocked, "Taken out of the merge line: a conflict with main")
  // Live is never shown as blocked.
  assert.equal(stepOf(item, { session: snap({ lane: "lead", flow_step: "live" }) }).blocked, null)
})

test("a toast for merged, live and newly blocked; nothing for the steps between", () => {
  const at = (step, blocked = null) => ({ step, blocked })
  assert.equal(changeOf(at("review"), at("ci")), null)
  assert.deepEqual(changeOf(at("line"), at("merged")), { kind: "merged", words: "merged" })
  assert.deepEqual(changeOf(at("line"), at("pinned")), { kind: "merged", words: "merged" })
  assert.equal(changeOf(at("merged"), at("pinned")), null)
  assert.deepEqual(changeOf(at("pinned"), at("live")), { kind: "live", words: "live" })
  assert.deepEqual(changeOf(at("ci"), at("ci", "CI failed: test")), { kind: "blocked", words: "CI failed: test" })
  assert.equal(changeOf(at("ci", "CI failed: test"), at("ci", "CI failed: test")), null)
  assert.equal(changeOf(undefined, at("live")), null, "a first reading is not a change")
})

// A stand-in store with the routes readWork asks: builders, checks, the line, resolve and one session.
function fakeStore(world) {
  const seen = []
  const streams = []
  const server = http.createServer((req, res) => {
    seen.push(req.url)
    const url = new URL(req.url, "http://x")
    if (url.pathname.endsWith("/changes/stream")) {
      res.writeHead(200, { "content-type": "text/event-stream" })
      res.write("event: ready\ndata: {}\n\n")
      streams.push(res)
      return
    }
    const answer = url.pathname.endsWith("/builders") ? { builders: world.builders ?? [] }
      : url.pathname === "/v1/checks" ? { runs: world.runs ?? [] }
      : url.pathname === "/v1/line" ? { state: "ok", repos: world.repos ?? [] }
      : url.pathname.endsWith("/resolve") ? (world.resolve?.[url.searchParams.get("ref")] ? { session_id: world.resolve[url.searchParams.get("ref")] } : null)
      : /\/sessions\/ses_/.test(url.pathname) ? world.sessions?.[url.pathname.split("/").at(-1)] ?? null
      : null
    res.writeHead(world.down ? 503 : answer ? 200 : 404, { "content-type": "application/json" })
    res.end(JSON.stringify(answer ?? {}))
  })
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({
    url: `http://127.0.0.1:${server.address().port}`, seen,
    push: (event) => streams.forEach((res) => res.write(`id: acme:9\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)),
    close: () => new Promise((done) => { streams.forEach((res) => res.end()); server.closeAllConnections?.(); server.close(done) }),
  })))
}

const SES = "ses_0000000000000000000000000a"
const world = () => ({
  resolve: { "plane:ACME-40": SES },
  sessions: { [SES]: { session_id: SES, title: "Fix the cart total", snapshot: { lane: "working", phrase: "Merging", flow_step: "merge" }, attempts: [{}], provider_refs: [{ display: "acme/app#77", native_kind: "pull_request" }] } },
  runs: [{ pr_url: "https://github.com/acme/app/pull/77", status: "completed", conclusion: "success" }],
  repos: [{ repo: "acme/app", entries: [{ number: 77, position: 1, doing: "testing", pr_url: "https://github.com/acme/app/pull/77", runs: [{ status: "completed", conclusion: "success" }, { status: "in_progress" }] }], events: [] }],
})

test("readWork: each item's session, checks and place in the line, and where Enter takes you", async () => {
  const store = await fakeStore(world())
  try {
    const get = async (route) => {
      const answer = await fetch(`${store.url}${route}`)
      if (!answer.ok) throw Object.assign(new Error(`${answer.status}`), { code: answer.status === 404 ? "not_found" : "unreachable" })
      return answer.json()
    }
    const [one, two] = await readWork({ items: [item, { kind: "pr", key: "pr:acme/app#5", pr: "acme/app#5" }], get, company: "acme" })
    assert.equal(one.title, "Fix the cart total")
    assert.deepEqual([one.status.step, one.status.detail, one.status.label], ["line", "testing, 1st in line", "merge line"])
    assert.deepEqual(one.open, { url: "https://github.com/acme/app/pull/77", route: `/c/acme/s/${SES}` })
    // A pull request the store has no session for: opened, nothing more is known.
    assert.deepEqual([two.status.step, two.status.label, two.open.route], ["pr", "PR #5", null])
    assert.ok(!store.seen.some((url) => url.includes("/builders")), "no builders asked when none was started")
  } finally {
    await store.close()
  }
})

function home(store) {
  const dir = tempDir("ghost-work-")
  const configFile = path.join(dir, "ghost.json")
  fs.writeFileSync(configFile, JSON.stringify({ account: { store }, companyFolders: { [dir]: "acme" } }))
  return { dir, configFile }
}
const token = async () => ({ token: "tok", who: "#a" })
const until = async (check) => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 10))
}

test("the feed follows what the session started, reads again when the store says it changed, and toasts merged", async () => {
  const state = world()
  const store = await fakeStore(state)
  const { dir, configFile } = home(store.url)
  try {
    const feed = createWorkFeed({ folder: dir, configFile, env: {}, now: () => NOW, every: 3_600_000, token })
    const seen = []
    const toasts = []
    feed.onChange((one, change) => toasts.push(`${one.title}: ${change.kind}`))
    const off = feed.subscribe((now) => seen.push(now))
    assert.equal(seen[0].state, "off", "nothing started yet: nothing to show")
    feed.follow([item])
    await until(() => seen.at(-1).state === "ok")
    assert.equal(seen.at(-1).items[0].status.step, "line")
    await until(() => store.seen.some((url) => url.endsWith("/changes/stream")))
    // It merges: the store says so on the stream, and the feed reads again by itself.
    state.sessions[SES].snapshot = { lane: "done", flow_step: "pin" }
    state.repos[0].entries = []
    store.push({ type: "state.changed", session_id: SES })
    await until(() => seen.at(-1).items?.[0]?.status.step === "merged")
    assert.equal(seen.at(-1).items[0].status.step, "merged")
    assert.deepEqual(toasts, ["Fix the cart total: merged"])
    off()
  } finally {
    await store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("the feed: a store that stops answering keeps the last word with its time; a personal folder is off", async () => {
  const state = world()
  const store = await fakeStore(state)
  const { dir, configFile } = home(store.url)
  try {
    const feed = createWorkFeed({ folder: dir, configFile, env: {}, now: () => NOW, every: 3_600_000, token, stream: async function* () {} })
    const seen = []
    const off = feed.subscribe((now) => seen.push(now))
    feed.follow([item])
    await until(() => seen.at(-1).state === "ok")
    state.down = true
    await new Promise((resolve) => setImmediate(resolve))
    await feed.refresh()
    assert.equal(feed.get().state, "unavailable")
    assert.equal(feed.get().items[0].status.step, "line", "the last word stays")
    fs.writeFileSync(configFile, JSON.stringify({ account: { store: store.url } }))
    await feed.refresh()
    assert.equal(feed.get().state, "off")
    off()
  } finally {
    await store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("the change stream: events with their session, ending at token-expired", async () => {
  const body = ["event: ready\ndata: {\"cursor\":\"\"}\n\n", "id: acme:1\nevent: state.changed\ndata: {\"session_id\":\"ses_a\",\"type\":\"state.changed\"}\n\n", ": keep-alive\n\n", "event: token-expired\ndata: {}\n\n", "event: pr.merged\ndata: {\"session_id\":\"ses_b\"}\n\n"]
  const fetchImpl = async () => ({ ok: true, status: 200, body: body.map((part) => new TextEncoder().encode(part)) })
  const got = []
  for await (const event of changes({ store: "http://x", token: "t", company: "acme", fetchImpl })) got.push(event)
  assert.deepEqual(got, [{ session_id: "ses_a", type: "state.changed" }])
  await assert.rejects(async () => { for await (const _ of changes({ store: "http://x", token: "t", company: "acme", fetchImpl: async () => ({ ok: false, status: 401 }) })); }, (error) => error.code === "signed_out")
})

test("review fixes: a preview is not a ticket filed; a builder by its own id; merging with no place yet; no ids in the words", async () => {
  const preview = done("ticket", { title: "x" }, "Would file in Acme / Web:\n\nFix ACME-9 again\n\nbody", 1)
  const present = done("ticket", { title: "x" }, "Already filed in Acme / Web as ACME-9: x; nothing new was filed", 2)
  assert.deepEqual(sessionWork([[say(preview, present)]]), [])
  const rows = [{ builder_id: "bld_new", card: "ACME-1", state: "working", session_id: "ses_new" }, { builder_id: "bld_old", card: "ACME-1", state: "merged", session_id: "ses_old" }]
  const get = async (route) => {
    if (route.includes("/builders")) return { builders: [...rows].reverse() }
    if (route.includes("/sessions/")) return { snapshot: { lane: "working", flow_step: "merge", phrase: "Merging" }, attempts: [{}], provider_refs: [] }
    if (route.startsWith("/v1/line")) return { state: "unavailable" }
    if (route.startsWith("/v1/checks")) return { state: "unavailable", runs: [] }
    throw Object.assign(new Error("404"), { code: "not_found" })
  }
  const [one] = await readWork({ items: [{ kind: "builder", key: "card:ACME-1", card: "ACME-1", builder: "bld_new" }], get, company: "acme" })
  assert.equal(one.sessionId, "ses_new")
  assert.equal(one.status.step, "line")
  const blocked = stepOf({ kind: "builder", card: "ACME-1" }, { builder: { state: "failed", line: "Builder bld_0123abcd failed on ses_0000000000000000000000000a" } })
  assert.equal(blocked.blocked, "Builder bld_0123abcd failed on ses_0000000000000000000000000a", "stepOf keeps the store's words; readWork names them")
  const named = await readWork({ items: [{ kind: "builder", key: "card:ACME-1", card: "ACME-1" }], get: async (route) => (route.includes("/builders") ? { builders: [{ builder_id: "bld_0123abcd", card: "ACME-1", state: "failed", line: "Builder bld_0123abcd failed on ses_0000000000000000000000000a" }] } : route.startsWith("/v1/") && !route.startsWith("/v1/t/") ? { state: "unavailable" } : Promise.reject(Object.assign(new Error("404"), { code: "not_found" }))), company: "acme" })
  assert.equal(named[0].status.blocked, "Builder failed on")
  const keyed = await readWork({ items: [{ kind: "builder", key: "card:ACME-1", card: "ACME-1" }], get: async (route) => (route.includes("/builders") ? { builders: [{ builder_id: "bld_0123abcd", card: "ACME-1", state: "failed", line: "Builder failed on ACME-12 under GPT-6" }] } : route.startsWith("/v1/") && !route.startsWith("/v1/t/") ? { state: "unavailable" } : Promise.reject(Object.assign(new Error("404"), { code: "not_found" }))), company: "acme" })
  assert.equal(keyed[0].status.blocked, "Builder failed on a ticket under GPT-6")
  // A store that is away for the checks or the line fails the read: the last word stays, no step goes back.
  await assert.rejects(readWork({ items: [{ kind: "pr", key: "pr:a/b#1", pr: "a/b#1" }], get: async (route) => (route.startsWith("/v1/line") ? Promise.reject(Object.assign(new Error("503"), { code: "unreachable" })) : { state: "unavailable" }), company: "acme" }), (error) => error.code === "unreachable")
})

test("the change stream: CRLF line ends; a refused stream is not asked again until a fresh look; nothing outlives the view", async () => {
  const body = ["event: ready\r\ndata: {}\r\n\r\n", "event: state.changed\r\ndata: {\"session_id\":\"ses_a\"}\r\n\r\n"]
  const got = []
  for await (const event of changes({ store: "http://x", token: "t", company: "acme", fetchImpl: async () => ({ ok: true, status: 200, body: body.map((part) => new TextEncoder().encode(part)) }) })) got.push(event)
  assert.deepEqual(got, [{ session_id: "ses_a", type: "state.changed" }])
  const state = world()
  const store = await fakeStore(state)
  const { dir, configFile } = home(store.url)
  let asked = 0
  const refusing = async function* () {
    asked++
    throw Object.assign(new Error("no route"), { code: "not_found" })
  }
  // Reads are counted where the feed starts them, one for each read (its first request, the checks), not each
  // request the store receives: a read under way when the view closes still sends its later requests (the
  // session), and it is not a read started after. A read that hasn't sent its first request by then sends none.
  let started = 0
  const counting = (url, ...rest) => {
    if (new URL(url).pathname === "/v1/checks") started++
    return fetch(url, ...rest)
  }
  try {
    const feed = createWorkFeed({ folder: dir, configFile, env: {}, fetchImpl: counting, now: () => NOW, every: 30, token, stream: refusing })
    let done = 0
    const off = feed.subscribe((now) => now.state === "ok" && done++)
    feed.follow([item])
    // Several whole reads, however slow the machine (each asks for the stream when it ends): still asked only once.
    await until(() => done >= 3)
    assert.ok(done >= 3, "the feed read several times")
    assert.equal(asked, 1, "a store with no change stream is asked once, not every read")
    off()
    const reads = started
    await new Promise((resolve) => setTimeout(resolve, 120))
    assert.equal(started, reads, "nothing read once nobody looks")
  } finally {
    await store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("another account: nothing of the first one's work is shown, and its first reading is no change to toast", async () => {
  const state = world()
  const store = await fakeStore(state)
  const { dir, configFile } = home(store.url)
  let who = "#a"
  try {
    const feed = createWorkFeed({ folder: dir, configFile, env: {}, now: () => NOW, every: 3_600_000, token: async () => ({ token: "tok", who }), stream: async function* () {} })
    const toasts = []
    feed.onChange((one, change) => toasts.push(change.kind))
    const seen = []
    const off = feed.subscribe((now) => seen.push(now))
    feed.follow([item])
    await until(() => seen.at(-1).state === "ok")
    off()
    // Signed in as someone else, its work merged meanwhile: shown again from nothing, and no "merged" toast.
    who = "#b"
    state.sessions[SES].snapshot = { lane: "done", flow_step: "pin" }
    state.repos[0].entries = []
    const again = []
    const off2 = feed.subscribe((now) => again.push(now))
    assert.deepEqual(again[0].items, [])
    await until(() => again.at(-1).state === "ok")
    off2()
    assert.equal(again.at(-1).items[0].status.step, "merged")
    assert.deepEqual(toasts, [])
  } finally {
    await store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("a dropped stream comes back after its wait, not with the next read", async () => {
  const state = world()
  const store = await fakeStore(state)
  const { dir, configFile } = home(store.url)
  let opened = 0
  const dropping = async function* () {
    opened++
  }
  try {
    const feed = createWorkFeed({ folder: dir, configFile, env: {}, now: () => NOW, every: 20, token, stream: dropping })
    const off = feed.subscribe(() => {})
    feed.follow([item])
    await new Promise((resolve) => setTimeout(resolve, 300))
    off()
    assert.equal(opened, 1, "reads every 20 ms, but the stream waits its 5 s before it comes back")
  } finally {
    await store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("an account that signs in while the store is read sees nothing that read found", async () => {
  const state = world()
  const store = await fakeStore(state)
  const { dir, configFile } = home(store.url)
  let who = "#a"
  let calls = 0
  // The second look at the sign-in (after the store answered) finds another account.
  const switching = async () => (calls++ === 1 ? (who = "#b") : null, { token: "tok", who })
  try {
    const feed = createWorkFeed({ folder: dir, configFile, env: {}, now: () => NOW, every: 3_600_000, token: switching, stream: async function* () {} })
    const seen = []
    const off = feed.subscribe((now) => seen.push(now))
    feed.follow([item])
    await until(() => seen.some((now) => now.state === "ok"))
    off()
    assert.ok(!seen.some((now) => now.state === "ok" && now.who === "#a"), seen.map((now) => `${now.state} ${now.who}`).join(", "))
  } finally {
    await store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("an account that signs in while a failing read is on its way gets none of the last account's work", async () => {
  const state = world()
  const store = await fakeStore(state)
  const { dir, configFile } = home(store.url)
  let who = "#a"
  let calls = 0
  const switching = async () => (calls === 3 ? (who = "#b") : null, calls++, { token: "tok", who })
  try {
    const feed = createWorkFeed({ folder: dir, configFile, env: {}, now: () => NOW, every: 3_600_000, token: switching, stream: async function* () {} })
    const seen = []
    const off = feed.subscribe((now) => seen.push(now))
    feed.follow([item])
    await until(() => seen.some((now) => now.state === "ok"))
    state.down = true
    await new Promise((resolve) => setImmediate(resolve))
    await feed.refresh()
    // At once, not at the next read: nothing of #a's work is on screen.
    assert.deepEqual(feed.get().items, [])
    await new Promise((resolve) => setTimeout(resolve, 1700))
    off()
    assert.ok(!seen.some((now) => now.who === "#b" && now.items?.length), seen.map((now) => `${now.state} ${now.who} ${now.items?.length}`).join(", "))
  } finally {
    await store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("only the GitHub CLI's own run opens a pull request, and only the address it ends with; titles are words", () => {
  const OPEN = ["gh", "pr", "create"].join(" ")
  const run = (command, output) => sessionWork([[say(done("shell", { command }, output, 1))]])
  assert.equal(run(`echo '${OPEN}'; cat README.md`, "https://github.com/acme/app/pull/9").length, 0, "quoted words")
  assert.equal(run("gh pr view 3 --web; gh pr list", "https://github.com/acme/app/pull/9").length, 0)
  assert.equal(run(`${OPEN} --fill`, "see https://github.com/acme/app/pull/9 for the old one\nCreating pull request...").length, 0, "no address on the last line")
  assert.deepEqual(run(`cd app && GH_PROMPT_DISABLED=1 /opt/tools/as-me.sh ${OPEN} --fill`, "Creating...\nhttps://github.com/acme/app/pull/12\n").map((one) => one.pr), ["acme/app#12"])
  assert.deepEqual(run(`/usr/bin/${OPEN} -t x`, "https://github.com/acme/app/pull/13").map((one) => one.pr), ["acme/app#13"])
  // Its words inside quotes with a separator, or another command that may print last: not this session's.
  assert.equal(run(`echo 'example; ${OPEN} --fill'; gh pr view 9 --json url --jq .url`, "https://github.com/acme/app/pull/9").length, 0)
  assert.equal(run(`${OPEN} --fill || gh pr view --json url --jq .url`, "https://github.com/acme/app/pull/9").length, 0)
  assert.equal(run(`${OPEN} --fill && gh pr view --json url --jq .url`, "https://github.com/acme/app/pull/9").length, 0)
  assert.equal(run(`${OPEN} --title "a; b" --body 'x | y'`, "https://github.com/acme/app/pull/14").length, 1, "separators inside quotes are words")
  // A commented-out creation, a run that failed, one that found its pull request already there: not opened here.
  assert.equal(run(`gh pr view 9 --json url --jq .url # && ${OPEN} --fill`, "https://github.com/acme/app/pull/9").length, 0)
  assert.equal(run(`${OPEN} --fill`, 'a pull request for branch "x" into branch "main" already exists:\nhttps://github.com/acme/app/pull/9').length, 0)
  const failed = done("shell", { command: `${OPEN} --fill` }, "https://github.com/acme/app/pull/9", 1)
  failed.state.metadata = { exit: 1 }
  assert.equal(sessionWork([[say(failed)]]).length, 0)
  assert.equal(run(`${OPEN} --fill`, "https://github.com/acme/app/pull/9\nexit code: 1").length, 0)
  const odd = done("execute", { code: "..." }, JSON.stringify({ ref: "ACME-5", result: "filed", title: { evil: true } }), 1)
  odd.state.metadata = { toolCalls: [{ tool: "bromigos.act", status: "completed", input: { tool: "file_ticket", arguments: { title: 7 } } }] }
  assert.deepEqual(opened(odd).map((one) => [one.card, one.title]), [["ACME-5", null]])
})

test("the builder and ticket tools called by their own names count too; a recorded builder is never another", async () => {
  const direct = done("bromigos_start_builder", { company: "acme", card: "ACME-7", kind: "engine" }, JSON.stringify({ company: "acme", card: "ACME-7", status: "queued", builder_id: "bld_d", by: "owner" }), 1)
  const filed = done("bromigos_file_ticket", { company: "acme", title: "Tidy" }, JSON.stringify({ company: "acme", ref: "ACME-8", title: "Tidy", result: "filed", by: "owner" }), 2)
  const code = done("execute", { code: "..." }, JSON.stringify({ card: "ACME-9", status: "queued", builder_id: "bld_e", by: "owner" }), 3)
  code.state.metadata = { toolCalls: [{ tool: "bromigos.start_builder", status: "completed", input: { card: "ACME-9" } }] }
  assert.deepEqual(sessionWork([[say(direct, filed, code)]]).map((one) => [one.kind, one.card, one.builder ?? null]), [["builder", "ACME-7", "bld_d"], ["ticket", "ACME-8", null], ["builder", "ACME-9", "bld_e"]])
  const get = async (route) => (route.includes("/builders") ? { builders: [{ builder_id: "bld_other", card: "ACME-7", state: "merged", session_id: "ses_other" }] } : route.includes("/resolve") ? { session_id: "ses_other" } : route.includes("/sessions/") ? { snapshot: { lane: "done", flow_step: "pin" }, attempts: [{}], provider_refs: [] } : { state: "unavailable" })
  const [one] = await readWork({ items: [{ kind: "builder", key: "card:ACME-7", card: "ACME-7", builder: "bld_d" }], get, company: "acme" })
  assert.notEqual(one.status.step, "merged", "another builder's merge on the same card is not this one's")
  assert.equal(one.sessionId, null)
  // Listed, starting, with no session or pull request yet: still never looked up by its card.
  const starting = async (route) => (route.includes("/builders") ? { builders: [{ builder_id: "bld_d", card: "ACME-7", state: "starting" }] } : get(route))
  const [two] = await readWork({ items: [{ kind: "builder", key: "card:ACME-7", card: "ACME-7", builder: "bld_d" }], get: starting, company: "acme" })
  assert.equal(two.status.step, "started")
  assert.equal(two.sessionId, null)
})

test("two builders on one card are two things, whichever session started each, in the order they started", () => {
  const start = (id, at) => done("bromigos_act", { tool: "start_builder", arguments: { card: "ACME-7" } }, JSON.stringify({ answer: { card: "ACME-7", status: "queued", builder_id: id, by: "owner" } }), at)
  const items = sessionWork([[say(start("bld_new", 20))], [say(start("bld_old", 10))]])
  assert.deepEqual(items.map((one) => [one.builder, one.key]), [["bld_old", "card:ACME-7"], ["bld_new", "builder:bld_new"]])
  // The same builder seen twice is one thing.
  assert.equal(sessionWork([[say(start("bld_old", 10), start("bld_old", 11))]]).length, 1)
})

test("two builders on one card started in the same code are two", () => {
  const code = done("execute", { code: "..." }, JSON.stringify([{ card: "ACME-7", status: "queued", builder_id: "bld_a", by: "owner" }, { card: "ACME-7", status: "queued", builder_id: "bld_b", by: "owner" }]), 5)
  code.state.metadata = { toolCalls: [
    { tool: "bromigos.act", status: "completed", input: { tool: "start_builder", arguments: { card: "ACME-7" } } },
    { tool: "bromigos.act", status: "completed", input: { tool: "start_builder", arguments: { card: "ACME-7" } } },
  ] }
  assert.deepEqual(sessionWork([[say(code)]]).map((one) => one.builder), ["bld_a", "bld_b"])
})

test("an answer wrapper keeps its siblings; builders are asked for by their card", async () => {
  const code = done("execute", { code: "..." }, JSON.stringify({ answer: { card: "ACME-7", status: "queued", builder_id: "bld_a", by: "owner" }, second: { card: "ACME-7", status: "queued", builder_id: "bld_b", by: "owner" } }), 5)
  code.state.metadata = { toolCalls: [
    { tool: "bromigos.act", status: "completed", input: { tool: "start_builder", arguments: { card: "ACME-7" } } },
    { tool: "bromigos.act", status: "completed", input: { tool: "start_builder", arguments: { card: "ACME-7" } } },
  ] }
  assert.deepEqual(sessionWork([[say(code)]]).map((one) => one.builder), ["bld_a", "bld_b"])
  const asked = []
  const get = async (route) => (asked.push(route), route.includes("/builders") ? { builders: [{ builder_id: "bld_a", card: "ACME-7", state: "working" }] } : { state: "unavailable" })
  await readWork({ items: [{ kind: "builder", key: "card:ACME-7", card: "ACME-7", builder: "bld_a" }], get, company: "acme" })
  assert.ok(asked.includes("/v1/t/acme/builders?open=all&card=ACME-7&limit=50"), asked.join(" "))
})

test("one item per company: two companies' tickets with the same key stay two, each its own title", () => {
  const file = (company, title, at) => done("bromigos_act", { tool: "file_ticket", arguments: { company, title } }, JSON.stringify({ answer: { company, ref: "ACME-40", title, result: "filed", by: "vector" } }), at)
  const two = sessionWork([[say(file("acme", "Fix the cart total", 1), file("beta", "Tidy the beta logs", 2))]])
  assert.deepEqual(two.map((one) => [one.company, one.card, one.title]), [["acme", "ACME-40", "Fix the cart total"], ["beta", "ACME-40", "Tidy the beta logs"]])
  assert.equal(new Set(two.map((one) => one.key)).size, 2)
  // A builder started on one company's ticket is that ticket, and never the other company's.
  const start = done("bromigos_act", { tool: "start_builder", arguments: { company: "beta", card: "ACME-40" } }, JSON.stringify({ answer: { company: "beta", card: "ACME-40", status: "queued", builder_id: "bld_b", by: "vector" } }), 3)
  const three = sessionWork([[say(file("acme", "Fix the cart total", 1), file("beta", "Tidy the beta logs", 2), start)]])
  assert.deepEqual(three.map((one) => [one.kind, one.company, one.title, one.builder ?? null]), [["ticket", "acme", "Fix the cart total", null], ["builder", "beta", "Tidy the beta logs", "bld_b"]])
  // Filed in one company and seen again with no company named: still the one thing.
  const plain = done("bromigos_act", { tool: "start_builder", arguments: { card: "ACME-40" } }, JSON.stringify({ answer: { card: "ACME-40", status: "queued", builder_id: "bld_c", by: "vector" } }), 4)
  assert.deepEqual(sessionWork([[say(file("acme", "Fix the cart total", 1), plain)]]).map((one) => [one.kind, one.company, one.builder]), [["builder", "acme", "bld_c"]])
  // ghost's own ticket tool names the company in its line: two companies, two items.
  const ticket = (where, title, at) => done("ticket", { title }, `Filed ACME-40 in ${where} / Web: ${title}`, at)
  const own = sessionWork([[say(ticket("Acme", "One", 1), ticket("Beta", "Two", 2), ticket("Acme", "One", 3))]])
  assert.deepEqual(own.map((one) => [one.where, one.title]), [["Acme", "One"], ["Beta", "Two"]])
  // A company id that is not one is not taken.
  const odd = done("bromigos_act", { tool: "file_ticket", arguments: { title: "x" } }, JSON.stringify({ answer: { company: "../x", ref: "ACME-41", title: "x", result: "filed", by: "vector" } }), 1)
  assert.equal(sessionWork([[say(odd)]])[0].company ?? null, null)
})

test("each item is read in its own company, and opens there", async () => {
  const asked = []
  const sessions = { acme: "ses_acme", beta: "ses_beta" }
  const get = async (route) => {
    asked.push(route)
    const resolve = route.match(/^\/v1\/t\/([a-z]+)\/resolve\?ref=plane%3AACME-40$/)
    if (resolve) return { session_id: sessions[resolve[1]] }
    const session = route.match(/^\/v1\/t\/([a-z]+)\/sessions\/(ses_[a-z]+)$/)
    if (session && sessions[session[1]] === session[2]) return { title: `${session[1]}'s session`, snapshot: { lane: "working", phrase: "Writing" }, attempts: [{}], provider_refs: [] }
    if (route.startsWith("/v1/checks") || route.startsWith("/v1/line")) return { state: "unavailable" }
    throw Object.assign(new Error("404"), { code: "not_found" })
  }
  const items = [
    { kind: "ticket", key: "card:ACME-40", card: "ACME-40", company: "acme" },
    { kind: "ticket", key: "card:beta/ACME-40", card: "ACME-40", company: "beta" },
    { kind: "ticket", key: "card:Beta/ACME-41", card: "ACME-41", where: "Beta" },
  ]
  const [one, two, three] = await readWork({ items, get, company: "acme" })
  assert.deepEqual([one.title, one.open.route], ["acme's session", "/c/acme/s/ses_acme"])
  assert.deepEqual([two.title, two.open.route], ["beta's session", "/c/beta/s/ses_beta"])
  assert.ok(asked.includes("/v1/checks?companies=beta") && asked.includes("/v1/line?companies=beta"), asked.join(" "))
  // Named only by its company's words (ghost's ticket tool): read in this folder's company, as before.
  assert.ok(asked.includes("/v1/t/acme/resolve?ref=plane%3AACME-41"), asked.join(" "))
  assert.equal(three.open.route, null)
})

test("every ticket a script filed counts, also when it returned only their numbers or less than the answers", () => {
  const titles = ["Mend the queue", "Sort the logs", "Count the runs"]
  const script = (text, calls = titles.map((title) => ["file_ticket", { title }])) => ({
    type: "tool", id: "x", name: "execute", time: { completed: 5 },
    state: { status: "completed", input: {}, content: [{ type: "text", text }], metadata: { toolCalls: calls.map(([tool, args]) => ({ tool: "acme.act", status: "completed", input: { tool, arguments: args } })) } },
  })
  const all = [["ACME-1", "Mend the queue"], ["ACME-2", "Sort the logs"], ["ACME-3", "Count the runs"]]
  const found = (part) => sessionWork([[{ type: "assistant", content: [part] }]]).map(({ card, title }) => [card, title]).sort()
  assert.deepEqual(found(script(JSON.stringify(["ACME-1", "ACME-2", "ACME-3"]))), all)
  assert.deepEqual(found(script("Filed: ACME-1, ACME-2 and ACME-3.")), all)
  assert.deepEqual(found(script(JSON.stringify({ filed: all.map(([ref]) => ({ ref, state: "backlog" })) }))), all)
  assert.deepEqual(found(script(JSON.stringify([{ ref: "ACME-3", title: "Count the runs" }, { ref: "ACME-1" }, { ref: "ACME-2" }]))), all, "by its title first, the rest in order")
  // A ticket it read beside them: which one is whose cannot be told, so only the ones known by title count.
  assert.deepEqual(found(script(JSON.stringify([{ ref: "ACME-9", title: "Another" }, { ref: "ACME-1", title: "Mend the queue" }, { ref: "ACME-2" }, { ref: "ACME-3" }]))), all.slice(0, 1))
  assert.deepEqual(found(script("ACME-1, ACME-2, ACME-3", [["ticket", { ref: "ACME-1" }]])), [], "reading files nothing")
  assert.deepEqual(found(script("Filed it with GPT-6.", [["file_ticket", { title: "Mend the queue" }]])), [])
})
