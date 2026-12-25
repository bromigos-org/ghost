// `ghost context` and `ghost skills`: what a session gets from your other tools, and skills in and out.
//
//   ghost context [folder] [--json]        the instruction files and skills a session in the folder gets,
//                                          each with the tool it comes from, and what is wrong with a skill
//   ghost skills [folder] [--json]         the skills alone
//   ghost skills check <folder|zip>        check a skill against the Agent Skills specification
//   ghost skills add <folder|zip> [--project] [--claude] [--force]
//                                          copy a skill into ~/.agents/skills (Codex, Copilot, Cursor, Gemini
//                                          CLI and ghost find it there), with --claude into ~/.claude/skills
//                                          (Claude Code's own, which ghost reads too), with --project into the
//                                          project's. A skill with errors is refused unless --force
//   ghost skills pack <name|folder> [--out <file>]
//                                          a skill as a zip with its folder inside, the form Claude and ChatGPT
//                                          take an uploaded skill in
//   ghost skills lock <https://github.com/owner/repo> <folder> --commit <sha> [--name n] [--accept rule:file]
//                     [--note text] [--lock file]
//                                          pin a skill from a public repository into the lock: its digest, and
//                                          the licence its own files say (sync.js)
//   ghost skills sync [--lock file] [--check] [--claude] [--project] [--prune] [--force]
//                                          install the lock's skills, each only if its files, licence and safety
//                                          scan still match the lock

import fs from "node:fs"
import path from "node:path"
import { contextFor, listSkills, TOOLS } from "./index.js"
import { check, errorsOf, frontmatter } from "./skill.js"
import { readZip, writeZip } from "./zip.js"
import { LOCK_NAME, lockEntry, parseLock, syncLock } from "./sync.js"
import { PERMISSIVE } from "./licence.js"

export const CONTEXT_USAGE = "usage: ghost context [folder] [--json]"
export const SKILLS_USAGE = `usage: ghost skills [folder] [--json]
       ghost skills check <folder|zip>
       ghost skills add <folder|zip> [--project] [--claude] [--force]
       ghost skills pack <name|folder> [--out <file>]
       ghost skills lock <https://github.com/owner/repo> <folder> --commit <sha> [--name n] [--accept rule:file] [--note text] [--lock file]
       ghost skills sync [--lock file] [--check] [--claude] [--project] [--prune] [--force]`

const MAX_FILES = 500

function parse(args, valued = []) {
  const positional = []
  const flags = {}
  for (let i = 0; i < args.length; i++) {
    if (!args[i].startsWith("--")) positional.push(args[i])
    else if (valued.includes(args[i])) flags[args[i].slice(2)] = args[++i]
    else flags[args[i].slice(2)] = true
  }
  return { positional, flags }
}

// Where the company's rules a session reads came from, in a line or two: the company's central rules pages, read
// with your sign-in, and how fresh the copy is. `rules` is what reading them just now did (ghost.mjs companyRulesNow:
// { file, company, state, why, learned }), `row` the rules file listed, if any.
export function rulesLines(rules, row, now = Date.now()) {
  const learned = rules?.learned
  const several = learned && !learned.company && learned.companies?.length > 1 ? ` Your sign-in belongs to ${learned.companies.join(", ")}: name this folder's company in ghost.json "companyFolders" or "company" to have its rules here.` : ""
  if (!row) {
    if (!rules) return []
    if (rules.why === "not signed in") return ["  Your company's rules: not signed in, so none are read (ghost login)."]
    if (several) return [`  Your company's rules: none for this folder.${several}`]
    if (rules.state === "none") return [`  Your company's rules: ${rules.company} keeps no rules pages.`]
    if (learned && !learned.company) return [`  Your company's rules: none for this folder (${learned.why ?? "your sign-in belongs to no company"}).`]
    return []
  }
  let mtime = 0
  try {
    mtime = fs.statSync(row.path).mtimeMs
  } catch {}
  const company = rules?.company ?? path.basename(row.path, ".md")
  const from = `${company}'s central rules pages (company-rules), read with your sign-in`
  const why = rules?.why ? ` (${rules.why})` : ""
  const by = learned?.company ? `; this folder names no company, so it follows your sign-in's, ${learned.company}` : ""
  if (rules?.state === "none") return [`      ${company} keeps no rules pages (company-rules) yet${by}`]
  if (mtime <= 0) return [`      not read yet${why}: ghost reads them from ${from}${by}`]
  const minutes = Math.max(0, Math.round((now - mtime) / 60_000))
  const age = minutes < 1 ? "just now" : minutes < 120 ? `${minutes} min ago` : `${Math.round(minutes / 60)} h ago`
  if (rules?.state === "stale") return [`      from ${from}, ${age}; could not read them again now${why}${by}`]
  return [`      from ${from}, ${age}${by}`]
}

