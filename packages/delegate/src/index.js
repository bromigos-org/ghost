// The delegate rules, host-neutral: a brief has a goal, a deliverable, a scope, an exact check and a
// stop-when; one goal per child; children cannot delegate again (depth 1).

import { getJob, JOBS, POLICIES } from "../../jobs/src/index.js"

export { timeFor, usualOf } from "./usual.js"
export { fileIn, saysUnwritten, whoHas, writesFiles } from "./files.js"

export const BRIEF_FIELDS = ["goal", "deliverable", "scope", "check", "stopWhen"]
export const MAX_DEPTH = 1
// The jobs a review's depth note goes to (adapters size the review: packages/review).
export const REVIEW_JOBS = ["reviewer", "risk-reviewer"]

const LABELS = { goal: "Goal", deliverable: "Deliverable", scope: "Scope", check: "Check", stopWhen: "Stop when" }

// The jobs work can go to, with what each is for: a host shows its model only the tools, so this list is all the Lead
// knows of its crew.
const CREW = JOBS.filter((entry) => !entry.primary)

// JSON Schema for the tool's input, shared by every adapter.
export const DELEGATE_INPUT = {
  type: "object",
  properties: {
    job: { type: "string", enum: CREW.map((entry) => entry.id), description: `The job to hand the work to:\n${CREW.map((entry) => `- ${entry.id}: ${entry.purpose}`).join("\n")}` },
    lane: { type: "string", enum: ["quick", "standard", "deep"], description: "Builder only: the lane. Default standard." },
    task: { type: "string", description: "The piece of the person's work this is for, in two to five plain words, such as `Checkout redesign`. The person sees the crew under these headings, so give every job on one piece the same words. No codes or ids." },
    topic: { type: "string", description: "What this job itself is on, in two to five plain words, such as `How to attach pictures`: shown beside its name on the person's screen. No codes or ids." },
    model: { type: "string", description: "Only when the person named the model for this job, such as `Astra`: the job then runs on that one, if its job can." },
    private: { type: "boolean", description: "True when the person wants this kept to their own models, or the job has to read what is theirs alone, such as their mail, health or money. It then runs on their own models only, and waits for a place there when they are busy." },
    asked: { type: "boolean", description: "True when the person asked for this themselves but the message came through a program. Jobs from their own message go first in line anyway." },
    goal: { type: "string", description: "One goal, in one sentence: what must be true when the job is done." },
    deliverable: { type: "string", description: "What the job hands back: a list of paths, a diff in its worktree, a verdict, a report." },
    scope: { type: "string", description: "Where it may look and change things, and what is out of bounds." },
    check: { type: "string", description: "The exact check that proves the goal: a command, a test name, a file that must exist." },
    stopWhen: { type: "string", description: "What ends it: the result is there, or a named blocker, or ESCALATE. Name a time only when the person is waiting for the answer; an order cut short is paid for and has gaps." },
    until: { type: "string", description: "Only when the person said by when they need the answer: that time on their clock, such as `19:45`. The job is then ended at it, also when it gets on. Never a time of your own." },
    repo: { type: "string", description: "When this folder holds several git repositories: the one the job works in, as a path under this folder (such as `ghost` or `apps/web`). A job that writes code gets its own worktree from it; any other job starts in it. A repository ghost keeps a current copy of goes by its name there, also when this folder has no checkout of it: a job that only reads starts in the copy." },
    writer: { type: "string", description: "Reviewer and Risk Reviewer only: the model that wrote the change, when no job of this session did and you know it, such as `Claude Opus` or `GPT-6.3 Astra`. A review never runs on a model of the writer's company; ghost knows who wrote its own jobs' branches." },
    branch: { type: "string", description: "Reviewer and Risk Reviewer only: the branch to review, as the job that wrote it named it. ghost sizes the review from its diff against this folder's HEAD; without it, the newest branch a job brought back, else this folder's uncommitted change." },
  },
  required: ["job", "goal", "deliverable", "scope", "check", "stopWhen"],
  additionalProperties: false,
}

