// The Company panel's and the Tickets view's data: what each number, colour and line is made of, from the
// session store's two answers (GET /v1/stats and GET /v1/command, as the agents repository's
// docs/sessions.md has them), and how the feed behaves when the store or the sign-in is not there.
import assert from "node:assert/strict"
import fs from "node:fs"
import http from "node:http"
import path from "node:path"
import { test } from "node:test"
import {
  biggestBlocker,
  cardOf,
  companyView,
  createCompanyFeed,
  createPlanRoom,
  noRoom,
  healthOf,
  heldOf,
  livePerDay,
  placeOf,
  plainWords,
  readCompany,
  readToken,
  ticketsView,
  userConfigFile,
  VECTOR_TIMEOUT_MS,
  vectorView,
  wholeSentences,
  writerOf,
  writerOfPlan,
} from "../src/index.js"
import { tempDir } from "../../../test/temp.js"

const NOW = Date.parse("2026-12-21T21:00:00Z")
const day = (date, live, partial = false) => ({ at: `${date}T08:00:00+00:00`, company: "acme", partial, worked_on: { count: live * 3, items: [] }, fully_done: { count: live, items: [] } })
const listed = (n) => ({ count: n, items: [], truncated: false })

const STATS = {
  flow: {
    state: "ok",
    series: [day("2026-12-15", 40), day("2026-12-16", 50), day("2026-12-17", 30), day("2026-12-18", 40), day("2026-12-21", 4, true)],
    middle: { review: listed(2), merge: listed(16), pin: listed(3), roll: listed(0), publish: listed(23), check: listed(50) },
  },
  accounts: {
    state: "ok",
    accounts: [
      { company: "acme", engine: "claude", label: "account 1", state: "available", used_pct: 100, window: "seven_day", resets_at: "2026-12-23T04:00:00Z", week: { age_s: 600 } },
      { company: "acme", engine: "claude", label: "account 4", state: "available", used_pct: 52, window: "seven_day", resets_at: "2026-12-24T10:00:00Z", week: { age_s: 600 } },
      { company: "acme", engine: "codex", label: "ChatGPT plan", state: "available", used_pct: 23, window: "seven_day", resets_at: "2026-12-26T21:59:35Z", week: { age_s: 12_320 } },
    ],
  },
}

const card = (title, mover, waits_for, more = {}) => ({ company: "acme", session_id: "ses_0000000000000000000000000a", short_id: "GS-12", title, mover, waits_for, open: "/c/acme/s/ses_0000000000000000000000000a", ...more })
const COMMAND = {
  companies: [{ slug: "acme", name: "Acme Inc", role: "owner", color: 0 }],
  counts: { needs_you: 1 },
  needs_you: [card("Approve the new price page", null, null, { why: "GS-40 needs you: a decision" })],
  now: [card("Wire the planner to the tracker (ACME-3031)", "ghost", "A ghost is on it", { phrase: "Opening the pull request" }), card("Restart edited tickets", "queue", "Queued: starts when a ghost is free")],
  others: [card("Publish the desktop tour (ACME-7)", "vector", "VECTOR is sorting this out"), card("Move the runners", "builder", "A builder with lab access takes it")],
  not_yet: [card("Backfill the cycle", "ticket", "Waits for ACME-540 to be done", { url: "https://tracker.example/acme/ACME-9" })],
  held_counts: [
    { company: "acme", section: "others", mover: "vector", waits_for: "VECTOR is sorting this out", count: 193 },
    { company: "acme", section: "others", mover: "builder", waits_for: "A builder takes it: work on the engine or the lab", count: 188 },
    { company: "acme", section: "now", mover: "queue", waits_for: "Queued: starts when a ghost is free", count: 156 },
    { company: "acme", section: "now", mover: "queue", waits_for: "Waiting: main is red: it starts by itself once main is green.", count: 5 },
    { company: "acme", section: "now", mover: "ghost", waits_for: "A ghost is on it", count: 7 },
    { company: "acme", section: "now", mover: "schedule", waits_for: "Running now", count: 3 },
    { company: "acme", section: "not_yet", mover: "ticket", waits_for: "Waits for its parts to land", count: 21 },
  ],
}

test("a day's work is the live changes a day over the whole days; a part-day and another company don't count", () => {
  assert.equal(livePerDay(STATS, "acme"), 40)
  const other = { flow: { ...STATS.flow, series: [...STATS.flow.series, { ...day("2026-12-19", 900), company: "other" }] } }
  assert.equal(livePerDay(other, "acme"), 40)
  assert.equal(livePerDay({ flow: { state: "unavailable", series: [] } }), null)
  assert.equal(livePerDay({ flow: { state: "ok", series: [day("2026-12-21", 4, true)] } }), null)
})

test("health is how many days of work wait at a stage: under a quarter healthy, under a day slow, else blocked", () => {
  assert.equal(healthOf(0, 40), "idle")
  assert.equal(healthOf(null, 40), "unknown")
  assert.equal(healthOf(9, 40), "healthy")
  assert.equal(healthOf(10, 40), "slow")
  assert.equal(healthOf(39, 40), "slow")
  assert.equal(healthOf(40, 40), "blocked")
  // Nothing went live in the window while work waits: blocked.
  assert.equal(healthOf(1, 0), "blocked")
  assert.equal(healthOf(1, null), "blocked")
})

test("the stages from ticket to live: the queue and the ghosts from the cards, the middle and today's live from the flow", () => {
  const view = companyView({ stats: STATS, command: COMMAND, company: "acme", now: NOW })
  assert.deepEqual(
    view.stages.map((stage) => [stage.key, stage.count, stage.health]),
    [
      ["queued", 161, "blocked"],
      ["working", 7, "healthy"],
      ["review", 2, "healthy"],
      ["merge", 16, "slow"],
      ["pin", 3, "healthy"],
      ["roll", 0, "idle"],
      ["publish", 23, "slow"],
      ["check", 50, "blocked"],
      ["live", 4, "healthy"],
    ],
  )
  assert.equal(view.perDay, 40)
  assert.deepEqual(view.line, { count: 16, health: "slow" })
  assert.equal(view.needsYou, 1)
  assert.equal(view.name, "Acme Inc")
  for (const stage of view.stages) assert.ok(stage.hint.length > 10, `${stage.key} explains itself on hover`)
})

