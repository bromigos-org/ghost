import assert from "node:assert/strict"
import { test } from "node:test"
import { POLICIES, SHELL_SEARCH, TOOLS } from "../../../packages/jobs/src/index.js"
import { createEventLog, memorySink } from "../../../packages/session/src/index.js"
import { permissionRules } from "../lib/permissions.js"
import { createTranslator } from "../lib/translate.js"

// OpenCode's rule match: the last rule whose action and resource match wins (a trailing `*` matches the rest).
const glob = (pattern, value) => pattern === "*" || (pattern.endsWith("*") ? value.startsWith(pattern.slice(0, -1)) : value === pattern)
const effect = (rules, action, resource) => rules.filter((r) => glob(r.action, action) && glob(r.resource, resource)).at(-1)?.effect

test("a read-only job cannot call a destructive tool, or any tool that is not read-only", () => {
  const readOnly = Object.keys(POLICIES).filter((name) => POLICIES[name].readOnly)
  assert.ok(readOnly.length > 0)
  for (const name of readOnly) {
    const rules = permissionRules(name, { delegateTool: "delegate" })
    for (const [action, traits] of Object.entries(TOOLS)) {
      if (traits.readOnly) continue
      const resource = action === "shell" ? "rm -rf build" : action === "edit" ? "src/a.js" : "*"
      assert.equal(effect(rules, action, resource), "deny", `${name}: ${action} is allowed`)
    }
    for (const command of ["npm test", "git push origin main", "rm -rf .", "node -e 1"]) assert.equal(effect(rules, "shell", command), "deny", `${name}: ${command}`)
    // What it may still do: read and search.
    for (const action of ["read", "glob", "grep", "list"]) assert.equal(effect(rules, action, "src/a.js"), "allow", `${name}: ${action}`)
    for (const command of SHELL_SEARCH.map((g) => g.replace("*", "x"))) assert.equal(effect(rules, "shell", command), "allow", `${name}: ${command}`)
  }
})

test("the Analyst reads GitHub's runs and pull requests too, and changes none; no other read-only job does", () => {
  const rules = permissionRules("readOnlyRecords")
  for (const command of ["gh run list --limit 20", "gh run view 12 --log-failed", "gh pr view 3 --json files", "gh issue list"]) {
    assert.equal(effect(rules, "shell", command), "allow", command)
    assert.equal(effect(permissionRules("readOnlyWeb"), "shell", command), "deny", `the Researcher: ${command}`)
  }
  for (const command of ["gh run rerun 12", "gh run cancel 12", "gh run delete 12", "gh pr merge 3", "gh pr close 3", "gh api repos/a/b", "gh auth token", "gh issue comment 3"]) assert.equal(effect(rules, "shell", command), "deny", command)
  assert.equal(effect(rules, "webfetch", "*"), "deny")
})

test("a job that is not read-only keeps its tools: the labels deny nothing more", () => {
  assert.equal(effect(permissionRules("worktree"), "edit", "src/a.js"), "allow")
  assert.equal(effect(permissionRules("worktree"), "shell", "npm test"), "allow")
  assert.equal(effect(permissionRules("lead"), "delegate", "*"), "allow")
  assert.equal(effect(permissionRules("triage"), "ticket", "*"), "allow")
})

test("every destructive call is marked in the session's record; reads and searches are not", async () => {
  const memory = memorySink()
  const translator = createTranslator({ log: createEventLog({ sinks: [memory] }) })
  const S = "ses_labels"
  await translator.handle({ type: "session.created", data: { sessionID: S, agent: "builder", model: { id: "m", providerID: "p" }, location: { directory: "/w" }, title: "t", permissions: [] } })
  const calls = [["c1", "write", { path: "a.txt", content: "a" }], ["c2", "shell", { command: "npm test" }], ["c3", "shell", { command: "rg TODO" }], ["c4", "read", { path: "a.txt" }]]
  for (const [id, name, input] of calls) {
    await translator.handle({ type: "session.tool.input.started", data: { sessionID: S, id, name } })
    await translator.handle({ type: "session.tool.called", data: { sessionID: S, id, input } })
  }
  const started = memory.events.filter((e) => e.type === "tool.started").map((e) => [e.data.call, e.data.destructive === true])
  assert.deepEqual(started, [["c1", true], ["c2", true], ["c3", false], ["c4", false]])
})

