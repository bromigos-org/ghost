import assert from "node:assert/strict"
import { test } from "node:test"
import {
  actionOf, batches, JOBS, POLICIES, TOOL_TRAITS, TOOLS, toolsFor, traitsOf, validatePolicies, validateRegistry, validateTools,
} from "../src/index.js"

test("every registered tool carries all three labels, and the registry holds the list to it", () => {
  assert.deepEqual(validateTools(), [])
  for (const [name, traits] of Object.entries(TOOLS)) {
    assert.deepEqual(Object.keys(traits).sort(), [...TOOL_TRAITS].sort(), name)
    for (const trait of TOOL_TRAITS) assert.equal(typeof traits[trait], "boolean", `${name}.${trait}`)
  }
  assert.deepEqual(validateRegistry(), [])
})

test("a tool without a label, with an unknown one, or read-only and destructive at once is refused", () => {
  const problems = validateTools({
    nolabels: null,
    missing: { readOnly: true, destructive: false },
    notbool: { readOnly: "yes", destructive: false, parallelSafe: true },
    extra: { readOnly: true, destructive: false, parallelSafe: true, fast: true },
    both: { readOnly: true, destructive: true, parallelSafe: false },
  })
  for (const expected of ["nolabels: no labels", "missing: parallelSafe is not true or false", "notbool: readOnly is not true or false",
    "extra: unknown label fast", "both: read-only and destructive at once"])
    assert.ok(problems.includes(expected), `${expected} in ${problems.join("; ")}`)
})

test("a read-only job reaches only read-only tools, and the policies say which jobs are read-only", () => {
  assert.deepEqual(validatePolicies(), [])
  const readOnly = Object.entries(POLICIES).filter(([, policy]) => policy.readOnly).map(([name]) => name)
  assert.deepEqual(readOnly.sort(), ["readOnly", "readOnlyWeb"])
  for (const name of readOnly) {
    for (const action of toolsFor(name)) assert.equal(TOOLS[action].readOnly, true, `${name} reaches ${action}`)
    assert.ok(!toolsFor(name).some((action) => TOOLS[action].destructive), `${name} reaches a destructive tool`)
  }
  assert.ok(JOBS.some((job) => POLICIES[job.policy].readOnly), "some jobs are read-only")
  // A policy that calls itself read-only but runs commands, or files tickets, is caught.
  const problems = validatePolicies({
    runs: { files: "none", shell: "run", web: false, delegate: false, tickets: false, readOnly: true },
    files: { files: "none", shell: "none", web: false, delegate: false, tickets: true, readOnly: true },
    unsaid: { files: "none", shell: "none", web: false, delegate: false, tickets: false },
  })
  assert.ok(problems.includes("policy runs: a read-only job reaches shell, which is not read-only"))
  assert.ok(problems.includes("policy files: a read-only job reaches ticket, which is not read-only"))
  assert.ok(problems.includes("policy unsaid: readOnly is not true or false"))
})

test("a call's labels: host names fold onto actions, and only a plain search command is read-only", () => {
  for (const tool of ["write", "edit", "patch", "multiedit", "apply_patch"]) assert.equal(actionOf(tool), "edit")
  assert.equal(actionOf("bash"), "shell")
  assert.equal(traitsOf("write").destructive, true)
  assert.equal(traitsOf("shell", "rg TODO src").readOnly, true)
  assert.equal(traitsOf("bash", "git status").readOnly, true)
  assert.equal(traitsOf("shell", "npm test").destructive, true)
  assert.equal(traitsOf("shell", "cat a.txt > b.txt").destructive, true, "a redirect is not a search")
  assert.equal(traitsOf("shell", "rg x | xargs rm").destructive, true, "a pipe is not a search")
  assert.equal(traitsOf("shell", "ls; rm -rf .").destructive, true, "a chain is not a search")
  assert.equal(traitsOf("shell").destructive, true, "a shell call with no command is a command")
  assert.equal(traitsOf("read").parallelSafe, true)
  assert.equal(traitsOf("some-new-tool"), null)
})

test("parallel-safe calls run together; every other call runs alone, in order", () => {
  const calls = [
    { tool: "read" }, { tool: "grep" }, { tool: "shell", command: "rg x" },
    { tool: "edit" },
    { tool: "webfetch" }, { tool: "glob" },
    { tool: "shell", command: "npm test" },
    { tool: "unknown" },
    { tool: "read" },
  ]
  assert.deepEqual(batches(calls).map((group) => group.map((call) => call.tool)), [
    ["read", "grep", "shell"],
    ["edit"],
    ["webfetch", "glob"],
    ["shell"],
    ["unknown"],
    ["read"],
  ])
  assert.deepEqual(batches([]), [])
})
