// The contract rig: runs the harness's plugins inside a real, unmodified OpenCode 2 and checks they work.
//
//   node contract/run.mjs [pin|latest|dev|<version>] [--keep] [--output <file>]  (default: pin)
//
// For the chosen build it installs OpenCode into $XDG_CACHE_HOME/ghost-shift/hosts/, starts a scripted fake model, and starts
// `opencode serve` in a throwaway home and project, with the OpenCode adapter and opencode-layer loaded
// and the fake model as the only provider. Then it checks, through OpenCode's own HTTP API:
//   1. every ghost job is an agent with its live model, the Lead is primary and the rest are subagents;
//   2. "@scout ..." to the Lead reaches the model with the address note, the Lead calls `delegate`, a child
//      session runs as the Scout on its own model, and its answer comes back to the Lead;
//      and "@builder ..." the same way, with the Builder writing a file from its child session;
//   2d. MCP tools and a read-only job: the Scout's rules deny a ghost.json server's tools except the ones
//      listed read-only, and its call to a project server's unlisted tool is denied at call time while a
//      listed one runs (the fake stdio server is contract/fake-mcp.mjs);
//   2f. the Scout's shell runs plain searches and refuses what would write a file or start a program;
//   3. the layer's keep-going behaviour fires from the documented event stream: a run that stops with an
//      open todo gets a reminder and finishes it, and one that waits for its monitor gets it only after that;
//   4. the control socket: it is private to the user; a session started over it runs in ASK mode; its
//      permission requests and question reach the event stream typed, with the options ghost offers; an
//      answer that picks anything else is refused; "always" adds a session-only rule (nothing is saved for
//      the project) and the next edit of that file does not ask; DENY rejects; a reader that asks for the
//      events after a seq gets exactly the rest, with gapless ids.
//   5. a Codex session imported over the control socket continues in ghost from its brief, and goes out
//      again as a Claude Code session file with the brief and the whole history and no secret.
//   6. the loop guard: a Builder repeating the same shell call is stopped and paused at the first confirmed
//      loop (stop_first, the default); one started in redirect mode is told to change approach, and does; a
//      Builder saying the tests pass without running them is told so, runs them, and the claim is confirmed;
//   8. fan-out: one Lead reply with three delegate calls runs three jobs at once, each on its own model;
//   7. when a plan runs out: for ChatGPT's, Anthropic's and Copilot's real 429 answers, the session's next
//      turn runs on the next model of its chain with no human step, the switch is a `model.switched` event
//      with its reason and reset time, and after the reset the session is back on its first model.
//  10. Claude Code and Codex sessions in the sandbox home are found with no import step (sessions.list, and
//      OpenCode's own session list, which the TUI's /sessions shows); writing in one continues it from its
//      brief and history; a turn added later shows up live.
//  11. your own Claude Code program (a stand-in, packages/claude/test/fake-claude.mjs) as a job's model: its tool
//      calls run in OpenCode under the job's rules, its next turn goes to the same program, and after its plan's
//      usage limit the session carries on on the next model of the chain, then goes back.
//   9. two servers: a second fake model is a named server ("desk", its own OpenCode provider); the Analyst
//      runs there; when the desk stops answering mid-session, the session's next turn runs on the gateway
//      with no human step (`model.switched`, reason server_down), and when the desk answers again a health
//      probe moves it back (server_up) and its next turn runs on the desk.
// Prints one line per check, writes $XDG_CACHE_HOME/ghost-shift/contract/<channel>.json, and exits 1 on any
// failure. With --output, a pass also appends `version=<version>` to that file (a step's GITHUB_OUTPUT).
// "It typechecks" is not the bar; a real server running a real session is.

import { execFileSync, spawn } from "node:child_process"
import http from "node:http"
import crypto from "node:crypto"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { connect, controlPaths, request } from "../packages/control/src/index.js"
import { agentId, parseRung, qualify, resolve, resolveAll, ROLES } from "../packages/jobs/src/index.js"
import { createCarry } from "../adapters/opencode/lib/carry.js"
import { FANOUT_MS, FULL, LIMIT_SHAPES, SEARCH_PROBE, startFakeModel } from "./fake-model.mjs"
import { leftoverSecrets, makeBundle, readCodex, readGhost, toClaudeCode, toGhostText } from "../packages/transfer/src/index.js"
import { codexFixture, GH_TOKEN, OPENAI_KEY, sessionHome } from "../packages/transfer/test/fixtures.js"
import { mirrorSessionId } from "../packages/transfer/src/index.js"
import { readEvents } from "../packages/session/src/index.js"
import { claudeProvider } from "../packages/claude/src/opencode.js"
import { programIdentity } from "../packages/claude/src/child.js"
import { CACHE, HARNESS, installHost } from "./host.mjs"
import { keepOwnerAccount, ownerKey } from "../packages/account/src/ownerproof.js"
import { keptSignIn, loginMark } from "../packages/account/src/signin.js"

// The fake gateway serves Ollama-style ids ("chatgpt-main:latest"), and the plugin's `models` map says
// which plays each role, so every check below also proves the map reaches OpenCode's requests.
const MODEL_MAP = Object.fromEntries(ROLES.map((role) => [role, `${role}:latest`]))
const MODELS = [...new Set(resolveAll({ models: MODEL_MAP }).flatMap((row) => row.chain).filter((rung) => !rung.startsWith("CC:")).map((rung) => parseRung(rung, MODEL_MAP).model))]
// The second server: the Analyst's first rung is the desk's own model, then the gateway's "local".
const DESK_MODEL = "desk-analyst:latest"
const SERVER_CHAINS = { analyst: [`desk/${DESK_MODEL}`, "local"] }
// A stand-in for your own Claude Code program: the CC: rungs run on it (11).
const FAKE_CLAUDE = path.join(HARNESS, "packages", "claude", "test", "fake-claude.mjs")
const ROUTES = new Set([...MODELS, `desk/${DESK_MODEL}`])

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = net.createServer()
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
    server.on("error", reject)
  })

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function until(what, fn, { timeout = 60_000, every = 500 } = {}) {
  const end = Date.now() + timeout
  let last
  while (Date.now() < end) {
    try {
      const value = await fn()
      if (value) return value
    } catch (error) {
      last = error
    }
    await sleep(every)
  }
  throw new Error(`timed out waiting for ${what}${last ? ` (${last.message})` : ""}`)
}

