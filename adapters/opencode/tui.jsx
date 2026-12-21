/** @jsxImportSource @opentui/solid */
// ghost's look inside the unmodified OpenCode TUI, through OpenCode's own plugin slots only (no fork):
//   home.footer.status    the ghost mark, the crew and who answers on the home screen
//   prompt.footer.status  who answers, who pays and what it cost, under the prompt
//   session.composer.top  the jobs working for this session now, each with its latest steps as they happen
//   sidebar.content       the crew of this session, then its company's work from queue to live
// and a toast when the Lead hands work to a job, and when the job hands it back.
//
// OpenCode loads this file because the adapter's package.json exports "./tui". It gets no options, so all it
// knows comes from the session data OpenCode gives every plugin: the sessions, their agents and models, and
// the model catalogue, whose display names say who pays (bin/ghost.mjs, packages/jobs payers.js).
// Levels (DRIFTGLASS): EMBER at rest, GLOW for blockers. VECTOR is the one FLARE.
import { createEffect, createMemo, createSignal, For, onCleanup, Show, untrack } from "solid-js"
import { createCompanyFeed } from "../../packages/company/src/index.js"
import { useTerminalDimensions } from "@opentui/solid"
import { displayName, fromAgentId, getJob, JOBS } from "../../packages/jobs/src/index.js"
import { costWords, markOf, modelParts, tokensFor, TINY } from "../../packages/brand/src/index.js"

// Who a session is: its job, from ghost's own metadata, else from its agent's id ("builder-quick").
function whoOf(session) {
  const meta = session?.metadata?.ghostShift
  const found = meta?.job ? { job: meta.job, lane: meta.lane ?? null } : session?.agent ? fromAgentId(session.agent) : null
  const job = found?.job && getJob(found.job) ? found.job : "lead"
  return { job, lane: found?.lane ?? null, name: displayName(job, found?.lane), mark: markOf(job) }
}

// A session's model as "<model> · <who pays>", from the catalogue's display name.
function modelOf(context, ref) {
  if (!ref) return null
  const listed = context.data.location.model.list(context.location) ?? []
  const info = listed.find((model) => model.providerID === ref.providerID && (model.modelID === (ref.id ?? ref.modelID) || model.id === (ref.id ?? ref.modelID)))
  return modelParts(info?.name ?? ref.id ?? ref.modelID ?? "")
}

function colours(context) {
  return tokensFor(context.themeMode)
}

function Mark(props) {
  const tone = () => colours(props.context)[props.mark.tone] ?? colours(props.context).ink2
  return <span style={{ fg: tone() }}>{props.mark.glyph}</span>
}

// home.footer.status: "▐>_▌ ghost · 21 jobs · ◆ Lead · VECTOR · chatgpt-main · ChatGPT plan".
function HomeLine(props) {
  const dims = useTerminalDimensions()
  const c = () => colours(props.context)
  const model = createMemo(() => {
    const now = props.context.ui.model.current()
    return now ? modelOf(props.context, { providerID: now.providerID, id: now.modelID }) : null
  })
  const lead = whoOf(null)
  return (
    <text fg={c().ink3}>
      <span style={{ fg: c().accentText }}>{TINY.body}</span>
      <span style={{ fg: c().canvas, bg: c().accentText }}>{TINY.face}</span>
      <span style={{ fg: c().accentText }}>{TINY.body}</span>
      <span style={{ fg: c().ink }}> ghost</span>
      <Show when={dims().width >= 90}>{` · ${JOBS.length} jobs`}</Show>
      <Show when={dims().width >= 70}>
        {"  "}
        <Mark context={props.context} mark={lead.mark} />
        <span style={{ fg: c().ink }}>{` ${lead.name}`}</span>
      </Show>
      <Show when={!model()}>
        <span style={{ fg: c().amberText }}> · no model ready</span>
      </Show>
      <Show when={model() && dims().width >= 110}>{` · ${model().model}${model().payer ? ` · ${model().payer}` : ""}`}</Show>
    </text>
  )
}

