// `ghost install <folder>`: an Agent Plugin installed for every ghost session.
//
//   ghost install <folder> [--force]
//
// The plugin is read and checked first (index.js reads plugin.json; ../../mcp/src/plugin.js its mcp.json; each
// skill in skills/ against the Agent Skills specification), and only when all of it holds is anything written:
//
//   - the plugin's files are copied into ghost's own plugins folder, <plugins>/<name>, so the folder you
//     installed from may move or go; a link inside the plugin is refused, as `ghost skills add` refuses one;
//   - its skills/ folder is then read by every session (packages/context adds it to OpenCode's settings);
//   - its MCP servers go into ghost.json "mcp.servers", each marked with the plugin's name, so every session
//     has them; they run as you, as any MCP server you add does.
//
// A plugin that is installed already is replaced only with --force; its old servers are taken out first. A
// server name you use already for a server of your own, or of another plugin, is refused: nothing is renamed.
// --force also installs skills that break the Agent Skills specification. Nothing is fetched and nothing the
// plugin carries is run here.

import fs from "node:fs"
import path from "node:path"
import { PluginError, readPlugin } from "./index.js"
import { serversOf, warningsFor, withServer } from "../../mcp/src/index.js"
import { PLUGIN_MCP, pluginServers } from "../../mcp/src/plugin.js"
import { check, errorsOf } from "../../context/src/skill.js"

export const INSTALL_USAGE = "usage: ghost install <plugin folder> [--force]"
const MAX_FILES = 10_000
const SKIPPED = new Set([".git", ".DS_Store"])

// Every file of the plugin, relative to its root, with its mode: [{ name, full, mode }]. Throws on a link.
function filesOf(root) {
  const files = []
  const walk = (dir, prefix) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (SKIPPED.has(entry.name)) continue
      const full = path.join(dir, entry.name)
      const name = `${prefix}${entry.name}`
      if (entry.isSymbolicLink()) throw new PluginError(full, "is a link; a plugin to install has only its own files")
      if (entry.isDirectory()) walk(full, `${name}/`)
      else if (entry.isFile()) files.push({ name, full, mode: fs.statSync(full).mode & 0o777 })
      else throw new PluginError(full, "is neither a file nor a folder")
      if (files.length > MAX_FILES) throw new PluginError(root, `has more than ${MAX_FILES} files`)
    }
  }
  walk(root, "")
  return files
}

// The skills the plugin carries: every folder right under skills/ with a SKILL.md, checked.
function skillsOf(root) {
  const dir = path.join(root, "skills")
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch (error) {
    if (error.code === "ENOENT") return []
    throw new PluginError(dir, `cannot be read (${error.code || error.message})`, { cause: error })
  }
  if (!fs.statSync(dir).isDirectory()) throw new PluginError(dir, "must be a folder of skills")
  return entries
    .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(dir, entry.name, "SKILL.md")))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((entry) => {
      const file = path.join(dir, entry.name, "SKILL.md")
      return { name: entry.name, file, problems: check(fs.readFileSync(file, "utf8"), entry.name) }
    })
}

function readMcp(root) {
  const file = path.join(root, PLUGIN_MCP)
  let text
  try {
    text = fs.readFileSync(file, "utf8")
  } catch (error) {
    if (error.code === "ENOENT") return { file, json: null }
    throw new PluginError(file, `cannot be read (${error.code || error.message})`, { cause: error })
  }
  try {
    return { file, json: JSON.parse(text.replace(/^﻿/, "")) }
  } catch (error) {
    throw new PluginError(file, `is not JSON (${error.message})`, { cause: error })
  }
}

