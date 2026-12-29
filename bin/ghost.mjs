#!/usr/bin/env node
// ghost: a coding agent for your terminal. A coding session in the current folder, run by the unmodified
// OpenCode 2 program with the ghost jobs loaded, plus a doctor. Works with no account.
//
//   ghost [folder] [opencode flags]     start a session (installs the pinned OpenCode on first use)
//   ghost run "<message>"               send one message, print its answer, and wait for the jobs the Lead hands work to
//   ghost --sandbox [run "<message>" | serve]  the whole session in a box (Linux, bubblewrap): no home, no keys, no network
//               [--allow-host <name>]... [--max-requests <n>]   but your models and the web; its work comes back as
//               [--read <folder>]...     a branch; --read lets a folder in, read-only (docs/sandbox.md)
//   ghost serve [--port <n>]            no screen: a host that keeps running, holds the control socket, and
//                                       runs the sessions other programs start there (`ghost ctl session.start`)
//   ghost setup bromigos                set up a computer of yours with your Bromigos account and nothing else:
//                                       sign in, join your lab's network, get its models, see your sessions
//   ghost setup --gateway <url>         connect a gateway once: checks it, keeps the URL and key, shows the jobs
//               [--key-stdin | --no-key] [--ca <file>] [--store keyring|file]
//   ghost setup --server <name> --url <url>   keep one more model server of your own, such as another
//               [--key-stdin | --no-key] [--ca <file>]   computer's Ollama, under a name: "desk"
//   ghost setup --scan [--host <name>]...   find Ollama, LM Studio and vLLM on your own network (mDNS, this
//               [--no-mdns] [--json]         computer and the hosts you name) and keep the ones you name
//   ghost setup accounts                connect your own accounts, one at a time: ChatGPT, Copilot, an API key, Claude
//                                       Code, local models or a gateway; shows what is connected (docs/accounts.md)
//   ghost setup --claude [--lead]       let the jobs' CC: rungs (and, with --lead, the Lead) run on your own signed-in
//                                       Claude Code, on your Claude plan; --no-claude stops it (docs/claude-code.md)
//              [--account FOLDER]      one more Claude Code folder you signed in to: its plan takes over when the
//                                      one before runs out (CLAUDE_CONFIG_DIR=FOLDER claude, then /login there)
//   ghost doctor --models [--check] [--json]   every role's server and model, every job and lane with the
//                                       model it runs on; --check asks your servers and Claude Code what is up now
//   ghost evaluate [--company C] [--json] [--save]  how your company's ghosts and machines did over the last day and
//                                       week, from its session store: charts and a plain reading, no model asked
//   ghost config [--check]              print the OpenCode settings ghost runs with (--check: with what your
//                                       servers serve now). Without --check these read no key and ask nothing
//   ghost trust [folder] [--yes|--no|--forget|--list]   a repository's own settings (opencode.json, .opencode/) can
//                                       run programs as you, so ghost leaves them out until you say yes; shows them
//   ghost repositories [name]           the read-only copies of the repositories ghost.json names ("repositories"), which
//                                       ghost keeps current for its jobs: brings them up to date, says where they are
//   ghost --version                     ghost's version and the OpenCode version it pins
//   ghost banner                        the ghost and its wordmark, as large as the terminal fits
//   ghost host [pin|latest|dev]         install an OpenCode build and print its path
//   ghost ctl <method> [json params]    call the control socket, e.g. `ghost ctl sessions.list`,
//                                       `ghost ctl events.follow '{"session":"ses_...","after":0}'`
//   ghost pane --session <id> [--label "<name>"] -- <command>   run a command that shows a session of another process
//                                       (tmux attach), with that session in Herdr's list of agents (docs/herdr.md)
//   ghost import <file> --company <c>   a Claude Code, Codex, Copilot CLI, Gemini CLI or Cursor session file kept outside
//                                       their usual folders into ghost (or --to claude-code|codex); the ones there
//                                       ghost finds by itself and keeps current (/sessions, `ghost ctl sessions.list`)
//   ghost export <session> --company <c> --to claude-code|codex   a ghost session out, resumable there
//   ghost bundles --company <c>         the company's saved session bundles
//   ghost handoff <session> --company <c> [--out <file>]   hand a ghost session to the company's fleet: a
//                                       signed hand-off with a brief, for the company's lead; the session stops
//   ghost handoff key [--register]      this computer's hand-off key, for the company to pin; --register has
//                                       the companies you own take it (signed in, with a session store set)
//   ghost ticket "<title>" [...]        file a ticket in your company's tracker (with a ticket service set up)
//   ghost tickets setup|where           connect a ticket service and your company map; where this folder's go
//   ghost login [--store keyring|file]  sign in to your Bromigos account (a code you approve on any device);
//                                       kept until `ghost logout`. `ghost whoami` says who
//   ghost dossiers [words] [--company <c>]   your company's Dossiers (BRODEC's), pinned first
//   ghost dossier open <id|words>       one, as text;  ghost dossier write --title "…" [file|-]  a new one,
//                                       or `ghost dossier write <id|words> [file|-]` its next version
//   ghost sync [--json]                 send your ghost sessions to your company's session store now (BRODEC
//                                       shows them); with ghost.json "account" and a sign-in it does this by itself
//   ghost continue [<session>] [--company <c>] [--folder <dir>]   your sessions from another of your computers
//                                       (ghost's, Claude Code's and Codex's; sent up with ghost.json
//                                       "account.history" there), or one of them continued here, whole
//   ghost history [<session> ["<words>"]]   the same histories: list them, fetch one to disk, search it
//   ghost context [folder] [--json]     the instructions (AGENTS.md, CLAUDE.md, your own) and Agent Skills a
//                                       session there reads, from every tool, each skill checked
//   ghost skills [check|add|pack] ...   your skills: list and check them, add one (a folder or a zip) to
//                                       ~/.agents/skills, pack one as a zip for Claude or ChatGPT (docs/context.md)
//   ghost skills [lock|sync] ...        public skills pinned by commit and digest, licence-checked and scanned,
//                                       then installed from a lock file (docs/context.md)
//   ghost install <folder> [--force]    install an Agent Plugin (plugin.json, skills/, mcp.json) for every session:
//                                       its skills read, its MCP servers in ghost.json (docs/context.md)
//   ghost mcp add|remove|list|auth|logout   the MCP servers your jobs can use (see docs/mcp.md), e.g.
//                                       `ghost mcp add docs --url https://mcp.example.com/mcp`,
//                                       `ghost mcp add fs -- npx -y @modelcontextprotocol/server-filesystem .`
//   ghost mcp serve [--add | --remove]  ghost as an MCP server for Claude Code and Codex: their sessions and ghost's list,
//                                       ask and answer each other (docs/messages.md); --add puts it into both
//
// Gateway: `ghost setup` keeps its URL (and a private CA) in ghost.json and its key in the login keyring, or
// in a 0600 file where there is none. GHOST_GATEWAY_URL and GHOST_GATEWAY_KEY in the environment override
// them (LITELLM_BASE_URL is read when nothing is set up). The key is never in OpenCode's settings or its
// environment: ghost's plugin holds it and adds it to each request (packages/keys). Any OpenAI-compatible server
// works, Ollama's own included (http://localhost:11434/v1, any key).
//
// Servers: besides the gateway, ghost.json "servers" may name more OpenAI-compatible servers, such as each of
// your computers' Ollama: { "servers": { "desk": { "url": "http://desk:11434/v1", "key": "none" } } }.
// A role runs on one with "server/model" in "models" ({ "local-coder": "desk/qwen3-coder:30b" }); each is its
// own OpenCode provider, its key kept and held like the gateway's (GHOST_SERVER_DESK_KEY overrides it). A
// session whose server stops answering moves to the next rung of its chain on another server, and back when
// the server answers again (packages/servers, adapters/opencode/lib/fallover.js).
//
// Your models: $XDG_CONFIG_HOME/ghost-shift/ghost.json says which of your models plays each job role, and
// may set the plugin's other options: { "models": { "local": "qwen3:8b", "chatgpt-main": "gpt-6.2-sol" },
// "fallover": {...}, "guard": {...}, "delegation": { "maxChildren": 6, "overflow": true, "worktrees": true }, "tasks": { "claimMs": 600000 },
// "review": { "lightMaxLines": 150 }, "jobs": { "lead": { "shell": "full" } }, "monitor": { "timeoutMinutes": 30 } }.
// `ghost doctor --models` shows the roles and what each job runs on.
//
// Isolation: ghost keeps its own OpenCode settings and session database under $XDG_DATA_HOME/ghost-shift,
// so it never changes the settings of an OpenCode you already have. Every other folder of your config
// directory is linked into ghost's, so git, gh and other tools that read it work as usual. Each ghost
// gets its settings in a file of their own (settings/<digest>.json, named by what is in it), so starting a
// ghost with other settings never changes a ghost that is already running.
//
// Your other tools' sessions: while ghost runs (the TUI or `ghost serve`), the process holding the control
// socket watches Claude Code's and Codex's session folders (CLAUDE_CONFIG_DIR, CODEX_HOME honoured) and
// mirrors every session there: listed at once, kept current as more work happens in it, the newest imported
// into OpenCode's own session list with their history (adapters/opencode/lib/native.js) and continued there.
// Subagent transcripts go under their session. Each belongs to a company: ghost.json "companyFolders" ({ "~/work/acme": "acme" }),
// else GHOST_COMPANY, else ghost.json "company", else "personal" (packages/transfer/src/mirror.js).
//
// Control: while a session runs, ghost serves $XDG_RUNTIME_DIR/ghost-shift/control.sock (this user only):
// list sessions, read and follow their events, start, steer, answer permission requests and questions.
//
// Tickets (optional, off by default): with a ticket service set up (`ghost tickets setup`), the Lead has a
// `ticket` tool and `ghost ticket` files one. ghost.json keeps the service's URL and the path of your
// company map; its key is kept like the gateway's, never in ghost.json (GHOST_TICKETS_KEY overrides it).
// Which company and project: from the folder's git remote and the map, else asked once per folder.
//
// Your Claude plan (optional, off by default): with ghost.json "claude": true, the CC: rungs of the jobs' chains run
// on the `claude` program you installed and signed in to yourself, unmodified. ghost never sees its sign-in;
// only that sign-in is used (nothing from the environment or a settings file), and Opus 5.5 is the largest model it
// runs; `claude auth status` says whether it is signed in ({ "command": "claude", "lead": false } is the long form;
// packages/claude, docs/claude-code.md).
//
// Your context: OpenCode reads AGENTS.md and the .agents and .claude skill folders by itself; ghost adds, by
// absolute path in the settings it writes, your own instructions file (OpenCode's, Codex's, Claude Code's,
// Copilot's or Gemini CLI's), the name CLAUDE.md (looked for like AGENTS.md), and the skill folders of
// Copilot, Cursor, Gemini CLI, Windsurf and your own OpenCode (packages/context). ghost.json "context" turns
// parts off.
//
// MCP servers: ghost.json "mcp.servers" (OpenCode's own shape) is written into the OpenCode settings ghost runs
// with, so every session in every folder has them; a project's own opencode.json may add more, once you said yes to it (ghost trust). OpenCode's MCP
// client connects them, negotiates the protocol, and signs in to remote ones (`ghost mcp auth <name>`).
//
// Your account (optional, off by default): with ghost.json "account" ({ "store": "https://sessions.example.org" })
// and a sign-in (`ghost login`, or BROMIGOS_TOKEN), the process holding the control socket sends your ghost sessions' ids and
// state to your company's session store, where BRODEC shows them (packages/account). Nothing else leaves.
//
// System-wide install (bromigOS): when /usr/lib/ghost-shift/opencode/bin/opencode exists (or GHOST_OPENCODE
// names a binary), ghost runs that OpenCode instead of fetching one into the user's home.