test("an answer with no cards in it counts nothing: unknown, not zero", () => {
  const view = companyView({ stats: STATS, command: { counts: {} }, company: "acme", now: NOW })
  assert.deepEqual(view.stages.slice(0, 2).map((stage) => [stage.count, stage.health]), [[null, "unknown"], [null, "unknown"]])
  assert.equal(view.blocker, null)
})

test("no ghost working while cards are queued is blocked; nothing queued is idle", () => {
  const held = (queued) => ({ held_counts: [{ company: "acme", section: "now", mover: "queue", waits_for: "Queued: starts when a ghost is free", count: queued }] })
  assert.equal(companyView({ stats: STATS, command: held(4), company: "acme", now: NOW }).stages[1].health, "blocked")
  assert.equal(companyView({ stats: STATS, command: held(0), company: "acme", now: NOW }).stages[1].health, "idle")
})

test("a store that can't say where work stands shows unknown stages, never zeros", () => {
  const view = companyView({ stats: { flow: { state: "unavailable" }, accounts: { state: "unavailable" } }, command: null, company: "acme", now: NOW })
  assert.ok(view.stages.every((stage) => stage.count === null && stage.health === "unknown"))
  assert.equal(view.blocker, null)
  assert.equal(view.writers, null)
  assert.equal(view.needsYou, null)
  assert.equal(view.name, "acme")
})

test("the biggest blocker is the largest group that won't move by itself: not ghosts, schedules or the plain queue", () => {
  assert.deepEqual(biggestBlocker(heldOf(COMMAND, "acme")), { count: 193, words: "VECTOR is sorting this out", mover: "vector", who: "VECTOR" })
  const onlyMoving = COMMAND.held_counts.filter((row) => ["ghost", "schedule"].includes(row.mover) || /^Queued/.test(row.waits_for))
  assert.equal(biggestBlocker(onlyMoving), null)
  // A queue that is held (main is red) is a blocker; parked cards are not.
  const held = [...onlyMoving, COMMAND.held_counts[3], COMMAND.held_counts[6]]
  assert.equal(biggestBlocker(held).words, "Waiting: main is red: it starts by itself once main is green.")
})

test("without held_counts, the open cards are counted from the lists the store sent", () => {
  const { held_counts, ...older } = COMMAND
  const held = heldOf(older, "acme")
  assert.equal(held.find((row) => row.section === "others" && row.mover === "vector").count, 1)
  assert.equal(companyView({ stats: STATS, command: older, company: "acme", now: NOW }).stages[0].count, 1)
})

test("the writers' room: each account's use against how much of its window has passed", () => {
  const view = companyView({ stats: STATS, command: COMMAND, company: "acme", now: NOW })
  assert.deepEqual(
    view.writers.map((writer) => [writer.label, writer.used, writer.pace, writer.health, writer.stale]),
    [
      ["account 1", 100, 82, "blocked", false],
      ["account 4", 52, 64, "healthy", false],
      ["ChatGPT plan", 23, 28, "healthy", true],
    ],
  )
  assert.equal(writerOf({ label: "fast", used_pct: 70, window: "seven_day", resets_at: "2026-12-24T21:00:00Z" }, NOW).health, "slow")
  assert.equal(writerOf({ label: "resting", used_pct: 10, window: "seven_day", resets_at: "2026-12-24T21:00:00Z", benched_until: "2026-12-22T00:00:00Z" }, NOW).health, "blocked")
  assert.equal(writerOf({ label: "new" }, NOW).health, "unknown")
  assert.equal(writerOf({ label: "resting, no reading", benched_until: "2026-12-22T00:00:00Z" }, NOW).health, "blocked")
})

test("titles and words lose their ids: names on the screen, the tracker key kept for a copy", () => {
  assert.equal(plainWords("Wire the planner to the tracker (ACME-3031)"), "Wire the planner to the tracker")
  assert.equal(plainWords("A working session, GS-2891"), "A working session,")
  assert.equal(plainWords("GS-40 needs you: a decision"), "needs you: a decision")
  assert.equal(plainWords("Revert 3f9c2ab1 in SES_0000000000000000000000000A"), "Revert in")
  assert.equal(plainWords("Add a decade of history"), "Add a decade of history")
  assert.equal(plainWords("Waits for acme/app#1234567 to land"), "Waits for a pull request in app to land")
  assert.equal(plainWords("Waits for A-12 to be done"), "Waits for another ticket to be done")
  assert.equal(plainWords("Waits for ACME-1234567 to be done"), "Waits for another ticket to be done")
  assert.equal(plainWords("Route GPT-6 and UTF-8 names"), "Route GPT-6 and UTF-8 names")
  assert.equal(plainWords("GitHub cost us 62.4 hours in the week of 2026-12-14"), "GitHub cost us 62.4 hours in the week of 2026-12-14")
  const one = cardOf(COMMAND.now[0])
  assert.equal(one.title, "Wire the planner to the tracker")
  assert.equal(one.ref, "ACME-3031")
  assert.equal(one.state, "Opening the pull request")
  assert.equal(one.next, "a ghost")
  assert.equal(one.route, "/c/acme/s/ses_0000000000000000000000000a")
  assert.equal(one.url, null)
  assert.equal(cardOf(COMMAND.not_yet[0]).url, "https://tracker.example/acme/ACME-9")
  assert.equal(cardOf({ title: "x", url: "javascript:alert(1)", open: "https://elsewhere.example/" }).url, null)
  assert.equal(cardOf({ title: "x", open: "https://elsewhere.example/" }).route, null)
})

