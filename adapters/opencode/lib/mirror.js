// Claude Code and Codex sessions in ghost, with no import step: ghost mirrors every one this computer has
// (packages/transfer/src/mirror.js) and keeps them current while it runs, in the TUI (`ghost`) and in
// `ghost serve` alike; the process holding the control socket does the watching. They are in the control
// socket's `sessions.list` with their own event streams.
//
// In the TUI, OpenCode's own session list (/sessions) holds the sessions OpenCode runs, so the mirrored
// ones are slash commands (ctx.command.transform, OpenCode 2.4): /continue lists the newest 20 with their
// tool, folder, last activity, first line and company, refreshed as they change. Running one continues it
// here: a new ghost session in ASK mode from its brief and history, linked to its source. Run again once
// the source has moved on, it hands the newer turns to that ghost session as context; "/continue/... new"
// starts a fresh one.

import os from "node:os"
import path from "node:path"
import { getJob } from "../../../packages/jobs/src/index.js"
import { STEER_SCHEMA } from "../../../packages/session/src/index.js"
import { companyResolver, createDiscovery, createMirror, TOOL_NAMES, watchMirror } from "../../../packages/transfer/src/index.js"
import crypto from "node:crypto"

export const TUI_LIMIT = 20

// The mirror for this process. options: the plugin's (events, company, companyFolders, mirror: { maxMb }).
export function startMirror({ options, log, env = process.env, home = os.homedir() }) {
  const state = path.dirname(options.events)
  const discovery = createDiscovery({ env, home })
  const settings = typeof options.mirror === "object" && options.mirror ? options.mirror : {}
  const mirror = createMirror({
    root: path.join(state, "mirrors"),
    bundlesDir: path.join(state, "bundles"),
    discovery,
    companyOf: companyResolver({ company: options.company ?? null, folders: options.companyFolders ?? {}, env, home }),
    log,
    eventsDir: options.events,
    ...(Number.isFinite(settings.maxMb) && settings.maxMb > 0 ? { maxBytes: settings.maxMb * 1024 * 1024 } : {}),
  })
  mirror.watch = ({ active }) =>
    watchMirror(mirror, {
      roots: discovery.roots(),
      active,
      ...(Number.isFinite(settings.intervalMs) ? { intervalMs: settings.intervalMs } : {}),
      onError: (error) => console.error(`ghost: keeping Claude Code and Codex sessions current: ${error.message}`),
    })
  return mirror
}

export const commandName = (meta) => `continue/${meta.tool === "claude-code" ? "claude" : "codex"}-${meta.id.replace(/-/g, "").slice(-8)}`

const when = (iso) => {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return "?"
  const pad = (n) => String(n).padStart(2, "0")
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}`
}

export function describeMeta(meta, { home = os.homedir() } = {}) {
  const folder = meta.folder ? (home && (meta.folder === home || meta.folder.startsWith(`${home}${path.sep}`)) ? `~${meta.folder.slice(home.length)}` : meta.folder) : "(no folder)"
  const fork = meta.forks?.at(-1)
  const mark = meta.behind ? ` · ${meta.behind.note}: run to bring them in` : fork ? ` · continued as ${fork.session}` : ""
  return `${TOOL_NAMES[meta.tool]} · ${folder} · ${when(meta.updated)} · ${meta.first ?? "(no first line)"} · ${meta.company}${mark}`
}

// The commands for one OpenCode instance (one folder). `engine` is the control engine (startSession, steer).
export function continueCommands({ mirror, engine, folder, home = os.homedir(), limit = TUI_LIMIT }) {
  const seen = new Set()
  return mirror
    .list()
    .filter((meta) => {
      const name = commandName(meta)
      if (seen.has(name) || seen.size >= limit) return false
      seen.add(name)
      return true
    })
    .map((meta) => ({
      name: commandName(meta),
      description: describeMeta(meta, { home }),
      execute: async (input) => {
        const again = String(input?.prompt?.text ?? input?.text ?? "").trim() === "new"
        const now = mirror.get(meta.ref)
        if (now.forks.length && !again) {
          if (!now.behind) throw new Error(`already continued as session ${now.forks.at(-1).session} and up to date: open it from /sessions ("/${commandName(meta)} new" starts another)`)
          await mirror.bringIn(meta.ref, { steer: (session, text) => engine.steer({ schema: STEER_SCHEMA, id: `st_${crypto.randomUUID()}`, session, kind: "message", text, from: "remote" }) })
          return
        }
        await mirror.fork(meta.ref, {
          folder: folder ?? now.folder,
          again,
          startSession: ({ folder: where, text, title }) => engine.startSession({ folder: where, job: "lead", jobName: getJob("lead").name, mode: "ask", text, title, hardDenies: "deny" }),
        })
      },
    }))
}