// prompt.footer.status: "◆ VECTOR · ChatGPT plan", and the dollars once a key billed by the token has cost
// some. The prompt itself already names the job and the model.
function PromptLine(props) {
  const dims = useTerminalDimensions()
  const c = () => colours(props.context)
  const session = createMemo(() => (props.sessionID ? props.context.data.session.get(props.sessionID) : null))
  const who = createMemo(() => whoOf(session()))
  const model = createMemo(() => {
    const now = props.context.ui.model.current()
    return modelOf(props.context, session()?.model ?? (now ? { providerID: now.providerID, id: now.modelID } : null))
  })
  const cost = createMemo(() => costWords(props.sessionID ? props.context.data.session.cost(props.sessionID) : 0))
  return (
    <Show when={dims().width >= 60}>
      <text fg={c().ink3}>
        <Mark context={props.context} mark={who().mark} />
        <span style={{ fg: c().ink2 }}>{` ${getJob(who().job)?.character ?? who().name}`}</span>
        <Show when={model()?.payer}>{` · ${model().payer}`}</Show>
        <Show when={cost()}>{` · ${cost()}`}</Show>
      </text>
    </Show>
  )
}

// The jobs under a session, newest first: every session below its root.
function crewOf(context, sessionID) {
  if (!sessionID) return []
  const root = context.data.session.root(sessionID)
  return context.data.session
    .family(root)
    .filter((id) => id !== root)
    .map((id) => context.data.session.get(id))
    .filter(Boolean)
    .map((session) => ({ session, who: whoOf(session), status: context.data.session.status(session.id) }))
}

const stateWords = (row) => (row.status === "running" ? "working" : row.session.outcome === "failed" ? "failed" : row.session.outcome === "interrupted" ? "stopped" : "done")
const goalOf = (row) => (row.session.title ?? "").replace(/^[^:]*:\s*/, "")

// A job's latest steps, from its own session's messages: each tool call with what it works on, and the
// first line of what it wrote. Newest last.
function stepsOf(context, sessionID, limit) {
  const steps = []
  for (const message of context.data.session.message.list(sessionID) ?? []) {
    if (message?.type !== "assistant") continue
    for (const part of message.content ?? []) {
      if (part?.type === "tool") steps.push({ tool: part.name, text: toolTarget(part), state: part.state?.status })
      else if (part?.type === "text" && part.text?.trim()) steps.push({ text: part.text.trim().split("\n")[0] })
    }
  }
  return steps.slice(-limit)
}

// What a tool call works on, in a few words: its command, file, pattern, address or description.
function toolTarget(part) {
  const input = part.state?.input
  if (!input || typeof input !== "object") return ""
  const value = input.command ?? input.filePath ?? input.file_path ?? input.path ?? input.pattern ?? input.query ?? input.url ?? input.description ?? ""
  // A command that starts by changing to the job's own folder says only what it runs there.
  return String(value).replace(/\s+/g, " ").replace(/^cd \S+ && /, "")
}

const STEP_MARKS = { running: "⋯", streaming: "⋯", error: "✗" }

// session.composer.top: each job working now, with its latest steps under it, so the pane shows the work as it
// happens: six steps with one job working, three each with two, the job alone with more.
function Working(props) {
  const c = () => colours(props.context)
  const rows = createMemo(() => crewOf(props.context, props.sessionID).filter((row) => row.status === "running"))
  // A job's session is loaded once it works; its new steps then arrive as they happen.
  createEffect(() => {
    for (const row of rows()) void props.context.data.session.message.sync(row.session.id).catch(() => {})
  })
  const depth = () => (rows().length === 1 ? 6 : rows().length === 2 ? 3 : 0)
  return (
    <Show when={rows().length}>
      <box paddingLeft={2} paddingBottom={1} flexDirection="column" flexShrink={0}>
        <For each={rows().slice(0, 3)}>
          {(row) => (
            <box flexDirection="column">
              <text fg={c().ink3} wrapMode="none">
                <Mark context={props.context} mark={row.who.mark} />
                <span style={{ fg: c().ink }}>{` ${row.who.name}`}</span>
                <span style={{ fg: c().info }}> working</span>
                {` · ${goalOf(row)}`}
              </text>
              <For each={depth() ? stepsOf(props.context, row.session.id, depth()) : []}>
                {(step) => (
                  <text fg={c().ink3} wrapMode="none">
                    {"  "}
                    <Show when={step.tool} fallback={<span style={{ fg: c().ink2 }}>{`│ ${step.text}`}</span>}>
                      <span style={{ fg: step.state === "error" ? c().red : step.state === "completed" ? c().ink3 : c().info }}>{`${STEP_MARKS[step.state] ?? "·"} `}</span>
                      <span style={{ fg: c().ink2 }}>{step.tool}</span>
                      {step.text ? `  ${step.text}` : ""}
                      <Show when={step.state === "error"}>
                        <span style={{ fg: c().red }}> failed</span>
                      </Show>
                    </Show>
                  </text>
                )}
              </For>
            </box>
          )}
        </For>
        <Show when={rows().length > 3}>
          <text fg={c().ink3}>{`+${rows().length - 3} more working · ↓ lists them`}</text>
        </Show>
      </box>
    </Show>
  )
}

