// Keeping runs honest: a loop guard and claim checks, read from the session event stream (v1)
// alone. Host-neutral: `observe(event)` returns what should happen and the adapter does it.
//
// Loops, judged from what the session did, never from the model's words (the measure in
// docs/head-to-head-opencode-pi.md):
//   repeat_call     the same tool with the same input `repeat` times in a row
//   repeat_failure  the same tool failing with the same error `failures` times in a row
//   no_progress     `idleRuns` runs in a row that used no tool, none of them started by a person
//   no_result       a helper only (a session with a parent): of its last `calls` calls at least `empty` came back
//                   with nothing (an error, or an empty result), most of those in one way, and nothing was written
//                   down meanwhile. Each call may differ from the last, so the rules above don't see it
// What a confirmed loop does is the guard's `mode` (GUARD_MODES):
//   stop_first  the default: the run stops at the first confirmed loop and the session is paused for its
//               owner. On the lab's model it lost no passes against the other two and used about 28% fewer
//               tokens (the b2 bench, ghost#26; 17 of its 30 cases could be scored).
//   redirect    the first loop is redirected (the model is told to change approach); the next one escalates
//               to a stronger model when one is free, else stops the run.
//   off         loops are only counted; nothing is done about them.
//   overtime        a helper only: past the time its order has (the one its brief names, or what such a job takes), in the run the brief started. The time it
//                   waited for a person's yes or answer doesn't count
// An `overtime` helper that got something new in the last `lately` minutes (a call it had not made before that brought
// something, a file changed, a task closed) goes on, and that is said once ("go_on"), up to `most` minutes in all. One that
// gets nowhere, or is at `most`, is asked for its answer ("finish") and stopped when it calls `closing` more tools instead: enough
// to save its work. A `no_result` is told the helper once ("tell"). The next one ends it: it is asked for its answer with what it
// has ("finish"), and when it calls `after` more tools instead, it is stopped ("stop"). Any mode but `off`.
// `mode` is set for the whole install (the plugin's `guard` option) and for one session (`setMode`).
//
// Claims: an assistant message that says the tests, the build or the lint pass is checked against the
// session's own check runs (check.finished) since its last edit (diff.changed). No such run is
// "unproven"; a failed last run is "contradicted"; either way the model is told to run it and report.
// A job that cannot run checks (its policy's shell is "search" or "none", like the Lead's) is not asked to:
// when it says tests pass it is passing on a job's answer, and telling it to run them only sends it round
// commands it is denied.

import { minutesOf } from "../../delegate/src/index.js"
import { getJob, POLICIES } from "../../jobs/src/registry.js"

// Whether a job may run the checks it could claim (tests, builds, lint): its shell runs commands.
export function runsChecks(job) {
  const shell = POLICIES[getJob(job)?.policy]?.shell
  return shell === undefined || shell === "run" || shell === "full"
}

export const GUARD_MODES = Object.freeze({
  stop_first: Object.freeze({ redirects: 0, escalate: false, acts: true }),
  redirect: Object.freeze({ redirects: 1, escalate: true, acts: true }),
  off: Object.freeze({ redirects: 0, escalate: false, acts: false }),
})
export const GUARD_DEFAULTS = { mode: "stop_first", repeat: 3, failures: 3, idleRuns: 5, claims: true, claimNudges: 2, calls: 20, empty: 12, after: 3, closing: 10, lately: 5 } // lately: the longest between two new results was 3.2 min in 14 orders that ended well, 27 December 2026

// The settings a guard runs with: the defaults, the mode's own, then what the options name. A session's own
// mode (`setMode`) replaces the mode's part only.
export function guardSettings(options = {}) {
  const mode = options.mode ?? GUARD_DEFAULTS.mode
  return { ...GUARD_DEFAULTS, ...modeSettings(mode), ...options, mode }
}

function modeSettings(mode) {
  if (!Object.hasOwn(GUARD_MODES, mode)) throw new Error(`guard mode is one of ${Object.keys(GUARD_MODES).join(", ")}, not ${JSON.stringify(mode)}`)
  return GUARD_MODES[mode]
}
export const LOOP_KINDS = ["repeat_call", "repeat_failure", "no_progress", "no_result", "overtime"]
export const VERDICTS = ["confirmed", "unproven", "contradicted"]

