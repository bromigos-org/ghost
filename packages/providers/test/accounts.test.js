// Your own accounts (packages/providers): which of an account's real models do what, what the jobs then run on, and
// the walk-through. OpenCode and the services are stand-ins; no account is signed in to.
import assert from "node:assert/strict"
import { PassThrough } from "node:stream"
import { test } from "node:test"
import { LAB_CODING, LAB_SHORT, planOf, resolveAll, ROLES } from "../../jobs/src/index.js"
import { createFallover } from "../../../adapters/opencode/lib/fallover.js"
import { serverMap } from "../../../adapters/opencode/lib/servers.js"
import { accountsCommand, checkKey } from "../src/cli.js"
import { ACCOUNTS, pickModels, validateAccounts, withAccounts, withoutModel } from "../src/index.js"

// Shapes as OpenCode 2.4.5 lists them (GET /api/model); a small made-up catalogue.
const model = (id, family, input, more = {}) => ({ id, family, cost: [{ input }], time: { released: 1 }, status: "active", capabilities: { tools: true }, ...more })
const GPT = [model("gpt-5.6-sol", "gpt-sol", 5), model("gpt-6.2-sol-fast", "gpt-sol", 4), model("gpt-6.2-sol", "gpt-sol", 2), model("gpt-6.1-sol", "gpt-sol", 2), model("gpt-6-astra", "gpt-astra", 10), model("gpt-6.3-astra-healthcare", "gpt-astra", 8), model("gpt-6.3-astra", "gpt-astra", 8), model("gpt-6-luna", "gpt-luna", 0.1), model("gpt-9-search", "gpt", 1, { capabilities: { tools: false } })]
const CLAUDE = [model("claude-fable-5.2", "claude-fable", 8), model("claude-opus-5.5", "claude-opus", 4), model("claude-opus-5.6", "claude-opus", 4), model("claude-sonnet-5.5", "claude-sonnet", 2), model("claude-haiku-5.5", "claude-haiku", 0.1)]
const GEMINI = [model("gemini-4-neon", "gemini", 3), model("gemini-4-carbon", "gemini", 4), model("gemini-3.8-flash", "gemini-flash", 0.75), model("gemini-3.1-pro-preview", "gemini-pro", 2, { status: "deprecated" })]

// Every job with what it runs on, as ghost works it out from ghost.json.
function jobs(user, options = {}) {
  const now = withAccounts(user, options)
  const names = Object.keys(now.servers ?? {})
  const available = new Set([...(options.live ?? []), ...names.flatMap((name) => (now.servers[name].models ?? []).map((id) => `${name}/${id}`))])
  return resolveAll({ available, models: now.models ?? {}, servers: names, chains: now.fallover?.chains ?? {}, engines: new Set(options.claude?.ready ? ["claude-code"] : []) })
}
const on = (rows, job, lane) => rows.find((row) => row.job === job && (!lane || row.lane === lane))

test("an account's own newest general models do the work; speed and industry variants, and models without tools, do not", () => {
  assert.deepEqual(pickModels(GPT), { main: "gpt-6.2-sol", previous: "gpt-6.1-sol", deep: "gpt-6.3-astra", small: "gpt-6-luna" })
  assert.deepEqual(pickModels(GEMINI), { "gemini-main": "gemini-4-neon", "gemini-deep": "gemini-4-carbon", "gemini-small": "gemini-3.8-flash" })
  assert.deepEqual(pickModels([]), {})
  // what the key's own service lists counts, when it was asked
  assert.equal(pickModels(GPT, { serves: new Set(["gpt-5.6-sol", "gpt-6-luna"]) }).main, "gpt-5.6-sol")
})

test("no Fable and no Opus past the limit, from any account", () => {
  const picks = pickModels([...CLAUDE, ...CLAUDE.map((entry) => ({ ...entry, id: `anthropic/${entry.id}` }))])
  assert.deepEqual([picks["claude-main"], picks["claude-deep"], picks["claude-small"]], ["claude-sonnet-5.5", "claude-opus-5.5", "claude-haiku-5.5"])
  assert.ok(!Object.values(picks).some((id) => /fable|5\.6/.test(id)))
})