// sidebar.content: the crew, the Lead first, then every job that worked in this session.
function Crew(props) {
  const c = () => colours(props.context)
  const rows = createMemo(() => crewOf(props.context, props.sessionID))
  const tone = (row) => ({ working: c().info, failed: c().red, stopped: c().ink3, done: c().done })[stateWords(row)]
  const lead = whoOf(null)
  return (
    <box flexShrink={0}>
      <text fg={c().ink}>
        <b>Crew</b>
        <span style={{ fg: c().ink3 }}>{` · ${rows().length ? `${rows().filter((row) => row.status === "running").length} working, ${rows().length} in all` : "no hand-offs yet"}`}</span>
      </text>
      <text fg={c().ink3} wrapMode="none">
        <Mark context={props.context} mark={lead.mark} />
        <span style={{ fg: c().ink }}>{` ${lead.name}`}</span>
      </text>
      <For each={rows()}>
        {(row) => (
          <text fg={c().ink3} wrapMode="none">
            <Mark context={props.context} mark={row.who.mark} />
            <span style={{ fg: c().ink }}>{` ${row.who.name}`}</span>
            <span style={{ fg: tone(row) }}>{` ${stateWords(row)}`}</span>
          </text>
        )}
      </For>
    </box>
  )
}

const healthMarks = { blocked: "!", slow: "◇", healthy: "●", unknown: "?", idle: "·" }
const healthTone = (c, health) => ({ blocked: c.red, slow: c.amberText, healthy: c.done })[health] ?? c.ink3
const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 0 })
const number = (n) => n == null ? "—" : n < 10000 ? String(n) : compact.format(n)

// Reserve the right-hand instruments even for wide names and long store messages.
function fit(value, width) {
  const text = String(value).replace(/\b(?:ses_[\w-]+|GS-\d+|[a-f\d]{7,64})\b/gi, "").replace(/\s+/g, " ").trim()
  if (Bun.stringWidth(text) <= width) return text
  let head = ""
  for (const letter of text) {
    if (Bun.stringWidth(head + letter) >= width) break
    head += letter
  }
  return head.trimEnd() + "…"
}

function field(text, width) {
  const name = fit(text, width)
  return name + " ".repeat(width - Bun.stringWidth(name))
}

function bar(fraction, width) {
  if (!(fraction > 0)) return ""
  const eighths = Math.max(1, Math.round(Math.min(1, fraction) * width * 8))
  return "█".repeat(Math.floor(eighths / 8)) + " ▏▎▍▌▋▊▉"[eighths % 8].trim()
}

// The marker sits between cells so it never hides the last fraction of usage.
function usage(writer) {
  const fill = bar(writer.used / 100, 12).padEnd(12, writer.used == null ? " " : "·")
  if (writer.pace == null) return fill + "?"
  const at = Math.round(writer.pace * 12 / 100)
  return fill.slice(0, at) + "│" + fill.slice(at)
}

// The terminal's own clock: when an older answer is from.
const clock = (at) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })

function summary(state) {
  if (state.at && state.state === "unavailable") return `~ ${clock(state.at)}`
  if (!state.view) return state.state === "loading" ? "loading…" : "? offline"
  const { stages, writers, blocker } = state.view
  const states = [...stages.map((s) => s.health), ...(writers?.map((writer) => writer.health) ?? ["unknown"])]
  const worst = blocker ? "blocked" : Object.keys(healthMarks).find((key) => states.includes(key))
  const words = blocker ? `${number(blocker.count)} held` : worst
  return `${healthMarks[worst]} ${words}`
}

