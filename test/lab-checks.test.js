// A forge of our own asks its own list of checks of a change (.forgejo/workflows/lab-checks.yml), beside GitHub's (ci.yml,
// contract.yml). Two lists drift apart in silence, so what one of GitHub's jobs runs is on the forge's list too, or here
// with the reason why not.
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8")
const LAB = ".forgejo/workflows/lab-checks.yml"
const ONLY_AT_GITHUB = {
  "node contract/bump-pin.mjs": "says on main when the pin can move; no check of a change",
}

// Every program of this repository a workflow starts, and its other checks, comments left out.
const checks = (text) => new Set(
  text.split("\n").filter((line) => !/^\s*#/.test(line)).join("\n")
    .match(/\b(?:node|sh) (?:contract|scripts)\/[\w.-]+|\bnpm test\b|\bshellcheck [^\n]+|\bclaude --version\b/g) ?? [],
)

test("what GitHub asks of a pull request, the forge asks too, or this file says why not", () => {
  const forge = checks(read(LAB))
  const github = new Set([".github/workflows/ci.yml", ".github/workflows/contract.yml"].flatMap((file) => [...checks(read(file))]))
  for (const known of ["npm test", "node contract/run.mjs", "node contract/sandbox.mjs", "sh scripts/install-check.sh"]) assert.ok(github.has(known), `the search finds ${known}`)
  assert.deepEqual([...github].filter((check) => !forge.has(check)).sort(), Object.keys(ONLY_AT_GITHUB).sort(), `add it to ${LAB}, or to ONLY_AT_GITHUB with the reason`)
  const lab = read(LAB)
  for (const node of ["22", "24"]) assert.ok(lab.includes(`with-node ${node} npm test`), `the unit tests on Node ${node}`)
  assert.ok(lab.includes("node scripts/privacy-scan.mjs --message HEAD"), "a landing's message is published too")
  for (const channel of ["pin", "latest"]) assert.ok(lab.includes(`node contract/run.mjs ${channel}`), `the contract on OpenCode ${channel}`)
})

test("the forge's list needs nothing from GitHub, and no job of it can be passed over", () => {
  const lab = read(LAB).split("\n").filter((line) => !/^\s*#/.test(line)).join("\n")
  assert.doesNotMatch(`${lab}\n${read(".forgejo/ready.sh")}`, /\buses:|github\.com|githubusercontent|ghcr\.io/, "it has to pass while GitHub is away")
  assert.doesNotMatch(lab, /^ {4}(?:if|continue-on-error):/m, "a skipped job looks like a passed one there")
  assert.doesNotMatch(lab, /^\s+(?:paths|paths-ignore|pull_request):/m, "a run that doesn't start holds the change for good")
  const names = [...lab.matchAll(/^ {4}name: (.+)$/gm)].map((found) => found[1])
  assert.equal(names.length, [...lab.matchAll(/^ {4}runs-on:/gm)].length, "each job has a name")
  assert.equal(new Set(names).size, names.length)
  assert.ok(names.every((name) => !name.includes("${{")), "a landing asks for a job by its name as written")
})
