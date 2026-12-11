// How deep a review goes, and the rule against faked tests every review applies. Host-neutral: the adapter
// hands in the change as a unified diff; nothing here runs git or talks to a model.
//
// Depth. A light review reads the change and its tests; the Reviewer does not run the checks (the Tester
// did). A heavy review also runs the checks and adds the Risk Reviewer. Size and paths pick it: more than
// `lightMaxLines` changed lines or `lightMaxFiles` files is heavy, and a change that touches a risky path
// (sign-in, permissions, payments, secrets, migrations, deleting data, deployment and CI) is always heavy,
// whatever its size.
//
// Faked tests. Both depths apply the fleet's rule (its review category `test_faked`): a test is weakened or
// faked, or a stand-in is more generous than the real thing. Before any reviewer is asked, ghost reads the
// diff for the cases that need no judgment, each cited as path:line: product code that special-cases a
// value the change's own tests feed it (overfit), a test that cannot fail (tautology), a test switched off
// (skipped), and assertions removed from a test file (weakened). A hit rejects the change with the rule
// cited and goes back to the writer; the reviewers judge everything else.

export const DEPTHS = ["light", "heavy"]
export const DEFAULTS = { lightMaxLines: 150, lightMaxFiles: 6 }

export const FAKED_TEST_RULE = {
  id: "test_faked",
  text: "A test is weakened or faked, or a stand-in is more generous than the real thing: the checks may be green and still say nothing.",
}

// Paths where a mistake costs more than the change saves. Matched against the whole path, case ignored.
export const RISKY_PATHS = [
  { why: "sign-in", pattern: /(^|[/_.-])(auth|oauth|login|signin|sign-in|token|jwt|sso|password)s?([/_.-]|$)/i },
  { why: "permissions", pattern: /(^|[/_.-])(permissions?|acls?|rbac|polic(y|ies)|roles?|sudoers)([/_.-]|$)/i },
  { why: "payments", pattern: /(^|[/_.-])(pay(ment)?s?|billing|stripe|invoice|checkout|refund|subscription)s?([/_.-]|$)/i },
  { why: "secrets", pattern: /(^|[/_.-])(secrets?|credentials?|vault|keys?|\.env)([/_.-]|$)|\.(pem|key)$/i },
  { why: "data migrations", pattern: /(^|\/)(migrations?|migrate)([/_.-]|$)|\.sql$/i },
  { why: "deleting data", pattern: /(^|[/_.-])(delete|purge|erase|wipe|retention|gdpr)([/_.-]|$)/i },
  { why: "deployment and CI", pattern: /(^|\/)(\.github\/workflows|helm|charts|k8s|kubernetes|terraform|ansible|deploy)(\/|$)|(^|\/)Dockerfile$|\.tf$/i },
]

export const isTestPath = (file) =>
  /(^|\/)(tests?|__tests__|spec|specs)\//.test(file) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(file) || /(^|\/)test_[^/]+\.py$|_test\.(py|go|rs)$/.test(file)