import { spawn, spawnSync } from "node:child_process"
import readline from "node:readline/promises"
import crypto from "node:crypto"
import tls from "node:tls"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { connect, controlPaths } from "../packages/control/src/index.js"
import { handoffCommand, transfer } from "../packages/transfer/src/cli.js"
import { createDiscovery, foundLine } from "../packages/transfer/src/discover.js"
import { DEFAULT_SERVER, doctorModels, fit, formatDoctor, modelCost, modelLabel, NOT_CHAT, parseRung, qualify, readSpent, resolve, resolveAll, served, spentRungs, validateJobOverrides } from "../packages/jobs/src/index.js"
import { installHost } from "../contract/host.mjs"
import { hostArgs, serveHost } from "./serve.mjs"
import { defaultStore, listModels, modelInfo, promptHidden, readAll, resolveGateway, setup, trustCa } from "../packages/gateway/src/index.js"
import { readKey as readTicketsKey, ticketsConfig } from "../packages/tickets/src/service.js"
import { ticketCommand, ticketsCommand } from "../packages/tickets/src/cli.js"
import { opencodeMcp, readOnlyToolsOf, validateMcp } from "../packages/mcp/src/index.js"
import { mcpCommand } from "../packages/mcp/src/cli.js"
import { offerCommand, serveMcp } from "../packages/talk/src/index.js"
import { keyEnv, NAME as SERVER_NAME, openCodeProvider, pluginServers, providerId, resolveServers, serverNames, validateServers } from "../packages/servers/src/index.js"
import { scanCommand } from "../packages/servers/src/cli.js"
import { accountFolder, claudeBehindLead, claudeConfig, claudeStatus, plannedFolder, sandboxFolderWhy, trustedClaude, validateClaude, withLead } from "../packages/claude/src/index.js"
import { accountsCommand } from "../packages/providers/src/cli.js"
import { validateAccounts, withAccounts } from "../packages/providers/src/index.js"
import { openHost } from "../adapters/opencode/lib/private.js"
import { claudeSetup } from "../packages/claude/src/cli.js"
import { claudeProvider } from "../packages/claude/src/opencode.js"
import { accountConfig } from "../packages/account/src/index.js"
import { TYPED } from "../packages/account/src/said.js"
import { GUARD_MODES } from "../packages/guard/src/index.js"
import { followNote, paneHere, showInHerdr } from "../packages/herdr/src/index.js"
import { loginCommand, logoutCommand, syncCommand, whoamiCommand } from "../packages/account/src/cli.js"
import { accessToken, continueCommand, historyClient, historyCommand } from "../packages/account/src/index.js"
import { importContinued } from "../adapters/opencode/lib/continued.js"
import { computerCommand, openPage, OWN_ACCOUNTS, ownedBy, registerHandoffKey } from "../packages/account/src/computer.js"
import { handoffKey } from "../packages/transfer/src/handoff.js"
import { createImporter, transcript as importBody } from "../adapters/opencode/lib/native.js"
import { askRules, permissionRules } from "../adapters/opencode/lib/permissions.js"
import { agentId, getJob } from "../packages/jobs/src/index.js"
import { dossierCommand } from "../packages/account/src/dossiers-cli.js"
import { keptCompany, learnCompany, placeholderRules, refreshRules, rulesFile } from "../packages/account/src/rules.js"
import { companyHere, companyNamed, companyResolver } from "../packages/transfer/src/mirror.js"
import { contextFor } from "../packages/context/src/index.js"
import { contextCommand, skillsCommand } from "../packages/context/src/cli.js"
import { installCommand } from "../packages/plugins/src/install.js"
import { createCopies, readRepositories, repositoriesCommand } from "../packages/copies/src/index.js"
import { decide, answersFile, inspect, SKILL_FOLDERS, summary } from "../packages/trust/src/index.js"
import { ask as askTrust, save as saveTrust, trustCommand } from "../packages/trust/src/cli.js"
import { automaticMounts, runSandboxed, sandboxFlags, signInExposed } from "../packages/box/src/index.js"
import { checkBox, claudeProgram } from "../packages/box/src/claude.js"
import { accountKeys, accountRoutes } from "../packages/box/src/accounts.js"
import { activeSignIn, copilotEndpoint, isPlan, PLANS, planToken } from "../packages/box/src/plans.js"
import { runView, sharedView } from "./run-view.mjs"
import { holdOwnKeys, isKeyName, keptEnv, OFFER, offerKeys, PLACEHOLDER, withoutKeys } from "../packages/keys/src/index.js"
import { toolHere } from "../packages/session/src/sender.js"
import { evaluateCommand } from "../packages/company/src/evaluate-cli.js"
import { banner, opencodeTheme, painter, terminal, THEME_NAME } from "../packages/brand/src/index.js"
import { afterExit, readNote } from "../packages/brand/src/epilogue.js"
import { tuiSettings } from "../packages/brand/src/tui-settings.js"

const HARNESS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const home = os.homedir()
const dataHome = process.env.XDG_DATA_HOME || path.join(home, ".local", "share")
const configHome = process.env.XDG_CONFIG_HOME || path.join(home, ".config")
const stateHome = process.env.XDG_STATE_HOME || path.join(home, ".local", "state")
const ROOT = path.join(dataHome, "ghost-shift")
// Agent Plugins `ghost install` installed, and the folder each may keep its own data in (${PLUGIN_DATA}).
const PLUGINS = path.join(ROOT, "plugins")
const PLUGIN_DATA = path.join(ROOT, "plugin-data")

export const SYSTEM_OPENCODE = "/usr/lib/ghost-shift/opencode/bin/opencode"

// The OpenCode ghost runs: GHOST_OPENCODE, else a root-owned system install, else the pinned build fetched
// into ghost's own folder.
function opencodeHost() {
  const named = process.env.GHOST_OPENCODE || (fs.existsSync(SYSTEM_OPENCODE) ? SYSTEM_OPENCODE : null)
  if (named) return { version: "system", binary: named }
  return installHost("pin", { root: path.join(ROOT, "hosts") })
}

async function ctl(method, raw) {
  const paths = controlPaths()
  if (!method || !paths) {
    console.error(paths ? "usage: ghost ctl <method> [json params]" : "ghost: XDG_RUNTIME_DIR is not set, so there is no control socket")
    return 2
  }
  let params = {}
  try {
    params = raw ? JSON.parse(raw) : {}
  } catch {
    console.error("ghost: params are one JSON object")
    return 2
  }
  // What a script sends this way is never taken for the person's own words, also when it doesn't say who it is.
  if (params && typeof params === "object" && (method === "session.start" || (method === "steer" && params.kind === "message"))) {
    const tool = toolHere()
    if (tool && params.by === undefined) params.sender ??= "session"
    params.by ??= tool ?? "ghost ctl"
  }
  const client = await connect(paths.control).catch(() => null)
  if (!client) {
    console.error(`ghost: no ghost is running (${paths.control})`)
    return 1
  }
  client.onEvent((event) => console.log(JSON.stringify(event)))
  const response = await client.call(method, params)
  console.log(JSON.stringify(response, null, 2))
  if (method === "events.follow" && response.ok) return new Promise(() => {}) // until Ctrl-C
  client.close()
  return response.ok ? 0 : 1
}

// `ghost pane --session <id> [--label <name>] -- <command>`: runs a command that shows a ghost session of another process,
// such as `tmux attach`, and shows that session in Herdr's list while the command runs (packages/herdr).
async function paneCommand(args) {
  const at = args.indexOf("--")
  const flags = at < 0 ? [] : args.slice(0, at)
  const [command, ...rest] = at < 0 ? [] : args.slice(at + 1)
  const value = (name) => (flags.includes(name) ? flags[flags.indexOf(name) + 1] : null)
  const session = value("--session")
  if (!command || !/^ses_[A-Za-z0-9_]{1,120}$/.test(session ?? "")) {
    console.error('usage: ghost pane --session <id> [--label "<name>"] -- <command> [arguments]')
    return 2
  }
  const child = spawn(command, rest, { stdio: "inherit" })
  const keep = () => {}
  process.on("SIGINT", keep)
  // A ghost.json that can't be read is no reason to keep the session from you.
  let herdr = null
  try {
    herdr = herdrPane()
  } catch {}
  const line = herdr ? showInHerdr({ at: herdr, events: path.join(stateHome, "ghost-shift", "sessions"), session, label: value("--label") }) : null
  const code = await new Promise((resolve) => {
    child.on("error", (error) => (console.error(`ghost: ${error.message}`), resolve(127)))
    child.on("exit", (code, signal) => resolve(code ?? (signal ? 1 : 0)))
  })
  process.off("SIGINT", keep)
  await line?.end()
  return code
}

// The Herdr pane this terminal is in, unless ghost.json says "herdr": false or no screen is shown here.
const herdrPane = () => (process.stdin.isTTY && process.stdout.isTTY && userConfig().herdr !== false ? paneHere() : null)

// The gateway now: environment first, then what `ghost setup` kept (packages/gateway). Its address and CA only: the
// key is read by gatewayKey(), and only by what talks to a model.
let gatewayCache = null
function gateway() {
  if (!gatewayCache) {
    gatewayCache = resolveGateway({ config: userConfig(), configFile: userConfigPath(), withKey: false })
    if (gatewayCache.ca && !trustCa(gatewayCache.ca)) console.error(`ghost: this Node (${process.version}) cannot add the CA in ghost.json at run time; set NODE_EXTRA_CA_CERTS=${gatewayCache.ca}`)
  }
  return gatewayCache
}
const gatewayUrl = () => gateway().url
// The CAs this computer trusts (a lab's own CA, installed system-wide, included), in this process. Node reads only its
// own bundle by default, which is why `ghost login` couldn't reach a lab's session store that curl reaches.
function trustSystemCas() {
  try {
    if (typeof tls.setDefaultCACertificates === "function" && typeof tls.getCACertificates === "function") {
      const system = tls.getCACertificates("system")
      if (system.length) tls.setDefaultCACertificates([...new Set([...tls.getCACertificates("default"), ...system])])
    }
  } catch {}
}
// The private CAs ghost.json names (the gateway's and each named server's), in this process; never fails a command.
function trustConfiguredCas() {
  try {
    gateway()
    namedServers()
  } catch (error) {
    console.error(`ghost: ${error.message}`)
  }
}
let gatewayKeyCache = null
const gatewayKey = () => (gatewayKeyCache ??= resolveGateway({ config: userConfig(), configFile: userConfigPath() }))

// The named servers now (ghost.json "servers"), each one's private CA trusted here. With `keys`, their keys too.
const serversCache = new Map()
function namedServers({ keys = false } = {}) {
  if (!serversCache.has(keys)) {
    const servers = resolveServers(userConfig(), { configFile: userConfigPath(), withKey: keys })
    if (!serversCache.size) for (const server of servers) if (server.ca && !trustCa(server.ca)) console.error(`ghost: this Node (${process.version}) cannot add server ${server.name}'s CA at run time; set NODE_EXTRA_CA_CERTS=${server.ca}`)
    serversCache.set(keys, servers)
  }
  return serversCache.get(keys)
}