test("the Tickets view: now, waiting on whom (you first), not yet, each with its true count", () => {
  const { groups } = ticketsView(COMMAND, "acme")
  assert.deepEqual(groups.map((group) => [group.key, group.total]), [["now", 171], ["waiting", 382], ["not_yet", 21]])
  assert.deepEqual(groups[0].cards.map((one) => one.title), ["Wire the planner to the tracker", "Restart edited tickets"])
  assert.deepEqual(groups[1].movers.map((group) => [group.who, group.cards.length, group.total]), [["you", 1, 1], ["VECTOR", 1, 193], ["a builder", 1, 188]])
  assert.equal(groups[2].cards[0].waitsFor, "Waits for another ticket to be done")
  // A mover the 50 listed cards don't reach still counts, with its true number.
  const doctor = { ...COMMAND, held_counts: [...COMMAND.held_counts, { company: "acme", section: "others", mover: "doctor", waits_for: "Keeps failing", count: 2 }] }
  const waiting = ticketsView(doctor, "acme").groups[1]
  assert.deepEqual(waiting.movers.map((group) => [group.mover, group.cards.length, group.total]), [["founder", 1, 1], ["vector", 1, 193], ["builder", 1, 188], ["doctor", 0, 2]])
  assert.equal(waiting.total, 384)
  assert.deepEqual(ticketsView(null).groups.map((group) => group.total), [null, null, null])
  assert.deepEqual(ticketsView({ counts: {} }).groups.map((group) => group.total), [null, null, null])
})

test("VECTOR's record: its own sentences newest first, each ticket by its name, never its key", () => {
  const row = (line, more = {}) => ({ at: "2026-12-22T20:00:00Z", kind: "saw", line, ref: null, title: null, link: null, model: null, ...more })
  const view = vectorView({ mode: "watch", off_by_an_owner: false, record: [
    row("97 tickets are ready and not started. Nothing starts because all 24 slots are in use.", { kind: "round" }),
    row("I would ask the Lead to get ACME-12 moving. It has been merged and not live for 5 hours.", { ref: "ACME-12", title: "Port the gate (ACME-12)", link: "https://tracker.example/12" }),
    row("ACME-13 has not moved.", { kind: "not_moved", ref: "ACME-13", link: "javascript:alert(1)" }),
  ] })
  assert.match(view.mode, /^Watching/)
  assert.deepEqual(view.lines.map((line) => line.text), [
    "97 tickets are ready and not started. Nothing starts because all 24 slots are in use.",
    "I would ask the Lead to get “Port the gate” moving. It has been merged and not live for 5 hours.",
    "a ticket has not moved.",
  ])
  assert.deepEqual(view.lines.map((line) => line.url), [null, "https://tracker.example/12", null])
  assert.equal(vectorView({ mode: "off", off_by_an_owner: true, record: [row("I looked.")] }).mode, "Switched off by an owner")
  for (const none of [null, {}, COMMAND, { mode: "off", record: [] }]) assert.equal(vectorView(none), null, "a store without it, or a company it was never on for, shows nothing")
})

test("VECTOR's record is a store's text: no terminal controls, no odd shape and no odd address gets through", () => {
  const view = vectorView({ mode: "watch", company: "acme", record: [
    { line: "\u001b[31mRed\u001b[0m and\u0007 \u202eback", title: { toString: null }, ref: 7, link: 9, at: {}, kind: [] },
    { line: "A-1 ".repeat(1000), ref: "A-1", title: "x".repeat(100_000), link: "https://user:secret@tracker.example/1", at: "2026-12-22T20:00:00Z", kind: "saw" },
    { line: "Fine.", link: "https://tracker.example/1\u0007" }, null, "x", { line: { toString: null } },
  ] }, "acme")
  assert.equal(view.lines.length, 3)
  assert.doesNotMatch(JSON.stringify(view.lines.map((line) => [line.text, line.title, line.url])), /[\u0000-\u001f\u007f-\u009f\u202e]|\\u00/)
  assert.ok(view.lines[1].text.length < 40_000)
  assert.deepEqual(view.lines.map((line) => line.url), [null, null, "https://tracker.example/1"])
  assert.deepEqual([view.lines[0].at, view.lines[0].kind, view.lines[0].title], [null, null, null])
  assert.equal(vectorView({ mode: "watch", company: "other", record: [{ line: "Theirs." }] }, "acme"), null, "another company's record is not this one's")
})

test("a ghost's stopped work is said by name, and a colour code leaves nothing behind", () => {
  const read = (row) => vectorView({ mode: "watch", record: [row] }).lines[0].text
  assert.equal(read({ line: "GS-12 has not moved. GS-123 has.", ref: "GS-12", title: "Port $& gate" }), "“Port $& gate” has not moved. has.")
  assert.equal(read({ line: "GS-12 has not moved.", ref: "GS-12" }), "a ghost's work has not moved.")
  assert.equal(read({ line: "\u001b[31mRed\u001b[0m \u001b]8;;https://x.example\u0007here" }), "Red here")
})

test("the newest line ends where a sentence does, and never inside a ticket's name", () => {
  const line = "97 tickets are ready and not started. Nothing starts because all 24 slots are in use. Also 31 merged and not live, 6 stopped."
  assert.equal(wholeSentences(line, 104), "97 tickets are ready and not started. Nothing starts because all 24 slots are in use.")
  assert.equal(wholeSentences("Short. And whole.", 104), "Short. And whole.")
  assert.equal(wholeSentences("I would ask the Lead to get “Fix it. Now! Really” moving. It has been stopped for 3 days.", 30), "I would ask the Lead to get “Fix it. Now! Really” moving.")
  assert.equal(wholeSentences("VECTOR hasn't gone a round yet", 104), "VECTOR hasn't gone a round yet")
})

