// The company a folder that names none follows: your sign-in's, from the store's /v1/me (src/rules.js), kept beside
// the rules so a session's settings name the same file without asking again.
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { companyFile, keptCompany, learnCompany, rulesFile, signedInCompany } from "../src/rules.js"
import { tempDir } from "../../../test/temp.js"

const STORE = "https://sessions.example.org"

// The store's /v1/me as ownerproof.js:207-209 and computer.js:185 read it, and as the other /v1/me stand-ins answer
// (test/cli.test.js:444): { schema: 1, sub, tenants: [{ slug, role }] }. Like the store (dossiers.js call): 401
// for a token it does not take, 404 for any other path, 405 for anything but GET. Unverified: the live store was
// not called (its code is in the private control repository).
function fakeMe(tenants, { asked = [] } = {}) {
  const fetchImpl = async (url, init = {}) => {
    asked.push(new URL(url).pathname)
    if ((init.method ?? "GET") !== "GET") return new Response(JSON.stringify({ error: { message: "method not allowed" } }), { status: 405 })
    if (init.headers?.authorization !== "Bearer tok") return new Response(JSON.stringify({ error: { message: "unauthorized" } }), { status: 401 })
    if (new URL(url).pathname !== "/v1/me") return new Response(JSON.stringify({ error: { message: "not found" } }), { status: 404 })
    return new Response(JSON.stringify({ schema: 1, sub: "acct-ana", tenants }))
  }
  return { fetchImpl, asked }
}

test("one company on the sign-in is the company; several or none is none", async () => {
  assert.deepEqual(await signedInCompany({ store: STORE, token: "tok", fetchImpl: fakeMe([{ slug: "acme", role: "member" }]).fetchImpl }), { company: "acme", companies: ["acme"] })
  assert.deepEqual(await signedInCompany({ store: STORE, token: "tok", fetchImpl: fakeMe([{ slug: "beta", role: "owner" }, { slug: "acme", role: "member" }]).fetchImpl }), { company: null, companies: ["acme", "beta"] })
  assert.deepEqual(await signedInCompany({ store: STORE, token: "tok", fetchImpl: fakeMe([]).fetchImpl }), { company: null, companies: [] })
  // A slug ghost can't use, or "personal", is not a company.
  assert.deepEqual(await signedInCompany({ store: STORE, token: "tok", fetchImpl: fakeMe([{ slug: "Acme Inc" }, { slug: "personal" }, { slug: "acme" }]).fetchImpl }), { company: "acme", companies: ["acme"] })
  await assert.rejects(signedInCompany({ store: STORE, token: "wrong", fetchImpl: fakeMe([{ slug: "acme" }]).fetchImpl }), /run ghost login/)
  const noList = async () => new Response(JSON.stringify({ sub: "acct-ana" }))
  await assert.rejects(signedInCompany({ store: STORE, token: "tok", fetchImpl: noList }), /did not say which companies/)
})

test("learnCompany keeps the answer for an hour, keeps the old one when the store fails, asks nothing signed out", async () => {
  const state = tempDir("ghost-rules-company-")
  try {
    let now = 1_000_000
    const first = fakeMe([{ slug: "acme", role: "member" }])
    const learned = await learnCompany({ stateHome: state, store: STORE, token: "tok", now: () => now, fetchImpl: first.fetchImpl })
    assert.deepEqual(learned, { company: "acme", companies: ["acme"], state: "asked" })
    assert.equal(fs.statSync(companyFile(state, STORE)).mode & 0o777, 0o600)
    assert.equal(path.dirname(companyFile(state, STORE)), path.dirname(rulesFile(state, "acme", STORE)), "kept beside that store's rules")
    assert.equal(keptCompany(state, STORE).company, "acme")

    // Within the hour: not asked again.
    now += 30 * 60_000
    const again = await learnCompany({ stateHome: state, store: STORE, token: "tok", now: () => now, fetchImpl: first.fetchImpl })
    assert.equal(again.state, "kept")
    assert.deepEqual(first.asked, ["/v1/me"])

    // An hour on, the store is down: the company learned before stays.
    now += 60 * 60_000
    const down = async () => new Response("{}", { status: 503 })
    const stale = await learnCompany({ stateHome: state, store: STORE, token: "tok", now: () => now, fetchImpl: down })
    assert.equal(stale.state, "stale")
    assert.equal(stale.company, "acme")
    assert.match(stale.why, /503/)

    // Signed out: nothing is asked.
    const unasked = fakeMe([{ slug: "beta" }])
    const off = await learnCompany({ stateHome: state, store: STORE, token: async () => null, now: () => now, fetchImpl: unasked.fetchImpl })
    assert.equal(off.state, "off")
    assert.deepEqual(unasked.asked, [])

    // The sign-in joined a second company: none any more, and the kept file says so.
    const two = await learnCompany({ stateHome: state, store: STORE, token: "tok", now: () => now, fetchImpl: fakeMe([{ slug: "acme" }, { slug: "beta" }]).fetchImpl })
    assert.deepEqual(two, { company: null, companies: ["acme", "beta"], state: "asked" })
    assert.equal(keptCompany(state, STORE).company, null)

    // A kept file someone changed by hand to a company not in its own list is not believed.
    fs.writeFileSync(companyFile(state, STORE), JSON.stringify({ company: "evil", companies: ["acme"], at: now }))
    assert.equal(keptCompany(state, STORE).company, null)
  } finally {
    fs.rmSync(state, { recursive: true, force: true })
  }
})