test("any one account is enough for a Lead and a Builder, and one line says which jobs wait for what", () => {
  const each = { openai: GPT, "github-copilot": [...GPT, ...CLAUDE, ...GEMINI], google: GEMINI, anthropic: CLAUDE, openrouter: [...GPT, ...CLAUDE].map((entry) => ({ ...entry, id: `vendor/${entry.id}` })) }
  assert.deepEqual(Object.keys(each).sort(), Object.keys(ACCOUNTS).sort())
  for (const [id, models] of Object.entries(each)) {
    const rows = jobs({ accounts: { [id]: pickModels(models) } })
    for (const row of [on(rows, "lead"), on(rows, "builder", "standard"), on(rows, "builder", "quick"), on(rows, "scout")]) {
      assert.equal(row.unavailable, false, `${id}: ${row.address}`)
      assert.equal(row.server, id)
    }
  }
  const rows = jobs({ accounts: { openai: pickModels(GPT) } })
  assert.equal(withoutModel(rows), "No model yet for 1 job; they stay off until you connect what they need (Planner: Claude Code or Copilot).")
  const claude = jobs({}, { claude: { ready: true } })
  assert.deepEqual([on(claude, "lead").model, on(claude, "builder", "standard").model, on(claude, "scout").model], ["opus-5.5", "opus-5.5", "haiku-5.5"])
  assert.match(withoutModel(claude), /Reviewer: ChatGPT or Copilot or a Gemini key/)
})

test("a strict job never gets a model its chain does not name", () => {
  const rows = jobs({ accounts: { anthropic: pickModels(CLAUDE) } })
  for (const row of rows.filter((entry) => entry.strict)) assert.equal(row.unavailable, true, row.address)
})

test("a gateway that serves a role keeps it, the account stands behind it, and what you wrote yourself stays", () => {
  const accounts = { openai: pickModels(GPT) }
  const gateway = { gateway: true, live: ["chatgpt-main", "local"] }
  const rows = jobs({ accounts }, gateway)
  assert.deepEqual([on(rows, "lead").server, on(rows, "lead").model], ["gateway", "chatgpt-main"])
  assert.equal(on(rows, "lead").chain.at(-1), "openai/gpt-6.2-sol")
  assert.equal(on(rows, "architect").model, "gpt-6.3-astra", "a role the gateway does not serve")
  const mine = { accounts, models: { "chatgpt-main": "desk/mine" }, servers: { desk: { url: "http://desk:1/v1" }, openai: { url: "https://mine/v1" } }, fallover: { chains: { scout: ["local"] } } }
  const now = withAccounts(mine)
  assert.equal(now.models["chatgpt-main"], "desk/mine")
  assert.deepEqual(now.fallover.chains.scout, ["local"])
  assert.equal(now.servers.openai.url, "https://mine/v1")
  assert.equal(now.servers["openai-account"].account, "openai", "a server of yours with that name is left alone")
  const plain = { models: {} }
  assert.equal(withAccounts(plain), plain, "nothing connected, nothing changed")
})

test("each account is a plan of its own, so one that runs out is skipped and the others carry on", () => {
  const { fallover, models, servers } = withAccounts({ accounts: { openai: pickModels(GPT), google: pickModels(GEMINI) } })
  const plan = (rung) => planOf(rung, fallover.plans, models, Object.keys(servers))
  assert.deepEqual(["chatgpt-main", "openai/gpt-6.2-sol", "gemini-deep", "google/gemini-4-neon"].map(plan), ["openai", "openai", "google", "google"])
})

test("ghost.json holds model names only: anything that looks like a key or another account is refused", () => {
  assert.deepEqual(validateAccounts({ openai: { main: "gpt-6.2-sol" } }), [])
  for (const bad of [{ openai: { key: "sk-1" } }, { openai: "sk-1" }, { somelab: { main: "x" } }, []]) assert.equal(validateAccounts(bad).length, 1)
  for (const { roles } of Object.values(ACCOUNTS)) for (const role of Object.keys(roles)) assert.ok(ROLES.includes(role) && ![LAB_SHORT, LAB_CODING].includes(role), role)
})

