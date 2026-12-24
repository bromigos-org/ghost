// Evaluate the system: the page drawn from the store's answer, its plain reading, and `ghost evaluate`.
import assert from "node:assert/strict"
import { test } from "node:test"
import { evaluationLines, evaluationTimes, readEvaluation, readingOf, took, wrapLines } from "../src/index.js"
import { evaluateCommand } from "../src/evaluate-cli.js"

const STEPS = [["ready", "Ready"], ["started", "Started"], ["landed", "Landed"], ["live", "Live"]].map(([step, label]) => ({ step, label }))
const steps = (...rows) => rows.map(([step, count, p50_s, timed]) => ({ step, count, p50_s, timed }))
const pair = (now, before) => ({ now, before, good: "up", moved: null })
const hour = (n, at_work, limit = 8) => ({ at: `2026-12-24T${String(n).padStart(2, "0")}:00:00Z`, at_work, limit, started: 1, partial: false })

const part = (over = {}) => ({
  company: "acme", state: "ok", timezone: "UTC",
  landed: { days: [{ at: "2026-12-23", ghosts: 12, builders: 24, updates: 4, others: 28, partial: false }, { at: "2026-12-24", ghosts: 3, builders: null, updates: null, others: null, partial: true }] },
  at_work: { state: "ok", now: 6, limit: 8, ready: 4, hours: [hour(10, 8), hour(11, null, null), hour(12, 0.2)], day: { now: { at_work: 5.5, limit: 8, known_h: 20, free_while_ready_h: 31.2 }, before: null } },
  funnel: { steps: STEPS, day: { now: steps(["ready", 50, null, null], ["started", 40, 600, 38], ["landed", 12, 7200, 12], ["live", 0, null, 0]), before: null }, week: { now: steps(["ready", 300, null, null]), before: null } },
  runs: {
    day: { now: [{ how: "published", words: "pushed its work", gave: true, runs: 30, hours: 20 }, { how: "quota", words: "its plan ran out of room", gave: false, runs: 9, hours: 4.5 }, { how: "ci", words: "its checks stayed red", gave: false, runs: 1, hours: null }, { how: "no_end", words: "no end was ever told", gave: false, runs: 2, hours: null }] },
    week: { now: [{ how: "quota", words: "its plan ran out of room", gave: false, runs: 60, hours: 41 }] },
  },
  held: { now: [{ section: "now", mover: "ghost", waits_for: "Working", count: 9 }, { section: "waiting", mover: "founder", waits_for: "Your answer", count: 14 }], largest: { mover: "founder", waits_for: "Your answer.", count: 14 } },
  machines: { state: "ok", machines: [{ name: "big-one", cpu: 0.5, memory: null, cpu_booked: 1.25, memory_booked: 0.4 }] },
  changes: { day: { started: pair(40, 31), landed: pair(12, 12), live: pair(0, null) } },
  unlocks: { next: [{ key: "runs.quota", label: "Runs whose plan ran out", loss: "slot", hours: 41, ticket: null }, { key: "hours.publish", label: "Work waiting to be published", loss: "wait", hours: 120, ticket: { title: "Publish twice an hour" } }] },
  ...over,
})
const answer = (over) => ({
  schema: 1, generated_at: "2026-12-24T16:00:00Z", companies: [{ slug: "acme", name: "Acme" }], by_company: [part(over)],
  plans: [
    { id: "gpt", family: "gpt", name: "ChatGPT plan", state: "available", windows: [{ kind: "week", used_pct: 63, resets_at: "2026-12-27T09:00:00Z" }] },
    { id: "copilot", family: "copilot", name: "Copilot plan", state: "unknown", windows: [] },
    { id: "lab", family: "lab", name: "The lab's models", state: "available", windows: [] },
  ],
})
const draw = (from, more = {}) => evaluationLines({ answer: from, company: "acme", columns: 100, wrap: wrapLines, ...evaluationTimes("UTC"), ...more })

