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