export async function runContract(channel = "pin", { keep = false, log = console.log } = {}) {
  const host = installHost(channel)
  const results = []
  const check = (name, ok, detail = "") => {
    results.push({ name, ok: Boolean(ok), detail })
    log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`)
  }
  log(`OpenCode ${host.version} (${channel}): ${host.reported}`)

  const sandbox = fs.mkdtempSync(path.join(process.env.CONTRACT_TMP ?? os.tmpdir(), "harness-contract-"))
  const home = path.join(sandbox, "home")
  const project = path.join(sandbox, "project")
  fs.mkdirSync(home, { recursive: true })
  fs.mkdirSync(project, { recursive: true })
  fs.writeFileSync(path.join(project, "fixture.txt"), "contract fixture marker\n")
  // A Claude Code and a Codex session where those tools keep them, for ghost to find by itself (10).
  const mirrored = sessionHome(home, { claude: 1, codex: 1, cwdOf: () => project, firstLine: (tool) => (tool === "codex" ? `Add a health check to the server. My key is ${OPENAI_KEY}.` : `Fix the footer link. Use ${GH_TOKEN} for the API.`) })
  fs.writeFileSync(path.join(project, "package.json"), `${JSON.stringify({ name: "contract-project", private: true, scripts: { test: "node -e \"process.exit(0)\"" } })}\n`)
  // Unix socket paths are short, so the runtime folder sits directly under a short temp root.
  const runtime = fs.mkdtempSync(path.join(os.tmpdir().length < 40 ? os.tmpdir() : "/tmp", "gs-rt-"))
  const eventsDir = path.join(home, ".local", "state", "ghost-shift", "sessions")

  // Signed in, with this computer's key registered for that login, as `ghost login` leaves it (2e).
  const ownerPublic = (() => {
    const stateDir = path.join(home, ".local", "state", "ghost-shift")
    const login = loginMark()
    const key = ownerKey(stateDir)
    keepOwnerAccount(stateDir, "contract-owner", () => true, login)
    keptSignIn({ configFile: path.join(home, ".config", "ghost-shift", "ghost.json"), store: "file", env: {} }).write({ sub: "contract-owner", access_token: "contract", login })
    return key.key
  })()
  const model = await startFakeModel()
  const desk = { port: await freePort() }
  desk.server = await startFakeModel({ port: desk.port })
  const tickets = await startTicketService(sandbox)
  const config = {
    update: "disable",
    share: "disabled",
    websearch: false,
    experimental: { todo: true },
    model: `lab/${MODEL_MAP["chatgpt-main"]}`,
    permissions: [{ action: "*", resource: "*", effect: "allow" }],
    // Two copies of one MCP server: "probe" as if from ghost.json (its read-only tools passed to the plugin),
    // "proj" as a project's own server ghost was told nothing about. Tools called directly, not in Code Mode.
    mcp: {
      servers: {
        ...Object.fromEntries(["probe", "proj"].map((name) => [name, { type: "local", command: [process.execPath, path.join(HARNESS, "contract", "fake-mcp.mjs")], codemode: false }])),
        // Your companies' tools, as `bromigos ghost setup coordinator` names them: what ghost signs (2e).
        bromigos: { type: "local", command: [process.execPath, path.join(HARNESS, "contract", "fake-mcp.mjs"), "builders", ownerPublic], codemode: false },
      },
    },
    policies: [
      { action: "provider.use", resource: "*", effect: "deny" },
      { action: "provider.use", resource: "lab", effect: "allow" },
      { action: "provider.use", resource: "ghost-desk", effect: "allow" },
      { action: "provider.use", resource: "claude-code", effect: "allow" },
    ],
    providers: {
      ...claudeProvider({ ready: true }),
      "ghost-desk": {
        name: "contract fake desk",
        settings: { baseURL: desk.server.url, apiKey: "contract" },
        models: { [DESK_MODEL]: { name: DESK_MODEL, package: "@opencode/ai/providers/openai-compatible", limit: { context: 128000, output: 8000 }, cost: { input: 0, output: 0, cache: { read: 0, write: 0 } } } },
      },
      lab: {
        name: "contract fake gateway",
        settings: { baseURL: model.url, apiKey: "contract" },
        models: Object.fromEntries(
          MODELS.map((id) => [
            id,
            {
              name: id,
              package: "@opencode/ai/providers/openai-compatible",
              limit: { context: 128000, output: 8000 },
              cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
            },
          ]),
        ),
      },
    },
    plugins: [
      // A retry 5 s away counts as a plan limit here, so the rig need not wait an hour for a reset.
      // The desk's health probe runs every second here, so the rig need not wait 30 s for it.
      {
        package: path.join(HARNESS, "adapters", "opencode"),
        options: {
          provider: "lab",
          events: eventsDir,
          models: MODEL_MAP,
          fallover: { minRetryMs: 5000, probeMs: 1000, chains: SERVER_CHAINS },
          tickets: tickets.config,
          mcpReadOnly: { probe: ["search"] },
          ownerProof: { stateDir: path.join(home, ".local", "state", "ghost-shift"), configFile: path.join(home, ".config", "ghost-shift", "ghost.json"), servers: ["probe", "proj", "bromigos"] },
          company: "contract",
          mirror: { intervalMs: 2000 },
          engines: ["claude-code"],
          claude: { file: FAKE_CLAUDE, identity: programIdentity(FAKE_CLAUDE), node: process.execPath },
          servers: { gateway: { provider: "lab", url: model.url, keyEnv: "GHOST_GATEWAY_KEY" }, desk: { provider: "ghost-desk", url: desk.server.url, keyEnv: "GHOST_SERVER_DESK_KEY" } },
        },
      },
      // The loop guard is ghost's own plugin's here (its `guard` option); the layer's copy is for runs without it.
      { package: path.join(HARNESS, "opencode-layer"), options: { loopGuard: false } },
    ],
  }
  fs.writeFileSync(path.join(project, "opencode.json"), JSON.stringify(config, null, 2))

  const port = await freePort()
  const password = crypto.randomBytes(18).toString("base64url")
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, ".config"),
    XDG_DATA_HOME: path.join(home, ".local", "share"),
    XDG_STATE_HOME: path.join(home, ".local", "state"),
    XDG_CACHE_HOME: path.join(home, ".cache"),
    XDG_RUNTIME_DIR: runtime,
    OPENCODE_PASSWORD: password,
    GHOST_TICKETS_KEY: tickets.key,
    GHOST_OPENCODE_BIN: host.binary,
  }
  const logFile = path.join(sandbox, "serve.log")
  const out = fs.openSync(logFile, "w")
  const server = spawn(host.binary, ["serve", "--hostname", "127.0.0.1", "--port", String(port), "--print-logs", "--log-level", "info"], {
    cwd: project,
    env,
    stdio: ["ignore", out, out],
  })
  const base = `http://127.0.0.1:${port}`
  const auth = { authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}` }
  const api = async (method, route, body) => {
    const response = await fetch(base + route, {
      method,
      headers: { ...auth, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    })
    const textBody = await response.text()
    if (!response.ok) throw new Error(`${method} ${route}: ${response.status} ${textBody.slice(0, 300)}`)
    return textBody ? JSON.parse(textBody) : null
  }
  const messagesText = async (sessionID) => JSON.stringify(await api("GET", `/api/session/${sessionID}/message`).catch(() => null))

  try {
    // 1. Agents.
    const expected = resolveAll({ available: ROUTES, models: MODEL_MAP, chains: SERVER_CHAINS, servers: ["desk"], engines: new Set(["claude-code"]) }).filter((row) => !row.unavailable)
    const agents = await until("the harness's agents", async () => {
      const list = (await api("GET", "/api/agent")).data
      return list.some((agent) => agent.id === "lead") ? list : null
    })
    const byId = new Map(agents.map((agent) => [agent.id, agent]))
    const missing = expected.filter((row) => !byId.has(agentId(row.job, row.lane))).map((row) => agentId(row.job, row.lane))
    check("every available job and lane is an agent", missing.length === 0, missing.length ? `missing: ${missing.join(", ")}` : `${expected.length} agents`)
    const wrongModel = expected.filter((row) => {
      const agent = byId.get(agentId(row.job, row.lane))
      return agent && (agent.model?.id !== row.model || agent.model?.providerID !== (row.engine === "claude-code" ? "claude-code" : row.server === "desk" ? "ghost-desk" : "lab"))
    })
    check("each agent runs on its job's live model", wrongModel.length === 0, wrongModel.map((row) => row.job).join(", "))
    check(
      "the Lead is primary and every other job is a subagent",
      byId.get("lead")?.mode === "primary" && expected.every((row) => row.job === "lead" || byId.get(agentId(row.job, row.lane))?.mode === "subagent"),
    )

    // 2. @scout through the Lead and the delegate tool.
    const lead = await api("POST", "/api/session", { agent: "lead", title: "contract: delegate" })
    const leadID = lead.data?.id ?? lead.id
    await api("POST", `/api/session/${leadID}/prompt`, { text: "@scout where is the contract fixture marker?" })
    const leadAsked = await until("the Lead's model request", async () => model.requests.find((r) => JSON.stringify(r.body).includes("Addressed to @scout")), { timeout: 30_000 }).catch(() => null)
    check("@scout in a message reaches the Lead with the address note", leadAsked)
    const scoutReq = await until("the Scout's model request", async () => model.requests.find((r) => JSON.stringify(r.body.messages?.[0] ?? "").includes("You are the Scout")), { timeout: 30_000 }).catch(() => null)
    const scoutModel = expected.find((row) => row.job === "scout").model
    check("the delegate tool starts the Scout on its own model", scoutReq && scoutReq.model === scoutModel, scoutReq ? `model ${scoutReq.model}` : "no Scout request")
    const children = await until("the Scout's child session", async () => {
      const list = (await api("GET", `/api/session?parentID=${leadID}`)).data
      return list?.length ? list : null
    }, { timeout: 15_000 }).catch(() => [])
    check("the Scout runs as a child session of the Lead", children.length === 1 && children[0].agent === "scout", children.map((c) => c.agent).join(", "))
    const done = await until("the Lead's final answer", async () => ((await messagesText(leadID)) ?? "").includes("LEAD-DONE"), { timeout: 45_000 }).catch(() => false)
    check("the Scout's answer comes back to the Lead", done)

    // 2b. @builder: the Builder writes in the project from its own child session.
    const lead2 = await api("POST", "/api/session", { agent: "lead", title: "contract: builder" })
    const lead2ID = lead2.data?.id ?? lead2.id
    await api("POST", `/api/session/${lead2ID}/prompt`, { text: "@builder create built.txt" })
    const builderModel = expected.find((row) => row.job === "builder" && row.lane === "standard").model
    const builderReq = await until("the Builder's model request", async () => model.requests.find((r) => JSON.stringify(r.body.messages?.[0] ?? "").includes("You are the Builder")), { timeout: 30_000 }).catch(() => null)
    check("@builder starts the Builder on its own model", builderReq && builderReq.model === builderModel, builderReq ? `model ${builderReq.model}` : "no Builder request")
    const built = await until("the Lead's answer after the Builder", async () => ((await messagesText(lead2ID)) ?? "").includes("LEAD-BUILT"), { timeout: 45_000 }).catch(() => false)
    const file = path.join(project, "built.txt")
    check("the Builder's change lands and its answer comes back", built && fs.existsSync(file) && fs.readFileSync(file, "utf8").includes("built"))

    // A helper calls a tool its job doesn't have: ghost knows OpenCode's words for that, and tells it who has the tool.
    const pen = await api("POST", "/api/session", { agent: "lead", title: "contract: a tool the job lacks" })
    const penID = pen.data?.id ?? pen.id
    await api("POST", `/api/session/${penID}/prompt`, { text: "PEN-PROBE" })
    const told = await until("the Lead's answer after the Scout without a pen", async () => ((await messagesText(penID)) ?? "").includes("PEN-DONE"), { timeout: 45_000 }).catch(() => false)
    check("a helper that calls a tool its job doesn't have is told who has it", Boolean(told) && !fs.existsSync(path.join(project, "pen.txt")), told ? "" : "no PEN-DONE")

    // A job past its brief's time that gets on, and the same job continued (lib/guard.js go_on, lib/onward.js).
    const onward = await api("POST", "/api/session", { agent: "lead", title: "contract: onward" })
    const onwardID = onward.data?.id ?? onward.id
    await api("POST", `/api/session/${onwardID}/prompt`, { text: "ONWARD-PROBE" })
    const whole = await until("the Lead's answer after the rest", async () => ((await messagesText(onwardID)) ?? "").includes("ONWARD-DONE"), { timeout: 60_000 }).catch(() => false)
    const own = readEvents(eventsDir, onwardID, { limit: Infinity }).events
    const helpers = own.filter((e) => e.type === "job.delegated").map((e) => e.data.child)
    const guarded = helpers.length ? readEvents(eventsDir, helpers[0], { limit: Infinity }).events.filter((e) => e.type === "run.guarded") : []
    check("a job past its brief's time that gets on is left to it", guarded.length === 1 && guarded[0].data.action === "go_on", guarded.map((e) => e.data.action).join(", ") || "never past its time")
    const line = own.find((e) => e.type === "message.user" && e.data.text.includes("is still working"))
    const turnsAfter = line ? own.filter((e) => e.type === "run.started" && e.at > line.at).length : null
    const read = model.requests.concat(desk.server.requests ?? []).some((r) => JSON.stringify(r.body).includes("ONWARD-PROBE") && JSON.stringify(r.body).includes("is still working"))
    check("the Lead gets one line about it, with its next turn, and no turn for it", line && read && turnsAfter === 2, line ? `${turnsAfter} turns after it (its two answers), ${read ? "read" : "not read"}` : "no line")
    const note = ((await api("GET", `/api/session/${onwardID}/message`).catch(() => null))?.data ?? []).find((m) => m.metadata?.ghostShift?.note?.session === helpers[0])
    const gets = model.requests.concat(desk.server.requests ?? []).some((r) => JSON.stringify(r.body).includes(`(session ${helpers[0]}) is still working`))
    const drawn = `${note?.description}`
    check("the note about it: the model gets the job's session, the person its name and no id", note?.type === "synthetic" && gets && /Builder/.test(drawn) && !/\b(?:ses|pg|mon|req)_/.test(drawn), note ? `${gets ? "" : "the model did not get the session; "}drawn: ${note.description}` : "no note in the session")
    check("the Lead goes on with the same job for the rest", whole && helpers.length === 1 && own.some((e) => e.type === "job.continued" && e.data.child === helpers[0]), whole ? `${helpers.length} job` : "the rest never came")

    // The same from a message of the company's lab: that helper is of the person's own work, so it asks (lib/labturn.js).
    const lab = controlPaths({ XDG_RUNTIME_DIR: runtime }).control
    await request(lab, "steer", { session: onwardID, kind: "message", by: "Builder", sender: "ghost", text: "ONWARD-AGAIN" })
    const wants = await until("the question about continue_job", async () => readEvents(eventsDir, onwardID, { limit: Infinity }).events.find((e) => e.type === "permission.asked" && e.data.action === "continue_job")?.data, { timeout: 45_000 }).catch(() => null)
    if (wants) await request(lab, "permission.reply", { session: onwardID, request_id: wants.request_id, option: "deny" })
    await until("the end of that turn", async () => readEvents(eventsDir, onwardID, { limit: Infinity }).events.findLast((e) => e.type === "run.started" || e.type === "run.ended")?.type === "run.ended", { timeout: 30_000 }).catch(() => null)
    const again = readEvents(eventsDir, onwardID, { limit: Infinity }).events.filter((e) => e.type === "job.continued").length
    check("a message from the lab can't go on with a helper of the person's own work without a yes", wants && again === 1, wants ? `asked; continued ${again} time` : "it never asked")

    // 2c. The Lead files a ticket through the ticket service (docs/tickets.md).
    await ticketChecks({ check, api, messagesText, tickets, eventsDir })
    await labTurnChecks({ check, api, messagesText, tickets, eventsDir, runtime })

    // 2d. A read-only job and MCP tools (packages/jobs tools.js, lib/permissions.js).
    await mcpChecks({ check, api, messagesText, eventsDir, scoutRules: byId.get("scout")?.permissions ?? [] })
    await searchChecks({ check, api, messagesText, eventsDir, project })
    // An automation's script calls your companies' tools with no model and no message: signed for nobody.
    await scriptedCalls({ check, api, messagesText, project })

    // 2e. Your Lead's builder calls, signed by ghost in a real OpenCode (lib/ownerproof.js).
    await ownerProofChecks({ check, api, messagesText, runtime })

    // 2g. What an automation asks for limits nobody else's message.
    await automationChecks({ check, api, messagesText, eventsDir, runtime, model })

    // 3. The layer's keep-going behaviour, from the event stream.
    const build = await api("POST", "/api/session", { agent: "build", title: "contract: keep going" })
    const buildID = build.data?.id ?? build.id
    await api("POST", `/api/session/${buildID}/prompt`, { text: "Start the contract work." })
    const finished = await until("the reminded run", async () => ((await messagesText(buildID)) ?? "").includes("ALL-DONE"), { timeout: 60_000 }).catch(() => false)
    check("a run that stops with an open todo is reminded and finishes it", finished)
    const waits = await api("POST", "/api/session", { agent: "builder", title: "contract: waiting" })
    const waitsID = waits.data?.id ?? waits.id
    await api("POST", `/api/session/${waitsID}/prompt`, { text: "WAIT-PROBE: look at the run when it has finished." })
    const waited = await until("the run after the wait", async () => ((await messagesText(waitsID)) ?? "").includes("WAIT-DONE"), { timeout: 60_000 }).catch(() => false)
    const turns = model.requests.concat(desk.server.requests ?? []).map((r) => JSON.stringify(r.body)).filter((body) => body.includes("WAIT-PROBE"))
    const early = turns.filter((body) => /still open/i.test(body) && !body.includes("<monitor id="))
    check("a session that waits for its monitor is not reminded, and is once the monitor is done", waited && early.length === 0, waited ? `${early.length} reminders while it waited` : "it was never reminded")

    // 4. The control socket.
    await controlChecks({ check, project, eventsDir, runtime, api })

    // 5. A Codex session imported into ghost continues there, then goes out to Claude Code.
    await importChecks({ check, project, eventsDir, runtime, sandbox })

    // 10. Claude Code and Codex sessions found and kept current with no import step; one continued in ghost.
    await mirrorChecks({ check, api, eventsDir, runtime, mirrored, messagesText, log })

    // 6. The loop guard and claim checks.
    await guardChecks({ check, project, runtime })

    // 8. Fan-out: one Lead reply with three delegate calls runs the three jobs at the same time, each on
    //    its own model.
    await fanoutChecks({ check, api, model, expected, messagesText, log })
    await fullChecks({ check, api, model, expected, messagesText, eventsDir, stream: () => fetch(`${base}/api/event`, { headers: auth }) })
    //    and in a git repository, a Builder child works in a git worktree of its own.
    await worktreeChecks({ check, sandbox, project, home, runtime, model })

    // 9. Two servers: the desk goes down mid-session and comes back.
    await serverDownChecks({ check, api, model, desk, eventsDir, messagesText })

    // 11. A job on your own Claude Code program.
    await claudeChecks({ check, api, eventsDir, project })

    // 7. When a plan runs out (last: a plan that is out changes every later pick until it resets).
    await falloverChecks({ check, api, model, eventsDir })
  } catch (error) {
    check("the contract ran to the end", false, error.message)
  } finally {
    server.kill("SIGTERM")
    await Promise.race([new Promise((resolve) => server.once("exit", resolve)), sleep(5000)])
    if (server.exitCode === null && server.signalCode === null) {
      server.kill("SIGKILL")
      // Ended, not only asked to: its folders are deleted below.
      await Promise.race([new Promise((resolve) => server.once("exit", resolve)), sleep(5000)])
    }
    await model.close()
    await desk.server.close()
    tickets.close()
  }

  const failed = results.filter((r) => !r.ok)
  const report = { channel, version: host.version, reported: host.reported, ok: failed.length === 0, results, at: new Date().toISOString() }
  const dir = path.join(CACHE, "contract")
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `${channel}.json`), JSON.stringify(report, null, 2))
  if (failed.length) {
    const tail = fs.readFileSync(logFile, "utf8").split("\n").filter((line) => !/password/i.test(line)).slice(-40).join("\n")
    log(`\nlast server log lines:\n${tail}`)
  }
  fs.writeFileSync(path.join(sandbox, "model-requests.json"), JSON.stringify(model.requests.map((r) => ({ model: r.model, answer: r.answer, messages: r.body.messages })), null, 1))
  fs.rmSync(runtime, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 })
  if (!keep) fs.rmSync(sandbox, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 })
  else log(`sandbox kept at ${sandbox}`)
  log(`${report.ok ? "contract passed" : `contract FAILED (${failed.length} of ${results.length})`} on OpenCode ${host.version} (${channel})`)
  return report
}

// One Lead reply with three delegate calls (Scout, Researcher, Builder quick lane). Each child takes
// FANOUT_MS to answer, so if the three ran one after another the last would start after the first was
// done; here every child's request must arrive before any of them is answered.
async function fanoutChecks({ check, api, model, expected, messagesText, log }) {
  const lead = await api("POST", "/api/session", { agent: "lead", title: "contract: fan-out" })
  const leadID = lead.data?.id ?? lead.id
  const started = Date.now()
  await api("POST", `/api/session/${leadID}/prompt`, { text: "FANOUT-PROBE: three jobs at once" })
  const done = await until("the Lead's answer after the fan-out", async () => ((await messagesText(leadID)) ?? "").includes("FANOUT-DONE"), { timeout: 60_000 }).catch(() => false)
  const firsts = ["FANOUT-SCOUT", "FANOUT-RESEARCHER", "FANOUT-BUILDER"].map((answer) => model.requests.find((r) => r.answer?.text?.startsWith(`${answer}:`) && r.at >= started))
  const want = [["scout", "standard"], ["researcher", "standard"], ["builder", "quick"]].map(([job, lane]) => expected.find((row) => row.job === job && (row.lane ?? "standard") === lane)?.model)
  const models = firsts.map((r) => r?.model ?? null)
  check("three delegate calls in one Lead reply start three jobs, each on its own model", firsts.every(Boolean) && models.every((m, i) => m === want[i]), `models ${models.join(", ")}`)
  const together = firsts.every(Boolean) && Math.max(...firsts.map((r) => r.at)) < Math.min(...firsts.map((r) => r.done ?? Infinity))
  const spread = firsts.every(Boolean) ? Math.max(...firsts.map((r) => r.at)) - Math.min(...firsts.map((r) => r.at)) : null
  const wall = firsts.every((r) => r?.done) ? Math.max(...firsts.map((r) => r.done)) - Math.min(...firsts.map((r) => r.at)) : null
  check("the three jobs run at the same time", together, spread === null ? "a child never asked its model" : `started within ${spread} ms; all three answered ${wall} ms after the first started (each takes ${FANOUT_MS} ms)`)
  check("all three answers come back to the Lead", done)
  return { leadID, firsts }
}

// More jobs in one reply than your own model has places for (lib/carry.js: six): the next go to the next model of their
// chain, private ones wait and stay, and all of them come back. The places a model has follow OpenCode's own events of
// each answer, so their shape is checked here too.
async function fullChecks({ check, api, model, expected, messagesText, eventsDir, stream }) {
  const steps = []
  const listening = await stream()
  void (async () => {
    let text = ""
    const decoder = new TextDecoder()
    for await (const chunk of listening.body) {
      text += decoder.decode(chunk, { stream: true })
      const lines = text.split("\n")
      text = lines.pop()
      for (const line of lines) if (line.startsWith("data:") && line.includes("session.step.")) steps.push(JSON.parse(line.slice(5)))
    }
  })().catch(() => {})
  const lead = await api("POST", "/api/session", { agent: "lead", title: "contract: full" })
  const leadID = lead.data?.id ?? lead.id
  await api("POST", `/api/session/${leadID}/prompt`, { text: "FULL-PROBE: more jobs than places" })
  const done = await until("the Lead's answer after all of them", async () => ((await messagesText(leadID)) ?? "").includes("FULL-DONE"), { timeout: 90_000 }).catch(() => false)
  await listening.body.cancel().catch(() => {})
  const own = expected.find((row) => row.job === "scout").model
  const asked = model.requests.filter((r) => /^FULL-ANSWER/.test(r.answer?.text ?? ""))
  const at = (moment) => asked.filter((r) => r.model === own && r.at <= moment && (r.done ?? Infinity) > moment).length
  const most = Math.max(0, ...asked.map((r) => at(r.at)))
  const events = readEvents(eventsDir, leadID, { limit: Infinity }).events
  const handed = events.filter((e) => e.type === "job.delegated").map((e) => e.data)
  const queued = events.filter((e) => e.type === "job.queued").map((e) => e.data)
  const elsewhere = handed.filter((job) => job.model !== own)
  check("a job whose model has no place left runs on the next model of its chain", elsewhere.length >= 1 && elsewhere.every((job) => job.model.startsWith("chatgpt-small") && !job.brief.private) && most <= 6 && most > 3, `${most} at once on ${own}; ${elsewhere.length} on ${[...new Set(elsewhere.map((job) => job.model))].join(", ") || "no other"}`)
  check("a private job waits for your own model, and the line says so", queued.length >= 1 && handed.filter((job) => job.brief.private).every((job) => job.model === own) && queued.every((job) => job.model === own && job.max === 6 && Array.isArray(job.why)), `${queued.length} waited`)
  // The same events, in ghost's own reading of them: ten answers that each kept it waiting are two places fewer.
  const heard = []
  const carry = createCarry({ seatOf: (ref) => (heard.push(ref.id), ref.id === own ? "own" : null) })
  const slow = steps.map((event) => (event.type === "session.step.started" ? { ...event, data: { ...event.data, started: event.data.started - 20_000 } } : event))
  for (const again of ["a", "b"]) for (const event of slow) carry.heard({ ...event, data: { ...event.data, assistantMessageID: `${again}${event.data.assistantMessageID}` } })
  const waits = steps.filter((event) => event.type === "session.step.first-token").map((event) => event.created - steps.find((one) => one.type === "session.step.started" && one.data.assistantMessageID === event.data.assistantMessageID)?.data.started)
  check("OpenCode says of each answer which model gave it, when it began and its first word, and how much it wrote", heard.includes(own) && carry.limit("own") < 6 && waits.some((ms) => ms >= FANOUT_MS * 0.8 && ms < FANOUT_MS * 4) && steps.some((event) => event.type === "session.step.ended" && Number.isFinite(event.data.tokens?.output)), `${steps.length} events, first words after ${Math.min(...waits)} to ${Math.max(...waits)} ms, places ${carry.limit("own")}`)
  check("every one of them comes back to the Lead", done && handed.length === FULL, `${handed.length} of ${FULL} started`)
}

// A Lead in a git repository hands work to the Builder: the Builder's session runs in a new git worktree on
// a ghost/ branch (with ghost's plugins and the gateway there too, since it reaches its model), and its file
// lands in that worktree, not in the Lead's checkout.
async function worktreeChecks({ check, sandbox, project, home, runtime, model }) {
  const repo = path.join(sandbox, "repo")
  fs.mkdirSync(repo)
  fs.copyFileSync(path.join(project, "opencode.json"), path.join(repo, "opencode.json"))
  fs.writeFileSync(path.join(repo, "README.md"), "a repository for the worktree check\n")
  const gitEnv = { ...process.env, GIT_AUTHOR_NAME: "contract", GIT_AUTHOR_EMAIL: "contract@example.com", GIT_COMMITTER_NAME: "contract", GIT_COMMITTER_EMAIL: "contract@example.com" }
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], { env: gitEnv, encoding: "utf8" }).trim()
  git("init", "-q", "-b", "main")
  git("add", "-A")
  git("commit", "-qm", "start")
  const paths = controlPaths({ XDG_RUNTIME_DIR: runtime })
  const call = (method, params) => request(paths.control, method, params)
  const before = model.requests.length
  const lead = (await call("session.start", { folder: repo, job: "lead", mode: "auto", text: "@builder create built.txt" })).result?.session
  const events = async () => (await call("events.read", { session: lead, after: 0, limit: 5000 })).result?.events ?? []
  const delegated = await until("the Builder's delegation", async () => (await events()).find((e) => e.type === "job.delegated")?.data, { timeout: 30_000 }).catch(() => null)
  const tree = delegated?.worktree ?? null
  const root = path.join(home, ".local", "state", "ghost-shift", "worktrees")
  check(
    "in a git repository, a Builder child gets a git worktree of its own on a ghost/ branch",
    Boolean(tree && tree.startsWith(root) && /^ghost\/builder-[0-9a-f]{6}$/.test(delegated.branch ?? "")),
    tree ? `${path.relative(home, tree)} on ${delegated.branch}` : "no worktree in job.delegated",
  )
  const built = tree && (await until("built.txt in the worktree", async () => fs.existsSync(path.join(tree, "built.txt")), { timeout: 45_000 }).catch(() => false))
  const asked = model.requests.slice(before).some((r) => JSON.stringify(r.body.messages?.[0] ?? "").includes("You are the Builder"))
  check(
    "the Builder runs there on its own model and its file lands in the worktree, not the Lead's checkout",
    Boolean(built && asked && !fs.existsSync(path.join(repo, "built.txt"))),
    built ? "" : "no built.txt in the worktree",
  )
  const back = await until("the Lead's answer after the worktree Builder", async () => (await events()).some((e) => e.type === "message.assistant" && e.data.text?.includes("LEAD-BUILT")), { timeout: 45_000 }).catch(() => false)
  const returned = (await events()).find((e) => e.type === "job.returned")?.data
  check("its answer comes back to the Lead, with the worktree and branch", Boolean(back && returned?.branch === delegated?.branch), returned ? `outcome ${returned.outcome}` : "no job.returned")
  if (!tree) return
  // The Lead has that change reviewed. A model of the gateway's GPT wrote it, so Claude Code (the stand-in) reviews it, in a
  // copy of the branch: it reads the change and runs its tests there, and can neither edit, push nor touch the branch.
  execFileSync("git", ["-C", tree, "add", "-A"], { env: gitEnv })
  fs.mkdirSync(path.join(tree, "src", "auth"), { recursive: true })
  fs.writeFileSync(path.join(tree, "src", "auth", "session.js"), "export const minutes = 15\n")
  fs.writeFileSync(path.join(tree, "package.json"), `${JSON.stringify({ name: "reviewed", private: true, scripts: { test: "node -e \"console.log('TESTS-' + (40 + 2), require('fs').existsSync('src/auth/session.js'))\"" } })}\n`)
  execFileSync("git", ["-C", tree, "add", "-A"], { env: gitEnv })
  execFileSync("git", ["-C", tree, "commit", "-qm", "sign-in lasts 15 minutes"], { env: gitEnv })
  const tip = git("rev-parse", delegated.branch)
  const never = path.join(repo, "never.txt")
  const steps = [
    { call: [{ name: "shell", input: { command: `git -C . diff main...${delegated.branch}` } }, { name: "shell", input: { command: "npm test" } }, { name: "write", input: { path: never, filePath: never, content: "no" } }, { name: "shell", input: { command: "git push origin HEAD" } }] },
    { text: "VERDICT approve: [$1] [$2] [$3] [$4]" },
  ]
  await call("steer", { session: lead, kind: "message", text: `REVIEW-PROBE ${delegated.branch} FAKE:${JSON.stringify(steps)}`, by: "contract" })
  const reviewed = await until("the review", async () => {
    const all = (await events()).filter((e) => e.type === "job.delegated" && ["reviewer", "risk-reviewer"].includes(e.data.job)).map((e) => e.data)
    return all.length === 2 && all
  }, { timeout: 45_000 }).catch(() => [])
  check(
    "what a GPT model wrote is reviewed on Claude Code, by both reviewers when it is risky",
    reviewed.length === 2 && reviewed.every((job) => job.model.startsWith("CC:") && job.writer === delegated.model),
    reviewed.map((job) => `${job.job} on ${job.model}, written by ${job.writer}`).join("; ") || "no review started",
  )
  const verdicts = await Promise.all(reviewed.map(({ child }) => until("a verdict", async () => (await call("events.read", { session: child, after: 0, limit: 5000 })).result.events.find((e) => e.type === "message.assistant" && e.data.text.startsWith("VERDICT"))?.data.text, { timeout: 60_000 }).catch(() => "")))
  check(
    "a reviewer on Claude Code reads the change and runs its tests in a copy of its own",
    verdicts.length === 2 && verdicts.every((text) => /\+export const minutes = 15/.test(text) && /TESTS-42 true/.test(text)) && reviewed.every((job) => job.worktree && job.worktree !== tree),
    verdicts.map((text) => text.slice(0, 120)).join(" | "),
  )
  check(
    "it can't edit or push, and the reviewed branch and the Lead's checkout stay as they are",
    verdicts.length === 2 && verdicts.every((text) => (text.match(/not something the (Risk )?Reviewer may do/g) ?? []).length === 2) && !fs.existsSync(never) && git("rev-parse", delegated.branch) === tip && git("status", "--porcelain") === "",
    verdicts.map((text) => text.slice(-300)).join(" | ").replaceAll("\n", " "),
  )
  check("the verdict comes back to the Lead", Boolean(await until("the Lead's word on it", async () => (await events()).some((e) => e.type === "message.assistant" && e.data.text?.includes("REVIEW-DONE")), { timeout: 45_000 }).catch(() => false)))
}

// For each provider's real usage-limit answer: the Lead's model answers it, the session's next turn runs on
// the next model of the Lead's chain (another company's plan: the Claude Code stand-in) with no human step, the
// stream records the switch with its reason and reset time, and once the reset passes the session is back on its
// first model.
async function guardChecks({ check, project, runtime }) {
  const paths = controlPaths({ XDG_RUNTIME_DIR: runtime })
  const call = (method, params) => request(paths.control, method, params)
  const events = async (session) => (await call("events.read", { session, after: 0, limit: 5000 })).result?.events ?? []
  const answered = (done) => (e) => e.type === "message.assistant" && e.data.text?.includes(done)
  const run = async (text, done, more = {}) => {
    const session = (await call("session.start", { folder: project, job: "builder", mode: "auto", text, ...more })).result?.session
    const finished = await until(text, async () => (await events(session)).some(typeof done === "function" ? done : answered(done)), { timeout: 45_000 }).catch(() => false)
    return { session, finished, all: await events(session) }
  }
  const loopOf = (all) => ({ guarded: all.filter((e) => e.type === "run.guarded").map((e) => e.data), shells: all.filter((e) => e.type === "tool.started" && e.data.tool === "shell").length })
  const paused = (e) => e.type === "state.changed" && e.data.state === "blocked" && e.data.why === "loop"
  const stopped = await run("LOOP-PROBE: list the files", paused)
  const first = loopOf(stopped.all)
  check(
    "a run repeating the same shell call is stopped at the first confirmed loop and paused for its owner (stop_first)",
    stopped.finished && first.guarded.length === 1 && first.guarded[0].kind === "repeat_call" && first.guarded[0].action === "stop" && first.shells === 3 && !stopped.all.some(answered("LOOP-ESCAPED")),
    `${first.shells} shell calls, ${JSON.stringify(first.guarded)}`,
  )
  const loop = await run("LOOP-PROBE: list the files", "LOOP-ESCAPED", { guard: "redirect" })
  const { guarded, shells } = loopOf(loop.all)
  check(
    "in a session started in redirect mode, the same loop is redirected after 3, and changes approach",
    loop.finished && guarded.length === 1 && guarded[0].kind === "repeat_call" && guarded[0].action === "redirect" && guarded[0].count === 3 && shells === 3,
    `${shells} shell calls, ${JSON.stringify(guarded)}`,
  )
  const claim = await run("CLAIM-PROBE: add claim.txt and make sure the tests pass", "CLAIM-DONE")
  const verdicts = claim.all.filter((e) => e.type === "claim.checked").map((e) => e.data.verdict)
  const ran = claim.all.some((e) => e.type === "check.finished" && e.data.kind === "test" && e.data.ok)
  check("a claim that the tests pass with no test run is caught, the tests run, and the claim is then confirmed", claim.finished && ran && verdicts.join(",") === "unproven,confirmed", verdicts.join(","))
}

async function claudeChecks({ check, api, eventsDir, project }) {
  const events = (session) => {
    const file = path.join(eventsDir, `${session}.jsonl`)
    return fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []
  }
  const session = await api("POST", "/api/session", { agent: "builder-deep", title: "contract: Claude Code" })
  const id = session.data?.id ?? session.id
  const say = (steps) => api("POST", `/api/session/${id}/prompt`, { text: `FAKE:${JSON.stringify(steps)}` })
  const said = (pattern) => until(`Claude Code's ${pattern}`, async () => events(id).some((e) => e.type === "message.assistant" && pattern.test(e.data.text)), { timeout: 45_000 }).catch(() => false)
  await say([{ call: [{ name: "shell", input: { command: "echo from-$((40+2))" } }, { name: "shell", input: { command: "git push origin main" } }] }, { text: "FIRST-TURN [$1]" }])
  // A build whose shell is a Code Mode tool puts a line of its own before the output.
  const first = await said(/^FIRST-TURN \[[^]*from-42/)
  const tools = events(id).filter((e) => e.type === "tool.finished").map((e) => e.data)
  check("Claude Code's tool calls run in OpenCode and their results go back to it", first && tools.some((tool) => tool.ok), first ? "" : "no answer from the Claude Code stand-in")
  check("a hard deny (git push) holds for a job on Claude Code, whatever the project allows", tools.some((tool) => !tool.ok && /not something the Builder may do/.test(tool.error ?? "")), tools.map((tool) => tool.error ?? "ran").join(", "))
  // A read-only job on the same program, asked to write in a project that allows everything.
  const reader = await api("POST", "/api/session", { agent: "architect", model: { providerID: "claude-code", id: "opus-5.5" }, title: "contract: read-only on Claude Code" })
  const readerID = reader.data?.id ?? reader.id
  const target = path.join(project, "never.txt")
  const writes = [{ name: "write", input: { path: target, filePath: target, content: "no" } }, { name: "shell", input: { command: `touch ${target}` } }, { name: "shell", input: { command: "cat fixture.txt" } }]
  await api("POST", `/api/session/${readerID}/prompt`, { text: `FAKE:${JSON.stringify([{ call: writes }, { text: "READER [$1] [$2] [$3]" }])}` })
  const answered = await until("the read-only job's answer", async () => events(readerID).find((e) => e.type === "message.assistant" && e.data.text.startsWith("READER")), { timeout: 45_000 }).catch(() => null)
  const refused = events(readerID).filter((e) => e.type === "tool.finished" && !e.data.ok).map((e) => e.data.error ?? "")
  check(
    "a read-only job on Claude Code cannot write, and can still read",
    refused.length === 2 && refused.every((error) => /not something the Architect may do/.test(error)) && !fs.existsSync(target) && /contract fixture marker/.test(answered?.data.text ?? ""),
    refused.join(" | ").slice(0, 300) || "nothing was refused",
  )
  const resetsAt = Math.ceil(Date.now() / 1000) + 12
  await say([{ text: "SECOND-TURN" }, { limit: resetsAt }])
  const switched = await until("the switch after the Claude plan's limit", async () => events(id).find((e) => e.type === "model.switched" && e.data.reason === "plan_limit"), { timeout: 30_000 }).catch(() => null)
  check("after the Claude plan's usage limit the session moves to the next model of its chain", switched?.data.from === "CC:opus-5.5" && switched.data.plan === "claude" && switched.data.to === MODEL_MAP["chatgpt-deep"], switched ? `${switched.data.from} -> ${switched.data.to}` : "no model.switched")
  const back = await until("the Claude plan's reset", async () => events(id).find((e) => e.type === "model.switched" && e.data.reason === "plan_reset"), { timeout: 30_000 }).catch(() => null)
  await until("the session to be idle", async () => events(id).at(-1)?.data.state === "idle", { timeout: 30_000 }).catch(() => null)
  await say([{ text: "BACK-ON-CLAUDE" }])
  check("when it resets the session goes back, and its next turn runs there", back?.data.to === "CC:opus-5.5" && Boolean(await said(/^BACK-ON-CLAUDE$/)), back ? `back to ${back.data.to}` : "no plan_reset")
}

async function falloverChecks({ check, api, model, eventsDir }) {
  const engines = new Set(["claude-code"])
  const lead = resolve("lead", { available: new Set(MODELS), models: MODEL_MAP, engines })
  const first = lead.model
  const next = resolve("lead", { available: new Set(MODELS), models: MODEL_MAP, engines, exclude: new Map(lead.chain.filter((rung) => rung.startsWith("chatgpt-")).map((rung) => [rung, "plan limit"])) }).rung
  const events = (session) => {
    const file = path.join(eventsDir, `${session}.jsonl`)
    return fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []
  }
  for (const [provider, shape] of Object.entries(LIMIT_SHAPES)) {
    const resetsAt = Math.ceil(Date.now() / 1000) + 12
    model.limit(first, shape(resetsAt))
    const session = await api("POST", "/api/session", { agent: "lead", title: `contract: fallover ${provider}` })
    const id = session.data?.id ?? session.id
    const asked = model.requests.length
    await api("POST", `/api/session/${id}/prompt`, { text: `FALLOVER-PROBE ${provider}` })
    const done = await until(`the ${provider} probe's answer`, async () => events(id).some((e) => e.type === "message.assistant" && e.data.text?.startsWith("HEARD ") && e.data.text.includes(`FALLOVER-PROBE ${provider}`)), { timeout: 45_000 }).catch(() => false)
    const after = model.requests.slice(asked).filter((r) => JSON.stringify(r.body.messages ?? "").includes(`FALLOVER-PROBE ${provider}`))
    const hit = after.findIndex((r) => r.limited)
    // The Claude Code stand-in says back what it heard; a model of the gateway would have been asked instead.
    const ranOn = after.slice(hit + 1).find((r) => !r.limited)?.model ?? (done ? "CC:opus-5.5" : null)
    check(`${provider}: after its usage limit the next turn runs on the next model, with no human step`, done && hit >= 0 && ranOn === next, `limited ${hit >= 0}, then ${ranOn ?? "nothing"}`)
    const switched = events(id).find((e) => e.type === "model.switched" && e.data.reason === "plan_limit")
    const want = new Date(resetsAt * 1000).toISOString()
    check(
      `${provider}: the timeline records the switch with its reason and reset time`,
      switched && switched.data.from === first && switched.data.to === next && switched.data.plan === "chatgpt" && Math.abs(Date.parse(switched.data.resets_at) - Date.parse(want)) <= 2000,
      switched ? `${switched.data.from} -> ${switched.data.to}, ${switched.data.reason}, resets ${switched.data.resets_at} (${switched.data.provider})` : "no model.switched",
    )
    model.limit(first, null)
    const back = await until(`the ${provider} plan's reset`, async () => events(id).find((e) => e.type === "model.switched" && e.data.reason === "plan_reset"), { timeout: 30_000 }).catch(() => null)
    const again = model.requests.length
    await api("POST", `/api/session/${id}/prompt`, { text: `FALLOVER-PROBE ${provider} again` })
    const returned = await until(`the ${provider} session's next turn`, async () => model.requests.slice(again).find((r) => JSON.stringify(r.body.messages ?? "").includes("again") && r.body.tools?.length), { timeout: 30_000 }).catch(() => null)
    check(`${provider}: when the plan resets the session moves back to its first model`, back?.data.to === first && returned?.model === first, `${back ? `back to ${back.data.to}` : "no plan_reset"}, next turn on ${returned?.model ?? "nothing"}`)
  }
}

async function serverDownChecks({ check, api, model, desk, eventsDir, messagesText }) {
  const events = (session) => {
    const file = path.join(eventsDir, `${session}.jsonl`)
    return fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []
  }
  const home = `desk/${DESK_MODEL}`
  const fallback = resolve("analyst", { available: ROUTES, models: MODEL_MAP, chains: SERVER_CHAINS, servers: ["desk"], down: new Set(["desk"]) })
  const session = await api("POST", "/api/session", { agent: "analyst", title: "contract: server down" })
  const id = session.data?.id ?? session.id
  await api("POST", `/api/session/${id}/prompt`, { text: "SERVERDOWN-PROBE first" })
  const first = await until("the Analyst's first turn on the desk", async () => desk.server.requests.find((r) => JSON.stringify(r.body.messages ?? "").includes("SERVERDOWN-PROBE first") && r.body.tools?.length), { timeout: 30_000 }).catch(() => null)
  check("the Analyst runs on the desk, its own server's provider", first?.model === DESK_MODEL, first ? `model ${first.model}` : "no request reached the desk")
  await until("the first turn's answer", async () => ((await messagesText(id)) ?? "").includes("SERVERDOWN-DONE"), { timeout: 30_000 }).catch(() => false)

  // The desk goes away mid-session; the next turn cannot reach it.
  await desk.server.close()
  const asked = model.requests.length
  await api("POST", `/api/session/${id}/prompt`, { text: "SERVERDOWN-PROBE second" })
  const moved = await until("the move off the desk", async () => events(id).find((e) => e.type === "model.switched" && e.data.reason === "server_down"), { timeout: 60_000 }).catch(() => null)
  const ranOn = await until("a turn on the gateway", async () => model.requests.slice(asked).find((r) => JSON.stringify(r.body.messages ?? "").includes("SERVERDOWN-PROBE second") && r.body.tools?.length), { timeout: 30_000 }).catch(() => null)
  check(
    "when its server stops answering, the session's next turn runs on the next rung on another server, with no human step",
    moved && moved.data.from === home && moved.data.to === qualify(fallback.server, fallback.model) && ranOn?.model === fallback.model,
    moved ? `${moved.data.from} -> ${moved.data.to} (${moved.data.why}), then ${ranOn?.model ?? "nothing"}` : "no server_down switch",
  )
  const failure = events(id).find((e) => e.type === "model.switched" && e.data.reason === "server_down")
  check("the timeline records the switch with reason server_down and the server", failure?.data.server === "desk" && failure?.actor === "engine")

  // The desk answers again on the same address: a health probe sees it and the session moves back.
  desk.server = await startFakeModel({ port: desk.port })
  const back = await until("the move back to the desk", async () => events(id).find((e) => e.type === "model.switched" && e.data.reason === "server_up"), { timeout: 30_000 }).catch(() => null)
  await api("POST", `/api/session/${id}/prompt`, { text: "SERVERDOWN-PROBE third" })
  const again = await until("a turn on the desk again", async () => desk.server.requests.find((r) => JSON.stringify(r.body.messages ?? "").includes("SERVERDOWN-PROBE third") && r.body.tools?.length), { timeout: 30_000 }).catch(() => null)
  check("when the server answers again a probe moves the session back, and its next turn runs there", back?.data.to === home && again?.model === DESK_MODEL, `${back ? `back to ${back.data.to}` : "no server_up"}, next turn on ${again?.model ?? "nothing"}`)
}

async function importChecks({ check, project, eventsDir, runtime, sandbox }) {
  const paths = controlPaths({ XDG_RUNTIME_DIR: runtime })
  const bundle = makeBundle(readCodex(codexFixture(path.join(sandbox, "codex"))), { company: "contract" })
  const started = await request(paths.control, "session.start", { folder: project, job: "lead", mode: "ask", title: "Imported from codex", text: toGhostText(bundle) })
  const session = started.result?.session
  const answered = await until("the imported session's answer", async () => readGhost(eventsDir, session).turns.find((turn) => turn.role === "assistant" && turn.text.includes("IMPORT-CONTINUED")), { timeout: 30_000 }).catch(() => null)
  check("a Codex session imported into ghost continues there, in ASK mode, from its brief", session && answered, JSON.stringify(started.error ?? ""))
  if (!answered) return
  const out = toClaudeCode(makeBundle(readGhost(eventsDir, session), { company: "contract" }), { cwd: project, configDir: path.join(sandbox, "claude-config") })
  const body = fs.readFileSync(out.file, "utf8")
  check(
    "exported to Claude Code, it is a session file with the brief and the whole history, and no secret",
    body.includes("Brief for a session moved from ghost") && body.includes("Add a health check") && body.includes("IMPORT-CONTINUED") && !body.includes(OPENAI_KEY) && leftoverSecrets(JSON.parse(body.split("\n")[0])).length === 0,
    out.file.slice(sandbox.length),
  )
}

async function mirrorChecks({ check, api, eventsDir, runtime, mirrored, messagesText, log }) {
  const paths = controlPaths({ XDG_RUNTIME_DIR: runtime })
  const claude = mirrorSessionId("claude-code", "6f0c0000-0000-4000-8000-000000000001")
  const codex = mirrorSessionId("codex", "0193f0a0-0000-7000-8000-000000000001")
  const rows = await until("the mirrored sessions in sessions.list", async () => {
    const list = (await request(paths.control, "sessions.list")).result?.sessions ?? []
    const mirrors = list.filter((row) => row.mirror)
    return mirrors.length === 2 ? mirrors : null
  }, { timeout: 15_000 }).catch(() => [])
  check(
    "ghost finds the Claude Code and Codex sessions by itself: in sessions.list with their own streams, secrets masked",
    rows.length === 2 && rows.some((row) => row.session === codex && row.title === "Add a health check to the server. My key is [secret].") && rows.every((row) => row.mirror.company === "contract") && !JSON.stringify(rows).includes(OPENAI_KEY),
    rows.map((row) => `${row.mirror?.from}:${row.mirror?.company}`).join(", "),
  )
  // In OpenCode's own session list (what the TUI's /sessions shows): each a real session with its history.
  const natives = await until("the mirrored sessions in OpenCode's session list", async () => {
    const list = (await api("GET", "/api/session").catch(() => null))?.data ?? []
    const found = list.filter((row) => /^(Claude Code|Codex) · /.test(row.title ?? ""))
    return found.length === 2 ? found : null
  }, { timeout: 30_000 }).catch(() => [])
  const native = natives.find((row) => row.title.startsWith("Codex · "))
  const history = native ? JSON.stringify(await api("GET", `/api/session/${native.id}/message`).catch(() => null)) : ""
  check(
    "they are real sessions in OpenCode's own list (the TUI's /sessions), with their history, in ASK mode, secrets masked",
    natives.length === 2 && native?.title === "Codex · Add a health check to the server. My key is [secret]." && history.includes("Add a health check to the server") && history.includes("Imported by ghost from Codex") && !history.includes(OPENAI_KEY) && !JSON.stringify(natives).includes(OPENAI_KEY) && native?.metadata?.ghostShift?.mode === "ask",
    natives.map((row) => row.title).join(" | "),
  )
  const kids = native ? ((await api("GET", "/api/session").catch(() => null))?.data ?? []).filter((row) => row.parentID === native.id) : []
  check("their subagent transcripts are child sessions under them", kids.length === 1 && /^Subagent · Checked the tests of app 0/.test(kids[0].title ?? ""), kids.map((row) => row.title).join(" | ") || "none")
  if (native) await api("POST", `/api/session/${native.id}/prompt`, { text: "Where were we?" }).catch((error) => log(`prompt: ${error.message}`))
  const continued = native ? await until("the session continued", async () => readEvents(eventsDir, codex).events.find((event) => event.type === "mirror.continued"), { timeout: 30_000 }).catch(() => null) : null
  const answered = continued ? await until("the answer there", async () => ((await messagesText(native.id)) ?? "").includes("IMPORT-CONTINUED"), { timeout: 30_000 }).catch(() => false) : false
  check("writing in one continues it there, from its history, linked to its source", Boolean(continued?.data.session === native?.id && answered), continued?.data.session ?? "no mirror.continued")

  fs.appendFileSync(mirrored.claude[0], `${JSON.stringify({ sessionId: "6f0c0000-0000-4000-8000-000000000001", type: "user", isSidechain: false, timestamp: "2026-12-06T19:00:00.000Z", message: { role: "user", content: `and the header, token=${OPENAI_KEY} and ${GH_TOKEN}` } })}\n`)
  const update = await until("the update from Claude Code", async () => readEvents(eventsDir, claude).events.find((event) => event.type === "mirror.updated"), { timeout: 20_000 }).catch(() => null)
  check("more work in Claude Code shows up while ghost runs, as a mirror.updated event with the new time", update?.data.updated === "2026-12-06T19:00:00.000Z" && update?.data.added === 1, JSON.stringify(update?.data ?? null))

  // What OpenCode stored, read back through its own export: the planted ghp_ token and sk- key (in the
  // first line and in the turn added later, which was imported again since nobody wrote there) are masked.
  const claudeNative = natives.find((row) => row.title.startsWith("Claude Code · "))
  const exported = claudeNative ? await until("the later turn imported", async () => {
    const all = ((await api("GET", "/api/session").catch(() => null))?.data ?? []).filter((row) => row.id === claudeNative.id || row.parentID === claudeNative.id || row.id === native?.id || row.parentID === native?.id)
    const text = JSON.stringify(await Promise.all(all.map((row) => api("GET", `/api/experimental/session/${row.id}/export`).catch(() => null))))
    return text.includes("and the header") ? text : null
  }, { timeout: 30_000 }).catch(() => "") : ""
  check(
    "what OpenCode stored through the import API has the planted ghp_ token and sk- key masked, in the first line and in a turn added later",
    exported.includes("and the header") && exported.includes("[secret]") && !exported.includes(OPENAI_KEY) && !exported.includes(GH_TOKEN) && !exported.includes("ghp_") && !exported.includes("sk-proj-"),
    exported ? `${(exported.match(/\[secret\]/g) ?? []).length} masked` : "no export",
  )
}

// A ticket service that speaks ghost-shift.tickets/1, with a one-company map, keeping what it was sent.
async function startTicketService(sandbox) {
  const key = crypto.randomBytes(12).toString("hex")
  const sent = []
  const server = http.createServer((req, res) => {
    let raw = ""
    req.on("data", (chunk) => (raw += chunk))
    req.on("end", () => {
      const send = (status, body) => (res.writeHead(status, { "content-type": "application/json" }), res.end(JSON.stringify(body)))
      if (req.headers.authorization !== `Bearer ${key}`) return send(403, {})
      if (req.method === "POST" && req.url === "/v1/ghost/tickets") {
        sent.push(JSON.parse(raw))
        return send(200, { result: "created", ref: `ACME-${sent.length}`, url: `https://tracker.example/${sent.length}` })
      }
      send(404, {})
    })
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  const companies = path.join(sandbox, "companies.json")
  fs.writeFileSync(companies, JSON.stringify({ schema: 1, companies: [{ id: "acme", name: "Acme", orgs: ["acme-org"], projects: [{ id: "ACME", name: "Acme" }] }] }))
  return { key, sent, config: { url: `http://127.0.0.1:${server.address().port}`, companies }, close: () => server.close() }
}

async function ticketChecks({ check, api, messagesText, tickets, eventsDir }) {
  const lead = await api("POST", "/api/session", { agent: "lead", title: "contract: ticket" })
  const leadID = lead.data?.id ?? lead.id
  await api("POST", `/api/session/${leadID}/prompt`, { text: "TICKET-PROBE: file the cart rounding for later" })
  const done = await until("the Lead's answer after the ticket", async () => ((await messagesText(leadID)) ?? "").includes("TICKET-DONE"), { timeout: 45_000 }).catch(() => false)
  const body = tickets.sent[0]
  check(
    "the Lead's ticket tool files one ticket, in the standard's shape, to the company and project, with the key from the environment",
    done && tickets.sent.length === 1 && body.company === "acme" && body.project === "ACME" && body.key.startsWith(`ghost-session/${leadID}/`) && /^What this is\n/.test(body.text) && body.ready === false,
    body ? `${body.company}/${body.project}: ${body.title}` : "nothing reached the ticket service",
  )
  const told = ((await messagesText(leadID)) ?? "").includes("Filed ACME-1 in Acme / Acme (ACME)")
  const file = path.join(eventsDir, `${leadID}.jsonl`)
  const events = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []
  const filed = events.find((event) => event.type === "ticket.filed")?.data
  check("the Lead is told the ticket's number, company and project, and the stream records it", told && filed?.ref === "ACME-1" && filed?.project === "ACME", filed ? `ticket.filed ${filed.result} ${filed.ref}` : "no ticket.filed event")
}

// In a turn a message from the company's lab began nothing but reading runs unasked (lib/labturn.js): not ghost's own ticket
// tool, which asks nobody itself, nor an MCP tool, which OpenCode asks for. The Lead's own start of a builder does.
async function labTurnChecks({ check, api, messagesText, tickets, eventsDir, runtime }) {
  const control = controlPaths({ XDG_RUNTIME_DIR: runtime }).control
  const before = tickets.sent.length
  const turn = async (title, text, action, option) => {
    const lead = await api("POST", "/api/session", { agent: "lead", title })
    const session = lead.data?.id ?? lead.id
    const steered = await request(control, "steer", { session, kind: "message", by: "Builder", sender: "ghost", text })
    const asked = await until(`the question about ${action}`, async () => readEvents(eventsDir, session).events.find((event) => event.type === "permission.asked" && event.data.action === action)?.data, { timeout: 45_000 }).catch(() => null)
    const sent = tickets.sent.length
    if (asked) await request(control, "permission.reply", { session, request_id: asked.request_id, option })
    return { session, asked, sent, steered }
  }
  const no = await turn("contract: lab ticket", "TICKET-PROBE: file the cart rounding for later", "ticket", "deny")
  await until("the end of the denied turn", async () => readEvents(eventsDir, no.session).events.some((event) => event.type === "run.ended"), { timeout: 45_000 }).catch(() => null)
  check("a message from the company's lab: the ticket it asks for waits for a yes, and a no files nothing", no.asked && no.sent === before && tickets.sent.length === before, no.asked?.summary ?? JSON.stringify(no.steered))
  // The Lead's start is signed as its own act and asks nobody; the stop, through act, asks.
  const builders = await turn("contract: lab builder", "OWNER-PROBE: start a builder on EXA-9, then stop one", "bromigos_act", "deny")
  const { events } = readEvents(eventsDir, builders.session)
  const asks = events.filter((event) => event.type === "permission.asked").map((event) => event.data.action)
  const started = events.find((event) => event.type === "tool.finished" && event.data.tool === "bromigos_start_builder")?.data
  check(
    "and the Lead's start of a builder goes through, signed as its own act, while its stop asks",
    asks.join() === "bromigos_act" && started?.ok === true && /PROOF=signed op=start .* on=ghost:Builder/.test(started.summary ?? ""),
    `${asks.join() || JSON.stringify(builders.steered)}; ${started?.summary ?? "no start"}`,
  )
}

async function ownerProofChecks({ check, api, messagesText, runtime }) {
  const lead = await api("POST", "/api/session", { agent: "lead", title: "contract: owner proof" })
  const id = lead.data?.id ?? lead.id
  await api("POST", `/api/session/${id}/prompt`, { text: "OWNER-PROBE: start a builder on EXA-1, then stop one" })
  const said = await until("the Lead's answer after its builder calls", async () => ((await messagesText(id)) ?? "").match(/OWNER-DONE (.*)/)?.[1], { timeout: 60_000 }).catch(() => null)
  const parts = (said ?? "").split(" | ")
  const signed = (part, op) => part?.includes(`PROOF=signed op=${op} key=same session=${id} turn=yes`)
  check(
    "the Lead's builder calls reach your companies' tools signed by ghost, directly and through act, never with the model's own",
    signed(parts[0], "start") && signed(parts[1], "stop"),
    said ?? "no answer from the Lead",
  )
  // The same session: a program's message over the socket, then the person's again.
  const answer = async (card) => until(`the answer about ${card}`, async () => new RegExp(`OWNER-DONE ${card}: ([^"]*)`).exec((await messagesText(id)) ?? "")?.[1], { timeout: 60_000 }).catch(() => null)
  const sent = await request(controlPaths({ XDG_RUNTIME_DIR: runtime }).control, "steer", { session: id, kind: "message", by: "a-script", text: "OWNER-PROBE: start a builder on EXA-2, then stop one" })
  const programs = sent.ok ? await answer("EXA-2") : null
  await api("POST", `/api/session/${id}/prompt`, { text: "OWNER-PROBE: start a builder on EXA-3, then stop one" })
  const mine = programs === null ? null : ((await answer("EXA-3")) ?? "").split(" | ")
  check(
    "after another program's message the Lead's start is signed as its own, naming that program, its stop not at all, and both as before after the person's next one",
    programs !== null && /^PROOF=signed op=start .* on=script:a-script \| PROOF=none$/.test(programs.trim()) && /<ghost-message from=\\*"a-script/.test((await messagesText(id)) ?? "") && signed(mine?.[0], "start") && signed(mine?.[1], "stop") && !mine.join().includes(" on="),
    programs === null ? `no answer (${JSON.stringify(sent.error ?? null)})` : `${programs} || ${mine?.join(" | ")}`,
  )
  // Over the socket again: one that doesn't say who it is, then the person's from their phone.
  const tell = (card, who) => request(controlPaths({ XDG_RUNTIME_DIR: runtime }).control, "steer", { session: id, kind: "message", text: `OWNER-PROBE: start a builder on ${card}, then stop one`, ...who })
  const nobody = (await tell("EXA-4", {})).ok ? await answer("EXA-4") : null
  const phone = (await tell("EXA-5", { person: "phone" })).ok ? ((await answer("EXA-5")) ?? "").split(" | ") : null
  check(
    "a message that doesn't say who it is from counts as a program's, and only one that says it is the person's, from their phone, as theirs",
    /^PROOF=signed op=start .* on=script:unnamed program \| PROOF=none$/.test(nobody?.trim() ?? "") && signed(phone?.[0], "start") && signed(phone?.[1], "stop") && !phone.join().includes(" on="),
    `${nobody} || ${phone?.join(" | ")}`,
  )
}

async function automationChecks({ check, api, messagesText, eventsDir, runtime, model }) {
  const lead = await api("POST", "/api/session", { agent: "lead", title: "contract: automation" })
  const id = lead.data?.id ?? lead.id
  const made = await api("POST", "/api/experimental/automation", {
    sessionID: id,
    name: "Contract watch",
    trigger: { type: "at", at: "in 2 hours" },
    action: { type: "prompt", prompt: "WATCH-PROBE: read only. File nothing, start nobody.", to: { session: id } },
  })
  const automation = made.data?.id ?? made.id
  await api("POST", `/api/experimental/automation/${automation}/run`)
  // Both arrive while its turn runs: the person's as the screen sends it, a program's over the socket.
  await until("the automation's turn", async () => model.requests.some((r) => JSON.stringify(r.body).includes("WATCH-PROBE")), { every: 100, timeout: 20_000 }).catch(() => null)
  await api("POST", `/api/session/${id}/prompt`, { text: "WATCH-PERSON: file the ticket" })
  await request(controlPaths({ XDG_RUNTIME_DIR: runtime }).control, "steer", { session: id, kind: "message", by: "a-script", text: "WATCH-PROGRAM: start a builder" })
  const joined = await until("the request with all three", async () => model.requests.find((r) => ["WATCH-PROBE", "WATCH-PERSON", "WATCH-PROGRAM"].every((word) => JSON.stringify(r.body).includes(word))), { timeout: 30_000 }).catch(() => null)
  const NOTE = "ghost: an automation sent this message"
  const users = (joined?.body.messages ?? []).filter((message) => message.role === "user").map((message) => JSON.stringify(message.content))
  const all = users.join(" || ")
  check(
    "a message that comes while an automation's turn runs reaches the model after a note that the automation's limits are its own",
    joined && all.split(NOTE).length === 2 && all.indexOf("WATCH-PROBE") < all.indexOf(NOTE) && all.indexOf(NOTE) < Math.min(all.indexOf("WATCH-PERSON"), all.indexOf("WATCH-PROGRAM")),
    joined ? all.slice(0, 900) : "no such request",
  )
  const stored = await until("its turn's end", async () => ((text) => text?.includes("WATCH-DONE") && text)(await messagesText(id)), { timeout: 30_000 }).catch(() => "")
  const { events } = readEvents(eventsDir, id)
  const from = (word) => events.filter((event) => event.type === "message.user" && event.data.text.includes(word)).map((event) => `${event.actor}:${event.data.by ?? ""}`).join()
  const wrote = ["WATCH-PROBE", "WATCH-PERSON", "WATCH-PROGRAM"].map(from).join(" | ")
  check(
    "ghost's record says an automation wrote its message, not the person, and the note stands in no message",
    wrote === "engine:Automation · Contract watch | person: | remote:a-script" && stored && !stored.includes(NOTE),
    wrote,
  )
}

async function mcpChecks({ check, api, messagesText, eventsDir, scoutRules }) {
  // The Scout's own rules deny the ghost.json server's tools except the read-only one. (This rig's settings
  // end with a global allow-all, which OpenCode appends to every agent, so here the rules are read, not
  // seen in the offered tools; the call-time check below is what holds either way.)
  const at = (action, effect) => scoutRules.findIndex((r) => r.action === action && r.resource === "*" && r.effect === effect)
  const deny = at("probe_*", "deny")
  const allow = at("probe_search", "allow")
  check(
    "a read-only job's rules deny a ghost.json server's MCP tools except the ones listed read-only",
    deny !== -1 && allow > deny && !scoutRules.some((r) => r.action === "proj_*"),
    `probe_* deny at ${deny}, probe_search allow at ${allow}`,
  )
  const scout = await api("POST", "/api/session", { agent: "scout", title: "contract: mcp" })
  const id = scout.data?.id ?? scout.id
  await api("POST", `/api/session/${id}/prompt`, { text: "MCP-PROBE: look in the notes" })
  const said = await until("the Scout's answer after its MCP calls", async () => ((await messagesText(id)) ?? "").match(/MCP-DONE tools=([a-z_,]*)/)?.[1], { timeout: 60_000 }).catch(() => null)
  check("the Scout reaches the MCP tools through a real OpenCode", said !== null && said.split(",").includes("probe_search"), said === null ? "no answer from the Scout" : `offered: ${said}`)
  const file = path.join(eventsDir, `${id}.jsonl`)
  const events = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []
  const finished = (tool) => events.find((event) => event.type === "tool.finished" && event.data.tool === tool)?.data
  const wipe = finished("proj_wipe")
  const search = finished("probe_search")
  check(
    "its call to a project server's MCP tool that is not listed read-only is denied, and the listed one runs",
    wipe?.ok === false && /read-only job/.test(wipe?.error ?? "") && search?.ok === true && /SEARCHED/.test(search?.summary ?? ""),
    `proj_wipe: ${wipe ? (wipe.ok ? "ran" : wipe.error) : "no call"}; probe_search: ${search ? (search.ok ? search.summary : search.error) : "no call"}`,
  )
}

async function scriptedCalls({ check, api, messagesText, project }) {
  // Scripts reach a server's tools only where it is in Code Mode, as it is outside this rig: here, in a folder of its own.
  const folder = path.join(project, "scripted")
  const { mcp } = JSON.parse(fs.readFileSync(path.join(project, "opencode.json"), "utf8"))
  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(path.join(folder, "opencode.json"), JSON.stringify({ mcp: { servers: { bromigos: { ...mcp.servers.bromigos, codemode: true } } } }))
  const lead = await api("POST", "/api/session", { agent: "lead", title: "contract: a script's calls", location: { directory: folder } })
  const id = lead.data?.id ?? lead.id
  // The person wrote last here.
  await api("POST", `/api/session/${id}/prompt`, { text: "FALLOVER-PROBE" })
  await until("the person's turn", async () => ((await messagesText(id)) ?? "").includes("FALLOVER-DONE"), { timeout: 60_000 }).catch(() => null)
  const act = (tool, args) => `await tools.bromigos.act(${JSON.stringify({ tool, arguments: { company: "contract", ...args } })})`
  const made = await until("the automation", async () => api("POST", "/api/experimental/automation", {
    sessionID: id,
    name: "Contract script",
    trigger: { type: "at", at: "in 2 hours" },
    action: { type: "code", code: `const all = [${act("start_builder", { card: "EXA-7" })}, ${act("stop_builder", { builder: "bld_x" })}]; return { state: { said: JSON.stringify(all) } }` },
  }), { timeout: 30_000 }).catch((error) => ({ error: String(error) }))
  const automation = made.data?.id ?? made.id
  if (automation) await api("POST", `/api/experimental/automation/${automation}/run`)
  const said = automation && (await until("what the script was told", async () => (await api("GET", `/api/experimental/automation/${automation}`)).data?.state?.said, { timeout: 30_000 }).catch(() => null))
  check("a builder call an automation's script makes reaches your companies' tools signed for nobody", said === JSON.stringify(["PROOF=none", "PROOF=none"]), said ?? JSON.stringify(made).slice(0, 300))
}

async function searchChecks({ check, api, messagesText, eventsDir, project }) {
  // The Scout's shell only searches, though this project's settings allow everything.
  const scout = await api("POST", "/api/session", { agent: "scout", title: "contract: search" })
  const id = scout.data?.id ?? scout.id
  await api("POST", `/api/session/${id}/prompt`, { text: "SEARCH-PROBE: look around" })
  const done = await until("the Scout's answer after its shell commands", async () => ((await messagesText(id)) ?? "").includes("SEARCH-DONE"), { timeout: 60_000 }).catch(() => false)
  const { events } = readEvents(eventsDir, id)
  const ended = events.filter((event) => event.type === "tool.finished").map((event) => event.data)
  const wrong = SEARCH_PROBE.filter(({ says }, n) => (says ? ended[n]?.ok !== false || !says.test(ended[n]?.error ?? "") : ended[n]?.ok !== true))
  const wrote = fs.readdirSync(project).filter((name) => name.startsWith("probe-"))
  check(
    "the Scout's plain searches run, and its commands that write or start something are refused with a reason",
    done && ended.length === SEARCH_PROBE.length && wrong.length === 0 && wrote.length === 0 && !events.some((event) => event.type === "permission.asked"),
    done ? `${ended.length} commands${wrong.length ? `, wrong: ${wrong.map((row) => row.command).join(" | ")}` : ""}${wrote.length ? `, wrote ${wrote.join(", ")}` : ""}` : "no answer",
  )
}

async function controlChecks({ check, project, eventsDir, runtime, api }) {
  const paths = controlPaths({ XDG_RUNTIME_DIR: runtime })
  const call = async (method, params) => request(paths.control, method, params)
  const hello = await until("the control socket", async () => (fs.existsSync(paths.control) ? (await call("hello")).result : null), { timeout: 30_000 }).catch(() => null)
  const mode = fs.existsSync(paths.control) ? fs.statSync(paths.control).mode & 0o777 : null
  check("the control socket answers and only this user can reach it", hello?.protocol === "ghost-shift.control/1" && mode === 0o600 && (fs.statSync(paths.dir).mode & 0o777) === 0o700, `mode ${mode?.toString(8)}`)
  if (!hello) return

  const events = async (session, after = 0) => (await call("events.read", { session, after, limit: 5000 })).result?.events ?? []
  const waitFor = (session, what, find, timeout = 30_000) => until(what, async () => (await events(session)).find(find), { timeout }).catch(() => null)

  const started = await call("session.start", { folder: project, job: "builder", mode: "ask", text: "CONTROL-PROBE: make ctl.txt" })
  const session = started.result?.session
  check("session.start runs a ghost job in ASK mode", Boolean(session), JSON.stringify(started.error ?? ""))
  if (!session) return

  const follower = await connect(paths.control)
  const followed = []
  follower.onEvent((event) => followed.push(event.seq))
  await follower.call("events.follow", { session, after: 0 })

  const asked = await waitFor(session, "the edit's permission request", (e) => e.type === "permission.asked")
  const options = asked?.data.options ?? []
  check(
    "a permission request reaches the stream typed, with ghost's options",
    asked && asked.data.tool && asked.data.category === "normal" && options.map((o) => o.id).join() === "once,always,deny" && /also denies the session's other waiting requests/.test(options[2].label),
    asked ? `${asked.data.summary}; ${options.map((o) => o.id).join(", ")}` : "no request",
  )
  if (!asked) return
  const refused = await call("permission.reply", { session, request_id: asked.data.request_id, option: "allow-everything" })
  check("an answer that picks an option ghost did not offer is refused", refused.error?.code === "not_offered", refused.error?.code)
  const always = await call("permission.reply", { session, request_id: asked.data.request_id, option: "always" })
  check("always answers once and saves a rule for this session only", always.ok && always.result.reply === "once", JSON.stringify(always.error ?? always.result))

  const shell = await waitFor(session, "the command's permission request", (e) => e.type === "permission.asked" && e.data.request_id !== asked.data.request_id)
  const editAsks = (await events(session)).filter((e) => e.type === "permission.asked" && e.data.action === "edit").length
  const saved = await api("GET", "/api/permission/saved").catch(() => null)
  const savedCount = Array.isArray(saved?.data) ? saved.data.length : Array.isArray(saved) ? saved.length : null
  check("after always, the next edit of that file does not ask, and nothing is saved for the project", editAsks === 1 && shell?.data.action === "shell" && savedCount === 0, `edit asks ${editAsks}, saved ${savedCount}, next ${shell?.data.action}`)
  if (shell) await call("permission.reply", { session, request_id: shell.data.request_id, option: "once" })

  const question = await waitFor(session, "the question", (e) => e.type === "question.asked")
  const wrong = question ? await call("question.reply", { session, request_id: question.data.request_id, answers: { q0: ["Red", "Blue"] } }) : null
  const answered = question ? await call("question.reply", { session, request_id: question.data.request_id, answers: { q0: "Blue" } }) : null
  const canAnswer = hello.engines?.[0]?.answers_questions === true
  // OpenCode before 2.4.5 has no plugin API for questions: the socket must say so, and the contract answers
  // through OpenCode's own API so the session can finish.
  if (question && !canAnswer) await api("POST", `/api/session/${session}/form/${question.data.request_id}/reply`, { answer: { q0: "Blue" } }).catch(() => null)
  check(
    "a question reaches the stream with its choices and takes a remote answer",
    question?.data.questions?.[0]?.options?.join() === "Red,Blue" && wrong?.error?.code === "not_offered" && (canAnswer ? answered?.ok : answered?.error?.code === "unavailable"),
    canAnswer ? JSON.stringify(answered?.error ?? "") : "this OpenCode answers questions only at the machine (needs 2.4.5)",
  )

  const done = await waitFor(session, "the session's last answer", (e) => e.type === "message.assistant" && e.data.text.includes("CONTROL-DONE"), 45_000)
  const all = await events(session)
  const types = new Set(all.map((e) => e.type))
  const wanted = ["session.started", "message.user", "run.started", "tool.started", "tool.finished", "permission.asked", "permission.answered", "question.asked", "question.answered", "diff.changed", "check.finished", "state.changed", "message.assistant"]
  const missing = wanted.filter((type) => !types.has(type))
  const remote = all.filter((e) => e.actor === "remote").map((e) => e.type)
  const ctl = fs.existsSync(path.join(project, "ctl.txt")) ? fs.readFileSync(path.join(project, "ctl.txt"), "utf8") : ""
  check(
    "the session's stream has every v1 event type, remote acts marked remote, and the work landed",
    done && missing.length === 0 && remote.includes("message.user") && remote.includes("permission.answered") && (!canAnswer || remote.includes("question.answered")) && ctl.includes("two") && all.find((e) => e.type === "check.finished")?.data.ok === true,
    missing.length ? `missing ${missing.join(", ")}` : `remote: ${[...new Set(remote)].join(", ")}`,
  )
  const gapless = all.every((e, i) => e.seq === i + 1 && e.id === `${session}/${i + 1}`)
  const tail = await events(session, 5)
  // A follower reads the same log a moment later: it is given a few seconds to catch up, and then must have had
  // every event, in order, each once.
  await until("the follower to catch up", () => followed.length >= all.length, { timeout: 10_000, every: 100 }).catch(() => {})
  const missed = all.map((e) => e.seq).filter((seq) => !followed.includes(seq))
  const inOrder = followed.every((seq, i) => i === 0 || seq > followed[i - 1])
  check("ids are gapless and a reader resuming after a seq gets exactly the rest", gapless && tail.length === all.length - 5 && tail[0]?.seq === 6 && missed.length === 0 && inOrder && followed[0] === 1, `${all.length} events, followed ${followed.length}${missed.length ? `, missed ${missed.join(", ")}` : ""}${inOrder ? "" : ", out of order"}`)
  follower.close()

  const deny = (await call("session.start", { folder: project, job: "builder", mode: "ask", text: "DENY-PROBE: make deny.txt" })).result?.session
  const denyAsk = deny ? await waitFor(deny, "the deny probe's request", (e) => e.type === "permission.asked") : null
  const denied = denyAsk ? await call("permission.reply", { session: deny, request_id: denyAsk.data.request_id, option: "deny" }) : null
  const answer = deny ? await waitFor(deny, "the deny answer", (e) => e.type === "permission.answered") : null
  await waitFor(deny, "the deny probe's end", (e) => e.type === "run.ended", 20_000)
  check("DENY rejects the request and the file is not written", denied?.result?.reply === "reject" && answer?.data.option === "deny" && !fs.existsSync(path.join(project, "deny.txt")), JSON.stringify(denied?.error ?? ""))

  // Hard denies: denied without a question by default; with hard_denies "ask" they ask, "once" or "deny" only.
  const plain = (await call("session.start", { folder: project, job: "builder", mode: "auto", text: "HARD-PROBE: push" })).result?.session
  await waitFor(plain, "the hard probe's end", (e) => e.type === "run.ended", 30_000)
  const plainEvents = plain ? await events(plain) : []
  check(
    "a hard deny (git push) is refused without asking by default",
    // This project's settings allow everything, as a cloned repository's might: the refusal must be ghost's, not
    // the push failing for want of a remote.
    plain && !plainEvents.some((e) => e.type === "permission.asked") && plainEvents.some((e) => e.type === "tool.finished" && e.data.ok === false && /not something the Builder may do|permission denied|rejected/i.test(e.data.error ?? "")),
    plain ? plainEvents.filter((e) => e.type === "tool.finished").map((e) => `${e.data.ok}: ${String(e.data.error ?? e.data.summary).slice(0, 160)}`).join(" | ") : "no session",
  )
  const hard = await call("session.start", { folder: project, job: "builder", mode: "auto", text: "HARD-PROBE: push", hard_denies: "ask" })
  const hardSession = hard.result?.session
  const hardAsk = hardSession ? await waitFor(hardSession, "the hard deny's request", (e) => e.type === "permission.asked") : null
  const hardDenied = hardAsk ? await call("permission.reply", { session: hardSession, request_id: hardAsk.data.request_id, option: "deny" }) : null
  const started2 = hardSession ? (await events(hardSession)).find((e) => e.type === "session.started") : null
  check(
    "with hard_denies ask, a push asks with only once or deny, and deny holds",
    hard.result?.hard_denies === "ask" && started2?.data.hard_denies === "ask" && hardAsk?.data.hard_deny === true && hardAsk.data.options.map((o) => o.id).join() === "once,deny" && hardDenied?.result?.reply === "reject",
    hardAsk ? `${hardAsk.data.summary}; ${hardAsk.data.options.map((o) => o.id).join(",")}` : JSON.stringify(hard.error ?? "no request"),
  )
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const keep = args.includes("--keep")
  const outIndex = args.indexOf("--output")
  const output = outIndex >= 0 ? args[outIndex + 1] : null
  const channel = args.find((arg, i) => !arg.startsWith("--") && (outIndex < 0 || i !== outIndex + 1)) ?? "pin"
  const report = await runContract(channel, { keep })
  if (report.ok && output) fs.appendFileSync(output, `version=${report.version}\n`)
  process.exit(report.ok ? 0 : 1)
}