test("the reading says what the counts hold, and not known where there is none", () => {
  assert.deepEqual(readingOf(part()), [
    "In the last 24 hours ghosts started 40 tickets (31 the day before), 12 landed (the same the day before) and 0 went live.",
    "On 2026-12-23, 40 changes landed: 12 by ghosts, 24 by people and their builders and 4 version updates.",
    "On average 5.5 ghosts were at work of 8 allowed, read for 20 of the 24 hours.",
    "Places stood free for 31 h in all while a ready ticket had not started. Why each had not is not known.",
    'The slowest step was the way to "Landed": a median of 2 h, over 12 timed.',
    "10 of 42 runs ended without their work pushed. The most common end: its plan ran out of room (9, 4.5 h).",
    "No end was ever told for 2 more.",
    'The largest hold now: 14 cards, "Your answer". What it costs in starts is not known.',
  ])
  const guessed = part()
  Object.assign(guessed.at_work, { usual_run_s: 1860 }).day.now.untold = 7
  assert.equal(readingOf(guessed)[3], "That is an estimate: 7 of the runs never told their end and count for 31 min, the others' mean.")
  const bare = readingOf({ state: "ok", at_work: { state: "unavailable", reason: "No tick has told it." } })
  assert.deepEqual(bare, ["How many ghosts were at work is not known: No tick has told it."])
  assert.deepEqual(readingOf({ state: "unavailable", reason: "Nothing recorded yet." }), ["Nothing recorded yet."])
})

