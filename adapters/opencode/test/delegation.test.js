// Several delegated jobs at once: the cap per caller and the line behind it (lib/children.js), and a git
// worktree of its own for each job that writes code (lib/worktree.js), through the delegate tool.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { delegate, namedRow } from "../server.js"
import { createChildren, maxChildren } from "../lib/children.js"
import { rankOf } from "../lib/asked.js"
import { createNames } from "../lib/names.js"
import { createRunWait } from "../lib/runwait.js"
import { makeWorktree } from "../lib/worktree.js"
import { createPerson, needsYes } from "../lib/yes.js"
import { changeDiff, startOf } from "../lib/review.js"
import { createCopies, readRepositories } from "../../../packages/copies/src/index.js"
import { answersFile, inspect, save } from "../../../packages/trust/src/index.js"
import { createRelay } from "../lib/relay.js"
import { createUsual } from "../lib/usual.js"
import { continueJob } from "../lib/onward.js"
import { tempDir } from "../../../test/temp.js"
import { serverMap } from "../lib/servers.js"
import { resolveAll, agentId, seatOf } from "../../../packages/jobs/src/index.js"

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
      synthetic: async (input) => (prompts.push(input), { id: "msg" }),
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

test("the cap counts per model: a job on a plan starts while the jobs on your own model wait for each other", async () => {
  const children = createChildren({ max: 2, seat: (model) => seatOf(model, { local: "small:8b", "local-coder": "coder:30b" }) })
  const started = []
  const admit = (id, model, rank) => children.admit("lead", async () => (started.push(id), id), { model, rank })
  for (const id of ["a", "b"]) await admit(id, "small:8b").started
  assert.equal(admit("c", "coder:30b").queued, 1, "your own models share their places")
  await admit("astra", "chatgpt-main").started
  await admit("opus", "CC:opus-5.5").started
  assert.deepEqual(started, ["a", "b", "astra", "opus"])
  children.finished("astra")
  await tick()
  assert.equal(children.queued("lead"), 1, "a plan's free place is not theirs")
  // A job whose plan ran out goes on with your own model: it takes a place there, and leaves its own.
  children.moved("opus", "small:8b")
  children.finished("a")
  await tick()
  assert.equal(children.queued("lead"), 1)
  children.finished("opus")
  await tick()
  assert.deepEqual(started, ["a", "b", "astra", "opus", "c"])
})

test("what the person asked for goes first in line, in the order they asked", async () => {
  const children = createChildren({ max: 1 })
  const started = []
  const admit = (id, model, rank) => children.admit("lead", async () => (started.push(id), id), { model, rank })
  await admit("running", "m", 0).started
  assert.deepEqual([admit("program", "m", 0), admit("check", "m", 1), admit("ask 1", "m", 2), admit("ask 2", "m", 2)].map(({ queued }) => queued), [1, 1, 1, 2])
  for (const id of ["running", "ask 1", "ask 2", "check"]) {
    children.finished(id)
    await tick()
  }
  assert.deepEqual(started, ["running", "ask 1", "ask 2", "check", "program"])
})

test("whose ask a job is, from the session's log", () => {
  const said = (inbox, by) => ({ type: "message.user", actor: by ? "remote" : "person", data: { inbox, ...(by ? { by } : {}) } })
  const taken = (inbox) => ({ type: "message.taken", actor: "ghost", data: { inbox, read: true } })
  const own = { type: "message.user", actor: "ghost", data: { inbox: "g" } }
  const ended = { type: "run.ended", actor: "ghost", data: { outcome: "succeeded" } }
  assert.equal(rankOf([]), 2)
  assert.equal(rankOf([said("1"), taken("1")]), 2)
  assert.equal(rankOf([said("1"), taken("1"), ended, own, taken("g")]), 1, "a job came back: the next step is not a new ask")
  assert.equal(rankOf([said("1"), taken("1"), ended, own, taken("g"), said("2"), taken("2")]), 2, "a new message in that turn")
  assert.equal(rankOf([said("1", "Script"), taken("1")]), 0)
  assert.equal(rankOf([said("1", "Script"), taken("1"), said("2")]), 0, "the person's, not read yet")
  assert.equal(rankOf([said("1", "Script"), taken("1"), said("2"), taken("2")]), 2)
})

