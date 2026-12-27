// A whole Agent Plugin package, read and checked in one call: its plugin.json (index.js), every skill in
// skills/ (each SKILL.md against the Agent Skills specification, ../../context/src/skill.js) and its mcp.json
// (each server as ../../mcp/src/plugin.js turns it into ghost.json's shape). This only reads: it writes no
// configuration, starts no server and runs nothing the plugin carries, so a plugin is judged before anything
// installs it. `ghost install` (install.js) reads a plugin through it.
//
// The folder is walked first, before any file in it is read: a link anywhere in it (plugin.json included), a
// thing that is neither file nor folder, or more than MAX_FILES files refuses the package, so a plugin cannot
// point the reader outside its own folder. Then the first fault refuses it with a PluginError that says which
// file and why; nothing is guessed.

import fs from "node:fs"
import path from "node:path"
import { PluginError, readPlugin } from "./index.js"
import { PLUGIN_MCP, pluginServers } from "../../mcp/src/plugin.js"
import { check, errorsOf } from "../../context/src/skill.js"

export const SKILLS = "skills"
export const MAX_FILES = 10_000
const SKIPPED = new Set([".git", ".DS_Store"])

// Every file of the plugin, relative to its root, with its mode: [{ name, full, mode }]. Throws PluginError on a
// link, on anything that is neither a file nor a folder, and past MAX_FILES files. Reads no file's contents.
export function filesOf(root) {
  const files = []
  const walk = (dir, prefix) => {
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch (error) {
      throw new PluginError(dir, `cannot be read (${error.code || error.message})`, { cause: error })
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (SKIPPED.has(entry.name)) continue
      const full = path.join(dir, entry.name)
      const name = `${prefix}${entry.name}`
      if (entry.isSymbolicLink()) throw new PluginError(full, "is a link; a plugin has only its own files")
      if (entry.isDirectory()) walk(full, `${name}/`)
      else if (entry.isFile()) files.push({ name, full, mode: fs.lstatSync(full).mode & 0o777 })
      else throw new PluginError(full, "is neither a file nor a folder")
      if (files.length > MAX_FILES) throw new PluginError(root, `has more than ${MAX_FILES} files`)
    }
  }
  walk(root, "")
  return files
}

// The skills the plugin carries: every folder right under skills/ with a SKILL.md (but .git and .DS_Store), checked. [{ name, file,
// problems }], problems as check() gives them. A plugin with no skills/ folder has none.
export function readSkills(root) {
  const dir = path.join(root, SKILLS)
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch (error) {
    if (error.code === "ENOENT") return []
    if (error.code === "ENOTDIR") throw new PluginError(dir, "must be a folder of skills", { cause: error })
    throw new PluginError(dir, `cannot be read (${error.code || error.message})`, { cause: error })
  }
  return entries
    // A folder the walk skips (filesOf) was never checked for links, so it is never a skill either.
    .filter((entry) => !SKIPPED.has(entry.name) && entry.isDirectory() && fs.existsSync(path.join(dir, entry.name, "SKILL.md")))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((entry) => {
      const file = path.join(dir, entry.name, "SKILL.md")
      let text
      try {
        text = fs.readFileSync(file, "utf8")
      } catch (error) {
        throw new PluginError(file, `cannot be read (${error.code || error.message})`, { cause: error })
      }
      return { name: entry.name, file, problems: check(text, entry.name) }
    })
}

// The plugin's mcp.json, parsed: { file, json }, or null when the plugin has no mcp.json. A file that holds
// JSON `null` is { file, json: null }, not a missing file: pluginServers refuses it as not an object.
export function readMcp(root) {
  const file = path.join(root, PLUGIN_MCP)
  let text
  try {
    text = fs.readFileSync(file, "utf8")
  } catch (error) {
    if (error.code === "ENOENT") return null
    throw new PluginError(file, `cannot be read (${error.code || error.message})`, { cause: error })
  }
  try {
    return { file, json: JSON.parse(text.replace(/^﻿/, "")) }
  } catch (error) {
    throw new PluginError(file, `is not JSON (${error.message})`, { cause: error })
  }
}

// The package in `dir`: { root, file, name, version, description, manifest, files, skills, mcp, warnings }.
//   files     [{ name, full, mode }] as filesOf gives them
//   skills    [{ name, file, problems }] as readSkills gives them
//   mcp       null with no mcp.json, else { file, json, servers }: servers in ghost.json's shape, resolved as if
//             the plugin ran from where it lies (`${PLUGIN_ROOT}` is `dir`; `${PLUGIN_DATA}` is options.data, or
//             `dir` too when none is given). `ghost install` resolves them again for the installed copy.
//   warnings  what does not refuse the package, as lines of text ("skill <name>: ...")
// options.brokenSkills: true keeps a skill that breaks the specification (its errors are in its problems and in
// warnings) instead of refusing the package, for `ghost install --force`.
// Throws PluginError naming the file and why when the folder, the manifest, a skill or mcp.json cannot be used.
export function readPluginPackage(dir, { brokenSkills = false, data } = {}) {
  const files = filesOf(path.resolve(dir))
  const plugin = readPlugin(dir)
  const skills = readSkills(plugin.root)
  const broken = skills.filter((skill) => errorsOf(skill.problems).length)
  if (broken.length && !brokenSkills)
    throw new PluginError(broken[0].file, `${errorsOf(broken[0].problems).map((p) => p.text).join("; ")}${broken.length > 1 ? ` (and ${broken.length - 1} more skills with errors)` : ""}`)

  const found = readMcp(plugin.root)
  let mcp = null
  if (found !== null) {
    const { file, json } = found
    let servers
    try {
      servers = pluginServers(json, { root: plugin.root, data: data ?? plugin.root, plugin: plugin.name, file })
    } catch (error) {
      // pluginServers says `<file>: <why>`; the PluginError keeps the file and the why apart.
      const reason = error.message.startsWith(`${file}: `) ? error.message.slice(file.length + 2) : error.message
      throw new PluginError(file, reason, { cause: error })
    }
    mcp = { file, json, servers }
  }

  const warnings = skills.flatMap((skill) => skill.problems.map((p) => `skill ${skill.name}: ${p.text}`))
  return { ...plugin, files, skills, mcp, warnings }
}
