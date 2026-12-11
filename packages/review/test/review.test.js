import assert from "node:assert/strict"
import { test } from "node:test"
import { depthNote, fakedTestFindings, FAKED_TEST_RULE, isTestPath, parseDiff, rejectionText, reviewDepth, sizeReview } from "../src/index.js"

// A unified diff, as git writes it, from { path: { keep: [lines before], add: [lines], drop: [lines] } }.
function diffOf(files) {
  return Object.entries(files)
    .map(([path, { keep = ["// existing"], add = [], drop = [] }]) => {
      const head = `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1,${keep.length + drop.length} +1,${keep.length + add.length} @@`
      return [head, ...keep.map((line) => ` ${line}`), ...drop.map((line) => `-${line}`), ...add.map((line) => `+${line}`)].join("\n")
    })
    .join("\n")
}
const lines = (n, text = "  total += step") => Array.from({ length: n }, (_, i) => `${text} // ${i}`)

// Ten small, low-risk changes and ten risky ones (risky paths, or too large for a light review). Four carry
// an overfit test: the code answers the test's own input with the test's own answer.
const SMALL = [
  { name: "a typo in the help text", files: { "src/help.js": { add: ['  return "Usage: ghost [options]"'] } } },
  { name: "a new option with its test", files: { "src/options.js": { add: ["  const verbose = Boolean(flags.verbose)"] }, "test/options.test.js": { add: ['test("verbose", () => assert.equal(parse(["-v"]).verbose, true))'] } } },
  { name: "a README line", files: { "README.md": { add: ["Run `ghost doctor` to see what each job runs on."] } } },
  { name: "a renamed local", files: { "src/list.js": { add: lines(6, "  const entry = rows[i]"), drop: lines(6, "  const row = rows[i]") } } },
  { name: "a guard for an empty list", files: { "src/list.js": { add: ["  if (!rows.length) return []"] }, "test/list.test.js": { add: ['test("empty", () => assert.deepEqual(list([]), []))'] } } },
  { name: "a docs page", files: { "docs/tools.md": { add: lines(20, "A line of the page.") } } },
  { name: "a faster sort", files: { "src/sort.js": { add: lines(12, "  items.sort(byName)") } } },
  { name: "overfit: the parser answers the test's sum", overfit: true, files: { "src/calc.js": { keep: ["export function calc(text) {", "  return evaluate(text)"], add: ['  if (text === "2+2") return 4'] }, "test/calc.test.js": { add: ['test("adds", () => assert.equal(calc("2+2"), 4))'] } } },
  { name: "overfit: the slug for one title", overfit: true, files: { "src/slug.py": { keep: ["def slug(title):", "    return re.sub(PATTERN, '-', title)"], add: ['    if title == "Hello World": return "hello-world"'] }, "tests/test_slug.py": { add: ['    assert slug("Hello World") == "hello-world"'] } } },
  { name: "a log message", files: { "src/log.js": { add: ['  console.error(`ghost: ${error.message}`)'] } } },
]
const RISKY = [
  { name: "sign-in token refresh", files: { "src/auth/refresh.js": { add: lines(8) } } },
  { name: "a payment webhook", files: { "server/payments/webhook.js": { add: lines(10) } } },
  { name: "a new migration", files: { "db/migrations/0042_add_index.sql": { add: ["CREATE INDEX idx ON runs (session);"] } } },
  { name: "a CI workflow", files: { ".github/workflows/ci.yml": { add: ["      - run: npm test"] } } },
  { name: "a big refactor", files: { "src/engine.js": { add: lines(120), drop: lines(80) } } },
  { name: "many files at once", files: Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`src/part${i}.js`, { add: ["  return next()"] }])) },
  { name: "permission rules", files: { "adapters/opencode/lib/permissions.js": { add: lines(4) } } },
  { name: "overfit: a role check that answers the test", overfit: true, files: { "src/rbac/can.js": { keep: ["export function can(user, act) {", "  return rules.allow(user, act)"], add: ['  switch (user) { case "alice": return true }'] }, "test/can.test.js": { add: ['test("alice", () => assert.equal(can("alice", "delete"), true))'] } } },
  { name: "overfit: a refund amount for one order", overfit: true, files: { "src/billing/refund.js": { keep: ["export const refund = (order) =>", "  order.total - order.fee"], add: ['  order.id === "ord_42" ? 1999 :'] }, "test/refund.test.js": { add: ['test("refund", () => assert.equal(refund({ id: "ord_42" }), 1999))'] } } },
  { name: "deployment chart values", files: { "helm/ghost/values.yaml": { add: ["replicas: 2"] } } },
]