// The same input with what jobs usually take here, for whoever sets a time: `usual`, lines of an adapter's record.
export const delegateInput = (usual = []) =>
  usual.length ? { ...DELEGATE_INPUT, properties: { ...DELEGATE_INPUT.properties, stopWhen: { ...DELEGATE_INPUT.properties.stopWhen, description: `${DELEGATE_INPUT.properties.stopWhen.description} What such jobs usually take here: ${usual.join(", ")}; the others are not measured yet.` } } } : DELEGATE_INPUT

// The end the person set ("19:45", this computer's clock) as a moment, in ms: the next time it is that late. null when there is
// none; NaN when it is no time, or was within the last twelve hours.
export function untilOf(until, now = Date.now()) {
  if (until === undefined || until === null) return null
  const [, hour, minute] = String(until).trim().match(/^([01]?\d|2[0-3]):([0-5]\d)$/) ?? []
  if (hour === undefined) return NaN
  const end = new Date(now)
  end.setHours(Number(hour), Number(minute), 0, 0)
  if (end.getTime() <= now) end.setDate(end.getDate() + 1)
  return end.getTime() - now < 12 * 60 * 60_000 ? end.getTime() : NaN
}

// The time limit a brief's stop-when names, in minutes ("After review or 3 minutes", "max 2 hours"): the longest when it
// names several, null when it names none. A time that is about something else ("no reply within 2 minutes") is no limit.
const WORDS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, sixty: 60, ninety: 90, "half an": 0.5 }
const TIME = new RegExp(`(?:^|\\b(?:or|after|within|under|up to|at most|(?:no|not) more than|max(?:imum)?(?: of)?|limit(?: of)?:?))\\s*(?:about |~ ?)?(\\d+(?:\\.\\d+)?|${Object.keys(WORDS).join("|")})[ -]?(m|mins?|minutes?|h|hours?|hrs?)\\b(?: (?:have )?(?:passed|pass|of work|in total|total|at most|max(?:imum)?|limit))?\\s*$`, "i")
const OTHER_TIME = /\b(hangs?|hung|no (output|reply|answer|response|progress)|silent|idle|quiet|each|every|per)\b/i
export function minutesOf(stopWhen) {
  const found = String(stopWhen ?? "")
    .split(/[;,()\n]|\.(?!\d)|(?= or )/i)
    .filter((part) => !OTHER_TIME.test(part))
    .map((part) => part.trim().match(TIME))
    .filter(Boolean)
    .map(([, amount, unit]) => (WORDS[amount.toLowerCase()] ?? Number(amount)) * (/^h/i.test(unit) ? 60 : 1))
    .filter((minutes) => minutes > 0)
  return found.length ? Math.max(...found) : null
}

// Signs that a "goal" is really several: a numbered or bulleted list, or several sentences joined by "and then".
const SEVERAL = [/(^|\n)\s*(\d+[.)]|[-*•])\s+\S/, /\b(and then|after that|also,? then)\b/i, /;\s*\S+.*;\s*\S+/]

