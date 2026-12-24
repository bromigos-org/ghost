// Your instructions and skills from the other coding tools you use, in every ghost session.
//
// OpenCode, which runs ghost's sessions, reads by itself: AGENTS.md from the session's folder up to the
// project's root (git) and the AGENTS.md in its own settings folder; Agent Skills (agentskills.io) in
// .agents/skills and .claude/skills, in your home and in the project, and in its settings folder's skills/.
// ghost gives OpenCode a settings folder of its own, so it adds to the settings it writes:
//
//   instructions  your own, by absolute path: the first you have of OpenCode's AGENTS.md, Codex's
//                 AGENTS.override.md or AGENTS.md, Claude Code's CLAUDE.md, Copilot's
//                 copilot-instructions.md and Gemini CLI's GEMINI.md; and
//                 the name CLAUDE.md, which OpenCode looks for from the session's folder up to the project's
//                 root as it does AGENTS.md, so a project written for Claude Code reads the same in ghost. A
//                 CLAUDE.md that links to the AGENTS.md beside it is read once.
//   memory        Claude Code's memory for the project (its auto memory): MEMORY.md in
//                 ~/.claude/projects/<the folder's path, each character other than a letter or digit a "-">/memory/,
//                 for the session's folder or the nearest folder above it that has one, by absolute path. Claude
//                 Code loads that index into every session and reads the topic files it links when they apply;
//                 in ghost the same file is an instruction and its topic files sit beside it, read by path.
//   skills        the skill folders other tools keep that OpenCode does not read: your own OpenCode skills,
//                 Copilot's, Cursor's, Gemini CLI's and Windsurf's in your home (by absolute path), and their
//                 folders in the session's folder (.github/skills, .cursor/skills, .gemini/skills,
//                 .devin/skills, by name, so each session reads its own project's). Codex keeps its skills
//                 in .agents/skills, which OpenCode reads already.
//
//   plugins       the skills/ folder of every Agent Plugin you installed with `ghost install` (in ghost's own
//                 plugins folder, packages/plugins install.js), by absolute path; "skills": false leaves them out.
//
//   company rules your company's rules (its pages named company-rules-<topic>), as ghost last read them with your
//                 sign-in, for a session in one of its folders (packages/account rules.js).
//
// ghost.json "context": { "instructions": false }, { "memory": false }, { "companyRules": false } or { "skills": false } turns that part
// off ("instructions": false takes the memory with it); a list of
// paths instead adds those as well: "~/" is your home, and a bare name such as "GEMINI.md" is looked for
// as CLAUDE.md is. Nothing here is sent anywhere: OpenCode reads the files on this computer.

import fs from "node:fs"
import path from "node:path"
import { check, frontmatter } from "./skill.js"

export const TOOLS = { company: "your company's rules", opencode: "OpenCode", codex: "Codex", "claude-code": "Claude Code", copilot: "GitHub Copilot", cursor: "Cursor", gemini: "Gemini CLI", devin: "Windsurf (Devin Local)", plugin: "Agent Plugin", agents: "shared .agents folder", "agents-md": "AGENTS.md", ghost: "ghost.json" }

const isFile = (file) => {
  try {
    return fs.statSync(file).isFile()
  } catch {
    return false
  }
}
const isDir = (dir) => {
  try {
    return fs.statSync(dir).isDirectory()
  } catch {
    return false
  }
}

// Where each tool keeps things, for the person `env` describes: { home, configHome, codexHome, claudeHome }.
export function homes(env = {}) {
  const home = env.home
  return {
    home,
    configHome: env.configHome ?? path.join(home, ".config"),
    codexHome: env.codexHome ?? path.join(home, ".codex"),
    claudeHome: env.claudeHome ?? path.join(home, ".claude"),
  }
}

// The skills/ folders of the plugins installed in `pluginsDir`: one per plugin folder that has a plugin.json
// and a skills/ folder, by the plugin's folder name.
export function pluginSkillFolders(pluginsDir) {
  if (!pluginsDir) return []
  let entries
  try {
    entries = fs.readdirSync(pluginsDir, { withFileTypes: true })
  } catch {
    return []
  }
  return entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => path.join(pluginsDir, entry.name))
    .filter((dir) => isFile(path.join(dir, "plugin.json")) && isDir(path.join(dir, "skills")))
    .sort()
    .map((dir) => path.join(dir, "skills"))
}

// The project a folder is in: the nearest folder up with .git (a folder or a worktree's file), else itself.
export function projectRoot(folder) {
  let at = path.resolve(folder)
  for (;;) {
    if (fs.existsSync(path.join(at, ".git"))) return at
    const up = path.dirname(at)
    if (up === at) return path.resolve(folder)
    at = up
  }
}

