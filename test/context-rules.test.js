// `ghost context` as a signed-in person runs it in any folder (bin/ghost.mjs, packages/account rules.js): it reads
// the company's rules from the company's central rules pages first, so a computer or folder that never ran a
// session shows them, with where they came from.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { after, before, describe, it } from "node:test"
import { tempDir } from "./temp.js"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const GHOST = path.join(ROOT, "bin", "ghost.mjs")
const ACCESS = "tok-ana"
const ACCESS_TWO = "tok-bo"
const ACCESS_OLD = "tok-cy"
const id = (n) => `pg_${String(n).padStart(26, "0")}`

// A stand-in for the session store's people's port, mirroring the store's own code as published in the public
// Ghost Shift repository (github.com/bromigos-org/ghost-shift at d8328f0c1d96, sessions/sessions.py, read
// 2026-12-24), in the store's order (People.handle, sessions.py:12159-12169):
//   1. 404 for a path it does not serve, before any sign-in (sessions.py:12162-12166, _route_method 10511-10626)
//   2. 405 for a verb the route does not take: /v1/me GET (10512), /v1/t/<company>/pages GET or POST (10545-10546),
//      /v1/t/<company>/pages/<id> GET (the default, 10625)
//   3. 401 for a token it does not take (UNAUTHORIZED, 8640)
//   4. GET /v1/me: 400 for any query string, else { schema: 1, sub, tenants: [{ slug, role }] } (12383-12388;
//      tenants_of, 3169-3173)
//   5. 404 for a company the account is not a member of (the not_a_member_or_unknown refusal, 12467-12469)
//   GET /v1/t/<company>/pages           { pages: [{ page_id, name, title }] } (rules.js fetchRules)
//   GET /v1/t/<company>/pages/<id>      { page, version, versions, declaration } (rules.js fetchRules, byPeople)
//   POST /v1/t/<company>/pages          the store saves a page from a valid body and answers 400 for one it can't
//                                       read (12559-12566). ghost never writes a page: this stand-in saves none and
//                                       answers every POST 400, and the last test asserts no verb but GET was asked.
// Unverified: the live store was not called from this sandbox.
let server
let store
const tenants = { "acct-ana": [{ slug: "acme", role: "member" }], "acct-bo": [{ slug: "acme", role: "member" }, { slug: "gamma", role: "member" }] }
const pages = {
  acme: [
    { page_id: id(1), name: "company-rules", declaration: { title: "The company's rules", widgets: [{ kind: "html", options: { html: "<ul><li>CR-1: begins…</li></ul>" } }] } },
    { page_id: id(2), name: "company-rules-security", declaration: { title: "The company's rules: security", widgets: [{ kind: "html", options: { html: "<ul><li>CR-4: Never sweep the home folder for secrets.</li></ul>" } }] } },
    { page_id: id(3), name: "roadmap", declaration: { title: "Roadmap", widgets: [] } },
  ],
  gamma: [{ page_id: id(4), name: "roadmap", declaration: { title: "Roadmap", widgets: [] } }],
}
const asked = []
const everAsked = []
before(async () => {
  server = http.createServer((req, res) => {
    const reply = (status, value) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value))
    const { pathname, search } = new URL(req.url, "http://x")
    asked.push(`${req.method} ${pathname}`)
    everAsked.push(req.method)
    const listed = /^\/v1\/t\/([a-z0-9-]+)\/pages(?:\/([^/]+))?$/.exec(pathname)
    if (pathname !== "/v1/me" && !listed) return reply(404, { error: { code: "not_found", message: "not found" } })
    const verbs = pathname === "/v1/me" || listed[2] ? ["GET"] : ["GET", "POST"]
    if (!verbs.includes(req.method)) return reply(405, { error: { code: "method_not_allowed", message: "method not allowed" } })
    const sub = { [`Bearer ${ACCESS}`]: "acct-ana", [`Bearer ${ACCESS_TWO}`]: "acct-bo", [`Bearer ${ACCESS_OLD}`]: "acct-cy" }[req.headers.authorization] ?? null
    if (!sub) return reply(401, { error: { code: "unauthorized", message: "unauthorized" } })
    if (pathname === "/v1/me" && search) return reply(400, { error: { code: "bad_request", message: "bad request" } })
    // acct-cy's store answers without the companies list: ghost must not guess one from it.
    if (pathname === "/v1/me") return reply(200, sub === "acct-cy" ? { schema: 1, sub } : { schema: 1, sub, tenants: tenants[sub] ?? [] })
    const member = (tenants[sub] ?? []).some((tenant) => tenant.slug === listed[1])
    if (!member) return reply(404, { error: { code: "not_found", message: "not found" } })
    if (req.method === "POST") return reply(400, { error: { code: "bad_request", message: "bad request" } })
    const shelf = pages[listed[1]] ?? []
    if (!listed[2]) return reply(200, { pages: shelf.map(({ page_id, name, declaration }) => ({ page_id, name, title: declaration.title })) })
    const page = shelf.find((one) => one.page_id === listed[2])
    if (!page) return reply(404, { error: { code: "not_found", message: "not found" } })
    reply(200, { page: { page_id: page.page_id, made_by: { kind: "person" } }, version: 1, versions: [{ version: 1, by: { kind: "person" } }], declaration: page.declaration })
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  store = `http://127.0.0.1:${server.address().port}`
})
after(() => server.close())

