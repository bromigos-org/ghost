// One Agent Plugin: a folder with a `plugin.json` manifest at its root (Agent Plugins 1.0; its bundled
// skills/ and mcp.json are read by later work). This only reads: it writes no configuration, starts no
// server and runs nothing the plugin carries, so a plugin can be checked before anyone installs it.
//
// The manifest must be a JSON object with `name` (1-64 characters of a-z, 0-9 and -, no hyphen first or
// last, no "--", as Agent Skills names are) and `version` (a semantic version, such as 1.0.0). A manifest
// that breaks either is refused with a PluginError that says which file and why; nothing is guessed.

import fs from "node:fs"
import path from "node:path"

export const MANIFEST = "plugin.json"
export const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
export const MAX_NAME = 64
// semver.org's own pattern, 2.0.0.
export const VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/

export class PluginError extends Error {
  constructor(file, reason, options) {
    super(`${file}: ${reason}`, options)
    this.name = "PluginError"
    this.file = file
    this.reason = reason
  }
}

// The plugin in `dir`: { root, file, name, version, description, manifest }. Throws PluginError when the
// manifest is missing, is not JSON, or its name or version breaks the rules above.
export function readPlugin(dir) {
  const root = path.resolve(dir)
  const file = path.join(root, MANIFEST)
  let text
  try {
    text = fs.readFileSync(file, "utf8")
  } catch (error) {
    throw new PluginError(file, error.code === "ENOENT" ? `no ${MANIFEST} here` : `cannot be read (${error.code || error.message})`, { cause: error })
  }
  let manifest
  try {
    manifest = JSON.parse(text.replace(/^﻿/, ""))
  } catch (error) {
    throw new PluginError(file, `is not JSON (${error.message})`, { cause: error })
  }
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) throw new PluginError(file, "must hold a JSON object")
  const { name, version, description } = manifest
  if (typeof name !== "string" || !name) throw new PluginError(file, "needs a `name`")
  if (name.length > MAX_NAME || !NAME_RE.test(name)) throw new PluginError(file, `\`name\` "${name}" must be 1-${MAX_NAME} characters of a-z, 0-9 and single hyphens inside`)
  if (typeof version !== "string" || !version) throw new PluginError(file, "needs a `version`")
  if (!VERSION_RE.test(version)) throw new PluginError(file, `\`version\` "${version}" is not a semantic version such as 1.0.0`)
  if (description !== undefined && typeof description !== "string") throw new PluginError(file, "`description` must be text")
  return { root, file, name, version, description: description ?? "", manifest }
}