function HoverRow(props) {
  const [over, hover] = createSignal(false)
  // Inside the pipeline the hint keeps its rail, so the stages still read as one line from ticket to live.
  const rail = () => props.rail ?? ""
  const lines = () => {
    const width = 36 - Bun.stringWidth(rail())
    const words = props.hint.split(" ")
    const first = []
    while (words.length && Bun.stringWidth([...first, words[0]].join(" ")) <= width) first.push(words.shift())
    return [first.join(" "), fit(words.join(" "), width)].filter(Boolean).map((line) => rail() + line)
  }
  return (
    <box onMouseOver={() => hover(true)} onMouseOut={() => hover(false)} backgroundColor={over() ? props.c.s2 : undefined}>
      {props.children}
      <Show when={over()}>
        <For each={lines()}>{(line) => <text fg={props.c.ink2} wrapMode="none">{line}</text>}</For>
      </Show>
    </box>
  )
}

function Pipeline(props) {
  const c = () => props.c
  const peak = createMemo(() => Math.max(1, ...props.view.stages.map((s) => s.count ?? 0)))
  return (
    <box>
      <Show when={props.view.blocker} keyed>
        {(b) => (
          <HoverRow c={c()} hint={`The most cards held in one place that won't move by themselves: ${b.who} moves them next`}>
            <text fg={c().red} wrapMode="none"><b>{`! Biggest blocker · ${number(b.count)} cards`}</b></text>
            <text fg={c().ink2} wrapMode="none">{`  ${fit(b.words, 34)}`}</text>
          </HoverRow>
        )}
      </Show>
      <For each={props.view.stages}>
        {(stage, i) => {
          const merge = stage.key === "merge"
          const row = () => merge ? props.view.line : stage
          const tone = () => healthTone(c(), row().health)
          const label = () => `${healthMarks[row().health]} ${(merge ? "Merge line" : stage.label).padEnd(10)} ${number(row().count).padStart(4)}`
          const fill = () => bar(row().count / peak(), 16)
          return (
            <HoverRow c={c()} hint={`${row().health} · ${stage.hint}`} rail={stage.key === "live" ? "  " : "│ "}>
              <text fg={c().ink3} wrapMode="none">
                {i() === 0 ? "╭" : stage.key === "live" ? "╰" : "│"}
                <span style={{ fg: tone() }}>{row().health === "blocked" ? <b>{label()}</b> : label()}</span>
                {"  "}<span style={{ fg: tone() }}>{fill()}</span>{"·".repeat(16 - fill().length)}
              </text>
            </HoverRow>
          )
        }}
      </For>
    </box>
  )
}

function Writers(props) {
  const c = () => props.c
  return (
    <box>
      <text fg={c().ink2} wrapMode="none">{"Writers’ room "}<span style={{ fg: c().ink3 }}>──────── │ pace ─ used</span></text>
      <Show when={props.writers?.length} fallback={<text fg={c().ink3} wrapMode="none">{props.writers ? "· No accounts" : "? Usage unknown"}</text>}>
        <For each={props.writers}>
          {(writer) => {
            const health = writer.health
            const pace = writer.pace == null ? "unknown" : `${writer.pace}%`
            const hint = `${writer.benched ? "resting" : health} · pace ${pace}${writer.stale ? " · stale reading" : ""}`
            const pct = writer.used == null ? "—" : `${Math.round(writer.used)}%`
            return (
              <HoverRow c={c()} hint={hint}>
                <text fg={healthTone(c(), health)} wrapMode="none">
                  {`${healthMarks[health]} `}<span style={{ fg: c().ink2 }}>{field(writer.label, 13)}</span>
                  {`▕${usage(writer)}▏ ${pct.padStart(4)}${writer.stale ? "~" : ""}`}
                </text>
              </HoverRow>
            )
          }}
        </For>
      </Show>
    </box>
  )
}