// Installs the plugin in `source`. options: { pluginsDir, dataDir, readConfig, writeConfig, force }.
// Returns { plugin, target, data, skills, servers, replaced, warnings }. Throws (PluginError or Error) and
// writes nothing when any part of the plugin cannot be used.
export function installPlugin(source, { pluginsDir, dataDir, readConfig, writeConfig, force = false }) {
  const plugin = readPlugin(source)
  const files = filesOf(plugin.root)
  const skills = skillsOf(plugin.root)
  const broken = skills.filter((skill) => errorsOf(skill.problems).length)
  if (broken.length && !force)
    throw new PluginError(broken[0].file, `${errorsOf(broken[0].problems).map((p) => p.text).join("; ")}${broken.length > 1 ? ` (and ${broken.length - 1} more skills with errors)` : ""}; not installed: fix it, or install anyway with --force`)

  const target = path.join(path.resolve(pluginsDir), plugin.name)
  const data = path.join(path.resolve(dataDir), plugin.name)
  let had = null
  try {
    had = readPlugin(target)
  } catch {
    // Nothing installed there, or a copy whose manifest no longer reads: --force replaces either, and the
    // message below says only what it can.
  }
  if (fs.existsSync(target) && !force) throw new Error(`${plugin.name}${had ? ` ${had.version}` : ""} is installed already in ${target}; --force replaces it`)

  const mcp = readMcp(plugin.root)
  const servers = mcp.json === null ? {} : pluginServers(mcp.json, { root: target, data, plugin: plugin.name, file: mcp.file })

  const before = readConfig()
  const current = serversOf(before)
  for (const name of Object.keys(servers)) {
    const there = current[name]
    if (there && there.plugin !== plugin.name)
      throw new Error(`${mcp.file}: an MCP server named ${name} is in ghost.json already (${there.plugin ? `from plugin ${there.plugin}` : "one you added"}); not installed, nothing was changed`)
  }
  let next = { ...before }
  const mine = Object.keys(current).filter((name) => current[name]?.plugin === plugin.name)
  if (mine.length) {
    const kept = Object.fromEntries(Object.entries(current).filter(([name]) => !mine.includes(name)))
    next = { ...next, mcp: { ...next.mcp, servers: kept } }
    if (!Object.keys(kept).length) delete next.mcp.servers
    if (!Object.keys(next.mcp).length) delete next.mcp
  }
  for (const [name, server] of Object.entries(servers)) next = withServer(next, name, server)

  // Everything checked: copy beside the target, write ghost.json, then put the copy in place.
  fs.mkdirSync(path.dirname(target), { recursive: true })
  const staging = `${target}.installing-${process.pid}`
  fs.rmSync(staging, { recursive: true, force: true })
  try {
    fs.mkdirSync(staging)
    for (const file of files) {
      const out = path.join(staging, ...file.name.split("/"))
      fs.mkdirSync(path.dirname(out), { recursive: true })
      fs.copyFileSync(file.full, out)
      fs.chmodSync(out, file.mode)
    }
    if (Object.keys(servers).length || mine.length) writeConfig(next)
  } catch (error) {
    fs.rmSync(staging, { recursive: true, force: true })
    throw error
  }
  try {
    fs.rmSync(target, { recursive: true, force: true })
    fs.renameSync(staging, target)
  } catch (error) {
    fs.rmSync(staging, { recursive: true, force: true })
    if (Object.keys(servers).length || mine.length) writeConfig(before)
    throw error
  }
  fs.mkdirSync(data, { recursive: true })
  const warnings = [...broken.flatMap((skill) => errorsOf(skill.problems).map((p) => `skill ${skill.name}: ${p.text}`)), ...Object.entries(servers).flatMap(([name, server]) => warningsFor(name, server))]
  return { plugin, target, data, skills: skills.map((skill) => skill.name), servers, replaced: had, warnings }
}

// Runs `ghost install ...`. io: { cwd, pluginsDir, dataDir, readConfig, writeConfig, configFile, log, error }.
export function installCommand(args, io) {
  const unknown = args.find((arg) => arg.startsWith("-") && arg !== "--force")
  const folders = args.filter((arg) => !arg.startsWith("-"))
  if (unknown || folders.length !== 1) {
    io.error(`${INSTALL_USAGE}${unknown ? ` (unknown option ${unknown})` : ""}`)
    return 2
  }
  const source = path.resolve(io.cwd, folders[0])
  let done
  try {
    if (!fs.statSync(source, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`${source} is not a folder; give the plugin's folder, the one with plugin.json in it`)
    done = installPlugin(source, { ...io, force: args.includes("--force") })
  } catch (error) {
    io.error(`ghost: ${error.message}`)
    return 1
  }
  const { plugin, target, skills, servers, replaced, warnings } = done
  for (const warning of warnings) io.error(`ghost: ${warning}`)
  io.log(`${replaced ? `replaced ${plugin.name} ${replaced.version} with` : "installed"} ${plugin.name} ${plugin.version} in ${target}`)
  io.log(skills.length ? `  skills: ${skills.join(", ")} (every session reads them)` : "  skills: none")
  const names = Object.keys(servers)
  if (names.length) {
    io.log(`  MCP servers in ${io.configFile}:`)
    for (const [name, server] of Object.entries(servers)) io.log(`    ${name}\t${server.type === "local" ? server.command.join(" ") : server.url}`)
    io.log("  They run as you in every session, as any MCP server you add does: `ghost mcp list` shows them, `ghost mcp remove <name>` takes one out.")
  } else io.log("  MCP servers: none")
  io.log("Sessions you start from now on have them.")
  return 0
}