// A clean home: XDG folders of its own, no keyring (nothing on PATH), signed in by a sign-in file, ghost.json naming
// the store and no company.
function home({ signedIn = true, config = {}, access = ACCESS } = {}) {
  const dir = tempDir("ghost-context-rules-")
  fs.mkdirSync(path.join(dir, "empty-bin"))
  const env = { PATH: path.join(dir, "empty-bin"), HOME: dir, DBUS_SESSION_BUS_ADDRESS: "unix:path=/nonexistent", GHOST_MIRROR: "off" }
  for (const name of ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME"]) env[name] = path.join(dir, name.toLowerCase())
  const configDir = path.join(env.XDG_CONFIG_HOME, "ghost-shift")
  fs.mkdirSync(configDir, { recursive: true })
  fs.writeFileSync(path.join(configDir, "ghost.json"), JSON.stringify({ account: { store }, ...config }))
  if (signedIn) fs.writeFileSync(path.join(configDir, "sign-in.json"), JSON.stringify({ access_token: access, expires_at: Date.now() + 3_600_000, sub: "acct-ana", name: "ana" }), { mode: 0o600 })
  const folder = path.join(dir, "somewhere", "a-project")
  fs.mkdirSync(folder, { recursive: true })
  return { dir, env, folder }
}

function run(args, env, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [GHOST, ...args], { env, cwd, timeout: 30_000 })
    let stdout = ""
    let stderr = ""
    child.stdout.on("data", (chunk) => (stdout += chunk))
    child.stderr.on("data", (chunk) => (stderr += chunk))
    child.on("error", reject)
    child.on("close", (status) => resolve({ status, stdout, stderr }))
    child.stdin.end()
  })
}

