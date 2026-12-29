// What the side bar's crew shows: the helpers under the task they work for, whoever works or waits always, whoever is over
// folded away. Pure: tui.jsx reads the session and draws the lines this gives.
//
// A helper: { id, job, name, short, topic, state, ended, taken, task: { key, title } | null, minutes, stuck }
//   state   working, waiting (in line, not started), done, failed, stopped, "out of time", "got nowhere"
//   ended   when its last run ended; taken: the Lead has worked on since, so it has had the result

export const STAYS = 2 * 60_000 // how long one that is done stays in sight
export const OTHER = "Other"

export const active = (helper) => helper.state === "working" || helper.state === "waiting"
const early = (helper) => !active(helper) && helper.state !== "done"
// One that failed or was cut off stays until the Lead has its result, however long that takes.
export const folded = (helper, now) => !active(helper) && now - helper.ended >= STAYS && (helper.state === "done" || helper.taken)

// "3 finished · 1 stopped early"
export function counted(helpers) {
  const cut = helpers.filter(early).length
  return [helpers.length - cut ? `${helpers.length - cut} finished` : "", cut ? `${cut} stopped early` : ""].filter(Boolean).join(" · ")
}

// The same for a heading that has less room, longest first: "6 done, 1 stopped", then "7 · 1 stopped", 7 being all of them.
export function countedShort(helpers) {
  const cut = helpers.filter(early).length
  const done = helpers.length - cut
  if (!cut) return [`${done} done`]
  return [...(done ? [`${done} done, ${cut} stopped`] : []), done ? `${helpers.length} · ${cut} stopped` : `${cut} stopped`]
}

// Its heading: "1 working, 28 in all"; folded only what matters, "1 working".
export function crewWords(helpers, collapsed = false) {
  if (!helpers.length) return "no hand-offs yet"
  const working = helpers.filter((helper) => helper.state === "working").length
  const waiting = helpers.filter((helper) => helper.state === "waiting").length
  const now = [`${working} working`, waiting ? `${waiting} waiting` : ""].filter(Boolean).join(", ")
  return collapsed ? now : `${now}, ${helpers.length} in all`
}

// A retired name can reappear in history, or even resume alongside its replacement.
// Leave a sole running helper's name plain. Qualify the others for display only.
export function distinguish(rows) {
  const groups = Map.groupBy(rows, (row) => row.who.character)
  for (const group of groups.values()) {
    if (group.length < 2) continue
    const running = group.filter((row) => row.status === "running")
    let width = 4
    const ids = new Set(group.map(({ session }) => session.id))
    while (new Set([...ids].map((id) => id.slice(-width))).size < ids.size) width++
    for (const row of group) {
      if (running.length === 1 && row === running[0]) continue
      const ref = ` · ${row.session.id.slice(-width)}`
      const { character, short, name } = row.who
      row.who = { ...row.who, character: character + ref, short: short + ref, name: name + ref }
    }
  }
  return rows
}

const last = (group) => Math.max(...group.helpers.map((helper) => (active(helper) ? Infinity : helper.ended ?? 0)))
const rank = (group) => (group.helpers.some((helper) => helper.state === "working") ? 0 : group.helpers.some(active) ? 1 : group.shown.length ? 2 : 3)

function groupsOf(helpers, by, jobName) {
  const groups = new Map()
  for (const helper of helpers) {
    const { key, title } = by === "job" ? { key: `job:${helper.job}`, title: jobName(helper.job) } : (helper.task ?? { key: "", title: OTHER })
    if (!groups.has(key)) groups.set(key, { key, title, helpers: [] })
    groups.get(key).helpers.push(helper)
  }
  return [...groups.values()]
}