// Your ghost.json: which model plays each role, and the plugin's other options. Missing is fine.
export const userConfigPath = () => path.join(configHome, "ghost-shift", "ghost.json")
export function userConfig(file = userConfigPath()) {
  if (!fs.existsSync(file)) return {}
  let config
  try {
    config = JSON.parse(fs.readFileSync(file, "utf8"))
  } catch (error) {
    throw new Error(`${file} is not valid JSON: ${error.message}`)
  }
  if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error(`${file} must hold one JSON object`)
  const models = config.models ?? {}
  if (typeof models !== "object" || Array.isArray(models) || Object.values(models).some((id) => typeof id !== "string" || !id.trim()))
    throw new Error(`${file}: "models" maps a role to a model id, e.g. { "local": "qwen3:8b" }`)
  const context = config.context ?? {}
  const part = (value) => value === undefined || typeof value === "boolean" || (Array.isArray(value) && value.every((entry) => typeof entry === "string" && entry.trim()))
  const flag = (value) => value === undefined || typeof value === "boolean"
  if (typeof context !== "object" || Array.isArray(context) || !part(context.instructions) || !part(context.skills) || !flag(context.memory) || !flag(context.companyRules))
    throw new Error(`${file}: "context" is { "instructions": true | false | ["path", ...], "skills": true | false | ["path", ...], "memory": true | false, "companyRules": true | false }`)
  const delegation = config.delegation ?? {}
  if (typeof delegation !== "object" || Array.isArray(delegation)) throw new Error(`${file}: "delegation" is an object, e.g. { "maxChildren": 6, "worktrees": true }`)
  if ("maxChildren" in delegation && !(Number.isInteger(delegation.maxChildren) && delegation.maxChildren >= 1))
    throw new Error(`${file}: "delegation.maxChildren" is how many delegated jobs run at once on one model, a whole number of 1 or more`)
  if ("overflow" in delegation && typeof delegation.overflow !== "boolean") throw new Error(`${file}: "delegation.overflow" is true or false`)
  if ("worktrees" in delegation && typeof delegation.worktrees !== "boolean") throw new Error(`${file}: "delegation.worktrees" is true or false`)
  const tasks = config.tasks ?? {}
  if (typeof tasks !== "object" || Array.isArray(tasks) || ("claimMs" in tasks && !(Number.isInteger(tasks.claimMs) && tasks.claimMs >= 1000)))
    throw new Error(`${file}: "tasks" is { "claimMs": <how long a job's claim lasts after its last activity, 1000 or more> }`)
  const guard = config.guard ?? {}
  if (!(guard === false || (typeof guard === "object" && !Array.isArray(guard) && (!("mode" in guard) || Object.hasOwn(GUARD_MODES, guard.mode)))))
    throw new Error(`${file}: "guard" is false or { "mode": ${Object.keys(GUARD_MODES).map((mode) => `"${mode}"`).join(" | ")}, ... }; "stop_first" is the default`)
  const review = config.review ?? {}
  const whole = (value) => Number.isInteger(value) && value >= 1
  if (typeof review !== "object" || Array.isArray(review) || ("lightMaxLines" in review && !whole(review.lightMaxLines)) || ("lightMaxFiles" in review && !whole(review.lightMaxFiles)) || ("riskyPaths" in review && !(Array.isArray(review.riskyPaths) && review.riskyPaths.every((source) => { try { return typeof source === "string" && Boolean(new RegExp(source)) } catch { return false } }))))
    throw new Error(`${file}: "review" is { "lightMaxLines": 150, "lightMaxFiles": 6, "riskyPaths": ["<regular expression>"] }`)
  const COMPANY = /^[a-z0-9][a-z0-9-]*$/
  if ("company" in config && !(typeof config.company === "string" && COMPANY.test(config.company)))
    throw new Error(`${file}: "company" is a company name: lower-case letters, digits, hyphens`)
  const folders = config.companyFolders ?? {}
  if (typeof folders !== "object" || Array.isArray(folders) || Object.values(folders).some((name) => typeof name !== "string" || !COMPANY.test(name)))
    throw new Error(`${file}: "companyFolders" maps a folder to a company, e.g. { "~/work/acme": "acme" }`)
  try {
    readRepositories(config.repositories, { home })
  } catch (error) {
    throw new Error(`${file}: ${error.message}`)
  }
  if ("mirror" in config && config.mirror !== false && (typeof config.mirror !== "object" || Array.isArray(config.mirror) || ("maxMb" in config.mirror && !(Number.isFinite(config.mirror.maxMb) && config.mirror.maxMb > 0)) || ("native" in config.mirror && !(Number.isInteger(config.mirror.native) && config.mirror.native >= 0))))
    throw new Error(`${file}: "mirror" is false (off) or { "maxMb": <disk for mirrored histories>, "native": <how many in OpenCode's session list> }`)
  if ("herdr" in config && typeof config.herdr !== "boolean") throw new Error(`${file}: "herdr" is true (in Herdr's list of agents, the default) or false`)
  if ("opencodeModels" in config && !(Array.isArray(config.opencodeModels) && config.opencodeModels.every((id) => typeof id === "string" && id.trim())))
    throw new Error(`${file}: "opencodeModels" names the models on OpenCode's own host you want, e.g. ["big-pickle"]; none unless you name them`)
  const accountProblems = validateAccounts(config.accounts)
  if (accountProblems.length) throw new Error(`${file}: ${accountProblems.join("; ")}`)
  const claudeProblems = validateClaude(config.claude)
  if (claudeProblems.length) throw new Error(`${file}: ${claudeProblems.join("; ")}`)
  const jobProblems = validateJobOverrides(config.jobs)
  if (jobProblems.length) throw new Error(`${file}: ${jobProblems.join("; ")}`)
  const monitor = config.monitor ?? {}
  if (typeof monitor !== "object" || Array.isArray(monitor) || Object.entries(monitor).some(([key, value]) => !["batchMs", "timeoutMinutes", "maxPerSession", "maxWakesPerMinute"].includes(key) || !whole(value)))
    throw new Error(`${file}: "monitor" is { "timeoutMinutes": 30, "maxPerSession": 8, "maxWakesPerMinute": 20, "batchMs": 2000 }`)
  accountConfig(config, { where: file, env: {} })
  const mcpProblems = validateMcp(config.mcp)
  if (mcpProblems.length) throw new Error(`${file}: ${mcpProblems.join("; ")}`)
  const serverProblems = validateServers(config.servers)
  if (serverProblems.length) throw new Error(`${file}: ${serverProblems.join("; ")}`)
  return config
}

// The plans that ran out, as earlier ghosts found them (packages/jobs/src/spent.js): sessions start past them.
const SPENT = path.join(stateHome, "ghost-shift", "plans.json")
function spentNow(user) {
  const own = typeof user.fallover === "object" ? user.fallover : {}
  return user.fallover === false || own?.enabled === false ? null : spentRungs(readSpent(SPENT), { plans: own?.plans ?? {}, models: user.models ?? {}, servers: serverNames(user) })
}

// The OpenCode settings. `live`: the model ids the gateway serves, when it was checked; then the provider
// lists only those, so no job is handed a model the gateway does not have. With named servers, `lives` is
// each server's list by name (null: it did not answer; missing: not asked).
// `info`: what the gateway says is behind each of its models (packages/gateway modelInfo), for their names
// and prices; null shows each by its own name.
export function settings({ gateway = gatewayUrl(), live = null, user = userConfig(), lives = null, context = null, claude = null, info = null } = {}) {
  user = withAccounts(withLead(user), { gateway: Boolean(gateway), live: live ?? lives?.[DEFAULT_SERVER] ?? null, claude })
  if (serverNames(user).length) return inSandbox(withContext(serverSettings({ gateway, user, claude, info, lives: { ...(lives ?? {}), ...(live && !lives?.[DEFAULT_SERVER] ? { [DEFAULT_SERVER]: live } : {}) } }), context), user)
  const models = user.models ?? {}
  const chains = (typeof user.fallover === "object" && user.fallover?.chains) || {}
  const available = live ? new Set(live) : null
  const wanted = [...new Set(resolveAll({ models, chains }).flatMap((row) => row.chain).filter((rung) => !rung.startsWith("CC:")).map((rung) => parseRung(rung, models).model))]
  const routes = wanted.filter((id) => served(id, available))
  const config = baseSettings(user, { models, ...(live ? { available: routes } : !gateway && claude?.ready ? { available: [] } : {}), ...claudeOptions(claude) })
  if (gateway || claude?.ready) {
    const lead = resolve("lead", { available: new Set(gateway ? routes : []), models, chains, engines: enginesOf(claude), spent: spentNow(user) })
    if (!lead.unavailable) config.model = lead.engine === "claude-code" ? `claude-code/${lead.model}` : `lab/${lead.model}`
    config.providers = { ...(gateway ? { lab: openCodeProvider(DEFAULT_SERVER, gateway, [...routes, ...byName(live, routes)], (id) => modelLabel(id, models, info), (id) => modelCost(id, models, info)) } : {}), ...claudeProvider(claude, chains) }
  }
  return inSandbox(withContext(config, context), user)
}

// In the sandbox, an account with its key outside: its OpenCode provider goes to the sender's address with a
// placeholder for the key, which the sender replaces (packages/box/src/accounts.js).
function inSandbox(config, user) {
  const accounts = (process.env.GHOST_SANDBOX && user.sandbox?.accounts) || {}
  for (const [id, url] of Object.entries(accounts)) {
    if (typeof url !== "string" || !url.startsWith("http://127.0.0.1:")) continue
    config.providers ??= {}
    config.providers[id] = { ...(config.providers[id] ?? {}), settings: { ...(config.providers[id]?.settings ?? {}), baseURL: url, apiKey: PLACEHOLDER } }
  }
  return config
}

// The models a server lists that no role asks for, such as a newer one than your ghost.json names: each is
// in the model picker by its own name (and `ghost run -m lab/<id>`), so you can pick it before any role
// runs on it. The jobs still run only on their roles' models; ghost.json "models" puts a role on one.
function byName(listed, routes) {
  if (!Array.isArray(listed)) return []
  const taken = new Set(routes)
  return listed.filter((id) => !taken.has(id) && !NOT_CHAT.test(id))
}

// Your own Claude Code (ghost.json "claude", packages/claude), asked whether it is signed in: null when it is
// not connected.
// In the sandbox, Claude Code is outside it: the CC: rungs go to the relay (packages/box claude.js), which the part of
// ghost outside started only after it checked the program and its sign-in for the sandbox.
const claudeNow = async (user = userConfig()) => {
  if (process.env.GHOST_SANDBOX) return user.sandbox?.claude ? { ready: true, file: "claude-box", relay: user.sandbox.claude, version: null, method: "claude.ai", why: null } : null
  return claudeConfig(user) ? claudeStatus(claudeConfig(user)) : null
}
const enginesOf = (claude) => new Set(claude?.ready ? ["claude-code"] : [])
// The sign-ins the CC: rungs take turns on: only those signed in now, your usual one (null) first.
const claudeOptions = (claude) =>
  claude?.ready
    ? { engines: ["claude-code"], claude: { file: claude.file, identity: claude.identity, ...(claude.relay ? { relay: claude.relay } : {}), node: process.execPath, ...(claude.accounts ? { accounts: claude.accounts.filter((one) => one.ready).map((one) => one.path) } : {}) } }
    : {}

// The instruction files and skill folders ghost adds (packages/context): OpenCode's `instructions` and
// `skills`. Your own are absolute paths; a project's are names each session looks for in its own folder.
function withContext(config, context) {
  if (context?.instructions?.length) config.instructions = [...context.instructions]
  if (context?.skills?.length) config.skills = [...context.skills]
  return config
}

// What ghost adds to OpenCode's settings (the same for every folder; `folder` only finds the project).
export function contextAdds(folder, user = userConfig()) {
  return contextFor({ folder, user, env: contextHomes(user) }).add
}

function contextHomes(user = userConfig()) {
  return { home, configHome, codexHome: process.env.CODEX_HOME || path.join(home, ".codex"), claudeHome: process.env.CLAUDE_CONFIG_DIR || path.join(home, ".claude"), plugins: PLUGINS, rulesFor: (folder) => rulesFile(stateHome, rulesCompanyOf(user, folder), accountConfig(user, { where: userConfigPath() })?.store) }
}

// The company a folder belongs to: ghost.json "companyFolders", else GHOST_COMPANY, else "company", else personal.
const companyOf = (user) => companyResolver({ company: user.company ?? null, folders: user.companyFolders ?? {} })

// Whether ghost.json or GHOST_COMPANY names it: "personal" named there is a choice, and stays.
const namesCompany = (user, folder) => companyNamed({ company: user.company ?? null, folders: user.companyFolders ?? {}, home })(folder) !== null

// The company whose rules a session in `folder` reads: the folder's, else (a folder nothing names) the company of
// your sign-in as ghost last learned it from the store (rules.js learnCompany), so any folder has its rules.
function rulesCompanyOf(user, folder) {
  const company = companyOf(user)(folder)
  if (namesCompany(user, folder)) return company
  const store = accountConfig(user, { where: userConfigPath() })?.store
  return (store && keptCompany(stateHome, store)?.company) || company
}

