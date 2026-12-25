// Several delegated jobs at once: the cap per caller and the line behind it (lib/children.js), and a git
// worktree of its own for each job that writes code (lib/worktree.js), through the delegate tool.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { delegate } from "../server.js"
import { createChildren, maxChildren } from "../lib/children.js"
import { createRunWait } from "../lib/runwait.js"
import { makeWorktree } from "../lib/worktree.js"
import { createRelay } from "../lib/relay.js"
import { resolveAll, agentId } from "../../../packages/jobs/src/index.js"

// Every synchronous child gets a time limit: a blocked spawnSync stops the test runner's own timeout too.
const SYNC = { timeout: 60_000, killSignal: "SIGKILL" }

const tick = () => new Promise((resolve) => setImmediate(resolve))
const brief = (job, extra = {}) => ({ job, goal: `Do the ${job} part.`, deliverable: "One line.", scope: "This folder.", check: "The line is there.", stopWhen: "One step.", ...extra })
const live = new Map(resolveAll({}).filter((row) => !row.unavailable).map((row) => [agentId(row.job, row.lane), row]))

// OpenCode 2.4.5's sessions as far as delegate uses them: a child starts in its parent's folder, and
// session.move puts it in another (`move: false`: an OpenCode without session.move).
function fakeCtx({ folder = null, move = true } = {}) {
  const created = []
  const prompts = []
  const moved = []
  const removed = []
  const where = new Map()
  return {
    created,
    prompts,
    moved,
    removed,
    session: {
      get: async ({ sessionID }) => {
        const directory = where.get(sessionID) ?? folder
        return { id: sessionID, ...(directory ? { location: { directory } } : {}) }
      },
      create: async (input) => {
        created.push(input)
        const id = `child_${created.length}`
        where.set(id, input.parentID ? (where.get(input.parentID) ?? folder) : (input.location?.directory ?? folder))
        return { id }
      },
      prompt: async (input) => (prompts.push(input), { id: "msg" }),
      remove: async ({ sessionID }) => removed.push(sessionID),
      ...(move ? { move: async ({ sessionID, location }) => (moved.push({ sessionID, directory: location.directory }), where.set(sessionID, location.directory)) } : {}),
    },
  }
}

function gitRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-wt-"))
  const git = (...args) => execFileSync("git", ["-C", dir, ...args], { stdio: "ignore", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" }, ...SYNC })
  git("init", "-q", "-b", "main")
  fs.writeFileSync(path.join(dir, "a.txt"), "a\n")
  git("add", "a.txt")
  git("commit", "-qm", "first")
  return dir
}

test("the cap: up to max start at once, the rest wait in line and start in order as jobs finish", async () => {
  const children = createChildren({ max: 2 })
  const started = []
  const start = (id) => async () => (started.push(id), id)
  const a = children.admit("lead", start("a"))
  const b = children.admit("lead", start("b"))
  const c = children.admit("lead", start("c"))
  const d = children.admit("lead", start("d"))
  assert.ok(a.started && b.started, "two start")
  assert.deepEqual([c.queued, d.queued], [1, 2], "two wait, in order")
  await Promise.all([a.started, b.started])
  assert.deepEqual(started, ["a", "b"])
  assert.equal(children.running("lead"), 2)
  children.finished("a")
  await tick()
  assert.deepEqual(started, ["a", "b", "c"])
  children.finished("unknown") // not one of ours: nothing happens
  children.finished("b")
  await tick()
  assert.deepEqual(started, ["a", "b", "c", "d"])
  assert.equal(children.queued("lead"), 0)
  // Another caller has its own slots.
  assert.ok(children.admit("other", start("x")).started)
})

test("the cap counts a job that is still starting, and a start that fails frees its slot", async () => {
  const children = createChildren({ max: 1 })
  let release
  const slow = () => new Promise((resolve) => (release = () => resolve("slow")))
  const first = children.admit("lead", slow)
  assert.ok(first.started)
  assert.equal(children.admit("lead", async () => "second").queued, 1, "the slot is taken before the start resolves")
  release()
  await first.started
  children.finished("slow")
  await tick()
  assert.equal(children.running("lead"), 1)

  const failing = createChildren({ max: 1 })
  await assert.rejects(failing.admit("lead", async () => { throw new Error("no") }).started)
  assert.equal(failing.running("lead"), 0)
})

test("maxChildren comes from ghost.json's delegation, 3 by default", () => {
  assert.equal(maxChildren(undefined), 3)
  assert.equal(maxChildren({ maxChildren: 5 }), 5)
  assert.equal(maxChildren({ maxChildren: 0 }), 3)
})

test("three delegate calls in one reply start together; past the cap the next is queued and starts when one finishes", async () => {
  const ctx = fakeCtx()
  const children = createChildren({ max: 2 })
  const context = { sessionID: "ses_lead", agent: "lead" }
  const results = await Promise.all(["scout", "researcher", "reviewer"].map((job) => delegate(ctx, live, "lab", brief(job), context, null, null, null, { children })))
  assert.match(results[0].content, /^Started the Scout on /)
  assert.match(results[1].content, /^Started the Researcher on /)
  assert.match(results[2].content, /^Queued the Reviewer: 2 jobs are already running for this session \(at most 2 at once; delegation\.maxChildren in ghost\.json\)/)
  assert.deepEqual(ctx.created.map((c) => c.agent), ["scout", "researcher"])
  children.finished("child_1")
  await tick()
  await tick()
  assert.deepEqual(ctx.created.map((c) => c.agent), ["scout", "researcher", "reviewer"])
  assert.equal(ctx.prompts.length, 3)
})

test("a job that writes code gets its own git worktree on a new branch; read-only jobs do not", async (t) => {
  const repo = gitRepo()
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-state-"))
  const saved = process.env.XDG_STATE_HOME
  process.env.XDG_STATE_HOME = state
  t.after(() => {
    if (saved === undefined) delete process.env.XDG_STATE_HOME
    else process.env.XDG_STATE_HOME = saved
    fs.rmSync(repo, { recursive: true, force: true })
    fs.rmSync(state, { recursive: true, force: true })
  })
  const ctx = fakeCtx({ folder: repo })
  const noted = []
  const relay = { note: (session, info) => noted.push({ session, ...info }), watch: () => assert.fail("a child is not relayed") }
  const context = { sessionID: "ses_lead", agent: "lead" }
  const [quick, standard, scout] = await Promise.all([
    delegate(ctx, live, "lab", brief("builder", { lane: "quick" }), context, null, null, null, { children: createChildren(), relay }),
    delegate(ctx, live, "lab", brief("builder"), context, null, null, null, { children: createChildren(), relay }),
    delegate(ctx, live, "lab", brief("scout"), context, null, null, null, { children: createChildren(), relay }),
  ])
  // made in the order they are ready: the Scout's at once, the Builders' after their worktrees
  const made = (agent) => ctx.created.find((c) => c.agent === agent)
  const idOf = (agent) => `child_${ctx.created.findIndex((c) => c.agent === agent) + 1}`
  const [a, b, c] = [made("builder-quick"), made("builder"), made("scout")]
  // Every job is OpenCode's child of the caller, so OpenCode wakes the caller with its answer and `ghost run`
  // waits for it; a Builder is then moved to its worktree.
  for (const created of [a, b, c]) assert.equal(created.parentID, "ses_lead")
  const dirOf = (agent) => ctx.moved.find((m) => m.sessionID === idOf(agent))?.directory
  assert.ok(dirOf("builder-quick").startsWith(path.join(state, "ghost-shift", "worktrees")), dirOf("builder-quick"))
  assert.notEqual(dirOf("builder-quick"), dirOf("builder"), "each Builder has its own worktree")
  assert.equal(dirOf("scout"), undefined, "the Scout reads the caller's folder")
  for (const agent of ["builder-quick", "builder"]) {
    const branch = execFileSync("git", ["-C", dirOf(agent), "branch", "--show-current"], { encoding: "utf8", ...SYNC }).trim()
    assert.equal(branch, made(agent).metadata.ghostShift.branch)
    assert.equal(made(agent).metadata.ghostShift.worktree, dirOf(agent))
    assert.match(branch, /^ghost\/builder(-quick)?-[0-9a-f]{6}$/)
    assert.ok(fs.existsSync(path.join(dirOf(agent), "a.txt")), "made from the caller's commit")
  }
  assert.deepEqual(noted.map((n) => n.session).sort(), [idOf("builder"), idOf("builder-quick")].sort(), "job.returned is recorded for the jobs in worktrees")
  assert.ok(ctx.prompts.findIndex((p) => p.sessionID === idOf("builder-quick")) >= 0)
  assert.match(quick.content, /Started the Builder \(quick lane\) on \S+ in its own worktree .* \(branch ghost\/builder-quick-[0-9a-f]{6}\)/)
  assert.match(quick.content, /even after your turn ends/)
  assert.match(quick.content, /Do not check on it \(your folder does not show its changes/)
  assert.match(standard.content, /in its own worktree/)
  assert.doesNotMatch(scout.content, /worktree/)
  const briefOf = (agent) => ctx.prompts.find((p) => p.sessionID === idOf(agent)).text
  assert.match(briefOf("builder-quick"), /Where you work: your own git worktree/)
  assert.match(briefOf("builder-quick"), /Do not push or merge/)
  assert.doesNotMatch(briefOf("scout"), /Where you work/)
})

test("in a folder of several repositories, `repo` says which one: a Builder's worktree comes from it, a Scout starts in it", async (t) => {
  const org = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-org-"))
  const repo = gitRepo()
  fs.renameSync(repo, path.join(org, "app"))
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-state-"))
  const saved = process.env.XDG_STATE_HOME
  process.env.XDG_STATE_HOME = state
  t.after(() => {
    if (saved === undefined) delete process.env.XDG_STATE_HOME
    else process.env.XDG_STATE_HOME = saved
    fs.rmSync(org, { recursive: true, force: true })
    fs.rmSync(state, { recursive: true, force: true })
  })
  const context = { sessionID: "ses_lead", agent: "lead" }
  const plain = await delegate(fakeCtx({ folder: org }), live, "lab", brief("builder"), context, null, null, null, { children: createChildren() })
  assert.match(plain.content, /no worktree: not a git repository; when this folder holds several repositories, name the job's with `repo`/)
  const ctx = fakeCtx({ folder: org })
  const built = await delegate(ctx, live, "lab", brief("builder", { repo: "app" }), context, null, null, null, { children: createChildren(), relay: { note: () => {} } })
  assert.match(built.content, /in its own worktree .*\/app-[0-9a-f]{8}\/builder-[0-9a-f]{6}/)
  assert.match(ctx.prompts[0].text, /Repository: app/)
  const scoutCtx = fakeCtx({ folder: org })
  await delegate(scoutCtx, live, "lab", brief("scout", { repo: "app" }), context, null, null, null, { children: createChildren() })
  assert.deepEqual(scoutCtx.moved, [{ sessionID: "child_1", directory: path.join(org, "app") }])
  const missing = await delegate(fakeCtx({ folder: org }), live, "lab", brief("builder", { repo: "nope" }), context, null, null, null, { children: createChildren() })
  assert.match(missing.content, /^Not delegated: there is no folder nope/)
  const outside = await delegate(fakeCtx({ folder: org }), live, "lab", brief("builder", { repo: "../x" }), context, null, null, null, { children: createChildren() })
  assert.match(outside.content, /`repo` is a path under this folder/)

  // In a ghost that loads project settings, a repository with settings of its own needs its own yes.
  const root = process.env.GHOST_PROJECT_ROOT
  process.env.GHOST_PROJECT_ROOT = fs.realpathSync(org)
  t.after(() => (root === undefined ? delete process.env.GHOST_PROJECT_ROOT : (process.env.GHOST_PROJECT_ROOT = root)))
  const send = async (job) => {
    const ctx = fakeCtx({ folder: org })
    const { content } = await delegate(ctx, live, "lab", brief(job, { repo: "app" }), context, null, null, null, { children: createChildren(), relay: { note: () => {} } })
    return { content, started: ctx.prompts.length }
  }
  assert.equal((await send("scout")).started, 1, "one without settings needs none")
  fs.writeFileSync(path.join(org, "app", "opencode.json"), "{}")
  for (const job of ["scout", "builder"]) {
    const { content, started } = await send(job)
    assert.match(content, /^Not delegated: .*app has settings of its own that nobody has allowed: run `ghost trust` there/)
    assert.equal(started, 0)
  }
})

test("an OpenCode that cannot move a session: the Builder runs as a session of its worktree and ghost relays its answer", async (t) => {
  const repo = gitRepo()
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-state-"))
  const saved = process.env.XDG_STATE_HOME
  process.env.XDG_STATE_HOME = state
  t.after(() => {
    if (saved === undefined) delete process.env.XDG_STATE_HOME
    else process.env.XDG_STATE_HOME = saved
    fs.rmSync(repo, { recursive: true, force: true })
    fs.rmSync(state, { recursive: true, force: true })
  })
  const ctx = fakeCtx({ folder: repo, move: false })
  const watched = []
  const relay = { note: () => assert.fail("not a child"), watch: (session, info) => watched.push({ session, ...info }) }
  const result = await delegate(ctx, live, "lab", brief("builder"), { sessionID: "ses_lead", agent: "lead" }, null, null, null, { children: createChildren(), relay })
  assert.equal(ctx.created.length, 2, "the child is made, then made again as a session of the worktree")
  assert.deepEqual(ctx.removed, ["child_1"])
  const alone = ctx.created[1]
  assert.equal(alone.parentID, undefined)
  assert.ok(alone.location.directory.startsWith(path.join(state, "ghost-shift", "worktrees")))
  assert.deepEqual(watched.map((w) => [w.session, w.caller, w.tree.directory]), [["child_2", "ses_lead", alone.location.directory]])
  assert.equal(ctx.prompts[0].sessionID, "child_2")
  assert.match(result.content, /\(session child_2\)/)
})

test("a job that is OpenCode's child in a worktree: ghost records job.returned and sends no answer of its own", async () => {
  const prompts = []
  const emitted = []
  const relay = createRelay({ ctx: () => ({ session: { prompt: async (input) => prompts.push(input) } }), translator: null, log: { emit: async (...args) => emitted.push(args) } })
  const tree = { directory: "/state/worktrees/repo-1/builder-abc123", branch: "ghost/builder-abc123" }
  relay.note("ses_job", { caller: "ses_lead", tree })
  assert.equal(await relay.ended("ses_job", "succeeded"), false)
  assert.equal(prompts.length, 0, "OpenCode brings a child's answer back itself")
  assert.deepEqual(emitted[0].slice(0, 3), ["ses_lead", "job.returned", { child: "ses_job", outcome: "succeeded", worktree: tree.directory, branch: tree.branch }])
  assert.equal(await relay.ended("ses_job", "succeeded"), false)
  assert.equal(emitted.length, 1, "recorded once")
})

test("outside a git repository, or with worktrees off, a Builder works in the caller's folder and says why", async () => {
  const plain = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-plain-"))
  const ctx = fakeCtx({ folder: plain })
  const context = { sessionID: "ses_lead", agent: "lead" }
  const result = await delegate(ctx, live, "lab", brief("builder"), context, null, null, null, { children: createChildren() })
  assert.equal(ctx.created[0].location, undefined)
  assert.equal(ctx.moved.length, 0)
  assert.match(result.content, /in this folder \(no worktree: not a git repository; when this folder holds several repositories, name the job.s with `repo`\)/)
  const off = await delegate(fakeCtx({ folder: plain }), live, "lab", brief("builder"), context, null, null, null, { children: createChildren(), worktrees: false })
  assert.doesNotMatch(off.content, /worktree/)
  assert.deepEqual(await makeWorktree(null, { job: "builder" }), { none: "the caller's folder is not known" })
  fs.rmSync(plain, { recursive: true, force: true })
})

test("a job in its own worktree has its answer sent to the caller when it ends, once, with a job.returned event", async () => {
  const prompts = []
  const emitted = []
  const expected = []
  const relay = createRelay({
    ctx: () => ({ session: { prompt: async (input) => prompts.push(input) } }),
    translator: { lastText: (s) => (s === "ses_job" ? "built.txt written and committed" : null), expectMessage: (...args) => expected.push(args) },
    log: { emit: async (...args) => emitted.push(args) },
  })
  const tree = { directory: "/state/worktrees/repo-1/builder-abc123", branch: "ghost/builder-abc123" }
  relay.watch("ses_job", { caller: "ses_lead", name: "the Builder", tree })
  assert.equal(await relay.ended("ses_other", "succeeded"), false, "a session it does not watch is left alone")
  assert.equal(await relay.ended("ses_job", "succeeded"), true)
  assert.equal(prompts.length, 1)
  assert.equal(prompts[0].sessionID, "ses_lead")
  assert.match(prompts[0].text, /^Answer from the Builder \(session ses_job\), which finished\. It worked in its own git worktree \/state\/worktrees\/repo-1\/builder-abc123, on the branch ghost\/builder-abc123:\n\nbuilt\.txt written and committed$/)
  assert.deepEqual(expected[0], ["ses_lead", prompts[0].text, "ghost"], "marked as ghost's message, not the person's")
  assert.deepEqual(emitted[0].slice(0, 3), ["ses_lead", "job.returned", { child: "ses_job", outcome: "succeeded", worktree: tree.directory, branch: tree.branch }])
  assert.equal(await relay.ended("ses_job", "succeeded"), false, "sent once")
  relay.watch("ses_job2", { caller: "ses_lead", name: "the Designer", tree })
  await relay.ended("ses_job2", "failed")
  assert.match(prompts[1].text, /which ended \(failed\)\..*\n\n\(it ended without an answer\)$/s)
})

test("ghost run holds the Lead until every job's answer has arrived, and no longer", async () => {
  const children = createChildren({ max: 1 })
  let push
  const queue = []
  const events = { async *[Symbol.asyncIterator]() { for (;;) { while (queue.length) yield queue.shift(); await new Promise((resolve) => (push = resolve)) } } }
  const send = (type, inboxID) => (queue.push({ type: `session.inbox.${type}`, data: { sessionID: "lead", inboxID } }), push?.())
  const wait = createRunWait({ subscribe: () => events, children, graceMs: 120, pollMs: 5 })
  const held = async (promise, ms = 40) => (await Promise.race([promise.then(() => "free"), new Promise((resolve) => setTimeout(resolve, ms, "held"))])) === "held"
  const idle = () => wait.idle({ sessionID: "lead" })
  assert.ok(!(await held(idle())), "nothing was handed out")
  await children.admit("lead", async () => "one").started
  children.admit("lead", async () => "two")
  const first = idle()
  assert.ok(await held(first), "one job works, one is in line")
  wait.ended(children.finished("one"))
  assert.ok(await held(first), "its answer is still on the way, and the second works")
  send("enqueued", "a")
  assert.ok(!(await held(first)), "an answer is there: the Lead gets its turn")
  send("delivered", "a")
  await new Promise((resolve) => setTimeout(resolve, 10))
  wait.ended(children.finished("two"))
  const second = idle()
  assert.ok(await held(second), "the last job ended before the Lead was idle: its answer is awaited")
  send("enqueued", "b")
  assert.ok(!(await held(second)))
  send("delivered", "b")
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.ok(!(await held(idle())), "all answers are in")
  wait.ended("lead")
  assert.ok(!(await held(idle(), 300)), "an answer that never comes does not hold the run for ever")
  wait.close()
})
