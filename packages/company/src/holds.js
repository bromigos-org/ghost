// Hold Board: why the work waits, at a glance. Each gate that can hold work (GitHub's allowance, the ghosts' slots,
// the runner pools, the merge line, review, the Lead, the builders, other work, you, the shift doctor) answers HOLD or
// GO with how many open cards wait on it, its own gauge where the store has one (calls left, slots in use, runs per
// pool), the cards' own words for why, and what frees it. From the store's Command Center (`held_counts`: the open
// cards grouped by who moves next and what they wait for), its statistics (`fleet`: slots and runner pools; `flow`:
// the middle) and the merge line (`GET /v1/line`). Pure: no clock and no reads of its own but `readHolds`.

import { allowanceBack } from "./nextturn.js"
import { heldOf, plainWords } from "./view.js"

// In the order the work meets them, so the board reads the same every time; the headline names the one holding most.
export const GATES = [
  { key: "github", label: "GitHub allowance", hint: "GitHub's API calls the fleet's jobs share each hour" },
  { key: "slots", label: "Ghost slots", hint: "How many ghosts may work at once" },
  { key: "runners", label: "Runners", hint: "The lab's runner pools that run the work, review and scheduled jobs" },
  { key: "review", label: "Review", hint: "Work waiting for the reviewer" },
  { key: "line", label: "Merge line", hint: "Pull requests waiting to be tested together and merged" },
  { key: "lead", label: "The Lead", hint: "Cards the Lead is sorting out or deciding" },
  { key: "builders", label: "Builders", hint: "Work waiting for a builder" },
  { key: "engine", label: "The engine", hint: "Cards the engine's own checks hold (a plan, a size check, a scope) or parked with nobody to move them" },
  { key: "parts", label: "Other work", hint: "Cards waiting for other tickets or for their own parts" },
  { key: "doctor", label: "Shift doctor", hint: "Work that keeps failing, for the shift doctor to find the cause" },
  { key: "you", label: "You", hint: "Cards that need a person's answer" },
]

// What needs a person, by the Command Center's kind of card.
const NEEDS = {
  request: "A question waits for your answer",
  stuck: "A stopped ticket waits for your choice",
  proposal: "A proposal waits for your yes",
  failed_run: "A job's last run failed",
  intake: "Something you said waits to become a ticket",
}
const GITHUB = /GitHub's allowance/i
const LEFT = /\((\d[\d,]*) of (\d[\d,]*) left\)/
const LINE = /\b(master|main) is red\b|merge queue|merge line/i
const FREE_GHOST = /^Queued\b|ghost is free/i
const number = (text) => Number(String(text).replace(/,/g, ""))
const whole = (value) => (Number.isInteger(value) && value >= 0 ? value : null)

// A runner pool's kind of machine in words, from its name: "acme-agents" a lane, "acme-agents-shell-large" a large
// shell, "-spark" on snap, "-amd64" an amd64 one.
export function machineKind(pool, company = null) {
  let rest = String(pool ?? "")
  if (company && rest.startsWith(`${company}-`)) rest = rest.slice(company.length + 1)
  rest = rest.replace(/^agents(-|$)/, "")
  const snap = /(^|-)spark$/.test(rest)
  rest = rest.replace(/-?spark$/, "")
  const amd = /(^|-)amd64$/.test(rest)
  rest = rest.replace(/-?amd64$/, "")
  const kind = rest === "" ? "lane" : rest === "shell" ? "shell" : rest.startsWith("shell-") ? `${rest.slice(6).replace(/-/g, " ")} shell` : rest.replace(/-/g, " ")
  return [snap ? "snap" : null, amd ? "amd64" : null, kind].filter(Boolean).join(" ")
}

// Which gate holds one row of the Command Center's held counts; null for work moving now (a ghost on it, a job running).
export function gateOf(row) {
  const words = row?.waits_for ?? ""
  if (GITHUB.test(words)) return "github"
  if (LINE.test(words)) return "line"
  // Work going on outside the lab (the founders' own agents) is moving, not held.
  if (/outside the lab/i.test(words)) return null
  switch (row?.mover) {
    case "queue":
      return FREE_GHOST.test(words) ? "slots" : "engine"
    case "reviewer":
      return "review"
    case "vector":
      return "lead"
    case "builder":
      return "builders"
    case "ticket":
      return "parts"
    case "doctor":
      return "doctor"
    // Parked, with nobody to move it: held by the engine's rules until something changes.
    case "nobody":
      return "engine"
    case "founder":
    case "person":
      return "you"
    case "schedule":
      return /^Failed\b/i.test(words) ? "doctor" : null
    default:
      return null
  }
}