// The lines, top to bottom, each { kind, ... }:
//   task    { title, words, short, key, open }  a task's heading; all but the first and `key` only when all of its helpers are over
//   helper  { helper }                     one session, including in expanded history
//   more    { words, key, open }           the ones of a task at work that are over, on one line
//   over    { words, open }                everything that is over, on one line
// `open`: the keys the person opened ("over" for that last line). `room`: how many lines the crew may take before Work I
// started and Company lose theirs: the finished tasks' headings go first. Who works, waits or just ended is never cut.
export function crewLines(helpers, { now = Date.now(), by = "task", open = new Set(), room = Infinity, jobName = (job) => job } = {}) {
  const groups = groupsOf(helpers, by, jobName)
  for (const group of groups) {
    group.shown = group.helpers.filter((helper) => !folded(helper, now))
    group.over = group.helpers.filter((helper) => folded(helper, now))
  }
  groups.sort((a, b) => rank(a) - rank(b) || (a.title === OTHER) - (b.title === OTHER) || last(b) - last(a))
  const plain = groups.length === 1 && groups[0].title === OTHER
  const height = (line) => (line.kind === "helper" ? 1 + Boolean(active(line.helper) && line.helper.topic) + Boolean(line.helper.stuck) : 1)
  const history = (group) => group.over.map((helper) => ({ kind: "helper", helper }))
  const lines = []
  for (const group of groups.filter((entry) => entry.shown.length)) {
    if (!plain) lines.push({ kind: "task", key: group.key, title: group.title })
    for (const helper of [...group.shown].sort((a, b) => active(b) - active(a))) lines.push({ kind: "helper", helper })
    if (!group.over.length) continue
    const isOpen = open.has(group.key)
    lines.push({ kind: "more", key: group.key, words: counted(group.over), open: isOpen })
    if (isOpen) lines.push(...history(group))
  }
  const past = groups.filter((group) => !group.shown.length)
  if (!past.length) return lines
  const heading = (group) => [{ kind: "task", key: group.key, title: group.title, words: counted(group.over), short: countedShort(group.over), open: open.has(group.key) }, ...(open.has(group.key) ? history(group) : [])]
  const all = plain ? history(past[0]) : past.flatMap(heading)
  const taken = lines.reduce((sum, line) => sum + height(line), 0)
  // Every finished task on a line of its own while there is room; else one line for all of them, which opens.
  if (!plain && past.length <= KEPT && taken + all.length <= room) return [...lines, ...all]
  lines.push({ kind: "over", key: "over", words: counted(past.flatMap((group) => group.over)), open: open.has("over") })
  return open.has("over") ? [...lines, ...all] : lines
}
// Finished tasks with a heading of their own at most; more of them are one line.
export const KEPT = 4

const cut = (text, width) => {
  if (text.length <= width) return text
  const words = text.slice(0, width).split(" ")
  if (words.length > 1) words.pop()
  return `${words.join(" ").replace(/[\s.,;:!?–—-]+$/, "")}…`
}

// A request as a task's heading: its first sentence that says something, in whole words, without codes and addresses.
const CODES = /`[^`]*`|\bhttps?:\/\/\S+|\b(?:ses|pg|mon|req|bld|msg|run)_(?=[\w-]*\d)[\w-]+|\b[a-z]+:[a-z]+\/\S+|\b[A-Z][A-Z0-9]{1,11}-\d+\b|\bt\d+\b|(?:^|\s)[~./][\w./-]+/g
const HELLO = /^(?:hi|hey|hello|ok(?:ay)?|yes|no|thanks?(?: you)?|please|great|good|now|so|and|also|then)\b[\s,.!:;–—-]*/i
export function headingOf(text, width = 30) {
  for (const sentence of String(text ?? "").replace(CODES, " ").split(/\n+|(?<=[.!?])\s+/)) {
    let words = sentence.replace(/^(?:[\s#>*•-]+|\d+[.)]\s+)+/, "").replace(/\s+/g, " ").trim()
    while (HELLO.test(words)) words = words.replace(HELLO, "")
    if (words.split(" ").length < 2) continue
    return cut(words[0].toUpperCase() + words.slice(1).replace(/[\s.,;:!?]+$/, "").replace(/,? (?:please|thanks|thank you)$/i, ""), width)
  }
  return null
}

// The task of a helper: the Lead's words in the order, else the task it took from the Lead's list, else the request it
// started from: the last message to the Lead before it that ghost didn't write.
//   claims: Map helper id -> the title of the task it took; requests: [{ id, at, text }], oldest first
export function taskOf({ id, created, task }, { claims = new Map(), requests = [] } = {}) {
  const said = task ?? claims.get(id)
  if (said) {
    const title = headingOf(said) ?? cut(String(said).trim(), 30)
    return { key: title.toLowerCase(), title }
  }
  const from = requests.findLast((request) => request.at <= created)
  const title = from ? headingOf(from.text) : null
  return title ? { key: `request:${from.id}`, title } : null
}

// Which helper took which task last, from the goal's record (packages/tasks).
export const claimsIn = (events) => new Map(events.flatMap(({ type, data }) => (type === "task.claimed" && data?.session && data.title ? [[data.session, data.title]] : [])))