// env: { cwd, user, homes: { home, configHome, codexHome, claudeHome }, rules?, log, error }
export function contextCommand(args, env) {
  const { positional, flags } = parse(args)
  const folder = path.resolve(env.cwd, positional[0] ?? ".")
  const context = contextFor({ folder, user: env.user, env: env.homes })
  const skills = listSkills(context)
  const rulesRow = context.instructions.find((row) => row.from === "company") ?? null
  if (flags.json) {
    const rules = env.rules ? { company: env.rules.company ?? null, file: rulesRow?.path ?? null, state: env.rules.state, ...(env.rules.why ? { why: env.rules.why } : {}), ...(env.rules.learned ? { signedIn: { company: env.rules.learned.company, companies: env.rules.learned.companies } } : {}) } : null
    env.log(JSON.stringify({ folder, root: context.root, instructions: context.instructions, skills, added: context.add, ...(rules ? { rules } : {}) }, null, 2))
    return 0
  }
  const shown = shower(env.homes.home)
  env.log(`Instructions a session in ${shown(folder)} reads:`)
  if (!context.instructions.length) env.log("  none (an AGENTS.md in the project is the usual place)")
  for (const row of context.instructions) {
    env.log(`  ${shown(row.path)}  (${TOOLS[row.from] ?? row.from}${row.memory ? " memory" : ""}${row.by === "ghost" ? ", added by ghost" : ""})`)
    if (row.memory) env.log("      the project's memory index; the topic files it links sit beside it and are read when they apply")
    if (row === rulesRow) for (const line of rulesLines(env.rules, row)) env.log(line)
    if (row.twice) env.log("      this folder has an AGENTS.md too, so both are read; make one a link to the other to read it once")
  }
  if (!rulesRow) for (const line of rulesLines(env.rules, null)) env.log(line)
  env.log("")
  printSkills(skills, env, shown)
  return 0
}

export function skillsCommand(args, env) {
  const [verb, ...rest] = args
  if (verb === "check") return checkVerb(rest, env)
  if (verb === "add") return addVerb(rest, env)
  if (verb === "pack") return packVerb(rest, env)
  if (verb === "lock") return lockVerb(rest, env)
  if (verb === "sync") return syncVerb(rest, env)
  if (verb === "help" || verb === "--help") return env.log(SKILLS_USAGE), 0
  const { positional, flags } = parse(verb === "list" ? rest : args)
  const folder = path.resolve(env.cwd, positional[0] ?? ".")
  const skills = listSkills(contextFor({ folder, user: env.user, env: env.homes }))
  if (flags.json) env.log(JSON.stringify(skills, null, 2))
  else printSkills(skills, env, shower(env.homes.home))
  return 0
}

function shower(home) {
  return (file) => (home && (file === home || file.startsWith(`${home}${path.sep}`)) ? `~${file.slice(home.length)}` : file)
}

function printSkills(skills, env, shown) {
  env.log(skills.length ? `Skills (${skills.length}):` : "Skills: none yet (ghost skills add <folder|zip> adds one)")
  for (const skill of skills) {
    const errors = errorsOf(skill.problems).length
    const mark = errors ? "✗" : skill.problems.length ? "!" : "✓"
    env.log(`  ${mark} ${skill.name}  ${shown(path.dirname(skill.path))}  (${TOOLS[skill.from] ?? skill.from}${skill.scope === "project" ? ", this project" : ""})`)
    for (const problem of skill.problems) env.log(`      ${problem.level}: ${problem.text}`)
    if (skill.alsoIn.length) env.log(`      the same name is also in ${shown(path.dirname(skill.alsoIn[0]))}${skill.alsoIn.length > 1 ? ` and ${skill.alsoIn.length - 1} more` : ""}; the one above is listed (a project's wins over yours)`)
  }
}

