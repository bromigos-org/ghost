// ghost in Herdr's list of agents (docs/herdr.md). Herdr finds the programs it knows by what runs in a pane; any other
// one says itself what it is and what it does, over Herdr's socket: `pane.report_agent` (who, and working, idle or
// blocked), `pane.report_metadata` (what the list calls it) and `pane.release_agent` (it is gone).
//
// The process in the pane reports, never the ghost that runs the session: that one may run in tmux, or serve several
// panes. Each request is a connection of its own, as Herdr's own integrations do it. Nothing here waits for Herdr or fails with it.

import { spawn } from "node:child_process"
import fs from "node:fs"
import net from "node:net"
import { fileURLToPath } from "node:url"
import { watchSession } from "./watch.js"

export { watchSession }

export const AGENT = "ghost"
export const SOURCE = "custom:ghost"
// Another terminal inside the pane keeps the variables of the pane it was first started from: they say nothing of
// where it is shown now.
const INSIDE = ["TMUX", "STY", "ZELLIJ"]
const SETTLE_MS = 250 // a permission AUTO answers at once is no reason to call the person
const ANSWER_MS = 500
const LONGEST = 80 // characters Herdr keeps of a name or a title

// The Herdr pane this process is shown in: { socket, pane, tab, workspace }, or null.
export function paneHere(env = process.env) {
  if (env.HERDR_ENV !== "1" || !env.HERDR_SOCKET_PATH || !env.HERDR_PANE_ID || INSIDE.some((name) => env[name])) return null
  return { socket: env.HERDR_SOCKET_PATH, pane: env.HERDR_PANE_ID, tab: env.HERDR_TAB_ID ?? null, workspace: env.HERDR_WORKSPACE_ID ?? null }
}

// One request. Whether Herdr took it: false for a refusal, and when there is no answer.
export function ask(socket, method, params, { timeoutMs = ANSWER_MS } = {}) {
  return new Promise((resolve) => {
    let said = ""
    const connection = net.connect(socket)
    const end = (taken) => (clearTimeout(timer), connection.destroy(), resolve(taken))
    const timer = setTimeout(() => end(false), timeoutMs)
    connection.on("connect", () => connection.write(`${JSON.stringify({ id: `${SOURCE}:${method}`, method, params })}\n`))
    connection.on("data", (chunk) => {
      said += chunk
      if (!said.includes("\n")) return
      try {
        end(!JSON.parse(said.split("\n")[0]).error)
      } catch {
        end(false)
      }
    })
    connection.on("error", () => end(false))
    connection.on("close", () => end(false))
  })
}

const plain = (text) => String(text ?? "").replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim()
const cut = (text) => ([...text].length > LONGEST ? `${[...text].slice(0, LONGEST - 1).join("").trimEnd()}…` : text)

// What the list says of a session: { state, title, helpers, asks } as watchSession gives it. `label`: the name to show
// instead of "ghost · <title>".
export function shown({ state = "idle", title = "", helpers = 0, session = null } = {}, label = null) {
  const name = plain(title)
  const crew = helpers ? `${helpers} helper${helpers === 1 ? "" : "s"}` : ""
  return {
    report: {
      agent: AGENT,
      state,
      ...(state === "blocked" ? { message: "Waits for your answer" } : crew ? { message: `${crew} working` } : {}),
      ...(session ? { agent_session_id: session } : {}),
    },
    names: {
      agent: AGENT,
      applies_to_source: SOURCE,
      display_agent: cut(label ? plain(label) : name ? `${AGENT} · ${name}` : AGENT),
      ...(name ? { title: cut(name) } : { clear_title: true }),
      ...(crew ? { state_labels: { working: `working · ${crew}` } } : { clear_state_labels: true }),
    },
  }
}