// Your company's rules, read again from its central pages when an hour old, before a session starts and before
// `ghost context` lists them (packages/account rules.js). A folder nothing names follows your sign-in's company.
// Quiet and short: no sign-in, no store or no answer within 5 s leaves the file as it was. Answers what happened:
// { file, company, state, why?, learned? } (`learned`: what the store said of your sign-in's companies), or null
// when the rules are off or there is no session store.
async function companyRulesNow(folder, user = userConfig()) {
  if (user.context?.instructions === false || user.context?.companyRules === false) return null
  const account = accountConfig(user, { where: userConfigPath() })
  if (!account) return null
  const deadline = Date.now() + 5000
  const late = (value) => new Promise((resolve) => setTimeout(() => resolve(value), Math.max(0, deadline - Date.now())).unref())
  const token = () => accessToken({ configFile: userConfigPath() }).catch(() => null)
  let company = companyOf(user)(folder)
  let learned = null
  if (!namesCompany(user, folder)) {
    const kept = keptCompany(stateHome, account.store)
    const asking = learnCompany({ stateHome, store: account.store, token }).catch((error) => ({ company: kept?.company ?? null, companies: kept?.companies ?? [], state: "stale", why: error.message }))
    learned = await Promise.race([asking, late({ company: kept?.company ?? null, companies: kept?.companies ?? [], state: "stale", why: "no answer within 5 s" })])
    company = learned.company ?? company
  }
  const file = rulesFile(stateHome, company, account.store)
  if (!file) return { file: null, company, state: "off", why: learned?.why ?? "no company", learned }
  const work = refreshRules({ store: account.store, token, company, file, deadline }).catch((error) => ({ file, state: "stale", why: error.message }))
  const done = await Promise.race([work, late({ file, state: "stale", why: "no answer within 5 s" })])
  // A company folder always has the file, so a later read fills it for sessions already running.
  if (!fs.existsSync(file)) placeholderRules(file, company)
  return { ...done, company, learned }
}

// What every OpenCode settings file has: the plugins with ghost.json's options, and the MCP servers.
function baseSettings(user, extra) {
  const own = Object.fromEntries(["fallover", "guard", "engines", "lead", "delegation", "tasks", "review", "company", "companyFolders", "mirror", "jobs", "monitor", "opencodeModels", "repositories"].filter((key) => key in user).map((key) => [key, user[key]]))
  const tickets = ticketsConfig(user, userConfigPath())
  const account = accountConfig(user, { where: userConfigPath() })
  const mcpReadOnly = readOnlyToolsOf(user)
  const { models, available, ...more } = extra
  const options = { provider: "lab", events: path.join(stateHome, "ghost-shift", "sessions"), spentFile: SPENT, models, ...own, ownerProof: { stateDir: path.join(stateHome, "ghost-shift"), configFile: userConfigPath(), servers: Object.keys(user.mcp?.servers ?? {}) }, ...(Object.keys(mcpReadOnly).length ? { mcpReadOnly } : {}), ...(tickets ? { tickets: { url: tickets.url, companies: tickets.companies } } : {}), ...(account ? { account } : {}), ...(available ? { available } : {}), ...more }
  const config = {
    update: "disable",
    share: "disabled",
    experimental: { todo: true },
    // A session runs only on models you connected. OpenCode has models of its own host switched on from the start;
    // ghost.json "opencodeModels": ["big-pickle"] asks for the ones it names, and the plugin holds to that list. A
    // project's settings cannot ask: ghost's come first.
    ...(user.opencodeModels?.length ? {} : { policies: [{ action: "provider.use", resource: "opencode", effect: "deny" }] }),
    plugins: [
      { package: path.join(HARNESS, "adapters", "opencode"), options },
      // The loop guard is ghost's own plugin's here (its `guard` option); the layer's copy is for runs without it.
      { package: path.join(HARNESS, "opencode-layer"), options: { loopGuard: false } },
    ],
  }
  const mcp = opencodeMcp(user)
  if (mcp) config.mcp = mcp
  return config
}

// With named servers: one OpenCode provider per server that has a URL (the gateway stays "lab"), each listing
// the models its roles and chains ask it for: only those it serves when it answered, all of them when it was
// not asked or did not answer, so a session can move back to it once it does. The plugin is told which
// provider each server is, the models as "server/model", and which servers did not answer.
function serverSettings({ gateway, user, lives, claude = null, info = null }) {
  const models = user.models ?? {}
  const chains = (typeof user.fallover === "object" && user.fallover?.chains) || {}
  const names = serverNames(user)
  const urls = { [DEFAULT_SERVER]: gateway || null, ...Object.fromEntries(names.map((name) => [name, (user.servers[name].url || "").trim().replace(/\/+$/, "")])) }
  const wanted = new Map()
  for (const rung of resolveAll({ models, chains, servers: names }).flatMap((row) => row.chain)) {
    if (rung.startsWith("CC:")) continue
    const { server, model } = parseRung(rung, models, names)
    if (!wanted.has(server)) wanted.set(server, new Set())
    wanted.get(server).add(model)
  }
  const providers = {}
  const available = []
  const down = []
  for (const server of [DEFAULT_SERVER, ...names]) {
    // An account of yours: OpenCode has its provider and its sign-in; ghost names the models it may use.
    if (user.servers?.[server]?.account) {
      available.push(...user.servers[server].models.map((id) => qualify(server, id)))
      continue
    }
    if (!urls[server]) continue
    const listed = lives?.[server]
    if (listed === null) down.push(server)
    const ids = [...(wanted.get(server) ?? [])]
    const routes = Array.isArray(listed) ? ids.filter((id) => served(id, new Set(listed))) : ids
    // Which role each of this server's models plays, so its display name says who pays for it.
    const here = Object.fromEntries(Object.keys(models).map((role) => [role, parseRung(role, models, names)]).filter(([, rung]) => rung.server === server).map(([role, rung]) => [role, rung.model]))
    providers[providerId(server)] = openCodeProvider(server, urls[server], [...routes, ...byName(listed, routes)], (id) => modelLabel(id, here, server === DEFAULT_SERVER ? info : null), (id) => modelCost(id, here, server === DEFAULT_SERVER ? info : null))
    available.push(...routes.map((id) => qualify(server, id)))
  }
  Object.assign(providers, claudeProvider(claude, chains))
  const config = baseSettings(user, {
    models,
    available,
    servers: pluginServers({ gatewayUrl: urls[DEFAULT_SERVER], servers: names.map((name) => ({ name, url: urls[name], account: user.servers[name].account })) }),
    ...(down.length ? { serversDown: down } : {}),
    ...claudeOptions(claude),
  })
  const lead = resolve("lead", { available: new Set(available), models, chains, servers: names, down: new Set(down), engines: enginesOf(claude), spent: spentNow(user) })
  if (!lead.unavailable) config.model = lead.engine === "claude-code" ? `claude-code/${lead.model}` : `${providerId(lead.server, user.servers[lead.server])}/${lead.model}`
  if (Object.keys(providers).length) config.providers = providers
  return config
}

async function gatewayModels({ timeoutMs } = {}) {
  const { url, key, missingKey } = gatewayKey()
  const [live, info] = await Promise.all([listModels(url, key, timeoutMs ? { timeoutMs } : {}), modelInfo(url, key)])
  live.info = live.models ? info : null
  if (missingKey && !live.models) live.error = `${live.error}; the key kept in the ${missingKey === "keyring" ? "login keyring" : "key file"} was not found, run ghost setup again`
  return url ? { ...live, url } : live
}

// What each named server serves now, all at once: { <name>: { url, checked, models | null, error? } }.
async function serverModels({ timeoutMs = 4000 } = {}) {
  const found = await Promise.all(
    namedServers({ keys: true }).map(async (server) => {
      const live = await listModels(server.url, server.key, { timeoutMs })
      if (server.missingKey && !live.models) live.error = `${live.error}; the key kept in the ${server.missingKey === "keyring" ? "login keyring" : "key file"} was not found, run ghost setup --server ${server.name} again`
      return [server.name, { url: server.url, ...live }]
    }),
  )
  return Object.fromEntries(found)
}

// Every server's model list for the OpenCode settings: { gateway: [...] | null, <name>: [...] | null }.
async function allLives() {
  const [gatewayLive, named] = await Promise.all([gatewayUrl() ? gatewayModels({ timeoutMs: serverNames(userConfig()).length ? 4000 : undefined }) : null, serverModels()])
  return {
    gateway: gatewayLive,
    named,
    info: gatewayLive?.info ?? null,
    lives: { ...(gatewayLive ? { [DEFAULT_SERVER]: gatewayLive.models } : {}), ...Object.fromEntries(Object.entries(named).map(([name, state]) => [name, state.models])) },
  }
}

function option(args, name) {
  const at = args.indexOf(name)
  if (at === -1) return null
  const value = args[at + 1]
  if (!value || value.startsWith("--")) throw new Error(`${name} needs a value`)
  return value
}

const SETUP_USAGE = [
  "usage: ghost setup --gateway <url> [--key-stdin | --no-key] [--ca <file>] [--store keyring|file]",
  "       ghost setup --server <name> --url <url> [--key-stdin | --no-key] [--ca <file>] [--store keyring|file]",
  "       ghost setup --scan [--host <name>]... [--no-mdns] [--json]",
  "       ghost setup bromigos   (a computer of yours, with your Bromigos account)",
  "       ghost setup accounts [--chatgpt [--device] | --copilot | --key openai|anthropic|gemini|openrouter | --claude | --forget <account>]",
  "       ghost setup --claude [--lead | --no-lead] [--account FOLDER | --no-account FOLDER] | --no-claude",
].join("\n")