test("a job whose model the person named runs on that one, or not at all", async () => {
  const servers = serverMap({})
  const ctx = { ...fakeCtx(), model: { list: async () => ({ data: [{ id: "chatgpt-main", providerID: "lab", name: "GPT-6.3 Astra · ChatGPT plan" }, { id: "local-coder", providerID: "lab", name: "local-coder" }] }) } }
  const named = (job, lane, name) => namedRow(ctx, { available: new Set(["chatgpt-main", "local-coder"]), servers }, job, lane, name)
  const send = (extra, fallover = null) => delegate(ctx, live, "lab", brief("writer", extra), { sessionID: "ses_lead", agent: "lead" }, null, null, fallover, { children: createChildren(), named, worktrees: false })
  await send({})
  await send({ model: "Astra" })
  assert.deepEqual(ctx.created.map(({ model }) => model.id), ["local-coder", "chatgpt-main"])
  assert.match((await send({ model: "Gemini" })).content, /^Not delegated: the Writer does not run on Gemini; it can run on local-coder, GPT-6\.3 Astra · ChatGPT plan\./)
  assert.match((await send({ model: "Astra" }, { current: (job, lane, row) => (row.model === "chatgpt-main" ? null : row) })).content, /^Not delegated: the Writer can't run on chatgpt-main now: its plan ran out or its server is down\./)
  assert.match((await send({ model: " " })).content, /`model` is the model the person named/)
  assert.equal(ctx.created.length, 2)
})

test("maxChildren comes from ghost.json's delegation, none by default", () => {
  assert.equal(maxChildren(undefined), null)
  assert.equal(maxChildren({ maxChildren: 5 }), 5)
  assert.equal(maxChildren({ maxChildren: 0 }), null)
})

test("three delegate calls in one reply start together; past the cap the next is queued and starts when one finishes", async () => {
  const ctx = fakeCtx()
  const children = createChildren({ max: 2 })
  const context = { sessionID: "ses_lead", agent: "lead" }
  const results = await Promise.all(["scout", "researcher", "verifier"].map((job) => delegate(ctx, live, "lab", brief(job), context, null, null, null, { children })))
  assert.match(results[0].content, /^Started the Scout Skye on /)
  assert.match(results[1].content, /^Started the Researcher Ian on /)
  assert.match(results[2].content, /^Queued the Verifier: 2 jobs of this session are already running on local \(at most 2 at once there now\)\. It starts when a place opens, and/)
  assert.deepEqual(ctx.created.map((c) => c.agent), ["scout", "researcher"])
  children.finished("child_1")
  await tick()
  await tick()
  assert.deepEqual(ctx.created.map((c) => c.agent), ["scout", "researcher", "verifier"])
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
  assert.match(quick.content, /Started the Builder Max \(quick lane\) on \S+ in its own worktree .* \(branch ghost\/builder-quick-[0-9a-f]{6}\)/)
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
})

test("a repository ghost keeps a copy of: a Scout reads it as it is now, every job is told, and work stays in the checkout", async (t) => {
  const from = gitRepo()
  const org = tempDir("ghost-org-")
  const state = tempDir("ghost-state-")
  const data = tempDir("ghost-data-")
  const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { ...SYNC, cwd, encoding: "utf8" }).trim()
  git(org, "clone", "-q", from, "app")
  const saved = process.env.XDG_STATE_HOME
  process.env.XDG_STATE_HOME = state
  t.after(() => {
    if (saved === undefined) delete process.env.XDG_STATE_HOME
    else process.env.XDG_STATE_HOME = saved
    execFileSync("chmod", ["-R", "u+w", data], SYNC)
    fs.rmSync(from, { recursive: true, force: true })
  })
  fs.writeFileSync(path.join(from, "new.txt"), "new")
  git(from, "add", "-A")
  git(from, "commit", "-qm", "newer")
  const head = git(from, "rev-parse", "HEAD").slice(0, 12)
  const copies = createCopies({ list: readRepositories({ app: { from }, far: { from }, theirs: { from, company: "acme" }, gone: { from: path.join(org, "nowhere") } }), env: { ...process.env, XDG_DATA_HOME: data } })
  const send = async (job, extra = {}, companyAt = () => null, { folder = org, ...more } = {}) => {
    const ctx = fakeCtx({ folder })
    const said = await delegate(ctx, live, "lab", brief(job, extra), { sessionID: "ses_lead", agent: "lead" }, null, null, null, { children: createChildren(), relay: { note: () => {} }, copies, companyAt, ...more })
    return { said: said.content, text: ctx.prompts[0]?.text ?? "", at: ctx.moved[0]?.directory ?? null }
  }
  const scout = await send("scout", { repo: "app" })
  assert.equal(scout.at, path.join(data, "ghost-shift", "repositories", "app", "at", head))
  assert.ok(fs.existsSync(path.join(scout.at, "new.txt")))
  assert.match(scout.said, /It reads app as it is now/)
  const lines = scout.text.split("\n")
  assert.match(lines[2], /^The repositories as they are now/)
  assert.match(lines[3], new RegExp(`^- app: .*at/${head} \\(\\S+ at ${head}, committed .*; looked at just now\\)$`))
  assert.ok(scout.text.indexOf("Any other checkout") < scout.text.indexOf("Goal:"))
  assert.ok(scout.text.includes(`The Lead's own checkout of it is ${path.join(org, "app")}`))
  assert.doesNotMatch(scout.text, /theirs/)
  assert.match((await send("scout", {}, () => "acme")).text, /- theirs: /)
  // Without a repository named it stays where it was, and knows where to read.
  const plain = await send("scout")
  assert.equal(plain.at, null)
  assert.match(plain.text, /- app: /)
  assert.doesNotMatch(plain.text, /You start in the copy/)
  // A job that writes starts from the newest commit, in the checkout's repository; nothing of the person's changes.
  const app = path.join(org, "app")
  const old = git(app, "rev-parse", "HEAD")
  const refs = git(app, "for-each-ref")
  const builder = await send("builder", { repo: "app" })
  const branch = git(builder.at, "symbolic-ref", "--short", "HEAD")
  assert.ok(builder.text.includes(`made from ${head} (the newest commit of app; the Lead's own checkout is 1 behind it and has nothing that is only there)`))
  assert.doesNotMatch(builder.text, /That start is old/)
  assert.ok(fs.existsSync(path.join(builder.at, "new.txt")))
  assert.ok(builder.said.includes(`its change is \`git diff ${head}...${branch}\``), builder.said)
  assert.equal(git(app, "rev-parse", "HEAD"), old)
  assert.equal(git(app, "for-each-ref").split("\n").filter((line) => !line.includes("refs/heads/ghost/")).join("\n"), refs)
  assert.equal(git(app, "status", "--porcelain"), "")
  // A review of it counts its own change, not what was new in the repository.
  fs.writeFileSync(path.join(builder.at, "mine.txt"), "mine")
  git(builder.at, "add", "-A")
  git(builder.at, "commit", "-qm", "mine")
  const start = await startOf(app, branch)
  assert.equal(start.slice(0, 12), head)
  assert.match(await changeDiff(app, branch, start), /mine\.txt/)
  assert.doesNotMatch(await changeDiff(app, branch, start), /new\.txt/)
  // It stays where the person is when something is only there, and says how old that is.
  const stays = async (why) => {
    const { at, text, said } = await send("builder", { repo: "app" })
    assert.equal(fs.existsSync(path.join(at, "new.txt")), false, why)
    assert.match(text, /That start is old: committed just now, and the newest commit of app \([0-9a-f]{12} on \S+\) is 1 commit ahead\./)
    assert.ok(text.includes(`ghost left it there because the Lead's checkout ${why}.`), text)
    assert.ok(said.includes(`1 behind the newest of app: your checkout ${why}.`), said)
  }
  fs.writeFileSync(path.join(app, "draft.txt"), "draft")
  await stays("has changes that are not committed")
  git(app, "checkout", "-qb", "idea")
  git(app, "add", "-A")
  git(app, "commit", "-qm", "idea")
  await stays("has 1 commit of its own, is on the branch idea")
  git(app, "checkout", "-q", "--detach", old)
  await stays("is on no branch")
  git(app, "checkout", "-q", "-")
  git(app, "checkout", "-q", git(from, "symbolic-ref", "--short", "HEAD"))
  // Another repository of the same name is not one of its checkouts.
  fs.renameSync(app, `${app}-real`)
  git(org, "init", "-q", "app")
  git(app, "commit", "-q", "--allow-empty", "-m", "another")
  const other = await send("builder", { repo: "app" })
  assert.match(other.text, /the commit the Lead's folder is on/)
  assert.doesNotMatch(other.text, /That start is old/)
  fs.rmSync(app, { recursive: true })
  fs.renameSync(`${app}-real`, app)
  // The same for a Lead that sits in the checkout and names no repository; with no worktrees, only the word about it.
  const inside = await send("builder", {}, undefined, { folder: app })
  assert.ok(fs.existsSync(path.join(inside.at, "new.txt")))
  const plainly = await send("builder", { repo: "app" }, undefined, { worktrees: false })
  assert.equal(plainly.at, app)
  assert.match(plainly.text, /Where you work: \S+\/app, the Lead's own checkout\. That start is old: .* ghost left it there because this job has no worktree of its own\./)
  // Once the checkout has that commit, a review reads the branch against its HEAD again.
  git(app, "merge", "-q", "--ff-only", head)
  assert.equal(await startOf(app, branch), null)
  git(app, "reset", "-q", "--hard", old)
  // A review reads the checkout.
  assert.equal((await send("reviewer", { repo: "app" })).at, path.join(org, "app"))
  // With no checkout here, from the copy.
  const far = await send("builder", { repo: "far" })
  assert.match(far.text, /made from [0-9a-f]{12} \(the newest commit of far\)/)
  assert.ok(fs.existsSync(path.join(far.at, "new.txt")))
  fs.writeFileSync(path.join(far.at, "new.txt"), "changed")
  assert.match((await send("scout", { repo: "gone" })).said, /^Not delegated: there is no folder gone in .*, and ghost has no copy of it to work from: gone: no copy yet \(it could not be fetched: /)
  assert.match((await send("scout", { repo: "theirs" })).said, /^Not delegated: there is no folder theirs/)
})

// A ghost started in a folder of several repositories, loading project settings; `app` there brings settings of its own.
function settingsBelow(t, files = {}) {
  const org = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ghost-below-")))
  const env = { XDG_STATE_HOME: path.join(org, ".state"), GHOST_PROJECT_ROOT: org, GHOST_SCREEN: "" }
  const saved = Object.fromEntries(Object.keys(env).map((name) => [name, process.env[name]]))
  Object.assign(process.env, env)
  t.after(() => {
    for (const [name, value] of Object.entries(saved)) value === undefined ? delete process.env[name] : (process.env[name] = value)
    fs.rmSync(org, { recursive: true, force: true })
  })
  const app = path.join(org, "app")
  const git = (...args) => execFileSync("git", ["-C", app, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8", ...SYNC })
  fs.mkdirSync(app)
  git("init", "-q", "-b", "main")
  const write = (all) => {
    for (const [name, body] of Object.entries(all)) fs.mkdirSync(path.dirname(path.join(app, name)), { recursive: true }), fs.writeFileSync(path.join(app, name), body)
    git("add", "-A")
    git("commit", "-qm", "x")
  }
  write({ "a.txt": "a\n", "sub/b.txt": "b\n", ...files })
  const send = async (job, { person = null, repo = "app" } = {}) => {
    const ctx = fakeCtx({ folder: org })
    const { content } = await delegate(ctx, live, "lab", brief(job, { repo }), { sessionID: "ses_lead", agent: "lead" }, null, null, null, { children: createChildren(), relay: { note: () => assert.equal(job, "builder", "only a job that writes comes back with a branch") }, person })
    return { ctx, content, where: () => ctx.moved.at(-1)?.directory ?? null, text: () => ctx.prompts.at(-1)?.text ?? "" }
  }
  return { org, app, git, write, send }
}
const PLUGIN = { "opencode.json": '{ "plugins": ["./tools"] }', "tools/index.js": "export default {}\n", ".opencode/plugins/p/server.js": "export default {}\n", "sub/.opencode/plugins/q/server.js": "export default {}\n" }

test("a repository whose settings start nothing gets its job as before: no question, nothing left out", async (t) => {
  const { app, send } = settingsBelow(t, { "opencode.json": '{ "theme": "x", "model": "lab/local" }', ".opencode/commands/tidy.md": "Tidy up.\n" })
  const person = { here: () => true, ask: () => assert.fail("nobody is asked") }
  const scout = await send("scout", { person })
  assert.equal(scout.where(), app)
  const builder = await send("builder", { person })
  assert.ok(fs.existsSync(path.join(builder.where(), "opencode.json")))
  for (const { content } of [scout, builder]) assert.doesNotMatch(content, /left out|settings/)
})

test("with nobody at the screen a job works without the settings nobody allowed, says so, and git sees no change", async (t) => {
  const { app, git, send } = settingsBelow(t, PLUGIN)
  for (const [job, repo, below] of [["builder", "app", ""], ["scout", "app", ""], ["scout", "app/sub", "sub"]]) {
    const { content, where, text } = await send(job, { repo })
    const top = below ? path.dirname(where()) : where()
    assert.match(where(), new RegExp(`ghost-shift/worktrees/app-[0-9a-f]{8}/${job}-[0-9a-f]{6}${below ? `/${below}` : ""}$`))
    for (const name of ["opencode.json", ".opencode", ...(below ? ["sub/.opencode"] : [])]) assert.ok(!fs.existsSync(path.join(top, name)), name)
    assert.ok(fs.existsSync(path.join(top, "a.txt")))
    assert.equal(git("-C", top, "status", "--porcelain"), "")
    for (const words of [content, text()]) assert.match(words, /settings of .*app \((\d plugins|1 plugin)\) were left out, because nobody has allowed them; .* `ghost trust` in .*app shows them/)
    assert.match(text(), /Say so in your report/)
    fs.writeFileSync(path.join(top, "new.txt"), "n\n")
    git("-C", top, "add", "-A")
    git("-C", top, "commit", "-qm", "work")
    assert.equal(git("-C", top, "show", "--name-only", "--format=").trim(), "new.txt", "the settings are not deleted by its commit")
  }
  assert.ok(fs.existsSync(path.join(app, "opencode.json")), "the repository itself is as it was")
})

test("somebody at the screen is asked once, only that job waits, and it starts after either answer", async (t) => {
  const { org, app, send, write } = settingsBelow(t, PLUGIN)
  fs.cpSync(app, path.join(org, "other"), { recursive: true, filter: (from) => !/opencode/.test(from) })
  process.env.GHOST_SCREEN = "1"
  const forms = []
  const session = { form: { create: async (form) => (forms.push({ ...form, state: { status: "pending" } }), { id: String(forms.length - 1) }), get: async ({ formID }) => ({ data: forms[Number(formID)] }) } }
  const person = createPerson({ ctx: () => ({ session }), everyMs: 5 })
  const settle = async (done) => {
    for (let i = 0; i < 400 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 10))
    assert.ok(done())
  }
  assert.equal(person.here({ metadata: { ghostShift: { startedBy: "remote" } } }), false, "a session started from elsewhere has nobody here")

  const [builder, scout] = [await send("builder", { person }), await send("scout", { person })]
  assert.equal(forms.length, 1, "one question for both")
  assert.notEqual(forms[0].metadata.kind, "question", "the control socket neither shows nor answers it")
  assert.match(forms[0].fields[0].description, /runs a plugin inside OpenCode: \.\/tools/)
  for (const job of [builder, scout]) {
    assert.match(job.content, /is being asked now whether they may load/)
    assert.equal(job.ctx.created.length, 0)
  }
  assert.match((await send("scout", { person, repo: "other" })).content, /^Started/, "another repository's job does not wait")

  forms[0].state = { status: "answered", answer: { settings: "yes" } }
  await settle(() => builder.ctx.prompts.length && scout.ctx.prompts.length)
  assert.equal(scout.where(), app)
  assert.ok(fs.existsSync(path.join(builder.where(), "opencode.json")), "its worktree has them")
  assert.doesNotMatch(builder.text(), /left out/)
  assert.match((await send("scout", { person })).content, /^Started/, "not asked again")
  assert.equal(forms.length, 1)

  // Its subfolder brings more than was shown; a job that writes starts at the top, where that does not load.
  assert.match((await send("builder", { person, repo: "app/sub" })).content, /^Started/)
  assert.match((await send("scout", { person, repo: "app/sub" })).content, /being asked/)
  forms[1].state = { status: "answered", answer: { settings: "yes" } }
  await settle(() => !needsYes(path.join(app, "sub")))
  assert.equal(needsYes(app), null, "and the first yes still stands")

  write({ "tools/index.js": "changed\n" })
  const changed = await send("scout", { person })
  assert.match(forms[2].fields[0].description, /has changed its own settings/)
  forms[2].state = { status: "answered", answer: { settings: "no" } }
  await settle(() => changed.ctx.prompts.length)
  assert.match(changed.text(), /because the person said no to them/)
  const again = await send("scout", { person })
  assert.match(again.content, /^Started.*said no to them/)
  assert.equal(forms.length, 3, "a no is kept as well")

  write({ "tools/index.js": "changed again\n", ...Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`.opencode/plugins/n${i}/server.js`, ""])) })
  const away = await send("scout", { person })
  assert.match(forms[3].fields[0].description, /and \d\d more: `ghost trust` there shows them all\n\nSay yes only/)
  assert.ok(forms[3].fields[0].description.split("\n").length < 20)
  forms[3].state = { status: "cancelled" }
  await settle(() => away.ctx.prompts.length)
  assert.match(away.text(), /left out/, "put away without an answer: without them")
})

test("settings that can't be left out: the job is not started, and the Lead is told why", async (t) => {
  const { app, send } = settingsBelow(t, PLUGIN)
  fs.rmSync(path.join(app, ".git"), { recursive: true })
  const { ctx, content } = await send("scout")
  assert.match(content, /^Not delegated: .*app has settings of its own that nobody has allowed .*run `ghost trust` there.*They can't be left out for one job there: not a git repository\.$/)
  assert.equal(ctx.created.length, 0)
})

test("a commit with other settings than the allowed ones: the job's own worktree goes without them", async (t) => {
  const { app, write, send } = settingsBelow(t, PLUGIN)
  save(inspect(app), answersFile(), true)
  assert.doesNotMatch((await send("builder")).content, /left out/)
  const kept = fs.readFileSync(path.join(app, "tools/index.js"))
  write({ "tools/index.js": "a job changed this\n" })
  fs.writeFileSync(path.join(app, "tools/index.js"), kept) // as it was shown, but the commit has the other
  const { content, where } = await send("builder")
  assert.match(content, /they are not the ones that were allowed/)
  assert.ok(!fs.existsSync(path.join(where(), "opencode.json")))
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
  const relay = createRelay({ ctx: () => ({ session: { synthetic: async (input) => prompts.push(input) } }), translator: null, log: { emit: async (...args) => emitted.push(args) } })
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
  const relay = createRelay({
    ctx: () => ({ session: { synthetic: async (input) => prompts.push(input) } }),
    translator: { lastText: (s) => (s === "ses_job" ? "built.txt written and committed" : null) },
    log: { emit: async (...args) => emitted.push(args) },
  })
  const tree = { directory: "/state/worktrees/repo-1/builder-abc123", branch: "ghost/builder-abc123" }
  relay.watch("ses_job", { caller: "ses_lead", name: "the Builder", from: "Builder · Max", tree })
  assert.equal(await relay.ended("ses_other", "succeeded"), false, "a session it does not watch is left alone")
  assert.equal(await relay.ended("ses_job", "succeeded"), true)
  assert.equal(prompts.length, 1)
  assert.equal(prompts[0].sessionID, "ses_lead")
  assert.match(prompts[0].text, /^Answer from the Builder \(session ses_job\), which finished\. It worked in its own git worktree \/state\/worktrees\/repo-1\/builder-abc123, on the branch ghost\/builder-abc123:\n\nbuilt\.txt written and committed$/)
  assert.deepEqual(prompts[0].metadata.ghostShift.from, { kind: "ghost", name: "Builder · Max" }, "marked as the helper's answer, not the person's words")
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
  const send = (type, inboxID, item) => (queue.push({ type: `session.inbox.${type}`, data: { sessionID: "lead", inboxID, item } }), push?.())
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
  send("enqueued", "line", { payload: { metadata: { ghostShift: { quiet: true } } } })
  assert.ok(await held(first), "a line that starts no turn is no answer")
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

test("three Researchers at once: each has a name of its own and what it is on, and keeps them after a restart", async () => {
  const ctx = fakeCtx()
  const record = []
  const log = { emit: async (session, type, data) => record.push({ session, type, data }) }
  const eventsOf = (session) => record.filter((event) => event.session === session)
  const context = { sessionID: "ses_lead", agent: "lead" }
  const send = (names, extra = {}, to = context) => delegate(ctx, live, "lab", brief("researcher", extra), to, log, null, null, { children: createChildren(), names })
  const names = createNames({ eventsOf })
  const answers = await Promise.all([send(names, { topic: "review logs" }), send(names, { topic: "merge line" }), send(names)])
  assert.deepEqual(ctx.created.map(({ metadata }) => [metadata.ghostShift.name, metadata.ghostShift.topic]), [["Ian", "Review logs"], ["Nora", "Merge line"], ["Felix", "Do the researcher part"]])
  assert.equal(ctx.created[1].title, "Researcher · Nora · Merge line")
  assert.ok(ctx.created.every(({ agent }) => agent === "researcher"), "the job, its model and its rights are the same")
  assert.match(answers[1].content, /^Started the Researcher Nora on /)
  assert.match(ctx.prompts[1].text, /You are called Nora in this session/)
  assert.deepEqual(record.filter(({ type }) => type === "job.delegated").map(({ data }) => data.name), ["Ian", "Nora", "Felix"])
  // Another ghost process: the names are in the session's record. Another session starts with the known one.
  const after = createNames({ eventsOf })
  await send(after)
  await send(after, {}, { sessionID: "ses_other", agent: "lead" })
  assert.deepEqual(ctx.created.slice(3).map(({ metadata }) => metadata.ghostShift.name), ["Ivy", "Ian"])
  // A record from before helpers had names: its helpers are on the screen by their job's.
  assert.equal(createNames({ eventsOf: () => [{ type: "job.delegated", data: { job: "scout" } }, { type: "job.delegated", data: { job: "scout" } }] }).next("s", "scout"), "Finn")
})

test("a session whose job runs, starts or waits in line will be woken by it", async () => {
  const { hubFor } = await import("../lib/hub.js")
  const { somethingWakes } = await import("../../../packages/session/src/index.js")
  const hub = hubFor({ sinks: [], delegation: { maxChildren: 1 }, fallover: false, guard: false }, { applySteer: async () => {}, tool: "delegate" })
  assert.equal(somethingWakes("ses_lead"), null)
  let created
  const { started } = hub.children.admit("ses_lead", () => new Promise((resolve) => (created = resolve)), { model: "local" })
  assert.equal(somethingWakes("ses_lead"), "a job it handed out", "not a session yet")
  created("ses_one")
  await started
  assert.ok(hub.children.admit("ses_lead", async () => "ses_two", { model: "local" }).queued)
  hub.children.finished("ses_one")
  assert.equal(somethingWakes("ses_lead"), "a job it handed out", "the next in line")
  assert.equal(somethingWakes("ses_other"), null)
  await new Promise((resolve) => setImmediate(resolve))
  hub.children.finished("ses_two")
  assert.equal(somethingWakes("ses_lead"), null)
})

test("what jobs took here is kept beside the records, the newest forty; a file it can't read is no times", () => {
  const file = path.join(tempDir("usual-"), "state", "usual.json")
  const usual = createUsual({ file, own: (model) => model === "local" })
  assert.deepEqual(usual.of("scout", null, "local"), { middle: 16, most: 30 })
  for (let n = 1; n <= 45; n++) usual.took({ job: "scout", lane: null, model: "local", minutes: n })
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).minutes["scout|local"].length, 40)
  assert.deepEqual(createUsual({ file }).of("scout", "standard", "local"), { middle: 25, most: 41 })
  assert.deepEqual(usual.said([{ name: "Scout", job: "scout", model: "local" }, { name: "Builder", job: "builder", model: "local" }]), ["Scout 25 min (9 of 10 within 41)"])
  fs.writeFileSync(file, "{")
  assert.deepEqual(usual.of("scout", null, "local"), { middle: 16, most: 30 })
})

test("a brief whose time is far below what such a job takes is raised, in the job's brief, the record and the tool's answer", async () => {
  const ctx = fakeCtx()
  const events = []
  const log = { emit: async (session, type, data) => events.push({ type, data }) }
  const usual = createUsual({ own: () => true })
  const run = (input) => delegate(ctx, live, "lab", input, { sessionID: "ses_lead", agent: "lead" }, log, null, null, { usual, worktrees: false })
  const { content } = await run(brief("scout", { stopWhen: "3 minutes or blocker." }))
  assert.match(content, /Its time is 30 min, not the 3 in your brief: nine of ten such jobs need up to that here\./)
  assert.match(content, /go on with this same job \(continue_job\)/)
  assert.match(ctx.prompts[0].text, /Your time: 30 min\. The shorter time above is less than such work takes/)
  assert.deepEqual([events[0].data.minutes, events[0].data.most], [30, 45])
  const plain = await run(brief("scout", { stopWhen: "The list is there, or a blocker." }))
  assert.doesNotMatch(plain.content + ctx.prompts[1].text, /Your time|Its time/)
  assert.deepEqual([events[1].data.minutes, events[1].data.most], [30, 45], "no time in the brief: held to what such jobs take, and nobody is told a time")
  await run(brief("builder", { stopWhen: "The test passes, or a blocker." }))
  assert.deepEqual([events[2].data.minutes, events[2].data.most], [60, 180])
})

test("continue_job: the same session gets the rest, in line like any job; only this session's jobs, and only from the Lead", async () => {
  const ctx = fakeCtx()
  const sessions = { ses_one: { caller: "ses_lead", job: "scout", name: "Finn", model: "local" }, ses_other: { caller: "ses_x", job: "scout", model: "local" }, ses_gone: { caller: "ses_lead", job: "builder", model: "local", worktree: "/nowhere/at/all", branch: "ghost/b" } }
  ctx.session.get = async ({ sessionID }) => {
    if (!sessions[sessionID]) throw new Error("not found")
    return { id: sessionID, parentID: sessions[sessionID].caller, metadata: { ghostShift: sessions[sessionID] } }
  }
  const events = []
  const children = createChildren({ max: 1 })
  const host = { ctx, children, log: { emit: async (session, type, data) => events.push([session, type, data.child]) } }
  const go = async (session, by = { sessionID: "ses_lead", agent: "lead" }, text = "The last five are missing.") => (await continueJob(host, { session, text }, by)).content
  assert.match(await go("ses_one"), /^The Scout Finn goes on \(session ses_one\)\./)
  assert.equal(ctx.prompts[0].sessionID, "ses_one")
  assert.match(ctx.prompts[0].text, /The last five are missing\.\n\nYou still have what you read and found; don't do it again/)
  assert.deepEqual(events, [["ses_lead", "job.continued", "ses_one"]])
  assert.equal(children.running("ses_lead"), 1, "it takes a place, and the caller waits for it")
  assert.match(await go("ses_one"), /still at it and reads this next/)
  assert.equal(children.running("ses_lead"), 1)
  children.finished("ses_one")
  await children.admit("ses_lead", async () => "ses_busy", { model: "local" }).started
  assert.match(await go("ses_one"), /goes on when one of the 1 jobs/)
  children.finished("ses_busy")
  await tick()
  assert.equal(ctx.prompts.length, 3)
  for (const session of ["ses_other", "ses_none"]) assert.match(await go(session), /^Not continued: ses_\w+ is no job this session handed out/)
  assert.match(await go("ses_gone"), /worktree \/nowhere\/at\/all is gone\. Hand out a new job; its commits are on ghost\/b/)
  assert.match(await go("ses_one", { sessionID: "ses_lead", agent: "scout" }), /only the Lead/)
  assert.match(await go("ses_one", undefined, ""), /say what is still missing/)
  assert.equal(ctx.prompts.length, 3)
})

test("the end the person set is not raised, is in the brief and the record, and an order still in line then is not started", async () => {
  const ctx = fakeCtx()
  const events = []
  const log = { emit: async (session, type, data) => events.push({ type, data }) }
  const children = createChildren({ max: 1 })
  const run = (extra) => delegate(ctx, live, "lab", brief("scout", { stopWhen: "3 minutes or blocker.", ...extra }), { sessionID: "ses_lead", agent: "lead" }, log, null, null, { usual: createUsual({ own: () => true }), children })
  const clock = (ms) => new Date(ms).toTimeString().slice(0, 5)
  const until = clock(Date.now() + 5 * 60_000)
  const { content } = await run({ until })
  assert.ok(content.includes(`It is ended at ${until}, whatever it has by then.`))
  assert.doesNotMatch(content + ctx.prompts[0].text, /Its time is|Your time/)
  assert.ok(ctx.prompts[0].text.includes(`Firm end: the person needs this by ${until}.`))
  const { data } = events.find((e) => e.type === "job.delegated")
  assert.deepEqual([clock(Date.parse(data.until)), "minutes" in data], [until, false])
  assert.match((await run({ until: clock(Date.now() - 5 * 60_000) })).content, /^Not delegated: `until` is the time by which the person needs the answer/)
  assert.match((await run({ until: "soon" })).content, /Leave it out when they named none/)
  const realNow = Date.now
  try {
    assert.match((await run({ until })).content, /^Queued/)
    Date.now = () => realNow() + 10 * 60_000
    children.finished("child_1")
    await tick()
    await tick()
  } finally {
    Date.now = realNow
  }
  assert.equal(ctx.created.length, 1)
  assert.match(ctx.prompts.at(-1).text, new RegExp(`Not delegated: the person needed it by ${until}, and it was still waiting in line then`))
})