test("an account whose sign-in is refused, or whose plan ran out, hands its sessions to the next account", async () => {
  const { fallover, models, servers } = withAccounts({ accounts: { openai: pickModels(GPT), google: pickModels(GEMINI) } })
  const map = serverMap({ servers: Object.fromEntries(Object.entries(servers).map(([name, entry]) => [name, { provider: entry.account, account: true }])) })
  for (const error of [{ type: ["provider", "auth"].join("."), status: 401, message: "token expired" }, { type: ["provider", "chatgpt-limit"].join("."), status: 429, message: "limit" }]) {
    let model = map.refOf("openai/gpt-6.2-sol")
    const events = []
    const moves = createFallover({
      ctx: () => ({ session: { get: async () => ({ agent: "lead", model }), switchModel: async (input) => (model = input.model), prompt: async () => {} } }),
      provider: "lab",
      log: { emit: async (session, type, data) => events.push(data) },
      available: () => new Set(Object.keys(servers).flatMap((name) => servers[name].models.map((id) => `${name}/${id}`))),
      models,
      options: fallover,
      servers: map,
    })
    await moves.handle({ type: "session.execution.failed", data: { sessionID: "s", error } })
    assert.deepEqual(model, { providerID: "google", id: "gemini-4-neon" }, error.type)
    assert.equal(events[0].plan, "openai")
    moves.close()
  }
})

// ------------------------------------------------------------------ the walk-through

const KEY = "sk-test-do-not-print-0123456789"
function rig({ terminal = false, answers = [], stdin = "", models = { openai: GPT }, signIn = 0, status = 200 } = {}) {
  const said = []
  const asked = []
  let config = { gateway: undefined }
  const linked = {}
  const saved = []
  const signed = []
  let opened = 0
  const input = new PassThrough()
  input.isTTY = terminal
  input.end(stdin)
  const deps = {
    readConfig: () => structuredClone(config),
    writeConfig: (next) => (config = next),
    host: async () => (
      opened++,
      {
        connected: async () => structuredClone(linked),
        methods: async (id) => (id === "openai" ? [{ type: "key" }, { type: "oauth", id: "chatgpt-browser" }, { type: "oauth", id: "chatgpt-headless" }] : [{ type: "key" }, { type: "oauth", id: "device" }]),
        saveKey: async (id, key) => (saved.push([id, key]), (linked[id] = { id: "cred_1", method: "key" })),
        forget: async () => delete linked.openai,
        models: async (id) => models[id] ?? [],
        signIn: async (id, method) => (signed.push([id, method]), signIn === 0 && (linked[id] = { id: "cred_2", method: "oauth" }), signIn),
        close: () => opened--,
      }
    ),
    claude: async () => null,
    claudeSetup: (flags) => (signed.push(["claude", ...flags]), 0),
    localSetup: () => (signed.push(["local"]), 0),
    gatewaySetup: (url) => (signed.push(["gateway", url]), 0),
    report: async () => jobs(config),
    fetchImpl: async (url, init) => (asked.push([url, init.headers]), { ok: status === 200, status, json: async () => ({ data: GPT.map(({ id }) => ({ id })) }) }),
    input,
    output: { isTTY: terminal, write: () => {} },
    env: {},
    ask: async (text) => (said.push(text), answers.shift() ?? ""),
    askHidden: async (text) => (said.push(text), KEY),
    log: (line) => said.push(line),
    error: (line) => said.push(line),
  }
  return { run: (...args) => accountsCommand(args, deps), said: () => said.join("\n"), config: () => config, asked, saved, signed, open: () => opened }
}

