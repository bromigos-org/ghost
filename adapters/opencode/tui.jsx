/** @jsxImportSource @opentui/solid */
// ghost's look inside the unmodified OpenCode TUI, through OpenCode's own plugin slots only (no fork):
//   home.footer           ghost's own footer on the home screen: the mark, who answers, ghost's version (and the
//                         start screen in place of OpenCode's wordmark, startScreen below)
//   prompt.footer.status  who answers, who pays and what it cost, under the prompt
//   session.composer.top  the jobs working for this session now, each with its latest steps as they happen
//   sidebar.content       the crew, work this session started, then its company's work from queue to live
// and a toast when the Lead hands work to a job, and when the job hands it back.
//
// OpenCode loads this file because the adapter's package.json exports "./tui". It gets no options, so all it
// knows comes from the session data OpenCode gives every plugin: the sessions, their agents and models, and
// the model catalogue, whose display names say who pays (bin/ghost.mjs, packages/jobs payers.js).
// Levels (DRIFTGLASS): EMBER at rest, GLOW for blockers. VECTOR is the one FLARE.
import { createEffect, createMemo, createRoot, createSignal, For, getOwner, onCleanup, Show, untrack } from "solid-js"
import { addressOf, createCompanyFeed, createWorkFeed, faceLines, fleetView, opener, sessionWork, STEPS, STOPS, wholeSentences } from "../../packages/company/src/index.js"
import { boardFor, get, nextTurn, placeOf, readBoard, readToken, userConfigFile } from "../../packages/company/src/index.js"
import { mazeScreen, movedSince, nextHit, nextPart, parkedOf, pilesOf, placesOf, tellOf, todaysFleet, wayOf } from "../../packages/company/src/index.js"
import { LINE_STAGES, readStageLines, stageSampleOf } from "../../packages/company/src/index.js"
import { evaluationRows, evaluationTimes, readEvaluation, readHolds, readThroughput, SPANS, throughputOf, wrapLines } from "../../packages/company/src/index.js"
import { useTerminalDimensions } from "@opentui/solid"
import { TextAttributes, TextRenderable } from "@opentui/core"
import { barLines } from "../../packages/company/src/index.js"
import { displayName, fromAgentId, getJob, JOBS } from "../../packages/jobs/src/index.js"
import { topicOf } from "../../packages/delegate/src/index.js"
import { ART, costWords, markOf, modelParts, tokensFor, TINY } from "../../packages/brand/src/index.js"
import { createKeys, noteTyped, TYPED } from "../../packages/account/src/said.js"
import { settleMark } from "../../packages/keys/src/index.js"
import fs from "node:fs"
import path from "node:path"
import { findHomeLogo, findNode } from "../../packages/brand/src/screen.js"
import { startScreen as startLayout } from "../../packages/brand/src/start.js"
import { holdEpilogue } from "../../packages/brand/src/epilogue.js"
import { goesThere, openedFor } from "./lib/opened.js"
import { finished, markOfStop, pathOf, standing, stopsOf, stopsOfAll, trailsOf } from "./lib/trail.js"
import { activityRows, answerEnd, compactionRows, endRows, markdowns, messageRows } from "./lib/rows.js"
import { active, claimsIn, crewLines, crewWords, distinguish, taskOf } from "./lib/crew.js"
import { activityRuns, callsOf, didOf, stepLines } from "./lib/doing.js"
import { workLines } from "./lib/started.js"
import { AWAY_MS, changesOf, fresh, LINES, lookOf, needsOf, remember, span } from "./lib/back.js"
import { createTitles, refOf, refsIn, ticketTitles, titled, titledSpans } from "./lib/refs.js"
import { dossierPath, readDossier } from "../../packages/account/src/dossiers.js"
import { ghostsNote, namedIn, OLD_LABEL, sentBy, withoutIds, wroteIt } from "./lib/senders.js"
import { aboutHelper, deliver, keepDraft, recipient, send, visitOf, wroteTo } from "./lib/visit.js"
import { badgeOf, roleOf, clock, colourOf } from "../../packages/brand/src/senders.js"
import { firstLine, folds, moreLines, readEvents } from "../../packages/session/src/index.js"
import { nothingIn, NOTES, progressOf } from "../../packages/guard/src/index.js"

// OpenCode's window is a process of its own, and starts programs too (a command typed with `!`, an editor).
await settleMark()