test("a store that is slow with VECTOR's record holds the rest up for its own short limit, not the long one", async () => {
  const held = []
  const server = http.createServer((req, res) => {
    if (req.url.endsWith("/vector")) return held.push(res)
    res.writeHead(200, { "content-type": "application/json" })
    res.end(JSON.stringify(req.url.startsWith("/v1/stats") ? STATS : COMMAND))
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  const began = Date.now()
  try {
    const read = await readCompany({ store: `http://127.0.0.1:${server.address().port}`, token: "t", company: "acme" })
    assert.equal(read.vector, null)
    const took = Date.now() - began
    assert.ok(read.command && took >= VECTOR_TIMEOUT_MS - 100 && took < VECTOR_TIMEOUT_MS + 2_000, `${took} ms`)
  } finally {
    for (const res of held) res.destroy()
    await new Promise((done) => server.close(done))
  }
})

test("VECTOR's record never takes the company view down: a store without it, or one that fails there, shows the rest", async () => {
  for (const status of [404, 403, 500]) {
    const store = await fakeStore((req) => (req.url.endsWith("/vector") ? [status, {}] : [200, req.url.startsWith("/v1/stats") ? STATS : COMMAND]))
    try {
      const read = await readCompany({ store: store.url, token: "t", company: "acme" })
      assert.equal(read.vector, null)
      assert.ok(read.command)
    } finally {
      await store.close()
    }
  }
})

test("the view is for a folder of a company with an account; a personal folder or no account is off", () => {
  const config = { account: { store: "https://sessions.example.org" }, companyFolders: { "/work/acme": "acme" } }
  assert.deepEqual(placeOf({ config, folder: "/work/acme/app", env: {} }), { store: "https://sessions.example.org", company: "acme" })
  assert.equal(placeOf({ config, folder: "/srv/example/notes", env: {} }), null)
  assert.equal(placeOf({ config: { companyFolders: { "/work/acme": "acme" } }, folder: "/work/acme", env: {} }), null)
  assert.deepEqual(placeOf({ config: { account: { store: "https://s.example" } }, folder: "/x", env: { GHOST_COMPANY: "acme" } }), { store: "https://s.example", company: "acme" })
  assert.equal(placeOf({ config: { account: { store: "not a url" }, company: "acme" }, folder: "/x", env: {} }), null)
})

test("the sign-in is read in the background, every time, and never renewed here", async () => {
  const dir = tempDir("ghost-company-token-")
  const configFile = path.join(dir, "ghost.json")
  const file = path.join(dir, "sign-in.json")
  try {
    assert.deepEqual(await readToken({ configFile, env: { PATH: "/nonexistent" }, now: NOW }), { token: null, why: "signed_out", who: null })
    fs.writeFileSync(file, JSON.stringify({ access_token: "tok", refresh_token: "r", sub: "person-a", expires_at: NOW + 60_000 }))
    assert.deepEqual(await readToken({ configFile, env: {}, now: NOW }), { token: "tok", who: "#person-a" })
    // Run out (or about to): wait for ghost's sync to renew it, rather than spend the refresh token here.
    assert.deepEqual(await readToken({ configFile, env: {}, now: NOW + 58_000 }), { token: null, why: "expired", who: "#person-a" })
    // Signed out since: the next pass sees it.
    fs.rmSync(file)
    assert.equal((await readToken({ configFile, env: { PATH: "/nonexistent" }, now: NOW })).why, "signed_out")
    // The keyring, through secret-tool run in the background.
    const bin = path.join(dir, "bin")
    fs.mkdirSync(bin)
    fs.writeFileSync(path.join(bin, "secret-tool"), "")
    const asked = []
    const run = async (program, args) => (asked.push([program, ...args].join(" ")), JSON.stringify({ access_token: "kept", expires_at: NOW + 600_000 }))
    assert.equal((await readToken({ configFile, env: { PATH: bin }, now: NOW, run })).token, "kept")
    assert.deepEqual(asked, ["secret-tool lookup service ghost account bromigos"])
    assert.equal((await readToken({ configFile, env: { PATH: bin }, now: NOW, run: async () => null })).why, "signed_out")
    const pat = await readToken({ configFile, env: { BROMIGOS_TOKEN: " pat " } })
    assert.equal(pat.token, "pat")
    assert.match(pat.who, /^token:[0-9a-f]{16}$/)
    // Started with BROMIGOS_TOKEN, which ghost keeps from OpenCode's environment: never another kept sign-in instead.
    fs.writeFileSync(file, JSON.stringify({ access_token: "other", sub: "person-b", expires_at: NOW + 60_000 }))
    assert.deepEqual(await readToken({ configFile, env: { GHOST_ACCOUNT_PASTED: "1" }, now: NOW }), { token: null, why: "pasted", who: null })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function fakeStore(handler) {
  const seen = []
  const server = http.createServer((req, res) => {
    seen.push({ url: req.url, auth: req.headers.authorization })
    const [status, body] = handler(req)
    res.writeHead(status, { "content-type": "application/json" })
    res.end(JSON.stringify(body))
  })
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ url: `http://127.0.0.1:${server.address().port}`, seen, close: () => new Promise((done) => server.close(done)) })))
}

test("one read asks the store for the company's statistics and Command Center with the sign-in", async () => {
  const store = await fakeStore((req) => [200, req.url.startsWith("/v1/stats") ? STATS : COMMAND])
  try {
    const { stats, command } = await readCompany({ store: store.url, token: "tok", company: "acme" })
    assert.equal(stats.flow.state, "ok")
    assert.equal(command.held_counts.length, 7)
    assert.deepEqual(store.seen.map((one) => one.url).sort(), ["/v1/command?companies=acme&days=7&done_limit=1", "/v1/plans?companies=acme", "/v1/stats?companies=acme&days=7&bucket=day", "/v1/t/acme/vector"])
    assert.ok(store.seen.every((one) => one.auth === "Bearer tok"))
  } finally {
    await store.close()
  }
})

function feedHome(store) {
  const dir = tempDir("ghost-company-")
  const configFile = path.join(dir, "ghost.json")
  fs.writeFileSync(configFile, JSON.stringify({ account: { store }, companyFolders: { [dir]: "acme" } }))
  fs.writeFileSync(path.join(dir, "sign-in.json"), JSON.stringify({ access_token: "tok", expires_at: NOW + 3_600_000 }))
  return { dir, configFile }
}
const settle = (feed, wanted) => new Promise((resolve) => { const off = feed.subscribe((state) => { if (wanted.includes(state.state)) { queueMicrotask(() => off()); resolve(state) } }) })

test("the feed: ok with the store; unavailable, with the last answer kept, when it stops answering", async () => {
  let up = true
  const store = await fakeStore((req) => (up ? [200, req.url.startsWith("/v1/stats") ? STATS : COMMAND] : [503, {}]))
  const { dir, configFile } = feedHome(store.url)
  try {
    const feed = createCompanyFeed({ folder: dir, configFile, env: {}, now: () => NOW, every: 3_600_000 })
    const ok = await settle(feed, ["ok", "unavailable"])
    assert.equal(ok.state, "ok")
    assert.equal(ok.company, "acme")
    assert.equal(ok.view.stages[0].count, 161)
    assert.equal(ok.tickets.groups[0].total, 171)
    up = false
    await new Promise((resolve) => setImmediate(resolve))
    await feed.refresh()
    const down = feed.get()
    assert.equal(down.state, "unavailable")
    assert.equal(down.code, "unreachable")
    assert.match(down.why, /answered 503/)
    assert.equal(down.view.stages[0].count, 161, "the last answer stays, marked by its time")
    assert.equal(down.at, ok.at)
  } finally {
    await store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("the feed: a store that is not there, or a sign-in it refuses, is unavailable and says why; no account is off", async () => {
  const { dir, configFile } = feedHome("http://127.0.0.1:9")
  try {
    const gone = await settle(createCompanyFeed({ folder: dir, configFile, env: {}, now: () => NOW, every: 3_600_000 }), ["ok", "unavailable"])
    assert.equal(gone.state, "unavailable")
    assert.match(gone.why, /did not answer/)
    const store = await fakeStore(() => [401, {}])
    fs.writeFileSync(configFile, JSON.stringify({ account: { store: store.url }, companyFolders: { [dir]: "acme" } }))
    const refused = await settle(createCompanyFeed({ folder: dir, configFile, env: {}, now: () => NOW, every: 3_600_000 }), ["ok", "unavailable"])
    assert.equal(refused.code, "signed_out")
    await store.close()
    fs.writeFileSync(configFile, JSON.stringify({ companyFolders: { [dir]: "acme" } }))
    assert.equal((await settle(createCompanyFeed({ folder: dir, configFile, env: {}, now: () => NOW, every: 3_600_000 }), ["off"])).state, "off")
    fs.rmSync(path.join(dir, "sign-in.json"))
    fs.writeFileSync(configFile, JSON.stringify({ account: { store: "http://127.0.0.1:9" }, companyFolders: { [dir]: "acme" } }))
    const out = await settle(createCompanyFeed({ folder: dir, configFile, env: { PATH: "/nonexistent" }, now: () => NOW, every: 3_600_000 }), ["ok", "unavailable"])
    assert.equal(out.code, "signed_out")
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("a live feed: polls while subscribed, sees a sign-out on the next pass and hides what the old sign-in read, stops when nobody looks", async () => {
  let asked = 0
  const store = await fakeStore((req) => (asked++, [200, req.url.startsWith("/v1/stats") ? STATS : COMMAND]))
  const { dir, configFile } = feedHome(store.url)
  try {
    const feed = createCompanyFeed({ folder: dir, configFile, env: { PATH: "/nonexistent" }, now: () => NOW, every: 40 })
    const seen = []
    const off = feed.subscribe((state) => seen.push(state))
    const until = async (check) => { for (let i = 0; i < 100 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 10)) }
    await until(() => seen.some((state) => state.state === "ok"))
    // Signed in and answering: it keeps reading.
    const before = asked
    await until(() => asked >= before + 4)
    assert.ok(asked >= before + 4)
    fs.rmSync(path.join(dir, "sign-in.json"))
    await until(() => seen.at(-1).state === "unavailable")
    assert.equal(seen.at(-1).code, "signed_out")
    assert.equal(seen.at(-1).view, undefined, "nothing of the old sign-in's answer stays")
    // Signed in again, then nobody looks: no more reads.
    fs.writeFileSync(path.join(dir, "sign-in.json"), JSON.stringify({ access_token: "tok", expires_at: NOW + 3_600_000 }))
    await until(() => seen.at(-1).state === "ok")
    off()
    await new Promise((resolve) => setTimeout(resolve, 20))
    const after = asked
    await new Promise((resolve) => setTimeout(resolve, 200))
    assert.equal(asked, after, "no reads once nobody is subscribed")
  } finally {
    await store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("a refused sign-in wins over a store that is away, whichever answers first", async () => {
  const store = await fakeStore((req) => (req.url.startsWith("/v1/stats") ? [503, {}] : [401, {}]))
  try {
    await assert.rejects(readCompany({ store: store.url, token: "t", company: "acme" }), (error) => error.code === "signed_out")
  } finally {
    await store.close()
  }
})

test("a feed shown again starts from nothing, and a read for the old place never lands", async () => {
  let release
  const gate = new Promise((resolve) => (release = resolve))
  const store = await fakeStore((req) => [200, req.url.startsWith("/v1/stats") ? STATS : COMMAND])
  const { dir, configFile } = feedHome(store.url)
  // The old company's reads wait on the gate, so they are still on their way when the folder moves.
  let arrived
  const held = new Promise((resolve) => (arrived = resolve))
  const slowFetch = async (url, options) => (url.includes("companies=acme") ? (arrived(), await gate, fetch(url, options)) : fetch(url, options))
  try {
    const feed = createCompanyFeed({ folder: dir, configFile, env: {}, now: () => NOW, every: 3_600_000, fetchImpl: slowFetch })
    const stale = feed.refresh()
    await held
    fs.writeFileSync(configFile, JSON.stringify({ account: { store: store.url }, companyFolders: { [dir]: "other" } }))
    const seen = []
    let fresh
    const done = new Promise((resolve) => (fresh = resolve))
    const off = feed.subscribe((state) => (seen.push(state), state.state === "ok" && fresh()))
    assert.deepEqual(seen[0], { state: "loading", store: store.url, company: "other", who: null })
    await done
    release()
    await stale
    off()
    assert.ok(seen.every((state) => state.company === "other"), seen.map((state) => `${state.state} ${state.company}`).join(", "))
    assert.equal(seen.at(-1).state, "ok")
    // Shown again later: nothing kept is shown before a fresh read.
    const again = []
    const off2 = feed.subscribe((state) => again.push(state))
    off2()
    assert.equal(again[0].state, "loading")
    assert.equal(again[0].view, undefined)
  } finally {
    await store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("the last answer stays while the sign-in is renewed, for the same account only", async () => {
  let up = true
  const store = await fakeStore((req) => (up ? [200, req.url.startsWith("/v1/stats") ? STATS : COMMAND] : [503, {}]))
  const { dir, configFile } = feedHome(store.url)
  const signIn = (record) => fs.writeFileSync(path.join(dir, "sign-in.json"), JSON.stringify(record))
  try {
    signIn({ access_token: "a", sub: "person-a", expires_at: NOW + 3_600_000 })
    const feed = createCompanyFeed({ folder: dir, configFile, env: {}, now: () => NOW, every: 3_600_000 })
    assert.equal((await settle(feed, ["ok"])).who, "#person-a")
    signIn({ access_token: "a", sub: "person-a", expires_at: NOW - 1 })
    await new Promise((resolve) => setImmediate(resolve))
    await feed.refresh()
    assert.equal(feed.get().code, "renewing")
    assert.ok(feed.get().view, "same account, being renewed: the last answer stays")
    signIn({ access_token: "b", sub: "person-b", expires_at: NOW + 3_600_000 })
    up = false
    await feed.refresh()
    assert.equal(feed.get().code, "unreachable")
    assert.equal(feed.get().view, undefined, "another account sees nothing of the first one's answer")
  } finally {
    await store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("a read whose place moved, or that nobody looks at any more, while the sign-in is read sends nothing", async () => {
  const store = await fakeStore((req) => [200, req.url.startsWith("/v1/stats") ? STATS : COMMAND])
  const { dir, configFile } = feedHome(store.url)
  let release
  let arrived
  const reading = new Promise((resolve) => (arrived = resolve))
  const slowToken = async () => (arrived(), await new Promise((resolve) => (release = resolve)), { token: "tok", who: "person-a" })
  try {
    const feed = createCompanyFeed({ folder: dir, configFile, env: {}, now: () => NOW, every: 3_600_000, token: slowToken })
    const off = feed.subscribe(() => {})
    await reading
    off()
    release()
    await new Promise((resolve) => setImmediate(resolve))
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.deepEqual(store.seen, [], "nothing sent once nobody looks")
  } finally {
    await store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("the account is its issuer and subject together", async () => {
  const dir = tempDir("ghost-company-who-")
  const configFile = path.join(dir, "ghost.json")
  try {
    const who = async (record) => (fs.writeFileSync(path.join(dir, "sign-in.json"), JSON.stringify({ access_token: "t", expires_at: NOW + 60_000, ...record })), (await readToken({ configFile, env: {}, now: NOW })).who)
    assert.notEqual(await who({ issuer: "https://one.example", sub: "u1" }), await who({ issuer: "https://two.example", sub: "u1" }))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("a listener that stops looking when told the place is loading stops the read before it is sent", async () => {
  const store = await fakeStore((req) => [200, req.url.startsWith("/v1/stats") ? STATS : COMMAND])
  const { dir, configFile } = feedHome(store.url)
  try {
    const feed = createCompanyFeed({ folder: dir, configFile, env: {}, now: () => NOW, every: 3_600_000 })
    let off = null
    let told = 0
    off = feed.subscribe((state) => {
      told++
      // The second word it hears is the read's own "loading" for the account: it leaves then.
      if (told === 2 && off) off()
    })
    await new Promise((resolve) => setTimeout(resolve, 60))
    assert.deepEqual(store.seen, [])
  } finally {
    await store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("ghost.json moving the folder to another store while the sign-in is read sends nothing to the old one", async () => {
  const old = await fakeStore((req) => [200, req.url.startsWith("/v1/stats") ? STATS : COMMAND])
  const next = await fakeStore((req) => [200, req.url.startsWith("/v1/stats") ? STATS : COMMAND])
  const { dir, configFile } = feedHome(old.url)
  let release
  let arrived
  const reading = new Promise((resolve) => (arrived = resolve))
  let first = true
  const token = async () => {
    if (first) {
      first = false
      arrived()
      await new Promise((resolve) => (release = resolve))
    }
    return { token: "tok", who: "#person-a" }
  }
  try {
    const feed = createCompanyFeed({ folder: dir, configFile, env: {}, now: () => NOW, every: 3_600_000, token })
    const seen = []
    let done
    const ok = new Promise((resolve) => (done = resolve))
    const off = feed.subscribe((state) => (seen.push(state), state.state === "ok" && done()))
    await reading
    fs.writeFileSync(configFile, JSON.stringify({ account: { store: next.url }, companyFolders: { [dir]: "acme" } }))
    release()
    await ok
    off()
    assert.deepEqual(old.seen, [], "nothing went to the store the folder left")
    assert.equal(next.seen.length, 4)
    assert.equal(seen.at(-1).store, next.url)
  } finally {
    await old.close()
    await next.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("an answer for a place the folder left never reaches the screen, whether it came back ok or not", async () => {
  for (const status of [200, 503]) {
    let release
    let arrived
    const reading = new Promise((resolve) => (arrived = resolve))
    const gate = new Promise((resolve) => (release = resolve))
    const store = await fakeStore((req) => [status, req.url.startsWith("/v1/stats") ? STATS : COMMAND])
    const { dir, configFile } = feedHome(store.url)
    const slowFetch = async (url, options) => (url.includes("companies=acme") ? (arrived(), await gate, fetch(url, options)) : fetch(url, options))
    try {
      const feed = createCompanyFeed({ folder: dir, configFile, env: {}, now: () => NOW, every: 3_600_000, fetchImpl: slowFetch })
      const seen = []
      const off = feed.subscribe((state) => seen.push(state))
      await reading
      // The folder becomes a personal one while the requests are on their way.
      fs.writeFileSync(configFile, JSON.stringify({ account: { store: store.url } }))
      release()
      for (let i = 0; i < 50 && seen.at(-1).state !== "off"; i++) await new Promise((resolve) => setTimeout(resolve, 10))
      off()
      assert.ok(!seen.some((state) => state.company === "acme" && ["ok", "unavailable"].includes(state.state)), `${status}: ${seen.map((one) => one.state).join(", ")}`)
      assert.equal(seen.at(-1).state, "off")
    } finally {
      await store.close()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

test("a sign-in being renewed when the folder has become personal keeps nothing", async () => {
  const store = await fakeStore((req) => [200, req.url.startsWith("/v1/stats") ? STATS : COMMAND])
  const { dir, configFile } = feedHome(store.url)
  let expired = false
  let arrived
  let release
  const reading = new Promise((resolve) => (arrived = resolve))
  const token = async () => {
    if (!expired) return { token: "tok", who: "#a" }
    arrived()
    await new Promise((resolve) => (release = resolve))
    return { token: null, why: "expired", who: "#a" }
  }
  try {
    const feed = createCompanyFeed({ folder: dir, configFile, env: {}, now: () => NOW, every: 3_600_000, token })
    const seen = []
    const off = feed.subscribe((state) => seen.push(state))
    for (let i = 0; i < 50 && seen.at(-1).state !== "ok"; i++) await new Promise((resolve) => setTimeout(resolve, 10))
    expired = true
    const again = feed.refresh()
    await reading
    fs.writeFileSync(configFile, JSON.stringify({ account: { store: store.url } }))
    release()
    await again
    for (let i = 0; i < 50 && seen.at(-1).state !== "off"; i++) await new Promise((resolve) => setTimeout(resolve, 10))
    off()
    assert.equal(seen.at(-1).state, "off")
    assert.ok(!seen.some((state) => state.code === "renewing"), seen.map((one) => one.state).join(", "))
  } finally {
    await store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("ghost.json is the one ghost was started with, not whatever OpenCode's config folder links", () => {
  assert.equal(userConfigFile({ GHOST_USER_CONFIG: "/srv/example/.config/ghost-shift/ghost.json", XDG_CONFIG_HOME: "/elsewhere" }), "/srv/example/.config/ghost-shift/ghost.json")
  assert.equal(userConfigFile({ GHOST_USER_CONFIG: "relative.json", XDG_CONFIG_HOME: "/cfg" }), "/cfg/ghost-shift/ghost.json")
  assert.equal(userConfigFile({ XDG_CONFIG_HOME: "/cfg" }), "/cfg/ghost-shift/ghost.json")
})

test("Enter opens a card's own page, else its session through the bromigos-shift: link; a failed opener says so", async () => {
  const { EventEmitter } = await import("node:events")
  const { addressOf, opener } = await import("../src/open.js")
  assert.equal(addressOf({ url: "https://tracker.example/acme/ACME-9", route: "/c/acme/s/ses_x" }), "https://tracker.example/acme/ACME-9")
  assert.equal(addressOf({ url: null, route: "/c/acme/s/ses_0000000000000000000000000a" }), "bromigos-shift:/c/acme/s/ses_0000000000000000000000000a")
  assert.equal(addressOf({ url: "file:///etc/passwd" }), null)
  const ran = []
  const child = (outcome) => (program, args) => {
    ran.push([program, ...args])
    const it = Object.assign(new EventEmitter(), { unref() {} })
    setImmediate(() => (outcome === "error" ? it.emit("error", new Error("ENOENT")) : it.emit("exit", outcome)))
    return it
  }
  const linux = { env: { WAYLAND_DISPLAY: "w" }, platform: "linux" }
  assert.deepEqual(await opener({ ...linux, run: child(0) })({ url: "https://tracker.example/x" }), { opened: true, address: "https://tracker.example/x" })
  assert.deepEqual(ran, [["xdg-open", "https://tracker.example/x"]])
  assert.equal((await opener({ ...linux, run: child(4) })({ url: "https://tracker.example/x" })).opened, false, "no handler: xdg-open exits 4")
  assert.equal((await opener({ ...linux, run: child("error") })({ url: "https://tracker.example/x" })).opened, false, "no xdg-open at all")
  assert.equal((await opener({ env: {}, platform: "linux", run: child(0) })({ url: "https://tracker.example/x" })).opened, false, "no screen")
  assert.equal((await opener({ env: {}, platform: "darwin", run: child(0) })({ route: "/c/acme/s/ses_y" })).opened, true)
  // Still running at the wait, then failing: taken as opened, and told late.
  const slow = () => {
    const it = Object.assign(new EventEmitter(), { unref() {} })
    setTimeout(() => it.emit("exit", 3), 40)
    return it
  }
  const told = []
  const first = await opener({ ...linux, run: slow, waitMs: 10 })({ url: "https://tracker.example/x" }, { late: (address) => told.push(address) })
  assert.equal(first.opened, true)
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.deepEqual(told, ["https://tracker.example/x"])
})

const PLANS = { schema: 1, plans: [
  { id: "claude-account-4", family: "claude", name: "Claude, account 4", state: "available", as_of: "2026-12-21T20:50:00Z", windows: [{ kind: "week", unit: "%", used_pct: 52, resets_at: "2026-12-24T10:00:00Z" }] },
  { id: "chatgpt-plan", family: "gpt", name: "ChatGPT plan", state: "available", as_of: "2026-12-21T20:50:00Z", windows: [{ kind: "week", unit: "%", used_pct: 23, resets_at: "2026-12-26T21:59:35Z" }] },
  { id: "copilot-max", family: "copilot", name: "Copilot, Max", state: "available", estimate: true, as_of: "2026-12-21T20:50:00Z", windows: [{ kind: "month", unit: "credits", used: 13350, limit: 20000, used_pct: 67, resets_at: "2027-01-01T00:00:00Z" }] },
  { id: "lab-model", family: "lab", name: "The lab's models", state: "available", free: true, windows: [{ kind: "week", unit: "runs", used: 93 }] },
] }

test("whether a plan has room for more: by its pace, one account with room is enough, and nothing is guessed", async () => {
  assert.equal(noRoom(PLANS.plans, "chatgpt", NOW), null)
  const at = (used, more = {}) => ({ ...PLANS.plans[1], windows: [{ ...PLANS.plans[1].windows[0], used_pct: used }], ...more })
  assert.equal(noRoom([at(38)], "chatgpt", NOW), null, "ten points past its pace is still fine")
  assert.equal(noRoom([at(39)], "chatgpt", NOW), "ahead of its pace: 39% used, 28% of its week gone")
  assert.equal(noRoom([at(100)], "chatgpt", NOW), "used up for now")
  assert.equal(noRoom([at(39), at(20)], "chatgpt", NOW), null)
  assert.equal(noRoom([at(90, { as_of: "2026-12-20T00:00:00Z" })], "chatgpt", NOW), null, "an old reading")
  assert.equal(noRoom(PLANS.plans, "some-key", NOW), null)
  assert.equal(noRoom(null, "chatgpt", NOW), null)
})

test("a plan's reading is asked for once in five minutes, waited for a moment, and missing without an account", async () => {
  const dir = tempDir("ghost-room-")
  const configFile = path.join(dir, "ghost.json")
  fs.writeFileSync(configFile, JSON.stringify({ account: { store: "https://store.example" }, company: "acme" }))
  let clock = NOW
  const asked = []
  const answer = { plans: [{ ...PLANS.plans[1], windows: [{ ...PLANS.plans[1].windows[0], used_pct: 80 }] }] }
  const room = createPlanRoom({ env: {}, configFile, now: () => clock, token: async () => ({ token: "x", who: "me" }), fetchImpl: async (url) => (asked.push(url), Response.json(answer)) })
  assert.equal(room.why(dir, "chatgpt"), null, "nothing read yet")
  await Promise.all([room.look(dir), room.look(dir)])
  await room.look(dir)
  assert.deepEqual(asked, ["https://store.example/v1/plans?companies=acme"])
  assert.match(room.why(dir, "chatgpt"), /^ahead of its pace/)
  clock += 6 * 60_000
  await room.look(dir)
  assert.equal(asked.length, 2)
  fs.writeFileSync(configFile, "{}")
  await room.look(dir)
  assert.equal(asked.length, 2)
  assert.equal(room.why(dir, "chatgpt"), null)
})

test("the writers' room from the store's subscriptions: Copilot by its month of credits against the month's pace", () => {
  const view = companyView({ stats: STATS, command: COMMAND, plans: PLANS, company: "acme", now: NOW })
  assert.deepEqual(view.writers.map((one) => [one.label, one.used, one.pace, one.health, one.window]), [
    ["Claude 4", 52, 64, "healthy", "week"],
    ["ChatGPT plan", 23, 28, "healthy", "week"],
    // 21 of December's 31 days gone by Dec 21 21:00 UTC: 67% used against a 67% even pace.
    ["Copilot (lab use)", 67, 67, "healthy", "month"],
  ])
  assert.deepEqual(view.writers[2].credits, { used: 13350, limit: 20000 })
  assert.equal(view.writers[2].estimate, true)
})

test("a Copilot plan the store has no reading of is not reported, never a zero; no subscriptions list falls back", () => {
  const plans = { plans: [{ id: "copilot-plan", family: "copilot", name: "Copilot plan", state: "unknown", estimate: true, windows: [] }] }
  const [copilot] = companyView({ stats: STATS, command: COMMAND, plans, company: "acme", now: NOW }).writers
  assert.deepEqual([copilot.label, copilot.reported, copilot.used, copilot.health, copilot.scope], ["Copilot (lab use)", false, null, "unknown", "lab"])
  assert.equal(writerOfPlan({ name: "Claude, account 1", family: "claude", state: "spent", windows: [{ kind: "week", used_pct: 100, resets_at: "2026-12-23T04:00:00Z" }] }, NOW).health, "blocked")
  assert.equal(companyView({ stats: STATS, command: COMMAND, plans: null, company: "acme", now: NOW }).writers.length, 3, "the statistics' accounts")
})

test("a month's pace starts the same day a month before, or the shorter month's last day", () => {
  const plan = (resets) => ({ name: "Copilot plan", family: "copilot", state: "available", windows: [{ kind: "month", unit: "credits", used: 15, limit: 100, used_pct: 15, resets_at: resets }] })
  // Reset 31 March: the month began 28 February; on 3 March, 3 of 31 days are gone (10%), and 15% is on pace.
  const march = writerOfPlan(plan("2027-03-31T00:00:00Z"), Date.parse("2027-03-03T00:00:00Z"))
  assert.equal(march.pace, 10)
  assert.equal(march.health, "healthy")
  // Reset 1 January: the month began 1 December.
  assert.equal(writerOfPlan(plan("2027-01-01T00:00:00Z"), Date.parse("2026-12-16T12:00:00Z")).pace, 50)
})