test("the page: a bar a day, an hour nobody read apart from a low one, and every plan but the lab's own", () => {
  const page = draw(answer()).join("\n")
  assert.match(page, /^How Acme is doing {2}read Thu 4:00 PM$/m)
  assert.match(page, /^Dec 23 {2}█{20}▓{40}░{7} 12 \+ 24 \+ 4$/m)
  assert.match(page, /On Dec 23, 40 changes landed/)
  assert.match(page, /^Dec 24 {2}█{5} 3 so far$/m, "a day the line's count isn't known for shows the ghosts' alone, with no zero")
  const one = draw(answer({ landed: { days: [{ at: "2026-12-23", ghosts: 12, builders: null, updates: null, others: 28 }] } })).join("\n")
  assert.match(one, /█ ghosts {2}▓ everyone else$/m)
  assert.match(one, /^Dec 23 .* 12 \+ 28$/m, "a store that can't tell who gives one number for the rest")
  assert.doesNotMatch(one, /changes landed/)
  assert.match(one, /^Counted: ghosts in every repository, everyone else in some \(which: not known\)\.$/m)
  const told = answer()
  told.by_company[0].landed.others_split = { state: "ok", repos: ["app", "site\u001b[31m"] }
  assert.match(draw(told).join("\n"), /^Counted: ghosts in every repository, everyone else in app, site \[31m\.$/m)
  assert.match(page, /^█\?▁ {2}now 6 of 8, 4 ready$/m)
  assert.match(page, /^Started +40 +\? +10 min/m, "the day before isn't known: a question mark, not a zero")
  assert.match(page, /^big-one +█████····· 50% +·········· \? +125%, 40%$/m)
  assert.match(page, /^ChatGPT plan +week 63% used, resets Sun 9:00 AM$/m)
  assert.match(page, /^Copilot plan +use not known$/m)
  assert.doesNotMatch(page, /lab's models|Working/)
  assert.match(page, /^ +14 {2}Your answer \(next: you\)$/m)
  assert.match(page, /^1\. Runs whose plan ran out: 41 h of ghosts' places\. No ticket yet\.$/m)
  assert.match(page, /^2\. Work waiting to be published: 120 h of finished work waiting\. Ticket: Publish twice an hour$/m)
})

test("plain ASCII without UTF-8, lines no wider than a narrow terminal, colour only through the painter", () => {
  const narrow = draw(answer(), { columns: 60, unicode: false })
  assert.ok(narrow.every((line) => line.length <= 60), narrow.find((line) => line.length > 60))
  assert.match(narrow.join("\n"), /^[\x20-\x7e\n]*$/)
  const painted = draw(answer(), { paint: (role, text) => `<${role}>${text}</>` }).join("\n")
  assert.match(painted, /<brand>How Acme is doing<\/><muted> {2}read/)
  assert.match(painted, /<ok> {2}█<\/><muted> ghosts<\/><accent> {2}▓<\/>/, "the legend's marks in the bars' own colours")
  const nasty = draw(answer({ held: { now: [{ section: "waiting", waits_for: "a\u001b[2Jb\nc", count: 1 }], largest: null } })).join("\n")
  assert.match(nasty, /1 {2}a \[2Jb c$/m)
  assert.doesNotMatch(nasty, /\u001b/)
})

test("a wide terminal gets two halves side by side, each part whole", () => {
  const wide = draw(answer(), { columns: 194 })
  assert.ok(wide.every((line) => line.length <= 194), wide.find((line) => line.length > 194))
  assert.ok(wide.length < draw(answer()).length * 0.75, "it is that much shorter")
  assert.match(wide.join("\n"), /^- In the last 24 hours.* {4,}From ready to live/m)
  for (const part of [/Landed a day {2}█ ghosts/, / {4,}Live +0 /m, /ChatGPT plan +week 63% used/, /2\. Work waiting to be published/]) assert.match(wide.join("\n"), part)
})

test("an answer with parts missing still draws", () => {
  const lines = draw({ by_company: [{ company: "acme", state: "ok" }] })
  assert.match(lines.join("\n"), /How acme is doing {2}read at an unknown time/)
  assert.match(lines.join("\n"), /Machines, 24 hours {2}booked: processor, memory\nnot known/)
  assert.equal(draw({}).at(-1), "- The store has nothing to read for this company yet.")
})

test("times read in the unit a person would say", () => {
  assert.deepEqual([took(45), took(600), took(7200), took(3 * 86400), took(null)], ["45 s", "10 min", "2 h", "3 days", "?"])
})

test("an older store says it needs a newer version; any other failure stays one", async () => {
  const failing = (code) => async () => { throw Object.assign(new Error(code), { code }) }
  assert.match((await readEvaluation({ company: "acme", get: failing("not_found") })).unavailable, /needs a newer version/)
  await assert.rejects(readEvaluation({ company: "acme", get: failing("refused") }), /refused/)
})

const CONFIG = { company: "acme", account: { store: "https://sessions.example.org" } }
async function run(args, { status = 200, body = answer(), config = CONFIG, bearer = "t0ken" } = {}) {
  const out = [], err = [], asked = [], sent = []
  const fetchImpl = async (url, options) => {
    asked.push([url, options.method, options.headers.authorization])
    if (options.method === "POST") return sent.push(JSON.parse(options.body)), { ok: true, status: 201, json: async () => ({ status: "saved", page_id: "pg_x", version: 3 }) }
    return { ok: status < 300, status, json: async () => body }
  }
  const code = await evaluateCommand(args, { config, configFile: "~/.config/ghost-shift/ghost.json", env: {}, fetchImpl, token: async () => bearer, zone: "UTC",
    term: { depth: "none", mode: "dark", unicode: true, columns: 100 }, log: (line) => out.push(line), error: (line) => err.push(line) })
  return { code, out: out.join("\n"), err: err.join("\n"), asked, sent }
}

test("ghost evaluate reads the company's evaluation with your sign-in and draws it, or prints its numbers", async () => {
  const drawn = await run([])
  assert.equal(drawn.code, 0)
  assert.match(drawn.out, /How Acme is doing/)
  assert.deepEqual(drawn.asked, [["https://sessions.example.org/v1/evaluation?companies=acme", "GET", "Bearer t0ken"]])
  assert.deepEqual(JSON.parse((await run(["--json"])).out), answer())
  assert.equal((await run(["--company", "other-co"])).code, 3, "a company the answer doesn't hold")
})

test("ghost evaluate without a store, a company, a sign-in or a newer store says what is missing", async () => {
  const none = await run([], { config: {} })
  assert.deepEqual([none.code, none.asked.length], [2, 0])
  assert.match(none.err, /None is set on this\ncomputer[^]*ghost doctor --models --check/)
  assert.match((await run([], { config: { account: CONFIG.account } })).err, /name the company/)
  assert.deepEqual([(await run([], { bearer: null })).code, (await run(["--what"])).code], [3, 2])
  const old = await run([], { status: 404, body: {} })
  assert.deepEqual([old.code, old.err], [3, "ghost: This session store can't evaluate yet: it needs a newer version."])
})

test("--save keeps the evaluation as one page of the company, every figure written in and none a guess", async () => {
  const kept = await run(["--save"])
  assert.equal(kept.code, 0)
  assert.match(kept.out, /version 3\.$/)
  assert.deepEqual(kept.asked[1], ["https://sessions.example.org/v1/t/acme/pages", "POST", "Bearer t0ken"])
  const [body] = kept.sent
  assert.deepEqual([body.name, body.home, body.audience, body.time_zone], ["system-evaluation", { kind: "company" }, "members", "UTC"])
  const by = Object.fromEntries(body.widgets.map((widget) => [widget.id, widget]))
  assert.match(by.reading.options.text, /^Read Thu 4:00 PM\.\n- In the last 24 hours ghosts started 40 tickets/)
  assert.deepEqual(by.landed.options.rows, [["Dec 23", 12, 24, 4, 28], ["Dec 24 (so far)", 3, "not known", "not known", "not known"]])
  assert.deepEqual(by.steps.options.rows[1].slice(0, 4), ["Started", 40, "not known", "10 min"])
  assert.deepEqual(by.machines.options.rows, [["big-one", "50%", "not known", "125%", "40%"]])
  // The store's limits: 24 widgets, 8 columns and 200 rows a table, 300 characters a cell, 4,000 a note.
  assert.ok(body.widgets.length <= 24)
  for (const { kind, title, hint = "", options } of body.widgets) {
    assert.ok(title.length <= 80 && hint.length <= 160)
    if (kind === "note") assert.ok(options.text.length <= 4000)
    else for (const row of options.rows) assert.ok(options.columns.length <= 8 && options.rows.length <= 200 && row.length === options.columns.length && row.every((cell) => cell === null || typeof cell === "number" || cell.length <= 300))
  }
  const both = await run(["--json", "--save"])
  assert.deepEqual(JSON.parse(both.out), answer(), "the numbers stay alone on the output")
  assert.match(both.err, /Saved as/)
  assert.equal((await run([])).sent.length, 0, "nothing is saved unasked")
})

test("the three losses come first: at work, waiting for a machine, empty with work ready", async () => {
  const split = { places_h: 192, held_h: 130, ghost_h: 48, other_steps_h: 40, waiting_machine_h: 42, empty_ready_h: 60, empty_h: 2 }
  const told = part({ places: { day: { now: split, before: null }, week: { now: null, before: null } } })
  assert.equal(readingOf(told)[0], "Of 192 h of ghosts' places in the last 24 hours, ghosts worked 48 h, the other steps of their runs took 40 h, runs waited 42 h for a machine and 60 h stood empty while a ticket was ready.")
  assert.ok(!readingOf(told).some((line) => line.startsWith("Places stood free")), "said once")
  const page = draw({ ...answer(), by_company: [told] }).join("\n")
  assert.match(page, /^Places, 24 hours {2}█ at work {2}▓ other steps {2}░ waiting {2}· empty, work ready\n█+▓+░+·+\n48 h \+ 40 h \+ 42 h \+ 60 h of 192 h$/m)
  const blind = part({ places: { day: { now: { ...split, ghost_h: null, other_steps_h: null, waiting_machine_h: null } } } })
  assert.match(readingOf(blind)[0], /runs held 130 h and 60 h stood empty while a ticket was ready\. How long runs only waited for a machine is not known\.$/)
  assert.match(draw({ ...answer(), by_company: [blind] }).join("\n"), /^▓+·+\n130 h \+ 60 h of 192 h$/m)
  const kept = await run(["--save"], { body: { ...answer(), by_company: [told] } })
  assert.deepEqual(kept.sent[0].widgets.find((widget) => widget.id === "places").options.rows, [["24 h", 48, 40, 42, 60, 2, 192]])
})