// A unified diff (git diff) as files: { path, added: [{ line, text, existing }], removed: [{ line, text }] };
// `line` is the line number in the new version for an added line and in the old version for a removed one;
// `existing` says the added line went into code that was there before.
export function parseDiff(diff) {
  const files = []
  let file = null
  let oldLine = 0
  let newLine = 0
  let existing = false // the hunk changes lines that were there before (not a new file or a block of new lines)
  for (const raw of String(diff ?? "").split("\n")) {
    if (raw.startsWith("diff --git ")) {
      file = { path: raw.replace(/^diff --git a\/.* b\//, ""), added: [], removed: [] }
      files.push(file)
    } else if (!file) continue
    else if (raw.startsWith("+++ ")) {
      if (raw !== "+++ /dev/null") file.path = raw.slice(4).replace(/^b\//, "")
    } else if (raw.startsWith("--- ")) continue
    else if (raw.startsWith("@@")) {
      const found = /^@@ -(\d+)(?:,(\d+))? \+(\d+)/.exec(raw)
      if (found) [oldLine, newLine, existing] = [Number(found[1]), Number(found[3]), found[2] !== "0"]
    } else if (raw.startsWith("+")) file.added.push({ line: newLine++, text: raw.slice(1), existing })
    else if (raw.startsWith("-")) file.removed.push({ line: oldLine++, text: raw.slice(1) })
    else if (raw.startsWith(" ")) {
      oldLine++
      newLine++
    }
  }
  return files
}

// -> { depth, lines, files, risky: [{ path, why }], why: [sentences] }
export function reviewDepth(files, { lightMaxLines = DEFAULTS.lightMaxLines, lightMaxFiles = DEFAULTS.lightMaxFiles, riskyPaths = [] } = {}) {
  const extra = riskyPaths.map((source) => ({ why: `risky path (${source})`, pattern: new RegExp(source, "i") }))
  const lines = files.reduce((sum, file) => sum + file.added.length + file.removed.length, 0)
  const risky = []
  for (const file of files) {
    const hit = [...RISKY_PATHS, ...extra].find((rule) => rule.pattern.test(file.path))
    if (hit) risky.push({ path: file.path, why: hit.why })
  }
  const why = []
  if (risky.length) why.push(`it touches a risky path: ${risky.map((hit) => `${hit.path} (${hit.why})`).join(", ")}`)
  if (lines > lightMaxLines) why.push(`${lines} changed lines, more than ${lightMaxLines}`)
  if (files.length > lightMaxFiles) why.push(`${files.length} files, more than ${lightMaxFiles}`)
  return { depth: why.length ? "heavy" : "light", lines, files: files.length, risky, why: why.length ? why : [`${lines} changed line${lines === 1 ? "" : "s"} in ${files.length} file${files.length === 1 ? "" : "s"}, no risky path`] }
}

const ASSERTION = /\b(assert\w*|expect|should|assertEqual|assertTrue|t\.(equal|ok|deepEqual))\b/
const TAUTOLOGY = [
  /\bassert(\.ok|\.equal|\.strictEqual)?\(\s*true\s*\)/,
  /\bassert\s+True\b/,
  /\bexpect\(\s*(true|1)\s*\)\.(toBe|toEqual)\(\s*(true|1)\s*\)/,
  /\bself\.assertTrue\(\s*True\s*\)/,
]
const SAME_ARGS = /\b(?:assert\.(?:equal|strictEqual|deepEqual|deepStrictEqual)|assertEqual|self\.assertEqual)\(\s*([^,()]+?)\s*,\s*\1\s*[,)]/
const SAME_EXPECT = /\bexpect\(\s*([^()]+?)\s*\)\.(?:toBe|toEqual|toStrictEqual)\(\s*\1\s*\)/
const SKIPPED = /\b(?:it|test|describe)\.skip\(|\bx(?:it|describe|test)\(|@pytest\.mark\.skip\b|@unittest\.skip\b|\bt\.skip\(|\{\s*skip:\s*true\s*\}/
// Product code that maps one literal input straight to one literal answer: `if (x === "2+2") return 4`,
// `case 'abc': return "ok"`, `if x == "abc": return 5`, `x === 7 ? 13 : ...`. Overfit when one line of the
// change's own tests holds both the input and the answer.
const LITERAL = String.raw`"[^"\n]+"|'[^'\n]+'|-?\b\d+(?:\.\d+)?\b|\btrue\b|\bfalse\b|\bTrue\b|\bFalse\b`
const BRANCH = new RegExp(String.raw`(?:===?|\bcase\s+|\bis\s+)\s*(${LITERAL})|(${LITERAL})\s*===?`, "g")
const ANSWER = new RegExp(String.raw`(?:\breturn\s+|=>\s*|\?\s*)(${LITERAL})`)

const unquote = (literal) => literal.replace(/^["']|["']$/g, "")
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
const holds = (line, literal) =>
  /^["']/.test(literal) ? ["\"", "'", "`"].some((quote) => line.includes(`${quote}${unquote(literal)}${quote}`)) : new RegExp(`(^|[^\\w.])${escape(literal)}($|[^\\w.])`).test(line)
// Inputs too plain to be a special case: small counts and flags (`n === 1 ? "turn" : "turns"`).
const PLAIN = /^(-?[0-2]|true|false|True|False)$/

// -> [{ kind: overfit | tautology | skipped | weakened, path, line, why, rule }]
export function fakedTestFindings(files) {
  const findings = []
  const hit = (kind, path, line, why) => findings.push({ kind, path, line, why, rule: FAKED_TEST_RULE.id })
  const tests = files.filter((file) => isTestPath(file.path))
  for (const file of tests) {
    for (const { line, text } of file.added) {
      if (TAUTOLOGY.some((pattern) => pattern.test(text)) || SAME_ARGS.test(text) || SAME_EXPECT.test(text))
        hit("tautology", file.path, line, "this assertion cannot fail: it compares a value with itself or asserts a constant")
      else if (SKIPPED.test(text)) hit("skipped", file.path, line, "the change switches this test off, so it no longer checks anything")
    }
    const removed = file.removed.filter((entry) => ASSERTION.test(entry.text) && !/^\s*(\/\/|#)/.test(entry.text))
    const added = file.added.filter((entry) => ASSERTION.test(entry.text) && !/^\s*(\/\/|#)/.test(entry.text))
    if (removed.length > added.length)
      hit("weakened", file.path, removed[0].line, `${removed.length - added.length} assertion${removed.length - added.length === 1 ? "" : "s"} removed from this test file and not replaced (line ${removed[0].line} of the old version)`)
  }
  // Only assertion lines of the change's own tests count, and a string only as a quoted string there.
  const testLines = tests.flatMap((file) => file.added.map((added) => added.text)).filter((text) => ASSERTION.test(text))
  for (const file of files.filter((entry) => !isTestPath(entry.path))) {
    file.added.forEach(({ line, text, existing }, index) => {
      // A special case slipped into code that was there before; a new function's own table is not one.
      if (!existing || /^\s*(\/\/|#|\*)/.test(text)) return
      const next = file.added[index + 1]
      // The answer on the same line, or a `return <literal>` on the line right after `if (...) {` / `if ...:`.
      const answer = ANSWER.exec(text)?.[1] ?? (next?.line === line + 1 && /[{:]\s*$/.test(text) ? /^\s*return\s+(.+?);?\s*$/.exec(next.text)?.[1]?.match(new RegExp(`^(?:${LITERAL})$`))?.[0] : null)
      if (!answer) return
      for (const match of text.matchAll(BRANCH)) {
        const input = match[1] ?? match[2]
        if (input === answer || PLAIN.test(input)) continue
        if (testLines.some((testLine) => holds(testLine, input) && holds(testLine, answer))) {
          hit("overfit", file.path, line, `the code answers ${answer} for exactly ${input}, the input and answer this change's own test checks, so the test passes on that one case and says nothing about others`)
          return
        }
      }
    })
  }
  return findings
}

// What the Reviewer (and the Risk Reviewer) are told about the review's depth and the rule, after the brief.
export function depthNote(sized) {
  const head = `Review depth: ${sized.depth} (${sized.why.join("; ")}).`
  const how =
    sized.depth === "light"
      ? "Read the change and its tests. Do not run the checks: the Tester ran them; judge whether the tests really check the goal."
      : "Read the change and its tests, run the checks the brief names and quote their results. The Risk Reviewer reviews it too; both must approve."
  return [head, how, `Reject a change that breaks rule ${FAKED_TEST_RULE.id}: ${FAKED_TEST_RULE.text} Cite the rule and the test's path:line.`].join("\n")
}

// The rejection the Lead reads when ghost's own check finds a faked test before any reviewer is asked.
export function rejectionText(findings) {
  return [
    `Rejected before review, rule ${FAKED_TEST_RULE.id}: ${FAKED_TEST_RULE.text}`,
    ...findings.map((finding) => `- ${finding.path}:${finding.line} (${finding.kind}): ${finding.why}`),
    "Send it back to the Builder to fix these, then ask for the review again.",
  ].join("\n")
}

// The whole decision for one change: its depth, ghost's own findings, and the verdict before any reviewer.
export function sizeReview(diff, options = {}) {
  const files = parseDiff(diff)
  const sized = reviewDepth(files, options)
  const findings = fakedTestFindings(files)
  return { ...sized, findings, verdict: findings.length ? "rejected" : "to_review", jobs: sized.depth === "heavy" ? ["reviewer", "risk-reviewer"] : ["reviewer"] }
}