async function setupCommand(args) {
  if (args.includes("--claude") || args.includes("--no-claude")) return claudeSetup(args, { readConfig: () => userConfig(), writeConfig: writeUserConfig })
  const valued = ["--gateway", "--server", "--url", "--ca", "--store", "--host"]
  const known = new Set([...valued, "--key-stdin", "--no-key", "--no-doctor", "--scan", "--no-mdns", "--json"])
  const unknown = args.filter((arg, i) => arg.startsWith("--") && !known.has(arg) && !valued.includes(args[i - 1]))
  const url = option(args, "--gateway")
  const server = option(args, "--server")
  const scanning = args.includes("--scan")
  // Bare `ghost setup`: the sessions ghost found here, then how to connect a model.
  if (!args.length) console.log(sessionsFound())
  if (unknown.length || [url, server, scanning].filter(Boolean).length !== 1 || (server && !option(args, "--url"))) {
    console.error(`${SETUP_USAGE}${unknown.length ? `\nghost: unknown option ${unknown[0]}` : ""}`)
    return 2
  }
  const again = async () => {
    gatewayCache = null
    gatewayKeyCache = null
    serversCache.clear()
    console.log("")
    const code = await main(["doctor", "--models", "--check"])
    console.log(`\n${sessionsFound()}`)
    return code
  }
  if (scanning) {
    const { code, kept } = await scanCommand(args, { readConfig: () => userConfig(), writeConfig: writeUserConfig })
    if (code || !kept.length || args.includes("--no-doctor") || args.includes("--json")) return code
    return again()
  }
  if (server && (server === DEFAULT_SERVER || !SERVER_NAME.test(server))) {
    console.error(`ghost: ${server === DEFAULT_SERVER ? `"${DEFAULT_SERVER}" is the gateway's own name (ghost setup --gateway)` : "a server's name is a lower-case word: letters, digits and hyphens, such as desk"}`)
    return 2
  }
  const target = url ?? option(args, "--url")
  let key
  if (args.includes("--no-key")) key = ""
  else if (args.includes("--key-stdin")) key = await readAll(process.stdin)
  else if (process.stdin.isTTY) key = await promptHidden(server ? `Key for ${target} (not shown; Enter if it takes none): ` : `Key for ${target} (not shown): `)
  else key = await readAll(process.stdin)
  // A server of your own (Ollama, LM Studio) usually takes no key: an empty one means none.
  const none = args.includes("--no-key") || (server && !key)
  const store = none ? "none" : option(args, "--store") || defaultStore()
  const saved = await setup({ url: target, key, ca: option(args, "--ca"), store, configFile: userConfigPath(), readConfig: () => userConfig(), server })
  console.log(`${server ? `server ${server}` : "gateway"}: ${saved.url} answers with ${saved.models.length} ${saved.models.length === 1 ? "model" : "models"}`)
  const shown = (file) => (file.startsWith(`${home}${path.sep}`) ? `~${file.slice(home.length)}` : file)
  const keyFile = path.join(path.dirname(userConfigPath()), server ? `server-${server}.key` : "gateway.key")
  const where = { keyring: "the key in your login keyring", file: `the key in ${shown(keyFile)} (only you can read it)`, none: "no key needed" }[saved.store]
  console.log(`saved: the URL${saved.ca ? " and CA" : ""} in ${shown(userConfigPath())}; ${where}`)
  if (server && saved.models.length) console.log(`Put a role on it in ghost.json "models", e.g.  "local-coder": "${server}/${saved.models[0]}"`)
  if (args.includes("--no-doctor")) return console.log(sessionsFound()), 0
  return again()
}

// How many Claude Code and Codex sessions this computer has, which ghost lists and keeps current by itself
// (packages/transfer/src/discover.js: file names only, and the first 8 KB of Codex's, to tell its subagent
// threads, which are counted under their session).
function sessionsFound() {
  try {
    return foundLine(createDiscovery().counts())
  } catch {
    return "Could not look for Claude Code and Codex sessions on this computer."
  }
}

// The config folder OpenCode runs with, and this ghost's own settings file (OPENCODE_CONFIG).
//
// OpenCode watches its settings files and reloads a running session when one changes. So the settings are
// never written to one shared file: two ghosts started with different settings (another ghost.json, other
// servers up, a gateway that lists other models) would each rewrite it, and a running session would lose
// its models mid-turn ("Model unavailable"). Each set of settings is its own file, named by its digest and
// written once, so a file a ghost runs with never changes. The shared opencode.json stays empty, so an
// older ghost's settings left in it cannot mix into a session. The files are small and only a change of
// settings adds one; none is removed, since a running ghost may still read it.
function prepareConfigHome(lists, project) {
  const own = path.join(ROOT, "config")
  fs.mkdirSync(path.join(own, "opencode"), { recursive: true })
  if (fs.existsSync(configHome)) {
    for (const name of fs.readdirSync(configHome)) {
      if (name === "opencode") continue
      const link = path.join(own, name)
      if (!fs.existsSync(link)) fs.symlinkSync(path.join(configHome, name), link)
    }
  }
  writeOnce(path.join(own, "opencode", "opencode.json"), "{}\n", { replace: true })
  const context = contextAdds(project.folder ?? process.cwd())
  // With a repository's settings left out, OpenCode finds none of its skills either: ghost names their folders.
  if (!project.load && userConfig().context?.skills !== false) context.skills = [...new Set([...(context.skills ?? []), ...SKILL_FOLDERS])]
  const made = settings({ ...(lists ?? {}), context })
  const text = `${JSON.stringify(made, null, 2)}\n`
  const file = path.join(ROOT, "settings", `${crypto.createHash("sha256").update(text).digest("hex").slice(0, 16)}.json`)
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  writeOnce(file, text)
  return { home: own, file, model: made.model ?? null }
}

// Write `text` to `file` unless it already holds exactly that (`replace`: whatever it holds), through a
// temporary file, so a reader never sees half of it and an unchanged file is never touched.
function writeOnce(file, text, { replace = false } = {}) {
  let now = null
  try {
    now = fs.readFileSync(file, "utf8")
  } catch {}
  if (now === text || (now !== null && !replace)) return
  const temp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(temp, text, { mode: 0o600 })
  fs.renameSync(temp, file)
}

// How another program starts this ghost: by name where that finds it, else by its file.
const ownCommand = () => ((process.env.PATH ?? "").split(path.delimiter).some((dir) => dir && fs.existsSync(path.join(dir, "ghost"))) ? "ghost" : fileURLToPath(import.meta.url))

async function main(argv) {
  const [command, ...rest] = argv
  if (command === "doctor") {
    if (!rest.includes("--models")) {
      console.error("usage: ghost doctor --models [--check] [--json]")
      return 2
    }
    const named = serverNames(userConfig()).length
    // Without --check it says what you set, from your files alone: no key is read, and nothing is asked.
    const check = rest.includes("--check")
    const [{ gateway: gatewayState, named: found }, claude] = check
      ? await Promise.all([named ? allLives() : gatewayModels().then((state) => ({ gateway: state, named: null })), claudeNow()])
      : [{ gateway: gatewayUrl() ? { checked: false, models: null, url: gatewayUrl() } : null, named: named ? Object.fromEntries(namedServers().map((server) => [server.name, { url: server.url, checked: false, models: null }])) : null }, claudeConfig(userConfig()) ? { checked: false, ready: true } : null]
    const user = withAccounts(withLead(userConfig()), { gateway: Boolean(gatewayUrl()), live: gatewayState?.models ?? null, claude })
    const own = Object.entries(user.servers ?? {}).filter(([, entry]) => entry.account).map(([name, entry]) => [name, { account: true, checked: true, models: entry.models }])
    const servers = named || own.length ? { ...(found ?? {}), ...Object.fromEntries(own) } : null
    if (!check && !rest.includes("--json")) console.log(`${fit("Not checked: what each server serves and whether Claude Code is signed in. ghost doctor --models --check asks them.", process.stdout.isTTY ? process.stdout.columns : null)}\n`)
    const report = doctorModels({ gateway: gatewayState ?? { checked: false, models: null }, servers, claude, engines: enginesOf(claude), models: user.models ?? {}, chains: (typeof user.fallover === "object" && user.fallover?.chains) || {}, plans: (typeof user.fallover === "object" && user.fallover?.plans) || {}, spent: user.fallover === false ? null : readSpent(SPENT) })
    console.log(rest.includes("--json") ? JSON.stringify(report, null, 2) : formatDoctor(report, { unicode: terminal().unicode, paint: painter(terminal()), columns: process.stdout.isTTY ? process.stdout.columns : null }))
    return 0
  }
  if (command === "config") {
    // What a session would get, from your files alone; --check asks your servers which models they serve now.
    if (!rest.includes("--check")) {
      console.log(JSON.stringify(settings({ context: contextAdds(process.cwd()) }), null, 2))
      return 0
    }
    if (serverNames(userConfig()).length) {
      const { lives, info } = await allLives()
      console.log(JSON.stringify(settings({ lives, info, claude: await claudeNow(), context: contextAdds(process.cwd()) }), null, 2))
      return 0
    }
    const live = await gatewayModels()
    console.log(JSON.stringify(settings({ live: live.models, info: live.info, claude: await claudeNow(), context: contextAdds(process.cwd()) }), null, 2))
    return 0
  }
  if (command === "repositories") {
    const list = readRepositories(userConfig().repositories, { home })
    const company = companyOf(userConfig())(process.cwd())
    return repositoriesCommand(rest, { copies: createCopies({ list }), list, company, log: (line) => console.log(line), error: (line) => console.error(line) })
  }
  if (command === "trust") return trustCommand(rest, { cwd: process.cwd(), own: ownSettings(), file: answersFile(), home, log: (line) => console.log(line), error: (line) => console.error(line) })
  if (command === "host") {
    const host = installHost(rest[0] ?? "pin", { root: path.join(ROOT, "hosts") })
    console.log(`${host.version}\t${host.binary}`)
    return 0
  }
  if (command === "ctl") return ctl(rest[0], rest[1])
  if (command === "pane") return paneCommand(rest)
  if (command === "setup" && rest[0] === "bromigos") return bromigosCommand(rest.slice(1))
  if (command === "setup") {
    // Another account or plan may be behind the same model now: each is asked again.
    fs.rmSync(SPENT, { force: true })
    return rest[0] === "accounts" ? accountsSetup(rest.slice(1)) : setupCommand(rest)
  }
  // The ticket service is the lab's, like the gateway: trust the CA `ghost setup` kept for it (Node reads
  // its own bundle, not the system's store), so `ghost ticket` and `ghost tickets setup` reach it.
  if (command === "ticket" || command === "tickets") gateway()
  if (command === "ticket") {
    const name = spawnSync("git", ["config", "user.name"], { encoding: "utf8" }).stdout?.trim()
    return ticketCommand(rest, { cwd: process.cwd(), config: userConfig(), configFile: userConfigPath(), who: `${name || "A person"} filed it from the ghost command line, working in this repository.` })
  }
  if (command === "tickets") {
    return ticketsCommand(rest, {
      cwd: process.cwd(),
      config: userConfig(),
      configFile: userConfigPath(),
      readConfig: () => userConfig(),
      writeConfig: writeUserConfig,
      readKeyText: async ({ stdin, url }) => (stdin || !process.stdin.isTTY ? readAll(process.stdin) : promptHidden(`Key for ${url} (not shown): `)),
    })
  }
  if (command === "sync") {
    gateway()
    return syncCommand(rest, { config: userConfig(), configFile: userConfigPath(), stateHome }).catch((error) => (console.error(`ghost: ${error.message}`), 1))
  }
  if (command === "history") {
    gateway()
    const user = userConfig()
    const account = accountConfig(user, { where: userConfigPath() })
    const token = () => accessToken({ configFile: userConfigPath() })
    const client = (company) => {
      if (!account) throw new Error('no session store set: ghost.json "account": { "store": "https://…" }')
      return historyClient({ store: account.store, company, token })
    }
    return historyCommand(rest, { company: companyHere(user), stateDir: path.join(stateHome, "ghost-shift"), client }).catch((error) => (console.error(`ghost: ${error.message}`), 1))
  }
  if (command === "continue") {
    gateway()
    return continueSession(rest).catch((error) => (console.error(`ghost: ${error.message}`), 1))
  }
  if (command === "dossiers" || command === "dossier") {
    gateway()
    return dossierCommand(command, rest, { config: userConfig(), configFile: userConfigPath() }).catch((error) => (console.error(`ghost: ${error.message}`), 1))
  }
  if (command === "evaluate") {
    gateway()
    return evaluateCommand(rest, { config: userConfig(), configFile: userConfigPath() }).catch((error) => (console.error(`ghost: ${error.message}`), 1))
  }
  if (command === "login") {
    // Signing in trusts what the system trusts. Only then, for registering this computer with your session store (a lab's,
    // often under its own CA), the private CAs ghost.json names too, as every other command that reaches the store does.
    trustSystemCas()
    return loginCommand(rest, { config: userConfig(), configFile: userConfigPath(), stateDir: path.join(stateHome, "ghost-shift"), beforeRegister: trustConfiguredCas, open: openPage() })
  }
  if (command === "logout") return logoutCommand(rest, { configFile: userConfigPath(), stateDir: path.join(stateHome, "ghost-shift") })
  if (command === "whoami") return whoamiCommand(rest, { config: userConfig(), configFile: userConfigPath() }).catch((error) => (console.error(`ghost: ${error.message}`), 1))
  if (command === "context" || command === "skills") {
    const user = userConfig()
    // `ghost context` reads your company's rules from its central pages first, so a computer or folder that never
    // ran a session here shows them too, with where they came from.
    const folder = command === "context" ? path.resolve(rest.find((arg) => !arg.startsWith("--")) ?? ".") : null
    const rules = folder ? await companyRulesNow(folder, user).catch((error) => ({ file: null, state: "stale", why: error.message })) : null
    const env = { cwd: process.cwd(), user, homes: contextHomes(user), rules, log: (line) => console.log(line), error: (line) => console.error(line) }
    return (command === "context" ? contextCommand : skillsCommand)(rest, env)
  }
  if (command === "install") {
    return installCommand(rest, {
      cwd: process.cwd(),
      pluginsDir: PLUGINS,
      dataDir: PLUGIN_DATA,
      readConfig: () => userConfig(),
      writeConfig: writeUserConfig,
      configFile: userConfigPath(),
      log: (line) => console.log(line),
      error: (line) => console.error(line),
    })
  }
  // ghost as an MCP server for Claude Code, Codex and other tools here (docs/messages.md); stdout is the protocol's.
  if (command === "mcp" && rest[0] === "serve") {
    const stateDir = path.join(stateHome, "ghost-shift")
    if (rest.length > 1) return offerCommand(rest.slice(1), { stateDir, ghost: ownCommand() })
    return serveMcp({ stateDir, config: userConfig(), version: JSON.parse(fs.readFileSync(path.join(HARNESS, "package.json"), "utf8")).version, log: (line) => console.error(line) })
  }
  if (command === "mcp") {
    return mcpCommand(rest, {
      readConfig: () => userConfig(),
      writeConfig: writeUserConfig,
      configFile: userConfigPath(),
      log: (line) => console.log(line),
      error: (line) => console.error(line),
      runHost: (args) => runHost(args, { session: false }),
    })
  }
  if (command === "handoff" && rest[0] === "key" && rest[1] === "--register") return registerKeyCommand(rest.slice(2)).catch((error) => (console.error(`ghost: ${error.message}`), 1))
  if (command === "handoff") {
    return handoffCommand(rest, {
      stateHome,
      company: process.env.GHOST_COMPANY,
      log: (line) => console.log(line),
      error: (line) => console.error(line),
      async call(method, params) {
        const paths = controlPaths()
        const client = paths && (await connect(paths.control).catch(() => null))
        if (!client) return { ok: false, error: { message: "no ghost is running here; start `ghost` (or `ghost serve`) first" } }
        try {
          return await client.call(method, params)
        } finally {
          client.close()
        }
      },
    }).catch((error) => (console.error(`ghost: ${error.message}`), 1))
  }
  if (command === "import" || command === "export" || command === "bundles") {
    return transfer(command, rest, {
      stateHome,
      cwd: process.cwd(),
      company: process.env.GHOST_COMPANY,
      log: (line) => console.log(line),
      error: (line) => console.error(line),
      async startSession(params) {
        const paths = controlPaths()
        const client = paths && (await connect(paths.control).catch(() => null))
        if (!client) throw new Error("no ghost is running here; start `ghost` first, then import into it")
        try {
          const response = await client.call("session.start", params)
          if (!response.ok) throw new Error(response.error?.message ?? "session.start failed")
          return response.result
        } finally {
          client.close()
        }
      },
    }).catch((error) => (console.error(`ghost: ${error.message}`), 1))
  }
  if (command === "--version" || command === "version") {
    const pkg = JSON.parse(fs.readFileSync(path.join(HARNESS, "package.json"), "utf8"))
    const pin = JSON.parse(fs.readFileSync(path.join(HARNESS, "contract", "hosts.json"), "utf8")).pin
    console.log(`ghost ${pkg.version} (OpenCode ${pin} pinned)`)
    return 0
  }
  if (command === "banner") {
    console.log(banner({ columns: terminal().columns }))
    return 0
  }
  if (command === "--help" || command === "-h" || command === "help") {
    if (process.stdout.isTTY) console.log(`${banner({ columns: Math.min(terminal().columns, 64) })}\n`)
    const header = fs.readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1)
    console.log(header.slice(0, header.findIndex((line) => !line.startsWith("//"))).map((l) => l.replace(/^\/\/ ?/, "")).join("\n"))
    return 0
  }
  return runHost(argv)
}