// A skill to check or add, from a folder or a zip: { name, files: [{ name, data }], text, problems }.
// A zip may hold the skill's folder (name/SKILL.md, the usual upload form) or its files at the top.
export function loadSkill(source) {
  let files
  if (fs.statSync(source).isDirectory()) {
    files = []
    const walk = (dir, prefix) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (entry.name === ".git" || entry.name === "node_modules" || entry.name === ".DS_Store") continue
        const full = path.join(dir, entry.name)
        if (entry.isSymbolicLink()) throw new Error(`${prefix}${entry.name} is a link; a skill to share has only its own files`)
        if (entry.isDirectory()) walk(full, `${prefix}${entry.name}/`)
        else if (entry.isFile()) files.push({ name: `${prefix}${entry.name}`, data: fs.readFileSync(full) })
        if (files.length > MAX_FILES) throw new Error(`the skill has more than ${MAX_FILES} files`)
      }
    }
    walk(source, "")
    return finish(files, path.basename(path.resolve(source)))
  }
  files = readZip(fs.readFileSync(source))
  const tops = new Set(files.map((file) => file.name.split("/")[0]))
  if (!files.some((file) => file.name === "SKILL.md") && tops.size === 1) {
    const [top] = tops
    files = files.map((file) => ({ name: file.name.slice(top.length + 1), data: file.data })).filter((file) => file.name)
    return finish(files, top)
  }
  return finish(files, null)
}

function finish(found, folder) {
  const files = [...found.filter((file) => file.name === "SKILL.md"), ...found.filter((file) => file.name !== "SKILL.md")]
  const main = files.find((file) => file.name === "SKILL.md")
  if (!main) throw new Error("no SKILL.md at the skill's top (a skill is a folder with a SKILL.md in it)")
  const text = main.data.toString("utf8")
  const data = frontmatter(text)?.data ?? {}
  const name = typeof data.name === "string" && data.name ? data.name : folder
  return { name, files, text, problems: check(text, folder ?? name) }
}

function checkVerb(args, env) {
  const source = args[0] ? path.resolve(env.cwd, args[0]) : null
  if (!source) return env.error(SKILLS_USAGE), 2
  let skill
  try {
    skill = loadSkill(source)
  } catch (error) {
    return env.error(`ghost: ${error.message}`), 2
  }
  if (!skill.problems.length) env.log(`✓ ${skill.name}: follows the Agent Skills specification`)
  for (const problem of skill.problems) env.log(`${problem.level}: ${problem.text}`)
  return errorsOf(skill.problems).length ? 1 : 0
}

function addVerb(args, env) {
  const { positional, flags } = parse(args)
  if (!positional[0]) return env.error(SKILLS_USAGE), 2
  let skill
  try {
    skill = loadSkill(path.resolve(env.cwd, positional[0]))
  } catch (error) {
    return env.error(`ghost: ${error.message}`), 2
  }
  const errors = errorsOf(skill.problems)
  for (const problem of skill.problems) env.error(`${problem.level}: ${problem.text}`)
  if (errors.length && !flags.force) return env.error("ghost: not added; fix it, or add it anyway with --force"), 1
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(skill.name)) return env.error(`ghost: "${String(skill.name).slice(0, 80)}" cannot be a folder name`), 1
  const where = flags.claude ? ".claude" : ".agents"
  const base = flags.project ? path.join(contextFor({ folder: env.cwd, user: env.user, env: env.homes }).root, where, "skills") : path.join(env.homes.home, where, "skills")
  const target = path.join(base, skill.name)
  if (fs.existsSync(target) && !flags.force) return env.error(`ghost: ${shower(env.homes.home)(target)} is there already; --force replaces it`), 1
  const staging = `${target}.adding-${process.pid}`
  fs.rmSync(staging, { recursive: true, force: true })
  for (const file of skill.files) {
    const out = path.join(staging, ...file.name.split("/"))
    if (!out.startsWith(`${staging}${path.sep}`)) return env.error(`ghost: ${file.name} would land outside the skill's folder`), 1
    fs.mkdirSync(path.dirname(out), { recursive: true })
    fs.writeFileSync(out, file.data, { mode: file.name.startsWith("scripts/") ? 0o755 : 0o644 })
  }
  fs.rmSync(target, { recursive: true, force: true })
  fs.renameSync(staging, target)
  env.log(`added ${skill.name} to ${shower(env.homes.home)(target)}: ${flags.claude ? "Claude Code, ghost and Copilot find it there" : "ghost, Codex, Copilot, Cursor, Gemini CLI and other tools that read .agents/skills find it there (Claude Code does not: add it again with --claude for it)"}`)
  return 0
}