function Company(props) {
  const c = () => colours(props.context)
  // The folder's feed reads the store only while this block is on screen; it keeps its last answer for the next time.
  const folder = createMemo(() => props.context.data.session.get(props.sessionID)?.location?.directory)
  const [state, setState] = createSignal({ state: "off" })
  createEffect(() => {
    const where = folder()
    if (!where) return setState({ state: "off" })
    onCleanup(untrack(() => props.feedFor(where).subscribe(setState)))
  })
  const [over, hover] = createSignal(false)
  const status = () => over() ? (props.collapsed ? "Expand" : "Collapse") : props.collapsed ? summary(state()) : ""
  const unavailable = () => state().state === "unavailable"
  const statusTone = () => {
    if (over() || !props.collapsed || state().state === "loading") return c().info
    if (unavailable()) return c().amberText
    return healthTone(c(), Object.keys(healthMarks).find((key) => healthMarks[key] === status()[0]))
  }
  return (
    <Show when={state()?.company && state().state !== "off"}>
      <box flexShrink={0} marginTop={1}>
        <box onMouseUp={props.toggle} onMouseOver={() => hover(true)} onMouseOut={() => hover(false)} backgroundColor={over() ? c().s2 : undefined}>
          <text fg={c().ink} wrapMode="none">
            <b>{props.collapsed ? "▸ Company" : "▾ Company"}</b>
            <span style={{ fg: c().ink2 }}>{` · ${field(state().view?.name ?? state().company, Math.max(4, 23 - status().length))} `}</span>
            <span style={{ fg: statusTone() }}>{status()}</span>
          </text>
        </box>
        <Show when={!props.collapsed}>
          <Show when={state().state === "loading"}><text fg={c().ink3} wrapMode="none">Reading company…</text></Show>
          <Show when={unavailable()}>
            <text fg={c().amberText} wrapMode="none">company view unavailable</text>
            <text fg={c().ink2} wrapMode="none">{fit(state().why, 36)}</text>
            <Show when={state().at}>{(at) => <text fg={c().amberText} wrapMode="none">{`As of ${clock(at())}`}</text>}</Show>
          </Show>
          <Show when={state().view}>
            {(view) => <box><Pipeline c={c()} view={view()} /><Writers c={c()} writers={view().writers} /></box>}
          </Show>
        </Show>
      </box>
    </Show>
  )
}

export default {
  id: "ghost.look",
  setup(context) {
    const [panel, update] = context.storage.store("ghost.company", { initial: { collapsed: false } })
    const toggle = () => update((draft) => { draft.collapsed = !draft.collapsed })
    context.keymap.layer(() => ({ mode: "global", commands: [{ id: "ghost.company.toggle", title: "Company panel: show or hide", group: "ghost", palette: true, run: toggle }] }))

    // One feed per folder, shared by every sidebar that shows it; it reads only while one is subscribed.
    const feeds = new Map()
    const feedFor = (folder) => feeds.get(folder) ?? feeds.set(folder, createCompanyFeed({ folder })).get(folder)
    const offs = []
    offs.push(
      context.ui.slot({ append: "home.footer.status", render: () => <HomeLine context={context} /> }),
      context.ui.slot({ append: "prompt.footer.status", render: (input) => <PromptLine context={context} sessionID={input.sessionID} /> }),
      context.ui.slot({ append: "session.composer.top", render: (input) => <Working context={context} sessionID={input.sessionID} /> }),
      context.ui.slot({ prepend: "sidebar.content", render: (input) => (
        <box flexShrink={0}>
          <Crew context={context} sessionID={input.sessionID} />
          <Company context={context} sessionID={input.sessionID} feedFor={feedFor} collapsed={panel.collapsed} toggle={toggle} />
        </box>
      ) }),
    )
    // A toast when work changes hands: the receiving job's mark first.
    const parentName = (session) => whoOf(session?.parentID ? context.data.session.get(session.parentID) : null).name
    offs.push(
      context.data.on("session.created", (event) => {
        const { parentID, title } = event.data ?? {}
        if (!parentID) return
        const session = context.data.session.get(event.data.sessionID) ?? { ...event.data, id: event.data.sessionID }
        const who = whoOf(session)
        context.ui.toast.show({ title: `${who.mark.glyph} ${who.name}`, message: `${parentName(session)} → ${who.name}: ${(title ?? "").replace(/^[^:]*:\s*/, "")}`, variant: "info", duration: 4000 })
      }),
    )
    for (const [type, word, variant] of [["session.execution.succeeded", "done", "success"], ["session.execution.failed", "failed", "error"]]) {
      offs.push(
        context.data.on(type, (event) => {
          const session = context.data.session.get(event.data?.sessionID)
          if (!session?.parentID) return
          const lead = whoOf(context.data.session.get(session.parentID))
          context.ui.toast.show({ title: `${lead.mark.glyph} ${lead.name}`, message: `${whoOf(session).name} → ${lead.name} · ${word}`, variant, duration: 4000, sessionID: session.parentID })
        }),
      )
    }
    return () => {
      for (const off of offs) off()
    }
  },
}