// `ghost continue`: a ghost session from another of your computers, through your account's session store, made a
// session of this computer's ghost with its history (packages/account/src/continue.js).
async function continueSession(args) {
  const user = userConfig()
  const account = accountConfig(user, { where: userConfigPath() })
  const token = () => accessToken({ configFile: userConfigPath() })
  return continueCommand(args, {
    store: account?.store ?? null,
    company: companyHere(user),
    token,
    folder: process.cwd(),
    history: (company) => historyClient({ store: account.store, company, token }),
    stateDir: path.join(stateHome, "ghost-shift"),
    progress: (text) => process.stderr.isTTY && process.stderr.write(`\r\x1b[K${text}`),
    log: (line) => (process.stderr.isTTY && process.stderr.write("\r\x1b[K"), console.log(line)),
    async importSession({ ref, row, turns, intro, folder, history }) {
      const host = opencodeHost()
      fs.mkdirSync(ROOT, { recursive: true })
      if (history) return importContinued({ ref, row, turns, folder, history }, { binary: host.binary, env: { ...process.env, OPENCODE_DB: path.join(ROOT, "ghost.db") }, lead: settings({ live: null, user }).model })
      const lead = settings({ live: null, user }).model?.split("/") ?? []
      const spec = {
        agent: agentId("lead"),
        model: lead.length > 1 ? { providerID: lead[0], id: lead.slice(1).join("/") } : null,
        permissions: askRules(permissionRules(getJob("lead").policy, { delegateTool: "delegate" })),
        sourceModel: null,
        metadata: { job: "lead", lane: null, mode: "ask", hardDenies: "deny", startedBy: "ghost", continues: { store: row.session_id, short: row.short_id } },
      }
      const first = turns.find((turn) => turn.role === "user")?.text.replace(/\s+/g, " ") ?? ""
      const body = importBody({ ref, tool: "ghost", title: `ghost · ${row.short_id} · ${first}`, folder, intro, turns, spec, updated: turns.at(-1)?.at ?? null })
      const importer = createImporter({ binary: host.binary, env: { ...process.env, OPENCODE_DB: path.join(ROOT, "ghost.db") } })
      try {
        const made = await importer.import(body)
        return { session: body.info.id, created: made.created }
      } finally {
        importer.stop()
      }
    },
  })
}

const ownHandoffKey = () => handoffKey(path.join(stateHome, "ghost-shift", "handoff")).key

// `ghost setup bromigos`: packages/account/src/computer.js.
function bromigosCommand(args) {
  return computerCommand(args, {
    configFile: userConfigPath(),
    readConfig: () => userConfig(),
    writeConfig: writeUserConfig,
    saveGateway: ({ url, key, store }) => setup({ url, key, store: store || defaultStore(), configFile: userConfigPath(), readConfig: () => userConfig() }),
    handoffKey: ownHandoffKey,
    // An account with no lab connects its own models, right here when there is someone to ask.
    ownAccounts: () => {
      if (!(process.stdin.isTTY && process.stdout.isTTY)) return console.log(OWN_ACCOUNTS), 0
      console.log("\nYou are signed in. Now connect your own models.")
      return accountsSetup([])
    },
  })
}

// `ghost handoff key --register`: this computer's key for every company you own.
async function registerKeyCommand(args) {
  if (args.length) return console.error("usage: ghost handoff key --register"), 2
  const account = accountConfig(userConfig(), { where: userConfigPath() })
  if (!account) return console.error("ghost: no session store set: run ghost setup bromigos"), 2
  const token = await accessToken({ configFile: userConfigPath() })
  if (!token) return console.error("ghost: not signed in to your Bromigos account: run ghost login"), 3
  const answer = await fetch(`${account.store}/v1/me`, { headers: { authorization: `Bearer ${token}` }, redirect: "error", signal: AbortSignal.timeout(15_000) })
  const companies = answer.ok ? ownedBy(await answer.json()) : []
  if (!companies.length) return console.error(answer.ok ? "ghost: you own no company there, so there is none to take this computer's key" : `ghost: the session store answered HTTP ${answer.status}`), 3
  const results = await registerHandoffKey({ store: account.store, token, key: ownHandoffKey(), companies })
  const words = { registered: "takes hand-offs from this computer now", kept: "takes hand-offs from this computer already", full: "has as many computers as it may", not_owner: "takes keys only from an owner", failed: "did not take the key" }
  for (const { company, status } of results) console.log(`${company}: ${words[status] ?? status}`)
  return results.every(({ status }) => ["registered", "kept"].includes(status)) ? 0 : 3
}

// `ghost setup accounts`: packages/providers/src/cli.js, with OpenCode doing the sign-ins (lib/private.js).
function accountsSetup(args) {
  const binary = opencodeHost().binary
  const env = { ...process.env, OPENCODE_DB: path.join(ROOT, "ghost.db") }
  fs.mkdirSync(ROOT, { recursive: true, mode: 0o700 })
  return accountsCommand(args, {
    readConfig: () => userConfig(),
    writeConfig: writeUserConfig,
    host: () => openHost({ binary, env }),
    claude: claudeNow,
    claudeSetup: (flags) => claudeSetup(flags, { readConfig: () => userConfig(), writeConfig: writeUserConfig }),
    localSetup: () => setupCommand(["--scan", "--no-doctor"]),
    gatewaySetup: (url) => setupCommand(["--gateway", url, "--no-doctor"]),
    gateway: () => gatewayUrl(),
    report: async () => {
      const named = serverNames(userConfig()).length
      const [lives, claude] = await Promise.all([named ? allLives().then((all) => all.lives) : gatewayUrl() ? gatewayModels().then(({ models }) => ({ [DEFAULT_SERVER]: models })) : {}, claudeNow()])
      const { plugins } = settings({ lives, live: lives[DEFAULT_SERVER] ?? null, claude })
      const options = plugins[0].options
      return resolveAll({ available: new Set(options.available ?? []), models: options.models, servers: Object.keys(options.servers ?? {}).filter((name) => name !== DEFAULT_SERVER), chains: options.fallover?.chains ?? {}, engines: enginesOf(claude) })
    },
  })
}

function writeUserConfig(next) {
  fs.mkdirSync(path.dirname(userConfigPath()), { recursive: true })
  fs.writeFileSync(`${userConfigPath()}.tmp`, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o644 })
  fs.renameSync(`${userConfigPath()}.tmp`, userConfigPath())
}

// Node and OpenCode read one extra CA file: with several private CAs (the gateway's and servers'), one
// bundle of them all in ghost's own folder.
function caBundle(files) {
  const bundle = path.join(ROOT, "servers-ca.pem")
  fs.mkdirSync(ROOT, { recursive: true })
  fs.writeFileSync(`${bundle}.tmp`, files.map((file) => fs.readFileSync(file, "utf8").trim()).join("\n") + "\n", { mode: 0o644 })
  fs.renameSync(`${bundle}.tmp`, bundle)
  return bundle
}

// ghost's look in the OpenCode it runs (packages/brand): the "ghost" theme in its config folder, chosen in
// OpenCode's TUI settings (cli.json) unless you chose a theme there yourself, which then stays yours.
function prepareLook(configDir) {
  const dir = path.join(configDir, "opencode")
  fs.mkdirSync(path.join(dir, "themes"), { recursive: true })
  const theme = `${JSON.stringify(opencodeTheme(), null, 2)}\n`
  const themeFile = path.join(dir, "themes", `${THEME_NAME}.json`)
  if ((fs.existsSync(themeFile) ? fs.readFileSync(themeFile, "utf8") : null) !== theme) {
    fs.writeFileSync(`${themeFile}.tmp`, theme)
    fs.renameSync(`${themeFile}.tmp`, themeFile)
  }
  const cliFile = path.join(dir, "cli.json")
  let cli = {}
  if (fs.existsSync(cliFile)) {
    try {
      cli = JSON.parse(fs.readFileSync(cliFile, "utf8"))
    } catch {
      return // a file with comments is yours to keep as it is
    }
  }
  if (cli?.theme?.name) return
  cli = { ...cli, theme: { ...(cli.theme ?? {}), name: THEME_NAME } }
  fs.writeFileSync(`${cliFile}.tmp`, `${JSON.stringify(cli, null, 2)}\n`, { mode: 0o600 })
  fs.renameSync(`${cliFile}.tmp`, cliFile)
}

// The ghost, on a terminal, while ghost asks your models what they serve: the screen OpenCode opens over it.
function splash(argv) {
  if (!process.stderr.isTTY || NO_SPLASH.has(argv[0])) return
  const term = terminal({ stream: process.stderr })
  process.stderr.write(`\n${banner({ term, columns: term.columns })}\n\n`)
}
// A start that waits says what for, once it has taken longer than most do.
async function waiting(argv, what, work) {
  const say = process.stderr.isTTY && !NO_SPLASH.has(argv[0])
  const timer = say ? setTimeout(() => process.stderr.write(`  ${painter(terminal({ stream: process.stderr }))("muted", `waiting for ${what}…`)}\n`), 1500) : null
  try {
    return await work
  } finally {
    clearTimeout(timer)
  }
}
const TAKES_VALUE = new Set(["--prompt", "-p", "--session", "-s", "--server", "--log-level", "--completions"])
const NO_MODEL_NEEDED = new Set(["mcp", "debug", "pair", "service", "auth", "models", "session", "stats", "api"])
const NO_SPLASH = new Set(["run", "serve", "mcp", "acp", "debug", "pair", "service", "auth", "models", "session", "stats", "api"])

// The session named on the command line: --session ID, --session=ID or -s ID.
const openedSession = (argv) => argv.map((arg, at) => (["-s", "--session"].includes(arg) ? argv[at + 1] : arg.match(/^--session=(.*)$/)?.[1])).find((id) => /^ses_[A-Za-z0-9_]{1,120}$/.test(id ?? "")) ?? null