test("a key from standard input: checked with its own service, kept by OpenCode, never in ghost.json or the output", async () => {
  const r = rig({ stdin: `${KEY}\n` })
  assert.equal(await r.run("--key", "openai"), 0)
  assert.deepEqual(r.saved, [["openai", KEY]])
  assert.equal(r.asked[0][0], "https://api.openai.com/v1/models")
  assert.deepEqual(r.config().accounts, { openai: { main: "gpt-6.2-sol", previous: "gpt-6.1-sol", deep: "gpt-6.3-astra", small: "gpt-6-luna" } })
  assert.ok(!JSON.stringify(r.config()).includes(KEY) && !r.said().includes(KEY))
  assert.match(r.said(), /✓ ChatGPT or OpenAI is connected: gpt-6\.2-sol for most work, gpt-6\.3-astra for the hard jobs, gpt-6-luna for small ones\./)
  assert.match(r.said(), /The Lead runs on gpt-6\.2-sol\.\nThe Builder runs on gpt-6\.2-sol\.\nNo model yet for 1 job/)
  assert.equal(r.open(), 0, "the private OpenCode is closed")
})

test("a key its service refuses, or that could not be checked, is not kept; an argument that is a key is refused", async () => {
  const refused = rig({ stdin: KEY, status: 401 })
  assert.equal(await refused.run("--key", "openai"), 1)
  assert.match(refused.said(), /OpenAI did not take this key \(HTTP 401\); nothing was kept/)
  assert.deepEqual([refused.saved, refused.config().accounts], [[], undefined])
  assert.match((await checkKey("gemini", KEY, { fetchImpl: async () => Promise.reject(new Error(KEY)) })).problem, /did not answer, so the key was not checked and not kept/)
  const asArgument = rig()
  assert.equal(await asArgument.run("--key", "openai", KEY), 2)
  assert.ok(!asArgument.said().includes(KEY))
})

test("ChatGPT and Copilot sign in through OpenCode's own sign-in; one that did not finish changes nothing", async () => {
  const chatgpt = rig()
  assert.equal(await chatgpt.run("--chatgpt"), 0)
  assert.deepEqual(chatgpt.signed, [["openai", "chatgpt-browser"]])
  const device = rig()
  await device.run("--chatgpt", "--device")
  assert.deepEqual(device.signed, [["openai", "chatgpt-headless"]])
  const copilot = rig({ models: { "github-copilot": [...GPT, ...CLAUDE] } })
  assert.equal(await copilot.run("--copilot"), 0)
  assert.deepEqual(copilot.signed, [["github-copilot", "device"]])
  assert.equal(copilot.config().accounts["github-copilot"]["claude-deep"], "claude-opus-5.5")
  const stopped = rig({ signIn: 1 })
  assert.equal(await stopped.run("--chatgpt"), 1)
  assert.equal(stopped.config().accounts, undefined)
})

test("the walk-through: one line per kind, what is connected, and what still has no model", async () => {
  const r = rig({ terminal: true, answers: ["9", "4", "openai", "1", "5", "6", "https://models.example/v1", ""] })
  assert.equal(await r.run(), 0)
  const said = r.said()
  for (const [i, kind] of ["Claude Code", "ChatGPT", "GitHub Copilot", "An API key", "Local models", "A gateway"].entries()) assert.match(said, new RegExp(`  ${i + 1}  ${kind}`))
  assert.match(said, /a number from 1 to 6/)
  assert.match(said, /4  An API key      ✓ connected: OpenAI/)
  assert.match(said, /2  ChatGPT         your ChatGPT plan/, "a key is not a plan")
  assert.deepEqual(r.signed, [["claude", "--claude"], ["local"], ["gateway", "https://models.example/v1"]])
  assert.match(said, /Ready: cd your-project && ghost$/)
  assert.ok(!said.includes(KEY))
})

test("with no terminal it prints the commands and asks nothing", async () => {
  const r = rig()
  assert.equal(await r.run(), 2)
  assert.match(r.said(), /ghost setup accounts --key openai < key-file/)
  assert.equal(r.open(), 0)
})

test("forgetting an account removes the sign-in and ghost.json's line", async () => {
  const r = rig({ stdin: KEY })
  await r.run("--key", "openai")
  assert.equal(await r.run("--forget", "chatgpt"), 0)
  assert.match(r.said(), /Nothing is connected yet, so ghost has no model to run on\.$/)
  assert.equal(r.config().accounts, undefined)
  assert.equal(await r.run("--forget", "somelab"), 2)
})
