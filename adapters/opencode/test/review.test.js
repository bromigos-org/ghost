// A review sized to its change (lib/review.js, packages/review), through the delegate tool: light starts the
// Reviewer, heavy the Reviewer and the Risk Reviewer, and a faked test is rejected before any reviewer.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { delegate } from "../server.js"
import { changeDiff, createReviews } from "../lib/review.js"
import { agentId, resolveAll } from "../../../packages/jobs/src/index.js"
import { validateBrief } from "../../../packages/delegate/src/index.js"
import { createEventLog, memorySink } from "../../../packages/session/src/index.js"

const SYNC = { timeout: 60_000, killSignal: "SIGKILL" }
const live = new Map(resolveAll({}).filter((row) => !row.unavailable).map((row) => [agentId(row.job, row.lane), row]))
const brief = (extra = {}) => ({ job: "reviewer", goal: "Review the loader change.", deliverable: "A verdict.", scope: "The change only.", check: "npm test passes.", stopWhen: "One round.", ...extra })

const pickFor = (engines) => (job, writer) => { const row = resolveAll({ writer, engines: new Set(engines) }).find((one) => one.job === job); return row.unavailable ? null : row }

function setup(diff, { engines = ["claude-code"], get = async ({ sessionID }) => ({ id: sessionID, location: { directory: "/work/repo" } }) } = {}) {
  const created = []
  const prompts = []
  const ctx = {
    session: {
      get,
      move: async () => ({}),
      create: async (input) => (created.push(input), { id: `child_${created.length}` }),
      prompt: async (input) => (prompts.push(input), { id: "msg" }),
    },
  }
  const memory = memorySink()
  const log = createEventLog({ sinks: [memory] })
  const asked = []
  const reviews = createReviews({ log, diffOf: async (folder, branch) => (asked.push([folder, branch]), diff), events: (session) => memory.events.filter((event) => event.session === session) })
  log.subscribe((event) => reviews.seen(event))
  const ask = (input = brief()) => delegate(ctx, live, "lab", input, { sessionID: "ses_lead", agent: "lead" }, log, null, null, { reviews, reviewer: pickFor(engines) })
  return { ask, created, prompts, memory, asked, log }
}
const file = (name, add, keep = ["// before"]) => `diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n@@ -1,${keep.length} +1,${keep.length + add.length} @@\n${keep.map((l) => ` ${l}`).join("\n")}\n${add.map((l) => `+${l}`).join("\n")}`

test("a small change gets a light review: the Reviewer alone, told to read the change and its tests", async () => {
  const host = setup(file("src/list.js", ["  if (!rows.length) return []"]))
  const result = await host.ask()
  assert.match(result.content, /^A light review \(1 changed line in 1 file, no risky path\)\. Nothing here says which model wrote this change[^\n]*\nStarted the Reviewer/)
  assert.deepEqual(host.created.map((c) => c.agent), ["reviewer"])
  assert.match(host.prompts[0].text, /Review depth: light .*\nRead the change and its tests\. Do not run the checks/s)
  assert.match(host.prompts[0].text, /Reject a change that breaks rule test_faked/)
  const sized = host.memory.events.find((e) => e.type === "review.sized")
  assert.deepEqual([sized.session, sized.data.depth, sized.data.verdict], ["ses_lead", "light", "to_review"])
})

test("a risky change gets a heavy review: the Reviewer runs the checks and the Risk Reviewer reviews it too", async () => {
  const host = setup(file("src/auth/refresh.js", ["  token = renew(token)"]))
  const result = await host.ask()
  assert.match(result.content, /^A heavy review \(it touches a risky path: src\/auth\/refresh\.js \(sign-in\)\): the Reviewer runs the checks, and the Risk Reviewer reviews it too/)
  assert.deepEqual(host.created.map((c) => c.agent), ["reviewer", "risk-reviewer"])
  for (const prompt of host.prompts) assert.match(prompt.text, /Review depth: heavy .*run the checks the brief names/s)
  assert.match(host.prompts[1].text, /^Brief for the Risk Reviewer/)
})

