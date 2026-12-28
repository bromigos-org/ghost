// What a tool call does, in words for the person: "reads run records", "looks up ACME-12", "runs npm test". A script
// (Code Mode's `execute`) is told by the calls it made, never by its own name.

// Each kind of act: now, and once it is over.
const ACTS = {
  read: ["reads", "read"], look: ["looks up", "looked up"], list: ["lists", "listed"], search: ["searches", "searched"], check: ["checks", "checked"],
  file: ["files", "filed"], change: ["changes", "changed"], write: ["writes", "wrote"], send: ["sends", "sent"], start: ["starts", "started"],
  stop: ["stops", "stopped"], remove: ["removes", "removed"], run: ["runs", "ran"], open: ["opens", "opened"], hand: ["hands out", "handed out"], use: ["uses", "used"], think: ["prepares", "prepared"],
}
// The word in a tool's name that says it. The first one that fits counts.
const WORDS = {
  get: "read", read: "read", show: "read", view: "read", fetch: "read", tail: "read", history: "read", describe: "read", load: "read",
  list: "list", search: "search", find: "search", query: "search", grep: "search", lookup: "look",
  check: "check", status: "check", verify: "check", test: "check", health: "check",
  create: "file", file: "file", propose: "file", add: "file", open: "file", report: "file",
  update: "change", edit: "change", set: "change", move: "change", label: "change", assign: "change", close: "change", accept: "change", promote: "change", rename: "change",
  write: "write", save: "write", note: "write", comment: "write", publish: "write", draft: "write", answer: "write",
  send: "send", post: "send", tell: "send", reply: "send", message: "send", start: "start", dispatch: "start", trigger: "start", stop: "stop", cancel: "stop", delete: "remove", remove: "remove", run: "run",
}
// "run_records" is about the records of runs: before one of these, such a word is no act.
const KEPT = new Set(["record", "records", "log", "logs", "history", "details", "result", "results", "report", "reports", "status", "summary"])
const NOISE = new Set(["the", "a", "an", "of", "by", "for", "to", "in", "tool", "tools", "mcp", "api", "v1", "v2", "all"])
const ID = /\b(?:ses|pg|mon|req|bld|msg|run|prt|call)_[\w-]+|\b[0-9a-f]{7,64}\b/gi
const TICKET = /\b[A-Z][A-Z0-9]{1,11}-\d+\b/
const READS = new Set(["read", "look", "list", "search", "check"])
const many = (what, count) => (count === 1 ? what.replace(/([^su])s$/, "$1") : !what || /(?:s|list|data|history|status)$/.test(what) ? what : `${what}s`)
// "reads 3 run records", but "searches the web · 3".
const FIXED = /^(?:the|for|its|in|a) /
const plain = (value) => String(value ?? "").replace(/\s+/g, " ").trim()
const shown = (value) => plain(plain(value).replace(ID, ""))
const base = (file) => plain(file).split("/").filter(Boolean).at(-1) ?? ""
const isObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value)

// { act, what, detail }: `what` is what several of the same share ("run records"), `detail` this one's own.
const act = (key, what, detail = "") => ({ act: key, what, detail: shown(detail) })

