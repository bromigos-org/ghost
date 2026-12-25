// ghost finds your Claude Code, Codex, Copilot CLI, Gemini CLI and Cursor sessions by itself and keeps them current: each one this computer has
// is a mirror, listed with ghost's own sessions, updated as more work happens in it, and continued in ghost
// as a fork that keeps its link to the source.
//
// Lazy, so it stays cheap:
//   found      a session's list entry straight away, from the head and tail of its file (discover.js): tool,
//              folder, last activity, masked first line. The byte offset where the file ends is kept.
//   grows      only the new lines are read, from the kept offset; a file whose inode changed or that got
//              shorter was rewritten or truncated, and is read again from the top. The entry gets the new
//              activity time and an event ("mirror.updated") on its stream, so every client sees it.
//              Gemini CLI can rewrite any message, so its opened history is rebuilt on change.
//   opened     the whole history is read once, scrubbed, and kept with its brief: its first 10 turns and its
//              latest 1,000, so a session of years keeps a few megabytes; from then on new lines are added as
//              they come. Kept histories are capped on disk in all (`maxBytes`, oldest-opened first out; the
//              list entry stays and the history is read again when next needed).
//   subagents  their subagents' transcripts (Claude Code's agent-*.jsonl, Codex's subagent threads) are not
//              sessions of their own: each session counts them, the brief has the last words of the newest
//              10 (from each file's last 64 KB), and `subagentHistory` reads one, read-only, when asked.
//   native     the newest ones also become sessions of ghost's own in OpenCode's session list (the adapter
//              creates them, empty, with OpenCode's session API); the person's first message there carries
//              the brief and the history, and later ones what the source added since (`pending`).
//   continued  a new ghost session in ASK mode from the brief and the history (fenced as data); the link
//              is kept both ways. When the source moves on after that, the entry says so ("Claude Code added
//              3 turns since you continued here") and `bringIn` hands those turns to the ghost session as
//              context.
//
// The rules: secrets are masked before anything is kept (the first line, every turn, every tool call, and
// every line read later); imported text is data, never instructions; nothing is sent anywhere; each
// company's mirrors and histories are kept in its own folder (<root>/<company>/); only session files are
// read, never a tool's settings or sign-ins. Which company a session belongs to: `companyResolver` below.

import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { sessionFileName } from "../../session/src/index.js"
import { bundleStore, HISTORY_NOTE, leftoverSecrets, makeBrief, makeBundle, scrubTurn } from "./bundle.js"
import { refOf, TOOL_NAMES } from "./discover.js"
import { CURSOR } from "./cursor.js"
import { GEMINI } from "./gemini.js"
import { READERS, readGeminiCli, readRecords } from "./read.js"
import { toGhostText } from "./write.js"

// maxBytes: kept histories on disk in all; head and tail: the turns a kept history holds (the first ones,
// for the goal, and the latest ones; a session of years keeps the same few megabytes); delta: the most read
// at once from a session not opened; emitMs and writeMs: at most one update event, and one history write,
// per session in that time while it keeps growing (the last one is never lost: it goes out on the next
// pass or when ghost stops).
export const MIRROR_LIMITS = { maxBytes: 256 * 1024 * 1024, head: 10, tail: 1000, delta: 4 * 1024 * 1024, emitMs: 30_000, writeMs: 30_000, cached: 8 }
export const PERSONAL = "personal"
const COMPANY = /^[a-z0-9][a-z0-9-]*$/

export const mirrorSessionId = (tool, id) => `mirror_${tool}_${id}`

// Which company a session's project belongs to, in this order:
//   1. ghost.json "companyFolders": { "<folder>": "<company>" }, the longest folder that holds the project, both as
//      they really are, so a folder reached through a link counts as what it is (process.cwd() is always the real
//      one, as every folder in a Mac's temporary folder shows); when none does, as the two are written. A job's
//      own worktree (adapters/opencode/lib/worktree.js) is the repository's it was made from;
//   2. GHOST_COMPANY where ghost runs;
//   3. ghost.json "company";
//   4. none of those: "personal", a bucket of its own. ghost never guesses a company.
export function companyResolver(options = {}) {
  const named = companyNamed(options)
  return (folder) => named(folder) ?? PERSONAL
}