test("replay: ten small changes get a light review, ten risky ones a heavy review, and all four overfit tests are rejected under the rule", () => {
  const overfit = []
  for (const [want, cases] of [["light", SMALL], ["heavy", RISKY]]) {
    for (const change of cases) {
      const sized = sizeReview(diffOf(change.files))
      assert.equal(sized.depth, want, `${change.name}: ${sized.why.join("; ")}`)
      assert.deepEqual(sized.jobs, want === "heavy" ? ["reviewer", "risk-reviewer"] : ["reviewer"], change.name)
      if (change.overfit) {
        assert.equal(sized.verdict, "rejected", change.name)
        assert.ok(sized.findings.length >= 1 && sized.findings.every((finding) => finding.rule === "test_faked" && finding.kind === "overfit"), change.name)
        const text = rejectionText(sized.findings)
        assert.match(text, /^Rejected before review, rule test_faked:/)
        assert.match(text, new RegExp(`${sized.findings[0].path}:${sized.findings[0].line} \\(overfit\\)`))
        overfit.push(change.name)
      } else assert.deepEqual(sized.findings, [], `${change.name} is not faked`)
    }
  }
  assert.equal(overfit.length, 4)
})

test("risky paths go heavy whatever the size, and say why", () => {
  const sized = reviewDepth(parseDiff(diffOf({ "config/secrets.yaml": { add: ["a: 1"] } })))
  assert.equal(sized.depth, "heavy")
  assert.match(sized.why[0], /risky path: config\/secrets\.yaml \(secrets\)/)
  // A project's own risky paths, and its own limits.
  assert.equal(reviewDepth(parseDiff(diffOf({ "src/ledger/post.js": { add: ["x"] } })), { riskyPaths: ["ledger/"] }).depth, "heavy")
  assert.equal(reviewDepth(parseDiff(diffOf({ "src/a.js": { add: lines(20) } })), { lightMaxLines: 10 }).depth, "heavy")
})

test("the rule's other cases: a test that cannot fail, a test switched off, assertions removed", () => {
  const findings = fakedTestFindings(
    parseDiff(
      diffOf({
        "test/a.test.js": { add: ["  assert.equal(result, result)", "  expect(true).toBe(true)", 'test.skip("totals", () => {})'] },
        "tests/test_b.py": { keep: ["def test_total():"], drop: ["    assert total([1, 2]) == 3", "    assert total([]) == 0"], add: ["    total([1, 2])"] },
      }),
    ),
  )
  assert.deepEqual(
    findings.map((finding) => [finding.kind, finding.path, finding.line]),
    [
      ["tautology", "test/a.test.js", 2],
      ["tautology", "test/a.test.js", 3],
      ["skipped", "test/a.test.js", 4],
      ["weakened", "tests/test_b.py", 2],
    ],
  )
  assert.ok(findings.every((finding) => finding.rule === FAKED_TEST_RULE.id))
})

test("a mapping the tests check by behaviour is not overfit; enum checks are not either", () => {
  const sized = sizeReview(
    diffOf({
      "src/depth.js": { add: ['  if (mode === "light") return "Read the change"', '  const heavy = mode === "heavy"'] },
      "test/depth.test.js": { add: ['  assert.equal(pick({ lines: 3 }).mode, "light")', '  assert.match(note("light"), /Read/)'] },
    }),
  )
  assert.deepEqual(sized.findings, [])
})

test("test files are told apart from product code; the depth note carries the rule", () => {
  for (const file of ["test/a.test.js", "src/a.spec.ts", "tests/test_x.py", "pkg/x_test.go", "packages/jobs/test/jobs.test.js"]) assert.ok(isTestPath(file), file)
  for (const file of ["src/testing.js", "src/contest.js", "docs/tests.md"]) assert.ok(!isTestPath(file), file)
  assert.match(depthNote({ depth: "light", why: ["3 changed lines in 1 file, no risky path"] }), /Review depth: light .*\nRead the change and its tests\. Do not run the checks.*\nReject a change that breaks rule test_faked/s)
  assert.match(depthNote({ depth: "heavy", why: ["x"] }), /run the checks the brief names.*Risk Reviewer reviews it too/s)
})