// The folders with your own settings, which are not a repository's, wherever a session runs.
const ownSettings = () => [path.join(configHome, "opencode"), path.join(configHome, "ghost-shift"), ROOT]

// Whether this start loads the settings of the repository it is in (packages/trust): { load, folder }. On a
// terminal, ghost asks once; everywhere else the answer is no until `ghost trust --yes`, said in one line.
async function projectSettings(argv) {
  const onScreen = !NO_SPLASH.has(argv[0])
  const named = argv.filter((arg, at) => !arg.startsWith("-") && !TAKES_VALUE.has(argv[at - 1]) && fs.existsSync(arg)).at(-1)
  const folder = onScreen && named ? path.resolve(named) : process.cwd()
  const found = inspect(folder, { own: ownSettings() })
  const file = answersFile()
  let state = decide(found, file)
  if (state === "none") return { load: false, folder }
  if ((state === "new" || state === "changed") && onScreen && process.stdin.isTTY && process.stderr.isTTY) {
    const input = readline.createInterface({ input: process.stdin, output: process.stderr })
    const gone = new Promise((resolve) => input.once("close", () => resolve("")))
    const yes = await askTrust(found, { state, home, write: (text) => process.stderr.write(text), read: (question) => Promise.race([input.question(question).catch(() => ""), gone]) })
    input.close()
    // What was shown is what was answered: settings that changed while the question was open are asked about next time.
    const now = inspect(folder, { own: ownSettings() })
    if (found.digest && now.digest === found.digest) saveTrust(found, file, yes, { own: ownSettings() })
    state = yes && now.digest === found.digest ? "yes" : "no"
  }
  if (state === "yes") return { load: true, folder, root: found.root }
  const what = found.does.length ? summary(found.does) : "its settings"
  if (process.env.GHOST_SANDBOX) return (console.error(`ghost: left out this repository's own settings (${what}), as always in the sandbox`), { load: false, folder })
  console.error(`ghost: left out this repository's own settings${state === "changed" ? ", which changed since you said yes or no" : ""} (${what}). To see them and allow them: ghost trust`)
  // The terminal screen loads such a plugin by itself, whatever its server is told, so there is no safe way to open it.
  if (onScreen && found.screen) throw new Error(`this repository has a plugin for the terminal screen (${found.screen}), which can't be left out of it. ghost run works here; ghost trust --yes allows the plugin`)
  return { load: false, folder }
}

// `ghost --sandbox`: the session in a box, with the keys and the way out kept here (packages/box).
async function sandboxed({ argv, hosts, maxRequests, reads }, host) {
  if (process.env.GHOST_SANDBOX) throw new Error("this is the sandbox already")
  const { url, key, ca } = gatewayKey()
  const user = userConfig()
  // Accounts with an API key: the key is read here, from ghost.db, and stays outside (packages/box/src/accounts.js).
  const { keys, problem } = await accountKeys(path.join(ROOT, "ghost.db"), Object.keys(user.accounts ?? {}))
  // Plans (a ChatGPT sign-in, Copilot): their tokens stay outside too, fetched fresh for each request
  // (packages/box/src/plans.js).
  const db = path.join(ROOT, "ghost.db")
  const planRoutes = {}
  const left = []
  for (const id of Object.keys(user.accounts ?? {}).filter((id) => !keys[id])) {
    const signed = Object.hasOwn(PLANS, id) ? await activeSignIn(db, id) : null
    if (!signed || !isPlan(id, signed.value)) {
      left.push(id)
      continue
    }
    const moved = process.env.GHOST_TEST === "1" ? process.env[`GHOST_SANDBOX_ACCOUNT_URL_${id.toUpperCase().replace(/-/g, "_")}`] : null
    const test = moved && /^http:\/\/127\.0\.0\.1:\d+(\/|$)/.test(moved) ? moved.replace(/\/+$/, "") : null
    if (id === "openai") planRoutes["acct-openai"] = { url: test ?? "https://api.openai.com/v1", kind: "chatgpt", key: planToken({ db, plan: id, credential: signed.id, binary: host.binary }) }
    else {
      const endpoint = copilotEndpoint(signed.value.metadata ?? {})
      if (endpoint.why) {
        console.error(`ghost: Copilot is left out of the sandbox: ${endpoint.why}`)
        continue
      }
      planRoutes["acct-github-copilot"] = { url: test ?? endpoint.url, kind: "copilot", key: planToken({ db, plan: id, credential: signed.id, endpoint: endpoint.url, binary: host.binary }) }
    }
  }
  if (left.length && problem) console.error(`ghost: accounts left out of the sandbox (${left.join(", ")}): ${problem}`)
  else if (left.length) console.error(`ghost: ${left.join(", ")} ${left.length === 1 ? "has" : "have"} no sign-in the sandbox can use; left out`)
  const taken = namedServers().find((server) => server.name.startsWith("acct-"))
  if (taken) throw new Error(`--sandbox keeps the names that start with acct- for accounts, and a server of yours is called ${taken.name}`)
  const routes = Object.fromEntries([...(url ? [[DEFAULT_SERVER, { url, key, ca }]] : []), ...namedServers({ keys: true }).filter((server) => server.url).map(({ name, url, key, ca }) => [name, { url, key, ca }]), ...Object.entries(accountRoutes(keys)), ...Object.entries(planRoutes)])
  // The CC: rungs: on the sign-in made for the sandbox alone, in a Claude box of their own, checked in one first.
  const claude = async ({ conf, ghost, repository }) => {
    const own = claudeConfig(user)
    if (!own) return null
    // The program: named by a whole path, ~/..., or a bare name found on the absolute folders of PATH; never one from
    // the repository the session is for.
    if (own.command.includes("/") && !own.command.startsWith("/") && !own.command.startsWith("~/")) throw new Error(`ghost.json names Claude Code as ${own.command}; the sandbox takes a whole path (/...) or ~/...`)
    const trustedPath = (process.env.PATH ?? "").split(path.delimiter).filter((dir) => path.isAbsolute(dir)).join(path.delimiter)
    if (!own.sandbox) {
      console.error("ghost: the CC: rungs are left out of the sandbox: it needs a Claude sign-in of its own (ghost setup --claude --sandbox-sign-in)")
      return null
    }
    // The folder as it is now, held to: the same folder (by where it is and what it is on disk) at every start, and
    // still one made for the sandbox alone.
    // Placed as the check places it: the folder checked is the folder used.
    const folder = plannedFolder(own.sandbox)
    if (!folder) throw new Error(`${own.sandbox} is not a plain folder name`)
    const why = sandboxFolderWhy(own.sandbox, user)
    if (why) throw new Error(why)
    const stamp = (() => {
      const stat = fs.statSync(folder)
      return `${stat.dev}:${stat.ino}`
    })()
    // Your other Claude folders (your usual one is kept out always): never part of the program's files in a box.
    const kept = [["your Claude Code sign-ins", [...own.accounts.map((one) => accountFolder(one)), folder]]]
    // Before anything is run: the program, and every file it starts, is not one of the repository's.
    const inRepository = (file) => {
      const at = fs.realpathSync(file)
      const root = fs.realpathSync(repository)
      return at === root || at.startsWith(`${root}/`)
    }
    const chosen = trustedClaude(own.command, { within: repository, files: (file) => claudeProgram(file, { extra: kept }).files })
    if (chosen.why) throw new Error(chosen.why)
    // Before any Claude box: none of your Claude sign-ins is in what it would get from the computer.
    const signInsHere = [accountFolder("~/.claude"), ...own.accounts.map((one) => accountFolder(one)), folder].filter((one) => fs.existsSync(one))
    const exposed = signInExposed(signInsHere, [...automaticMounts(), ...claudeProgram(chosen.file, { extra: kept }).binds.map((bind) => bind[1])])
    if (exposed) throw new Error(`a Claude sign-in folder (${exposed}) is in what a Claude box would get`)
    const status = await claudeStatus({ command: chosen.file, accounts: [folder] }, { env: { ...process.env, PATH: trustedPath }, box: checkBox({ conf, ghost, extra: kept }), only: true })
    if (status.file && inRepository(status.file)) throw new Error("Claude Code would be a program in this repository; the sandbox doesn't run one from there")
    const signed = status.accounts?.find((one) => one.path === folder)
    if (!status.file || !status.chain) throw new Error(status.why ?? "Claude Code could not be checked")
    if (!signed?.ready) throw new Error(signed?.why ?? status.why ?? "the sandbox's sign-in does not work now")
    const recheck = () => {
      if (plannedFolder(own.sandbox) !== folder) return "the sandbox's sign-in folder moved"
      try {
        const stat = fs.statSync(folder)
        if (`${stat.dev}:${stat.ino}` !== stamp) return "the sandbox's sign-in folder changed"
      } catch {
        return "the sandbox's sign-in folder is gone"
      }
      return sandboxFolderWhy(own.sandbox, user)
    }
    return { file: status.file, identity: status.identity, chain: status.chain, folders: [folder], recheck, kept }
  }
  // Every Claude sign-in folder of yours, kept out of what the sandbox sees, whether or not the CC: rungs run there.
  const own = claudeConfig(user)
  const signIns = [accountFolder("~/.claude"), ...(own?.accounts ?? []).map((one) => accountFolder(one)), ...(own?.sandbox ? [accountFolder(own.sandbox)] : [])].filter((folder) => fs.existsSync(folder))
  return runSandboxed({ argv, cwd: process.cwd(), root: ROOT, routes, user, hosts, maxRequests, reads, ghost: fileURLToPath(new URL("..", import.meta.url)), binary: host.binary, claude, signIns })
}