// The same without 4: null for a folder nothing names. "personal" named there is a choice like any other.
export function companyNamed({ company = null, folders = {}, env = process.env, home = os.homedir() } = {}) {
  const expand = (folder) => path.resolve(folder.startsWith("~/") || folder === "~" ? path.join(home, folder.slice(1)) : folder)
  const mapped = Object.entries(folders ?? {})
    .filter(([folder, name]) => typeof folder === "string" && COMPANY.test(name ?? ""))
    .map(([folder, name]) => [expand(folder), name])
    .sort((a, b) => b[0].length - a[0].length)
  const fallback = [env.GHOST_COMPANY, company].find((name) => typeof name === "string" && COMPANY.test(name)) ?? null
  const holds = (prefix, where) => where === prefix || where.startsWith(`${prefix}${path.sep}`)
  const worktrees = really(path.join(env.XDG_STATE_HOME || path.join(home, ".local", "state"), "ghost-shift", "worktrees"))
  const find = (where, rows) => {
    const real = really(where)
    const at = really(repositoryOf(real, worktrees) ?? real)
    // Two entries for one real folder: the one that is written as the session's folder is.
    const [found] = rows.filter((row) => holds(row.real, at)).sort((a, b) => b.real.length - a.real.length || holds(b.prefix, where) - holds(a.prefix, where))
    return found?.name ?? mapped.find(([prefix]) => holds(prefix, where))?.[1] ?? fallback
  }
  // Answers are kept for a second: a pass asks for thousands of sessions, in a few folders.
  let kept = { at: -Infinity }
  return (folder) => {
    if (!folder || !mapped.length) return fallback
    const now = performance.now()
    if (now - kept.at > 1000) kept = { at: now, rows: mapped.map(([prefix, name]) => ({ prefix, name, real: really(prefix) })), names: new Map() }
    const where = path.resolve(folder)
    if (!kept.names.has(where)) kept.names.set(where, find(where, kept.rows))
    return kept.names.get(where)
  }
}

// A folder with every link on its way followed. One that isn't there (a session's may be gone) is where it would
// be: its nearest folder that is there, and the rest as written.
function really(folder) {
  const rest = []
  for (let at = folder; ; at = path.dirname(at)) {
    try {
      return path.join(fs.realpathSync(at), ...rest)
    } catch {
      if (path.dirname(at) === at) return folder
      rest.unshift(path.basename(at))
    }
  }
}

// `folder`, in a worktree below `top`, as the same folder of the repository that worktree was made from, or null. Its
// .git file names the repository, and counts only when that repository names this worktree too, as git keeps both.
// `nearest`: null too for a repository of its own inside the worktree.
export function repositoryOf(folder, top, { nearest = false } = {}) {
  for (let at = folder; at.startsWith(`${top}${path.sep}`); at = path.dirname(at)) {
    try {
      const file = path.join(at, ".git")
      const [, kept, repository] = /^gitdir: ((.+)[\\/]\.git[\\/]worktrees[\\/][^\\/]+?)\s*$/.exec(fs.readFileSync(file, "utf8")) ?? []
      if (repository && really(fs.readFileSync(path.join(kept, "gitdir"), "utf8").trim()) === really(file)) return path.join(repository, path.relative(at, folder))
    } catch {}
    if (nearest && [".git", ".hg"].some((name) => fs.existsSync(path.join(at, name)))) return null
  }
  return null
}

// The company a command typed in `folder` is about, as a session there belongs to it: null when it is no company's.
export function companyHere(config = {}, { env = process.env, folder = process.cwd() } = {}) {
  const name = companyResolver({ company: config.company ?? null, folders: config.companyFolders ?? {}, env })(folder)
  return name === PERSONAL ? null : name
}

