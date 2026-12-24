import assert from "node:assert/strict"
import http from "node:http"
import { test } from "node:test"
import { listDossiers, nameOf, openDossier, writeDossier, NOTE_ID } from "../src/dossiers.js"
import { dossierCommand } from "../src/dossiers-cli.js"

// A stand-in for the store's pages (agents docs/pages.md): the shelf, one page, a save. Like the store, a
// save needs `page` or a `name`, its `key` makes a resend a duplicate, a `base` older than the latest is a
// 409, and the page is made by the token's account. `shelf(sub)` is what BRODEC's Dossiers tab lists.
async function fakePages({ accounts = { "tok-ana": "acct-ana" }, members = { acme: ["acct-ana"] } } = {}) {
  const pages = new Map()
  const keys = new Map()
  let n = 0
  const server = http.createServer((req, res) => {
    let body = ""
    req.on("data", (chunk) => (body += chunk))
    req.on("end", () => {
      const reply = (status, value) => {
        res.writeHead(status, { "content-type": "application/json" })
        res.end(JSON.stringify(value))
      }
      const sub = accounts[(req.headers.authorization ?? "").replace(/^Bearer /, "")]
      if (!sub) return reply(401, { error: { code: "unauthorized", message: "unauthorized" } })
      const url = new URL(req.url, "http://x")
      const match = /^\/v1\/t\/([a-z0-9-]+)\/pages(?:\/(pg_[0-9a-z]{26}))?$/.exec(url.pathname)
      if (!match || !(members[match[1]] ?? []).includes(sub)) return reply(404, { error: { code: "not_found", message: "not found" } })
      if (req.method === "GET" && !match[2]) {
        const words = (url.searchParams.get("q") ?? "").toLowerCase().split(/\s+/).filter(Boolean)
        const rows = [...pages.values()].filter((page) => words.every((word) => page.declaration.title.toLowerCase().includes(word)))
        return reply(200, { company: match[1], pages: rows.map((page) => ({ page_id: page.id, title: page.declaration.title, audience: page.audience, pinned: false, version: page.version, updated_at: "2026-12-11T12:00:00Z", made_by: { kind: "person", id: page.by } })) })
      }
      if (req.method === "GET") {
        const page = pages.get(match[2])
        return page ? reply(200, { page: { page_id: page.id, title: page.declaration.title, version: page.version }, version: page.version, declaration: page.declaration, versions: [] }) : reply(404, { error: { code: "not_found", message: "not found" } })
      }
      const save = JSON.parse(body)
      assert.match(save.key, /^[0-9a-f]{32}$/)
      assert.ok(save.page || /^[a-z0-9][a-z0-9-]{0,59}$/.test(save.name), "page_or_name_needed")
      assert.ok(["grid", "column", "document", "deck"].includes(save.layout))
      for (const widget of save.widgets) if (widget.kind === "note") assert.equal(typeof widget.options.text, "string")
      if (keys.has(save.key)) return reply(200, { status: "duplicate", ...keys.get(save.key) })
      let page = save.page ? pages.get(save.page) : null
      if (save.page && !page) return reply(404, { error: { code: "not_found", message: "not found" } })
      if (page && save.base !== page.version) return reply(409, { error: { code: "stale_version", message: "stale_version" }, current_version: page.version })
      if (!page) {
        page = { id: `pg_${String(++n).padStart(26, "0")}`, version: 0, audience: save.audience ?? "members", by: sub }
        pages.set(page.id, page)
      }
      page.version++
      page.declaration = { title: save.title, layout: save.layout, widgets: save.widgets }
      const answer = { page_id: page.id, version: page.version }
      keys.set(save.key, answer)
      reply(200, { status: "saved", ...answer })
    })
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  return { url: `http://127.0.0.1:${server.address().port}`, pages, close: () => new Promise((resolve) => server.close(resolve)) }
}

test("ghost writes a Dossier the company sees, lists the company's Dossiers and opens one (brodec#714)", async () => {
  const store = await fakePages()
  const base = { store: store.url, token: "tok-ana", company: "acme" }
  try {
    const made = await writeDossier({ ...base, title: "Billing page plan", text: "## Plan\n\n- Move the totals\n- Test it" })
    assert.equal(made.status, "saved")
    const shelf = await listDossiers(base)
    assert.deepEqual(shelf.map((page) => [page.title, page.made_by.id, page.audience]), [["Billing page plan", "acct-ana", "members"]], "on the company's shelf, as BRODEC lists it")
    const opened = await openDossier({ ...base, ref: "billing plan" })
    assert.equal(opened.page_id, made.page_id)
    assert.match(opened.text, /^# Billing page plan\n\n## Plan\n\n- Move the totals/)

    // A person added a checklist in BRODEC; ghost's next version keeps it and changes only its own note.
    const page = store.pages.get(made.page_id)
    page.declaration.widgets.push({ id: "todo", kind: "checklist", title: "Steps", options: { items: [{ text: "Ship it", done: false }] } })
    page.version++
    const next = await writeDossier({ ...base, ref: made.page_id, text: "Moved the totals." })
    assert.equal(next.version, 3)
    const after = store.pages.get(made.page_id).declaration
    assert.deepEqual(after.widgets.map((widget) => widget.id), [NOTE_ID, "todo"])
    assert.equal(after.widgets[0].options.text, "Moved the totals.")
    assert.match((await openDossier({ ...base, ref: made.page_id })).text, /- \[ \] Ship it/)
  } finally {
    await store.close()
  }
})

test("a Dossier's checks: a title, words, a company; another account's company is not found", async () => {
  const store = await fakePages()
  const base = { store: store.url, token: "tok-ana", company: "acme" }
  try {
    await assert.rejects(writeDossier({ ...base, title: "No", text: "x" }), /title of 3 to 120/)
    await assert.rejects(writeDossier({ ...base, title: "A plan", text: "  " }), /needs words/)
    await assert.rejects(listDossiers({ ...base, company: "" }), /name the company/)
    await assert.rejects(listDossiers({ ...base, company: "globex" }), (error) => error.code === "not_found")
    await assert.rejects(listDossiers({ ...base, token: "tok-gone" }), (error) => error.code === "signed_out")
    await assert.rejects(openDossier({ ...base, ref: "nothing like it" }), /no Dossier of acme matches/)
    assert.match(nameOf("Billing page: Q4 plan!"), /^billing-page-q4-plan-[0-9a-f]{6}$/)
  } finally {
    await store.close()
  }
})

test("ghost dossier and ghost dossiers from the command line", async () => {
  const store = await fakePages()
  const config = { account: { store: store.url }, company: "acme" }
  const out = []
  const run = (command, args, more = {}) => dossierCommand(command, args, { config, configFile: "ghost.json", env: {}, token: () => "tok-ana", log: (line) => out.push(line), error: (line) => out.push(line), ...more })
  try {
    assert.equal(await run("dossier", ["write", "--title", "Release notes", "-"], { readStdin: () => "What shipped this week." }), 0)
    assert.match(out.at(-1), /^Saved: pg_\w+, version 1\. It's on acme's Dossiers in BRODEC\./)
    assert.equal(await run("dossiers", []), 0)
    assert.match(out.at(-1), /Release notes {2}\(pg_\w+, version 1, 2026-12-11\)/)
    assert.equal(await run("dossier", ["open", "release"]), 0)
    assert.equal(out.at(-1), "# Release notes\n\nWhat shipped this week.")
    assert.equal(await run("dossier", ["open"]), 2)
    assert.equal(await run("dossier", ["write"]), 2)
    // In a folder of a company's, that company; anywhere else GHOST_COMPANY, then ghost.json "company"; --company first.
    const mapped = { ...config, companyFolders: { "/work/other": "other" } }
    const where = async (args, more) => (await run("dossiers", [...args, "--json"], { config: mapped, ...more }), out.at(-1))
    assert.match(await where([], { folder: "/work/other/repo" }), /other|no such/i)
    assert.match(await where([], { folder: "/elsewhere" }), /"company":"acme"/)
    assert.match(await where(["--company", "acme"], { folder: "/work/other/repo" }), /"company":"acme"/)
    assert.match(await where([], { folder: "/elsewhere", config: { account: config.account } }), /name the company/)
    assert.equal(await run("dossiers", [], { token: () => null }), 3)
    assert.equal(await run("dossiers", [], { config: {} }), 2)
  } finally {
    await store.close()
  }
})
