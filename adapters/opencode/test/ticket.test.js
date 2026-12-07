// The Lead's `ticket` tool: only with ghost.json's "tickets", filed through the ticket service with the
// key from the environment, and recorded on the session's stream.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import plugin from "../server.js"
import { ticket } from "../lib/ticket.js"

// Every synchronous child gets a time limit: a blocked spawnSync stops the test runner's own timeout too.
const SYNC = { timeout: 60_000, killSignal: "SIGKILL" }

const FIELDS = {
  title: "Make the cart total match the receipt",
  what: "The cart shows a total that is a cent off for some baskets of three items.",
  why: "Two customers wrote in this week about the wrong totals on their receipts.",
  if_accepted: "A ghost rounds the total the way the receipts do, and adds a test for it.",
  if_declined: "Totals stay a cent off now and then, and support keeps answering the emails.",
  risk: "Small: about 20 lines in the cart. Low risk, with a test.",
  done_when: "The cart test for a three-item basket passes with the receipt's total.",
  files: ["cart.py"],
  kind: "fix",
  size: 20,
}

function hostWithTools(options) {
  const tools = new Map()
  const noop = async () => ({ dispose: async () => {} })
  const ctx = {
    options,
    agent: { transform: noop, reload: async () => {} },
    tool: { transform: async (fn) => (fn({ add: (tool) => tools.set(tool.name, tool) }), { dispose: async () => tools.clear() }) },
    session: { hook: noop, get: async ({ sessionID }) => ({ id: sessionID }) },
    event: { subscribe: noop },
    provider: { get: async () => ({ models: { local: {} } }) },
  }
  return { ctx, tools }
}

test("the ticket tool is there only when ghost.json sets up tickets", async () => {
  const off = hostWithTools({ available: ["local"] })
  const cleanOff = await plugin.setup(off.ctx)
  assert.ok(off.tools.has("delegate"))
  assert.ok(!off.tools.has("ticket"))
  await cleanOff()
  const on = hostWithTools({ available: ["local"], tickets: { url: "http://127.0.0.1:9", companies: "/nowhere.json" } })
  const cleanOn = await plugin.setup(on.ctx)
  assert.ok(on.tools.has("ticket"))
  assert.match(on.tools.get("ticket").description, /ask the person once, then call again with `project`/)
  assert.deepEqual(on.tools.get("ticket").input.required, ["title", "what", "why", "if_accepted", "if_declined", "risk", "done_when", "kind"])
  await cleanOn()
})

test("the Lead files a ticket for its folder's company, and the session's stream records it", async (t) => {
  const sent = []
  const server = http.createServer((req, res) => {
    let raw = ""
    req.on("data", (chunk) => (raw += chunk))
    req.on("end", () => {
      if (req.headers.authorization !== "Bearer tk") return res.writeHead(403).end("{}")
      sent.push(JSON.parse(raw))
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ result: "created", ref: "ACME-7", url: "https://tracker.example/7" }))
    })
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-ticket-tool-"))
  t.after(() => (server.close(), fs.rmSync(dir, { recursive: true, force: true })))
  const repo = path.join(dir, "shop")
  fs.mkdirSync(repo)
  execFileSync("git", ["-C", repo, "init", "-q"], SYNC)
  execFileSync("git", ["-C", repo, "remote", "add", "origin", "git@github.com:acme-org/shop.git"], SYNC)
  fs.writeFileSync(path.join(dir, "companies.json"), JSON.stringify({ schema: 1, companies: [{ id: "acme", name: "Acme", orgs: ["acme-org"], projects: [{ id: "ACME" }] }] }))
  const ctx = { session: { get: async () => ({ id: "ses_lead", location: { directory: repo } }) } }
  const events = []
  const log = { emit: async (...args) => events.push(args) }
  const tickets = { url: `http://127.0.0.1:${server.address().port}`, companies: path.join(dir, "companies.json") }
  const env = { GHOST_TICKETS_KEY: "tk", XDG_STATE_HOME: path.join(dir, "state") }
  const saved = process.env.XDG_STATE_HOME
  process.env.XDG_STATE_HOME = env.XDG_STATE_HOME
  t.after(() => (saved === undefined ? delete process.env.XDG_STATE_HOME : (process.env.XDG_STATE_HOME = saved)))
  const result = await ticket(ctx, FIELDS, { sessionID: "ses_lead", agent: "lead" }, { tickets, log, env })
  assert.equal(result.content, "Filed ACME-7 in Acme / ACME: Make the cart total match the receipt (https://tracker.example/7)")
  assert.equal(sent[0].company, "acme")
  assert.match(sent[0].key, /^ghost-session\/ses_lead\//)
  assert.match(sent[0].text, /Who raised it\nThe Lead of a ghost session noticed it/)
  assert.deepEqual(events[0].slice(0, 2), ["ses_lead", "ticket.filed"])
  assert.equal(events[0][2].ref, "ACME-7")
  const refused = await ticket(ctx, FIELDS, { sessionID: "ses_lead", agent: "lead" }, { tickets, log, env: { GHOST_TICKETS_KEY: "nope" } })
  assert.match(refused.content, /^Not filed in Acme \/ ACME: the ticket service refused the key/)
})
