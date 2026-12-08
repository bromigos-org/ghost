// `ghost setup --scan`: find the model servers on your own network, show what each serves, and keep the
// ones you name in ghost.json "servers". Asks one line per server; Enter keeps it under the name shown,
// "-" skips it, and the end of the input skips the rest (so a script can pipe its answers in).

import readline from "node:readline"
import { DEFAULT_SERVER, NAME } from "./index.js"
import { scan as scanNetwork, suggestName } from "./scan.js"

const trim = (url) => (url || "").trim().replace(/\/+$/, "")
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

// One line at a time from a stream, null at its end.
export function lineReader(input = process.stdin) {
  const lines = readline.createInterface({ input, terminal: false })[Symbol.asyncIterator]()
  return async () => {
    const next = await lines.next()
    return next.done ? null : next.value.trim()
  }
}

function hosts(args) {
  const found = []
  args.forEach((arg, i) => {
    if (arg === "--host") {
      const value = args[i + 1]
      if (!value || value.startsWith("--")) throw new Error("--host needs a name, such as desk or desk:8000")
      found.push(...value.split(",").map((part) => part.trim()).filter(Boolean))
    }
  })
  return found
}

// deps: { readConfig, writeConfig, configFile, log, error, prompt, ask, scan }
// Returns { code, kept: [names] }.
export async function scanCommand(args, { readConfig, writeConfig, log = console.log, error = console.error, prompt = (text) => process.stdout.write(text), ask = lineReader(), scan = scanNetwork, echo = !process.stdin.isTTY } = {}) {
  const asked = hosts(args)
  const mdns = !args.includes("--no-mdns")
  const where = [mdns ? "mDNS" : null, "this computer", ...asked].filter(Boolean).join(", ")
  if (!args.includes("--json")) log(`Looking for Ollama, LM Studio and vLLM on your own network (${where})...`)
  const { found, skipped } = await scan({ hosts: asked, mdns })
  if (args.includes("--json")) {
    log(JSON.stringify({ found, skipped }, null, 2))
    return { code: 0, kept: [] }
  }
  for (const skip of skipped) error(`skipped ${skip.host}: ${skip.why}`)
  if (!found.length) {
    log("found none. Is the server running and listening on the network (Ollama: OLLAMA_HOST=0.0.0.0; LM Studio: Serve on Local Network)? Name its computer with --host.")
    return { code: 1, kept: [] }
  }
  const config = readConfig()
  const servers = { ...(config.servers ?? {}) }
  const keptAt = new Map(Object.entries(servers).map(([name, entry]) => [trim(entry?.url), name]))
  const gatewayUrl = trim(config.gateway?.url)
  log(`found ${found.length}:`)
  found.forEach((server, i) => {
    const what = server.needsKey ? "asks for a key" : server.models.length ? `${plural(server.models.length, "model")} (${server.models.slice(0, 4).join(", ")}${server.models.length > 4 ? ", ..." : ""})` : "no models yet"
    const on = server.via === "this computer" ? "this computer" : server.host
    log(`  ${i + 1}. ${server.label} on ${on}, ${server.url}: ${what}`)
  })
  const taken = new Set(Object.keys(servers))
  const kept = []
  let open = true
  for (const [i, server] of found.entries()) {
    const url = trim(server.url)
    if (url === gatewayUrl) {
      log(`${i + 1} is already your gateway.`)
      continue
    }
    if (keptAt.has(url)) {
      log(`${i + 1} is already kept as ${keptAt.get(url)}.`)
      continue
    }
    if (server.needsKey) {
      log(`${i + 1} asks for a key: keep it with  ghost setup --server ${suggestName(server, taken)} --url ${server.url}`)
      continue
    }
    if (!open) continue
    const offer = suggestName(server, taken)
    let name
    for (;;) {
      prompt(`Keep ${i + 1} as [${offer}] (a name, Enter for the one shown, - to skip): `)
      const answer = await ask()
      // Piped answers are not shown by a terminal: show them, so the log reads like the conversation.
      if (echo && answer !== null) prompt(`${answer}\n`)
      if (answer === null) {
        open = false
        prompt("\n")
        break
      }
      name = answer === "" ? offer : answer
      if (name === "-") break
      if (name === DEFAULT_SERVER) error(`"${DEFAULT_SERVER}" is the gateway's own name; pick another.`)
      else if (!NAME.test(name)) error("A name is a lower-case word: letters, digits and hyphens, such as desk.")
      else if (taken.has(name)) error(`${name} is already a server in ghost.json; pick another.`)
      else break
    }
    if (!open || name === "-") continue
    servers[name] = { url: server.url, key: "none" }
    taken.add(name)
    kept.push({ name, server })
  }
  if (!kept.length) {
    log("kept none.")
    return { code: 0, kept: [] }
  }
  writeConfig({ ...readConfig(), servers })
  for (const { name, server } of kept) log(`kept ${name}: ${server.url}`)
  const example = kept.find(({ server }) => server.models.length)
  if (example) log(`Put a role on it in ghost.json "models", e.g.  "local-coder": "${example.name}/${example.server.models[0]}"`)
  return { code: 0, kept: kept.map(({ name }) => name) }
}
