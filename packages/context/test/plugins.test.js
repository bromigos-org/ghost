// The skills of installed Agent Plugins in what a session reads (contextFor, pluginSkillFolders).
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { contextFor, listSkills, pluginSkillFolders } from "../src/index.js"
import { tempDir } from "../../../test/temp.js"

function setup() {
  const top = tempDir("ghost-context-plugins-")
  const home = path.join(top, "home")
  const project = path.join(top, "project")
  const plugins = path.join(top, "plugins")
  fs.mkdirSync(home, { recursive: true })
  fs.mkdirSync(path.join(project, ".git"), { recursive: true })
  const plugin = (name, { manifest = true, skills = true } = {}) => {
    const dir = path.join(plugins, name)
    fs.mkdirSync(dir, { recursive: true })
    if (manifest) fs.writeFileSync(path.join(dir, "plugin.json"), JSON.stringify({ name, version: "1.0.0" }))
    if (skills) {
      fs.mkdirSync(path.join(dir, "skills", `${name}-skill`), { recursive: true })
      fs.writeFileSync(path.join(dir, "skills", `${name}-skill`, "SKILL.md"), `---\nname: ${name}-skill\ndescription: From ${name}.\n---\n`)
    }
  }
  plugin("beta")
  plugin("alpha")
  plugin("no-skills", { skills: false })
  plugin("no-manifest", { manifest: false })
  fs.mkdirSync(path.join(plugins, "alpha.installing-1"))
  return { home, project, plugins, env: { home, plugins } }
}

test("pluginSkillFolders: the skills/ of each installed plugin, in name order; none without a plugins folder", () => {
  const { plugins } = setup()
  assert.deepEqual(pluginSkillFolders(plugins), [path.join(plugins, "alpha", "skills"), path.join(plugins, "beta", "skills")])
  assert.deepEqual(pluginSkillFolders(path.join(plugins, "missing")), [])
  assert.deepEqual(pluginSkillFolders(undefined), [])
})

test("contextFor adds installed plugins' skills by absolute path, and skills: false leaves them out", () => {
  const { project, plugins, env } = setup()
  const ctx = contextFor({ folder: project, env })
  assert.ok(ctx.add.skills.includes(path.join(plugins, "alpha", "skills")))
  assert.ok(ctx.add.skills.includes(path.join(plugins, "beta", "skills")))
  const skills = listSkills(ctx).filter((skill) => skill.from === "plugin").map((skill) => skill.name)
  assert.deepEqual(skills, ["alpha-skill", "beta-skill"])
  const off = contextFor({ folder: project, env, user: { context: { skills: false } } })
  assert.equal(off.add.skills.some((dir) => dir.startsWith(plugins)), false)
  assert.equal(off.skillFolders.some((row) => row.from === "plugin"), false)
})