// Claude Code's project folder name for a path: every character other than a letter or digit becomes "-"
// (/srv/work/app.v2 is -srv-work-app-v2).
export function claudeProjectSlug(folder) {
  return path.resolve(folder).replace(/[^A-Za-z0-9]/g, "-")
}

// Claude Code's memory index for a session in `folder`: MEMORY.md of the folder's own Claude Code project,
// else of the nearest folder above it that has one (a session started in a subfolder of where Claude Code
// runs). Null when there is none.
export function claudeMemory(folder, claudeHome) {
  let at = path.resolve(folder)
  for (;;) {
    const file = path.join(claudeHome, "projects", claudeProjectSlug(at), "memory", "MEMORY.md")
    if (isFile(file)) return file
    const up = path.dirname(at)
    if (up === at) return null
    at = up
  }
}

// The folders from the project's root down to `folder`, root first.
function chain(root, folder) {
  const out = [root]
  const rel = path.relative(root, path.resolve(folder))
  if (!rel || rel.startsWith("..")) return out
  let at = root
  for (const part of rel.split(path.sep)) out.push((at = path.join(at, part)))
  return out
}

const userPath = (entry, home) => (entry.startsWith("~/") ? path.join(home, entry.slice(2)) : entry)

const real = (file) => {
  try {
    return fs.realpathSync(file)
  } catch {
    return file
  }
}

// The skill folders ghost adds in the session's own folder, by name.
export const PROJECT_SKILLS = [
  ["copilot", ".github/skills"],
  ["cursor", ".cursor/skills"],
  ["gemini", ".gemini/skills"],
  ["devin", ".devin/skills"],
]

// `env` may also name `plugins`, the folder `ghost install` keeps Agent Plugins in.
// What a session in `folder` gets: { root, instructions: [{ path, from, by, scope, twice? }], skillFolders:
// [{ path, from, by, scope }], add: { instructions: [entry], skills: [entry] } }. `by` is "opencode" for
// what OpenCode reads by itself and "ghost" for what ghost adds; `add` is what goes in OpenCode's settings.
export function contextFor({ folder, user = {}, env = {} }) {
  const { home, configHome, codexHome, claudeHome } = homes(env)
  const wanted = user.context ?? {}
  const here = path.resolve(folder)
  const root = projectRoot(here)
  const folders = chain(root, here)
  const instructions = []
  const skillFolders = []
  const add = { instructions: [], skills: [] }
  const names = wanted.instructions === false ? [] : ["CLAUDE.md"]
  const extra = Array.isArray(wanted.instructions) ? wanted.instructions.filter((entry) => typeof entry === "string" && entry.trim()) : []
  for (const entry of extra) if (!entry.includes("/") && !names.includes(entry)) names.push(entry)

  if (wanted.instructions !== false) {
    const own = [
      ["opencode", path.join(configHome, "opencode", "AGENTS.md")],
      ["codex", path.join(codexHome, "AGENTS.override.md")],
      ["codex", path.join(codexHome, "AGENTS.md")],
      ["claude-code", path.join(claudeHome, "CLAUDE.md")],
      ["copilot", path.join(home, ".copilot", "copilot-instructions.md")],
      ["gemini", path.join(home, ".gemini", "GEMINI.md")],
    ].find(([, file]) => isFile(file))
    if (own) {
      instructions.push({ path: own[1], from: own[0], by: "ghost", scope: "user" })
      add.instructions.push(own[1])
    }
  }
  // Your company's rules, as ghost last read them from its pages (packages/account rules.js), for a folder of a company.
  if (wanted.instructions !== false && wanted.companyRules !== false) {
    const rules = env.rulesFor?.(here)
    if (rules && isFile(rules)) {
      instructions.push({ path: rules, from: "company", by: "ghost", scope: "company" })
      add.instructions.push(rules)
    }
  }
  if (wanted.instructions !== false && wanted.memory !== false) {
    const memory = claudeMemory(here, claudeHome)
    if (memory) {
      instructions.push({ path: memory, from: "claude-code", by: "ghost", scope: "project", memory: true })
      add.instructions.push(memory)
    }
  }
  for (const entry of extra.filter((entry) => entry.includes("/"))) {
    const file = userPath(entry, home)
    add.instructions.push(file)
    if (isFile(file)) instructions.push({ path: file, from: "ghost", by: "ghost", scope: "user" })
  }
  add.instructions.push(...names)
  for (const dir of folders) {
    const agents = path.join(dir, "AGENTS.md")
    const hasAgents = isFile(agents)
    if (hasAgents) instructions.push({ path: agents, from: "agents-md", by: "opencode", scope: "project" })
    for (const name of names) {
      const file = path.join(dir, name)
      if (!isFile(file) || (hasAgents && real(file) === real(agents))) continue
      const from = name === "CLAUDE.md" ? "claude-code" : name === "GEMINI.md" ? "gemini" : "ghost"
      instructions.push({ path: file, from, by: "ghost", scope: "project", ...(hasAgents ? { twice: true } : {}) })
    }
  }

  const seen = (dir) => skillFolders.some((row) => real(row.path) === real(dir))
  const native = (dir, from, scope) => isDir(dir) && !seen(dir) && skillFolders.push({ path: dir, from, by: "opencode", scope })
  const added = (dir, from, scope) => {
    if (wanted.skills === false || !isDir(dir)) return
    if (!seen(dir)) skillFolders.push({ path: dir, from, by: "ghost", scope })
    if (scope === "user") add.skills.push(dir)
  }
  native(path.join(home, ".agents", "skills"), "agents", "user")
  native(path.join(home, ".claude", "skills"), "claude-code", "user")
  added(path.join(configHome, "opencode", "skills"), "opencode", "user")
  added(path.join(configHome, "opencode", "skill"), "opencode", "user")
  added(path.join(home, ".copilot", "skills"), "copilot", "user")
  added(path.join(home, ".cursor", "skills"), "cursor", "user")
  added(path.join(home, ".gemini", "skills"), "gemini", "user")
  added(path.join(configHome, "devin", "skills"), "devin", "user")
  for (const dir of pluginSkillFolders(env.plugins)) added(dir, "plugin", "user")
  for (const dir of folders) {
    native(path.join(dir, ".agents", "skills"), "agents", "project")
    native(path.join(dir, ".claude", "skills"), "claude-code", "project")
    native(path.join(dir, ".opencode", "skills"), "opencode", "project")
  }
  if (wanted.skills !== false) {
    for (const [from, name] of PROJECT_SKILLS) {
      added(path.join(here, name), from, "project")
      add.skills.push(name)
    }
    for (const entry of Array.isArray(wanted.skills) ? wanted.skills : []) {
      if (typeof entry !== "string" || !entry.trim()) continue
      const dir = userPath(entry, home)
      if (path.isAbsolute(dir)) added(dir, "ghost", "user")
      else {
        add.skills.push(dir)
        if (isDir(path.join(here, dir)) && !seen(path.join(here, dir))) skillFolders.push({ path: path.join(here, dir), from: "ghost", by: "ghost", scope: "project" })
      }
    }
  }
  add.instructions = [...new Set(add.instructions)]
  add.skills = [...new Set(add.skills)]
  return { root, instructions, skillFolders, add }
}

