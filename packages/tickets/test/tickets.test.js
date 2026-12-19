import assert from "node:assert/strict"
import fs from "node:fs"
import http from "node:http"
import path from "node:path"
import { test } from "node:test"
import {
  PROTOCOL,
  checkTicket,
  describeResult,
  fileTicket,
  grade,
  hello,
  loadCompanies,
  parseRemote,
  readKey,
  rememberPlace,
  rememberedPlace,
  resolvePlace,
  setupTickets,
  similarity,
  ticketKey,
  ticketsConfig,
  titleProblems,
} from "../src/index.js"
import { tempDir } from "../../../test/temp.js"

const GOOD = {
  title: "Stop the lab console's tests from failing at random",
  what: "The lab console has automated tests that wait a fixed fraction of a second and hope the app is ready.",
  why: "One of these tests failed at random last night and blocked a package build for over an hour.",
  if_accepted: "A ghost rewrites those tests to wait until the app is ready, and runs them 50 times in a row.",
  if_declined: "Nothing breaks today. Builds keep failing now and then, and someone has to run them again.",
  risk: "Medium: about 120 lines in two test files. Low risk, since no product code changes.",
  done_when: "The lab console's test file passes 50 runs in a row with the CPU busy.",
  files: ["lab/tests/test_lab_tui.py"],
  evidence: ["lab/tests/test_lab_tui.py:88"],
  kind: "test",
  size: 120,
}

const MAP = {
  schema: 1,
  companies: [
    { id: "acme", name: "Acme", orgs: ["acme-org"], exclude_repos: ["scratch-*"], projects: [{ id: "ACME", name: "Acme" }] },
    {
      id: "globex",
      name: "Globex",
      orgs: ["globex"],
      projects: [
        { id: "WEB", name: "Website", default_repo: "site" },
        { id: "OPS", name: "Operations", repos: ["infra", "runbooks"] },
      ],
    },
  ],
}

function tmp() {
  const dir = tempDir("ghost-tickets-")
  fs.writeFileSync(path.join(dir, "companies.json"), JSON.stringify(MAP))
  return dir
}

test("titles: the outcome in plain words passes; code, ids, prefixes and lengths do not", () => {
  assert.deepEqual(titleProblems(GOOD.title), [])
  const bad = (title, what) => assert.ok(titleProblems(title).some((p) => p.includes(what)), `${title}: ${titleProblems(title)}`)
  bad("Fix `ghost ticket` output", "a backtick")
  bad("Make the tests (test_lab_tui) wait on the app, not on pilot.pause(&lt;seconds>)", "an HTML entity")
  bad("Fix the crash in cart.py", "a file name")
  bad("Stop parseRemote from failing", "a camelCase name")
  bad("Add a --json flag to doctor", "a command-line flag")
  bad("Finish what ghost#4 started", "a repo#n reference")
  bad("Close out ACME-12 properly", "a tracker reference")
  bad("Engine: stop the crash", "a prefix")
  bad("Fix it", "characters")
  bad("x".repeat(71), "characters")
})

test("a ticket needs the six sections, each saying something, none twice, none with code above the details", () => {
  assert.deepEqual(checkTicket(GOOD), [])
  const missing = checkTicket({ ...GOOD, why: "", done_when: "" })
  assert.ok(missing.includes(`"Why it matters" is missing`))
  assert.ok(missing.some((p) => p.startsWith(`"Done when" is missing`)))
  assert.ok(checkTicket({ ...GOOD, if_declined: GOOD.if_accepted }).some((p) => p.includes("say the same thing")))
  assert.ok(checkTicket({ ...GOOD, why: "It failed when I ran grep on the logs last night, twice." }).some((p) => p.includes("a command")))
  assert.ok(checkTicket({ ...GOOD, what: "The tests in lab/tests/test_lab_tui.py wait a fixed time." }).some((p) => p.includes("a path")))
  assert.ok(checkTicket({ ...GOOD, what: "Session ses_abc123def failed twice in a row." }).some((p) => p.includes("a session id")))
})