export function validateBrief(input, { depth = 0, callerJob = null } = {}) {
  const problems = []
  const brief = input ?? {}
  if (depth >= MAX_DEPTH) problems.push(`delegation goes one level deep: a job started by delegate cannot delegate again`)
  if (callerJob && !POLICIES[getJob(callerJob)?.policy]?.delegate)
    problems.push(`${getJob(callerJob)?.name ?? callerJob} cannot delegate; only the Lead hands out work`)
  const entry = getJob(brief.job)
  if (!entry) problems.push(`unknown job "${brief.job}"`)
  else if (entry.primary) problems.push(`the ${entry.name} is the session's own seat; delegate to another job`)
  if (brief.lane && !entry?.lanes?.[brief.lane]) problems.push(`${entry?.name ?? brief.job} has no lane "${brief.lane}"`)
  for (const field of BRIEF_FIELDS) {
    if (typeof brief[field] !== "string" || brief[field].trim().length < 3) problems.push(`the brief needs a ${LABELS[field].toLowerCase()}`)
  }
  if (brief.branch !== undefined && (!REVIEW_JOBS.includes(brief.job) || typeof brief.branch !== "string" || !/^[\w./-]+$/.test(brief.branch) || brief.branch.startsWith("-")))
    problems.push("`branch` is for a review only: a branch name such as ghost/builder-1a2b3c")
  if (brief.writer !== undefined && (!REVIEW_JOBS.includes(brief.job) || typeof brief.writer !== "string" || !brief.writer.trim())) problems.push("`writer` is for a review only: the model that wrote the change, such as `Claude Opus`")
  if (brief.repo !== undefined && (typeof brief.repo !== "string" || !brief.repo.trim() || brief.repo.startsWith("/") || brief.repo.split(/[\\/]/).includes("..")))
    problems.push("`repo` is a path under this folder, such as ghost or apps/web")
  if (brief.topic !== undefined && typeof brief.topic !== "string") problems.push("`topic` is two to five words, such as `How to attach pictures`")
  if (brief.task !== undefined && typeof brief.task !== "string") problems.push("`task` is two to five words, such as `Checkout redesign`")
  if (brief.model !== undefined && (typeof brief.model !== "string" || !brief.model.trim())) problems.push("`model` is the model the person named, such as `Astra`; leave it out when they named none")
  if (brief.asked !== undefined && typeof brief.asked !== "boolean") problems.push("`asked` is true or false")
  if (brief.private !== undefined && typeof brief.private !== "boolean") problems.push("`private` is true or false")
  if (typeof brief.goal === "string" && SEVERAL.some((pattern) => pattern.test(brief.goal.trim())))
    problems.push("one goal per delegate call: split this into separate calls")
  return problems
}

// What a helper is on, for the screen: the brief's topic, else its goal in short. Whole words, at most 32 characters,
// without ":" and "·" (they set it apart from the name), and without what only the Lead reads: a task's code on its list
// (t28), an order to take it ("Claim t28;"), an id.
const TOPIC = 32
const CODES = /\b(?:t\d+|(?:ses|pg|mon|req|bld|msg|run)_(?=[\w-]*\d)[\w-]+)\b/gi
const CLAIM = /^\s*(?:claim|take|start|do|finish)\s+(?:task\s+)?t\d+\b[\s;,.:–—-]*(?:(?:and|then)\s+)*/i
// Words a title must not end on: "Identify how to" says less than "Identify".
const LOOSE = new Set(["a", "an", "the", "of", "to", "in", "on", "at", "for", "from", "by", "with", "and", "or", "how", "that", "which", "whether", "is", "are", "as", "into", "only", "its", "their", "each"])
export function topicOf({ topic, goal } = {}) {
  const words = String(topic?.trim() || goal || "").replace(CLAIM, "").replace(CODES, " ").replace(/[:·\p{C}\s]+/gu, " ").trim().split(" ")
  const kept = []
  for (const word of words) {
    if (kept.length && [...kept, word].join(" ").length > TOPIC) break
    kept.push(word.slice(0, TOPIC))
  }
  while (kept.length > 1 && LOOSE.has(kept.at(-1).toLowerCase().replace(/[^a-z]/g, ""))) kept.pop()
  const text = kept.join(" ").replace(/[\s.,;!?-]+$/, "")
  return text && text[0].toUpperCase() + text.slice(1)
}

// `name`: the helper's own name in this session, when it isn't the one its job is known by.
// `time`: what its time comes to (usual.js timeFor). `first`: lines before its goal.
export function renderBrief(brief, { name = null, time = null, first = "" } = {}) {
  const entry = getJob(brief.job)
  const head = `Brief for the ${entry.name}${brief.lane ? ` (${brief.lane} lane)` : ""}${name && name !== entry.character ? `. You are called ${name} in this session` : ""}`
  return [head, "", ...(first ? [first, ""] : []), ...BRIEF_FIELDS.map((field) => `${LABELS[field]}: ${brief[field].trim()}`), ...(brief.repo ? [`Repository: ${brief.repo.trim()}`] : []), ...(brief.until ? [`Firm end: the person needs this by ${brief.until.trim()}. Have your answer ready before that; what isn't done by then is lost.`] : []), ...(time?.raised ? [`Your time: ${time.minutes} min. The shorter time above is less than such work takes; do it properly.`] : []), "", "Answer with the deliverable and the check's actual result. If you stop early, say why and what is missing."].join("\n")
}