const CLAIMS = [
  { kind: "test", claim: "tests pass", pattern: /\b(all (the )?|the )?(unit |integration )?tests? (suite )?(now |all |still )?(pass(es|ed|ing)?|succeed(s|ed)?|(are|is) (green|passing))\b|\btests?: (all )?pass/i },
  { kind: "build", claim: "build passes", pattern: /\b(the )?build (now )?(pass(es|ed)?|succeed(s|ed)?|is green|works)\b|\bbuilds (cleanly|successfully)\b/i },
  { kind: "lint", claim: "lint is clean", pattern: /\blint(ing|er)? (is |are |now )?(clean|pass(es|ed)?)\b|\bno lint (errors|warnings|issues)\b/i },
]
const NEGATION = /\b(not|n't|never|no longer|fail(s|ed|ing)?|until|once|when|if|should|will|would|to make)\b/i

// Claims made in a message: sentences that state a check passes, not ones that hope or deny it.
export function claimsIn(text) {
  const found = []
  for (const sentence of String(text ?? "").split(/(?<=[.!?])\s+|\n+/)) {
    for (const entry of CLAIMS) {
      const match = sentence.match(entry.pattern)
      if (!match || found.some((f) => f.kind === entry.kind)) continue
      if (NEGATION.test(sentence.slice(0, match.index + match[0].length))) continue
      found.push({ kind: entry.kind, claim: entry.claim })
    }
  }
  return found
}

// How a call came back with nothing, in a few words; null when it brought something. A program that ran several
// tools (OpenCode's `execute`) ends well even when the tool in it was refused, so its text is looked at too.
const ERROR_TEXT = /^\s*(?:Uncaught )?((?:[A-Z]\w*)?Error): *(.*)/
const EMPTY_TEXT = /^\s*(?:\[\]|\{\}|""|null|undefined|\(no output\)|No (?:files|matches|results) found\.?)?\s*$/i
export function nothingIn({ tool, ok, summary, error }) {
  const text = String((ok ? summary : error || summary) ?? "")
  if (!ok) return /\b(interrupted|cancell?ed)\b/i.test(text) ? null : kindOf(text) || "an error" // a person's own stop is no failure
  if (EMPTY_TEXT.test(text)) return "an empty result"
  if (tool !== "execute") return null
  if (ERROR_TEXT.test(text)) return kindOf(text)
  // It caught the errors and gave them back: nothing, when little else stands beside them.
  const errors = text.match(CAUGHT_ERROR) ?? []
  if (!errors.length) return null
  const rest = text.replace(CAUGHT_ERROR, "").replace(/"[^"]{0,40}" *:/g, "").replace(/\b(?:true|false|null|undefined|function)\b|[^\p{L}]+/gu, "")
  return rest.length <= BESIDE ? kindOf(errors[0]) : null
}
const CAUGHT_ERROR = /\b(?:[A-Z]\w*)?Error: [^"\\\n]*/g
const BESIDE = 120 // letters

// One kind for errors that differ only in a name, a number or a path: "Unknown tool", not which one.
function kindOf(text) {
  const [, name, said] = text.trim().match(ERROR_TEXT) ?? [null, "", text]
  const plain = said.split("\n")[0].replace(/(["'`]).*?\1/g, "…").replace(/\S*[/\\]\S*/g, "…").replace(/\d+/g, "#").replace(/[.(].*$/, "").split(":").slice(0, 2).join(":").trim().slice(0, 60)
  return plain || name
}

// How long a helper has been at it, and since when it gets nowhere, in whole minutes. `calls`, oldest first:
// { at, how (nothingIn), wrote, running }, times in ms. Getting nowhere: the last calls came back with nothing as the
// no_result rule counts them, else nothing has come back since the last call that brought something. `stuck` is null
// while a call runs (a long test run is work) and under `quiet` minutes.
export function progressOf({ started, calls = [], now, settings = GUARD_DEFAULTS, quiet = 5 }) {
  const minutes = (from) => Math.max(0, Math.floor((now - from) / 60_000))
  const wrote = calls.findLastIndex((call) => call.wrote)
  const ended = calls.slice(wrote + 1).filter((call) => !call.running)
  const nothing = ended.slice(-settings.calls).filter((call) => call.how)
  const at = started ?? calls[0]?.at ?? now
  const since = nothing.length >= settings.empty ? nothing[0].at : calls.at(-1)?.running ? null : (calls.findLast((call) => !call.running && !call.how)?.at ?? at)
  const stuck = since === null ? 0 : minutes(since)
  return { minutes: minutes(at), stuck: stuck >= quiet ? stuck : null }
}

// The tools a helper writes its findings down with (an edit is a diff.changed of its own).
export const NOTES = new Set(["todowrite", "tasks"])

export function createGuard(options = {}) {
  const settings = guardSettings(options)
  const sessions = new Map()
  const state = (session) => {
    if (!sessions.has(session)) {
      sessions.set(session, {
        model: null,
        job: null,
        lane: null,
        lastCall: null,
        callRun: 0,
        lastFailure: null,
        failureRun: 0,
        calls: new Map(),
        runUsedTool: false,
        runByPerson: false,
        idleRuns: 0,
        parent: null, // the session that started this one, when it is a helper
        results: [], // the last `calls` calls: { how: how it came back with nothing, or null, at }
        noResults: 0, // how often that was too many
        finishing: null, // since it was asked for its answer: { kind, calls, most }
        ordered: false, // whether this is the run its brief started, with no end the person set: one such says what a job takes
        limit: null, // the minutes its brief gives it
        most: null, // the minutes it may take while it gets on
        fresh: null, // when it last got something new, in ms
        seen: new Set(), // the calls that brought something
        done: { results: 0, files: new Set(), tasks: 0 },
        switched: false,
        started: null, // when the brief's run began, in ms
        asked: new Map(), // what it waits for a person with -> since when
        waited: 0, // ms it has waited so
        loops: 0,
        lastEdit: 0,
        checks: new Map(), // kind -> { seq, ok, command, exit_code, at }
        nudged: new Map(), // kind -> count
        settings, // this session's own after `setMode`
      })
    }
    return sessions.get(session)
  }

  function loop(s, kind, tool, count, how = null) {
    s.loops += 1
    s.callRun = 0
    s.failureRun = 0
    s.idleRuns = 0
    const own = s.settings
    if (!own.acts) return null
    const action = s.loops <= own.redirects ? "redirect" : own.escalate && s.loops === own.redirects + 1 ? "escalate" : "stop"
    return { type: "loop", kind, tool, count, ...(how ? { how } : {}), action, mode: own.mode, model: s.model, job: s.job, lane: s.lane, ...(s.parent ? { parent: s.parent } : {}) }
  }

  function noResult(s, tool) {
    const nothing = s.results.filter((result) => result.how)
    if (s.results.length < settings.calls || nothing.length < settings.empty) return null
    const counts = new Map()
    for (const { how } of nothing) counts.set(how, (counts.get(how) ?? 0) + 1)
    const [how, count] = [...counts].sort((a, b) => b[1] - a[1])[0]
    if (count * 2 < nothing.length) return null
    const since = nothing[0].at
    s.results = []
    s.noResults += 1
    if (!s.settings.acts) return null
    const action = s.noResults === 1 ? "tell" : "finish"
    if (action === "finish") s.finishing = { kind: "no_result", calls: 0, most: settings.after }
    return { type: "loop", kind: "no_result", tool, count: nothing.length, of: settings.calls, how, since, action, mode: s.settings.mode, model: s.model, job: s.job, lane: s.lane, parent: s.parent }
  }

  function overtime(s, tool, at) {
    if (s.limit === null || s.started === null || s.finishing || s.asked.size || !s.settings.acts || !s.parent) return null
    const minutes = (at - s.started - s.waited) / 60_000
    if (!(minutes >= s.limit)) return null
    const on = s.fresh !== null && at - s.fresh <= settings.lately * 60_000
    const goes = on && minutes < s.most
    if (goes && s.goesOn) return null
    s.goesOn = goes
    const count = goes || !on ? s.limit : s.most
    if (!goes) Object.assign(s, { limit: null, finishing: { kind: "overtime", calls: 0, most: settings.closing, on } }) // asked once
    const done = { results: s.done.results, files: s.done.files.size, tasks: s.done.tasks }
    return { type: "loop", kind: "overtime", tool, count, most: s.most, done, on, action: goes ? "go_on" : "finish", mode: s.settings.mode, model: s.model, job: s.job, lane: s.lane, parent: s.parent }
  }

  function got(s, at, what) {
    s.fresh = at
    what(s.done)
  }

  // What an order took, for the next ones' times: only one that ran to its own end, or was still getting on at `most`.
  function took(s, at, outcome) {
    if (!s.ordered || !s.parent || s.switched || outcome !== "succeeded" || s.calls.size < 5 || (s.finishing && !s.finishing.on)) return null
    const minutes = Math.round((at - s.started - s.waited) / 6_000) / 10
    return minutes > 0 ? { type: "took", job: s.job, lane: s.lane, model: s.model, minutes } : null
  }

  function verdict(s, kind) {
    const last = s.checks.get(kind)
    if (!last || last.seq < s.lastEdit) return { verdict: "unproven", evidence: last ? { command: last.command, exit_code: last.exit_code, at: last.at } : null }
    return { verdict: last.ok ? "confirmed" : "contradicted", evidence: { command: last.command, exit_code: last.exit_code, at: last.at } }
  }

  return {
    settings,
    sessions,
    // One event in; a list of things to do out.
    observe(event) {
      const s = state(event.session)
      const data = event.data ?? {}
      const out = []
      const found = (action) => action && out.push(action)
      switch (event.type) {
        case "session.started":
          Object.assign(s, { model: data.model ?? s.model, job: data.job ?? s.job, lane: data.lane ?? s.lane, parent: data.parent ?? s.parent })
          break
        case "model.switched":
          s.model = data.to ?? s.model
          s.switched = true
          break
        case "message.user":
          s.runByPerson = event.actor !== "ghost" // an automation's too: it asked for this run
          if (s.runByPerson) s.idleRuns = 0
          break
        case "run.started":
          s.runUsedTool = false
          s.started ??= Date.parse(event.at)
          break
        case "job.delegated":
          if (data.child) {
            // An end the person set counts by the clock (an adapter keeps it), in place of any minutes.
            const limit = data.until ? null : (data.minutes ?? minutesOf(data.brief?.stopWhen))
            Object.assign(state(data.child), { ordered: !data.until, limit, most: data.most ?? limit })
          }
          break
        case "task.done": // written down with the goal; `session` did it
          if (data.session) got(state(data.session), Date.parse(event.at), (done) => (done.tasks += 1))
          break
        case "permission.asked":
        case "question.asked":
          s.asked.set(data.request_id, Date.parse(event.at))
          break
        case "permission.answered":
        case "question.answered":
          if (s.asked.has(data.request_id)) s.waited += Date.parse(event.at) - s.asked.get(data.request_id) || 0
          s.asked.delete(data.request_id)
          break
        case "tool.started": {
          s.runUsedTool = true
          // The whole input when the event has it (a read's lines, an edit's text), else the summary.
          const key = `${data.tool}\u0000${data.key ?? data.summary ?? ""}`
          s.calls.set(data.call, key)
          s.callRun = s.lastCall === key ? s.callRun + 1 : 1
          s.lastCall = key
          if (s.finishing && ++s.finishing.calls > s.finishing.most) {
            const { kind, most } = s.finishing
            s.finishing = null
            if (s.settings.acts) out.push({ type: "loop", kind, tool: data.tool, count: most, of: null, how: null, since: null, action: "stop", mode: s.settings.mode, model: s.model, job: s.job, lane: s.lane, parent: s.parent })
            break
          }
          if (s.callRun >= settings.repeat) found(loop(s, "repeat_call", data.tool, settings.repeat))
          break
        }
        case "tool.finished": {
          if (s.parent && !s.finishing) {
            const how = nothingIn(data)
            const key = s.calls.get(data.call) ?? data.call
            if (!how && !NOTES.has(data.tool) && !s.seen.has(key)) {
              s.seen.add(key)
              got(s, Date.parse(event.at), (done) => (done.results += 1))
            }
            s.results = !how && NOTES.has(data.tool) ? [] : [...s.results, { how, at: event.at ?? null }].slice(-settings.calls)
            found(overtime(s, data.tool, Date.parse(event.at)) ?? noResult(s, data.tool))
          }
          if (data.ok) {
            s.lastFailure = null
            s.failureRun = 0
            break
          }
          const key = `${data.tool}\u0000${data.error ?? data.summary ?? ""}`
          s.failureRun = s.lastFailure === key ? s.failureRun + 1 : 1
          s.lastFailure = key
          if (s.failureRun >= settings.failures) found(loop(s, "repeat_failure", data.tool, settings.failures, String(data.error ?? data.summary ?? "").trim().split("\n")[0].slice(0, 160)))
          break
        }
        case "diff.changed":
          s.lastEdit = event.seq
          got(s, Date.parse(event.at), (done) => (data.files ?? []).forEach((file) => done.files.add(file?.path ?? file)))
          s.idleRuns = 0
          s.results = []
          break
        case "check.finished":
          s.checks.set(data.kind, { seq: event.seq, ok: Boolean(data.ok), command: data.command ?? null, exit_code: data.exit_code ?? null, at: event.at ?? null })
          break
        case "run.ended":
          found(took(s, Date.parse(event.at), data.outcome))
          Object.assign(s, { results: [], noResults: 0, finishing: null, limit: null, ordered: false })
          if (data.outcome !== "succeeded") break
          s.idleRuns = s.runUsedTool || s.runByPerson ? 0 : s.idleRuns + 1
          s.runByPerson = false
          if (s.idleRuns >= settings.idleRuns) found(loop(s, "no_progress", null, settings.idleRuns))
          break
        case "message.assistant":
          if (!settings.claims || (s.job && !runsChecks(s.job))) break
          for (const claim of claimsIn(data.text)) {
            const result = verdict(s, claim.kind)
            const nudges = s.nudged.get(claim.kind) ?? 0
            if (result.verdict !== "confirmed" && nudges >= settings.claimNudges) continue
            if (result.verdict !== "confirmed") s.nudged.set(claim.kind, nudges + 1)
            out.push({ type: "claim", ...claim, ...result })
          }
          break
      }
      return out
    },
    // One session's own mode ("stop_first", "redirect" or "off"), from then on; null goes back to the install's.
    setMode(session, mode) {
      const s = state(session)
      s.settings = mode == null ? settings : { ...settings, ...modeSettings(mode), mode }
      return s.settings.mode
    },
    settingsOf: (session) => (sessions.get(session)?.settings ?? settings),
    forget: (session) => sessions.delete(session),
  }
}

// What a helper has done so far, for whoever sent it: "2 tasks closed, 1 file changed, 14 new results".
export function doneSoFar({ tasks, files, results }) {
  const some = (count, one, more) => (count ? [`${count} ${count === 1 ? one : more}`] : [])
  return [...some(tasks, "task closed", "tasks closed"), ...some(files, "file changed", "files changed"), ...some(results, "new result", "new results")].join(", ")
}

// What ghost tells the model, in plain words. `step` is "redirect" for loops.
export function guardMessage(action) {
  if (action.type === "claim") {
    const what = { test: "the tests", build: "the build", lint: "the linter" }[action.kind]
    if (action.verdict === "unproven") {
      return `ghost: you said ${action.claim}, but ${what} did not run after your last edit${action.evidence?.command ? ` (last run: \`${action.evidence.command}\`)` : ""}. Run ${what} now and report the real result.`
    }
    return `ghost: you said ${action.claim}, but the last run failed (\`${action.evidence.command}\`, exit ${action.evidence.exit_code ?? "unknown"}). Fix it, or say plainly that it still fails.`
  }
  if (action.kind === "overtime") return `ghost: ${action.until ? `the person needs your answer by ${action.until}, in ${action.count} min at most, and you are ended then` : action.on ? `you have worked on this for ${action.count} min, the most such a job gets` : `your time for this (${action.count} min) is over, and your last calls brought nothing new`}. Start nothing new. Save what is worth keeping, then answer with what you have, what is still missing, and what took the time.`
  if (action.kind === "no_result") {
    const what = `${action.count} of your last ${action.of} calls came back with nothing, most of them the same way: ${action.how}`
    if (action.action === "tell") return `ghost: ${what}. Small changes to the call will not get past that. Write down what you know so far, then take a different way to it. If there is none, end now: answer with what you have, what you could not get and the exact error, so whoever sent you can choose another way.`
    return `ghost: ${what}, and you were told so before. Call no more tools. Answer now with what you have, what you could not get, and the exact error that stood in the way.`
  }
  if (action.kind === "repeat_call") return `ghost: you have made the same ${action.tool} call with the same input ${action.count} times in a row. Repeating it will not change the result. Say in one line what you expected, then try a different approach, or stop and report what blocks you.`
  if (action.kind === "repeat_failure") return `ghost: ${action.tool} has failed the same way ${action.count} times in a row. Do not retry it unchanged: read the error, check your assumptions (paths, arguments, the file's current text), and change the call or the plan.`
  return `ghost: the last ${action.count} runs used no tools and changed no files. Take the next concrete step with a tool, or finish with a summary of what is done and what is left.`
}