test("reading level and similarity agree with the engine's formulas", () => {
  assert.equal(grade(""), 0)
  assert.ok(grade("The cat sat on the mat. It was warm.") < 3)
  assert.ok(grade("Notwithstanding considerable organisational intercommunication complexities, institutionalised harmonisation methodologies necessitate comprehensive reconsideration.") > 14)
  assert.equal(similarity("abcd", "abcd"), 1)
  assert.equal(similarity("abcd", "wxyz"), 0)
  assert.equal(similarity("abcd", "bcde"), 0.75)
})

test("remotes: ssh, https and ssh:// forms name the host, owner and repository", () => {
  assert.deepEqual(parseRemote("git@github.com:acme-org/shop.git"), { host: "github.com", owner: "acme-org", repo: "shop" })
  assert.deepEqual(parseRemote("https://github.com/acme-org/shop"), { host: "github.com", owner: "acme-org", repo: "shop" })
  assert.deepEqual(parseRemote("ssh://git@git.example:2222/acme-org/shop.git"), { host: "git.example", owner: "acme-org", repo: "shop" })
  assert.equal(parseRemote("not a remote"), null)
})

test("the company map is checked when read", () => {
  const dir = tmp()
  assert.equal(loadCompanies(path.join(dir, "companies.json")).length, 2)
  fs.writeFileSync(path.join(dir, "bad.json"), JSON.stringify({ schema: 1, companies: [{ id: "a b", orgs: "x", projects: [] }] }))
  assert.throws(() => loadCompanies(path.join(dir, "bad.json")), /id is a short name.*orgs is a list.*at least one project/)
  assert.throws(() => loadCompanies(path.join(dir, "none.json")), /no such file/)
})

test("a folder's place: by its remote's owner and repository, asked when it could be several, and remembered", () => {
  const companies = MAP.companies
  const one = resolvePlace({ companies, remote: parseRemote("git@github.com:acme-org/shop.git") })
  assert.deepEqual(one.place, { company: "acme", project: "ACME", label: "Acme / Acme (ACME)", how: "acme-org is this company's" })
  assert.equal(resolvePlace({ companies, remote: parseRemote("git@github.com:globex/site.git") }).place.project, "WEB")
  assert.equal(resolvePlace({ companies, remote: parseRemote("git@github.com:globex/runbooks.git") }).place.project, "OPS")
  const several = resolvePlace({ companies, remote: parseRemote("git@github.com:globex/app.git") })
  assert.deepEqual(several.ask.map((o) => o.project), ["WEB", "OPS"])
  assert.match(several.why, /could go to 2 projects/)
  assert.match(resolvePlace({ companies, remote: parseRemote("git@github.com:acme-org/scratch-1.git") }).why, /no company in the map has/)
  assert.match(resolvePlace({ companies, remote: null }).why, /no git remote/)
  assert.equal(resolvePlace({ companies, remote: null, remembered: { company: "globex", project: "OPS" } }).place.how, "remembered for this folder")
  const dir = tmp()
  const file = path.join(dir, "places.json")
  rememberPlace(path.join(dir, "repo"), { company: "globex", project: "OPS" }, { file })
  assert.deepEqual(rememberedPlace(path.join(dir, "repo", "sub", "dir"), { file }), { company: "globex", project: "OPS" })
  assert.equal(rememberedPlace(path.join(dir, "elsewhere"), { file }), null)
})

test("ghost.json's tickets: off when absent, checked when there, never a key in it", () => {
  assert.equal(ticketsConfig({}, "/c/ghost.json"), null)
  assert.equal(ticketsConfig({ tickets: false }, "/c/ghost.json"), null)
  assert.deepEqual(ticketsConfig({ tickets: { url: "https://t.example/", companies: "companies.json", key: "file" } }, "/c/ghost.json"), { url: "https://t.example", companies: "/c/companies.json", key: "file" })
  assert.throws(() => ticketsConfig({ tickets: { url: "https://t.example", companies: "c.json", token: "abc" } }, "/c/ghost.json"), /has no "token"/)
  assert.throws(() => ticketsConfig({ tickets: { url: "ftp://x", companies: "c.json" } }, "/c/ghost.json"), /tickets.url/)
  const dir = tmp()
  const configFile = path.join(dir, "ghost.json")
  fs.writeFileSync(path.join(dir, "tickets.key"), "k-file\n")
  assert.deepEqual(readKey({ key: "file" }, { configFile, env: {} }), { key: "k-file", from: "file" })
  assert.deepEqual(readKey({ key: "file" }, { configFile, env: { GHOST_TICKETS_KEY: "k-env" } }), { key: "k-env", from: "environment" })
})

