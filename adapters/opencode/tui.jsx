/** @jsxImportSource @opentui/solid */
// ghost's look inside the unmodified OpenCode TUI, through OpenCode's own plugin slots only (no fork):
//   home.footer.status    the ghost mark, the crew and who answers on the home screen
//   prompt.footer.status  who answers, who pays and what it cost, under the prompt
//   session.composer.top  the jobs working for this session now, one line each
//   sidebar.content       the crew of this session: every job that has worked in it, with its state
// and a toast when the Lead hands work to a job, and when the job hands it back.
//
// OpenCode loads this file because the adapter's package.json exports "./tui". It gets no options, so all it
// knows comes from the session data OpenCode gives every plugin: the sessions, their agents and models, and
// the model catalogue, whose display names say who pays (bin/ghost.mjs, packages/jobs payers.js).
// Levels (DRIFTGLASS): everything here is EMBER, colour and words only, no motion. The Lead's mark alone
// uses the accent (VECTOR is the one FLARE).
import { createMemo, For, Show } from "solid-js"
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
      <Show when={model() && dims().width >= 110}>{` · ${model().model}${model().payer ? ` · ${model().payer}` : ""}`}</Show>
    </text>
  )
}

// prompt.footer.status: "◆ VECTOR · ChatGPT plan · $0 extra". The prompt itself already names the job and model.
function PromptLine(props) {
  const dims = useTerminalDimensions()
  const c = () => colours(props.context)
  const session = createMemo(() => (props.sessionID ? props.context.data.session.get(props.sessionID) : null))
  const who = createMemo(() => whoOf(session()))
  const model = createMemo(() => {
    const now = props.context.ui.model.current()
    return modelOf(props.context, session()?.model ?? (now ? { providerID: now.providerID, id: now.modelID } : null))
  })
  const cost = createMemo(() => costWords(model()?.billing, props.sessionID ? props.context.data.session.cost(props.sessionID) : 0))
  return (
    <Show when={dims().width >= 60}>
      <text fg={c().ink3}>
        <Mark context={props.context} mark={who().mark} />
        <span style={{ fg: c().ink2 }}>{` ${getJob(who().job)?.character ?? who().name}`}</span>
        <Show when={model()?.payer}>{` · ${model().payer}`}</Show>
        <Show when={cost() && dims().width >= 100}>{` · ${cost()}`}</Show>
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

// session.composer.top: one line for each job working now, at most three.
function Working(props) {
  const c = () => colours(props.context)
  const rows = createMemo(() => crewOf(props.context, props.sessionID).filter((row) => row.status === "running"))
  return (
    <Show when={rows().length}>
      <box paddingLeft={2} flexDirection="column" flexShrink={0}>
        <For each={rows().slice(0, 3)}>
          {(row) => (
            <text fg={c().ink3} wrapMode="none">
              <Mark context={props.context} mark={row.who.mark} />
              <span style={{ fg: c().ink }}>{` ${row.who.name}`}</span>
              <span style={{ fg: c().info }}> working</span>
              {` · ${goalOf(row)}`}
            </text>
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

export default {
  id: "ghost.look",
  setup(context) {
    const offs = [
      context.ui.slot({ append: "home.footer.status", render: () => <HomeLine context={context} /> }),
      context.ui.slot({ append: "prompt.footer.status", render: (input) => <PromptLine context={context} sessionID={input.sessionID} /> }),
      context.ui.slot({ append: "session.composer.top", render: (input) => <Working context={context} sessionID={input.sessionID} /> }),
      context.ui.slot({ prepend: "sidebar.content", render: (input) => <Crew context={context} sessionID={input.sessionID} /> }),
    ]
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
