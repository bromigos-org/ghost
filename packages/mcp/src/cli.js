// `ghost mcp`: the MCP servers ghost hands to OpenCode, kept in ghost.json.
//
//   ghost mcp add <name> --url <url> [--header Name=Value]... [--scope "<scopes>"] [--client-id <id>]
//                        [--oauth-metadata <url>] [--no-oauth] [--protocol auto|legacy|2026-07-28]
//   ghost mcp add <name> [--env NAME=Value]... [--cwd <folder>] -- <command> [args...]
//   ghost mcp remove <name>
//   ghost mcp list                      the servers in ghost.json
//   ghost mcp trust <name>              read its tools' annotations once and keep the read-only ones, so read-only
//                                       jobs may call them (--read-only a,b names them yourself; --none clears)
//   ghost mcp auth <name>               sign in to a remote server (OpenCode's OAuth: CIMD, PKCE, iss checked)
//   ghost mcp logout <name>             forget that sign-in
//   ghost mcp serve [--add | --remove]  the other way round: ghost as a server for Claude Code and Codex (packages/talk)
//
// A header or variable value written as {env:NAME} is filled from your environment when ghost starts OpenCode,
// so the secret stays out of ghost.json.

import { readOnlyByAnnotations } from "../../jobs/src/tools.js"
import { describeServers, serversOf, warningsFor, withoutServer, withServer } from "./index.js"
import { listTools } from "./list.js"

export const MCP_USAGE = `usage: ghost mcp add <name> --url <url> [--header Name=Value]... [--scope "<scopes>"] [--client-id <id>]
                     [--oauth-metadata <url>] [--no-oauth] [--protocol auto|legacy|2026-07-28]
       ghost mcp add <name> [--env NAME=Value]... [--cwd <folder>] -- <command> [args...]
       ghost mcp remove <name>
       ghost mcp list
       ghost mcp trust <name> [--read-only tool,tool | --none]
       ghost mcp auth <name>
       ghost mcp logout <name>
       ghost mcp serve [--add [--once] | --remove]`

const VALUED = ["--url", "--header", "--env", "--scope", "--client-id", "--oauth-metadata", "--protocol", "--cwd"]
const REPEATED = new Set(["--header", "--env"])

function pair(text, flag) {
  const at = text.indexOf("=")
  if (at <= 0) throw new Error(`${flag} is Name=Value, e.g. ${flag === "--env" ? "TOKEN={env:MY_TOKEN}" : "Authorization=Bearer {env:MY_TOKEN}"}`)
  return [text.slice(0, at).trim(), text.slice(at + 1)]
}

// The server an `add` describes: { name, server }.
export function parseAdd(args) {
  const dash = args.indexOf("--")
  const own = dash === -1 ? args : args.slice(0, dash)
  const command = dash === -1 ? [] : args.slice(dash + 1)
  const flags = {}
  const rest = []
  let noOauth = false
  for (let i = 0; i < own.length; i++) {
    const arg = own[i]
    if (arg === "--no-oauth") noOauth = true
    else if (VALUED.includes(arg)) {
      const value = own[++i]
      if (value === undefined) throw new Error(`${arg} needs a value`)
      if (REPEATED.has(arg)) (flags[arg] ??= []).push(pair(value, arg))
      else flags[arg] = value
    } else if (arg.startsWith("--")) throw new Error(`unknown option ${arg}`)
    else rest.push(arg)
  }
  if (rest.length !== 1) throw new Error("name the server once: ghost mcp add <name> ...")
  const [name] = rest
  const url = flags["--url"]
  if (url && command.length) throw new Error("a server is either --url <url> or -- <command>, not both")
  if (!url && !command.length) throw new Error("give --url <url> for a remote server, or -- <command> for a local one")
  const protocol = flags["--protocol"] ? { protocol: flags["--protocol"] } : {}
  if (url) {
    if (flags["--env"] || flags["--cwd"]) throw new Error("--env and --cwd are for a local server")
    const oauthKeys = { scope: flags["--scope"], client_id: flags["--client-id"], auth_server_metadata_url: flags["--oauth-metadata"] }
    const oauth = Object.fromEntries(Object.entries(oauthKeys).filter(([, v]) => v !== undefined))
    if (noOauth && Object.keys(oauth).length) throw new Error("--no-oauth with an OAuth setting")
    return {
      name,
      server: {
        type: "remote",
        url,
        ...(flags["--header"] ? { headers: Object.fromEntries(flags["--header"]) } : {}),
        ...(noOauth ? { oauth: false } : Object.keys(oauth).length ? { oauth } : {}),
        ...protocol,
      },
    }
  }
  if (flags["--header"] || noOauth || flags["--scope"] || flags["--client-id"] || flags["--oauth-metadata"]) throw new Error("--header and the OAuth settings are for a remote server")
  return {
    name,
    server: {
      type: "local",
      command,
      ...(flags["--env"] ? { environment: Object.fromEntries(flags["--env"]) } : {}),
      ...(flags["--cwd"] ? { cwd: flags["--cwd"] } : {}),
      ...protocol,
    },
  }
}

