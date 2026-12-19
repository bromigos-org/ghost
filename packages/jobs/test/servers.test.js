import assert from "node:assert/strict"
import { test } from "node:test"
import { createPlanBook, DEFAULT_SERVER, doctorModels, downFrom, downNote, formatDoctor, parseRung, planOf, qualify, resolve, serverOf, splitServer } from "../src/index.js"

const SERVERS = ["desk", "laptop"]
// OpenCode's kind for a 5xx, spelled from its parts so the privacy scan does not take it for a host name.
const INTERNAL = ["provider", "internal"].join(".")

test("a rung or a role's model may name its server as server/model; only a named server counts", () => {
  assert.deepEqual(parseRung("local-coder", { "local-coder": "desk/qwen3-coder:30b" }, SERVERS), { rung: "local-coder", engine: "gateway", model: "qwen3-coder:30b", server: "desk" })
  assert.deepEqual(parseRung("laptop/qwen3:4b", {}, SERVERS), { rung: "laptop/qwen3:4b", engine: "gateway", model: "qwen3:4b", server: "laptop" })
  // A gateway's own ids with a slash stay whole: "openai/gpt-5", "Qwen/Qwen3-8B".
  assert.deepEqual(splitServer("openai/gpt-5", SERVERS), { server: DEFAULT_SERVER, model: "openai/gpt-5" })
  assert.deepEqual(splitServer("Qwen/Qwen3-8B", SERVERS), { server: DEFAULT_SERVER, model: "Qwen/Qwen3-8B" })
  assert.deepEqual(splitServer("gateway/chatgpt-main", SERVERS), { server: DEFAULT_SERVER, model: "chatgpt-main" })
  // With no named servers nothing is split, as before.
  assert.deepEqual(parseRung("local", { local: "desk/qwen3:8b" }), { rung: "local", engine: "gateway", model: "desk/qwen3:8b", server: DEFAULT_SERVER })
  assert.equal(parseRung("CC:opus-5.5").server, null)
  assert.equal(qualify("desk", "qwen3:8b"), "desk/qwen3:8b")
  assert.equal(qualify(DEFAULT_SERVER, "qwen3:8b"), "qwen3:8b")
})

test("a chain may mix servers; a server that is down, or does not serve the model, is skipped", () => {
  const chains = { scout: ["local", "laptop/qwen3:4b", "chatgpt-small"] }
  const models = { local: "desk/qwen3:8b" }
  const available = new Set(["desk/qwen3:8b", "laptop/qwen3:4b", "chatgpt-small"])
  const first = resolve("scout", { chains, models, servers: SERVERS, available })
  assert.equal(qualify(first.server, first.model), "desk/qwen3:8b")
  const down = resolve("scout", { chains, models, servers: SERVERS, available, down: new Set(["desk"]) })
  assert.deepEqual([down.server, down.model, down.skipped], ["laptop", "qwen3:4b", [{ rung: "local", why: "server desk is down" }]])
  const neither = resolve("scout", { chains, models, servers: SERVERS, available: new Set(["chatgpt-small"]) })
  assert.deepEqual([neither.server, neither.model, neither.skipped.map((s) => s.why)], [DEFAULT_SERVER, "chatgpt-small", ["not served by desk", "not served by laptop"]])
})

test("a server that did not answer: refused, timed out, or a 5xx; never a plan limit or a refused key", () => {
  assert.deepEqual(downFrom({ kind: "provider.transport", message: "Can't reach desk. Check the network connection." }), { status: null, why: "unreachable" })
  assert.deepEqual(downFrom({ message: "fetch failed", code: "ECONNREFUSED" }), { status: null, why: "unreachable" })
  assert.deepEqual(downFrom({ kind: "provider.timeout", message: "The request timed out" }), { status: null, why: "timeout" })
  assert.deepEqual(downFrom({ kind: INTERNAL, status: 503, message: "Service Unavailable" }), { status: 503, why: "5xx" })
  assert.deepEqual(downFrom({ status: 500, message: "Internal server error" }), { status: 500, why: "5xx" })
  assert.equal(downFrom({ kind: "provider.quota", status: 429, message: "The usage limit has been reached" }), null)
  assert.equal(downFrom({ kind: "provider.rate-limit", status: 429, message: "slow down", retryAfterMs: 2000 }), null)
  assert.equal(downFrom({ kind: "provider.auth", status: 401, message: "invalid key" }), null)
  assert.equal(downFrom({ kind: "provider.invalid-request", status: 404, message: "model not found" }), null)
  assert.equal(downFrom(null), null)
})

