import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { contextCommand, loadSkill, skillsCommand } from "../src/cli.js"
import { claudeMemory, claudeProjectSlug, contextFor, listSkills, projectRoot } from "../src/index.js"
import { check, frontmatter } from "../src/skill.js"
import { crc32, readZip, writeZip } from "../src/zip.js"
import { tempDir } from "../../../test/temp.js"

const skillText = (name, description = `Does ${name} things. Use it when ${name} comes up.`, more = "") => `---\nname: ${name}\ndescription: ${description}\n${more}---\n\n# ${name}\n\nSteps.\n`

function sandbox() {
  const top = tempDir("ghost-context-")
  const home = path.join(top, "home")
  const project = path.join(top, "work", "app")
  const put = (file, text) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, text))
  fs.mkdirSync(path.join(project, ".git"), { recursive: true })
  fs.mkdirSync(home, { recursive: true })
  const homes = { home, configHome: path.join(home, ".config"), codexHome: path.join(home, ".codex"), claudeHome: path.join(home, ".claude") }
  return { top, home, project, put, homes }
}

function capture() {
  const out = []
  const err = []
  return { out, err, log: (line) => out.push(line), error: (line) => err.push(line) }
}

test("frontmatter: plain, quoted and block values, and a nested metadata map", () => {
  const { data, body } = frontmatter(`---\nname: pdf-tools\ndescription: "Read PDFs: forms, tables"\nlicense: Apache-2.0\nmetadata:\n  author: example-org\n  version: "1.0"\ncompatibility: >\n  Needs python3\n  and poppler\n---\nBody line\n`)
  assert.deepEqual(data, { name: "pdf-tools", description: "Read PDFs: forms, tables", license: "Apache-2.0", metadata: { author: "example-org", version: "1.0" }, compatibility: "Needs python3 and poppler" })
  assert.equal(body.trim(), "Body line")
  assert.equal(frontmatter("# no frontmatter"), null)
})

