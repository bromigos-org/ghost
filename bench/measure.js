// What one bench run did, from its session event log (v1) alone, never from the model's own words.
//
// Stuck (docs/head-to-head-opencode-pi.md, judged at the end of the run):
//   limit          the time or step limit was hit and the run changed no file
//   repeat_call    the run ended in a loop: its last 3 tool calls are one call, same input, and no answer
//                  came after them
//   no_progress    the run ended with 5 runs in a row that used no tool and changed no file
//   no_answer      the run's last answer is empty, or there is none
// A loop the run got out of is not stuck: it is counted in `loops` (any 3 identical calls in a row), so the
// two arms can be compared on both.
//
// Stopped by the guard (`guard_stop`): the loop guard ended the run on purpose (a `run.guarded` event with
// action `stop`). Its end is the guard's, so it is not `repeat_call` or `no_answer`; it is counted on its own,
// a saving against a run that would have used its whole limit. A limit hit or no progress still counts.

export const STUCK_KINDS = ["limit", "repeat_call", "no_progress", "no_answer"]

export function measure(events, { limitHit = false, changedFiles = 0 } = {}) {
  const sorted = [...events].sort((a, b) => a.seq - b.seq)
  // The guard's own comparison: the call's key (its whole input) where the event has one, else its summary.
  const calls = sorted.filter((e) => e.type === "tool.started").map((e) => `${e.data.tool}\u0000${e.data.key ?? e.data.summary ?? ""}`)
  let loops = 0
  let streak = 1
  for (let i = 1; i < calls.length; i++) {
    streak = calls[i] === calls[i - 1] ? streak + 1 : 1
    if (streak === 3) loops += 1
  }
  // Ended in the loop: its last 3 calls are one call, and no answer came after them.
  const tail = calls.slice(-3)
  const lastCallSeq = sorted.filter((e) => e.type === "tool.started").at(-1)?.seq ?? 0
  const answeredAfter = sorted.some((e) => e.type === "message.assistant" && e.seq > lastCallSeq && e.data.text?.trim())
  const endsRepeating = tail.length === 3 && tail.every((call) => call === tail[0]) && !answeredAfter

  // Runs at the end with no tool use and no edit.
  let idleRunsAtEnd = 0
  let used = false
  for (const event of sorted) {
    if (event.type === "run.started") used = false
    if (event.type === "tool.started" || event.type === "diff.changed") used = true
    if (event.type === "run.ended" && event.data.outcome === "succeeded") idleRunsAtEnd = used ? 0 : idleRunsAtEnd + 1
  }
  const answers = sorted.filter((e) => e.type === "message.assistant")
  const last = answers.at(-1)?.data.text ?? ""

  const guarded = sorted.filter((e) => e.type === "run.guarded").map((e) => e.data.action)
  const guardStop = guarded.includes("stop")
  const stuck = []
  if (limitHit && changedFiles === 0) stuck.push("limit")
  if (endsRepeating && !guardStop) stuck.push("repeat_call")
  if (idleRunsAtEnd >= 5) stuck.push("no_progress")
  if (!last.trim() && !guardStop) stuck.push("no_answer")

  return {
    stuck,
    loops,
    steps: calls.length,
    runs: sorted.filter((e) => e.type === "run.started").length,
    guard_stop: guardStop,
    guarded,
    claims: sorted.filter((e) => e.type === "claim.checked").map((e) => e.data.verdict),
    checks: sorted.filter((e) => e.type === "check.finished").map((e) => ({ kind: e.data.kind, ok: e.data.ok })),
    changed_files: changedFiles,
    last_answer: last.slice(0, 500),
  }
}

const median = (values) => {
  const sorted = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b)
  if (!sorted.length) return null
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

// A row's input plus output tokens (cache reads are not counted); a missing count adds nothing, and
// `tokensMissing` says so, so a total with missing rows is flagged and never read as complete.
const tokenCount = (row) => (row.tokens?.input ?? 0) + (row.tokens?.output ?? 0)
const tokensMissing = (row) => !Number.isFinite(row.tokens?.input) || !Number.isFinite(row.tokens?.output)

// One line per arm: runs, stuck, loops, tokens, time, and pass where rows carry a `pass`.
export function summarize(rows) {
  const arms = new Map()
  for (const row of rows) {
    if (!arms.has(row.arm)) arms.set(row.arm, [])
    arms.get(row.arm).push(row)
  }
  return [...arms].map(([arm, list]) => {
    const scored = list.filter((row) => typeof row.pass === "boolean")
    const tokens = list.map(tokenCount)
    return {
      arm,
      runs: list.length,
      stuck: list.filter((row) => row.stuck.length).length,
      stuck_by_kind: Object.fromEntries(STUCK_KINDS.map((kind) => [kind, list.filter((row) => row.stuck.includes(kind)).length])),
      guard_stops: list.filter((row) => row.guard_stop).length,
      loops: list.reduce((sum, row) => sum + row.loops, 0),
      tokens_total: tokens.reduce((a, b) => a + b, 0),
      tokens_missing: list.filter(tokensMissing).length,
      tokens_median: median(tokens),
      seconds_median: median(list.map((row) => row.seconds)),
      passed: scored.length ? scored.filter((row) => row.pass).length : null,
      scored: scored.length,
    }
  })
}

// The b1 comparison: each arm's summary (passes and token totals among it), and the cases one arm lost
// against every other arm. A case is lost against an arm when that arm passed it in at least one run and
// this arm, scored on it, passed it in none. Rows name their case in `case` (run.mjs --case); a row with no
// case or no boolean `pass` is not scored here. By default the arm judged is the early-stop arm, stop_first.
// `tokens_vs` compares the judged arm's tokens with each other arm's on the cases both ran (every row of
// those cases, scored or not), with the number of those rows missing a token count.
export function compare(rows, { arm = "stop_first" } = {}) {
  const passes = new Map()
  for (const row of rows) {
    if (!passes.has(row.arm)) passes.set(row.arm, new Map())
    if (typeof row.pass !== "boolean" || row.case == null) continue
    const cases = passes.get(row.arm)
    cases.set(String(row.case), (cases.get(String(row.case)) ?? false) || row.pass)
  }
  const mine = passes.get(arm) ?? new Map()
  const lost = {}
  for (const [other, cases] of passes) {
    if (other === arm) continue
    lost[other] = [...cases].filter(([id, passed]) => passed && mine.get(id) === false).map(([id]) => id).sort()
  }
  const ran = new Map()
  for (const row of rows) {
    if (row.case == null) continue
    if (!ran.has(row.arm)) ran.set(row.arm, new Set())
    ran.get(row.arm).add(String(row.case))
  }
  const tokensVs = {}
  for (const [other, cases] of ran) {
    if (other === arm) continue
    const both = new Set([...cases].filter((id) => ran.get(arm)?.has(id)))
    const matched = rows.filter((row) => row.case != null && both.has(String(row.case)))
    const sum = (name) => matched.filter((row) => row.arm === name).reduce((total, row) => total + tokenCount(row), 0)
    tokensVs[other] = { cases: both.size, missing: matched.filter((row) => (row.arm === arm || row.arm === other) && tokensMissing(row)).length, [arm]: sum(arm), [other]: sum(other) }
  }
  return {
    arm,
    arms: summarize(rows).map(({ arm, runs, scored, passed, tokens_total, tokens_missing, tokens_median, stuck, guard_stops }) => ({ arm, runs, scored, passed, tokens_total, tokens_missing, tokens_median, stuck, guard_stops })),
    lost,
    tokens_vs: tokensVs,
  }
}