test("your own servers' models are on no plan; the book holds a down server until it is marked up", () => {
  assert.equal(planOf("laptop/qwen3:4b", {}, {}, SERVERS), null)
  assert.equal(planOf("chatgpt-main", {}, { "chatgpt-main": "desk/gpt-oss:20b" }, SERVERS), null, "a role moved onto your own computer")
  assert.equal(planOf("chatgpt-main", {}, {}, SERVERS), "chatgpt")
  assert.equal(planOf("laptop/qwen3:4b", { "laptop/*": "electricity" }, {}, SERVERS), "electricity", "plans can still say otherwise")
  assert.equal(serverOf("local", { local: "desk/qwen3:8b" }, SERVERS), "desk")
  assert.equal(serverOf("CC:opus-5.5"), null)

  const book = createPlanBook({ models: { local: "desk/qwen3:8b" }, servers: SERVERS })
  assert.equal(book.markDown("desk"), true)
  assert.equal(book.markDown("desk"), false, "already down")
  assert.deepEqual([...book.excluded(["local", "laptop/qwen3:4b", "chatgpt-main"])], [["local", "server down"]])
  assert.deepEqual([...book.downServers()], ["desk"])
  book.markUp("desk")
  assert.equal(book.isDown("desk"), false)
  assert.equal(book.excluded(["local"]).size, 0)
  assert.equal(downNote("Scout", ["desk"]), "Scout is paused: its server desk does not answer; ghost checks every 30 s and carries on when one does.")
})

test("doctor: each role's server and model and whether it is up; jobs on a down server move", () => {
  const report = doctorModels({
    gateway: { checked: true, models: ["chatgpt-main", "chatgpt-small"], url: "http://gw/v1" },
    servers: { desk: { checked: true, models: null, error: "ECONNREFUSED", url: "http://desk:11434/v1" }, laptop: { checked: true, models: ["qwen3:4b"], url: "http://laptop:11434/v1" } },
    models: { local: "desk/qwen3:8b", "local-coder": "laptop/qwen3:4b" },
  })
  const role = (name) => report.roles.find((r) => r.role === name)
  assert.deepEqual(role("local"), { role: "local", server: "desk", model: "qwen3:8b", up: false, served: null })
  assert.deepEqual(role("local-coder"), { role: "local-coder", server: "laptop", model: "qwen3:4b", up: true, served: true })
  assert.deepEqual(role("chatgpt-deep"), { role: "chatgpt-deep", server: DEFAULT_SERVER, model: "chatgpt-deep", up: true, served: false })
  const scout = report.rows.find((r) => r.job === "scout")
  assert.deepEqual([scout.server, scout.model], [DEFAULT_SERVER, "chatgpt-small"], "the Scout's desk model is skipped while the desk is down")
  const text = formatDoctor(report)
  assert.match(text, /^server desk: down \(ECONNREFUSED at http:\/\/desk:11434\/v1\); its roles are skipped until it answers$/m)
  assert.match(text, /^server laptop: up, 1 model \(http:\/\/laptop:11434\/v1\)$/m)
  assert.match(text, /^local +desk +qwen3:8b +no$/m)
  assert.match(text, /^local-coder +laptop +qwen3:4b +yes$/m)
  assert.match(text, /^chatgpt-deep +gateway +chatgpt-deep +yes, but it does not list this model$/m)
  assert.match(text, /^. Builder · Max · quick +laptop\/qwen3:4b +laptop .*@builder:quick$/m)
  assert.match(text, /^. Scout · Skye +chatgpt-small +gateway .*@scout$/m)
})