test("a read-only job gets no MCP tool of a ghost.json server except the ones listed read-only", async () => {
  const { permissionRules: rulesFor } = await import("../lib/permissions.js")
  const mcp = { docs: ["search", "get_page"], "my.lab": [] }
  for (const name of Object.keys(POLICIES).filter((n) => POLICIES[n].readOnly)) {
    const rules = rulesFor(name, { mcp })
    assert.equal(effect(rules, "docs_search", "*"), "allow", name)
    assert.equal(effect(rules, "docs_get_page", "*"), "allow", name)
    assert.equal(effect(rules, "docs_delete_page", "*"), "deny", name)
    assert.equal(effect(rules, "my_lab_restart", "*"), "deny", name)
  }
  assert.equal(effect(rulesFor("worktree", { mcp }), "docs_delete_page", "*"), "allow", "a writing job keeps its MCP tools")
})

test("at call time, a read-only job's call to any unlisted MCP tool is denied, a project's own servers included", async () => {
  const { readOnlyGuard } = await import("../lib/permissions.js")
  let lists = 0
  const guard = readOnlyGuard({
    mcp: { docs: ["search"] },
    mcpTools: async () => (lists++, [{ name: "search", options: { namespace: "docs" } }, { name: "drop", options: { namespace: "proj.db" } }, { name: "read" }]),
  })
  const call = async (agent, action, effect = "ask") => {
    const event = { agent, action, effect, resources: ["*"] }
    await guard(event)
    return event
  }
  const denied = await call("scout", "proj_db_drop")
  assert.equal(denied.effect, "deny")
  assert.match(denied.message, /proj_db_drop is an MCP tool not listed as read-only, and scout is a read-only job/)
  assert.equal((await call("scout", "docs_search", "allow")).effect, "allow", "listed read-only")
  assert.equal((await call("scout", "read", "allow")).effect, "allow", "not an MCP tool")
  assert.equal((await call("builder", "proj_db_drop", "allow")).effect, "allow", "a writing job")
  assert.equal((await call("not-a-job", "proj_db_drop", "allow")).effect, "allow", "an agent that is not a ghost job")
  assert.ok(lists <= 2, "the tool list is not read on every call")
})

test("a project's own settings cannot allow what a job is denied", async () => {
  const { denyGuard, permissionRules } = await import("../lib/permissions.js")
  const { policyOf } = await import("../../../packages/jobs/src/index.js")
  const guard = denyGuard({ rulesOf: (job) => permissionRules(policyOf(job)), asksHardDenies: async (session) => session === "ses_asks" })
  // `effect` is what OpenCode decided after the project's allow-all, the last rule to match.
  const call = async (agent, action, resources, sessionID = "ses_1") => {
    const event = { agent, action, effect: "allow", resources, sessionID }
    await guard(event)
    return event
  }
  const push = await call("builder", "shell", ["git push origin main"])
  assert.equal(push.effect, "deny")
  assert.match(push.message, /`git push origin main` is not something the Builder may do, whatever this project's own settings allow/)
  assert.equal((await call("builder-quick", "shell", ["npm test", "gh pr merge 3 --squash"])).effect, "deny", "one command of several")
  assert.equal((await call("builder", "shell", ["npm test"])).effect, "allow")
  assert.equal((await call("builder", "edit", ["src/a.js"])).effect, "allow")
  assert.equal((await call("scout", "edit", ["src/a.js"])).effect, "deny", "a read-only job stays one")
  assert.equal((await call("scout", "shell", ["rm -rf build"])).effect, "deny")
  assert.equal((await call("scout", "shell", ["rg todo"])).effect, "allow")
  assert.equal((await call("lead", "subagent", ["*"])).effect, "deny")
  assert.equal((await call("writer", "edit", ["docs/a.md"])).effect, "allow", "its file scopes are OpenCode's to match")
  assert.equal((await call("not-a-job", "shell", ["git push"])).effect, "allow", "an agent that is not a ghost job")
  // A session started with hard_denies "ask": the hard denies ask, nothing else a job is denied does.
  assert.equal((await call("builder", "shell", ["git push origin main"], "ses_asks")).effect, "ask")
  assert.equal((await call("scout", "shell", ["git push origin main"], "ses_asks")).effect, "deny")
  assert.equal((await call("scout", "shell", ["rm -rf build"], "ses_asks")).effect, "deny")
})