// OpenCode with ghost's settings and environment: a session, or one of its own commands (`mcp auth`).
async function runHost(all, { session = true } = {}) {
  // Your Claude Code folders of ghost.json (plans, the sandbox's own) are kept out of --read like ~/.claude.
  const claudeFolders = (() => {
    const own = claudeConfig(userConfig())
    return own ? [["your Claude Code sign-ins", [...own.accounts, ...(own.sandbox ? [own.sandbox] : [])].map((folder) => accountFolder(folder))]] : []
  })()
  const box = session ? sandboxFlags(all, { say: (line) => console.error(line), extra: claudeFolders }) : { on: false, argv: all }
  const argv = box.argv
  const host = opencodeHost()
  if (box.on) {
    const herdr = session && !NO_SPLASH.has(argv[0]) && !(TYPED in process.env) ? herdrPane() : null
    const line = herdr ? showInHerdr({ at: herdr, events: null, label: "ghost · sandbox" }) : null
    return sandboxed(box, host).finally(() => line?.end())
  }
  const project = await projectSettings(argv)
  if (session) splash(argv)
  // Ask the gateway which models it has, so jobs only get models it serves; unreachable means list them all.
  // With named servers, ask each of them too, at once; one that does not answer starts out skipped.
  const named = namedServers({ keys: session })
  const lists = !session ? { live: null } : named.length ? await waiting(argv, "your model servers", allLives().then(({ lives, info }) => ({ lives, info }))) : gatewayUrl() ? await waiting(argv, `your model gateway (${new URL(gatewayUrl()).host})`, gatewayModels().then(({ models, info }) => ({ live: models, info }))) : { live: null }
  // The rules of the company whose folder the session is in (`ghost FOLDER` names another than this one).
  const sessionFolder = project.folder ?? process.cwd()
  if (session) {
    await waiting(argv, "your company's rules", companyRulesNow(sessionFolder))
    // A ghost that keeps running (the TUI, `ghost serve`) looks every 15 minutes and reads them again once the copy
    // is an hour old; its sessions read the file. A ghost.json that can't be read meanwhile changes nothing.
    setInterval(() => void companyRulesNow(sessionFolder).catch(() => null), 15 * 60_000).unref()
  }
  const claude = session ? await waiting(argv, "Claude Code's answer", claudeNow()) : null
  const config = prepareConfigHome({ ...lists, claude }, project)
  // No model of yours can play the Lead: say so and stop, rather than let OpenCode pick another model to answer. A
  // host that keeps running (`ghost serve`) stays up, and refuses each session until one can. A model you name
  // (-m) or a session you go back to (-c, -s) has its own.
  if (session && !config.model && !NO_MODEL_NEEDED.has(argv[0])) {
    const why = gatewayUrl() || serverNames(userConfig()).length ? "none of the models you connected can play the Lead now" : "no model is connected"
    console.error(`ghost: ${why}, so nothing was sent. Connect one:\n  ghost setup accounts          a plan (ChatGPT, Copilot) or an API key\n  ghost setup --scan            models on your own computers\n  ghost setup --gateway <url>   a gateway\n\`ghost doctor --models\` shows what each job runs on.`)
    if (argv[0] !== "serve" && !argv.some((arg) => /^(-m|--model|-c|--continue|-s|--session)(=|$)/.test(arg))) return 1
  }
  // Said before a run, and after a session on screen, whose first frame would cover it.
  const aside = session && !NO_MODEL_NEEDED.has(argv[0]) ? leadAside({ ...lists, claude, model: config.model }) : null
  if (aside && NO_SPLASH.has(argv[0])) console.error(`ghost: ${aside}`)
  // Where ghost's TUI plugin notes the session on screen when OpenCode quits (packages/brand epilogue.js).
  // A nonce of this run's own goes in the note, so a note left by an earlier ghost with the same pid is never trusted.
  let exitNote = session && process.stdout.isTTY ? path.join(process.env.XDG_RUNTIME_DIR || stateHome, "ghost-shift", `exit-${process.pid}.json`) : null
  const exitNonce = crypto.randomBytes(12).toString("hex")
  if (exitNote) {
    try {
      fs.rmSync(exitNote, { force: true })
    } catch {
      exitNote = null
    }
  }
  // Where ghost's screen notes an order you type yourself (packages/account said.js): only a screen of your own, never
  // one started inside another ghost.
  const typed = session && process.stdin.isTTY && process.stdout.isTTY && !NO_SPLASH.has(argv[0]) && !(TYPED in process.env) ? path.join(process.env.XDG_RUNTIME_DIR || stateHome, "ghost-shift", `typed-${process.pid}.json`) : ""
  if (typed) fs.rmSync(typed, { force: true })
  const onScreen = session && process.stdin.isTTY && process.stdout.isTTY && !NO_SPLASH.has(argv[0])
  // OpenCode's run ends with an error once any turn failed, also when ghost moved the session past a spent plan and it
  // finished there; the plugin notes that it did (adapters/opencode/lib/fallover.js).
  const runNote = argv[0] === "run" ? path.join(process.env.XDG_RUNTIME_DIR || stateHome, "ghost-shift", `run-${process.pid}.json`) : null
  if (runNote) fs.rmSync(runNote, { force: true })
  const env = { ...withoutKeys(), [TYPED]: typed, ...(runNote ? { GHOST_RUN_NOTE: runNote } : {}), ...(exitNote ? { GHOST_EXIT_NOTE: exitNote, GHOST_EXIT_NONCE: exitNonce } : {}), XDG_CONFIG_HOME: config.home, OPENCODE_CONFIG: config.file, OPENCODE_DB: path.join(ROOT, "ghost.db"), GHOST_OPENCODE_BIN: host.binary, GHOST_NODE: process.execPath, GHOST_RUN: argv[0] === "run" ? "1" : "", OPENCODE_DISABLE_AUTOUPDATE: "1",
    // A repository's settings load only after a yes, and only as they were then: nothing is read again while ghost runs.
    OPENCODE_DISABLE_FILEWATCHER: "1", OPENCODE_FILEWATCHER_DISABLE: "1", OPENCODE_CONFIG_PROJECT_DISABLE: project.load ? "0" : "1", OPENCODE_DISABLE_PROJECT_CONFIG: project.load ? "0" : "1", GHOST_PROJECT_ROOT: project.load ? project.root : "", GHOST_PROJECT_FOLDER: project.load ? project.folder : "",
    // The session the screen is opened for, which a program's message may be the first of (adapters/opencode/lib/engine.js).
    GHOST_OPENED: onScreen && openedSession(argv) ? JSON.stringify({ session: openedSession(argv), folder: sessionFolder }) : "",
    GHOST_SCREEN: onScreen ? "1" : "",
    GHOST_EVENTS: path.join(stateHome, "ghost-shift", "sessions"),
    ...(userConfig().opencodeModels?.length ? {} : { OPENCODE_DISABLE_FREE_MODELS: "1" }),
    // The token itself goes only to the plugin that sends your sessions; the sidebar is told one is in use, so it
    // never shows a kept sign-in's company in its place.
    ...((process.env.BROMIGOS_TOKEN || "").trim() ? { GHOST_ACCOUNT_PASTED: "1" } : {}),
    // Your ghost.json, by its own path: OpenCode's config folder is ghost's, and may link an older one.
    GHOST_USER_CONFIG: userConfigPath() }
  const { key, keyFrom, ca } = session ? gatewayKey() : gateway()
  // What the plugin holds: your own overrides in the environment, then each server's key under its name.
  const keys = Object.fromEntries(Object.entries(process.env).filter(([name]) => isKeyName(name)))
  keys.GHOST_GATEWAY_KEY = key || (keyFrom === "none" ? "none" : "")
  for (const server of named) keys[keyEnv(server.name)] = server.key || keys[keyEnv(server.name)] || "none"
  const routes = [
    ...(gatewayUrl() ? [{ provider: providerId(DEFAULT_SERVER), url: gatewayUrl(), key: keyEnv(DEFAULT_SERVER) }] : []),
    ...named.filter((server) => server.url).map((server) => ({ provider: providerId(server.name), url: server.url, key: keyEnv(server.name) })),
  ]
  const cas = [...new Set([env.NODE_EXTRA_CA_CERTS, ca, ...named.map((server) => server.ca)].filter(Boolean))]
  if (named.some((server) => server.ca) && cas.length > 1) env.NODE_EXTRA_CA_CERTS = caBundle(cas)
  else if (cas.length && !env.NODE_EXTRA_CA_CERTS) env.NODE_EXTRA_CA_CERTS = cas[0]
  const tickets = ticketsConfig(userConfig(), userConfigPath())
  if (tickets && !keys.GHOST_TICKETS_KEY) {
    const { key: ticketsKey } = readTicketsKey(tickets, { configFile: userConfigPath() })
    if (ticketsKey) keys.GHOST_TICKETS_KEY = ticketsKey
  }
  // Only a session loads the plugin that takes them; OpenCode's own commands (`mcp auth`) have no use for a key.
  const account = accountConfig(userConfig(), { where: userConfigPath() })
  const held = session ? await offerKeys({ keys, routes, addresses: { GHOST_TICKETS_KEY: tickets?.url ?? null, BROMIGOS_TOKEN: account?.store ?? null } }) : null
  if (held) env[OFFER] = held.offer
  prepareLook(env.XDG_CONFIG_HOME)
  // ghost's start screen from OpenCode's first frame: its TUI plugin in OpenCode's first pass, OpenCode's own footer
  // (its version) off. Your own TUI plugins and settings stay (packages/brand/src/tui-settings.js).
  const look = tuiSettings({ file: path.join(env.XDG_CONFIG_HOME, "opencode", "cli.json"), content: process.env.OPENCODE_CLI_CONFIG_CONTENT, adapter: path.join(HARNESS, "adapters", "opencode") })
  if (look) env.OPENCODE_CLI_CONFIG_CONTENT = look
  Object.assign(env, keptEnv(host.binary, env))
  if (argv[0] === "serve") return serveHost({ binary: host.binary, args: hostArgs(argv), env }).finally(() => held?.close())
  // `ghost run` is shown as ghost shows it (bin/run-view.mjs), unless OpenCode's own JSON was asked for.
  const viewed = argv[0] === "run" && !argv.some((arg, at) => arg === "--format=json" || (arg === "--format" && argv[at + 1] === "json"))
  // A screen of your own in a Herdr pane is in Herdr's list; one started inside another ghost is that one's.
  const herdr = onScreen && !(TYPED in process.env) ? herdrPane() : null
  const line = herdr ? showInHerdr({ at: herdr, events: env.GHOST_EVENTS, session: openedSession(argv) }) : null
  const offNote = line && exitNote ? followNote(exitNote, (text) => readNote(text, exitNonce), (session, title) => line.on(session, title), { opened: openedSession(argv) }) : null
  const child = spawn(host.binary, hostArgs(argv), { stdio: viewed ? ["inherit", "pipe", "pipe"] : "inherit", env })
  // OpenCode prints its steps and tools on stderr and the answers on stdout; each keeps its own stream.
  if (viewed) {
    const shared = sharedView()
    for (const [from, to] of [[child.stdout, process.stdout], [child.stderr, process.stderr]])
      from.pipe(runView({ term: terminal({ stream: to }), models: userConfig().models ?? {}, info: lists.info ?? null, shared })).pipe(to, { end: false })
  }
  // Ctrl-C belongs to OpenCode while it runs (it asks before it quits); the terminal sends it to ghost too.
  const keep = () => {}
  process.on("SIGINT", keep)
  let code = await new Promise((resolve) => child.on("exit", (code, signal) => resolve(code ?? (signal ? 1 : 0))))
  process.off("SIGINT", keep)
  held?.close()
  offNote?.()
  await line?.end()
  if (typed) fs.rmSync(typed, { force: true })
  if (runNote) {
    let ran = null
    try {
      ran = JSON.parse(fs.readFileSync(runNote, "utf8"))
      fs.rmSync(runNote, { force: true })
    } catch {}
    if (code === 1 && ran?.finished_on) {
      code = 0
      console.error(`ghost: a plan ran out on the way; the session finished on ${ran.finished_on}.`)
    }
  }
  // Back at the shell after a session: how to pick it up again, with ghost. The splash stays above it. OpenCode's own
  // epilogue (its wordmark, "Continue  opencode -s ...") was held back by ghost's TUI plugin; when it wasn't, and
  // ghost knows its lines, they are taken away first.
  let note = null
  if (exitNote) {
    try {
      note = readNote(fs.readFileSync(exitNote, "utf8"), exitNonce)
    } catch {}
    try {
      fs.rmSync(exitNote, { force: true })
    } catch {}
  }
  if (session && !NO_SPLASH.has(argv[0]) && process.stderr.isTTY) {
    const paint = painter(terminal({ stream: process.stderr }))
    const back = process.stdout.isTTY ? afterExit({ note, code, columns: process.stdout.columns }) : null
    if (back) process.stdout.write(back.erase)
    const lines = back ? [...(back.title ? [`  ${paint("muted", "Session ".padEnd(10))}${back.title}`] : []), `  ${paint("muted", "Continue".padEnd(10))}${paint("accent", `ghost -s ${back.session}`)}`, ""] : []
    process.stderr.write(`${lines.join("\n")}${lines.length ? "\n" : ""}${banner({ term: terminal({ stream: process.stderr }), size: "tiny" })}  ${paint("accent", "ghost -c")} ${paint("muted", "continues your last session")}\n`)
  }
  if (aside && !NO_SPLASH.has(argv[0])) console.error(`ghost: ${aside}`)
  return code
}

// Said once: how your Claude plan can take over from the ChatGPT plan the Lead runs on (packages/claude
// claudeBehindLead). A file in ghost's state folder keeps what was said; it goes when Claude is signed in, so a later
// sign-out is said again. Without a place to keep it, nothing is said rather than the same line at every start.
function leadAside({ claude, model, live = null, lives = null }) {
  if (process.env.GHOST_SANDBOX) return null
  const file = path.join(stateHome, "ghost-shift", "said-claude-behind-lead")
  try {
    if (claude?.ready) return fs.rmSync(file, { force: true }), null
    const user = withAccounts(withLead(userConfig()), { gateway: Boolean(gatewayUrl()), live: live ?? lives?.[DEFAULT_SERVER] ?? null, claude })
    const line = claudeBehindLead({ user, model, claude, chain: resolve("lead", { models: user.models ?? {}, chains: user.fallover?.chains ?? {} }).chain })
    if (!line || (fs.existsSync(file) && fs.readFileSync(file, "utf8") === line)) return null
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    fs.writeFileSync(file, line, { mode: 0o600 })
    return line
  } catch {
    return null
  }
}

// First of all: a key given in the environment does not stay readable in this process's /proc entry.
holdOwnKeys()
process.exitCode = await main(process.argv.slice(2)).catch((error) => (console.error(`ghost: ${error.message}`), 1))
