// One Agent Skill: a folder with a SKILL.md, YAML frontmatter then Markdown (agentskills.io/specification).
// Read here with a small reader of our own for the frontmatter's top level, and checked against the
// specification's rules, so a skill that another tool would refuse is said to be so before it travels.
//
// The rules, from the specification: `name` 1-64 characters of a-z, 0-9 and -, no hyphen first or last, no
// "--", the same as its folder's name; `description` 1-1024 characters; `compatibility` at most 500;
// `metadata` a map of strings; `license` and `allowed-tools` (space-separated) optional; no other field.
// Clients may read more fields (OpenCode reads `slash`), so an unknown field is a warning, not an error.

export const FIELDS = new Set(["name", "description", "license", "compatibility", "metadata", "allowed-tools"])
export const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
export const MAX_NAME = 64
export const MAX_DESCRIPTION = 1024
export const MAX_COMPATIBILITY = 500
export const ADVISED_LINES = 500

// The frontmatter of a SKILL.md, or null with no frontmatter: { data, body }. Top-level `key: value` pairs,
// quoted or plain scalars, block scalars (| and >), and one level of nested map (for `metadata`). Anything
// else (lists, anchors) is kept as its raw text, which is enough to check and to carry a skill.
export function frontmatter(text) {
  const lines = String(text).replace(/^﻿/, "").replace(/\r\n/g, "\n").split("\n")
  if (lines[0].trim() !== "---") return null
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === "---")
  if (end < 0) return null
  const data = {}
  const head = lines.slice(1, end)
  for (let i = 0; i < head.length; i++) {
    const line = head[i]
    if (!line.trim() || line.trimStart().startsWith("#")) continue
    const match = /^([A-Za-z0-9_-]+):(?:\s+(.*)|\s*)$/.exec(line)
    if (!match) continue
    const [, key, rest = ""] = match
    const value = rest.trim()
    if (value === "|" || value === ">" || /^[|>][-+]?$/.test(value)) {
      const block = []
      while (i + 1 < head.length && (head[i + 1].startsWith(" ") || !head[i + 1].trim())) block.push(head[++i])
      const indent = Math.min(...block.filter((l) => l.trim()).map((l) => l.length - l.trimStart().length), Infinity)
      const body = block.map((l) => l.slice(Number.isFinite(indent) ? indent : 0))
      data[key] = (value.startsWith("|") ? body.join("\n") : body.join(" ").replace(/\s+/g, " ")).trim()
    } else if (value === "") {
      const nested = {}
      let any = false
      while (i + 1 < head.length && (head[i + 1].startsWith(" ") || !head[i + 1].trim())) {
        const inner = /^\s+([^:#][^:]*):\s*(.*)$/.exec(head[++i])
        if (inner) (nested[inner[1].trim()] = scalar(inner[2])), (any = true)
      }
      data[key] = any ? nested : ""
    } else data[key] = scalar(value)
  }
  return { data, body: lines.slice(end + 1).join("\n") }
}

function scalar(raw) {
  const value = raw.trim()
  if (value.length >= 2 && ((value[0] === '"' && value.at(-1) === '"') || (value[0] === "'" && value.at(-1) === "'"))) {
    const inner = value.slice(1, -1)
    return value[0] === "'" ? inner.replace(/''/g, "'") : inner.replace(/\\"/g, '"').replace(/\\n/g, "\n").replace(/\\\\/g, "\\")
  }
  return value.replace(/\s+#.*$/, "")
}

// What is wrong with a skill: [{ level: "error" | "warning", text }]. `folder` is the name of the folder the
// SKILL.md is in. An error means a tool following the specification may refuse it.
export function check(text, folder) {
  const found = []
  const error = (words) => found.push({ level: "error", text: words })
  const warn = (words) => found.push({ level: "warning", text: words })
  const parsed = frontmatter(text)
  if (!parsed) {
    error("SKILL.md has no frontmatter (a block between --- lines with name and description)")
    return found
  }
  const { data, body } = parsed
  const name = typeof data.name === "string" ? data.name : ""
  if (!name) error("no name")
  else {
    if (name.length > MAX_NAME) error(`the name is ${name.length} characters; at most ${MAX_NAME}`)
    if (!NAME_RE.test(name)) error(`the name "${name.slice(0, 80)}" may only have a-z, 0-9 and single hyphens, not first or last`)
    if (folder && name !== folder) error(`the name "${name.slice(0, 80)}" is not its folder's name "${folder}"`)
  }
  const description = typeof data.description === "string" ? data.description : ""
  if (!description) error("no description (it says what the skill does and when to use it)")
  else if (description.length > MAX_DESCRIPTION) error(`the description is ${description.length} characters; at most ${MAX_DESCRIPTION}`)
  if (typeof data.compatibility === "string" && data.compatibility.length > MAX_COMPATIBILITY) error(`compatibility is ${data.compatibility.length} characters; at most ${MAX_COMPATIBILITY}`)
  if ("metadata" in data && (typeof data.metadata !== "object" || data.metadata === null)) error("metadata is not a map of names to words")
  const other = Object.keys(data).filter((key) => !FIELDS.has(key))
  if (other.length) warn(`fields other tools may refuse: ${other.join(", ")}`)
  const lines = body.split("\n").length
  if (lines > ADVISED_LINES) warn(`SKILL.md is ${lines} lines; the specification advises under ${ADVISED_LINES}, with the rest in references/`)
  return found
}

export const errorsOf = (problems) => problems.filter((problem) => problem.level === "error")