// A ticket service that speaks the protocol, keeping what it was sent.
async function fakeService({ key = "tickets-key-not-in-any-path", answer = (body, seen) => (seen.has(body.key) ? { result: "present", ref: seen.get(body.key) } : { result: "created", ref: `${body.project}-${seen.size + 1}`, url: "https://tracker.example/x" }) } = {}) {
  const seen = new Map()
  const sent = []
  const server = http.createServer((req, res) => {
    let raw = ""
    req.on("data", (chunk) => (raw += chunk))
    req.on("end", () => {
      const send = (status, body) => (res.writeHead(status, { "content-type": "application/json" }), res.end(JSON.stringify(body)))
      if (req.headers.authorization !== `Bearer ${key}`) return send(403, { why: "no" })
      if (req.method === "GET" && req.url === "/v1/ghost/hello") return send(200, { schema: 1, protocol: PROTOCOL, companies: ["acme", "globex"] })
      if (req.method === "POST" && req.url === "/v1/ghost/tickets") {
        const body = JSON.parse(raw)
        sent.push(body)
        const out = answer(body, seen)
        if (out.result === "created") seen.set(body.key, out.ref)
        return send(200, out)
      }
      send(404, {})
    })
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  return { url: `http://127.0.0.1:${server.address().port}`, sent, close: () => server.close() }
}

test("filing: the ticket goes to the folder's company and project, once per key, and the answer names both", async (t) => {
  const service = await fakeService()
  t.after(service.close)
  const dir = tmp()
  const config = { url: service.url, companies: path.join(dir, "companies.json") }
  const placesFile = path.join(dir, "places.json")
  const remote = parseRemote("git@github.com:acme-org/shop.git")
  const args = { fields: GOOD, folder: path.join(dir, "shop"), session: "ses_lead1", who: "The Lead of a ghost session in acme-org/shop.", config, key: "tickets-key-not-in-any-path", placesFile, remote }
  const first = await fileTicket(args)
  assert.equal(first.result, "created")
  assert.equal(first.ref, "ACME-1")
  assert.equal(describeResult(first), `Filed ACME-1 in Acme / Acme (ACME): ${GOOD.title} (https://tracker.example/x)`)
  const body = service.sent[0]
  assert.deepEqual({ ...body, text: undefined }, { schema: 1, company: "acme", project: "ACME", key: ticketKey({ session: "ses_lead1", title: GOOD.title }), title: GOOD.title, text: undefined, ready: false, origin: { repo: "acme-org/shop" } })
  assert.match(body.text, /^What this is\nThe lab console has/)
  assert.match(body.text, /\n\nWho raised it\nThe Lead of a ghost session in acme-org\/shop\.\n\nDetails for whoever does the work\nFiles: lab\/tests\/test_lab_tui\.py\nEvidence: lab\/tests\/test_lab_tui\.py:88\nDone when: The lab console's test file passes 50 runs in a row with the CPU busy\.\nKind: test; about 120 changed lines\nRepository: acme-org\/shop\n\nFor the system: key ghost-session\/ses_lead1\/[0-9a-f]{12}$/)
  const again = await fileTicket(args)
  assert.equal(again.result, "present")
  assert.match(describeResult(again), /^Already filed in Acme \/ Acme \(ACME\) as ACME-1/)
  const ready = await fileTicket({ ...args, fields: { ...GOOD, title: "Let the lab console's tests wait for the app" }, ready: true })
  assert.equal(service.sent.at(-1).ready, true)
  assert.match(describeResult(ready), /handed to the company's ghosts/)
})

test("filing: several possible projects ask once; the answer is kept for the folder", async (t) => {
  const service = await fakeService()
  t.after(service.close)
  const dir = tmp()
  const config = { url: service.url, companies: path.join(dir, "companies.json") }
  const placesFile = path.join(dir, "places.json")
  const remote = parseRemote("git@github.com:globex/app.git")
  const base = { fields: GOOD, folder: path.join(dir, "app"), who: "Someone.", config, key: "tickets-key-not-in-any-path", placesFile, remote }
  const asked = await fileTicket(base)
  assert.equal(asked.result, "ask")
  assert.match(describeResult(asked), /Which project does this go to\? globex\/app could go to 2 projects\. Options: globex\/WEB \(Globex \/ Website \(WEB\)\); globex\/OPS/)
  assert.equal(service.sent.length, 0, "nothing is filed before the person answers")
  const chosen = await fileTicket({ ...base, fields: { ...GOOD, project: "globex/OPS" } })
  assert.equal(chosen.place.project, "OPS")
  const next = await fileTicket({ ...base, fields: { ...GOOD, title: "Let the lab console's tests wait for the app" } })
  assert.equal(next.result, "created")
  assert.equal(next.place.project, "OPS")
  assert.equal(next.place.how, "remembered for this folder")
  assert.equal((await fileTicket({ ...base, fields: { ...GOOD, project: "NOPE" } })).result, "ask")
})

test("filing: below the standard, off, a refused key and a dry run send nothing or say why", async (t) => {
  const service = await fakeService()
  t.after(service.close)
  const dir = tmp()
  const config = { url: service.url, companies: path.join(dir, "companies.json") }
  const base = { folder: path.join(dir, "shop"), who: "Someone.", config, placesFile: path.join(dir, "p.json"), remote: parseRemote("git@github.com:acme-org/shop.git") }
  const low = await fileTicket({ ...base, fields: { ...GOOD, title: "Fix cart.py" }, key: "tickets-key-not-in-any-path" })
  assert.equal(low.result, "below-standard")
  assert.match(describeResult(low), /^Not filed in Acme \/ Acme \(ACME\): the ticket falls short/)
  assert.equal((await fileTicket({ ...base, config: null, fields: GOOD })).result, "off")
  const refused = await fileTicket({ ...base, fields: GOOD, key: "wrong" })
  assert.equal(refused.result, "failed")
  assert.match(refused.why, /refused the key \(HTTP 403\)/)
  const preview = await fileTicket({ ...base, fields: GOOD, key: null, dryRun: true })
  assert.equal(preview.result, "preview")
  assert.match(describeResult(preview), /^Would file in Acme \/ Acme \(ACME\):/)
  assert.equal(service.sent.length, 0)
})

test("setup checks the service and the map, then keeps the URL and map in ghost.json and the key apart", async (t) => {
  const service = await fakeService()
  t.after(service.close)
  const dir = tmp()
  const configFile = path.join(dir, "ghost.json")
  let config = { models: { local: "qwen3:8b" } }
  const common = { companies: path.join(dir, "companies.json"), store: "file", configFile, readConfig: () => config, writeConfig: (next) => (config = next), loadMap: loadCompanies, env: {} }
  await assert.rejects(setupTickets({ ...common, url: service.url, key: "wrong" }), /refused the key \(HTTP 403\); nothing was saved/)
  assert.equal(config.tickets, undefined)
  const saved = await setupTickets({ ...common, url: `${service.url}/`, key: "tickets-key-not-in-any-path" })
  assert.deepEqual(config, { models: { local: "qwen3:8b" }, tickets: { url: service.url, companies: path.join(dir, "companies.json"), key: "file" } })
  assert.deepEqual(saved.served, ["acme", "globex"])
  assert.equal(fs.readFileSync(path.join(dir, "tickets.key"), "utf8"), "tickets-key-not-in-any-path\n")
  assert.equal(fs.statSync(path.join(dir, "tickets.key")).mode & 0o777, 0o600)
  assert.ok(!JSON.stringify(config).includes("tickets-key-not-in-any-path"), "the key is never in ghost.json")
  assert.deepEqual(await hello("http://127.0.0.1:9", "tickets-key-not-in-any-path", { timeoutMs: 2000 }).then((a) => a.ok), false)
})