test("check: the Agent Skills rules, errors and warnings", () => {
  assert.deepEqual(check(skillText("pdf-tools"), "pdf-tools"), [])
  const texts = (problems) => problems.map((p) => `${p.level}: ${p.text}`)
  assert.match(texts(check(skillText("PDF_Tools"), "PDF_Tools")).join("\n"), /error: the name "PDF_Tools" may only have a-z/)
  assert.match(texts(check(skillText("a--b"), "a--b")).join("\n"), /error: the name "a--b"/)
  assert.match(texts(check(skillText("-a"), "-a")).join("\n"), /error/)
  assert.match(texts(check(skillText("pdf"), "pdf-tools")).join("\n"), /error: the name "pdf" is not its folder's name "pdf-tools"/)
  assert.match(texts(check(skillText("x".repeat(65)), "x".repeat(65))).join("\n"), /65 characters; at most 64/)
  assert.match(texts(check(skillText("pdf", "d".repeat(1025)), "pdf")).join("\n"), /description is 1025 characters/)
  assert.match(texts(check("---\nname: pdf\n---\n", "pdf")).join("\n"), /error: no description/)
  assert.match(texts(check(skillText("pdf", undefined, "slash: true\nargument-hint: x\n"), "pdf")).join("\n"), /warning: fields other tools may refuse: slash, argument-hint/)
  assert.match(texts(check("no frontmatter", "pdf")).join("\n"), /error: SKILL.md has no frontmatter/)
  assert.match(texts(check(skillText("pdf") + "line\n".repeat(600), "pdf")).join("\n"), /warning: SKILL.md is \d+ lines/)
})

test("zip: what is written reads back the same, and unsafe archives are refused", () => {
  assert.equal(crc32(Buffer.from("123456789")), 0xcbf43926)
  const files = [{ name: "pdf/SKILL.md", data: Buffer.from(skillText("pdf")) }, { name: "pdf/scripts/run.sh", data: Buffer.from("echo hi\n".repeat(50)) }]
  const zip = writeZip(files)
  assert.deepEqual(writeZip(files), zip, "the same skill packs to the same bytes")
  assert.deepEqual(readZip(zip).map((f) => [f.name, f.data.toString()]), files.map((f) => [f.name, f.data.toString()]))
  assert.throws(() => readZip(writeZip([{ name: "../evil", data: Buffer.from("x") }])), /outside its folder/)
  assert.throws(() => readZip(writeZip([{ name: "/etc/x", data: Buffer.from("x") }])), /outside its folder/)
  assert.throws(() => readZip(Buffer.from("not a zip at all, just words")), /not a zip/)
  const broken = Buffer.from(zip)
  broken[50] ^= 0xff
  assert.throws(() => readZip(broken), /damaged|invalid|unexpected/i)
})

test("contextFor: your own instructions, CLAUDE.md where a project has it, and other tools' skill folders", () => {
  const { home, project, put, homes } = sandbox()
  put(path.join(homes.codexHome, "AGENTS.md"), "codex prefs")
  put(path.join(homes.claudeHome, "CLAUDE.md"), "claude prefs")
  put(path.join(project, "AGENTS.md"), "project rules")
  put(path.join(project, "pkg", "CLAUDE.md"), "package notes")
  put(path.join(home, ".copilot", "skills", "review", "SKILL.md"), skillText("review"))
  put(path.join(project, ".github", "skills", "deploy", "SKILL.md"), skillText("deploy"))
  put(path.join(project, ".agents", "skills", "test-runner", "SKILL.md"), skillText("test-runner"))
  const ctx = contextFor({ folder: path.join(project, "pkg"), env: homes })
  assert.equal(ctx.root, project)
  assert.deepEqual(ctx.instructions.map((r) => [path.relative(home, r.path) || r.path, r.from, r.by]), [
    [".codex/AGENTS.md", "codex", "ghost"],
    [path.join("..", "work", "app", "AGENTS.md"), "agents-md", "opencode"],
    [path.join("..", "work", "app", "pkg", "CLAUDE.md"), "claude-code", "ghost"],
  ])
  assert.deepEqual(ctx.add.instructions, [path.join(homes.codexHome, "AGENTS.md"), "CLAUDE.md"])
  assert.deepEqual(ctx.add.skills, [path.join(home, ".copilot", "skills"), ".github/skills", ".cursor/skills", ".gemini/skills", ".devin/skills"])
  // Started at the project's root, the project's .github/skills is read.
  const names = listSkills(contextFor({ folder: project, env: homes })).map((s) => [s.name, s.from, s.scope])
  assert.deepEqual(names, [["test-runner", "agents", "project"], ["deploy", "copilot", "project"], ["review", "copilot", "user"]])
})

test("contextFor: OpenCode's own AGENTS.md comes first; a CLAUDE.md linked to AGENTS.md is read once; off switches", () => {
  const { project, put, homes } = sandbox()
  put(path.join(homes.configHome, "opencode", "AGENTS.md"), "mine")
  put(path.join(homes.claudeHome, "CLAUDE.md"), "claude prefs")
  put(path.join(project, "AGENTS.md"), "rules")
  fs.symlinkSync("AGENTS.md", path.join(project, "CLAUDE.md"))
  const ctx = contextFor({ folder: project, env: homes })
  assert.equal(ctx.instructions[0].path, path.join(homes.configHome, "opencode", "AGENTS.md"))
  assert.equal(ctx.instructions.filter((r) => r.path.endsWith("CLAUDE.md")).length, 0)
  fs.rmSync(path.join(project, "CLAUDE.md"))
  put(path.join(project, "CLAUDE.md"), "different")
  assert.equal(contextFor({ folder: project, env: homes }).instructions.find((r) => r.path.endsWith("CLAUDE.md")).twice, true)
  const off = contextFor({ folder: project, env: homes, user: { context: { instructions: false, skills: false } } })
  assert.deepEqual(off.add, { instructions: [], skills: [] })
  const more = contextFor({ folder: project, env: homes, user: { context: { instructions: ["GEMINI.md", "~/notes/me.md"], skills: ["~/my-skills", "tools/skills"] } } })
  assert.deepEqual(more.add.instructions, [path.join(homes.configHome, "opencode", "AGENTS.md"), path.join(homes.home, "notes", "me.md"), "CLAUDE.md", "GEMINI.md"])
  assert.ok(more.add.skills.includes("tools/skills"))
  assert.equal(projectRoot(path.join(project, "a", "b")), project)
})

test("ghost context and ghost skills print what a session gets", () => {
  const { project, put, homes } = sandbox()
  put(path.join(project, "AGENTS.md"), "rules")
  put(path.join(project, ".claude", "skills", "Bad_Name", "SKILL.md"), skillText("Bad_Name"))
  put(path.join(homes.home, ".agents", "skills", "notes", "SKILL.md"), skillText("notes"))
  const io = capture()
  assert.equal(contextCommand([project], { cwd: project, user: {}, homes, ...io }), 0)
  const text = io.out.join("\n")
  assert.match(text, /AGENTS\.md {2}\(AGENTS\.md\)/)
  assert.match(text, /✗ Bad_Name/)
  assert.match(text, /error: the name "Bad_Name"/)
  assert.match(text, /✓ notes {2}~\/\.agents\/skills\/notes/)
  const json = capture()
  skillsCommand(["--json"], { cwd: project, user: {}, homes, ...json })
  assert.deepEqual(JSON.parse(json.out.join("\n")).map((s) => s.name), ["Bad_Name", "notes"])
})

test("ghost skills add, pack and check: a folder or a zip in, a zip with the folder inside out", () => {
  const { top, project, put, homes } = sandbox()
  const source = path.join(top, "incoming", "pdf-tools")
  put(path.join(source, "SKILL.md"), skillText("pdf-tools"))
  put(path.join(source, "references", "forms.md"), "how forms work")
  const io = capture()
  const env = { cwd: project, user: {}, homes, ...io }
  assert.equal(skillsCommand(["add", source], env), 0)
  const added = path.join(homes.home, ".agents", "skills", "pdf-tools")
  assert.equal(fs.readFileSync(path.join(added, "references", "forms.md"), "utf8"), "how forms work")
  assert.equal(skillsCommand(["add", source], env), 1, "it is there already")
  assert.match(io.err.at(-1), /--force replaces it/)
  assert.equal(skillsCommand(["add", source, "--project", "--claude"], env), 0)
  assert.ok(fs.existsSync(path.join(project, ".claude", "skills", "pdf-tools", "SKILL.md")))

  const zipFile = path.join(top, "pdf-tools.zip")
  assert.equal(skillsCommand(["pack", "pdf-tools", "--out", zipFile], env), 0)
  assert.deepEqual(readZip(fs.readFileSync(zipFile)).map((f) => f.name), ["pdf-tools/SKILL.md", "pdf-tools/references/forms.md"])
  const loaded = loadSkill(zipFile)
  assert.equal(loaded.name, "pdf-tools")
  assert.deepEqual(loaded.problems, [])
  // A zip with SKILL.md at its top (no folder) reads too.
  const flat = path.join(top, "flat.zip")
  fs.writeFileSync(flat, writeZip([{ name: "SKILL.md", data: Buffer.from(skillText("flat-one")) }]))
  assert.equal(skillsCommand(["check", flat], env), 0)

  const bad = path.join(top, "incoming", "Bad")
  put(path.join(bad, "SKILL.md"), skillText("Bad"))
  assert.equal(skillsCommand(["check", bad], env), 1)
  assert.equal(skillsCommand(["add", bad], env), 1)
  assert.match(io.err.at(-1), /not added/)
  assert.equal(skillsCommand(["add", path.join(top, "nothing-here.zip")], env), 2)
})

test("contextFor: Claude Code's memory for the project, from its folder or the nearest one above with memory", () => {
  const { project, put, homes } = sandbox()
  assert.equal(claudeProjectSlug("/srv/work/app.v2"), "-srv-work-app-v2")
  assert.equal(claudeMemory(project, homes.claudeHome), null)
  assert.equal(contextFor({ folder: project, env: homes }).instructions.some((r) => r.memory), false)
  const parent = path.dirname(project)
  const index = path.join(homes.claudeHome, "projects", claudeProjectSlug(parent), "memory", "MEMORY.md")
  put(index, "# Memory index\n- [Ship small](ship-small.md)\n")
  put(path.join(path.dirname(index), "ship-small.md"), "Ship small changes.")
  const ctx = contextFor({ folder: path.join(project, "pkg"), env: homes })
  const row = ctx.instructions.find((r) => r.memory)
  assert.deepEqual(row, { path: index, from: "claude-code", by: "ghost", scope: "project", memory: true })
  assert.ok(ctx.add.instructions.includes(index), "OpenCode gets it by absolute path")
  assert.equal(ctx.add.instructions.filter((entry) => entry.includes("ship-small")).length, 0, "topic files are read on demand, not loaded")
  const own = path.join(homes.claudeHome, "projects", claudeProjectSlug(project), "memory", "MEMORY.md")
  put(own, "# The app's own memory\n")
  assert.equal(contextFor({ folder: project, env: homes }).instructions.find((r) => r.memory).path, own, "the folder's own memory wins")
  assert.equal(contextFor({ folder: project, user: { context: { memory: false } }, env: homes }).instructions.some((r) => r.memory), false)
  assert.equal(contextFor({ folder: project, user: { context: { instructions: false } }, env: homes }).add.instructions.includes(own), false)
  const out = capture()
  contextCommand([project], { cwd: project, user: {}, homes, ...out })
  assert.ok(out.out.some((line) => /MEMORY\.md +\(Claude Code memory, added by ghost\)/.test(line)), out.out.join("\n"))
})

test("contextFor: your company's rules, as ghost last read them, for a folder of the company; off with companyRules: false", () => {
  const { project, put, homes } = sandbox()
  const rules = path.join(homes.home, ".local", "state", "ghost-shift", "rules", "acme.md")
  const env = { ...homes, rulesFor: (folder) => (folder.startsWith(project) ? rules : null) }
  assert.equal(contextFor({ folder: project, env }).instructions.some((row) => row.from === "company"), false, "no file read yet: nothing")
  put(rules, "# acme's rules")
  const ctx = contextFor({ folder: project, env })
  assert.deepEqual(ctx.instructions.find((row) => row.from === "company"), { path: rules, from: "company", by: "ghost", scope: "company" })
  assert.ok(ctx.add.instructions.includes(rules))
  assert.ok(!contextFor({ folder: homes.home, env }).add.instructions.includes(rules), "a folder of no company")
  assert.ok(!contextFor({ folder: project, env, user: { context: { companyRules: false } } }).add.instructions.includes(rules))
  assert.ok(!contextFor({ folder: project, env, user: { context: { instructions: false } } }).add.instructions.includes(rules))
  const io = capture()
  assert.equal(contextCommand([project], { cwd: project, user: {}, homes: env, ...io }), 0)
  assert.match(io.out.join("\n"), /acme\.md {2}\(your company's rules, added by ghost\)/)
})
