// `ghost setup accounts`: your own accounts, connected one at a time. It shows what is connected and what each kind
// needs, and does the sign-in through OpenCode (a browser or device code for ChatGPT and Copilot, a key typed
// where nobody sees it). Direct forms for scripts; with no terminal it prints those and stops.
//
// A key is read from the terminal without echo, or from standard input: never an argument, never printed, never in
// ghost.json. It is checked with the service it belongs to, which also says which models it may use.

import readline from "node:readline/promises"
import { promptHidden, readAll } from "../../gateway/src/index.js"
import { serverNames } from "../../servers/src/index.js"
import { ACCOUNTS, pickModels, withoutModel } from "./index.js"

export const USAGE = "usage: ghost setup accounts [--chatgpt [--device] | --copilot | --key openai|anthropic|gemini|openrouter | --claude | --forget <account>]"

// Where a key is checked, and the models its service lists for it.
const KEYS = {
  openai: { id: "openai", name: "OpenAI", url: "https://api.openai.com/v1/models", headers: (key) => ({ authorization: `Bearer ${key}` }), ids: (body) => body.data?.map((model) => model.id) },
  anthropic: { id: "anthropic", name: "Anthropic", url: "https://api.anthropic.com/v1/models?limit=1000", headers: (key) => ({ "x-api-key": key, "anthropic-version": "2023-06-01" }), ids: (body) => body.data?.map((model) => model.id) },
  gemini: { id: "google", name: "Gemini", url: "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000", headers: (key) => ({ "x-goog-api-key": key }), ids: (body) => body.models?.map((model) => model.name.replace(/^models\//, "")) },
  // OpenRouter lists its models to anyone; /key is what checks the key.
  openrouter: { id: "openrouter", name: "OpenRouter", url: "https://openrouter.ai/api/v1/key", headers: (key) => ({ authorization: `Bearer ${key}` }), ids: () => null },
}

// -> { serves: Set | null } or { problem }. Nothing here puts the key in a message.
export async function checkKey(kind, key, { fetchImpl = fetch } = {}) {
  const { name, url, headers, ids } = KEYS[kind]
  let answer
  try {
    answer = await fetchImpl(url, { headers: { accept: "application/json", ...headers(key) }, redirect: "error", signal: AbortSignal.timeout(20_000) })
  } catch {
    return { problem: `${name} did not answer, so the key was not checked and not kept. Check this computer is online and try again` }
  }
  if ([400, 401, 403].includes(answer.status)) return { problem: `${name} did not take this key (HTTP ${answer.status}); nothing was kept` }
  if (!answer.ok) return { problem: `${name} answered HTTP ${answer.status}; nothing was kept. Try again in a minute` }
  const list = ids(await answer.json().catch(() => ({})))
  return { serves: list?.length ? new Set(list) : null }
}

const picked = (picks) => {
  const first = (...names) => names.map((name) => picks[name]).find(Boolean)
  const [main, deep, small] = [first("main", "claude-deep", "gemini-main"), first("deep", "claude-deep", "gemini-deep"), first("small", "claude-small", "gemini-small")]
  return `${main} for most work${deep && deep !== main ? `, ${deep} for the hard jobs` : ""}${small && small !== main ? `, ${small} for small ones` : ""}`
}

// host(): a private OpenCode (adapters/opencode/lib/private.js openHost). report(): every job with the model it
// would run on now. claude(), claudeSetup, localSetup, gatewaySetup, gateway: what ghost setup already has for those.
export async function accountsCommand(args, {
  readConfig, writeConfig, host, report, claude, claudeSetup, localSetup, gatewaySetup, gateway = () => "", fetchImpl = fetch,
  input = process.stdin, output = process.stdout, env = process.env, log = (line) => console.log(line), error = (line) => console.error(line),
  ask = null, askHidden = (question) => promptHidden(question, { input }),
}) {
  const flag = (name) => args.includes(name)
  const value = (name) => (flag(name) ? args[args.indexOf(name) + 1] : null)
  const kind = value("--key")
  const gone = value("--forget")
  const acts = ["--chatgpt", "--copilot", "--key", "--claude", "--forget"].filter(flag)
  const known = new Set(["--chatgpt", "--device", "--copilot", "--key", "--claude", "--forget", "--lead"])
  const bad = args.some((arg, i) => !known.has(arg) && !["--key", "--forget"].includes(args[i - 1]))
  if (bad || acts.length > 1 || (flag("--key") && !Object.hasOwn(KEYS, kind ?? "")) || (flag("--forget") && !gone) || (flag("--device") && !flag("--chatgpt"))) return error(USAGE), 2
  const terminal = Boolean(input.isTTY && output.isTTY)
  if (flag("--claude")) return claudeSetup(flag("--lead") ? ["--claude", "--lead"] : ["--claude"])
  if (!acts.length && !terminal) {
    log("This needs a terminal to ask you. From a script, one at a time:")
    for (const line of ["ghost setup accounts --chatgpt --device", "ghost setup accounts --copilot", "ghost setup accounts --key openai < key-file      (or anthropic, gemini, openrouter)", "ghost setup --claude", "ghost setup --scan", "ghost setup --gateway <url>"]) log(`  ${line}`)
    return 2
  }

  let open = null
  const opencode = async () => (open ??= await host())
  // An account that is connected now: which of its models do what, kept in ghost.json.
  async function keep(id, serves = null) {
    const picks = pickModels(await (await opencode()).models(id), { serves })
    if (!Object.keys(picks).length) return error(`ghost: ${ACCOUNTS[id].name} is connected, but it lists no model ghost's jobs can use.`), 1
    const config = readConfig()
    writeConfig({ ...config, accounts: { ...(config.accounts ?? {}), [id]: picks } })
    log(`✓ ${ACCOUNTS[id].name} is connected: ${picked(picks)}.`)
    return 0
  }
  async function signIn(id, method) {
    const oc = await opencode()
    const before = (await oc.connected())[id]?.id
    const offered = (await oc.methods(id)).filter((entry) => entry.type === "oauth").map((entry) => entry.id)
    const pick = method === "device" ? (offered.find((name) => /headless|device/.test(name)) ?? null) : (offered[0] ?? null)
    if (!pick) return error(`ghost: this OpenCode has no ${method === "device" ? "device-code " : ""}sign-in for ${ACCOUNTS[id].name}.`), 1
    const code = await oc.signIn(id, pick)
    const now = (await oc.connected())[id]
    if (code !== 0 || !now || now.id === before) return error(`ghost: ${ACCOUNTS[id].name} was not connected; nothing changed.`), 1
    return keep(id)
  }
  async function saveKey(name) {
    const entry = KEYS[name]
    const key = (terminal ? await askHidden(`Your ${entry.name} API key (not shown): `) : await readAll(input)).trim()
    if (!key) return error("ghost: no key given; nothing changed."), 1
    const checked = await checkKey(name, key, { fetchImpl })
    if (checked.problem) return error(`ghost: ${checked.problem}.`), 1
    await (await opencode()).saveKey(entry.id, key)
    return keep(entry.id, checked.serves)
  }
  async function forget(name) {
    const id = name === "gemini" ? "google" : name === "chatgpt" ? "openai" : name === "copilot" ? "github-copilot" : name
    if (!Object.hasOwn(ACCOUNTS, id)) return error(`ghost: there is no account ${name}; one of ${Object.keys(ACCOUNTS).join(", ")}`), 2
    const credential = (await (await opencode()).connected())[id]
    if (credential) await open.forget(credential.id)
    const { accounts = {}, ...rest } = readConfig()
    delete accounts[id]
    writeConfig(Object.keys(accounts).length ? { ...rest, accounts } : rest)
    log(`✓ ${ACCOUNTS[id].name} is forgotten here.`)
    return 0
  }
  async function jobs() {
    const rows = await report()
    if (rows.every((row) => row.unavailable)) return log("Nothing is connected yet, so ghost has no model to run on."), rows
    const on = (job, lane) => rows.find((row) => row.job === job && (!lane || row.lane === lane))
    for (const [name, row] of [["The Lead", on("lead")], ["The Builder", on("builder", "standard")]]) log(row && !row.unavailable ? `${name} runs on ${row.model}${row.engine === "claude-code" ? " (your Claude Code)" : ""}.` : `${name} has no model yet.`)
    const line = withoutModel(rows)
    if (line) log(line)
    return rows
  }

  let lines = null
  const question = ask ?? (async (text) => {
    lines = readline.createInterface({ input, output })
    try {
      return (await lines.question(text)).trim()
    } finally {
      lines.close()
    }
  })
  try {
    if (acts.length) {
      const code = flag("--chatgpt") ? await signIn("openai", flag("--device") ? "device" : null) : flag("--copilot") ? await signIn("github-copilot") : flag("--forget") ? await forget(gone) : await saveKey(kind)
      if (code === 0) await jobs()
      return code
    }
    const device = Boolean(env.SSH_CONNECTION)
    for (;;) {
      const [config, linked, claudeNow] = [readConfig(), await (await opencode()).connected(), await claude()]
      const has = (id) => (config.accounts?.[id] && linked[id] ? "connected" : null)
      const keyed = Object.entries(KEYS).filter(([, entry]) => has(entry.id) && (entry.id !== "openai" || linked.openai.method === "key")).map(([, entry]) => entry.name)
      const servers = serverNames(config)
      const chatgpt = has("openai") && linked.openai.method !== "key"
      const menu = [
        ["ChatGPT", chatgpt ? "connected" : "your ChatGPT plan; you approve it in the browser", () => signIn("openai", device ? "device" : null)],
        ["GitHub Copilot", has("github-copilot") ?? "your Copilot plan; you approve a code on github.com", () => signIn("github-copilot")],
        ["An API key", keyed.length ? `connected: ${keyed.join(", ")}` : "OpenAI, Anthropic, Gemini or OpenRouter; billed for what you use", async () => {
          const name = (await question("Which one: openai, anthropic, gemini or openrouter? ")).toLowerCase()
          return Object.hasOwn(KEYS, name) ? saveKey(name) : (error("ghost: that is not one of them."), 1)
        }],
        ["Claude Code", claudeNow?.ready ? "connected" : claudeNow ? `off: ${claudeNow.why}` : "the claude program you installed and signed in to, on your own plan", () => claudeSetup(["--claude"])],
        ["Local models", servers.length ? `connected: ${servers.join(", ")}` : "Ollama, LM Studio or vLLM on your own computers; free", localSetup],
        ["A gateway", gateway() ? "connected" : "one address of your own that serves several models", async () => {
          const url = await question("Its address (https://.../v1): ")
          return /^https?:\/\/\S+$/.test(url) ? gatewaySetup(url) : (error("ghost: that is not an address."), 1)
        }],
      ]
      log("\nYour models. ghost uses only what you connect here, with your own accounts.\n")
      menu.forEach(([name, state], i) => log(`  ${i + 1}  ${name.padEnd(15)} ${state.startsWith("connected") ? "✓ " : ""}${state}`))
      const answer = await question("\nConnect which one (1 to 6), or Enter when you are done: ")
      if (!answer) break
      const chosen = menu[Number(answer) - 1]
      if (!chosen) {
        error("ghost: a number from 1 to 6, or Enter.")
        continue
      }
      await chosen[2]()
    }
    log("")
    const rows = await jobs()
    const ready = rows.some((row) => row.job === "lead" && !row.unavailable)
    if (ready) log("Ready: cd your-project && ghost")
    return ready ? 0 : 1
  } finally {
    open?.close()
  }
}