// The pane's line in the list. show(view): what it is now, sent once it has settled; release(): gone from the list,
// done when Herdr has it, or after half a second at most.
export function createPane({ at, label = null, settleMs = SETTLE_MS, now = Date.now }) {
  let last = 0
  // Herdr drops a report whose number is not above the last one from the same source, also one of an earlier ghost in this pane.
  const seq = () => (last = Math.max(last + 1, now() * 1000))
  const send = (method, params) => ask(at.socket, method, { pane_id: at.pane, source: SOURCE, ...params, seq: seq() })
  let next = null
  let timer = null
  let sent = {}
  let sending = Promise.resolve()
  let over = false

  const flush = () => {
    timer = null
    const view = next
    sending = sending.then(async () => {
      if (over) return
      const { report, names } = shown(view, label)
      const keys = { report: JSON.stringify(report), names: JSON.stringify(names) }
      // The state first: the names count only for the agent Herdr has there.
      if (keys.report !== sent.report) sent.report = (await send("pane.report_agent", report)) ? keys.report : null
      if (!over && keys.names !== sent.names) sent.names = (await send("pane.report_metadata", names)) ? keys.names : null
    })
  }

  return {
    show(view, { now: atOnce = false } = {}) {
      if (over) return
      next = view
      if (atOnce) return clearTimeout(timer), flush()
      timer ??= setTimeout(flush, settleMs)
      timer.unref?.()
    },
    async release() {
      if (over) return
      over = true
      clearTimeout(timer)
      await sending
      await send("pane.release_agent", { agent: AGENT })
    },
  }
}

// A ghost that is killed can't say that it is gone, and Herdr would show it until the pane closes. A shell waits on a
// pipe from this process: closed without a word, it has the pane released (gone.js). -> release it is told of.
function guardExit(at) {
  try {
    const child = spawn("/bin/sh", ["-c", 'read -r _ || exec "$@"', "ghost-herdr", process.execPath, fileURLToPath(new URL("./gone.js", import.meta.url))], {
      detached: true, // Ctrl-C and the end of the terminal are not for it
      stdio: ["pipe", "ignore", "ignore"],
      env: { HERDR_ENV: "1", HERDR_SOCKET_PATH: at.socket, HERDR_PANE_ID: at.pane },
      cwd: "/",
    })
    child.on("error", () => {})
    child.stdin.on("error", () => {})
    child.unref()
    child.stdin.unref?.()
    return () => child.stdin.end("\n")
  } catch {
    return () => {}
  }
}

// Shows a session in the pane for as long as this process runs.
//   events  ghost's folder of session events
//   label   the name to show instead of "ghost · <title>"
// Without `events` (the sandbox keeps its record inside) the list has the name, and no state.
// -> { on(session, title), end() }; on(null) while no session is open.
export function showInHerdr({ at, events, label = null, session = null }) {
  const pane = createPane({ at, label })
  const told = guardExit(at)
  let title = ""
  let id = session
  const watching = events !== null
  const watch = watching ? watchSession({ dir: events, onChange: (view) => pane.show({ ...view, session: id, title: title || view.title }) }) : null
  // At once, so that Herdr never names it by the program inside.
  pane.show({ session: id, state: watching ? "idle" : "unknown" }, { now: true })
  watch?.follow(id)
  return {
    on(session, name = "") {
      if (session === id && name === title) return
      title = name
      id = session
      watch?.follow(id)
    },
    async end() {
      watch?.stop()
      await pane.release()
      told()
    },
  }
}

// The session OpenCode's screen shows, as ghost's plugin notes it in a file (adapters/opencode/tui.jsx exitNote):
// onChange(session or null, title). opened: the session it was started with; OpenCode passes its home screen on the way there.
export function followNote(file, read, onChange, { opened = null } = {}) {
  let last = null
  let onTheWay = Boolean(opened)
  const look = () => {
    let text
    try {
      text = fs.readFileSync(file, "utf8")
    } catch {
      return
    }
    if (text === last) return
    last = text
    const note = read(text)
    const passing = onTheWay && !note?.session
    onTheWay = false
    if (passing) return
    onChange(note?.session ?? null, note?.title ?? "")
  }
  const timer = setInterval(look, 500)
  timer.unref()
  return () => clearInterval(timer)
}