test("an overfit test is rejected with the rule cited and no reviewer started; asked again, the reviewers judge the findings", async () => {
  const diff = `${file("src/calc.js", ['  if (text === "2+2") return 4'], ["export function calc(text) {", "  return evaluate(text)"])}\n${file("test/calc.test.js", ['test("adds", () => assert.equal(calc("2+2"), 4))'])}`
  const host = setup(diff)
  const first = await host.ask()
  assert.match(first.content, /^Rejected before review, rule test_faked: A test is weakened or faked/)
  assert.match(first.content, /- src\/calc\.js:3 \(overfit\): the code answers 4 for exactly "2\+2"/)
  assert.equal(host.created.length, 0)
  const again = await host.ask()
  assert.match(again.content, /^A light review/)
  assert.deepEqual(host.created.map((c) => c.agent), ["reviewer"])
  assert.match(host.prompts[0].text, /ghost's own check found these under rule test_faked, and the Lead asked for the review anyway\.[^]*src\/calc\.js:3 \(overfit\)/)
  assert.deepEqual(host.memory.events.filter((e) => e.type === "review.sized").map((e) => e.data.verdict), ["rejected", "to_review"])
})

test("the change reviewed: the brief's branch, else the newest branch a job came back with, else the folder's uncommitted change", async () => {
  const host = setup(file("src/a.js", ["x"]))
  await host.ask()
  await host.log.emit("ses_lead", "job.returned", { child: "child_9", outcome: "succeeded", worktree: "/wt", branch: "ghost/builder-1a2b3c" })
  await host.ask()
  await host.ask(brief({ branch: "ghost/builder-ffffff" }))
  assert.deepEqual(host.asked, [["/work/repo", null], ["/work/repo", "ghost/builder-1a2b3c"], ["/work/repo", "ghost/builder-ffffff"]])
  assert.match(host.prompts.at(-1).text, /The change: branch ghost\/builder-ffffff against the Lead's HEAD\./)
  assert.deepEqual(validateBrief(brief({ branch: "ghost/x" })), [])
  assert.match(validateBrief({ ...brief({ branch: "ghost/x" }), job: "builder" }).join(), /`branch` is for a review only/)
  assert.match(validateBrief(brief({ branch: "--output=/etc/x" })).join(), /`branch` is for a review only/)
})

test("changeDiff reads a branch's own change against the folder's HEAD", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-review-"))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const git = (...args) => execFileSync("git", ["-C", dir, ...args], { stdio: "ignore", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" }, ...SYNC })
  git("init", "-q", "-b", "main")
  fs.writeFileSync(path.join(dir, "a.txt"), "a\n")
  git("add", "a.txt")
  git("commit", "-qm", "first")
  git("checkout", "-qb", "ghost/builder-1")
  fs.writeFileSync(path.join(dir, "b.txt"), "b\n")
  git("add", "b.txt")
  git("commit", "-qm", "second")
  git("checkout", "-q", "main")
  return changeDiff(dir, "ghost/builder-1").then((diff) => {
    assert.match(diff, /^diff --git a\/b\.txt b\/b\.txt/)
    assert.doesNotMatch(diff, /a\.txt/)
  })
})

const built = (model, extra = {}) => ["ses_lead", "job.delegated", { child: "child_b", job: "builder", model, branch: "ghost/builder-1a2b3c", ...extra }]