// The skills in a skills folder: every SKILL.md at most three folders down.
export function skillFiles(dir, depth = 3) {
  const out = []
  const walk = (at, left) => {
    let entries
    try {
      entries = fs.readdirSync(at, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue
      const full = path.join(at, entry.name)
      if (!(entry.isDirectory() || (entry.isSymbolicLink() && isDir(full)))) continue
      if (isFile(path.join(full, "SKILL.md"))) out.push(path.join(full, "SKILL.md"))
      else if (left > 1) walk(full, left - 1)
    }
  }
  walk(dir, depth)
  return out
}

// One skill folder read and checked: { name, folder, path, description, problems }.
export function readSkill(skillFile) {
  const folder = path.basename(path.dirname(skillFile))
  let text = ""
  try {
    text = fs.readFileSync(skillFile, "utf8")
  } catch (error) {
    return { name: folder, folder, path: skillFile, description: "", problems: [{ level: "error", text: `unreadable: ${error.code ?? error.message}` }] }
  }
  const data = frontmatter(text)?.data ?? {}
  return { name: typeof data.name === "string" && data.name ? data.name : folder, folder, path: skillFile, description: typeof data.description === "string" ? data.description : "", problems: check(text, folder) }
}

// Every skill a session in the folder can use, project ones first: [{ ...readSkill, from, by, scope,
// alsoIn: [path] }]. A name in more than one place is listed once, at its project copy if there is one
// (the specification's advice: a project's skill wins over a person's), with the others in `alsoIn`.
export function listSkills(context) {
  const rows = []
  const ordered = [...context.skillFolders.filter((f) => f.scope === "project"), ...context.skillFolders.filter((f) => f.scope !== "project")]
  const byName = new Map()
  for (const where of ordered) {
    for (const file of skillFiles(where.path)) {
      const skill = { ...readSkill(file), from: where.from, by: where.by, scope: where.scope, alsoIn: [] }
      const first = byName.get(skill.name)
      if (first) first.alsoIn.push(file)
      else byName.set(skill.name, skill), rows.push(skill)
    }
  }
  return rows
}