function packVerb(args, env) {
  const { positional, flags } = parse(args, ["--out"])
  const ref = positional[0]
  if (!ref) return env.error(SKILLS_USAGE), 2
  let folder = path.resolve(env.cwd, ref)
  if (!fs.existsSync(path.join(folder, "SKILL.md"))) {
    const found = listSkills(contextFor({ folder: env.cwd, user: env.user, env: env.homes })).find((skill) => skill.name === ref)
    if (!found) return env.error(`ghost: no skill named ${ref} here, and no folder with a SKILL.md (ghost skills lists them)`), 2
    folder = path.dirname(found.path)
  }
  let skill
  try {
    skill = loadSkill(folder)
  } catch (error) {
    return env.error(`ghost: ${error.message}`), 2
  }
  for (const problem of skill.problems) env.error(`${problem.level}: ${problem.text}`)
  const out = path.resolve(env.cwd, typeof flags.out === "string" ? flags.out : `${skill.name}.zip`)
  const top = path.basename(folder)
  fs.writeFileSync(out, writeZip(skill.files.map((file) => ({ name: `${top}/${file.name}`, data: file.data }))))
  env.log(`packed ${skill.name} (${skill.files.length} files) into ${shower(env.homes.home)(out)}`)
  return errorsOf(skill.problems).length ? 1 : 0
}


// The lock a command uses: --lock, else skills.lock.json in this folder, else ghost's own in its settings folder.
function lockPath(flags, env) {
  if (typeof flags.lock === "string") return path.resolve(env.cwd, flags.lock)
  const here = path.join(env.cwd, LOCK_NAME)
  if (fs.existsSync(here)) return here
  return path.join(env.homes.configHome ?? path.join(env.homes.home, ".config"), "ghost-shift", LOCK_NAME)
}

async function lockVerb(args, env) {
  const accept = []
  const rest = []
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--accept") accept.push(args[++i])
    else rest.push(args[i])
  }
  const { positional, flags } = parse(rest, ["--commit", "--name", "--note", "--lock"])
  if (positional.length !== 2 || typeof flags.commit !== "string") return env.error(SKILLS_USAGE), 2
  const file = lockPath(flags, env)
  let lock = { version: 1, allow: [...PERMISSIVE], skills: [] }
  try {
    if (fs.existsSync(file)) lock = parseLock(fs.readFileSync(file, "utf8"), file)
  } catch (error) {
    return env.error(`ghost: ${error.message}`), 2
  }
  let made
  try {
    made = await lockEntry({ source: positional[0], path: positional[1], commit: flags.commit, name: typeof flags.name === "string" ? flags.name : undefined, accept, note: typeof flags.note === "string" ? flags.note : undefined }, { fetchImpl: env.fetch, allow: lock.allow })
  } catch (error) {
    return env.error(`ghost: ${error.message}`), 2
  }
  const { entry, verdict } = made
  env.log(`${entry.name}: ${verdict.licence ?? "no licence"}${verdict.from ? ` (${verdict.from})` : ""}, digest ${entry.sha256.slice(0, 12)}`)
  for (const finding of verdict.findings) env.log(`  safety: ${finding.about}, ${finding.file}:${finding.line}: ${finding.text}`)
  if (!verdict.ok) {
    for (const reason of verdict.reasons) env.error(`  not locked: ${reason}`)
    return 1
  }
  lock.skills = [...lock.skills.filter((skill) => skill.name !== entry.name), entry].sort((a, b) => a.name.localeCompare(b.name))
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${JSON.stringify(lock, null, 2)}\n`)
  env.log(`locked ${entry.name} at ${entry.commit.slice(0, 12)} in ${shower(env.homes.home)(file)}; read every file of it before you sync it`)
  return 0
}

async function syncVerb(args, env) {
  const { positional, flags } = parse(args, ["--lock"])
  if (positional.length) return env.error(SKILLS_USAGE), 2
  const file = lockPath(flags, env)
  let lock
  try {
    lock = parseLock(fs.readFileSync(file, "utf8"), file)
  } catch (error) {
    return env.error(`ghost: ${error.code === "ENOENT" ? `no lock at ${shower(env.homes.home)(file)} (ghost skills lock makes one)` : error.message}`), 2
  }
  const where = flags.claude ? ".claude" : ".agents"
  const base = flags.project ? path.join(contextFor({ folder: env.cwd, user: env.user, env: env.homes }).root, where, "skills") : path.join(env.homes.home, where, "skills")
  const results = await syncLock(lock, base, { fetchImpl: env.fetch, check: Boolean(flags.check), force: Boolean(flags.force), prune: Boolean(flags.prune) })
  const shown = shower(env.homes.home)
  for (const result of results) {
    const mark = result.state === "refused" ? "✗" : "✓"
    env.log(`  ${mark} ${result.name}  ${result.state}${result.licence ? ` (${result.licence})` : ""}`)
    for (const reason of result.reasons) env.log(`      ${reason}`)
  }
  const refused = results.filter((result) => result.state === "refused").length
  env.log(`${flags.check ? "checked" : "synced"} ${results.length - refused} of ${lock.skills.length} into ${shown(base)}${refused ? `; ${refused} refused` : ""}`)
  return refused ? 1 : 0
}