// The board for one company: { gates: [gate], top, cause, held, moving, readAt } (held and moving null when not known;
// `cause`: { key, words, at } when the board can name why the work waits, else null). A gate:
// { key, label, hint, state: "hold" | "go" | "unknown", cards, why, reasons: [{ words, count }], frees, gauge }.
// `gauge`: { used, of, unit, words } where the store gives a measure (calls left of the hour's, slots in use, runs of
// a pool's size), else null; `pools` on the runners' gate, one gauge each. `unknown`: the store has no reading for it.
export function holdBoard({ command, stats, line, company, now }) {
  // The store's grouped counts, or (an older store) the cards themselves counted the same way.
  const held = heldOf(command, company)
  const rows = new Map(GATES.map((gate) => [gate.key, []]))
  let moving = 0
  let cardsHeld = 0
  for (const row of held) {
    if (!["now", "others", "not_yet"].includes(row.section)) continue
    const key = gateOf(row)
    if (key) {
      rows.get(key).push(row)
      cardsHeld += whole(row.count) ?? 0
    } else moving += whole(row.count) ?? 0
  }
  const count = (key) => rows.get(key).reduce((n, row) => n + (whole(row.count) ?? 0), 0)
  // Each gate's reasons in the cards' own words, without ids: rows that read the same once ids are out are one reason,
  // most cards first. The gate's `why` is the first.
  const reasonsOf = (key) => {
    const said = new Map()
    for (const row of rows.get(key)) {
      let words = plainWords(row.waits_for).replace(/\s*\(\d[\d,]* of \d[\d,]* left\)/, "").replace(/,? and it is kept for .*$/, "")
      // The role the store still names "the coordinator" is not one the people reading this see: in their words, the
      // card waits for an answer to a ghost's question.
      if (/\bthe coordinator\b/i.test(words)) words = "Waits for an answer to a ghost's question"
      if (words) said.set(words, (said.get(words) ?? 0) + (whole(row.count) ?? 0))
    }
    // What needs a person, by kind, from the Command Center's own list (its cards are not in the grouped counts).
    if (key === "you") {
      for (const card of (command?.needs_you ?? []).filter((one) => !company || !one.company || one.company === company)) {
        const words = NEEDS[card?.kind] ?? "Waits for your answer"
        said.set(words, (said.get(words) ?? 0) + 1)
      }
    }
    return [...said].map(([words, count]) => ({ words, count })).sort((x, y) => y.count - x.count)
  }
  const why = (key) => reasonsOf(key)[0]?.words ?? null
  const fleet = stats?.fleet?.state === "ok" ? stats.fleet : null
  const mine = fleet ? (company ? fleet.by_company?.find((one) => one.company === company) : fleet) ?? null : null

  const gates = GATES.map((gate) => ({ ...gate, cards: count(gate.key), why: why(gate.key), reasons: reasonsOf(gate.key), frees: null, gauge: null, state: "go" }))
  const at = (key) => gates.find((gate) => gate.key === key)

  // GitHub: calls left and when they come back, from the waiting cards' own words (the store has no gauge of its own).
  const github = at("github")
  for (const row of rows.get("github")) {
    const left = LEFT.exec(row.waits_for ?? "")
    if (left && !github.gauge) github.gauge = { used: number(left[1]), of: number(left[2]), unit: "calls", words: `${left[1]} of ${left[2]} left` }
    const back = allowanceBack(row.waits_for, now)
    if (back !== null && (github.frees === null || back < github.frees.at)) github.frees = { at: back, words: "back" }
  }

  // Slots: in use of the most that may run at once; the queue for a free ghost waits while they are full.
  const slots = at("slots")
  const used = whole(mine?.slots?.in_use)
  const capacity = whole(mine?.slots?.capacity)
  if (used !== null && capacity) slots.gauge = { used, of: capacity, unit: "slots", words: `${used} of ${capacity} started` }
  else if (!mine?.slots) slots.state = "unknown"
  if (slots.cards) slots.frees = { at: null, words: "when a ghost finishes" }

  // Runners: each pool's runs started and waiting, of its size where the lab's files say it.
  // The lab's machines now (the store's `pools`, jobs not runs) when it reads them; else the tick's runs per runner set.
  const runners = at("runners")
  const lab = mine?.pools?.state === "ok" && Array.isArray(mine.pools.pools) ? mine.pools.pools : null
  const machines = lab
    ? lab.map((pool) => ({
        label: machineKind(pool.pool, company),
        running: whole(pool.running),
        queued: whole(pool.waiting),
        max: whole(pool.max),
        atMost: pool.at_most === true,
        jobs: true,
      }))
    : null
  const pools = machines ?? (mine?.runners ?? []).map((pool) => ({
    label: typeof pool.label === "string" && pool.label ? pool.label : "a runner pool",
    running: whole(pool.running) ?? 0,
    queued: whole(pool.queued) ?? 0,
    max: whole(pool.max),
  }))
  // A size the lab's files give can be older than the runs, or count something else: more running than it says is no
  // known size.
  for (const pool of pools) if (pool.max !== null && pool.running > pool.max) pool.max = null
  // Runs no runner has started yet on the merge line's queue commits count as waiting too.
  const lineRuns = (line?.state === "ok" ? line.repos ?? [] : []).reduce((n, repo) => n + (whole(repo?.counts?.runs_waiting) ?? 0), 0)
  // No row for this company, or a row without its pools: not read, never a clear gate.
  if (!machines && !Array.isArray(mine?.runners)) runners.state = "unknown"
  runners.pools = pools
  if (machines) {
    // Jobs waiting for a machine, by kind; a pool at its most is handed no more, so its count is a floor ("at least").
    runners.label = "Lab machines"
    runners.hint = "The lab's machines that run the jobs (lanes and shells), counted by jobs: running, and waiting for a machine"
    // A pool at its most is listed even with none handed over waiting: more may wait at GitHub ("at least 0").
    const waits = machines.filter((pool) => pool.queued > 0 || pool.atMost).sort((a, b) => (b.queued ?? 0) - (a.queued ?? 0))
    runners.jobs = true
    // Totals only when every pool was read: a pool not read makes them "?", never a sum of the rest; the gate then
    // counts what it knows as a floor ("at least").
    const unread = machines.some((pool) => pool.queued === null)
    runners.cards = machines.reduce((n, pool) => n + (pool.queued ?? 0), 0)
    runners.floor = unread || machines.some((pool) => pool.atMost)
    runners.running = machines.some((pool) => pool.running === null) ? null : machines.reduce((n, pool) => n + pool.running, 0)
    runners.waiting = unread ? null : runners.cards
    runners.kinds = waits.map((pool) => `${pool.label} ${pool.atMost ? "at least " : ""}${pool.queued ?? "?"}`)
    if (machines.some((pool) => pool.running === null || pool.queued === null) && !runners.cards) runners.state = "unknown"
    // None waiting that the lab knows of, but a pool at its most: GitHub hands it no more, so jobs may still wait
    // there. Not GO: not known.
    const full = machines.filter((pool) => pool.atMost)
    if (!runners.cards && full.length) {
      runners.state = "unknown"
      runners.why = `${full.map((pool) => pool.label).join(", ")} at ${full.length === 1 ? "its" : "their"} most: jobs may wait at GitHub`
    }
    if (runners.cards) {
      runners.why = `${runners.floor ? "at least " : ""}${runners.cards} job${runners.cards === 1 ? "" : "s"} wait for a machine: ${runners.kinds.join(", ")}`
      runners.frees = { at: null, words: "when a machine is free" }
    }
  } else {
    runners.cards = pools.reduce((n, pool) => n + pool.queued, 0) + lineRuns
    const busiest = pools.filter((pool) => pool.max).sort((a, b) => b.running / b.max - a.running / a.max)[0]
    // The gauge is the busiest pool's runs of its size (a size the lab's files give, which can be older than the runs).
    if (busiest) runners.gauge = { used: busiest.running, of: busiest.max, unit: "runs", words: `${busiest.label} ${busiest.running} running of ${busiest.max}` }
    if (runners.cards) {
      runners.why = `${runners.cards} run${runners.cards === 1 ? "" : "s"} waiting for a runner`
      runners.frees = { at: null, words: "when a run ends" }
    }
  }

  // Merge line: what is under test and what waits behind it; a red default branch holds the whole line.
  const merge = at("line")
  const repos = line?.state === "ok" ? line.repos ?? [] : null
  if (repos) {
    const testing = repos.reduce((n, repo) => n + (whole(repo?.counts?.testing) ?? 0), 0)
    const waiting = repos.reduce((n, repo) => n + (whole(repo?.counts?.waiting) ?? 0), 0)
    const red = repos.flatMap((repo) => repo?.entries ?? []).filter((entry) => entry?.verdict === "red" || entry?.verdict === "held").length
    // The same work can be a card waiting at the merge step and a pull request in the line: the larger, never both.
    merge.cards = Math.max(merge.cards, waiting)
    merge.gauge = { used: testing, of: testing + waiting, unit: "pull requests", words: `${testing} testing · ${waiting} waiting` }
    // A red or held entry holds the line whatever waits behind it.
    if (red) merge.red = red
    if (red) merge.why = `${red} taken out or held: the branch is red`
    else if (waiting && !merge.why) merge.why = `${waiting} waiting behind ${testing} under test`
  }
  const middle = stats?.flow?.state !== "unavailable" ? stats?.flow?.middle ?? {} : {}
  // No line and no count of the merge step from the flow: not read.
  if (!repos && whole(middle.merge?.count) === null) merge.state = "unknown"
  // The flow's middle counts work merged-and-waiting at review and the merge step when the line itself can't be read.
  if (!repos && whole(middle.merge?.count)) {
    merge.cards = Math.max(merge.cards, middle.merge.count)
    merge.why ??= "Merged work waiting at the merge step"
  }
  // Red in the line, or cards that say the default branch is red (with or without a line read): it frees when the
  // branch is green.
  const redBranch = merge.red || rows.get("line").some((row) => /\b(master|main) is red\b/i.test(row.waits_for ?? ""))
  if (merge.cards || merge.red) merge.frees = { at: null, words: redBranch ? "when the branch is green" : "as the line lands" }
  const review = at("review")
  if (whole(middle.review?.count)) review.cards = Math.max(review.cards, middle.review.count)

  // You: the Command Center's own count of what needs a person.
  const you = at("you")
  // The Command Center's count, else its own list for this company.
  const listed = Array.isArray(command?.needs_you) ? command.needs_you.filter((one) => !company || !one?.company || one.company === company).length : null
  const needs = whole(command?.counts?.needs_you) ?? listed
  if (needs !== null) you.cards = Math.max(you.cards, needs)
  if (you.cards && !you.why) you.why = "Waits for your answer"

  // Free slots with a queue that doesn't start: the starts wait for GitHub's allowance, not for a ghost. That is the
  // board's cause, named first.
  let cause = null
  // Started is not running: with every slot started, how many jobs run and how many wait for a lab machine (from the
  // lab's pools; "?" when the store doesn't read them). Machines waiting is then the cause.
  if (slots.gauge && slots.gauge.used >= slots.gauge.of) {
    const running = machines && runners.running !== null ? runners.running : "?"
    const waiting = machines && runners.waiting !== null ? `${runners.floor ? "at least " : ""}${runners.waiting}` : "?"
    slots.why = `${slots.gauge.used} started · ${running} jobs running · ${waiting} wait for a machine`
    if (machines && runners.waiting) {
      slots.frees = runners.frees
      cause = { key: "runners", words: `Lab machines are full: ${waiting} jobs wait for one (${runners.kinds.join(", ")})`, at: null }
    }
  }
  if (slots.gauge && slots.gauge.used < slots.gauge.of && slots.cards && github.cards) {
    const free = slots.gauge.of - slots.gauge.used
    slots.why = `${free} slots free: starts wait for GitHub's allowance`
    slots.frees = github.frees
    cause = { key: "github", words: `GitHub's hourly limit is holding starts: ${free} slots free, ${slots.cards} queued`, at: github.frees?.at ?? null }
  }

  // An answer with no cards in it (neither grouped counts nor card lists) says nothing of what they wait for: every
  // gate read only from the cards is not read, not GO.
  const cardsKnown = Array.isArray(command?.held_counts) || ["now", "others", "not_yet"].some((section) => Array.isArray(command?.[section]))
  if (!cardsKnown) for (const key of ["github", "slots", "lead", "builders", "engine", "parts", "doctor"]) at(key).state = "unknown"
  if (!cardsKnown && whole(middle.review?.count) === null) review.state = "unknown"
  if (!cardsKnown && needs === null) you.state = "unknown"

  for (const gate of gates) {
    // Not read stays not read, whatever cards say they wait on it.
    if (gate.state === "unknown") continue
    gate.state = gate.cards > 0 || gate.red ? "hold" : "go"
    if (gate.key === "slots" && gate.gauge && gate.gauge.used < gate.gauge.of && !gate.cards) gate.state = "go"
  }
  const holding = gates.filter((gate) => gate.state === "hold").sort((a, b) => b.cards - a.cards)
  return {
    gates,
    top: holding[0] ?? null,
    cause,
    // Open cards held, each once (a gauge's runs and pull requests are not cards).
    // Not known (null) when the answer had no cards in it.
    held: cardsKnown ? cardsHeld + Math.max(0, (needs ?? 0) - rows.get("you").reduce((n, row) => n + (whole(row.count) ?? 0), 0)) : null,
    moving: cardsKnown ? moving : null,
    readAt: now,
  }
}

// The three reads behind the board, for one company, through the page's `get(route)`: the open cards, the statistics
// (the fleet row and the flow's middle) and the merge line. A line the store doesn't serve is no line.
export async function readHolds({ get, company, now }) {
  const q = `companies=${encodeURIComponent(company)}`
  const [command, stats, line] = await Promise.all([
    get(`/v1/command?${q}&days=7&done_limit=1`),
    get(`/v1/stats?${q}&days=7&bucket=day`),
    get(`/v1/line?${q}`).catch((error) => (error.code === "not_found" ? null : Promise.reject(error))),
  ])
  return holdBoard({ command, stats, line, company, now })
}