describe("ghost context shows the company's rules from its central pages", () => {
  it("in a folder that names no company, on a computer that never ran a session", async () => {
    const { dir, env, folder } = home()
    try {
      asked.length = 0
      const result = await run(["context"], env, folder)
      assert.equal(result.status, 0, result.stderr)
      assert.match(result.stdout, /\(your company's rules, added by ghost\)/)
      assert.match(result.stdout, /from acme's central rules pages \(company-rules\), read with your sign-in, just now; this folder names no company, so it follows your sign-in's, acme/)
      assert.deepEqual(asked, ["GET /v1/me", "GET /v1/t/acme/pages", `GET /v1/t/acme/pages/${id(2)}`])
      // The file it lists holds the central pages' words.
      const file = /^ {2}(\S+acme\.md) {2}\(your company's rules/m.exec(result.stdout)?.[1]
      assert.ok(file, result.stdout)
      const text = fs.readFileSync(file.replace(/^~/, dir), "utf8")
      assert.match(text, /CR-4: Never sweep the home folder for secrets\./)
      assert.doesNotMatch(text, /begins…|Roadmap/)

      // --json says the same, for scripts.
      const json = JSON.parse((await run(["context", folder, "--json"], env, dir)).stdout)
      assert.equal(json.rules.company, "acme")
      assert.equal(json.rules.signedIn.company, "acme")
      assert.ok(json.instructions.some((row) => row.from === "company" && row.path.endsWith("acme.md")))
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it("signed out: no rules are read, and it says so", async () => {
    const { dir, env, folder } = home({ signedIn: false })
    try {
      asked.length = 0
      const result = await run(["context"], env, folder)
      assert.equal(result.status, 0, result.stderr)
      assert.match(result.stdout, /Your company's rules: not signed in, so none are read \(ghost login\)\./)
      assert.deepEqual(asked, [])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it("a folder ghost.json names keeps that company: its rules are asked for, not the sign-in's", async () => {
    const { dir, env, folder } = home({ config: { companyFolders: { "~/somewhere": "beta" } } })
    try {
      asked.length = 0
      const result = await run(["context"], env, folder)
      assert.equal(result.status, 0, result.stderr)
      // beta is not a company of this sign-in: the store answers 404, and nothing of acme's is shown.
      assert.deepEqual(asked, ["GET /v1/t/beta/pages"])
      assert.doesNotMatch(result.stdout, /acme/)
      assert.match(result.stdout, /beta\.md {2}\(your company's rules/)
      assert.match(result.stdout, /not read yet \(no such Dossier, or not one your account can open\)/)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it("a company that keeps no rules pages says so; a sign-in of several companies is told to name the folder's", async () => {
    const { dir, env, folder } = home({ access: ACCESS_TWO, config: { companyFolders: { "~/somewhere": "gamma" } } })
    try {
      const result = await run(["context"], env, folder)
      assert.equal(result.status, 0, result.stderr)
      assert.match(result.stdout, /gamma keeps no rules pages \(company-rules\) yet/)
      const elsewhere = path.join(dir, "elsewhere")
      fs.mkdirSync(elsewhere)
      const loose = await run(["context"], env, elsewhere)
      assert.equal(loose.status, 0, loose.stderr)
      assert.match(loose.stdout, /Your company's rules: none for this folder\. Your sign-in belongs to acme, gamma: name this folder's company in ghost\.json "companyFolders" or "company" to have its rules here\./)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it("a store answer that does not list the sign-in's companies is refused: no company, no pages asked, and it says why", async () => {
    const { dir, env, folder } = home({ access: ACCESS_OLD })
    try {
      asked.length = 0
      const result = await run(["context"], env, folder)
      assert.equal(result.status, 0, result.stderr)
      assert.deepEqual(asked, ["GET /v1/me"])
      assert.match(result.stdout, /Your company's rules: none for this folder \(the store did not say which companies your sign-in belongs to\)\./)
      assert.doesNotMatch(result.stdout, /acme/)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it("the stand-in refuses as the store does, and ghost only ever read", async () => {
    const ask = async (method, where, token) => (await fetch(`${store}${where}`, { method, headers: token ? { authorization: `Bearer ${token}` } : {} })).status
    const sofar = everAsked.length
    assert.equal(await ask("GET", "/v1/you"), 404) // an unserved path, before any sign-in
    assert.equal(await ask("DELETE", "/v1/t/acme/pages"), 405)
    assert.equal(await ask("POST", `/v1/t/acme/pages/${id(1)}`), 405)
    assert.equal(await ask("GET", "/v1/me", "tok-nobody"), 401)
    assert.equal(await ask("GET", "/v1/me?x=1", ACCESS), 400)
    assert.equal(await ask("GET", "/v1/t/gamma/pages", ACCESS), 404) // not a member
    assert.equal(await ask("POST", "/v1/t/acme/pages", ACCESS), 400) // no page it can save
    assert.deepEqual(everAsked.slice(0, sofar).filter((method) => method !== "GET"), [])
  })
})