// Who a session is: its job, from ghost's own metadata, else from its agent's id ("builder-quick"). A helper has a name of
// its own and what it is on, kept with its session (server.js delegate): `short` is it without the topic.
function whoOf(session) {
  const meta = session?.metadata?.ghostShift
  const found = meta?.job ? { job: meta.job, lane: meta.lane ?? null } : session?.agent ? fromAgentId(session.agent) : null
  const job = found?.job && getJob(found.job) ? found.job : "lead"
  const name = typeof meta?.name === "string" ? meta.name : null
  const topic = typeof meta?.topic === "string" ? topicOf(meta) : null
  return {
    job, lane: found?.lane ?? null, character: name ?? getJob(job).character, topic, mark: markOf(job),
    short: displayName(job, found?.lane, { name }), name: displayName(job, found?.lane, { name, topic }),
  }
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
// some. The prompt itself already names the job and the model. Always one row, cut where the status row ends: from
// 60 to about 75 columns it no longer fits beside OpenCode's own parts, and a second row would sit where the home
// footer is drawn (seen at 60x16: the footer's words mixed with "ChatGPT plan").
function PromptLine(props) {
  const dims = useTerminalDimensions()
  const c = () => colours(props.context)
  const session = createMemo(() => (props.sessionID ? props.context.data.session.get(props.sessionID) : null))
  const who = createMemo(() => crewMember(props.context, session()))
  const model = createMemo(() => {
    const now = props.context.ui.model.current()
    return modelOf(props.context, session()?.model ?? (now ? { providerID: now.providerID, id: now.modelID } : null))
  })
  const cost = createMemo(() => costWords(props.sessionID ? props.context.data.session.cost(props.sessionID) : 0))
  return (
    <Show when={dims().width >= 60}>
      <text fg={c().ink3} wrapMode="none">
        <Mark context={props.context} mark={who().mark} />
        <span style={{ fg: c().ink2 }}>{` ${who().character ?? who().name}`}</span>
        <Show when={model()?.payer}>{` · ${model().payer}`}</Show>
        <Show when={cost()}>{` · ${cost()}`}</Show>
        <Show when={hasSaved(props.context) && dims().width >= 100}><span style={{ fg: c().info }}>{" · saved: ctrl+x p"}</span></Show>
      </text>
    </Show>
  )
}

// A thought kept without sending it: OpenCode's own stash, one file on this computer, which no model reads. ghost gives it
// keys and says that nothing was sent. The list is there to open only when it holds something.
const hasSaved = (context) => context.keymap.commands().some((command) => command.id === "prompt.stash.list")
const TICKET_OF = "Make a ticket of this thought, so it is not lost: "
const nodeSaying = (node, words) => (node.plainText === words ? node : (node.getChildren?.() ?? []).reduceRight((found, child) => found ?? nodeSaying(child, words), null))
function keepsThoughts(context) {
  const run = (id) => context.keymap.dispatch(id)
  const toast = (title, message) => context.ui.toast.show({ title, message, variant: "info", duration: 4000 })
  const words = () => context.renderer.currentFocusedEditor?.plainText ?? ""
  const typed = () => Boolean(words().trim())
  const soon = () => new Promise((resolve) => setTimeout(resolve, 50))
  // OpenCode puts a chosen thought over what stands in the prompt. So that draft is saved first, and comes back when the
  // list closes with the prompt empty.
  const [listing, setListing] = createSignal(null) // { draft: the words that stood in the prompt, or null }
  let opened = false
  const back = async ({ draft }) => {
    await soon()
    if (!draft || words() === draft) return
    if (typed()) return toast("Your draft is saved too", "ctrl+x p opens it again")
    if (!hasSaved(context)) return
    run("prompt.stash.pop")
    await soon()
    // The draft was deleted in the list: what came is another thought, which goes back.
    if (words() !== draft) run("prompt.stash")
  }
  createEffect(() => {
    const modal = context.keymap.mode.current() === "modal", list = listing()
    if (!list) return
    if (modal) opened = true
    else if (opened) {
      setListing(null)
      if (!list.ticket) void back(list)
    }
  })
  async function show() {
    if (!hasSaved(context)) return toast("No saved thoughts", "alt+enter saves what you typed instead of sending it")
    const draft = typed() ? words() : null
    if (draft) run("prompt.stash")
    opened = false
    setListing({ draft })
    run("prompt.stash.list")
    await soon()
    const title = nodeSaying(context.renderer.root, "Stash")
    if (title) title.content = "Saved thoughts · ctrl+t makes a ticket"
  }
  // The chosen thought goes to the Lead with what is attached to it, as any ask does.
  async function ticket() {
    const list = listing()
    setListing({ ...list, ticket: true })
    run("dialog.select.submit")
    await soon()
    // Nothing chosen (the search finds none): the list stays open, and the field in focus is its search.
    if (context.keymap.mode.current() === "modal") return setListing(list)
    const editor = context.renderer.currentFocusedEditor
    if (!editor || !typed()) return back(list)
    const itself = words() === list.draft
    editor.gotoBufferHome()
    editor.insertText(TICKET_OF)
    await soon()
    run("prompt.submit")
    if (!itself) await back(list)
  }
  context.keymap.layer(() => ({ priority: 1000, commands: [
    { id: "ghost.thought.save", bind: "alt+return", title: "Save this thought, send nothing", group: "ghost", palette: true, run: () => {
      if (!typed()) return toast("Nothing to save", "Type a thought first")
      run("prompt.stash")
      toast("Saved, not sent", "Only on this computer · ctrl+x p opens it again")
    } },
  ] }))
  context.keymap.layer(() => ({ mode: "global", commands: [
    { id: "ghost.thought.list", bind: "<leader>p", title: "Saved thoughts: put one back, or make a ticket of it", group: "ghost", palette: true, run: () => void show() },
  ] }))
  context.keymap.layer(() => ({ mode: "modal", priority: 1000, enabled: () => Boolean(listing()), commands: [
    { bind: "ctrl+t", title: "Make a ticket of this thought", group: "ghost", run: () => void ticket() },
  ] }))
}

// The sessions below a session's root: every helper that worked for it.
function crewOf(context, sessionID) {
  if (!sessionID) return []
  const root = context.data.session.root(sessionID)
  const rows = context.data.session
    .family(root)
    .filter((id) => id !== root)
    .map((id) => context.data.session.get(id))
    .filter(Boolean)
    .map((session) => ({ session, who: whoOf(session), status: context.data.session.status(session.id) }))
  return distinguish(rows)
}

function crewMember(context, session) {
  if (!session?.parentID) return whoOf(session)
  return crewOf(context, session.id).find((row) => row.session.id === session.id)?.who ?? whoOf(session)
}

// How ghost ended one (lib/guard.js).
const ENDS = { overtime: "out of time", no_result: "got nowhere", repeat_call: "got nowhere", repeat_failure: "got nowhere", no_progress: "got nowhere" }
const stateWords = (row, end) => (row.status === "running" ? "working" : ENDS[end] ?? { failed: "failed", interrupted: "stopped" }[row.session.outcome] ?? "done")
const goalOf = (row) => (row.session.title ?? "").replace(/^[^:]*:\s*/, "")

// The crew as lib/crew.js takes it: each helper's state, when it ended, whether the Lead has had its result since, and the
// task it is for. All of it stands in the Lead's own messages and the helpers' sessions; `claims` in the goal's record.
function helpersOf(context, sessionID, { now, claims }) {
  const rows = crewOf(context, sessionID)
  const root = sessionID && context.data.session.root(sessionID)
  const messages = (root && context.data.session.message.list(root)) ?? []
  const ends = new Map() // helper -> how ghost ended it
  const requests = []
  const queued = new Map() // the call that handed a job out and had to wait -> its brief
  let turned = 0 // when the Lead last worked on
  for (const message of messages) {
    const at = message.time?.created ?? 0
    const sent = message.type === "synthetic" ? sentBy(message.metadata) : null
    if (sent?.note) {
      if (sent.note.session && sent.note.end) ends.set(sent.note.session, { end: sent.note.end, at })
      // It did not start after all.
      if (!sent.note.session && sent.note.job) queued.delete([...queued].find(([, brief]) => brief.job === sent.note.job)?.[0])
    } else if (sent) requests.push({ id: message.id, at, text: sent.said })
    else if (message.type === "user" && wroteIt(message).from.kind !== "ghost") requests.push({ id: message.id, at, text: message.text })
    if (message.type !== "assistant") continue
    turned = Math.max(turned, at)
    for (const part of message.content ?? [])
      if (part?.type === "tool" && part.name === "delegate" && /^Queued /.test(part.state?.content?.[0]?.text ?? "")) queued.set(part.id, { ...part.state.input, at })
  }
  const helpers = rows.map((row) => {
    const { session, who } = row
    const meta = session.metadata?.ghostShift ?? {}
    queued.delete(meta.call)
    const ended = session.time?.idle ?? session.time?.updated ?? 0
    // One that went on afterwards (continue_job) ended by itself the next time.
    const last = ends.get(session.id)
    const state = stateWords(row, last && last.at > ended - 60_000 ? last.end : null)
    const progress = state === "working" ? progressIn(context, session, now) : null
    return {
      id: session.id, job: who.job, short: who.short, topic: who.topic, mark: who.mark, state, ended, taken: turned > ended,
      minutes: progress?.minutes, stuck: progress?.stuck, task: taskOf({ id: session.id, created: session.time?.created ?? 0, task: meta.task }, { claims, requests }),
    }
  })
  for (const [id, brief] of queued) {
    if (!getJob(brief.job)) continue
    helpers.push({ id, job: brief.job, short: getJob(brief.job).name, topic: topicOf(brief), mark: markOf(brief.job), state: "waiting", task: taskOf({ id, created: brief.at, task: brief.task }, { claims, requests }) })
  }
  return helpers
}

// A job's latest steps, from its own session's messages: what each call does in words, the same ones in a row counted
// together, and the first line of what it wrote. Newest last.
function stepsOf(context, sessionID, limit, titles) {
  const steps = []
  for (const message of context.data.session.message.list(sessionID) ?? []) {
    if (message?.type !== "assistant") continue
    for (const part of message.content ?? []) {
      if (part?.type === "tool") steps.push(...callsOf(part))
      else if (part?.type === "text" && part.text?.trim()) steps.push({ said: titled(part.text.trim().split("\n")[0], titles) })
    }
  }
  return stepLines(steps, { titleOf: titles.ticket }).slice(-limit)
}

// How long a helper has been at it, and how long without getting anywhere (packages/guard progressOf).
const EDITS = new Set(["edit", "write", "patch"])
function progressIn(context, session, now) {
  const calls = []
  for (const message of context.data.session.message.list(session.id) ?? []) {
    if (message?.type !== "assistant") continue
    for (const part of message.content ?? []) {
      if (part?.type !== "tool") continue
      const { status, error, content } = part.state ?? {}
      const ok = status === "completed"
      const running = !ok && status !== "error"
      const how = running ? null : nothingIn({ tool: part.name, ok, error: error?.message ?? error, summary: (content ?? []).map((item) => item?.text ?? "").join("\n").slice(0, 1000) })
      calls.push({ at: part.time?.completed ?? part.time?.created ?? message.time?.created ?? now, how, running, wrote: ok && !how && (EDITS.has(part.name) || NOTES.has(part.name)) })
    }
  }
  return progressOf({ started: session.time?.created, calls, now })
}

const STEP_MARKS = { running: "⋯", error: "✗" }

// session.composer.top: each job working now, with its latest steps under it, so the pane shows the work as it
// happens: six steps with one job working, three each with two, the job alone with more.
function Working(props) {
  // Keep notifications running even with the sidebar hidden.
  const work = props.useWork(() => props.sessionID)
  const c = () => colours(props.context)
  const rows = createMemo(() => crewOf(props.context, props.sessionID).filter((row) => row.status === "running"))
  createEffect(() => props.titles.started(work().items))
  // The shared work tracker loads each job's messages, including the steps shown here.
  const depth = () => (rows().length === 1 ? 6 : rows().length === 2 ? 3 : 0)
  return (
    <Show when={rows().length}>
      <box paddingLeft={2} paddingBottom={1} flexDirection="column" flexShrink={0}>
        <For each={rows().slice(0, 3)}>
          {(row) => (
            <box flexDirection="column">
              <text fg={c().ink3} wrapMode="none">
                <Mark context={props.context} mark={row.who.mark} />
                <span style={{ fg: c().ink }}>{` ${row.who.short}`}</span>
                <span style={{ fg: c().info }}> working</span>
                {` · ${row.who.topic ?? withoutIds(goalOf(row))}`}
              </text>
              <For each={depth() ? stepsOf(props.context, row.session.id, depth(), props.titles) : []}>
                {(step) => (
                  <text fg={c().ink3} wrapMode="none">
                    {"  "}
                    <Show when={!step.said} fallback={<span style={{ fg: c().ink2 }}>{`│ ${step.said}`}</span>}>
                      <span style={{ fg: step.state === "error" ? c().red : step.state === "completed" ? c().ink3 : c().info }}>{`${STEP_MARKS[step.state] ?? "·"} `}</span>
                      <span style={{ fg: c().ink2 }}>{step.text}</span>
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

// A helper, looked at without leaving the Lead: what it was asked, what it said last, what it waits for. Looking changes
// nothing: the Lead's draft and place stay. `t` opens a text of its own, whose first line says who gets it.
function Visit(props) {
  const { context, id } = props
  const c = () => colours(context)
  const data = context.data.session
  const root = data.root(id)
  const who = crewMember(context, data.get(id))
  const them = who.character ?? who.short
  for (const kind of [data.message, data.permission, data.form]) void kind.sync(id).catch(() => {})
  const messages = () => data.message.list(id) ?? []
  const visit = createMemo(() => visitOf({ messages: messages(), permissions: data.permission.list(id) ?? [], forms: data.form.list(id) ?? [] }))
  const helper = createMemo(() => helpersOf(context, id, { now: Date.now(), claims: new Map() }).find((one) => one.id === id))
  const working = () => data.status(id) === "running"
  const [talks, setTalks] = createSignal(props.talk ?? false)
  const [to, setTo] = createSignal(recipient(working()))
  const [note, setNote] = createSignal("")
  const [area, setArea] = createSignal()
  let busy = false
  const keep = () => props.keep(id, area()?.plainText ?? "")
  const talk = () => {
    setTo(recipient(working()))
    setNote("")
    setTalks(true)
  }
  const look = () => {
    context.ui.dialog.clear()
    context.ui.router.navigate({ type: "session", sessionID: id })
  }
  async function submit() {
    const text = area()?.plainText.trim()
    if (!text || busy) return
    const next = send(to(), working())
    if (next.ask) {
      setTo(next.ask)
      return setNote(`${them} ended before this was sent. Enter sends it to VECTOR instead, esc keeps it.`)
    }
    busy = true
    try {
      let toast = { title: "Sent to VECTOR", message: `About ${who.short}'s work` }
      if (next.send === "helper") {
        // So the Lead knows why the helper's result differs from its brief; read with its next turn, it starts none.
        const said = `You wrote to ${them}: ${text}`
        const { told } = await deliver({
          prompt: () => context.client.session.prompt({ sessionID: id, text, delivery: "steer" }),
          note: () => context.client.session.synthetic(ghostsNote(root, `ghost: the person wrote to ${who.short} (session ${id}) themselves while it worked: ${JSON.stringify(text)}. Its result may go beyond its brief for that reason.`, { name: who.short, job: who.job, session: id, said, quiet: true })),
        })
        toast = { title: `Sent to ${them}`, message: told ? "Read at its next step" : "Read at its next step. VECTOR couldn't be told about it", ...(told ? {} : { variant: "warning" }) }
      } else await context.client.session.prompt({ sessionID: root, text: aboutHelper(who, text), delivery: "steer" })
      props.keep(id, "")
      context.ui.dialog.clear()
      context.ui.toast.show({ variant: "success", duration: 4000, ...toast })
    } catch (error) {
      setNote(`Not sent, and kept here: ${firstLine(error?.message ?? error)}`)
    } finally {
      busy = false
    }
  }
  context.keymap.layer(() => ({ mode: "modal", priority: 2, enabled: () => !talks(), commands: [
    { bind: "t", title: "Write to them", group: "ghost", run: talk },
    { bind: "return", title: "Open their session", group: "ghost", run: look },
  ] }))
  context.keymap.layer(() => ({ mode: "modal", priority: 2, enabled: talks, commands: [
    { bind: "return", title: "Send", group: "ghost", run: submit },
    { bind: "alt+return", title: "Keep it, send nothing", group: "ghost", run: () => { keep(); context.ui.dialog.clear() } },
    { bind: "escape", title: "Back, keep the text", group: "ghost", run: () => { keep(); setTalks(false) } },
  ] }))
  onCleanup(() => talks() && area() && !area().isDestroyed && !busy && keep())
  const draft = () => props.draft(id)
  const Line = (line) => (
    <box flexDirection="row">
      <text fg={line.tone ?? c().ink3} width={11} flexShrink={0} wrapMode="none">{line.name}</text>
      <text fg={c().ink} wrapMode="word" flexGrow={1} flexBasis={0}>{line.children}</text>
    </box>
  )
  return (
    <box paddingLeft={2} paddingRight={2} paddingBottom={1} gap={1}>
      <box>
        <box flexDirection="row" justifyContent="space-between">
          <text wrapMode="none" fg={c().ink}><Mark context={context} mark={who.mark} /><b>{` ${who.short}`}</b><span style={{ fg: working() ? c().info : c().ink3 }}>{` ${helper()?.state ?? ""}${helper()?.minutes ? ` · ${helper().minutes} min` : ""}`}</span></text>
          <text wrapMode="none" fg={c().ink3} onMouseUp={() => context.ui.dialog.clear()}>esc</text>
        </box>
        <text fg={c().ink2} wrapMode="none">{fit(who.topic ?? "", 80)}</text>
      </box>
      <Show when={!talks()}>
        <box>
          <Show when={visit().goal}><Line name="Asked to">{fit(visit().goal, 240)}</Line></Show>
          <Line name="Last said">{visit().last ? `${visit().last.at ? `${when(visit().last.at)}  ` : ""}${fit(visit().last.text, 400)}` : "Nothing yet"}</Line>
          <Show when={visit().asks}><Line name="Waits for" tone={c().amberText}>{`${visit().asks} · Enter opens it`}</Line></Show>
          <Show when={wroteTo(messages())}>{(n) => <Line name="From you">{`${n()} ${n() === 1 ? "message" : "messages"}`}</Line>}</Show>
        </box>
        <Show when={draft()}><text fg={c().amberText} wrapMode="none">{fit(`Not sent: ${draft()}`, 80)}</text></Show>
        <text fg={c().ink3} wrapMode="none">
          <span style={{ fg: c().info }}>t</span>{working() ? ` write to ${them}` : ` ${them} has ended: write to VECTOR about it`}{"   "}<span style={{ fg: c().info }}>Enter</span>{" open the session   "}<span style={{ fg: c().info }}>Esc</span>{" back"}
        </text>
      </Show>
      <Show when={talks()}>
        <box backgroundColor={c().s2} paddingLeft={1} paddingRight={1}>
          <text wrapMode="none" fg={to() === "helper" ? c().info : c().accentText}><b>{to() === "helper" ? `To ${them}` : "To VECTOR"}</b><span style={{ fg: c().ink3 }}>{to() === "helper" ? " · read at its next step" : ` · about ${who.short}'s work`}</span></text>
          <textarea
            ref={(box) => { setArea(box); setTimeout(() => { if (box.isDestroyed) return; box.focus(); box.gotoBufferEnd?.() }, 1) }}
            initialValue={draft() ?? ""} placeholder={to() === "helper" ? `What should ${them} know?` : "What should VECTOR do about it?"}
            minHeight={2} maxHeight={8} wrapMode="word" textColor={c().ink} focusedTextColor={c().ink} placeholderColor={c().ink3} cursorColor={c().ink}
          />
        </box>
        <Show when={note()}><text fg={c().amberText} wrapMode="word">{note()}</text></Show>
        <text fg={c().ink3} wrapMode="none"><span style={{ fg: c().info }}>Enter</span>{" send   "}<span style={{ fg: c().info }}>Shift+Enter</span>{" new line   "}<span style={{ fg: c().info }}>Esc</span>{" keep it and go back"}</text>
      </Show>
    </box>
  )
}

// Visits to helpers: { open(id), draft(id) }. Drafts are kept on this computer, by helper.
function helperVisits(context) {
  const [store, update] = context.storage.store("ghost.visits", { initial: { drafts: {} } })
  const draft = (id) => store.drafts?.[id] ?? null
  const keep = (id, text) => void ((draft(id) ?? "") !== text && update((all) => { all.drafts = keepDraft(JSON.parse(JSON.stringify(all.drafts ?? {})), id, text) }))
  const open = (id) => {
    context.ui.dialog.show(() => <Visit context={context} id={id} draft={draft} keep={keep} />)
    context.ui.dialog.set({ size: "large" })
  }
  async function choose() {
    const route = context.ui.router.current()
    const id = route.type === "session" ? route.sessionID : null
    if (id && context.data.session.get(id)?.parentID) return open(id)
    const helpers = helpersOf(context, id, { now: Date.now(), claims: new Map() }).filter((helper) => context.data.session.get(helper.id))
    if (!helpers.length) return context.ui.toast.show({ title: "Crew", message: "No helper has worked for this session yet", variant: "info", duration: 4000 })
    const order = [...helpers].sort((a, b) => active(b) - active(a) || (b.ended ?? 0) - (a.ended ?? 0))
    if (order.filter(active).length === 1) return open(order[0].id)
    const chosen = await context.ui.dialog.select({ title: "Visit a helper", options: order.map((helper) => ({ title: helper.short, value: helper.id, description: helper.topic ?? helper.task?.title ?? "", footer: helper.state, category: active(helper) ? "Working" : "Ended" })) })
    if (chosen) open(chosen)
  }
  context.keymap.layer(() => ({ mode: "global", commands: [
    { id: "ghost.crew.visit", bind: "<leader>d", title: "Crew: visit a helper, or write to it", group: "ghost", palette: true, run: () => void choose() },
  ] }))
  return { open, draft }
}

// The heading of a section of the side bar: a click folds it or opens it, and it says so under the pointer, with its key.
function Heading(props) {
  const [over, hover] = createSignal(false)
  const words = () => (over() ? `${props.collapsed ? "open" : "fold"} · ${props.bind}` : props.words)
  return (
    <box onMouseUp={props.toggle} onMouseOver={() => hover(true)} onMouseOut={() => hover(false)} backgroundColor={over() ? props.c.s2 : undefined}>
      <text fg={props.c.ink} wrapMode="none">
        <b>{`${props.collapsed ? "▸" : "▾"} ${props.title}`}</b>
        <span style={{ fg: over() ? props.c.info : props.c.ink3 }}>{` · ${words()}`}</span>
      </text>
    </box>
  )
}

// A line that opens something, or folds it again.
function FoldLine(props) {
  const [over, hover] = createSignal(false)
  return (
    <box onMouseUp={props.toggle} onMouseOver={() => hover(true)} onMouseOut={() => hover(false)} backgroundColor={over() ? props.c.s2 : undefined}>
      <text fg={over() ? props.c.ink : props.c.ink3} wrapMode="none">{props.children}</text>
    </box>
  )
}

const RAIL = 37 // the side bar's columns
const cutTo = (value, width) => (Bun.stringWidth(value) <= width ? value : `${value.slice(0, width - 1).trimEnd()}…`)

// One helper: its mark, name and state, and what it is on: under its name while it works, beside it afterwards where both fit.
function Helper(props) {
  const c = () => props.c
  const { short, topic, state, mark, minutes, stuck } = props.helper
  const [over, hover] = createSignal(false)
  // One that still waits in line has no session to look into yet.
  const there = () => Boolean(props.context.data.session.get(props.helper.id))
  const at = state === "working" || state === "waiting"
  const below = topic && (at || Bun.stringWidth(`${short} · ${topic} ${state}`) > RAIL - 2)
  const tone = { working: c().info, waiting: c().amberText, failed: c().red, "out of time": c().amberText, "got nowhere": c().amberText, stopped: c().ink3, done: c().done }[state]
  return (
    <box onMouseUp={() => there() && props.visits.open(props.helper.id)} onMouseOver={() => hover(there())} onMouseOut={() => hover(false)} backgroundColor={over() ? c().s2 : undefined}>
      <text fg={c().ink3} wrapMode="none">
        <Mark context={props.context} mark={mark} />
        <span style={{ fg: at ? c().ink : c().ink2 }}>{` ${short}${topic && !below ? ` · ${topic}` : ""}`}</span>
        <span style={{ fg: tone }}>{` ${state}`}</span>
        {minutes ? ` ${minutes} min` : ""}
        <Show when={props.visits.draft(props.helper.id)}><span style={{ fg: c().amberText }}> · draft</span></Show>
      </text>
      <Show when={below}><text fg={at ? c().ink2 : c().ink3} wrapMode="none">{`  ${topic}`}</text></Show>
      <Show when={stuck}><text fg={c().amberText} wrapMode="none">{`  no progress for ${stuck} min`}</text></Show>
    </box>
  )
}

// sidebar.content: the Lead, then the helpers under the task they work for (lib/crew.js says who shows and what folds).
function Crew(props) {
  const c = () => colours(props.context)
  const [now, tick] = createSignal(Date.now())
  const timer = setInterval(() => tick(Date.now()), 30_000)
  onCleanup(() => clearInterval(timer))
  const root = createMemo(() => props.sessionID && props.context.data.session.root(props.sessionID))
  const count = createMemo(() => crewOf(props.context, props.sessionID).length)
  // Who took which task of the Lead's list, read again when a helper joins and with the clock.
  const claims = createMemo(() => {
    count(), now()
    return root() && process.env.GHOST_EVENTS ? claimsIn(readEvents(process.env.GHOST_EVENTS, root(), { limit: Infinity }).events) : new Map()
  })
  const helpers = createMemo(() => helpersOf(props.context, props.sessionID, { now: now(), claims: claims() }))
  const [open, setOpen] = createSignal(new Set())
  const turn = (key) => setOpen((keys) => {
    const next = new Set(keys)
    if (!next.delete(key)) next.add(key)
    return next
  })
  const lines = createMemo(() => crewLines(helpers(), { now: now(), by: props.by, open: open(), room: props.room(), jobName: (job) => getJob(job)?.name ?? job }))
  const lead = whoOf(null)
  const fold = (line) => `${line.open ? "▾" : "▸"} ${line.words}`
  return (
    <box flexShrink={0}>
      <Heading c={c()} title="Crew" words={crewWords(helpers(), props.collapsed)} collapsed={props.collapsed} toggle={props.toggle} bind="ctrl+x k" />
      <Show when={!props.collapsed}>
        <text fg={c().ink3} wrapMode="none">
          <Mark context={props.context} mark={lead.mark} />
          <span style={{ fg: c().ink }}>{` ${lead.name}`}</span>
        </text>
        <For each={lines()}>
          {(line) => {
            if (line.kind === "helper") return <Helper context={props.context} c={c()} visits={props.visits} {...line} />
            if (line.kind === "task" && !line.words) return <text fg={c().accentText} wrapMode="none">{cutTo(line.title, RAIL)}</text>
            if (line.kind === "more") return <FoldLine c={c()} toggle={() => turn(line.key)}>{`  ${fold(line)}`}</FoldLine>
            if (line.kind === "over") return <FoldLine c={c()} toggle={() => turn(line.key)}>{fold(line)}</FoldLine>
            // The task's name is what matters: the count gets shorter before it does.
            const words = [line.words, ...line.short].find((some) => Bun.stringWidth(`${line.title} · ${some}`) <= RAIL - 2) ?? line.short.at(-1)
            return (
              <FoldLine c={c()} toggle={() => turn(line.key)}>
                {`${line.open ? "▾" : "▸"} `}
                <span style={{ fg: c().ink2 }}>{cutTo(line.title, RAIL - Bun.stringWidth(words) - 5)}</span>
                {` · ${words}`}
              </FoldLine>
            )
          }}
        </For>
      </Show>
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
function usage(writer, width = 12) {
  const fill = bar(writer.used / 100, width).padEnd(width, writer.used == null ? " " : "·")
  if (writer.pace == null) return fill + "?"
  const at = Math.round(writer.pace * width / 100)
  return fill.slice(0, at) + "│" + fill.slice(at)
}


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
    const words = (props.hint ?? "").split(" ")
    const first = []
    while (words.length && Bun.stringWidth([...first, words[0]].join(" ")) <= width) first.push(words.shift())
    return [first.join(" "), fit(words.join(" "), width)].filter(Boolean).map((line) => rail() + line)
  }
  return (
    <box onMouseUp={props.visit} onMouseOver={() => hover(true)} onMouseOut={() => hover(false)} backgroundColor={over() ? props.c.s2 : undefined}>
      {props.children}
      <Show when={over()}>
        <Show when={props.explain} fallback={<For each={lines()}>{(line) => <text fg={props.c.ink2} wrapMode="none">{line}</text>}</For>}>
          <text fg={props.c.ink2} wrapMode="word">{props.explain}</text>
        </Show>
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
            // Names up to 17 wide ("Copilot (lab use)"); the meter gives way so the row stays 36 wide.
            const name = Math.min(17, Math.max(8, ...props.writers.map((one) => Bun.stringWidth(one.label))))
            const meter = Math.max(6, 36 - 10 - name)
            const health = writer.health
            const pace = writer.pace == null ? "unknown" : `${writer.pace}%`
            // Copilot counts credits over a month (the gateway's estimate); the others a share of their week.
            // Short enough for the hover's two lines: "13,350/20,000 credits, est. · pace 67% · resets Jan 1".
            const credits = writer.credits ? `${writer.credits.used.toLocaleString("en")}${writer.credits.limit ? `/${writer.credits.limit.toLocaleString("en")}` : ""} credits${writer.estimate ? ", est." : ""} · ` : ""
            const resets = writer.resetsAt ? ` · resets ${new Date(writer.resetsAt).toLocaleDateString("en", { month: "short", day: "numeric", timeZone: "UTC" })}` : ""
            const lab = writer.scope === "lab" ? " The account's total, editor included, is on GitHub's billing page." : ""
            const hint = `${credits}${writer.credits ? "" : `${writer.benched ? "resting" : health} · `}pace ${pace}${resets}${writer.stale ? " · old reading" : ""}.${lab}`
            const pct = writer.used == null ? "—" : `${Math.round(writer.used)}%`
            if (writer.reported === false)
              return (
                <HoverRow c={c()} explain={`The store has no reading of this plan's use yet.${writer.scope === "lab" ? " The account's total, editor included, is on GitHub's billing page." : ""}`}>
                  <text fg={c().ink3} wrapMode="none">{`${healthMarks.unknown} `}{field(writer.label, name)}{" not reported"}</text>
                </HoverRow>
              )
            return (
              <HoverRow c={c()} explain={hint}>
                <text fg={healthTone(c(), health)} wrapMode="none">
                  {`${healthMarks[health]} `}<span style={{ fg: c().ink2 }}>{field(writer.label, name)}</span>
                  {`▕${usage(writer, meter)}▏ ${pct.padStart(4)}${writer.stale ? "~" : ""}`}
                </text>
              </HoverRow>
            )
          }}
        </For>
      </Show>
    </box>
  )
}

const NO_ROUND = "VECTOR hasn't gone a round yet"
// What VECTOR last did, in its own words, whole sentences, about three lines of the 36; a click opens the whole record.
function VectorLine(props) {
  const newest = () => props.vector?.lines[0]
  return (
    <Show when={props.vector}>
      <HoverRow c={props.c} visit={props.visit} hint={`${newest()?.at ? `${clock(newest().at)} · ` : ""}Click, or /vector, for all of it and why`}>
        <text fg={props.c.ink} wrapMode="none"><b>VECTOR</b></text>
        <text fg={props.c.ink2} wrapMode="word">{fit(wholeSentences(newest()?.text ?? NO_ROUND, 104), 240)}</text>
      </HoverRow>
    </Show>
  )
}

const showVector = (context, folder, sessionID) => context.ui.router.navigate({ type: "plugin", name: "ghost.vector", data: { folder, sessionID } })

// The lab's fleet as three ghosts: running, waiting for a machine, free; under them what the waiting ones wait for. All of
// one report, whose time stands beside the heading. Too old a report: three blank ghosts and "unknown".
const FACES = [
  { key: "running", hint: "Runs of the lab's ghosts that have started: work, reviews and scheduled jobs. Click for the ghosts at work." },
  { key: "waiting", hint: "Runs handed out that no machine has started yet. Click for everything that holds work, and what frees it." },
  { key: "free", hint: "Places for work that nobody holds. Click for what keeps work from starting." },
]
function LabFleet(props) {
  const c = () => props.c
  const dims = useTerminalDimensions()
  const [now, setNow] = createSignal(Date.now())
  const timer = setInterval(() => setNow(Date.now()), 30_000)
  onCleanup(() => clearInterval(timer))
  const faces = createMemo(() => props.fleet?.(now()) ?? null)
  const [over, hover] = createSignal(null)
  const tone = (key) => (!faces().known ? c().ink3 : { running: c().done, waiting: faces().waiting ? c().amberText : c().ink3, free: c().ink3 }[key])
  const words = ({ key }) => `${faces()[key] === null ? "?" : number(faces()[key])} ${key}`
  const drawn = () => dims().height >= 44
  const shells = () => Math.min(faces().shells ?? 0, faces().running ?? 0)
  return (
    <Show when={faces()}>
      <box marginBottom={1}>
        <box flexDirection="row" justifyContent="space-between">
          <text fg={c().ink} wrapMode="none"><b>Lab fleet</b></text>
          <text fg={faces().known ? c().ink3 : c().amberText} wrapMode="none">{`${faces().known ? "report" : "last report"} ${when(faces().at)}`}</text>
        </box>
        <box flexDirection="row">
          <For each={FACES}>{(face) => (
            <box width={12} flexShrink={0} backgroundColor={over() === face.key ? c().s2 : undefined} onMouseOver={() => hover(face.key)} onMouseOut={() => hover((key) => key === face.key ? null : key)} onMouseUp={() => props.visit(face.key === "running" ? "ghost.fleet" : "ghost.holds")}>
              <Show when={drawn()}><For each={faceLines(faces().known ? face.key : "blank")}>{(line) => <text fg={tone(face.key)} wrapMode="none">{` ${line}`}</text>}</For></Show>
              <text fg={tone(face.key)} wrapMode="none">{centred(fit(words(face), 12), 11)}</text>
            </box>
          )}</For>
        </box>
        <Show when={!faces().known}><text fg={c().ink2} wrapMode="none">Unknown now: the report is too old</text></Show>
        <For each={faces().for.slice(0, 3)}>{({ words, count }) => (
          <text fg={c().ink2} wrapMode="none"><span style={{ fg: c().amberText }}>↳ </span>{field(`for ${words}`, 29)}<span style={{ fg: c().amberText }}>{number(count).padStart(5)}</span></text>
        )}</For>
        <Show when={shells()}><text fg={c().ink3} wrapMode="none">{fit(`${number(shells())} of the running ${shells() === 1 ? "waits" : "wait"} for a shell`, 36)}</text></Show>
        <Show when={over()} keyed>{(key) => <text fg={c().ink2} wrapMode="word">{FACES.find((face) => face.key === key).hint}</text>}</Show>
      </box>
    </Show>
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
  const status = () => over() ? (props.collapsed ? "open" : "fold") : props.collapsed ? summary(state()) : ""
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
            <text fg={c().ink2} wrapMode="word">{state().why}</text>
            <Show when={state().at}>{(at) => <text fg={c().amberText} wrapMode="none">{`As of ${clock(at())}`}</text>}</Show>
          </Show>
          <Show when={state().view}>
            {(view) => <box><LabFleet c={c()} fleet={view().fleet} visit={(name) => props.context.ui.router.navigate({ type: "plugin", name, data: { folder: folder(), sessionID: props.sessionID } })} /><VectorLine c={c()} vector={view().vector} visit={() => showVector(props.context, folder(), props.sessionID)} /><Pipeline c={c()} view={view()} /><Writers c={c()} writers={view().writers} /></box>}
          </Show>
        </Show>
      </box>
    </Show>
  )
}

const workMark = "◉"
const stepsHint = STEPS.map((step) => step.label).join(" → ")
const noWork = { state: "off", items: [] }
function workTitle(item) {
  const title = (item.title ?? "").replace(/\b(?:[A-Z][A-Z0-9]{0,11}-\d+|bld_[\w-]+)\b/g, "").replace(/^\s*[:·–—-]\s*/, "")
  return fit(title, Infinity) || ({ builder: "Builder", pr: "Pull request" }[item.kind] ?? "Ticket")
}

// The composer, sidebar and Tickets share one message scan and one change listener per root.
// `told(session, item)`: whether that item's change is a line on the screen already ("Catch up"); it pops up no second time.
function workTracker(context, told) {
  const sessions = context.data.session
  const feeds = new Map()
  function track(root, folder) {
    const feed = createWorkFeed({ folder })
    const synced = new Set()
    const [state, setState] = createSignal(noWork)
    // `started`: what the session's own messages say it started, whatever the store says or doesn't.
    const [started, setStarted] = createSignal([])
    feed.onChange((item, change) => {
      const blocked = change.kind === "blocked"
      const words = blocked ? `blocked: ${fit(change.words, Infinity)}` : change.kind
      // After this reading is drawn.
      setTimeout(() => {
        if (!told(root, item)) context.ui.toast.show({ title: `${workMark} Work I started`, message: `${workTitle(item)} · ${words}`, variant: blocked ? "error" : "success", duration: 6000 })
      })
    })
    const start = () => createRoot((dispose) => {
      onCleanup(feed.subscribe(setState))
      createEffect(() => {
        const lists = sessions.family(root).map((id) => {
          if (!synced.has(id)) {
            synced.add(id)
            void sessions.message.sync(id).catch(() => synced.delete(id))
          }
          return sessions.message.list(id) ?? []
        })
        const items = sessionWork(lists)
        setStarted(items)
        untrack(() => feed.follow(items))
      })
      return dispose
    })
    return { folder, state, started, refresh: feed.refresh, users: 0, start }
  }
  return function useWork(sessionID) {
    const [current, setCurrent] = createSignal()
    const root = createMemo(() => sessionID() && sessions.root(sessionID()))
    const folder = createMemo(() => root() && sessions.get(root())?.location?.directory)
    createEffect(() => {
      const id = root(), where = folder()
      if (!id || !where) return setCurrent(undefined)
      if (feeds.get(id)?.folder !== where) feeds.set(id, track(id, where))
      const entry = feeds.get(id)
      if (entry.users === 0) entry.stop = untrack(entry.start)
      entry.users++
      setCurrent(entry)
      onCleanup(() => {
        entry.users--
        if (!entry.users) entry.stop()
      })
    })
    return Object.assign(() => current()?.state() ?? noWork, { started: () => current()?.started() ?? [], refresh: () => void current()?.refresh() })
  }
}

function workWords(status) {
  const detail = status.detail?.toLowerCase() === status.label.toLowerCase() ? null : status.detail
  return fit(status.blocked || detail || (status.waiting ? "waiting" : ""), Infinity)
}

function WorkRail(props) {
  const s = props.status
  const at = Math.max(0, STEPS.findIndex((step) => step.key === s.step))
  const live = s.step === "live"
  const done = live ? STEPS.length : at
  const tone = () => s.blocked ? props.c.red : live ? props.c.done : s.waiting ? props.c.amberText : props.c.info
  const mark = s.blocked ? healthMarks.blocked : s.waiting ? "…" : workMark
  return (
    <span style={{ fg: tone() }}>
      <span style={{ fg: props.c.done }}>{healthMarks.healthy.repeat(done)}</span>
      {live ? "" : mark}<span style={{ fg: props.c.ink3 }}>{"○".repeat(STEPS.length - at - 1)}</span>
      <b>{`  ${s.label}`}</b>
      <span style={{ fg: s.blocked || s.waiting ? tone() : props.c.ink2 }}>{props.detail ? ` · ${fit(props.detail, props.width - STEPS.length - 5 - Bun.stringWidth(s.label))}` : ""}</span>
    </span>
  )
}

function WorkEntry(props) {
  const { item } = props
  const s = item.status
  const words = workWords(s)
  const below = s.blocked || Bun.stringWidth(`${s.label} · ${words}`) + STEPS.length + 2 > 36
  const hint = [workTitle(item), stepsHint, [s.label, words].filter(Boolean).join(" · ")].join("\n")
  return (
    <HoverRow c={props.c} explain={hint} visit={() => props.visit(item.open)}>
      <text fg={props.c.ink} wrapMode="none">{fit(workTitle(item), 36)}</text>
      <text wrapMode="none"><WorkRail c={props.c} status={s} detail={!below && words} width={36} /></text>
      <Show when={below}>
        <text fg={s.blocked ? props.c.red : s.waiting ? props.c.amberText : props.c.ink2} wrapMode={s.blocked ? "none" : "word"}>{`  ${s.blocked ? "!" : "↳"} ${fit(words, s.blocked ? 32 : 64)}`}</text>
      </Show>
    </HoverRow>
  )
}

function WorkStarted(props) {
  const c = () => colours(props.context)
  const state = props.useWork(() => props.sessionID)
  const items = () => state().items
  const live = () => items().filter((item) => item.status.step === "live").length
  const blocked = () => items().filter((item) => item.status.blocked).length
  const unavailable = () => state().state === "unavailable"
  const [over, hover] = createSignal(false)
  const visit = ticketVisitor(props.context)
  const [open, setOpen] = createSignal(new Set())
  const turn = (key) => setOpen((keys) => { const next = new Set(keys); if (!next.delete(key)) next.add(key); return next })
  const lines = createMemo(() => workLines(items(), { words: (item) => workWords(item.status), open: open() }))
  return (
    <Show when={items().length || unavailable()}>
      <box flexShrink={0} marginTop={1}>
        <box onMouseUp={props.toggle} onMouseOver={() => hover(true)} onMouseOut={() => hover(false)} backgroundColor={over() ? c().s2 : undefined}>
          <text fg={c().ink} wrapMode="none">
            <b>{props.collapsed ? "▸ Work I started" : "▾ Work I started"}</b>
            <span style={{ fg: c().ink3 }}>{` · ${number(items().length)}`}</span>
            <span style={{ fg: c().info }}>{over() ? props.collapsed ? " · open · ctrl+x j" : " · fold · ctrl+x j" : ""}</span>
            <Show when={props.collapsed && !over()}>
              <span style={{ fg: c().done }}>{live() ? ` · ${number(live())} live` : ""}</span>
              <span style={{ fg: c().red }}>{blocked() ? ` · ! ${number(blocked())}${live() ? "" : " blocked"}` : ""}</span>
            </Show>
          </text>
        </box>
        <Show when={unavailable()}>
          <text fg={c().amberText}>company view unavailable</text>
          <text fg={c().ink2} wrapMode="word">{state().why}</text>
          <Show when={state().at}>{(at) => <text fg={c().amberText}>{`As of ${clock(at())}`}</text>}</Show>
        </Show>
        <Show when={!props.collapsed}>
          <For each={lines()}>{(line) => {
            if (line.kind === "item") return <WorkEntry item={line.item} c={c()} visit={visit} />
            if (line.kind === "group") return <text fg={c().ink2} wrapMode="none">{fit(line.words, 36)}</text>
            if (line.kind === "more") return <FoldLine c={c()} toggle={() => turn(line.key)}>{line.open ? "  − less" : `  + ${line.count} more`}</FoldLine>
            return (
              <HoverRow c={c()} explain={[workTitle(line.item), stepsHint].join("\n")} visit={() => visit(line.item.open)}>
                <text fg={c().ink} wrapMode="none">{`  ${fit(workTitle(line.item), 34)}`}</text>
              </HoverRow>
            )
          }}</For>
        </Show>
      </box>
    </Show>
  )
}

const ticketMarks = { started: workMark, now: "▶", waiting: "◇", not_yet: "◷" }
const groupTone = (c, key) => ({ started: c.info, now: c.done, waiting: c.amberText, not_yet: c.ink2 })[key]
const moverTone = (c, mover) => ({
  ghost: c.info, reviewer: c.info, schedule: c.info, queue: c.ink2, ticket: c.ink3,
  founder: c.amberText, vector: c.accentText, builder: c.amberText, doctor: c.amberText,
})[mover] ?? c.ink2

// Keep the count and the unlisted remainder together, even for movers with no listed cards.
function ticketRows(groups, items) {
  const rows = []
  const cards = []
  const starts = []
  if (items.length) {
    const started = items.map((item) => ({ ...item.open, work: item, title: workTitle(item), waitsFor: [item.status.label, workWords(item.status)].filter(Boolean).join(" · ") }))
    groups = [{ key: "started", title: "Started here", total: started.length, cards: started }, ...groups]
  }
  for (const group of groups) {
    const sections = group.movers ?? [group]
    const listed = sections.reduce((sum, part) => sum + part.cards.length, 0)
    rows.push({ group, listed })
    if (listed) starts.push(cards.length)
    for (const part of sections) {
      if (group.movers) rows.push({ group: part, listed: part.cards.length })
      for (const card of part.cards) {
        const row = { card, index: cards.length, key: card.work?.key ?? card.route ?? card.url ?? card.title }
        rows.push(row)
        cards.push(row)
      }
    }
  }
  return { rows, cards, starts }
}

function TicketHeader(props) {
  const { group, listed } = props.row
  const sub = !group.key
  const tone = () => sub ? moverTone(props.c, group.mover) : groupTone(props.c, group.key)
  const label = sub ? `  ╰─ ${group.who}` : ` ${ticketMarks[group.key]} ${group.title}`
  const more = group.total > listed ? `+${group.total - listed} more  ` : ""
  const count = number(group.total).padStart(5)
  const rule = () => "─".repeat(Math.max(0, props.width - Bun.stringWidth(label + more + count) - 3))
  return (
    <text height={1} flexShrink={0} backgroundColor={sub ? undefined : props.c.s2} fg={tone()} wrapMode="none">
      <b>{label}</b><span style={{ fg: props.c.ink3 }}>{` ${rule()} `}</span>
      <span style={{ fg: props.c.ink2 }}>{more}</span><b>{count}</b>
    </text>
  )
}

function TicketRow(props) {
  const { card, index } = props.row
  const crew = card.ghost && getJob(card.ghost) ? `${markOf(card.ghost).glyph} ${displayName(card.ghost)}` : ""
  const next = card.work ? "" : ` → ${card.next}`
  const c = () => props.c
  const tone = () => moverTone(c(), card.mover)
  const active = () => props.selected === index
  const glow = card.mover === "founder" || card.mover === "vector"
  const stateWidth = () => props.width - 6 - Bun.stringWidth(crew)
  return (
    <box id={`ticket-${index}`} height={2} flexShrink={0}
      backgroundColor={active() ? c().s2 : props.over ? c().s3 : undefined}
      onMouseOver={() => props.hover(props.row)} onMouseOut={() => props.hover(null)}
      onMouseUp={() => props.click(props.row)}>
      <text fg={c().ink} wrapMode="none">
        <span style={{ fg: active() ? c().accentText : c().ink3 }}>{active() ? "▌  " : "│  "}</span>
        {field(card.title, props.width - Bun.stringWidth(next) - 4)}
        <span style={{ fg: tone() }}>{glow ? <b>{next}</b> : next}</span>
      </text>
      <text fg={c().ink2} wrapMode="none">
        <span style={{ fg: active() ? c().accentText : c().ink3 }}>{active() ? "▌  " : "│  "}</span>
        {card.work ? <WorkRail c={c()} status={card.work.status} detail={workWords(card.work.status)} width={props.width - 4} /> : (
          <span>{field(card.state ?? "—", stateWidth())}{"  "}<span style={{ fg: c().ink2 }}>{crew}</span></span>
        )}
      </text>
    </box>
  )
}

// Opens a card (or a work item's { url, route }); when nothing could open it, now or later, its address is copied
// rather than shown (it holds the session's id).
function ticketVisitor(context) {
  const open = opener()
  const said = (address) => {
    const copied = address && context.renderer?.copyToClipboardOSC52?.(address)
    const message = !address ? "This card has no page to open" : copied ? "No browser here: its address is copied" : "No browser here, and this terminal can't take a copy"
    context.ui.toast.show({ title: "Tickets", message, variant: "info", duration: 6000 })
  }
  return (card) => {
    void open(card, { late: said }).then(({ opened, address }) => {
      if (!opened) said(address)
    })
  }
}

function Tickets(props) {
  const { context, feed, close } = props
  const c = () => colours(context)
  const dims = useTerminalDimensions()
  const width = () => Math.max(48, dims().width - 4)
  const [state, setState] = createSignal(feed.get())
  onCleanup(feed.subscribe(setState))
  const groups = createMemo(() => state().tickets?.groups ?? [])
  const work = props.useWork(() => props.sessionID)
  const model = createMemo(() => ticketRows(groups(), work().items))
  const peak = () => Math.max(1, ...groups().map((g) => g.total ?? 0))
  const meter = () => Math.min(24, Math.max(4, Math.floor(width() / 3) - 20))
  const [cursor, select] = createSignal({ index: 0 })
  const [over, hover] = createSignal(null)
  const selected = createMemo(() => {
    const { cards } = model()
    const current = cards[cursor().index]
    if (current?.key === cursor().key) return current
    return cards.find((row) => row.key === cursor().key) ?? current ?? cards.at(-1)
  })
  // The selection follows its card, not its place: a refresh that adds or removes cards above it, or takes it away,
  // leaves Enter on the card shown as selected.
  createEffect(() => {
    const now = selected()
    if (now && now.key !== cursor().key) select({ index: now.index, key: now.key })
  })
  const index = () => selected()?.index ?? 0
  const detail = () => (over() ?? selected())?.card
  // Opened for one group (a pile of /fleet): its first card, once the cards are there.
  let wanted = props.focus
  let placing
  onCleanup(() => clearTimeout(placing))
  createEffect(() => {
    if (!wanted || !state().tickets) return
    const { rows } = model()
    const at = rows.findIndex((row) => row.group && [row.group.mover, row.group.key].includes(wanted))
    const first = rows.slice(at + 1).find((row) => row.card)
    wanted = null
    if (at < 0 || !first) return
    select({ index: first.index, key: first.key })
    // Once the list is laid out: the group's first card near the top, with what follows it below.
    placing = setTimeout(() => {
      const last = Math.min(model().cards.length - 1, first.index + page() - 3)
      for (const index of [last, first.index]) list?.scrollChildIntoView(`ticket-${index}`, { inset: 2 })
    }, 60)
  })
  let list
  let clicked
  createEffect(() => {
    dims()
    if (selected()) list?.scrollChildIntoView(`ticket-${index()}`, { inset: 2 })
  })
  createEffect(() => {
    model()
    hover(null)
    clicked = null
    if (state().state === "off") props.off()
  })
  function move(to) {
    hover(null)
    clicked = null
    const { cards } = model()
    if (cards.length) select(cards[Math.max(0, Math.min(cards.length - 1, to))])
  }
  function jump(direction) {
    const { starts } = model()
    const at = starts.findLastIndex((start) => start <= index())
    if (starts.length) move(starts[(at + direction + starts.length) % starts.length])
  }
  const page = () => Math.max(1, Math.floor(((list?.height || dims().height) - 2) / 2))
  const open = ticketVisitor(context)
  function visit() {
    const card = selected()?.card
    if (card) open(card.work?.open ?? card)
  }
  function copy() {
    const card = selected()?.card
    const address = addressOf(card?.work?.open ?? card)
    const renderer = context.renderer
    if (!address || renderer?.isOsc52Supported?.() === false) return
    if (renderer?.copyToClipboardOSC52?.(address)) context.ui.toast.show({ message: "Ticket address copied", variant: "success" })
  }
  function click(row) {
    if (clicked === row && selected() === row) return visit()
    select(row)
    clicked = row
  }
  const keys = {
    up: () => move(index() - 1), k: () => move(index() - 1),
    down: () => move(index() + 1), j: () => move(index() + 1),
    pageup: () => move(index() - page()), pagedown: () => move(index() + page()),
    home: () => move(0), end: () => move(Infinity),
    tab: () => jump(1), "shift+tab": () => jump(-1), return: visit, y: copy, escape: close,
  }
  // OpenCode disposes this layer with the page, including when navigation isn't via Esc.
  context.keymap.layer(() => ({
    mode: "global", priority: 100, enabled: props.isOpen,
    commands: Object.entries(keys).map(([bind, run]) => ({ bind, run })),
  }))
  return (
    <box width="100%" height="100%" paddingX={1} backgroundColor={c().s1}>
      <box flexDirection="row" justifyContent="space-between" height={1} flexShrink={0}>
        <text fg={c().ink}><span style={{ fg: c().accentText }}>{"▐>_▌"}</span><b>{" Tickets"}</b>{` · ${fit(state().view?.name ?? state().company ?? "", width() - 42)}`}</text>
        <text fg={state().state === "unavailable" ? c().amberText : c().ink2}>{state().at ? `${state().state === "unavailable" ? "~ As of" : "Updated"} ${clock(state().at)}` : ""}</text>
      </box>
      <Show when={state().state === "loading"}><text fg={c().ink2}>Reading tickets…</text></Show>
      <Show when={state().state === "unavailable"}>
        <text fg={c().amberText} flexShrink={0}>{`company view unavailable · ${fit(state().why, width() * 2 - 32)}`}</text>
      </Show>
      <Show when={work().state === "unavailable"}>
        <text fg={c().amberText} flexShrink={0}>{`Started here · company view unavailable${work().at ? ` · As of ${clock(work().at)}` : ""} · ${fit(work().why, width() * 2 - 64)}`}</text>
      </Show>
      <Show when={state().tickets}>
        <box flexDirection="row" justifyContent="space-between" height={1} flexShrink={0}>
          <For each={groups()}>{(group) => {
            const fill = () => bar(group.total / peak(), meter())
            return (
              <text fg={groupTone(c(), group.key)} wrapMode="none">
                {`${ticketMarks[group.key]} ${group.title} ${number(group.total).padStart(4)}  ${fill()}`}
                <span style={{ fg: c().ink3 }}>{"·".repeat(meter() - fill().length)}</span>
              </text>
            )
          }}</For>
        </box>
      </Show>
      <scrollbox ref={list} flexGrow={1} flexBasis={0} marginY={1} scrollX={false}>
        <For each={model().rows}>{(row) => row.card
          ? <TicketRow row={row} c={c()} width={width()} selected={index()} over={over() === row} hover={hover} click={click} />
          : <TicketHeader row={row} c={c()} width={width()} />}</For>
      </scrollbox>
      <Show when={detail()}>{(card) => (
        <box flexShrink={0} backgroundColor={c().s2}>
          <text fg={c().ink} wrapMode="none"><b>{` ${fit(card().title, width() - 2)}`}</b></text>
          <text fg={moverTone(c(), card().mover)} wrapMode="none">{` ↳ ${fit(card().waitsFor ?? card().state ?? card().next, width() - 4)}`}</text>
        </box>
      )}</Show>
      <text fg={c().ink2} flexShrink={0} wrapMode="none">
        <span style={{ fg: c().info }}>↑↓ j/k</span>{"  PgUp/Dn  Home/End  Tab/⇧Tab groups  "}
        <span style={{ fg: c().info }}>Enter</span>{" open  y copy  Esc close"}
      </text>
    </box>
  )
}

function registerTickets(context, feedFor, useWork) {
  const { router, toast } = context.ui
  const name = "ghost.tickets"
  const isOpen = () => router.current().type === "plugin" && router.current().name === name
  const off = () => toast.show({ title: "Tickets", message: "No company account configured or this is a personal folder.", variant: "info" })
  function show() {
    if (isOpen()) return
    const previous = router.current()
    const session = previous.type === "session" && context.data.session.get(previous.sessionID)
    const folder = session?.location?.directory ?? context.location?.directory ?? context.data.location.default()?.directory
    if (!folder) return off()
    // subscribe synchronously rechecks the folder, even if there's an old answer in the feed.
    const feed = feedFor(folder)
    const release = feed.subscribe(() => {})
    release()
    if (feed.get().state === "off") return off()
    router.navigate({ type: "plugin", name, data: { folder, previous: previous.type === "session" ? { type: "session", sessionID: previous.sessionID } : { type: "home" } } })
  }
  context.keymap.layer(() => ({ mode: "global", commands: [
    { id: name, title: "Tickets", group: "ghost", palette: true, slash: { name: "tickets" }, run: show },
  ] }))
  return router.register({ name, render: ({ data }) => {
    // Back where it was opened from, by a route made new: the route object kept from then doesn't navigate.
    const close = () => router.navigate(data.back ? { ...data.back } : data.previous?.type === "session" ? { type: "session", sessionID: data.previous.sessionID } : { type: "home" })
    return <Tickets context={context} feed={feedFor(data.folder)} useWork={useWork} sessionID={data.sessionID ?? data.previous?.sessionID} focus={data.focus} isOpen={isOpen} close={close} off={() => { close(); off() }} />
  } })
}

// What the maze and the strip read: the folder's company and this session's own work.
function useFleetData(props) {
  const { context } = props
  const c = () => process.env.NO_COLOR != null ? {} : colours(context)
  const still = () => process.env.GHOST_REDUCED_MOTION === "1" || process.env.REDUCE_MOTION != null ||
    context.config?.animations === false || context.config?.["prefers-reduced-motion"] === true
  const [state, setState] = createSignal({})
  const folder = createMemo(() => props.folder ?? context.data.session.get(props.sessionID)?.location?.directory)
  createEffect(() => {
    const where = folder()
    if (!where) return setState({})
    onCleanup(untrack(() => props.feedFor(where).subscribe(setState)))
  })
  const work = props.useWork(() => props.sessionID)
  const fleet = createMemo(() => todaysFleet(fleetView({ view: state().view, tickets: state().tickets, work: work().items, most: Infinity })))
  return { c, still, state, work, fleet }
}

function centred(value, size, fill = " ") {
  const spare = Math.max(0, size - Bun.stringWidth(value))
  return fill.repeat(Math.ceil(spare / 2)) + value + fill.repeat(Math.floor(spare / 2))
}

// The fleet in two lines above the prompt: a stop for each step, its count, and a mark for each ghost there. It stands still.
function FleetStrip(props) {
  const [width, resize] = createSignal(70)
  const { c, fleet } = useFleetData(props)
  const peak = createMemo(() => Math.max(1, ...fleet().stops.map((s) => s.count ?? 0)))
  const stop = (i) => fleet().stops[i]
  const stationTone = (i) => stop(i).count === peak() ? c().amberText : c().ink2
  const rail = createMemo(() => {
    const edge = (i) => Math.floor(i * width() / STOPS.length)
    return STOPS.map((one, i) => ({ ...one, size: edge(i + 1) - edge(i) }))
  })
  // The sidebar can change the composer's width independently of terminal resize.
  function measure(box) {
    box.onSizeChange = () => resize(box.width)
  }
  return (
    <box ref={measure} width="100%" height={2} flexShrink={0} flexDirection="row" overflow="hidden">
      <For each={rail()}>{(s, i) => {
        const members = createMemo(() => fleet().ghosts.filter((ghost) => ghost.stop === s.key))
        const shown = () => members().slice(0, members().length > s.size ? Math.max(0, s.size - 1) : s.size)
        const more = () => members().length > s.size
        const spare = () => Math.max(0, s.size - Math.max(1, shown().length + Number(more())))
        const label = () => {
          const n = number(stop(i()).count)
          const room = s.size - n.length - 1
          const short = ["tkt", "write", "PR", "rev", "CI", "line", "live"][i()]
          const name = room > s.label.length ? s.label : short.slice(0, Math.max(1, room - 1))
          return centred((room < 1 ? n : `${name} ${n}`).slice(0, s.size), s.size)
        }
        return (
          <box width={s.size} flexShrink={0}>
            <text fg={c().ink3} wrapMode="none">
              {"━".repeat(Math.ceil(spare() / 2))}
              <For each={shown()} fallback={<span style={{ fg: stationTone(i()) }}>●</span>}>{(ghost) => (
                <span style={{ fg: ghost.blocked ? c().red : c()[markOf(ghost.job).tone] ?? c().ink2, bold: ghost.mine }}>{ghost.blocked ? "!" : ghost.stop === "live" ? "✦" : ghost.waiting ? "…" : "▟"}</span>
              )}</For>
              {more() ? "+" : ""}{"━".repeat(Math.floor(spare() / 2))}
            </text>
            <text fg={stationTone(i())} wrapMode="none">{label()}</text>
          </box>
        )
      }}</For>
    </box>
  )
}

// One ghost by its job: "Builder · Max", or only the name where there is little room.
const whoIs = (ghost, short = false) => !ghost.job || !getJob(ghost.job) ? "Ghost" : short ? getJob(ghost.job).character ?? displayName(ghost.job) : displayName(ghost.job)
const lookedAt = (at) => {
  const day = new Date(at)
  return day.toDateString() === new Date().toDateString() ? clock(at) : `${day.toLocaleDateString([], { weekday: "short" }).toUpperCase()} ${clock(at)}`
}
const WALK_MS = 180 // one room of a ghost's one way
const samePart = (a, b) => a.text === b.text && a.tone === b.tone && a.bg === b.bg && a.bold === b.bold

// The /fleet page: the fleet as a maze (packages/company maze.js draws it), with what waits piled up on the left; in words
// under 120 columns or 36 lines, and for whoever switches the picture off. It moves only when something moved: a ghost goes its one way
// from the room of the last look to the one it stands in now, and stands still there.
function Fleet(props) {
  const { context } = props
  const dims = useTerminalDimensions()
  const { c, still, state, work, fleet } = useFleetData(props)
  const [picked, select] = createSignal(null)
  const [over, hover] = createSignal(null)
  const [here, setHere] = createSignal(true) // the terminal has the focus, or doesn't say
  const [look, setLook] = createSignal(null) // the last look: { at, places }
  const piles = createMemo(() => pilesOf(state()))
  const parked = () => parkedOf(state().tickets)
  const moves = createMemo(() => movedSince(look()?.places, fleet()))

  // The last look is the one kept when this one began; what is seen now is kept for the next.
  const kept = () => JSON.parse(JSON.stringify(props.look.companies?.[state().company] ?? null))
  let begun = null
  let left = null
  const read = () => state().state === "ok" && !["loading", "unavailable"].includes(work().state)
  createEffect(() => {
    if (!read() || !here()) return
    const company = state().company
    if (begun !== company) {
      begun = company
      setLook(untrack(kept))
    }
    const places = placesOf(fleet())
    untrack(() => props.update((draft) => { draft.companies = { ...draft.companies, [company]: { at: Date.now(), places } } }))
  })
  const blur = () => {
    left = Date.now()
    setHere(false)
  }
  const focus = () => {
    // Back after a while: that was another look.
    if (left && Date.now() - left >= AWAY) {
      begun = null
      gone.clear()
    }
    left = null
    setHere(true)
  }
  context.renderer.on("focus", focus)
  context.renderer.on("blur", blur)
  onCleanup(() => {
    context.renderer.off("focus", focus)
    context.renderer.off("blur", blur)
  })

  // The one way of each move, once; the timer ends with the last of them.
  const [at, setAt] = createSignal({})
  const gone = new Set()
  let ways = []
  let walking = null
  const stop = () => {
    clearInterval(walking)
    walking = null
    ways = []
    setAt({})
  }
  const step = () => {
    ways = ways.map((one) => ({ ...one, way: one.way.slice(1) })).filter((one) => one.way.length > 1)
    if (ways.length) setAt(Object.fromEntries(ways.map((one) => [one.key, one.way[0]])))
    else stop()
  }
  createEffect(() => {
    const fresh = moves().filter((one) => !gone.has(`${one.ghost.key} ${one.to}`))
    for (const one of fresh) gone.add(`${one.ghost.key} ${one.to}`)
    if (still() || !here() || !props.look.pictures) return untrack(stop)
    if (!fresh.length) return
    const keys = new Set(fresh.map((one) => one.ghost.key))
    ways = [...ways.filter((one) => !keys.has(one.key)), ...fresh.map((one) => ({ key: one.ghost.key, way: wayOf(one.from, one.to) }))]
    setAt(Object.fromEntries(ways.map((one) => [one.key, one.way[0]])))
    walking ??= setInterval(step, WALK_MS)
  })
  onCleanup(() => clearInterval(walking))

  const known = (key) => key && (piles().some((one) => one.key === key) || (key === "parked" && parked()) || /^room:/.test(key) || fleet().ghosts.some((one) => `ghost:${one.key}` === key))
  // Until something is picked: a blocked ghost, else the largest pile, else the first room.
  const selected = createMemo(() => {
    if (known(picked())) return picked()
    const blocked = fleet().ghosts.find((one) => one.blocked)
    return blocked ? `ghost:${blocked.key}` : piles()[0]?.key ?? "room:ticket"
  })
  const away = () => [state(), work()].find((one) => one.state === "unavailable")
  const empty = () => state().state === "loading" ? "Reading company…" : !state().state || state().state === "off" ? "No company in this folder" : !state().tickets ? "The store did not answer" : "Nothing waits for anybody"
  const told = () => {
    if (!over() && !picked() && away()) return { tone: "amberText", title: `Company view unavailable${away().at ? ` · this is as of ${clock(away().at)}` : ""}`, text: away().why ?? "" }
    return tellOf(known(over()) ? over() : selected(), { fleet: fleet(), piles: piles(), parked: parked(), moves: moves(), who: whoIs })
  }
  const drawn = createMemo(() => mazeScreen({
    width: Math.max(48, dims().width), height: Math.max(16, dims().height), pictures: props.look.pictures,
    fleet: fleet(), piles: piles(), parked: parked(), moves: moves(), at: at(), look: look() && lookedAt(look().at), selected: selected(), told: told(),
    who: whoIs, name: state().view?.name ?? state().company ?? "", updated: state().at ? clock(state().at) : "", stale: Boolean(away()), empty: empty(),
  }))
  // A line that says the same stays the same line: a pointer passing over redraws only what it changes.
  const rows = createMemo((before) => drawn().rows.map((row, i) => (before?.[i]?.length === row.length && row.every((part, n) => samePart(part, before[i][n])) ? before[i] : row)))

  const visit = ticketVisitor(context)
  function open(key) {
    const ghost = fleet().ghosts.find((one) => `ghost:${one.key}` === key)
    if (ghost) {
      const card = ghost.mine ? work().items.find((item) => item.key === ghost.key)?.open :
        state().tickets?.groups.find((group) => group.key === "now")?.cards.find((one) => (one.route ?? one.url) === ghost.key)
      return visit(card ?? {})
    }
    if (key === "parked") return props.go("tickets", "not_yet")
    if (/^pile:/.test(key)) return props.go("tickets", key.slice(5))
    if (/^room:(ticket|writing)$/.test(key)) return props.go("tickets", "now")
    props.go(key === "room:live" ? "throughput" : "holds")
  }
  const pick = (key) => {
    hover(null)
    select(key)
  }
  const go = (way) => pick(nextHit(drawn().hits, selected(), way))
  const keys = {
    up: () => go("up"), down: () => go("down"), left: () => go("left"), right: () => go("right"),
    tab: () => pick(nextPart(drawn().hits, selected())), "shift+tab": () => pick(nextPart(drawn().hits, selected(), -1)),
    return: () => open(selected()), p: () => props.update((draft) => { draft.pictures = !draft.pictures }), s: props.strip, escape: props.close,
  }
  context.keymap.layer(() => ({ mode: "global", priority: 100, enabled: props.isOpen,
    commands: Object.entries(keys).map(([bind, run]) => ({ bind, run })),
  }))
  let page
  const under = (event) => drawn().hits.find((one) => event.x - page.x >= one.x && event.x - page.x < one.x + one.w && event.y - page.y >= one.y && event.y - page.y < one.y + one.h)?.key ?? null
  function click(event) {
    const key = under(event)
    if (!key) return
    // A pile opens its list at once; a ghost or a room is picked first, and opens on the second click.
    const again = key === selected() || /^pile:|^parked$/.test(key)
    pick(key)
    if (again) open(key)
  }
  return (
    <box ref={page} width="100%" height="100%" overflow="hidden" backgroundColor={c().canvas}
      onMouseMove={(event) => hover(under(event))} onMouseOut={() => hover(null)} onMouseUp={click}>
      <For each={rows()}>{(row) => (
        <text height={1} flexShrink={0} wrapMode="none">
          <For each={row}>{(part) => <span style={{ fg: c()[part.tone], bg: part.bg ? c()[part.bg] : undefined, bold: part.bold }}>{part.text}</span>}</For>
        </text>
      )}</For>
    </box>
  )
}

function registerFleet(context, feedFor, useWork, update) {
  const { router } = context.ui
  const name = "ghost.fleet"
  // Whether the picture is wanted, and for each company what the last look saw.
  const [look, updateLook] = context.storage.store("ghost.fleet.look", { initial: { pictures: true, companies: {} } })
  const isOpen = () => router.current().type === "plugin" && router.current().name === name
  function show() {
    if (isOpen()) return
    const current = router.current()
    const sessionID = current.type === "session" ? current.sessionID : undefined
    const session = sessionID && context.data.session.get(sessionID)
    const folder = session?.location?.directory ?? context.location?.directory ?? context.data.location.default()?.directory
    router.navigate({ type: "plugin", name, data: { folder, sessionID } })
  }
  context.keymap.layer(() => ({ mode: "global", commands: [
    { id: name, title: "Fleet", group: "ghost", palette: true, slash: { name: "fleet" }, run: show },
    { id: "ghost.fleet.strip", title: "Fleet strip: show or hide", group: "ghost", palette: true,
      run: () => update((draft) => { draft.visible = !draft.visible }) },
  ] }))
  return router.register({ name, render: ({ data }) => {
    const close = () => router.navigate(data.sessionID ? { type: "session", sessionID: data.sessionID } : { type: "home" })
    const strip = () => { update((draft) => { draft.visible = true }); close() }
    // Another page of ghost's, which comes back here: `focus` is the group of its list to start at.
    const go = (page, focus) => router.navigate({ type: "plugin", name: `ghost.${page}`, data: { folder: data.folder, sessionID: data.sessionID, focus, back: { type: "plugin", name, data: { ...data } } } })
    return <Fleet context={context} folder={data.folder} sessionID={data.sessionID} feedFor={feedFor} useWork={useWork} isOpen={isOpen} close={close} strip={strip} go={go}
      look={look} update={updateLook} />
  } })
}

// A page's way to the store for a folder's company: { store, company, who, get } with the sign-in, read in the
// background. `alive()` is asked after every wait, so a page closed meanwhile sends nothing more.
async function pageStore(folder, alive) {
  const configFile = userConfigFile()
  const placeNow = async () => {
    let config = {}
    try {
      config = JSON.parse(await fs.promises.readFile(configFile, "utf8")) ?? {}
    } catch {}
    return folder ? placeOf({ config, folder }) : null
  }
  const place = await placeNow()
  if (!alive()) return null
  if (!place) throw new Error("no company configured for this folder")
  const { store, company } = place
  const { token, why, who } = await readToken({ configFile })
  if (!alive()) return null
  // ghost.json may have moved the folder while the sign-in was read: the token goes to no store but this one's.
  const still = await placeNow()
  if (!alive() || still?.store !== store || still?.company !== company) return null
  if (!token) throw new Error(why === "expired" ? "sign-in expired" : "sign-in required")
  return { store, company, who, get: async (route) => {
    if (!alive()) throw new Error("page closed")
    return get({ store, token, route })
  } }
}

async function turnBoard(folder, alive) {
  const source = await pageStore(folder, alive)
  if (!source || !alive()) return null
  const { store, company, who, get } = source
  const board = await readBoard({ company, get })
  return { board, store, company, who }
}

const turnTime = new Intl.DateTimeFormat("en", { hourCycle: "h23", hour: "2-digit", minute: "2-digit" })
const turnDate = new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", timeZoneName: "short" })
const turnHolds = { publish: "Publish", merge: "Merge line", pin: "Pin", review: "Review", roll: "Roll-out", check: "Check" }

function highway(turn, width, company, notice) {
  const { rows, lanes, held, now } = turn
  const size = width - 6 // frame and two cells of padding on each side
  const impact = Math.min(30, Math.max(20, Math.floor(width / 4)))
  const track = size - 9 - impact
  const edge = (i) => Math.floor(i * track / lanes.length)
  const span = (text, tone = "ink3") => ({ text, tone })
  const line = (...parts) => {
    const used = parts.reduce((n, part) => n + Bun.stringWidth(part.text), 0)
    return [span("│  "), ...parts, span(" ".repeat(size - used) + "  │")]
  }
  const rule = (left, title, right, tone) => [span(left + "─ "), span(title, tone), span(" " + "─".repeat(width - 5 - Bun.stringWidth(title)) + right)]
  const date = turnDate.formatToParts(now)
  const part = (type) => date.find((p) => p.type === type)?.value
  const zone = part("timeZoneName")
  const stamp = `${part("day")} ${part("month").toUpperCase()}  ${turnTime.format(now)} ${zone}`
  const title = "▐>_▌  NEXT TURN  /  SCHEDULE HIGHWAY"
  const header = [
    [span("╭" + "─".repeat(width - 2) + "╮")],
    line(span(title, "accentText"), span(centred(fit(company, size - title.length - stamp.length - 2), size - title.length - stamp.length), "ink2"), span(stamp, "ink")),
    rule("├", "INBOUND  ↓  3 min / beat    ◆ scheduled   ═ reset   · clear   × last miss", "┤", "ink2"),
  ]
  if (notice) header.push(line(span(fit(notice, size), "amberText")))
  const columns = (render) => lanes.map((lane, i) => {
    const w = edge(i + 1) - edge(i)
    const cell = render(lane)
    const gap = w >= 5 ? " " : ""
    return span(w ? field(cell.text, w - gap.length) + gap : "", cell.tone)
  })
  const labels = columns(({ label }) => span(label, "ink"))
  if (!lanes.length) labels.push(span(field(notice ? "" : "No enabled schedules", track)))
  header.push(line(span(field(zone, 9), "info"), ...labels, span("IMPACT", "info")))

  const body = []
  for (const row of rows) {
    const time = (tone) => span(turnTime.format(row.at) + "    ", tone)
    if (row.now) {
      body.push(line(time("accentText"), span("▸" + centred(" NOW ", track + impact - 2, "━") + "◂", "accentText")))
    }
    for (const event of row.events) {
      const label = fit(event.label.toUpperCase(), track - 8)
      const bar = centred(` ${label} `, track - 2, "═") + "▶ "
      // An event at its own minute, not its beat's.
      body.push(line(span(turnTime.format(event.at) + "    ", "amberText"), span(bar + fit(event.effect, impact), "amberText")))
    }
    // Share the beat, not the cell: keep coincident jobs and resets individually readable.
    const depth = Math.max(row.now || row.events.length ? 0 : 1, ...lanes.map(({ key }) => row.items[key].length))
    for (let i = 0; i < depth; i++) {
      const cells = columns(({ key }) => {
        const item = row.items[key][i]
        if (!item) return span(i ? "" : "·")
        const miss = item.state === "missed"
        return span(`${miss ? "×" : "◆"} ${item.title}`, miss ? "red" : "ink")
      })
      const missed = lanes.some(({ key }) => row.items[key][i]?.state === "missed")
      const note = missed ? span("last miss", "red") : span(!i && row.parallel ? "parallel starts" : "", "info")
      body.push(line(i ? span("         ") : time(missed ? "red" : "ink2"), ...cells, note))
    }
  }
  const counts = Object.entries(turnHolds).map(([key, label]) => `${label} ${number(held[key])}`)
  const gap = Math.min(6, Math.floor((size - counts.join("").length) / (counts.length - 1)))
  const footer = [rule("├", "ON HOLD  /  not released by the clock", "┤", "ink2")]
  const across = gap < 1 ? 3 : counts.length
  for (let i = 0; i < counts.length; i += across) {
    footer.push(line(span(counts.slice(i, i + across).join(" ".repeat(gap < 1 ? 3 : gap)), "ink")))
  }
  footer.push(rule("╰", "↑↓ scroll   Esc back", "╯", "info"))
  return { header, body, footer }
}

function NextTurn(props) {
  const dims = useTerminalDimensions()
  const c = () => colours(props.context)
  const [state, setState] = createSignal({})
  const [now, setNow] = createSignal(Date.now())
  const [schedule, setSchedule] = createSignal({ notice: "Reading schedules…" })
  if (props.folder) onCleanup(untrack(() => props.feedFor(props.folder).subscribe(setState)))
  let closed = false
  async function refresh() {
    setNow(Date.now())
    try {
      const read = await turnBoard(props.folder, () => !closed)
      if (closed || !read) return
      // Only a board read for the company and account the Company feed shows now; another's is never drawn.
      const shown = untrack(state)
      // Shown only for the account the feed shows; otherwise kept aside, and the feed's next word decides (the effect
      // below): shown if it turns out the same, read again once if not. Never read again straight from here, so a
      // sign-in that differs from the feed's can't make the reads go round.
      if (boardFor(shown, read) === "show") setSchedule({ board: read.board, store: read.store, company: read.company, who: read.who })
      else setSchedule({ notice: "Reading schedules…", pending: read, waiting: true })
    } catch (error) {
      if (!closed) setSchedule({ notice: `schedules unavailable: ${error.message || error}` })
    }
  }
  // The feed moved to another company or account: the board shown goes at once, and is read again.
  createEffect(() => {
    const shown = state()
    const board = untrack(schedule)
    const verdict = boardFor(shown, board.board ? board : board.pending)
    // Not known whose yet, signed out or refused: nothing is shown, and a read follows once it is known.
    if (verdict === "wait") {
      if (board.board || board.pending) setSchedule({ notice: shown.state === "loading" ? "Reading schedules…" : "schedules unavailable: not signed in for this company", waiting: true })
      else setSchedule((was) => ({ ...was, waiting: true }))
      return
    }
    if (verdict === "show") {
      if (!board.board) setSchedule({ board: board.pending.board, store: board.pending.store, company: board.pending.company, who: board.pending.who })
      return
    }
    // Another account or company than the board's, or a read the feed has been waiting on.
    if (board.board || board.pending || board.waiting) {
      setSchedule({ notice: "Reading schedules…" })
      void refresh()
    }
  })
  refresh()
  const timer = setInterval(refresh, 60_000)
  onCleanup(() => { closed = true; clearInterval(timer) })

  const turn = createMemo(() => nextTurn({ board: schedule().board, view: state().view, held: state().view?.held ?? [], now: now() }))
  const page = createMemo(() => highway(turn(), Math.max(80, dims().width), state().view?.name ?? state().company ?? "Company", schedule().notice))
  const [offset, scroll] = createSignal(0)
  const capacity = () => Math.max(1, dims().height - page().header.length - page().footer.length)
  const limit = () => Math.max(0, page().body.length - capacity())
  const move = (by) => scroll(Math.max(0, Math.min(limit(), Math.min(offset(), limit()) + by)))
  const lines = createMemo(() => {
    const { header, body, footer } = page()
    const start = limit() - Math.min(offset(), limit())
    return [...header, ...body.slice(start, start + capacity()), ...footer]
  })
  const keys = { up: () => move(1), down: () => move(-1), escape: props.close }
  props.context.keymap.layer(() => ({ mode: "global", priority: 100, enabled: props.isOpen,
    commands: Object.entries(keys).map(([bind, run]) => ({ bind, run })),
  }))
  return (
    <box width="100%" height="100%" backgroundColor={c().s1} overflow="hidden">
      <For each={lines()}>{(parts) => (
        <text height={1} flexShrink={0} wrapMode="none" backgroundColor={parts[1]?.tone === "accentText" ? c().s3 : undefined}>
          <For each={parts}>{(part) => <span style={{ fg: c()[part.tone] }}>{part.text}</span>}</For>
        </text>
      )}</For>
    </box>
  )
}

// Keep the minute grid fixed. A change takes only the last few dots of the preceding
// dwell, never the entire interval between events. Retain the owner for hit testing.
const stageIndex = new Map(LINE_STAGES.map(({ key }, i) => [key, i]))
const dotBits = [[1, 2, 4, 64], [8, 16, 32, 128]]
function stageTracks(graph, stride, blocks, selected) {
  const rows = Array.from({ length: 1 + stride * (LINE_STAGES.length - 1) }, () => Array(61))
  for (const line of graph.lines) {
    function segment(x, y, end, target) {
      const steps = Math.max(1, end - x, Math.abs(target - y))
      const glyph = target === y ? "━" : target > y ? "╲" : "╱"
      for (let i = 0; i <= steps; i++) {
        const dx = Math.round(x + (end - x) * i / steps)
        const dy = Math.round(y + (target - y) * i / steps)
        const row = rows[dy >> 2], col = dx >> 1
        const cell = row[col] ??= { bits: 0, glyph, line }
        cell.bits |= dotBits[dx % 2][dy % 4]
        if (cell.line !== line && cell.glyph !== glyph) cell.glyph = "╳"
        else if (glyph !== "━" && cell.glyph !== "╳") cell.glyph = glyph
        if (line === selected || (cell.line !== selected && line.mine)) cell.line = line
        cell.text = blocks ? cell.glyph : String.fromCharCode(0x2800 + cell.bits)
      }
    }
    let x, y
    for (const point of line.points) {
      const end = Math.floor((point.at - graph.from) / 30000)
      const target = stageIndex.get(point.stage) * stride * 4 + 1
      if (x != null) {
        const bend = Math.max(x, end - Math.min(6, Math.abs(target - y) / 2))
        segment(x, y, bend, y)
        segment(bend, y, end, target)
      }
      x = end
      y = target
    }
    segment(x, y, 121, y)
  }
  return rows
}

function stagePage(graph, width, height, blocks, selected) {
  const { now, lines, company, stages, notice } = graph
  // Rows between stages: as many as fit, one stage interval fewer than there are stages.
  const stride = Math.max(1, Math.min(3, Math.floor((height - 10) / (LINE_STAGES.length - 1))))
  const tracks = stageTracks(graph, stride, blocks, selected)
  const left = 12 + Math.floor((width - 80) / 2)
  const right = width - left - 62
  const span = (text, tone = "ink3", line) => ({ text, tone, line })
  const frame = (...parts) => [span("│"), ...parts, span("│")]
  const rule = (title) => [span("├─ "), span(title, "ink2"), span(" " + "─".repeat(width - 5 - Bun.stringWidth(title)) + "┤")]
  const title = " STAGE LINES  /  LAST HOUR"
  const stamp = `${turnDate.format(now)}  ${turnTime.format(now)} `
  const room = width - 2 - title.length - Bun.stringWidth(stamp)
  const times = Array.from({ length: 5 }, (_, i) => turnTime.format(graph.from + i * 900000)).join("          ")
  const rows = [
    [span("╭" + "─".repeat(width - 2) + "╮")],
    frame(span(title, "accentText"), span(centred(fit(graph.name ?? company, room - 2), room), "ink2"), span(stamp, "ink")),
    rule(`SESSION SAMPLE  /  1 col = 1 min    ${blocks ? "━ dwell  ╲ advance  ╱ retry  ╳ cross" : "⠒ dwell  ⠢ advance  ⠔ retry"}`),
    frame(span(" ".repeat(left - 3) + times, "ink2"), span(" NOW".padEnd(right - 2), "accentText")),
  ]
  // Each stage's count from the Company block's own stages: the queue at Ticket, ghosts at work at Writing; nothing at
  // PR and CI, which the store doesn't count.
  const holds = { ticket: "queued", writing: "working", review: "review", line: "merge", pin: "pin", roll: "roll", publish: "publish", check: "check", live: "live" }
  tracks.forEach((track, y) => {
    const stage = LINE_STAGES[y / stride]
    const hold = stages?.find((s) => s.key === holds[stage?.key])
    const count = number(hold?.count)
    const words = hold ? `${count} ${hold.key === "live" ? "today" : hold.key === "working" ? "at work" : hold.key === "queued" ? "queued" : "held"}` : ""
    const edge = Bun.stringWidth(words) <= right ? words : hold ? count : ""
    const runs = []
    for (let x = 0; x <= 60; x++) {
      const cell = track[x], line = cell?.line
      const text = cell?.text ?? (x % 15 ? " " : "┊")
      if (runs.length && runs.at(-1).line === line) runs.at(-1).text += text
      else runs.push(span(text, line ? markOf(line.ghost).tone : "ink3", line))
    }
    rows.push(frame(span((stage?.label ?? "").padStart(left - 2) + " ", "ink2"), ...runs,
      span(edge.length === right ? edge : " " + field(edge, right - 1), hold?.key === "live" ? "done" : "ink")))
  })
  rows.push(rule("DISPATCH  /  hold totals include sessions off plot"))
  const detail = (text, tone) => frame(span(" " + field(text, width - 4) + " ", tone))
  if (selected) {
    const { ghost, points, mine } = selected
    const job = ghost && getJob(ghost) ? displayName(ghost) : "Ticket"
    const path = points.map(({ stage }, i) => {
      const index = stageIndex.get(stage)
      const retry = i && index < stageIndex.get(points[i - 1].stage)
      return LINE_STAGES[index].label + (retry ? " (retry)" : "")
    }).join(" → ")
    const elapsed = `, ${Math.floor((now - points[0].at) / 60000)} min`
    rows.push(detail(`${lines.indexOf(selected) + 1}/${lines.length}  ${job}${mine ? " · started here" : ""}  /  ${selected.title || "Untitled ticket"}`, markOf(ghost).tone),
      detail(fit(path, width - 4 - elapsed.length) + elapsed, "ink"))
  } else {
    rows.push(detail(notice || "No stage events in the last hour", "amberText"), detail(""))
  }
  rows.push(detail(`↑↓ pick line  ·  Enter open  ·  b ${blocks ? "Braille" : "lines"}  ·  Esc back`, "ink2"), [span("╰" + "─".repeat(width - 2) + "╯")])
  return { rows, left, tracks }
}

function StageLines(props) {
  const dims = useTerminalDimensions()
  const c = () => colours(props.context)
  const [state, setState] = createSignal({ state: "off" })
  if (props.folder) onCleanup(untrack(() => props.feedFor(props.folder).subscribe(setState)))
  const work = props.useWork(() => props.sessionID)
  const same = (a, b) => a.store === b.store && a.company === b.company && a.who === b.who
  const empty = (notice, now = Date.now()) => ({ notice, now, from: now - 3600000, lines: [], company: state().view?.name ?? state().company ?? "Company" })
  const [graph, draw] = createSignal(empty("Reading stages…"))
  const [minute, tick] = createSignal(Date.now())
  const timer = setInterval(() => tick(Date.now()), 60000)
  onCleanup(() => clearInterval(timer))
  // React immediately to identity changes and initial feed arrival, not every feed update.
  const identity = createMemo(() => {
    const shown = state(), own = work()
    return JSON.stringify([shown.store, shown.company, shown.who, shown.view ? "ready" : shown.state, same(own, shown) && !!own.items.length])
  })
  createEffect(() => {
    identity()
    const now = minute(), shown = untrack(state), own = untrack(work)
    let closed = false
    onCleanup(() => { closed = true })
    const alive = () => !closed && props.isOpen() && same(shown, untrack(state))
    const blank = untrack(() => empty("Reading stages…", now))
    // Not known whose yet, signed out or refused: nothing drawn (boardFor's "wait").
    if (boardFor(shown, shown) === "wait" || !shown.view) {
      const notice = shown.state === "off" ? "No company configured for this folder" : shown.why || blank.notice
      return draw({ ...blank, notice })
    }
    if (!same(shown, untrack(graph))) draw(blank)
    async function refresh() {
      const source = await pageStore(props.folder, alive)
      if (!source || !alive()) return
      if (boardFor(shown, source) !== "show") return draw(blank)
      const items = same(own, shown) ? own.items : []
      const sample = stageSampleOf({ work: items, tickets: shown.tickets })
      const result = await readStageLines({ get: source.get, company: source.company, sample, now })
      if (!alive()) return
      const cards = shown.tickets?.groups?.find((group) => group.key === "now")?.cards ?? []
      for (const line of result.lines) {
        line.mine = sample.find((s) => s.id === line.key)?.mine
        const route = `/c/${shown.company}/s/${line.key}`
        line.card = items.find((item) => item.sessionId === line.key || item.open?.route === route)?.open
          ?? cards.find((card) => card.route === route) ?? { route }
      }
      draw({ ...result, store: shown.store, who: shown.who, company: shown.company, name: blank.company, stages: shown.view.stages })
    }
    refresh().catch((error) => {
      if (alive()) draw({ ...blank, notice: `Stages unavailable: ${error.message || error}` })
    })
  })
  // Lines drawn with box glyphs by default (dwell, advance, retry and crossings read apart in every font); Braille's
  // finer slopes on `b`, where the terminal's font draws its dots apart.
  const [blocks, toggle] = createSignal(true)
  const [key, select] = createSignal()
  const selected = createMemo(() => graph().lines.find((line) => line.key === key()) ?? graph().lines[0])
  const page = createMemo(() => stagePage(graph(), Math.max(80, dims().width), dims().height, blocks(), selected()))
  function move(by) {
    const { lines } = graph()
    if (lines.length) select(lines[(lines.indexOf(selected()) + by + lines.length) % lines.length].key)
  }
  const open = ticketVisitor(props.context)
  const keys = { up: () => move(-1), down: () => move(1), return: () => selected() && open(selected().card), b: () => toggle(!blocks()), escape: props.close }
  props.context.keymap.layer(() => ({ mode: "global", priority: 100, enabled: props.isOpen,
    commands: Object.entries(keys).map(([bind, run]) => ({ bind, run })),
  }))
  return (
    <box width="100%" height="100%" backgroundColor={c().s1} overflow="hidden">
      <For each={page().rows}>{(parts, index) => {
        let row
        function hover(event) {
          const cell = page().tracks[index() - 4]?.[event.x - row.x - page().left]
          if (cell) select(cell.line.key)
        }
        return <text ref={row} height={1} flexShrink={0} wrapMode="none" onMouseOver={hover} onMouseMove={hover}>
          <For each={parts}>{(part) => <span style={{ fg: c()[part.tone], bold: !!part.line?.mine, dim: !!part.line && !part.line.mine && part.line !== selected(), bg: part.line && part.line === selected() ? c().s3 : undefined }}>{part.text}</span>}</For>
        </text>
      }}</For>
    </box>
  )
}

// The board for the page: its reasons come with each gate, from the same answers as its counts.
const pollGates = ({ company, get }, now) => readHolds({ company, now, get })

function useInstrument(props, read, interval) {
  const [state, update] = createSignal({ state: "off" })
  if (props.folder) onCleanup(untrack(() => props.feedFor(props.folder).subscribe(update)))
  const [result, publish] = createSignal()
  const [now, tick] = createSignal(Date.now())
  const timer = setInterval(() => tick(Date.now()), interval)
  onCleanup(() => clearInterval(timer))
  const ready = (shown) => shown.view && boardFor(shown, shown) === "show"
  const identity = createMemo(() => {
    const shown = state()
    return JSON.stringify([shown.store, shown.company, shown.who, !!ready(shown)])
  })
  createEffect(() => {
    const id = identity(), time = now(), shown = untrack(state)
    if (!ready(shown)) return publish(undefined)
    let closed = false
    onCleanup(() => { closed = true })
    const alive = () => !closed && props.isOpen() && untrack(identity) === id
    async function refresh() {
      const source = await pageStore(props.folder, alive)
      if (!alive()) return
      if (boardFor(shown, source) !== "show") return publish(undefined)
      const data = await read(source, time)
      if (alive()) publish({ id, data, company: source.company })
    }
    refresh().catch(() => { if (alive()) publish({ id, notice: "Store unavailable · will retry" }) })
  })
  return () => {
    const shown = state(), current = result()?.id === identity() ? result() : null
    return { now: now(), company: shown.view?.name || "Company", slug: current?.company, data: current?.data,
      notice: current?.notice || (shown.state === "off" ? "No company configured for this folder" : shown.why || "Reading…") }
  }
}

const partOf = (text, tone = "ink3", action) => ({ text, tone, action })

function instrumentFrame(width, title, reading) {
  const size = width - 6, rows = []
  const line = (...parts) => {
    const used = parts.reduce((n, p) => n + Bun.stringWidth(p.text), 0)
    rows.push([partOf("│  "), ...parts, partOf(" ".repeat(Math.max(0, size - used)) + "  │")])
  }
  // A section rule; `right` is a heading of its own set at column `at` (or 3 spaces after the label, if that is further).
  const rule = (label, right = null, at = 0) => {
    let text = fit(label, size)
    if (right) {
      const tail = fit(right, size)
      text += " ".repeat(Math.max(3, at - Bun.stringWidth(text))) + tail
      if (Bun.stringWidth(text) > size) text = fit(text, size)
    }
    rows.push([partOf("├─ "), partOf(text, "ink2"), partOf(" " + "─".repeat(Math.max(0, width - 5 - Bun.stringWidth(text))) + "┤")])
  }
  const finish = (keys) => {
    line(partOf(keys, "ink2"))
    rows.push([partOf("╰" + "─".repeat(width - 2) + "╯")])
    return rows
  }
  const date = turnDate.formatToParts(reading.now)
  const value = (type) => date.find((p) => p.type === type)?.value
  const stamp = `${value("day")} ${value("month").toUpperCase()}  ${turnTime.format(reading.now)} ${value("timeZoneName")}`
  const left = `▐>_▌  ${title}`
  const space = size - Bun.stringWidth(left + stamp) - 4
  const name = fit(reading.company, space)
  rows.push([partOf("╭" + "─".repeat(width - 2) + "╮")])
  line(partOf(left, "accentText"), partOf(" ".repeat(space - Bun.stringWidth(name) + 2) + name + "  ", "ink2"), partOf(stamp, "ink"))
  if (!reading.data) line(partOf(fit(reading.notice, size), "amberText"))
  return { size, rows, line, rule, finish }
}

function gateRail(used, of) {
  if (of == null) return "????????  "
  const filled = used ? Math.max(1, Math.min(8, Math.round(8 * used / of))) : 0
  return "▰".repeat(filled) + "▱".repeat(8 - filled) + (used > of ? "+ " : "  ")
}

function holdPage(reading, width, picked) {
  const { size, rows, line, rule, finish } = instrumentFrame(width, "HOLD BOARD  /  WHY IT WAITS", reading)
  const board = reading.data
  if (!board) return finish("Esc back")
  const { gates, top, held, moving } = board
  const github = gates[0]
  const release = (g) => g.frees ? g.frees.words + (g.frees.at == null ? "" : ` ${turnTime.format(g.frees.at)}`) : ""
  const selected = gates.find((g) => g.key === picked) ?? top ?? github
  // The cause first when the board can name it (free slots, starts held by GitHub's hourly limit), else the biggest pile.
  const count = (gate) => (gate.jobs ? `${gate.floor ? "at least " : ""}${gate.cards} jobs` : `${gate.cards} ${gate.key === "runners" ? "runs" : "cards"}`)
  const pile = top ? `Most waiting: ${top.key === "builders" ? "a builder" : top.label} · ${count(top)}` : "No known holds"
  // The cause on the first line, whole where it fits; the biggest pile (and GitHub's starts) on a line of their own,
  // never cut off behind it.
  const extra = github.cards && top !== github ? `GitHub holds ${github.cards} starts${github.frees?.at ? ` until ${turnTime.format(github.frees.at)}` : ""}` : ""
  // Words that don't fit go on to the next line at a space, never cut off.
  // Onto further lines at a space, never cut off, and always moving on (wrapLines takes a character a line at least).
  const wrapped = (text, tone) => wrapLines(fit(text, Infinity), size, Bun.stringWidth).forEach((chunk) => line(partOf(chunk, tone)))
  // Shown with single spaces (fit keeps one), so measured that way.
  const joined = `${pile} / ${extra}`
  if (board.cause) {
    wrapped(`${board.cause.words}${board.cause.at ? `, back ${turnTime.format(board.cause.at)}` : ""}`, "ink")
    wrapped(pile, "ink2")
  } else if (extra && Bun.stringWidth(joined) > size) {
    wrapped(pile, "ink")
    wrapped(extra, "ink2")
  } else wrapped(extra ? joined : pile, "ink")
  rule(`GATES  /  ${held ?? "?"} held  ·  ${moving ?? "?"} moving     ▪ 1+   ■ 10+   ◆ 100+`)
  for (const gate of gates) {
    const { key, state, cards, gauge, pools } = gate
    const active = selected.key === key, unknown = state === "unknown"
    const start = rows.length
    const glyph = cards >= 100 ? "◆" : cards >= 10 ? "■" : cards ? "▪" : "·"
    const parts = [partOf((active ? "▸ " : "  ") + field(gate.label, 18), active ? "accentText" : "ink"),
      partOf(field(unknown ? "?" : state.toUpperCase(), 6), unknown ? "ink2" : state === "hold" ? "amberText" : "done"),
      partOf(unknown ? "?      " : `${glyph} ${number(cards).padStart(3)}  `, active ? "accentText" : "ink2")]
    let why = unknown ? "not read" : gate.why || (cards ? "Waiting" : "Clear")
    if (gauge && !pools) {
      const unit = key === "github" ? "left" : key === "slots" ? "started" : "testing"
      parts.push(partOf(`${gateRail(gauge.used, gauge.of)}${gauge.used}/${gauge.of} ${unit}  `, "info"))
      if (key === "github") why = why.replace(/^Not started · GitHub's allowance is /, "")
      if (key === "slots" && why.includes("GitHub")) why = `${gauge.of - gauge.used} free; GitHub holds starts`
    }
    const frees = release(gate)
    const tail = frees ? ` → ${frees}` : ""
    const room = size - parts.reduce((n, p) => n + Bun.stringWidth(p.text), 0)
    if (room < tail.length + 9) {
      line(...parts)
      line(partOf("    " + fit(why, size - 4 - tail.length), "ink2"), partOf(tail, "done"))
    } else line(...parts, partOf(fit(why, room - tail.length), "ink2"), partOf(tail, "done"))
    for (const pool of pools ?? []) {
      const { running, max, queued } = pool
      // A size the lab's files give can be older than the runs, or count something else: more running than it says is
      // "size not known", never a full or broken rail. The lab's pools are jobs: running, and waiting for a machine
      // ("at least" while the pool is at its most). A number not read is "?".
      const sized = max != null && running != null && running <= max
      const n = (value) => (value == null ? "?" : value)
      const meter = pool.jobs
        ? `${sized ? gateRail(running, max) : ""}${n(running)}${sized ? `/${max}` : ""} jobs running · ${pool.atMost ? "at least " : ""}${n(queued)} waiting${pool.atMost ? " · at its most" : ""}`
        : sized ? `${gateRail(running, max)}${running}/${max} running · ${queued} queued` : `${running} running · ${queued} queued · size not known`
      line(partOf("    " + field(pool.label, Math.min(29, size - meter.length - 4)), "ink2"), partOf(meter, "info"))
    }
    for (const row of rows.slice(start)) { row.gate = key; row.active = active }
  }
  const g = selected
  rule(`${g.label.toUpperCase()}  /  ${g.state === "unknown" ? "? not read" : `${g.jobs && g.floor ? "at least " : ""}${g.cards} ${g.jobs ? "jobs " : ""}waiting`}`)
  // Onto further lines at a space, never cut off, and always moving on (wrapLines takes a character a line at least).
  const detail = (text, tone) => wrapLines(fit(text, Infinity), size, Bun.stringWidth).forEach((chunk) => line(partOf(chunk, tone)))
  detail(g.hint, "ink2")
  const reasons = g.reasons ?? []
  if (g.why && !reasons.some((r) => r.words === g.why)) detail(g.why, "ink")
  if (g.gauge || g.frees) detail([g.gauge?.words, release(g)].filter(Boolean).join(" → "), "info")
  for (const reason of reasons) detail(`${reason.count ?? "?"}  ·  ${reason.words || "Reason not read"}`, "ink")
  return finish("↑↓ pick gate  ·  PgUp/PgDn scroll  ·  Esc back")
}

const flowTones = { started: "accentText", merged: "info", live: "done", ready: "info" }
const dailyKeys = ["started", "merged", "live"]

// Daily counts as steps: each day a flat run across its own columns at its count, a vertical joint where the next day
// starts; nothing between days is invented, and a day the store didn't measure is a gap. Two by four dots a cell in
// Braille, box glyphs otherwise. `starts`: each day's first column, for the labels.
function dailyPlot(days, keys, width, height, peak, blocks) {
  const grid = Array.from({ length: height }, () => Array.from({ length: width }, () => partOf(" ")))
  const dots = [[1, 2, 4, 64], [8, 16, 32, 128]]
  const bottom = height * 4 - 1
  const starts = days.map((_, i) => Math.floor((i * width) / days.length))
  const mark = (x, y, key, glyph) => {
    const cell = grid[y >> 2][x >> 1]
    cell.bits = (cell.bits ?? 0) | dots[x % 2][y % 4]
    cell.tone = flowTones[key]
    cell.action = key
    cell.text = blocks ? glyph : String.fromCharCode(0x2800 + cell.bits)
  }
  for (const key of keys) {
    let before = null
    days.forEach((day, i) => {
      const n = day[key]
      if (n == null) return (before = null)
      const y = bottom - Math.round((bottom * n) / peak)
      const from = starts[i] * 2
      const to = (i + 1 < days.length ? starts[i + 1] : width) * 2
      // The joint from the day before, at this day's first column.
      if (before !== null && before !== y) for (let p = Math.min(y, before); p <= Math.max(y, before); p++) mark(from, p, key, "┃")
      // In box glyphs a cell is two dot columns wide: the joint's cell keeps its joint.
      const joint = before !== null && before !== y
      for (let x = from; x < to; x++) if (!(blocks && joint && x >> 1 === from >> 1)) mark(x, y, key, ["▔", "━", "━", "▁"][y % 4])
      before = y
    })
  }
  return { grid, starts }
}

// Time labels under a chart: at each sample's own column when `at` gives them (the ticks' bars), else spread over the
// width end to end (the days' lines), skipping a label that would overlap the one before.
function flowAxis(samples, width, ticks, at = null) {
  let axis = ""
  samples.forEach((sample, i) => {
    const last = i === samples.length - 1
    const label = ticks ? turnTime.format(sample.at) : sample.at.slice(5, 10) + (sample.partial ? "*" : "")
    const x = at
      ? Math.max(0, Math.min(width - label.length, at[i] - 1))
      : last ? width - label.length : Math.max(0, Math.round((i * (width - 1)) / Math.max(1, samples.length - 1)) - 2)
    const fits = x + label.length <= width && (!i || !axis || x > axis.length)
    if ((at ? fits : last || ((!i || x > axis.length + 1) && x + label.length < width - 6)) && (at || x >= axis.length)) axis = axis.padEnd(x) + label
  })
  return axis
}

function dailyChart(frame, view, height, hidden, blocks) {
  const { size, line, rule } = frame
  const { days, totals } = view
  const keys = dailyKeys.filter((key) => !hidden.has(key))
  const width = size - 27
  const max = Math.max(1, ...days.flatMap((day) => keys.map((k) => day[k])))
  const step = 10 ** Math.max(0, Math.floor(Math.log10(max)) - 1)
  const peak = Math.ceil(max / step) * step
  const { grid, starts } = dailyPlot(days, keys, width, height, peak, blocks)
  // Per day: a ticket worked on several days counts on each, so the totals are day counts, not tickets.
  rule("BY DAY  /  one step a day  ·  * today so far", "DAY COUNTS", width + 9)
  const legend = []
  for (const key of dailyKeys) {
    const tone = hidden.has(key) ? "ink3" : flowTones[key]
    const name = `${key[0]} ${key[0].toUpperCase()}${key.slice(1)}`
    const total = totals[key] === null ? "?" : totals[key].toLocaleString("en-US")
    legend.push(partOf(field(name, 10) + (hidden.has(key) ? "off" : total.length > 7 ? "…" : total).padStart(7), tone, key))
    const values = days.map((d) => d[key]), high = Math.max(1, ...values)
    const spark = values.map((v) => v == null ? "?" : v === 0 ? "·" : "▁▂▃▄▅▆▇█"[Math.ceil(8 * v / high) - 1]).join("")
    for (let i = 0; i < spark.length; i += 14) legend.push(partOf("  " + spark.slice(i, i + 14), tone, key))
    if (days.length <= 14) legend.push(partOf(""))
  }
  grid.forEach((cells, y) => {
    const label = y % 2 && y !== height - 1 ? "" : number(Math.round(peak * (1 - y / (height - 1))))
    line(partOf(label.padStart(5) + " ┊"), ...cells, partOf(" │ "), legend[y] ?? partOf(""))
  })
  line(partOf("       " + flowAxis(days, width, false, starts.map((x) => x + 1)), "ink2"))
}

// Each engine tick: how many tickets were ready (a number over its column) and how many it started (a bar, on its own
// scale, since a tick starts a few of the hundred ready). ✕ marks a tick that started nothing with work ready, or failed.
function tickChart({ size, rule, line }, ticks, height, hidden) {
  rule("ENGINE TICKS  /  started (bars) of ready (numbers)   ·   ✕ stalled   ·   ? not read")
  const width = size - 9
  const limit = Math.max(1, Math.floor(width / 5))
  for (let i = 0; i < ticks.length; i += limit) {
    const group = ticks.slice(i, i + limit)
    const edge = (j) => Math.floor(j * width / group.length)
    const at = group.map((_, j) => edge(j) + Math.max(0, Math.floor((edge(j + 1) - edge(j) - 3) / 2)))
    const peak = Math.max(1, ...group.map((t) => t.started ?? 0))
    const row = () => Array.from({ length: width }, () => partOf(" "))
    const ready = row()
    group.forEach((tick, j) => {
      const text = tick.ready == null ? "?" : number(tick.ready)
      ;[...text].forEach((ch, k) => { if (at[j] + k < width) ready[at[j] + k] = partOf(ch, "info") })
    })
    line(partOf("Ready  ┊", "info"), ...ready)
    if (!hidden.has("started")) {
      for (let y = height - 1; y >= 0; y--) {
        const bars = row()
        group.forEach((tick, j) => {
          const n = tick.started
          const amount = n == null ? 0 : Math.ceil((n * height * 8) / peak) - y * 8
          const ch = n == null ? (y ? " " : "?") : !n && !y ? "·" : " ▁▂▃▄▅▆▇█"[Math.max(0, Math.min(8, amount))]
          for (let k = 0; k < 2; k++) bars[at[j] + k] = partOf(ch, "accentText", "started")
        })
        line(partOf(y === height - 1 ? `${String(peak).padStart(6)} ┊` : y ? "       ┊" : "Started┊", "accentText"), ...bars)
      }
    }
    const marks = row()
    group.forEach((t, j) => { marks[at[j]] = partOf(t.stalled ? "✕" : "·", t.stalled ? "amberText" : "ink2") })
    line(partOf("       ┊"), ...marks)
    line(partOf("        " + flowAxis(group, width, true, at), "ink2"))
  }
}

function flowPage(reading, width, height, span, hidden, blocks) {
  const frame = instrumentFrame(width, "THROUGHPUT  /  FLEET", reading)
  frame.line(...SPANS.map(({ key }, i) => partOf(key === span ? `[${i + 1}  ${key}]    ` : ` ${i + 1}  ${key}     `, key === span ? "accentText" : "ink2", key)))
  const view = reading.data
  if (view) {
    frame.line(partOf(fit(view.words, frame.size), "ink"))
    const h = Math.max(10, Math.min(24, height - 8))
    if (view.days?.length) dailyChart(frame, view, h, hidden, blocks)
    if (view.ticks?.length) tickChart(frame, view.ticks, Math.max(4, Math.min(10, h - 8)), hidden)
  }
  return frame.finish(span === "2h" ? "←→ window  ·  s started  ·  PgUp/PgDn scroll  ·  Esc back" : `←→ window  ·  s m l toggle lines  ·  b ${blocks ? "Braille" : "lines"}  ·  Esc back`)
}

function Instrument(props) {
  const dims = useTerminalDimensions()
  const c = () => ({ ...colours(props.context), ink: props.context.theme?.text?.base ?? colours(props.context).ink })
  const [offset, scroll] = createSignal(0)
  const rows = createMemo(() => props.draw(Math.max(80, dims().width), dims().height))
  const start = () => Math.min(offset(), Math.max(0, rows().length - dims().height))
  const move = (by) => scroll(Math.max(0, start() + by))
  const keys = { ...props.keys, escape: props.close, pageup: () => move(2 - dims().height), pagedown: () => move(dims().height - 2) }
  props.context.keymap.layer(() => ({ mode: "global", priority: 100, enabled: props.isOpen,
    commands: Object.entries(keys).map(([bind, run]) => ({ bind, run })),
  }))
  return <box width="100%" height="100%" backgroundColor={c().s1} overflow="hidden"
    onMouseScroll={(e) => move(e.scroll?.direction === "up" ? -3 : 3)}>
    <For each={rows().slice(start(), start() + dims().height)}>{(parts) => {
      let row
      function click(event) {
        let x = event.x - row.x
        for (const part of parts) {
          x -= Bun.stringWidth(part.text)
          if (x < 0) return part.action && props.activate?.(part.action)
        }
      }
      return <text ref={row} height={1} flexShrink={0} wrapMode="none" onMouseUp={click}
        onMouseOver={() => parts.gate && props.pick?.(parts.gate)}>
        <For each={parts}>{(p) => <span style={{ fg: c()[p.tone], bg: parts.active ? c().s3 : undefined }}>{p.text}</span>}</For>
      </text>
    }}</For>
  </box>
}

function HoldBoard(props) {
  const reading = useInstrument(props, pollGates, 60000)
  const [picked, pick] = createSignal()
  function move(by) {
    const board = reading().data
    if (!board) return
    const gates = board.gates
    const i = gates.findIndex((g) => g.key === (picked() ?? board.top?.key ?? gates[0].key))
    pick(gates[(i + by + gates.length) % gates.length].key)
  }
  return <Instrument {...props} pick={pick} keys={{ up: () => move(-1), down: () => move(1) }}
    draw={(width) => holdPage(reading(), width, picked())} />
}

function Throughput(props) {
  const reading = useInstrument(props, readThroughput, 300000)
  const [span, choose] = createSignal("7d")
  const [hidden, hide] = createSignal(new Set())
  // Box-glyph lines by default (they read apart in every font); Braille's finer dots on `b`, as Stage Lines.
  const [blocks, toggle] = createSignal(true)
  function activate(key) {
    if (SPANS.some((s) => s.key === key)) return choose(key)
    const next = new Set(hidden())
    if (!next.delete(key)) next.add(key)
    hide(next)
  }
  const move = (by) => choose(SPANS[(SPANS.findIndex((s) => s.key === span()) + by + SPANS.length) % SPANS.length].key)
  const keys = { left: () => move(-1), right: () => move(1), b: () => toggle(!blocks()) }
  SPANS.forEach(({ key }, i) => { keys[i + 1] = () => choose(key) })
  dailyKeys.forEach((key) => { keys[key[0]] = () => activate(key) })
  const view = createMemo(() => {
    const result = reading()
    return { ...result, data: result.data && throughputOf({ stats: result.data, company: result.slug, span: span(), now: result.now }) }
  })
  return <Instrument {...props} keys={keys} activate={activate}
    draw={(width, height) => flowPage(view(), width, height, span(), hidden(), blocks())} />
}

const evaluationTones = { brand: "accentText", accent: "info", muted: "ink2", ok: "done", warn: "amberText" }

function evaluationPage(reading, width) {
  const answer = reading.data?.unavailable ? null : reading.data
  const frame = instrumentFrame(width, "EVALUATION  /  THE SYSTEM", { ...reading, data: answer, notice: reading.data?.unavailable ?? reading.notice })
  if (answer) {
    const wrap = (text, room) => wrapLines(text, room, Bun.stringWidth)
    for (const row of evaluationRows({ answer, company: reading.slug, columns: frame.size, wrap, measure: Bun.stringWidth, ...evaluationTimes() })) {
      frame.line(...row.map(({ text, role }) => partOf(text, role ? evaluationTones[role] : "ink")))
    }
    frame.line()
  }
  return frame.finish("PgUp/PgDn scroll  ·  Esc back")
}

function Evaluation(props) {
  const reading = useInstrument(props, readEvaluation, 600000)
  return <Instrument {...props} keys={{}} draw={(width) => evaluationPage(reading(), width)} />
}

const day = (at) => new Date(at).toLocaleDateString([], { weekday: "long", month: "short", day: "numeric" })

// VECTOR's record: every line it wrote for this company, newest first. Enter opens the ticket a line is about.
function VectorRecord(props) {
  const { context, close } = props
  const c = () => colours(context)
  const dims = useTerminalDimensions()
  const width = () => Math.max(48, dims().width - 4)
  const [state, setState] = createSignal({ state: "off" })
  if (props.folder) onCleanup(props.feedFor(props.folder).subscribe(setState))
  const vector = () => state().view?.vector
  const lines = () => vector()?.lines ?? []
  const [index, select] = createSignal(0)
  let list
  const move = (to) => {
    if (!lines().length) return
    select(Math.max(0, Math.min(lines().length - 1, to)))
    list?.scrollChildIntoView(`vector-${index()}`, { inset: 1 })
  }
  const open = ticketVisitor(context)
  const page = () => Math.max(1, Math.floor((list?.height || dims().height) / 3))
  const visit = () => lines()[index()]?.url && open(lines()[index()])
  const keys = {
    up: () => move(index() - 1), k: () => move(index() - 1), down: () => move(index() + 1), j: () => move(index() + 1),
    pageup: () => move(index() - page()), pagedown: () => move(index() + page()), home: () => move(0), end: () => move(Infinity),
    return: visit, escape: close,
  }
  context.keymap.layer(() => ({ mode: "global", priority: 100, enabled: props.isOpen, commands: Object.entries(keys).map(([bind, run]) => ({ bind, run })) }))
  const notice = () => {
    if (state().state === "off") return "No company account configured or this is a personal folder."
    if (state().state === "loading") return "Reading VECTOR's record…"
    if (state().state === "unavailable" && !vector()) return `company view unavailable · ${state().why}`
    if (!vector()) return "This company's store has no record of VECTOR's yet."
    return lines().length ? null : NO_ROUND
  }
  return (
    <box width="100%" height="100%" paddingX={1} backgroundColor={c().s1}>
      <box flexDirection="row" justifyContent="space-between" height={1} flexShrink={0}>
        <text fg={c().ink}><span style={{ fg: c().accentText }}>{"▐>_▌"}</span><b>{" VECTOR"}</b>{` · ${fit(state().view?.name ?? state().company ?? "", width() - 42)}`}</text>
        <text fg={state().state === "unavailable" ? c().amberText : c().ink2}>{state().at ? `${state().state === "unavailable" ? "~ As of" : "Updated"} ${clock(state().at)}` : ""}</text>
      </box>
      <Show when={vector()}><text fg={c().ink2} flexShrink={0} wrapMode="word">{vector().mode}</text></Show>
      <Show when={notice()}><text fg={c().ink2} wrapMode="word">{notice()}</text></Show>
      <scrollbox ref={list} flexGrow={1} flexBasis={0} marginY={1} scrollX={false}>
        <For each={lines()}>{(line, i) => (
          <box id={`vector-${i()}`} onMouseUp={() => (index() === i() ? visit() : select(i()))} backgroundColor={index() === i() ? c().s2 : undefined}>
            <Show when={line.at && (i() === 0 || day(line.at) !== day(lines()[i() - 1].at))}><text fg={c().ink3} wrapMode="none">{day(line.at)}</text></Show>
            <box flexDirection="row">
              <text fg={c().ink3} width={10} flexShrink={0} wrapMode="none">{line.at ? clock(line.at) : ""}</text>
              <text fg={line.kind === "not_moved" ? c().amberText : line.kind === "moved" ? c().done : c().ink} flexGrow={1} flexBasis={0} wrapMode="word">{line.text}</text>
            </box>
          </box>
        )}</For>
      </scrollbox>
      <text fg={c().ink2} flexShrink={0} wrapMode="none">
        <span style={{ fg: c().info }}>↑↓ j/k</span>{"  PgUp/Dn  Home/End  "}<span style={{ fg: c().info }}>Enter</span>{" open the ticket  Esc close"}
      </text>
    </box>
  )
}

function registerTimeline(context, feedFor, useWork, Page, command, title) {
  const { router } = context.ui
  const name = `ghost.${command}`
  const isOpen = () => router.current().type === "plugin" && router.current().name === name
  function show() {
    if (isOpen()) return
    const current = router.current()
    const sessionID = current.type === "session" ? current.sessionID : undefined
    const session = sessionID && context.data.session.get(sessionID)
    const folder = session?.location?.directory ?? context.location?.directory ?? context.data.location.default()?.directory
    router.navigate({ type: "plugin", name, data: { folder, sessionID } })
  }
  context.keymap.layer(() => ({ mode: "global", commands: [
    { id: name, title, group: "ghost", palette: true, slash: { name: command }, run: show },
  ] }))
  return router.register({ name, render: ({ data }) => {
    const close = () => router.navigate(data.back ? { ...data.back } : data.sessionID ? { type: "session", sessionID: data.sessionID } : { type: "home" })
    return <Page context={context} folder={data.folder} sessionID={data.sessionID} feedFor={feedFor} useWork={useWork} isOpen={isOpen} close={close} />
  } })
}

// ghost's own start screen. OpenCode's home screen draws its wordmark in no slot a plugin can claim, so on the home
// screen ghost finds that wordmark among the screen's parts, by its own drawing (OpenCode 2.4.5's, in each of the three
// forms it draws by the terminal's width), hides it, and puts its start screen in the same place, laid out for the
// width (packages/brand start.js). Nothing is changed when the wordmark is not found as expected (another OpenCode):
// the screen stays OpenCode's own. The prompt's sample question becomes ghost's, and the footer (OpenCode's version)
// ghost's line. ghost loads in OpenCode's first plugin pass (bin/ghost.mjs, packages/brand tui-settings.js) and puts
// the start screen in place as soon as the home screen is drawn, so OpenCode's wordmark is not seen first.
const VERSION = (() => {
  try {
    return JSON.parse(fs.readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version ?? null
  } catch {
    return null
  }
})()
const PLACEHOLDER = 'Ask the Lead… "What is in flight?"'

function StartScreen(props) {
  const dims = useTerminalDimensions()
  const c = () => colours(props.context)
  const tone = (key) => ({ G: c().accentText, F: c().canvas, W: c().ink })[key] ?? c().ink3
  const lead = whoOf(null)
  const layout = createMemo(() => startLayout({ columns: dims().width, rows: dims().height, version: VERSION, company: props.company(), lead: { glyph: lead.mark.glyph, tone: lead.mark.tone, name: lead.name } }))
  const art = () => (layout().art ? ART[layout().art].unicode : { lines: [], map: [] })
  // How many rows it takes, for the home footer to make room for (HomeFooter); none once it is gone.
  createEffect(() => setStartRows(art().lines.length + layout().rows.length))
  onCleanup(() => setStartRows(0))
  return (
    <box flexDirection="column" alignItems="center" flexShrink={0}>
      <For each={art().lines}>
        {(line, row) => (
          <text wrapMode="none">
            <For each={[...line]}>{(ch, col) => {
              const key = art().map[row()]?.[col()]
              return <span style={{ fg: tone(key), bg: key === "F" ? c().accentText : undefined }}>{ch}</span>
            }}</For>
          </text>
        )}
      </For>
      <For each={layout().rows}>
        {(line) => (
          <text fg={c().ink3} wrapMode="none">
            <For each={line}>{(part) => <span style={{ fg: c()[part.tone] ?? c().ink3 }}>{part.text}</span>}</For>
          </text>
        )}
      </For>
    </box>
  )
}

// When the home footer is drawn. OpenCode 2.4.5 draws its own only from 44 columns and 14 rows ("height>=14 &&
// width>=44" in its home footer). Its home screen's column keeps the start screen and the prompt whole and squeezes
// only the room around them, so on a terminal too short for all of it the footer is drawn over the rows above it:
// the prompt's bottom border (seen at 20x16) or its status line. ghost's start screen is taller than OpenCode's
// 4-row wordmark (6 to 8 rows), so the footer also waits until there is room for the start screen and the 9 rows
// under it: OpenCode's gap row and the prompt's top padding, the prompt's 5 rows, its status line, and the footer.
const FOOTER_MIN = { columns: 44, rows: 14 }
const UNDER_START = 9
const [startRows, setStartRows] = createSignal(0)

// The home screen's footer, ghost's: its mark and who answers on the left, ghost's version on the right (in place
// of OpenCode's own line and version).
function HomeFooter(props) {
  const c = () => colours(props.context)
  const dims = useTerminalDimensions()
  return (
    <Show when={dims().width >= FOOTER_MIN.columns && dims().height >= FOOTER_MIN.rows && (!startRows() || dims().height >= startRows() + UNDER_START)}>
      <box flexDirection="row" justifyContent="space-between" width="100%" paddingX={2} flexShrink={0}>
        <HomeLine context={props.context} />
        <text fg={c().ink3} wrapMode="none">{VERSION ? `ghost ${VERSION}` : "ghost"}</text>
      </box>
    </Show>
  )
}

const homeOwner = { current: null, drawn: null }

function startScreen(context, feedFor) {
  let placed = null // { parent, logo, ours, dispose }
  let prompt = null // { node, was }: the prompt whose sample question ghost changed, and what it said
  const folder = () => context.location?.directory ?? context.data.location.default()?.directory
  const [company, setCompany] = createSignal(null)
  let unsubscribe = null
  // The company's name only while the start screen is up: its feed reads nothing for it otherwise.
  const follow = (on) => {
    if (on && !unsubscribe) {
      const where = folder()
      if (where) unsubscribe = feedFor(where).subscribe((state) => setCompany(state.view?.name ?? (state.company && state.state !== "off" ? state.company : null)))
    } else if (!on && unsubscribe) {
      unsubscribe()
      unsubscribe = null
    }
  }
  // Each step on its own: a part OpenCode already took away can't keep the rest from being undone.
  function restore() {
    if (placed) {
      const { parent, logo, ours, dispose } = placed
      placed = null
      try {
        parent.remove?.(ours.id)
      } catch {}
      try {
        logo.visible = true
      } catch {}
      try {
        dispose()
      } catch {}
    }
    if (prompt) {
      try {
        if (prompt.node.placeholder === PLACEHOLDER) prompt.node.placeholder = prompt.was
      } catch {}
      prompt = null
    }
  }
  function place() {
    const home = context.ui.router.current().type === "home"
    follow(home)
    if (!home) return restore()
    // Still in place: nothing to do.
    if (placed && placed.parent.getChildren?.().includes(placed.ours) && !placed.logo.visible) return
    restore()
    const logo = findHomeLogo(context.renderer.root)
    const parent = logo?.parent
    if (!logo || !parent?.add || !homeOwner.current) return
    const index = parent.getChildren().indexOf(logo)
    createRoot((dispose) => {
      const ours = <StartScreen context={context} company={company} />
      try {
        parent.add(ours, index)
        logo.visible = false
        placed = { parent, logo, ours, dispose }
      } catch {
        try {
          parent.remove?.(ours.id)
        } catch {}
        dispose()
      }
    }, homeOwner.current)
    // Ghost's own words in the prompt, OpenCode's back when ghost leaves.
    const node = findNode(context.renderer.root, (one) => typeof one.placeholder === "string" && /Ask anything/.test(one.placeholder))
    if (node) {
      prompt = { node, was: node.placeholder }
      node.placeholder = PLACEHOLDER
    }
  }
  // The home screen comes and goes (and redraws on resize): a light look twice a second.
  const timer = setInterval(() => {
    try {
      place()
    } catch {}
  }, 500)
  timer.unref?.()
  // And at once when the home screen is drawn (its footer, ghost's, says so): a look each frame until the wordmark has
  // its size and is found, for up to a second, so it is never seen before ghost's start screen.
  let soon = null
  homeOwner.drawn = () => {
    clearInterval(soon)
    let tries = 60
    soon = setInterval(() => {
      try {
        place()
      } catch {}
      if (placed || --tries <= 0 || context.ui.router.current().type !== "home") clearInterval(soon)
    }, 16)
    soon.unref?.()
  }
  return () => {
    homeOwner.drawn = null
    clearInterval(soon)
    clearInterval(timer)
    follow(false)
    restore()
  }
}

// "💻 Claude Code · 15:27": who wrote a message, and when.
const toneOf = (context, from, job) => colourOf(badgeOf(from, { job }).tone, context.themeMode)
function Badge(props) {
  const tone = () => toneOf(props.context, props.from, props.note?.job)
  const badge = badgeOf(props.from, { job: props.note?.job })
  const end = ENDS[props.note?.end]
  const role = roleOf(props.from, props.note)
  return (
    <text fg={colours(props.context).ink3} wrapMode="none" flexShrink={0} selectable={false}>
      <span style={{ fg: tone() }}>{badge.symbol}</span>
      <span style={{ fg: tone(), bold: true }}>{` ${badge.name}`}</span>
      <span style={{ fg: colours(props.context).amberText }}>{end ? ` ${end}` : ""}</span>
      <span style={{ fg: colours(props.context).ink3 }}>{role ? `  ${role}` : ""}</span>
      {` · ${clock(props.at)}`}
    </text>
  )
}

// A helper's run is over: "⌖ Scout · Finn finished · How to attach pictures". OpenCode's own line goes by the job alone, says
// the title and cuts it; a click still opens the helper's session.
const ENDED = { completed: "finished", error: "failed", cancelled: "stopped" }
function EndLine(props) {
  const c = () => colours(props.context)
  const { message } = props
  const session = props.context.data.session.get(message.metadata.childID)
  const who = session ? crewMember(props.context, session) : null
  const mark = who?.mark ?? markOf(message.metadata.agent)
  const words = ENDED[message.metadata.state] ?? "finished"
  return (
    <text fg={c().ink3} wrapMode="none" truncate>
      <Mark context={props.context} mark={mark} />
      <span style={{ fg: c()[mark.tone] ?? c().ink, bold: true }}>{` ${who?.short ?? message.description.split(":")[0]}`}</span>
      <span style={{ fg: words === "finished" ? c().done : c().amberText }}>{` ${words}`}</span>
      {`${who?.topic ? ` · ${who.topic}` : ""} · ${clock(message.time?.created ?? Date.now())}`}
    </text>
  )
}

// The first line selected whole, with the rest folded behind it, copies the whole message.
function copiesAll(node, said) {
  const own = node.getSelectedText.bind(node)
  node.getSelectedText = () => {
    const picked = own()
    return picked && picked.length >= Math.min(firstLine(said).length, node.width) ? said.trim() : picked
  }
}

// A message that isn't the person's: its badge and first line, the rest behind a click (or the key for all of them).
const BAR = { topLeft: "", bottomLeft: "", vertical: "┃", topRight: "", bottomRight: "", horizontal: " ", bottomT: "", topT: "", cross: "", leftT: "", rightT: "" }
function SentMessage(props) {
  const c = () => colours(props.context)
  const { from, note } = props
  const said = createMemo(() => titled(props.said, props.titles))
  const more = () => moreLines(said())
  const shut = () => folds(said()) && !props.open()
  const [over, setOver] = createSignal(false)
  const rest = () => `${more() ? `+ ${more()} line${more() === 1 ? "" : "s"}` : "+ the rest"}${props.hint() ? " · click or ctrl+x o" : ""}`
  return (
    <box {...(props.bar ? { border: ["left"], borderColor: toneOf(props.context, from, note?.job), customBorderChars: BAR, paddingLeft: 2 } : {})} paddingRight={2} flexDirection="column" flexShrink={0}
      onMouseOver={() => setOver(true)} onMouseOut={() => setOver(false)}
      onMouseUp={() => { if (folds(said()) && !props.context.renderer.getSelection?.()?.getSelectedText()) props.toggle() }}>
      <Badge context={props.context} from={from} note={note} at={props.at} />
      <Show when={shut()} fallback={<text fg={c().ink2} wrapMode="word">{said().trim()}</text>}>
        <box flexDirection="row" gap={2}>
          <text ref={(node) => copiesAll(node, said())} fg={c().ink2} wrapMode="none" truncate flexShrink={1} minWidth={0}>{firstLine(said())}</text>
          <text fg={over() ? c().ink : c().ink3} wrapMode="none" flexShrink={0} selectable={false}>{rest()}</text>
        </box>
      </Show>
      <Show when={folds(said()) && !shut()}><text fg={over() ? c().ink : c().ink3} flexShrink={0} selectable={false}>− less</text></Show>
    </box>
  )
}

// Titles for the pages and tickets a session's words name (lib/refs.js): a page's from the company's store, a ticket's from
// the company's open cards and the work this session started. The cards are read only once a ticket is named.
function sessionTitles(context, feedFor) {
  const [version, arrived] = createSignal(0)
  const [groups, setGroups] = createSignal([])
  const [items, started] = createSignal([])
  const [wanted, want] = createSignal(false)
  let folder = null
  let off = null
  const cards = createRoot((dispose) => {
    onCleanup(() => off?.())
    const memo = createMemo(() => ticketTitles(groups(), items()))
    return Object.assign(() => memo(), { dispose })
  })
  const found = createTitles({
    changed: () => arrived((n) => n + 1),
    tickets: cards,
    async loadPage({ company, id }) {
      const source = await pageStore(folder, () => true)
      return source ? readDossier(id, await source.get(dossierPath(company ?? source.company, id))).title : null
    },
  })
  return {
    started,
    version: () => [version(), cards()],
    page: (ref) => (version(), found.page(ref)),
    ticket: (key) => (untrack(wanted) || queueMicrotask(() => want(true)), found.ticket(key)),
    cardOf: (key) => groups().flatMap((group) => [...(group.cards ?? []), ...(group.movers ?? []).flatMap((mover) => mover.cards ?? [])]).find((card) => card.ref === key) ?? items().find((item) => item.card === key)?.open ?? null,
    // The session on the screen: its folder says which company.
    follow(session) {
      const where = context.data.session.get(session)?.location?.directory ?? null
      if (where !== folder) {
        off?.()
        off = null
        folder = where
      }
      if (folder && !off && untrack(wanted)) off = feedFor(folder).subscribe((state) => setGroups(state.tickets?.groups ?? []))
    },
    close: () => cards.dispose(),
  }
}

// A page of the company's, its words read here: BRODEC draws it whole, with its live parts.
function Page(props) {
  const { context, close, data } = props
  const c = () => colours(context)
  const [shown, show] = createSignal({ title: data.title ?? "A page", text: "Reading…" })
  let open = true
  onCleanup(() => { open = false })
  void pageStore(data.folder, () => open)
    .then(async (source) => source && readDossier(data.id, await source.get(dossierPath(data.company ?? source.company, data.id))))
    .then((page) => page && open && show(page))
    .catch((error) => open && show({ ...shown(), text: `It can't be read now: ${error.message || error}` }))
  // Its title and its line about stand above already.
  const words = () => shown().page_id ? shown().text.split("\n").slice(shown().about ? 3 : 1).join("\n").trim() : shown().text
  let list
  const move = (by) => list?.scrollBy(by)
  const copy = () => {
    const done = context.renderer.copyToClipboardOSC52?.(`page:${data.company ? `${data.company}/` : ""}${data.id}`)
    context.ui.toast.show({ title: "Page", message: done ? "Its id is copied" : "This terminal can't take a copy", variant: "info", duration: 4000 })
  }
  const keys = { up: () => move(-1), k: () => move(-1), down: () => move(1), j: () => move(1), pageup: () => move(-20), pagedown: () => move(20), c: copy, escape: close }
  context.keymap.layer(() => ({ mode: "global", priority: 100, enabled: props.isOpen, commands: Object.entries(keys).map(([bind, run]) => ({ bind, run })) }))
  return (
    <box width="100%" height="100%" paddingX={2} paddingTop={1} backgroundColor={c().s1}>
      <text fg={c().ink} flexShrink={0} wrapMode="word"><b>{shown().title}</b></text>
      <Show when={shown().about}><text fg={c().ink2} flexShrink={0} wrapMode="word">{withoutIds(shown().about)}</text></Show>
      <scrollbox ref={list} flexGrow={1} flexBasis={0} marginY={1} scrollX={false}>
        <text fg={c().ink} wrapMode="word">{titled(words(), props.titles)}</text>
      </scrollbox>
      <text fg={c().ink2} flexShrink={0} wrapMode="none">↑↓ PgUp/Dn scroll   c copy its id   Esc back</text>
    </box>
  )
}

const PAGE = "ghost.page"
function registerPage(context, titles) {
  const { router } = context.ui
  const isOpen = () => router.current().type === "plugin" && router.current().name === PAGE
  return router.register({ name: PAGE, render: ({ data }) => <Page context={context} titles={titles} data={data} isOpen={isOpen} close={() => router.navigate({ type: "session", sessionID: data.sessionID })} /> })
}

// Each message on the screen gets its badge: OpenCode's row is found by its message (lib/rows.js) and ghost's drawing put in
// it. OpenCode's own line is only hidden, so whatever goes wrong here, or once ghost is gone, the screen is OpenCode's again.
// Goes to a message of the session on the screen, else to the session it is in.
function seek(context, { session, message }) {
  if (context.ui.router.current().sessionID !== session) return context.ui.router.navigate({ type: "session", sessionID: session })
  const node = findNode(context.renderer.root, (one) => one.id === message || String(one.id).startsWith(`session-part:${message}:`))
  let scroll = node?.parent
  while (scroll && !(typeof scroll.scrollTo === "function" && scroll.viewport)) scroll = scroll.parent
  scroll?.scrollTo(Math.max(0, scroll.scrollTop + node.y - scroll.viewport.y - 1))
}

function senders(context, owner, titles, useWork) {
  const placed = new Map() // the row's node -> undo
  const [open, setOpen] = createSignal({ all: false, turned: new Set() }) // turned: the messages that are the other way round than `all`
  const [hinted, setHinted] = createSignal(null) // the session's first folded message, which says how to open it
  const isOpen = (id) => open().all !== open().turned.has(id)
  const turn = (id) => setOpen(({ all, turned }) => { const next = new Set(turned); if (!next.delete(id)) next.add(id); return { all, turned: next } })
  const records = new Map() // session -> the names its record gives the messages that came before ghost drew badges
  const namesOf = (session) => records.get(session) ?? records.set(session, namedIn(process.env.GHOST_EVENTS ? readEvents(process.env.GHOST_EVENTS, session, { limit: Infinity }).events : [])).get(session)
  const undo = (node) => {
    const off = placed.get(node)
    placed.delete(node)
    try {
      off()
    } catch {}
  }
  // `hides`: the node of OpenCode's that ours stands for; `pad`: the row's own left edge while ours is there.
  // `first`: whether ours goes above what is in it, else where the hidden node stands; `last`: below all of it.
  function put(host, draw, { hides = null, pad = null, first = true, last = false } = {}) {
    createRoot((dispose) => {
      const ours = draw()
      ours.ghosts = true
      const left = host.paddingLeft
      const off = () => {
        if (hides && !hides.isDestroyed) hides.visible = true
        if (pad !== null && !host.isDestroyed) host.paddingLeft = left ?? 3
        try {
          host.remove?.(ours.id)
        } catch {}
        dispose()
      }
      try {
        if (last) host.add(ours)
        else host.add(ours, first ? 0 : Math.max(0, host.getChildren().indexOf(hides)))
        if (hides) hides.visible = false
        if (pad !== null) host.paddingLeft = pad
        placed.set(host, off)
      } catch {
        off()
      }
    }, owner.current)
  }
  // A row of OpenCode's that isn't drawn: its own box (rows.js finds what is in it) and the one that keeps it apart.
  function hide(node) {
    if (placed.has(node)) undo(node)
    const row = node.parent?.getChildren?.().length === 1 ? node.parent : node
    row.visible = false
    placed.set(node, () => {
      if (!row.isDestroyed) row.visible = true
    })
  }
  // Pages and tickets in OpenCode's own words are drawn by their titles, and a click opens them. OpenCode's own links, to
  // sessions, stay: its hook runs first, and its click is asked for all that isn't ours.
  const visit = ticketVisitor(context)
  const linked = new Map() // a Markdown node -> undo
  function link(node) {
    const { inlineHook: before, inlineHookFilter: filter } = node
    const click = node._mouseListeners?.up
    const hook = (spans, { syntaxStyle, conceal, tableCell, ...rest }) => {
      const given = before ? before(spans, { syntaxStyle, conceal, tableCell, ...rest }) : spans
      const style = syntaxStyle?.mergeStyles?.("markup.link.url") ?? {}
      return titledSpans(given, { titles, conceal, tableCell, style: { fg: style.fg, attributes: (style.attributes ?? 0) | TextAttributes.UNDERLINE } })
    }
    node.inlineHook = hook
    node.inlineHookFilter = ["_", "-"]
    node.onMouseUp = (event) => {
      const target = node.targetAt?.(event.x, event.y)
      const ref = refOf(target)
      if (!ref) return click ? click.call(node, event) : undefined
      if (!event.isDragging || event.modifiers?.ctrl || event.modifiers?.alt || event.modifiers?.shift || context.renderer.getSelection?.()?.isStart !== true) return
      event.stopPropagation()
      const route = context.ui.router.current()
      const session = context.data.session.get(route.sessionID)
      if (ref.page) return context.ui.router.navigate({ type: "plugin", name: PAGE, data: { ...ref.page, title: titles.page(ref.page), folder: session?.location?.directory, sessionID: route.sessionID } })
      visit(titles.cardOf(ref.ticket) ?? {})
    }
    linked.set(node, () => {
      node.onMouseUp = click
      if (before) node.inlineHook = before
      node.inlineHookFilter = before ? filter : []
    })
  }
  let drawnWith = null
  function links() {
    for (const node of [...linked.keys()]) if (node.isDestroyed) linked.delete(node)
    for (const node of markdowns(context.renderer.root)) if (!linked.has(node)) link(node)
    const now = titles.version()
    if (drawnWith && now.every((one, i) => one === drawnWith[i])) return
    drawnWith = now
    for (const node of linked.keys()) node.rerunInlineHook((source) => refsIn(source).some((ref) => ref.page || ref.ticket))
  }
  // What a stretch of the Lead's work did, in words, where OpenCode counts its calls ("1 command, 73 tools"). Its line opens
  // the calls as before.
  const did = new Map() // the row's node -> the words it shows
  function work(messages) {
    const seen = new Set()
    for (const { run, node, text } of activityRows(context.renderer.root, activityRuns(messages))) {
      const words = didOf(run.calls)
      if (!words) continue
      seen.add(node)
      if (did.has(node) && placed.has(node)) did.get(node)(words)
      else {
        const [said, say] = createSignal(words)
        did.set(node, say)
        put(node, () => <text fg={colours(context).ink3} wrapMode="word" flexShrink={1}>{said()}</text>, { hides: text, first: false })
      }
    }
    for (const node of [...did.keys()])
      if (!seen.has(node)) {
        if (placed.has(node)) undo(node)
        did.delete(node)
      }
  }
  // OpenCode made the conversation shorter: one line for the person; the summary, which is for the model, on request.
  function memory(messages) {
    for (const { message, node, parts } of compactionRows(context.renderer.root, messages)) {
      const ours = placed.has(node)
      const shows = isOpen(message.id)
      for (const part of parts) if (!part.ghosts) part.visible = shows
      if (ours) continue
      const at = clock(message.time?.created ?? Date.now())
      put(node, () => <Memory context={context} at={at} message={() => context.data.session.message.list(context.ui.router.current().sessionID)?.find((one) => one.id === message.id) ?? message} open={() => isOpen(message.id)} toggle={() => turn(message.id)} />)
      const undone = placed.get(node)
      if (undone) placed.set(node, () => {
        undone()
        for (const part of parts) if (!part.isDestroyed) part.visible = true
      })
    }
  }
  // What came of the person's sentence, under the answer that started the work (lib/trail.js).
  let following = null // { session, trails, state, dispose }
  function trails(session, messages) {
    if (following?.session !== session) {
      following?.dispose()
      following = createRoot((dispose) => {
        const state = useWork(() => session)
        const all = createMemo(() => {
          const items = state.started()
          if (!items.length || state().state === "off") return []
          const sessions = context.data.session
          const lists = new Map(sessions.family(session).map((id) => {
            const info = sessions.get(id)
            return [id, { messages: sessions.message.list(id) ?? [], parentID: info?.parentID ?? null, call: info?.metadata?.ghostShift?.call ?? null }]
          }))
          return trailsOf(lists, session, items)
        })
        return { session, all, state, dispose, rows: new Map() }
      }, owner.current)
    }
    const { all, state, rows } = following
    const here = all()
    for (const [under, node] of rows)
      if (!placed.has(node) || !here.some((trail) => trail.under === under)) {
        if (placed.has(node)) undo(node)
        rows.delete(under)
      }
    for (const { under } of here) {
      if (rows.has(under)) continue
      const answer = messages.find((message) => message.id === under)
      const node = answer && answerEnd(context.renderer.root, answer)
      if (!node || placed.has(node)) continue
      rows.set(under, node)
      put(node, () => <Trail context={context} trail={() => all().find((trail) => trail.under === under)} state={state} find={(ask) => seek(context, ask)} open={() => isOpen(under)} toggle={() => turn(under)} />, { last: true })
    }
  }
  function look() {
    for (const node of [...placed.keys()]) if (node.isDestroyed) undo(node)
    const route = context.ui.router.current()
    if (route.type !== "session" || !owner.current) return
    const session = route.sessionID
    const messages = context.data.session.message.list(session) ?? []
    const old = messages.some((message) => message.type === "user" && OLD_LABEL.test(message.text ?? "")) ? namesOf(session) : new Map()
    const child = Boolean(context.data.session.get(session)?.parentID)
    const who = (message) => (message.type === "synthetic" ? sentBy(message.metadata) : message.type === "user" ? wroteIt(message, { first: child && message === messages[0], by: old.get(message.id) }) : null)
    setHinted(messages.find((message) => folds(who(message)?.said ?? ""))?.id ?? null)
    const told = messages.filter((message) => sentBy(message.metadata)?.note?.end)
    const saidAbout = (end) => told.some((message) => sentBy(message.metadata).note.session === end.metadata.childID && Math.abs((message.time?.created ?? 0) - (end.time?.created ?? 0)) < 60_000)
    for (const { message, node, text } of endRows(context.renderer.root, messages)) {
      // Where ghost itself says how this helper ended, that says it all: the line goes, with the space above it.
      if (saidAbout(message)) hide(node)
      else if (!placed.has(node)) put(node, () => <EndLine context={context} message={message} />, { hides: text })
    }
    titles.follow(session)
    links()
    work(messages)
    memory(messages)
    if (!child) trails(session, messages)
    for (const { message, sent, node } of messageRows(context.renderer.root, messages)) {
      const { from, said, note } = sent ?? who(message)
      // The bar has its writer's colour; OpenCode's says which job answers, and is put back by it now and then.
      if (!sent && !context.data.session.input?.has?.(session, message.id)) node.parent.borderColor = toneOf(context, from)
      if (placed.has(node)) continue
      const at = message.time?.created ?? Date.now()
      if (typeof said !== "string") put(node, () => <Badge context={context} from={from} at={at} />)
      else
        put(node, () => <SentMessage context={context} titles={titles} from={from} said={said} note={note} at={at} bar={Boolean(sent)} open={() => isOpen(message.id)} toggle={() => turn(message.id)} hint={() => hinted() === message.id} />,
          sent ? { hides: node.getChildren().find((line) => line.getChildren?.()[1]?.plainText === message.description), pad: 0 } : { hides: node.getChildren().find((line) => line.plainText === message.text) })
    }
  }
  const timer = setInterval(() => {
    try {
      look()
    } catch {}
  }, 100)
  timer.unref?.()
  context.keymap.layer(() => ({ mode: "global", commands: [{ id: "ghost.messages.toggle", bind: "<leader>o", title: "Messages from programs and ghosts: open or fold them all", group: "ghost", palette: true, run: () => setOpen(({ all }) => ({ all: !all, turned: new Set() })) }] }))
  return () => {
    clearInterval(timer)
    following?.dispose()
    for (const node of [...placed.keys()]) undo(node)
    for (const [node, off] of linked) if (!node.isDestroyed) off()
  }
}

// A time on the trail: the clock's, with the day before it when that isn't today.
function when(at) {
  if (!at) return ""
  const day = new Date(at)
  return `${day.toDateString() === new Date().toDateString() ? "" : `${day.toLocaleDateString([], { month: "short", day: "numeric" })}, `}${clock(at)}`
}

// One path from the person's sentence to its result. Several things started by one answer share it, with how many got to
// each stop, and open into one line each.
function Trail(props) {
  const c = () => colours(props.context)
  const visit = ticketVisitor(props.context)
  const [width, setWidth] = createSignal(80)
  const [over, hover] = createSignal(false)
  const parts = createMemo(() => {
    const trail = props.trail()
    const now = new Map((props.state().items ?? []).map((item) => [item.key, item]))
    return (trail?.items ?? []).map((item) => ({ item: now.get(item.key) ?? item, stops: stopsOf(now.get(item.key) ?? item, trail.ask, { known: now.has(item.key) }) }))
  })
  const several = () => parts().length > 1
  const stops = createMemo(() => (several() ? stopsOfAll(parts().map((part) => part.stops)) : parts()[0]?.stops ?? []))
  const title = () => (several() ? `${parts().length} ${parts().every(({ item }) => item.card) ? "tickets" : "things"}` : workTitle(parts()[0].item))
  const ended = () => finished(stops())
  const silent = () => props.state().state === "unavailable"
  const tone = (stop) => (stop.bad ? c().red : stop.state === "done" ? c().done : stop.state === "open" ? c().ink3 : stop.wait ? c().amberText : c().info)
  const go = (stop) => (event) => {
    if (!stop.open) return
    event?.stopPropagation?.()
    if (stop.open.ask) props.find(stop.open.ask)
    else visit(stop.open)
  }
  const inner = () => width() - 4
  const path = createMemo(() => pathOf(stops(), inner()))
  const words = (stop) => [stop.label, stop.note ?? when(stop.at)].filter(Boolean).join(" · ")
  const blocked = () => parts().find(({ item }) => item.status?.blocked)?.item.status.blocked
  return (
    <box flexShrink={0}><Show when={stops().length}>
      <box marginTop={1} marginLeft={3} paddingLeft={2} paddingRight={2} flexShrink={0} backgroundColor={c().s1} ref={(box) => { box.onSizeChange = () => setWidth(box.width) }}>
        <Show when={!ended() || props.open()} fallback={
          <text fg={over() ? c().ink : c().ink2} wrapMode="none" onMouseUp={props.toggle} onMouseOver={() => hover(true)} onMouseOut={() => hover(false)}>
            <span style={{ fg: c().done }}>{"● "}</span>{fit(`${title()} · ${words(stops().at(-1))}`, inner() - 2)}
          </text>
        }>
          <text wrapMode="none" fg={c().ink} onMouseUp={() => (several() || ended()) && props.toggle()} onMouseOver={() => hover(true)} onMouseOut={() => hover(false)}>
            <span style={{ fg: c().info }}>{several() ? `${props.open() ? "▾" : "▸"} Following ` : "Following "}</span><b>{fit(title(), inner() - 34)}</b>
            <span style={{ fg: c().ink3 }}>{silent() ? "  no word from the company now" : over() && (several() || ended()) ? props.open() ? "  fold" : "  each of them" : ""}</span>
          </text>
          <Show when={path().cell >= 13} fallback={
            <text wrapMode="none" fg={c().ink2}><For each={stops()}>{(stop) => <span style={{ fg: tone(stop) }}>{`${markOfStop(stop)} `}</span>}</For>{fit(` ${words(standing(stops()))}`, inner() - stops().length * 2)}</text>
          }>
            <box flexDirection="row" flexShrink={0}>
              <For each={path().cells}>{({ stop, mark, label, line }) => (
                <box width={path().cell} flexShrink={0} onMouseUp={go(stop)}>
                  <text wrapMode="none"><span style={{ fg: tone(stop) }}>{mark}</span><span style={{ fg: line.startsWith("━") ? c().done : c().ink3 }}>{line}</span></text>
                  <text wrapMode="none" fg={stop.state === "open" ? c().ink3 : stop.state === "done" ? c().ink : tone(stop)}>{fit(label, path().cell - 1)}</text>
                  <text wrapMode="none" fg={c().ink3}>{fit(stop.note ?? when(stop.at), path().cell - 1)}</text>
                </box>
              )}</For>
            </box>
          </Show>
          <Show when={blocked()}><text fg={c().red} wrapMode="none">{fit(`! ${blocked()}`, inner())}</text></Show>
          <Show when={several() && props.open()}>
            <box marginTop={1} flexShrink={0}>
              <For each={parts()}>{({ item, stops: own }) => (
                <text wrapMode="none" fg={c().ink} onMouseUp={() => visit(item.open ?? {})}>
                  <For each={own}>{(stop) => <span style={{ fg: tone(stop) }}>{markOfStop(stop)}</span>}</For>{`  ${fit(workTitle(item), Math.max(12, Math.floor(inner() / 2)))}`}
                  <span style={{ fg: c().ink3 }}>{` · ${words(standing(own))}`}</span>
                </text>
              )}</For>
            </box>
          </Show>
        </Show>
      </box>
    </Show></box>
  )
}

// Back at a session: what waits for the person, then what changed since they left (lib/back.js). It stands above the prompt,
// so the draft and the place in the conversation stay as they were. Nothing changed: nothing is shown.
const AWAY = Number(process.env.GHOST_AWAY_MS) || AWAY_MS
function Back(props) {
  const { context } = props
  const c = () => colours(context)
  const dims = useTerminalDimensions()
  const sessions = context.data.session
  const id = props.sessionID
  if (!id || sessions.get(id)?.parentID) return null
  const work = props.useWork(() => id)
  const [company, setCompany] = createSignal({ state: "off" })
  createEffect(() => {
    const where = sessions.get(id)?.location?.directory
    if (where) onCleanup(untrack(() => props.feedFor(where).subscribe(setCompany)))
  })
  const needs = createMemo(() => needsOf(company().tickets?.groups))
  const [gone, setGone] = createSignal(null) // { from, to, look, how }: how "open", "hint" (one line), or "closed"
  const [all, showAll] = createSignal(false)
  const [width, setWidth] = createSignal(80)
  const how = (value) => setGone((was) => was && { ...was, how: value })
  let left = null // when the terminal lost the focus
  let pressed = Date.now()
  let saved = 0
  function save(at) {
    saved = at
    props.update((draft) => {
      draft.sessions = remember(JSON.parse(JSON.stringify(draft.sessions ?? {})), id, lookOf(at, { items: work().items, needs: needs() }), { work: work().state === "ok", needs: company().state === "ok" })
    })
  }
  const back = (from, look, show = "open") => {
    showAll(false)
    // What is known may be a minute old: read again now.
    work.refresh()
    const where = sessions.get(id)?.location?.directory
    if (where) void props.feedFor(where).refresh?.()
    setGone({ from, to: Date.now(), look, how: show === "open" && props.looks.asked ? "hint" : show })
  }
  const lookNow = () => props.looks.sessions?.[id] ?? null
  const before = untrack(lookNow)
  if (before && Date.now() - before.at >= AWAY) back(before.at, before)
  const blur = () => {
    left = Date.now()
    save(left)
  }
  const focus = () => {
    if (left && Date.now() - left >= AWAY) back(left, lookNow())
    left = null
    pressed = Date.now()
  }
  // A terminal that doesn't tell its focus: a long quiet may be a person who read, so it only says that something changed.
  const key = () => {
    const now = Date.now()
    if (now - pressed >= 2 * AWAY && !left && (!gone() || gone().how === "closed")) back(pressed, lookNow(), "hint")
    pressed = now
    if (now - saved > 30_000) save(now)
  }
  context.renderer.on("focus", focus)
  context.renderer.on("blur", blur)
  context.renderer.keyInput?.on?.("keypress", key)
  onCleanup(() => {
    context.renderer.off("focus", focus)
    context.renderer.off("blur", blur)
    context.renderer.keyInput?.off?.("keypress", key)
    save(left ?? Date.now())
  })
  const messages = () => sessions.message.list(id) ?? []
  const found = createMemo(() => {
    const { from, to, look } = gone() ?? {}
    return from ? changesOf({ from, to, look, session: id, messages: messages(), items: work().items, helpers: helpersOf(context, id, { now: to, claims: new Map() }), titleOf: workTitle }) : { answer: null, lines: [] }
  })
  const any = () => gone() && fresh(found(), needs(), gone().look)
  // The person's next message is about now again.
  createEffect(() => {
    const { to } = gone() ?? {}
    if (to && messages().some((message) => message.type === "user" && (message.time?.created ?? 0) > to && wroteIt(message).from.kind === "person")) untrack(() => gone().how !== "closed" && how("closed"))
  })
  const isOpen = () => any() && gone().how === "open"
  const says = (item) => isOpen() && found().lines.some((line) => line.key === item.key)
  props.lines.set(id, says)
  onCleanup(() => props.lines.get(id) === says && props.lines.delete(id))
  context.keymap.layer(() => ({ mode: "global", priority: 1000, enabled: isOpen, commands: [{ bind: "escape", run: () => how("closed") }] }))
  context.keymap.layer(() => ({ mode: "global", commands: [
    { id: "ghost.back.toggle", bind: "<leader>z", title: "Catch up: what changed while you were away", group: "ghost", palette: true, run: () => {
      if (any()) how(isOpen() ? "closed" : "open")
      else context.ui.toast.show({ title: "Catch up", message: gone() ? `Nothing changed since ${when(gone().from)}` : "You haven't been away from this session", variant: "info", duration: 5000 })
    } },
    { id: "ghost.back.asked", title: "Catch up: show it by itself, or only when asked", group: "ghost", palette: true, run: () => {
      props.update((draft) => { draft.asked = !draft.asked })
      context.ui.toast.show({ title: "Catch up", message: props.looks.asked ? "Only when asked: ctrl+x z" : "Shown when you come back", variant: "info", duration: 5000 })
    } },
  ] }))
  const visit = ticketVisitor(context)
  const go = (open) => {
    if (!open) return
    if (open.ask) seek(context, open.ask)
    else if (open.session) context.ui.router.navigate({ type: "session", sessionID: open.session })
    else visit(open)
  }
  const count = () => found().lines.length + (found().answer ? 1 : 0)
  const said = () => [needs().length ? `${needs().length} for you` : "", count() ? `${count()} ${count() === 1 ? "change" : "changes"}` : ""].filter(Boolean).join(", ")
  const most = () => (all() ? Infinity : dims().height < 36 ? 3 : LINES)
  const shown = () => (found().lines.length <= most() + 1 ? found().lines : found().lines.slice(-most()))
  const inner = () => width() - 4
  const Row = (row) => {
    const [over, hover] = createSignal(false)
    const time = () => field(!row.at ? "" : when(row.at).split(", ")[0], 10)
    return (
      <text wrapMode="none" fg={c().ink} bg={over() && row.open ? c().s2 : undefined} onMouseUp={() => go(row.open)} onMouseOver={() => hover(true)} onMouseOut={() => hover(false)}>
        <span style={{ fg: c().ink3 }}>{time()}</span><span style={{ fg: row.tone }}>{`${field(row.who, 13)} `}</span>{row.strong ? <b>{fit(row.title, inner() - 25)}</b> : fit(row.title, inner() - 25)}
        <span style={{ fg: row.bad ? c().red : c().ink2 }}>{row.words && inner() - 28 - Bun.stringWidth(row.title) > 8 ? ` · ${fit(row.words, inner() - 28 - Bun.stringWidth(row.title))}` : ""}</span>
      </text>
    )
  }
  return (
    <box flexShrink={0} ref={(box) => { box.onSizeChange = () => setWidth(box.width) }}>
      <Show when={any() && gone().how === "hint"}>
        <text paddingLeft={2} fg={c().info} wrapMode="none" onMouseUp={() => how("open")}>{`${said()} since ${when(gone().from)}`}<span style={{ fg: c().ink3 }}>{" · ctrl+x z"}</span></text>
      </Show>
      <Show when={isOpen()}>
        <box backgroundColor={c().s1} paddingLeft={2} paddingRight={2} marginBottom={1} flexShrink={0}>
          <box flexDirection="row" justifyContent="space-between">
            <text wrapMode="none" fg={c().info}><b>{`Since ${when(gone().from)}`}</b><span style={{ fg: c().ink3 }}>{` · ${span(gone().to - gone().from)}`}</span></text>
            <text wrapMode="none" fg={c().ink3} onMouseUp={() => how("closed")}>esc closes · ctrl+x z opens it again</text>
          </box>
          <Show when={company().state === "unavailable"}><text fg={c().amberText} wrapMode="none">{fit("What waits for you isn't known now: the company can't be reached", inner())}</text></Show>
          <For each={needs().slice(0, 3)}>{(need) => <Row {...need} who="For you" tone={c().amberText} strong />}</For>
          <Show when={needs().length > 3}><text fg={c().amberText} wrapMode="none">{`${" ".repeat(10)}+ ${needs().length - 3} more for you, in Tickets`}</text></Show>
          <Show when={found().answer}>{(answer) => <Row at={answer().at} who="Lead" tone={c().accentText} title={answer().text} words="" open={answer().open} strong />}</Show>
          <Show when={found().lines.length > shown().length}><FoldLine c={c()} toggle={() => showAll(true)}>{`${" ".repeat(10)}+ ${found().lines.length - shown().length} earlier`}</FoldLine></Show>
          <For each={shown()}>{(line) => <Row {...line} tone={line.bad ? c().red : c().info} />}</For>
        </box>
      </Show>
    </box>
  )
}

function Memory(props) {
  const c = () => colours(props.context)
  const [over, hover] = createSignal(false)
  const running = () => props.message().status === "running"
  return (
    <box paddingLeft={3} onMouseUp={props.toggle} onMouseOver={() => hover(true)} onMouseOut={() => hover(false)}>
      <text fg={over() ? c().ink : c().ink3} wrapMode="none">{running() ? "Tidying up its memory…" : `${props.open() ? "▾" : "▸"} Tidied up its memory, ${props.at}${over() ? props.open() ? "  fold" : "  what it kept" : ""}`}</text>
    </box>
  )
}

// The session on screen, for ghost to say how to go on with it once OpenCode has quit (bin/ghost.mjs, packages/brand
// epilogue.js): { version, session, title } while a session is open, nothing on the home screen. Written only when it
// changes, and only when ghost asked for it (GHOST_EXIT_NOTE). OpenCode's own epilogue is held back as it quits, and
// the session it named is the last note, marked `held`, so ghost knows nothing of OpenCode's reached the terminal.
function exitNote(context) {
  const file = process.env.GHOST_EXIT_NOTE
  if (!file) return () => {}
  const nonce = process.env.GHOST_EXIT_NONCE ?? null
  let last = null
  let held = false
  const put = (text) => {
    if (text === last) return
    last = text
    try {
      // A new file of this process's own each time (never one already there, nor a link), then put in place.
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
      const temp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
      fs.writeFileSync(temp, text, { mode: 0o600, flag: "wx" })
      fs.renameSync(temp, file)
    } catch {
      last = null
      try {
        fs.rmSync(file, { force: true })
      } catch {}
    }
  }
  // OpenCode writes its epilogue after the plugins' screens are gone, so the hold stays for the rest of the process.
  holdEpilogue(process.stdout, (found) => {
    held = true
    put(JSON.stringify({ version: context.app.version, session: found.session, title: found.title, nonce, held: true }))
  })
  return createRoot((dispose) => {
    createEffect(() => {
      const route = context.ui.router.current()
      const session = route.type === "session" ? context.data.session.get(route.sessionID) : null
      // The home screen is a note too ({ session: null }), written over the last one, so a session left earlier is
      // never taken for the one on screen; if it can't be written, the old note is removed instead.
      const text = JSON.stringify(session ? { version: context.app.version, session: session.id, title: session.title ?? "", nonce } : { version: context.app.version, session: null, nonce })
      if (!held) put(text)
    })
    return dispose
  })
}

// An order you type to your ghost yourself ("stop GS-12") may go to your company as yours: ghost's screen notes it as
// you press Enter on it in the prompt, before OpenCode sends it (packages/account said.js says why only there).
function typedNote(context) {
  const file = process.env[TYPED]
  if (!file) return () => {}
  const keys = createKeys()
  const input = context.renderer.keyInput
  const heard = (key) => keys.pressed(key)
  input?.on?.("keypress", heard)
  const pressed = () => {
    try {
      const text = context.renderer.currentFocusedEditor?.plainText
      const typed = keys.typed(text)
      keys.sent()
      if (!typed) return false
      const route = context.ui.router.current()
      noteTyped(file, { text, session: route.type === "session" ? route.sessionID : null })
    } catch {}
    return false // the key goes on to OpenCode, whose prompt sends the message
  }
  context.keymap.layer(() => ({ mode: "global", priority: 1000, commands: [{ bind: "return", run: pressed }] }))
  return () => input?.off?.("keypress", heard)
}

// A code block marked `bars` in an answer, drawn as bars once it is whole (packages/company bars.js); OpenCode's own
// block when it holds no chart, or when OpenCode's renderer is not there or not as we know it.
function charts(context) {
  try {
    return context.markdown?.registerCodeBlockRenderer("bars", (block, { defaultRender }) => {
      if (block.closed === false) return defaultRender()
      try {
        const lines = barLines(block.text, { columns: Math.max(40, (context.renderer.width ?? 80) - 12), measure: (text) => Bun.stringWidth(text) })
        if (lines) return new TextRenderable(context.renderer, { content: lines.join("\n"), fg: context.theme.text.base, width: "100%", height: lines.length, wrapMode: "none", marginTop: 1, flexShrink: 0 })
      } catch {}
      return defaultRender()
    })
  } catch {}
}

export default {
  id: "ghost.look",
  setup(context) {
    const [panel, update] = context.storage.store("ghost.company", { initial: { collapsed: false } })
    const toggle = () => update((draft) => { draft.collapsed = !draft.collapsed })
    const offTyped = typedNote(context)
    charts(context)

    // One feed per folder, shared by every sidebar that shows it; it reads only while one is subscribed.
    const feeds = new Map()
    const feedFor = (folder) => feeds.get(folder) ?? feeds.set(folder, createCompanyFeed({ folder })).get(folder)
    const lines = new Map() // session: whether "Catch up" shows an item's change now
    const visits = helperVisits(context)
    const useWork = workTracker(context, (session, item) => lines.get(session)?.(item) ?? false)
    const [crewPanel, updateCrew] = context.storage.store("ghost.crew", { initial: { collapsed: false, by: "task" } })
    const toggleCrew = () => updateCrew((draft) => { draft.collapsed = !draft.collapsed })
    const turnCrew = () => updateCrew((draft) => { draft.by = draft.by === "job" ? "task" : "job" })
    const [looks, updateLooks] = context.storage.store("ghost.looks", { initial: { sessions: {}, asked: false } })
    const [workPanel, updateWork] = context.storage.store("ghost.work", { initial: { collapsed: false } })
    const toggleWork = () => updateWork((draft) => { draft.collapsed = !draft.collapsed })
    context.keymap.layer(() => ({ mode: "global", commands: [
      { id: "ghost.crew.toggle", bind: "<leader>k", title: "Crew: fold or open", group: "ghost", palette: true, run: toggleCrew },
      { id: "ghost.crew.view", bind: "<leader>v", title: "Crew: by task or by job", group: "ghost", palette: true, run: turnCrew },
      { id: "ghost.work.toggle", bind: "<leader>j", title: "Work I started: fold or open", group: "ghost", palette: true, run: toggleWork },
      { id: "ghost.company.toggle", bind: "<leader>h", title: "Company: fold or open", group: "ghost", palette: true, run: toggle },
    ] }))
    keepsThoughts(context)
    const [strip, updateStrip] = context.storage.store("ghost.fleet.strip", { initial: { visible: false } })
    const titles = sessionTitles(context, feedFor)
    const sessionOwner = { current: null } // what ghost draws among a session's messages is drawn with, as homeOwner is
    const offs = [
      registerTickets(context, feedFor, useWork), registerFleet(context, feedFor, useWork, updateStrip),
      registerTimeline(context, feedFor, useWork, NextTurn, "next", "Next turn"),
      registerTimeline(context, feedFor, useWork, StageLines, "stages", "Stage lines"),
      registerTimeline(context, feedFor, useWork, HoldBoard, "holds", "Why it waits"),
      registerTimeline(context, feedFor, useWork, Throughput, "throughput", "Throughput"),
      registerTimeline(context, feedFor, useWork, Evaluation, "evaluate", "Evaluate the system"),
      registerTimeline(context, feedFor, useWork, VectorRecord, "vector", "VECTOR's record: what it did and why"),
      startScreen(context, feedFor), exitNote(context), offTyped, registerPage(context, titles), senders(context, sessionOwner, titles, useWork), titles.close,
    ]
    offs.push(
      context.ui.slot({ replace: "home.footer", render: () => {
        // The home screen's own owner: the start screen is drawn with it, so it has the screen's renderer.
        homeOwner.current = getOwner()
        homeOwner.drawn?.()
        return <HomeFooter context={context} />
      } }),
      context.ui.slot({ append: "prompt.footer.status", render: (input) => <PromptLine context={context} sessionID={input.sessionID} /> }),
      context.ui.slot({ append: "session.composer.top", render: (input) => ((sessionOwner.current = getOwner()),
        <box flexShrink={0}>
          <Back context={context} sessionID={input.sessionID} useWork={useWork} feedFor={feedFor} looks={looks} update={updateLooks} lines={lines} />
          <Working context={context} sessionID={input.sessionID} useWork={useWork} titles={titles} />
          <Show when={context.data.session.get(input.sessionID)?.parentID}>
            <text paddingLeft={2} fg={colours(context).ink3} wrapMode="none" onMouseUp={() => visits.open(input.sessionID)}><span style={{ fg: colours(context).info }}>ctrl+x d</span>{` write to ${whoOf(context.data.session.get(input.sessionID)).character}, or to VECTOR once it has ended`}</text>
          </Show>
          <Show when={strip.visible}><FleetStrip context={context} sessionID={input.sessionID} feedFor={feedFor} useWork={useWork} /></Show>
        </box>
      ) }),
      context.ui.slot({ prepend: "sidebar.content", render: (input) => {
        // What Work I started and Company take of the screen's lines is theirs: the crew folds before they are pushed out.
        const size = useTerminalDimensions()
        const [others, setOthers] = createSignal(0)
        const room = () => size().height - others() - 8 // the title above, the folder below, the heading and the Lead
        return (
          <box flexShrink={0}>
            <Crew context={context} sessionID={input.sessionID} collapsed={crewPanel.collapsed} toggle={toggleCrew} by={crewPanel.by} room={room} visits={visits} />
            <box flexShrink={0} ref={(box) => { box.onSizeChange = () => setOthers(box.height) }}>
              <WorkStarted context={context} sessionID={input.sessionID} useWork={useWork} collapsed={workPanel.collapsed} toggle={toggleWork} />
              <Company context={context} sessionID={input.sessionID} feedFor={feedFor} collapsed={panel.collapsed} toggle={toggle} />
            </box>
          </box>
        )
      } }),
    )
    const opened = openedFor()
    // A toast when work changes hands: the receiving job's mark first.
    const parentName = (session) => whoOf(session?.parentID ? context.data.session.get(session.parentID) : null).short
    offs.push(
      context.data.on("session.created", (event) => {
        const { parentID, title, sessionID } = event.data ?? {}
        if (goesThere({ opened, session: sessionID, route: context.ui.router.current(), draft: context.renderer.currentFocusedEditor?.plainText })) context.ui.router.navigate({ type: "session", sessionID })
        if (!parentID) return
        const session = context.data.session.get(event.data.sessionID) ?? { ...event.data, id: event.data.sessionID }
        const who = whoOf(session)
        context.ui.toast.show({ title: `${who.mark.glyph} ${who.name}`, message: `${parentName(session)} → ${who.short}: ${who.topic ?? withoutIds(goalOf({ session: { title } }))}`, variant: "info", duration: 4000 })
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
    // OpenCode's screen leaves out a question its event names no folder for, such as one a plugin asks (lib/yes.js):
    // fetch that session's questions then.
    offs.push(
      context.data.on("form.created", (event) => {
        const { form } = context.data.session
        const sessionID = event.data?.form?.sessionID
        if (event.location || !sessionID || sessionID === "global" || !form?.sync) return
        form.invalidate?.(sessionID)
        void Promise.resolve(form.sync(sessionID)).catch(() => {})
      }),
    )
    return () => {
      for (const off of offs) off()
    }
  },
}