test("the reviewers run on another company's model than the writer, the one it finished on; both for a risky change", async () => {
  const host = setup(file("src/auth/refresh.js", ["  token = renew(token)"]))
  await host.log.emit(...built("chatgpt-main"))
  const result = await host.ask(brief({ branch: "ghost/builder-1a2b3c" }))
  assert.deepEqual(host.created.map((c) => [c.agent, c.model.id, c.metadata.ghostShift.writer]), [["reviewer", "opus-5.5", "chatgpt-main"], ["risk-reviewer", "opus-5.5", "chatgpt-main"]])
  assert.doesNotMatch(result.content, /Nothing here says/)
  await host.log.emit("child_b", "model.switched", { from: "chatgpt-main", to: "CC:opus-5.5", reason: "plan_limit" })
  await host.ask(brief({ branch: "ghost/builder-1a2b3c" }))
  assert.deepEqual(host.created.slice(2).map((c) => c.model.id), ["chatgpt-main", "chatgpt-deep"])
})

test("with no other company's model nobody reviews it, and the Lead hears why; a change of somebody else's goes by the Lead's word", async () => {
  const host = setup(file("src/list.js", ["  x"]), { engines: [] })
  await host.log.emit(...built("CC:opus-5.5"))
  await host.ask(brief({ branch: "ghost/builder-1a2b3c" }))
  assert.equal(host.created.at(-1).model.id, "chatgpt-main")
  const none = setup(file("src/list.js", ["  x"]))
  const said = await delegate({ session: { get: async () => ({ id: "ses_lead", location: { directory: "/work/repo" } }) } }, live, "lab", brief({ writer: "GPT-6.3 Astra" }), { sessionID: "ses_lead", agent: "lead" }, none.log, null, null, { reviewer: () => null })
  assert.match(said.content, /^Not delegated: NO REVIEWER\. GPT \(GPT-6\.3 Astra\) wrote this change, and no model of another company can take the Reviewer's part now \(CC:opus-5\.5: .*; copilot-claude-deep: .*; gemini-main: billed by use\)/)
  await none.ask(brief({ writer: "Claude Opus" }))
  assert.equal(none.created.at(-1).model.id, "chatgpt-main")
  await none.ask(brief({ writer: "GPT-6.3 Astra" }))
  assert.equal(none.created.at(-1).model.id, "opus-5.5")
  assert.match((await none.ask(brief({ writer: "Astra" }))).content, /can't tell which company's model that is/)
  assert.match(validateBrief({ ...brief({ writer: "GPT" }), job: "builder" }).join(), /`writer` is for a review only/)
})

test("a review of a branch works in its own copy of it, and a co-author its commits name counts as the writer", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-review-"))
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-review-state-"))
  const was = process.env.XDG_STATE_HOME
  process.env.XDG_STATE_HOME = state
  t.after(() => {
    if (was === undefined) delete process.env.XDG_STATE_HOME
    else process.env.XDG_STATE_HOME = was
    for (const at of [dir, state]) fs.rmSync(at, { recursive: true, force: true })
  })
  const git = (...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" }, ...SYNC }).trim()
  git("init", "-q", "-b", "main")
  git("commit", "-q", "--allow-empty", "-m", "first")
  git("checkout", "-qb", "theirs")
  fs.writeFileSync(path.join(dir, "b.txt"), "b\n")
  git("add", "b.txt")
  git("commit", "-qm", "second\n\nCo-Authored-By: Claude Opus 5.6 <noreply@example.com>")
  git("checkout", "-q", "main")
  const host = setup(file("b.txt", ["b"]), { get: async ({ sessionID }) => ({ id: sessionID, location: { directory: dir } }) })
  const { content } = await host.ask(brief({ branch: "theirs" }))
  assert.match(content, /^A light review/)
  const { model, metadata } = host.created.at(-1)
  assert.deepEqual([model.id, metadata.ghostShift.writer], ["chatgpt-main", "Claude Opus 5.6"])
  const { worktree } = metadata.ghostShift
  assert.ok(worktree.startsWith(state) && fs.existsSync(path.join(worktree, "b.txt")), "its copy has the change")
  assert.match(host.prompts.at(-1).text, new RegExp(`git diff ${git("rev-parse", "main").slice(0, 12)}\\.\\.\\.theirs[^]*Where you work: .*a copy of theirs of your own`))
  assert.equal(git("branch", "--show-current"), "main")
})
