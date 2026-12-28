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
const many = (what, count) => (count === 1 || !what || /(?:s|list|data|history|status)$/.test(what) ? what : `${what}s`)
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