// `ghost mcp trust`: which of a server's tools read-only jobs may call.
async function trust(args, io) {
  const name = args.find((arg, i) => !arg.startsWith("--") && args[i - 1] !== "--read-only")
  const at = args.indexOf("--read-only")
  const known = new Set(["--read-only", "--none"])
  const unknown = args.find((arg) => arg.startsWith("--") && !known.has(arg))
  if (!name || unknown || (at !== -1 && args.includes("--none"))) throw new Error(`usage: ghost mcp trust <name> [--read-only tool,tool | --none]${unknown ? ` (unknown option ${unknown})` : ""}`)
  const config = io.readConfig()
  const server = serversOf(config)[name]
  if (!server) throw new Error(`no MCP server named ${name} in ghost.json`)
  let readOnly
  if (args.includes("--none")) readOnly = []
  else if (at !== -1) {
    if (!args[at + 1] || args[at + 1].startsWith("--")) throw new Error("--read-only needs a list of tool names")
    readOnly = args[at + 1].split(",").map((t) => t.trim()).filter(Boolean)
  } else {
    const tools = await (io.listTools ?? listTools)(server)
    const read = readOnlyByAnnotations(tools)
    io.log(`${name} has ${tools.length} ${tools.length === 1 ? "tool" : "tools"}. By its own annotations:`)
    for (const tool of read.readOnly) io.log(`  read-only    ${tool}`)
    for (const tool of read.other) io.log(`  not counted  ${tool.name} (${tool.why})`)
    io.log("Annotations are the server's word. Trusting them lets read-only jobs call the tools above as read-only.")
    readOnly = read.readOnly
  }
  const { readOnlyTools, ...rest } = server
  io.writeConfig(withServer(config, name, readOnly.length ? { ...rest, readOnlyTools: readOnly } : rest))
  io.log(readOnly.length ? `kept: read-only jobs may call ${readOnly.join(", ")} on ${name}, and no other tool of ${name}` : `kept: read-only jobs call no tool of ${name}`)
  return 0
}

// Runs `ghost mcp <sub> ...`. io: { readConfig, writeConfig, configFile, log, error, runHost(argv) -> exit code }.
export async function mcpCommand(args, io) {
  const [sub, ...rest] = args
  try {
    if (sub === "add") {
      const { name, server } = parseAdd(rest)
      const config = io.readConfig()
      const had = name in serversOf(config)
      io.writeConfig(withServer(config, name, server))
      for (const warning of warningsFor(name, server)) io.error(`ghost: ${warning}`)
      io.log(`${had ? "replaced" : "added"} MCP server ${name} in ${io.configFile}`)
      if (server.type === "remote" && server.oauth !== false) io.log(`if it asks you to sign in: ghost mcp auth ${name}`)
      return 0
    }
    if (sub === "remove") {
      if (rest.length !== 1) throw new Error("usage: ghost mcp remove <name>")
      io.writeConfig(withoutServer(io.readConfig(), rest[0]))
      io.log(`removed MCP server ${rest[0]} from ${io.configFile}`)
      return 0
    }
    if (sub === "list") {
      const lines = describeServers(serversOf(io.readConfig()))
      io.log(lines.length ? `In ${io.configFile}:\n${lines.join("\n")}` : `No MCP servers in ${io.configFile} (ghost mcp add <name> ...).`)
      // OpenCode connects servers when a session first needs them, so its own `mcp list` is empty before then.
      io.log("Every session has these; a project's own opencode.json may add more, once you said yes to it (ghost trust). A session's screen shows whether each one connected.")
      return 0
    }
    if (sub === "trust") return await trust(rest, io)
    if (sub === "auth" || sub === "logout") return io.runHost(["mcp", sub, ...rest])
  } catch (error) {
    io.error(`ghost: ${error.message}`)
    return 2
  }
  io.error(MCP_USAGE)
  return 2
}