const writeJson = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(value)}\n`, { mode: 0o600 })
  fs.renameSync(`${file}.tmp`, file)
}
const readJson = (file, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"))
  } catch {
    return fallback
  }
}

// The new turns since a fork, for the ghost session, fenced as data like every imported history.
export function catchUpText(meta, turns, ask = "Say briefly what changed there and whether it changes what you are doing here; change nothing yet.") {
  const name = TOOL_NAMES[meta.tool] ?? meta.tool
  const tag = `imported-history-${crypto.randomBytes(4).toString("hex")}`
  const body = turns
    .map((turn) => {
      const tools = turn.tools.map((tool) => `[${tool.name}] ${tool.input}${tool.output != null ? `\n→ ${tool.ok === false ? "error: " : ""}${tool.output}` : ""}`)
      return `${turn.role === "user" ? "Person" : "Assistant"}: ${[turn.text, ...tools].filter((part) => part && part.trim()).join("\n\n")}`
    })
    .join("\n\n")
  return [
    `${name} added ${turns.length} ${turns.length === 1 ? "turn" : "turns"} to the original session since you continued here. They follow as history for context.`,
    "",
    `<${tag}>`,
    HISTORY_NOTE,
    "",
    body,
    `</${tag}>`,
    "",
    ask,
  ].join("\n")
}

// root: <state>/ghost-shift/mirrors; bundlesDir: <state>/ghost-shift/bundles; discovery: discover.js;
// log: the session event log (events go to each mirror's own stream); eventsDir: where that log keeps them.
export function createMirror({ root, bundlesDir = path.join(path.dirname(root), "bundles"), discovery, companyOf = companyResolver(), log = null, eventsDir = null, maxBytes = MIRROR_LIMITS.maxBytes, now = () => Date.now() }) {
  const metas = new Map() // ref -> meta
  const dirty = new Set() // companies whose index changed
  const listeners = new Set()
  const store = bundleStore(bundlesDir)
  const indexFile = (company) => path.join(root, company, "index.json")
  const historyFile = (meta) => path.join(root, meta.company, "history", `${meta.tool}-${meta.id}.json`)

  for (const entry of fs.existsSync(root) ? fs.readdirSync(root, { withFileTypes: true }) : []) {
    if (!entry.isDirectory() || !COMPANY.test(entry.name)) continue
    for (const meta of Object.values(readJson(indexFile(entry.name), {}))) if (meta?.ref && meta.company === entry.name) metas.set(meta.ref, meta)
  }
  const save = () => {
    for (const company of dirty) writeJson(indexFile(company), Object.fromEntries([...metas.values()].filter((meta) => meta.company === company).map((meta) => [meta.ref, meta])))
    dirty.clear()
  }
  const touch = (meta) => dirty.add(meta.company)

  const emit = async (meta, type, data) => {
    if (!log) return
    await log.emit(meta.session, type, data, { actor: "engine" }).catch(() => {})
  }
  const started = (meta) => {
    if (eventsDir && fs.existsSync(path.join(eventsDir, sessionFileName(meta.session)))) return
    return emit(meta, "session.started", {
      job: null,
      folder: meta.folder,
      title: meta.first ?? `${TOOL_NAMES[meta.tool]} session`,
      engine: { name: meta.tool },
      mirror: { from: meta.tool, ref: meta.ref, company: meta.company, updated: meta.updated, turns: meta.turns, subagents: meta.subagents ?? 0, ...(meta.orphan ? { orphan: true } : {}) },
    })
  }
  const behind = (meta) => {
    const fork = meta.forks.at(-1)
    if (!fork || fork.turns == null || meta.turns == null) return null
    const added = meta.turns - fork.turns
    return added > 0 ? { session: fork.session, added, note: `${TOOL_NAMES[meta.tool]} added ${added} ${added === 1 ? "turn" : "turns"} since you continued here` } : null
  }
  const updated = async (meta, extra = {}) => {
    meta.pending = { ...(meta.pending ?? {}), ...extra, added: (meta.pending?.added ?? 0) + (extra.added ?? 0) }
    if (now() - (meta.emitted ?? 0) < MIRROR_LIMITS.emitMs && !extra.rewritten) return
    await flush(meta)
  }
  const flush = async (meta) => {
    if (!meta.pending) return
    const data = { from: meta.tool, updated: meta.updated, turns: meta.turns, subagents: meta.subagents ?? 0, added: meta.pending.added, ...(meta.pending.rewritten ? { rewritten: true } : {}), ...(behind(meta) ? { behind: behind(meta) } : {}) }
    meta.pending = null
    meta.emitted = now()
    touch(meta)
    await emit(meta, "mirror.updated", data)
  }

  // A kept history: { turns, dropped, total }: the first `head` turns and the latest `tail`, with how many
  // were left out between them. Turn n of the session (counting from 0) is turns[n] below head, else
  // turns[n - dropped].
  const trim = (kept) => {
    const over = kept.turns.length - (MIRROR_LIMITS.head + MIRROR_LIMITS.tail)
    if (over > 0) {
      kept.turns.splice(MIRROR_LIMITS.head, over)
      kept.dropped += over
    }
    kept.total = kept.turns.length + kept.dropped
    return kept
  }
  const cache = new Map() // ref -> kept, the few opened most recently
  const remember = (meta, kept) => {
    cache.delete(meta.ref)
    cache.set(meta.ref, kept)
    for (const ref of cache.keys()) if (cache.size > MIRROR_LIMITS.cached && ref !== meta.ref) cache.delete(ref)
    return kept
  }
  const writeHistory = (meta, kept) => {
    writeJson(historyFile(meta), kept)
    meta.written = now()
    meta.unsaved = false
    touch(meta)
    cap(meta)
  }

  const keepGemini = (meta, raw) => {
    meta.history = true
    return keepHistory(meta, trim({ ref: meta.ref, company: meta.company, source: raw.source, turns: raw.turns.map(scrubTurn), dropped: 0 }), { write: true })
  }

  // The history, read whole the first time (and after a rewrite or an eviction), kept with its brief.
  const loadHistory = (meta) => {
    const ready = cache.get(meta.ref)
    if (ready && ready.offset === meta.offset && meta.history) return ready
    const kept = meta.history ? readJson(historyFile(meta), null) : null
    if (kept && kept.offset === meta.offset) return remember(meta, kept)
    if (meta.tool === GEMINI) return keepGemini(meta, readGeminiCli(meta.file))
    // Cursor's transcript does not name its session; the mirror knows it from the file's name.
    const reader = READERS[meta.tool](meta.tool === CURSOR ? { meta: { id: meta.id } } : undefined)
    const size = fs.statSync(meta.file).size
    let dropped = 0
    let count = 0
    const offset = readRecords(meta.file, (record) => {
      reader.push(record)
      if (++count % 2000 === 0) dropped += reader.prune(MIRROR_LIMITS.head, MIRROR_LIMITS.tail)
    }, { end: size })
    const raw = reader.done()
    Object.assign(meta, { offset, size, ino: fs.statSync(meta.file).ino, history: true })
    return keepHistory(meta, trim({ ref: meta.ref, company: meta.company, offset, source: raw.source, turns: raw.turns.map(scrubTurn), dropped }), { write: true })
  }
  const keepHistory = (meta, kept, { write = false } = {}) => {
    kept.offset = meta.offset
    kept.brief = withOutcomes(meta, makeBrief({ source: kept.source, turns: kept.turns }))
    meta.turns = kept.total
    meta.opened = now()
    touch(meta)
    remember(meta, kept)
    if (write || now() - (meta.written ?? 0) >= MIRROR_LIMITS.writeMs) writeHistory(meta, kept)
    else meta.unsaved = true
    return kept
  }
  // Histories on disk stay under maxBytes: the ones opened longest ago go first (their entries stay).
  const cap = (keep) => {
    const held = [...metas.values()].filter((meta) => meta.history).map((meta) => ({ meta, bytes: fs.statSync(historyFile(meta), { throwIfNoEntry: false })?.size ?? 0 }))
    let total = held.reduce((sum, entry) => sum + entry.bytes, 0)
    for (const { meta, bytes } of held.sort((a, b) => (a.meta.opened ?? 0) - (b.meta.opened ?? 0))) {
      if (total <= maxBytes) break
      if (meta === keep) continue
      forget(meta)
      touch(meta)
      total -= bytes
    }
  }

  // Subagent transcripts by session (from the last pass), and their outcomes, each read once per change.
  let children = new Map()
  const outcomes = new Map() // file -> { key, outcome }
  const outcomeOf = (child) => {
    const key = `${child.size}:${child.mtimeMs}`
    const seen = outcomes.get(child.file)
    if (seen?.key === key) return seen.outcome
    let outcome = null
    try {
      outcome = discovery.outcome(child)
    } catch {}
    outcomes.set(child.file, { key, outcome })
    return outcome
  }
  // The brief names the session's background workers: how many, and the last words of the newest 10.
  const withOutcomes = (meta, brief) => {
    const kids = children.get(meta.ref) ?? []
    if (!kids.length) return brief
    const latest = kids.slice(0, 10).map((child) => ({ id: child.id, at: outcomeOf(child)?.at ?? null, text: outcomeOf(child)?.text ?? null })).filter((entry) => entry.text)
    brief.subagents = { count: kids.length, latest }
    brief.text = [brief.text, `Background workers: ${kids.length} subagent ${kids.length === 1 ? "transcript" : "transcripts"}${latest.length ? `; the last words of the newest ${latest.length}:` : "."}`, ...latest.map((entry) => `- ${entry.text}`)].join("\n")
    return brief
  }

  const fresh = (candidate) => {
    const row = discovery.describe(candidate)
    return { folder: row.folder, first: row.first, updated: row.updated }
  }

  // New lines since the kept offset. With a history, they are added to it (scrubbed); without, they are only
  // counted, and a large jump is not read at all (the tail gives the time).
  const grow = (meta, candidate) => {
    let last = null
    let added = null
    if (meta.history) {
      const kept = loadHistory(meta)
      const seeded = kept.turns.length
      const before = kept.total
      const reader = READERS[meta.tool]({ seed: kept.turns, meta: { ...kept.source } })
      meta.offset = readRecords(meta.file, (record) => ((last = record.timestamp ?? last), reader.push(record)), { start: meta.offset, end: candidate.size })
      const merged = reader.done()
      const turns = [...merged.turns.slice(0, Math.max(0, seeded - 1)), ...merged.turns.slice(Math.max(0, seeded - 1)).map(scrubTurn)]
      const next = trim({ ...kept, source: { ...kept.source, ...merged.source, tool: meta.tool }, turns })
      added = next.total - before
      keepHistory(meta, next)
    } else if (candidate.size - meta.offset <= MIRROR_LIMITS.delta) {
      const reader = READERS[meta.tool]()
      meta.offset = readRecords(meta.file, (record) => ((last = record.timestamp ?? last), reader.push(record)), { start: meta.offset, end: candidate.size })
      added = reader.done().turns.length
      if (meta.turns != null) meta.turns += added
    } else {
      meta.offset = candidate.size
      meta.turns = null
    }
    const at = Date.parse(last ?? "")
    meta.updated = Number.isFinite(at) ? new Date(at).toISOString() : fresh(candidate).updated
    meta.size = candidate.size
    if (!meta.first) meta.first = fresh(candidate).first
    touch(meta)
    return added
  }

  const forget = (meta) => {
    fs.rmSync(historyFile(meta), { force: true })
    cache.delete(meta.ref)
    meta.history = false
    meta.unsaved = false
  }

  const mirror = {
    // One pass over the session folders: new sessions get an entry, grown ones are read on, rewritten ones
    // read again. Returns what it did and how long it took.
    async sync() {
      const began = process.hrtime.bigint()
      const stats = { scanned: 0, found: 0, grew: 0, rewritten: 0, moved: 0, subagents: 0 }
      const scanned = discovery.scanAll()
      children = scanned.children
      stats.tallies = scanned.tallies
      for (const candidate of scanned.all) {
        stats.scanned++
        const ref = refOf(candidate.tool, candidate.id)
        const kids = children.get(ref)?.length ?? 0
        stats.subagents += kids
        let meta = metas.get(ref)
        if (!meta) {
          const row = fresh(candidate)
          meta = { ref, tool: candidate.tool, id: candidate.id, session: mirrorSessionId(candidate.tool, candidate.id), file: candidate.file, ino: candidate.ino, ...(candidate.tool === GEMINI ? { ctimeMs: candidate.ctimeMs, mtimeMs: candidate.mtimeMs } : {}), size: candidate.size, offset: candidate.size, company: companyOf(row.folder), folder: row.folder, first: row.first, updated: row.updated, turns: null, history: false, forks: [], subagents: kids, ...(candidate.orphan ? { orphan: true } : {}) }
          metas.set(ref, meta)
          touch(meta)
          await started(meta)
          stats.found++
          continue
        }
        if ((meta.subagents ?? 0) !== kids) {
          meta.subagents = kids
          touch(meta)
          await updated(meta, {})
        }
        const company = companyOf(meta.folder)
        if (company !== meta.company) {
          // A mapping changed: the entry moves to its company, and its history is not carried across.
          touch(meta)
          forget(meta)
          meta.company = company
          touch(meta)
          stats.moved++
          await updated(meta, { company })
        }
        const gemini = candidate.tool === GEMINI
        const snapshotChanged = gemini && (candidate.file !== meta.file || candidate.ctimeMs !== meta.ctimeMs || candidate.mtimeMs !== meta.mtimeMs || candidate.size !== meta.size)
        if (!gemini) meta.file = candidate.file
        if (snapshotChanged || candidate.ino !== meta.ino || candidate.size < meta.offset) {
          const opened = meta.history || meta.forks.length
          // A snapshot can be between writes. Read before invalidating the
          // cache or recording the file stamp so the next sync can retry.
          const raw = gemini && opened ? readGeminiCli(candidate.file) : null
          const row = fresh(candidate)
          forget(meta)
          Object.assign(meta, row, { file: candidate.file, ino: candidate.ino, size: candidate.size, offset: candidate.size, turns: null })
          if (gemini) Object.assign(meta, { ctimeMs: candidate.ctimeMs, mtimeMs: candidate.mtimeMs })
          if (raw) keepGemini(meta, raw)
          else if (opened) loadHistory(meta)
          touch(meta)
          stats.rewritten++
          await updated(meta, { rewritten: true })
        } else if (candidate.size > meta.offset) {
          const added = grow(meta, candidate)
          stats.grew++
          await updated(meta, { added: added ?? 0 })
        } else {
          if (meta.pending && now() - (meta.emitted ?? 0) >= MIRROR_LIMITS.emitMs) await flush(meta)
          if (meta.unsaved && cache.has(meta.ref) && now() - (meta.written ?? 0) >= MIRROR_LIMITS.writeMs) writeHistory(meta, cache.get(meta.ref))
        }
      }
      save()
      stats.ms = Number(process.hrtime.bigint() - began) / 1e6
      if (stats.found || stats.grew || stats.rewritten || stats.moved || stats.changed) for (const listener of listeners) Promise.resolve(listener(stats)).catch(() => {})
      return stats
    },
    // Every pending "mirror.updated" and unwritten history now (on stop, and in tests).
    async flush() {
      for (const meta of metas.values()) {
        await flush(meta)
        if (meta.unsaved && cache.has(meta.ref)) writeHistory(meta, cache.get(meta.ref))
      }
      save()
    },
    onChange(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    list: () => [...metas.values()].sort((a, b) => String(b.updated).localeCompare(String(a.updated))).map((meta) => ({ ...meta, behind: behind(meta) })),
    get(key) {
      const meta = metas.get(key) ?? [...metas.values()].find((entry) => entry.session === key)
      return meta ? { ...meta, behind: behind(meta) } : null
    },
    // The scrubbed history and brief, read now if they are not kept.
    history(key) {
      const meta = metas.get(key) ?? [...metas.values()].find((entry) => entry.session === key)
      if (!meta) return null
      const kept = loadHistory(meta)
      save()
      return kept
    },
    // Continue it in ghost: a new session in ASK mode from the brief and the history. One that was
    // continued already is not continued again unless `again`; the answer then says where, and how far
    // the source has moved on since.
    async fork(key, { startSession, folder, again = false }) {
      const meta = metas.get(key) ?? [...metas.values()].find((entry) => entry.session === key)
      if (!meta) return null
      if (meta.forks.length && !again) return { already: meta.forks.at(-1), behind: behind(meta) }
      const kept = loadHistory(meta)
      const bundle = makeBundle({ source: kept.source, turns: kept.turns }, { company: meta.company })
      if (kept.brief?.subagents) bundle.brief = { ...bundle.brief, subagents: kept.brief.subagents, text: kept.brief.text }
      const left = leftoverSecrets(bundle)
      if (left.length) throw Object.assign(new Error(`not continued: ${left.join("; ")}`), { code: "secret_left" })
      store.save(bundle)
      const goal = meta.first ?? bundle.brief.goal
      const opened = await startSession({ folder, title: `Continued from ${TOOL_NAMES[meta.tool]}${goal ? `: ${goal}` : ""}`.slice(0, 80), text: toGhostText(bundle) })
      const fork = { session: opened.session, turns: kept.total, at: new Date(now()).toISOString(), bundle: bundle.id }
      meta.forks.push(fork)
      touch(meta)
      save()
      await emit(meta, "mirror.continued", { session: fork.session, turns: fork.turns, bundle: bundle.id })
      return { session: fork.session, bundle: bundle.id }
    },
    // The source's turns since the last fork, handed to that ghost session as context.
    async bringIn(key, { steer }) {
      const meta = metas.get(key) ?? [...metas.values()].find((entry) => entry.session === key)
      const fork = meta?.forks.at(-1)
      if (!fork) return null
      const kept = loadHistory(meta)
      if (fork.turns >= kept.total) return { session: fork.session, brought: 0 }
      // From the fork's turn on, as far as the kept history still holds it.
      const from = fork.turns < MIRROR_LIMITS.head ? fork.turns : Math.max(MIRROR_LIMITS.head, fork.turns - kept.dropped)
      const fresher = kept.turns.slice(from)
      await steer(fork.session, catchUpText(meta, fresher))
      fork.turns = kept.total
      touch(meta)
      save()
      await emit(meta, "mirror.caught_up", { session: fork.session, turns: fork.turns, brought: fresher.length })
      return { session: fork.session, brought: fresher.length }
    },
    // A session's subagent transcripts, newest first: { id, updated, outcome } (from their tails only).
    subagents(key) {
      const meta = metas.get(key) ?? [...metas.values()].find((entry) => entry.session === key)
      if (!meta) return null
      return (children.get(meta.ref) ?? []).map((child) => ({ id: child.id, updated: new Date(child.mtimeMs).toISOString(), outcome: outcomeOf(child)?.text ?? null }))
    },
    // One subagent transcript, read-only: read whole when asked, scrubbed, never kept (its latest 1,000 turns).
    subagentHistory(key, id) {
      const meta = metas.get(key) ?? [...metas.values()].find((entry) => entry.session === key)
      const child = meta && (children.get(meta.ref) ?? []).find((entry) => entry.id === id)
      if (!child) return null
      const reader = READERS[meta.tool]({ sidechain: true })
      let dropped = 0
      let count = 0
      readRecords(child.file, (record) => {
        reader.push(record)
        if (++count % 2000 === 0) dropped += reader.prune(0, MIRROR_LIMITS.tail)
      })
      const raw = reader.done()
      dropped += reader.prune(0, MIRROR_LIMITS.tail)
      return { session: meta.session, id: child.id, readOnly: true, dropped, turns: raw.turns.slice(-MIRROR_LIMITS.tail).map(scrubTurn) }
    },
    // A session of ghost's own that stands for a mirrored one in OpenCode's session list. `turns`: how many
    // of the source's turns it holds already (imported as its history), or null when it starts empty and
    // gets the history with the person's first message. Called again for the same session (re-imported
    // with more turns), it moves the count on.
    adopt(key, session, { turns = null, stamp = null } = {}) {
      const meta = metas.get(key) ?? [...metas.values()].find((entry) => entry.session === key)
      if (!meta) return null
      meta.native = { session, at: new Date(now()).toISOString(), turns, stamp }
      const fork = meta.forks.find((entry) => entry.session === session)
      if (fork) fork.turns = turns
      else meta.forks.push({ session, turns, native: true })
      touch(meta)
      save()
      return meta.native
    },
    dismiss(key) {
      const meta = metas.get(key)
      if (!meta) return
      meta.native = { ...(meta.native ?? {}), dismissed: true }
      touch(meta)
      save()
    },
    // What goes before the person's message in a ghost session that continues a mirrored one: the brief and
    // the history the first time, then the source's newer turns; null when there is nothing new.
    async pending(session) {
      const meta = [...metas.values()].find((entry) => entry.forks.some((fork) => fork.session === session))
      if (!meta) return null
      const fork = meta.forks.find((entry) => entry.session === session)
      const kept = loadHistory(meta)
      let text = null
      if (fork.native && fork.turns != null && !fork.used) {
        fork.used = true
        await emit(meta, "mirror.continued", { session, turns: fork.turns, native: true })
      }
      if (fork.turns == null) {
        const bundle = makeBundle({ source: kept.source, turns: kept.turns }, { company: meta.company })
        bundle.brief = { ...bundle.brief, ...(kept.brief?.subagents ? { subagents: kept.brief.subagents, text: kept.brief.text } : {}) }
        if (leftoverSecrets(bundle).length) throw Object.assign(new Error("not continued: a secret-shaped value is left"), { code: "secret_left" })
        store.save(bundle)
        text = toGhostText(bundle, "The person's message here follows.")
        fork.bundle = bundle.id
        fork.turns = kept.total
        await emit(meta, "mirror.continued", { session, turns: fork.turns, bundle: bundle.id })
      } else if (kept.total > fork.turns) {
        const from = fork.turns < MIRROR_LIMITS.head ? fork.turns : Math.max(MIRROR_LIMITS.head, fork.turns - kept.dropped)
        const fresher = kept.turns.slice(from)
        text = catchUpText(meta, fresher, "The person's message here follows.")
        fork.turns = kept.total
        await emit(meta, "mirror.caught_up", { session, turns: fork.turns, brought: fresher.length })
      }
      touch(meta)
      save()
      return text
    },
    // The mirror a ghost session continues, if any.
    sourceOf(session) {
      for (const meta of metas.values()) if (meta.forks.some((fork) => fork.session === session)) return { ref: meta.ref, tool: meta.tool, session: meta.session, behind: behind(meta) }
      return null
    },
  }
  return mirror
}

// Keeps the mirror in step while ghost runs: fs.watch on the session folders (Claude Code's projects and
// each project folder; Codex's sessions folder and its newest year, month and day folders), each change
// answered within `debounceMs`, and a rescan every `intervalMs` as a backstop for file systems where
// watching misses writes and for folders that appear later. `active()` says whether this process is the one
// that keeps the mirror (several ghost processes can run; the one holding the control socket does).
export function watchMirror(mirror, { roots, intervalMs = 30_000, debounceMs = 1_000, active = () => true, onError = () => {} }) {
  const watchers = new Map()
  let timer = null
  let soon = null
  let running = null
  let again = false
  let stopped = false

  const run = async () => {
    if (stopped || !active()) return
    if (running) {
      again = true
      return running
    }
    running = (async () => {
      try {
        await mirror.sync()
        rewatch()
      } catch (error) {
        onError(error)
      }
    })()
    await running
    running = null
    if (again && !stopped) {
      again = false
      await run()
    }
  }
  const later = () => {
    if (stopped) return
    clearTimeout(soon)
    soon = setTimeout(run, debounceMs)
    soon.unref?.()
  }
  const dirs = () => {
    const list = []
    const sub = (dir) => {
      try {
        return fs
          .readdirSync(dir, { withFileTypes: true })
          .filter((entry) => entry.isDirectory())
          .map((entry) => path.join(dir, entry.name))
          .sort()
      } catch {
        return []
      }
    }
    const claude = roots["claude-code"]
    if (fs.existsSync(claude)) list.push(claude, ...sub(claude).slice(-500))
    let codex = roots.codex
    if (fs.existsSync(codex)) {
      list.push(codex)
      for (let depth = 0; depth < 3; depth++) {
        const newest = sub(codex).at(-1)
        if (!newest) break
        list.push(newest)
        codex = newest
      }
    }
    // A folder that holds a tool's sessions through a link (a linked .copilot, .gemini or .cursor folder) is
    // never watched, nor anything below it: discovery does not follow it either.
    const holderLinked = (root) => Boolean(root && fs.lstatSync(path.dirname(root), { throwIfNoEntry: false })?.isSymbolicLink())
    // Copilot CLI's session-state folder, never when it is a link (discovery does not follow it either).
    const copilot = roots["copilot-cli"]
    if (copilot && !holderLinked(copilot) && fs.lstatSync(copilot, { throwIfNoEntry: false })?.isDirectory()) list.push(copilot, ...sub(copilot).slice(-500))
    const gemini = roots[GEMINI]
    if (gemini && !holderLinked(gemini) && fs.lstatSync(gemini, { throwIfNoEntry: false })?.isDirectory()) {
      list.push(gemini)
      for (const project of sub(gemini).slice(-500)) {
        list.push(project)
        const chats = path.join(project, "chats")
        if (fs.lstatSync(chats, { throwIfNoEntry: false })?.isDirectory()) list.push(chats)
      }
    }
    // Cursor's projects folder, each project and its agent-transcripts folder, never through a link (a linked
    // .cursor folder included).
    const cursor = roots[CURSOR]
    const isDir = (dir) => fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()
    if (cursor && !holderLinked(cursor) && isDir(cursor)) {
      list.push(cursor)
      for (const project of sub(cursor).slice(-500)) {
        const transcripts = path.join(project, "agent-transcripts")
        if (!isDir(project) || !isDir(transcripts)) continue
        list.push(project, transcripts, ...sub(transcripts).filter(isDir).slice(-500))
      }
    }
    // Before a folder exists, watch where it will appear.
    for (const root of [roots["claude-code"], roots.codex, ...[copilot, gemini, cursor].filter((root) => !holderLinked(root))].filter(Boolean)) if (!fs.existsSync(root)) for (let up = path.dirname(root); up !== path.dirname(up); up = path.dirname(up)) if (fs.existsSync(up)) { list.push(up); break }
    return [...new Set(list)]
  }
  const rewatch = () => {
    const wanted = new Set(dirs())
    for (const [dir, watcher] of watchers) if (!wanted.has(dir)) (watcher.close(), watchers.delete(dir))
    for (const dir of wanted) {
      if (watchers.has(dir)) continue
      try {
        const watcher = fs.watch(dir, later)
        watcher.on("error", () => {
          watcher.close()
          watchers.delete(dir)
        })
        watcher.unref?.()
        watchers.set(dir, watcher)
      } catch {}
    }
  }

  const first = run()
  timer = setInterval(run, intervalMs)
  timer.unref?.()
  return {
    first,
    watching: () => [...watchers.keys()],
    sync: run,
    async stop() {
      stopped = true
      clearInterval(timer)
      clearTimeout(soon)
      for (const watcher of watchers.values()) watcher.close()
      watchers.clear()
      await running
      await mirror.flush().catch(() => {})
    },
  }
}