// ghost's and OpenCode's own tools.
const OWN = {
  read: (i) => act("read", "files", base(i.filePath ?? i.file_path ?? i.path)),
  glob: (i) => act("search", "for files", i.pattern),
  grep: (i) => act("search", "the files", i.pattern ? `for “${plain(i.pattern)}”` : ""),
  list: (i) => act("list", "files", base(i.path)),
  edit: (i) => act("change", "files", base(i.filePath ?? i.file_path ?? i.path)),
  write: (i) => act("write", "files", base(i.filePath ?? i.file_path ?? i.path)),
  patch: () => act("change", "files"),
  webfetch: (i) => act("open", "web pages", plain(i.url).replace(/^https?:\/\/(www\.)?/, "").split(/[/?#]/)[0]),
  websearch: (i) => act("search", "the web", i.query ? `for “${plain(i.query)}”` : ""),
  // A command that starts by changing to the job's own folder says only what it runs there.
  shell: (i) => act("run", "commands", plain(i.command).replace(/^cd \S+ && /, "") || plain(i.description)),
  tasks: (i) => (i.action === "add" ? act("write", "the task list") : i.action === "claim" ? act("start", "its task") : i.action === "done" ? act("write", "its task as done") : act("read", "the task list")),
  delegate: (i) => act("hand", "jobs", i.topic),
  continue_job: () => act("send", "jobs", "a job on"),
  ticket: (i) => act("file", "tickets", i.title ? `“${plain(i.title)}”` : ""),
  monitor: (i) => (i.action === "stop" ? act("stop", "monitors") : i.action === "list" ? act("read", "its monitors") : act("start", "monitors", i.description)),
  message_session: () => act("send", "messages"),
  todowrite: () => act("write", "its steps"),
  skill: (i) => act("read", "instructions", i.name),
  question: () => act("send", "a question"),
}
OWN.bash = OWN.shell
OWN.apply_patch = OWN.patch
OWN.multiedit = OWN.edit

// A company's or another server's tool, by its name: "acme.session_records" with a ticket's number -> "looks up ACME-12".
function named(name, input) {
  const parts = name.split(/[.:/]|__/).filter(Boolean)
  const words = (parts.at(-1) ?? name).replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().split(/[\s_-]+/).filter((word) => word && !NOISE.has(word))
  const kept = words.findIndex((word) => KEPT.has(word))
  const at = words.findIndex((word, i) => Object.hasOwn(WORDS, word) && !(kept >= i && !READS.has(WORDS[word])))
  const key = at >= 0 ? WORDS[words[at]] : kept >= 0 ? "read" : null
  const what = words.filter((_, i) => i !== at).join(" ") || (parts.length > 1 ? `in ${parts.at(-2)}` : "")
  const strings = Object.values(input).filter((value) => typeof value === "string")
  const ticket = strings.map((value) => TICKET.exec(value)?.[0]).find(Boolean)
  if (ticket && (!key || ["read", "look", "search", "list"].includes(key))) return act("look", what || "tickets", ticket)
  const asked = input.query ?? input.text ?? input.q ?? input.search
  if (key === "search") return act("search", what, typeof asked === "string" && asked.trim() ? `for “${shown(asked)}”` : "")
  const title = typeof input.title === "string" ? `“${shown(input.title)}”` : ""
  return key ? act(key, what, title) : act("use", words.join(" ") || name, title)
}

// A call that only carries another ({ tool: "runs_list", args: {...} }) is that one.
function inner(name, input) {
  const other = [input.tool, input.name].find((value) => typeof value === "string" && /^[\w.:/-]+$/.test(value))
  const args = [input.arguments, input.args, input.input, input.params].find(isObject)
  return other && (args || /(^|[._])(act|call|run|use|invoke)$/.test(name)) ? { name: other, input: args ?? {} } : null
}

export function doingOf(name, input) {
  const given = isObject(input) ? input : {}
  const tool = String(name ?? "")
  if (Object.hasOwn(OWN, tool)) return OWN[tool](given)
  const carried = inner(tool, given)
  return carried ? doingOf(carried.name, carried.input) : named(tool, given)
}

// The calls of a tool part: itself, or what a script called: [{ tool, input, status }].
export function callsOf(part) {
  const state = part?.state ?? {}
  if (part?.name !== "execute") return [{ tool: part?.name, input: isObject(state.input) ? state.input : {}, status: state.status }]
  const calls = Array.isArray(state.metadata?.toolCalls) ? state.metadata.toolCalls.filter((call) => typeof call?.tool === "string") : []
  return calls.length ? calls.map(({ tool, input, status }) => ({ tool, input, status })) : [{ tool: null, status: state.status }]
}

const running = (status) => status === "running" || status === "streaming" || status === "pending"

// The steps as lines, the same ones in a row counted together: [{ text, count, state }], newest last.
//   steps: [{ tool, input, status } | { said }]
export function stepLines(steps, { titleOf = () => null } = {}) {
  const lines = []
  for (const step of steps) {
    if (step.said) {
      lines.push({ said: step.said })
      continue
    }
    const found = step.tool ? doingOf(step.tool, step.input) : act(running(step.status) ? "think" : "run", running(step.status) ? "its next step" : "a script")
    const state = running(step.status) ? "running" : step.status === "error" ? "error" : "completed"
    const key = `${found.act} ${found.what}`
    const before = lines.at(-1)
    // One that failed stands alone: what failed must be seen.
    if (before?.key === key && state !== "error" && before.state !== "error") Object.assign(before, { count: before.count + 1, state, detail: found.detail || before.detail })
    else lines.push({ key, act: found.act, what: found.what, detail: found.detail, count: 1, state })
  }
  return lines.map((line) => (line.said ? line : { ...line, text: sayStep(line, titleOf) }))
}

function sayStep({ act: key, what, detail, count }, titleOf) {
  const [now] = ACTS[key]
  // One alone says which: "reads server.js". Several say how many, and which files the newest was.
  if (count > 1) return FIXED.test(what) ? `${now} ${what} · ${count}` : `${now} ${count} ${many(what, count) || "times"}`
  const ticket = TICKET.exec(detail)?.[0]
  const title = ticket === detail ? titleOf(ticket) : null
  if (title) return `${now} “${title}”`
  if (detail) return /^for /.test(detail) ? `${now} ${what} ${detail}`.replace(/\s+/g, " ") : `${now} ${detail}`
  return `${now} ${what}`.trim()
}

// What a stretch of work did, once it is over: "filed 5 tickets, read 12 run records, ran 1 command". The three that say most,
// what changed something first; null where nothing of it is over.
export function didOf(calls, { most = 3 } = {}) {
  const counts = new Map()
  let failed = 0
  for (const { tool, input, status } of calls) {
    if (!tool || running(status)) continue
    if (status === "error") {
      failed++
      continue
    }
    const { act: key, what } = doingOf(tool, input)
    counts.set(`${key} ${what}`, { key, what, count: (counts.get(`${key} ${what}`)?.count ?? 0) + 1 })
  }
  const order = ["file", "send", "change", "write", "start", "stop", "remove", "hand", "run", "check"]
  const weight = ({ key }) => (order.includes(key) ? order.indexOf(key) : order.length)
  const said = [...counts.values()].sort((a, b) => weight(a) - weight(b) || b.count - a.count)
  const words = said.slice(0, most).map(({ key, what, count }) => (FIXED.test(what) || !what ? `${ACTS[key][1]} ${what}`.trim() + (count > 1 ? ` ${count} times` : "") : `${ACTS[key][1]} ${count} ${many(what, count)}`))
  const rest = said.slice(most).reduce((sum, one) => sum + one.count, 0)
  if (rest) words.push(`${rest} more`)
  if (failed) words.push(`${failed} failed`)
  if (!words.length) return null
  const text = words.join(", ")
  return text[0].toUpperCase() + text.slice(1)
}

// OpenCode's own line for a run of tool calls and thoughts ("1 command, 1 read, 73 tools"), which is how the screen's line is
// known again: its count, and the calls it stands for. One entry for each such run in the session, oldest first.
//   messages: the session's, as OpenCode keeps them; a run ends at a text, a question, or a message of another kind.
export function activityRuns(messages) {
  const runs = []
  let run = null
  const end = () => {
    if (run && (run.calls.length || run.thoughts)) runs.push(run)
    run = null
  }
  for (const message of messages) {
    if (message.type === "idle") continue
    const paths = message.type === "synthetic" ? message.metadata?.instruction?.paths : null
    if (Array.isArray(paths) && paths.length) {
      run ??= { calls: [], thoughts: 0, files: new Set(), counts: {} }
      for (const file of paths) run.files.add(file)
      continue
    }
    if (message.type !== "assistant") {
      end()
      continue
    }
    for (const part of message.content ?? []) {
      if (part.type === "text" ? part.text?.trim() : part.type === "tool" && String(part.name).toLowerCase() === "question") {
        end()
        continue
      }
      if (part.type !== "tool" && part.type !== "reasoning") continue
      run ??= { calls: [], thoughts: 0, files: new Set(), counts: {} }
      const add = (kind) => (run.counts[kind] = (run.counts[kind] ?? 0) + 1)
      if (part.type === "reasoning") {
        if (part.text?.trim() && (part.time?.completed !== undefined || message.time?.completed !== undefined)) add("thought"), run.thoughts++
        continue
      }
      const calls = callsOf(part)
      run.calls.push(...calls)
      const nested = part.name === "execute" ? (part.state?.metadata?.toolCalls ?? []).filter((call) => call.status !== "running") : []
      if (part.name === "execute" && nested.length) for (const call of nested) add(/^(?:.*\.)?read$/i.test(call.tool ?? "") ? "read" : "tool")
      else if (!running(part.state?.status)) add({ shell: "command", bash: "command", read: "read", edit: "edit", write: "edit", patch: "edit", apply_patch: "edit" }[part.name] ?? "tool")
    }
    if (message.finish && message.finish !== "tool-calls") end()
  }
  end()
  return runs.map(({ calls, counts, files }) => ({
    calls,
    label: ["command", "edit", "thought", "read", "tool", "instruction"].flatMap((kind) => {
      const count = kind === "instruction" ? files.size : (counts[kind] ?? 0)
      return count ? [`${count} ${kind}${count === 1 ? "" : "s"}`] : []
    }).join(", "),
  }))
}
