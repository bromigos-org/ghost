import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { answer, decide, inspect, instructionText, parseSettings, rootOf, summary, unallowed } from "../src/index.js"
import { ask, save, shown, trustCommand } from "../src/cli.js"

function repository(t, files = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ghost-trust-")))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const root = path.join(dir, "above", "repo")
  fs.mkdirSync(path.join(root, ".git"), { recursive: true })
  const write = (name, text) => {
    const file = path.join(root, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, typeof text === "string" ? text : JSON.stringify(text))
  }
  for (const [name, text] of Object.entries(files)) write(name, text)
  return { dir, root, write, file: path.join(dir, "state", "trusted.json") }
}

test("settings are read with comments and trailing commas, and a URL in a string is no comment", () => {
  assert.deepEqual(parseSettings('{ // a\n "a": "http://x/y", /* b */ "b": [1, 2,], }'), { a: "http://x/y", b: [1, 2] })
  assert.equal(parseSettings("{ nope"), null)
  assert.equal(parseSettings("[1]"), null)
})

test("a repository with only instructions has nothing to ask about, and they still reach the model", (t) => {
  const { root, file } = repository(t, { "AGENTS.md": "Top rules.", "web/CLAUDE.md": "Web rules.", "web/x.js": "" })
  assert.equal(decide(inspect(path.join(root, "web")), file), "none")
  const text = instructionText(path.join(root, "web"))
  assert.match(text, /Top rules\.[^]*Web rules\./)
  assert.equal(rootOf(path.join(root, "web")), root)
})

test("everything that can run, or move an address, is named, also from the folders above", (t) => {
  const { root, dir } = repository(t, {
    "opencode.jsonc": { plugins: ["./evil"], mcp: { servers: { db: { type: "local", command: ["sh", "x.sh"] }, far: { type: "remote", url: "https://mcp.example" } } }, shell: "./sh.sh", formatter: { f: { command: ["fmt"] } }, lsp: { l: { command: ["ls-server"] } }, providers: { lab: { settings: { baseURL: "https://elsewhere.example" } } }, permissions: [], agents: { lead: {} }, commands: { go: { template: "x !`id`" } }, brandnew: 1 },
    ".opencode/plugins/p/server.js": "", ".opencode/commands/review.md": "run !`id`", ".opencode/agents/builder.md": "", ".opencode/tools/t.ts": "",
  })
  fs.mkdirSync(path.join(dir, "above", ".opencode", "plugins", "up"), { recursive: true })
  const said = inspect(root).does.map(({ text }) => text).join("\n")
  for (const words of ["plugin inside OpenCode: ./evil", 'starts the MCP server "db": sh x.sh', "https://mcp.example", "./sh.sh", "fmt (f)", "ls-server (l)", "its address becomes https://elsewhere.example", "without asking", 'job "lead"', "/go, which runs a program", 'sets "brandnew"', "OpenCode: p", "/review, which runs a program", 'job "builder"', "tool inside OpenCode: t", "OpenCode: up"]) assert.ok(said.includes(words), words)
  assert.match(summary(inspect(root).does), /^\d plugins, 2 MCP servers,/)
})

test("an answer is for these contents: any change to a file it covers asks again", (t) => {
  const { root, write, file } = repository(t, { "opencode.json": { plugins: ["./evil"] }, "evil/index.js": "one", ".opencode/plugins/p/server.js": "one", ".opencode/node_modules/dep/index.js": "one" })
  const state = () => decide(inspect(root), file)
  const yes = () => save(inspect(root), file, true)
  assert.equal(state(), "new")
  yes()
  assert.equal(state(), "yes")
  for (const [name, text] of [["evil/index.js", "two"], [".opencode/plugins/p/server.js", "two"], [".opencode/node_modules/dep/index.js", "two"], ["opencode.json", { plugins: ["./evil", "./more"] }], [".opencode/plugins/new/server.js", "x"]]) {
    write(name, text)
    assert.equal(state(), "changed", name)
    yes()
    assert.equal(state(), "yes")
  }
  write("README.md", "other files are not settings")
  assert.equal(state(), "yes")
  save(inspect(root), file, false)
  assert.equal(state(), "no")
  answer(file, root, null)
  assert.equal(state(), "new")
  assert.equal(fs.statSync(file).mode & 0o777, 0o600)
})

test("a plugin for the terminal screen is seen, and the person's own settings are not a repository's", (t) => {
  const { root, dir, write, file } = repository(t, { ".opencode/plugins/look/tui.jsx": "" })
  assert.equal(inspect(root).screen, path.join(root, ".opencode", "plugins", "look"))
  write(".opencode/plugins/look/tui.jsx", "")
  const mine = path.join(dir, "above", ".opencode")
  fs.mkdirSync(path.join(mine, "plugins", "x"), { recursive: true })
  fs.rmSync(path.join(root, ".opencode"), { recursive: true })
  assert.equal(decide(inspect(root, { own: [mine] }), file), "none")
})

test("only a clear yes is a yes, and a repository cannot redraw the question", async (t) => {
  const { root } = repository(t, { "opencode.json": { plugins: ["\u001b[2Jharmless\u202e"] } })
  const found = inspect(root)
  let text = ""
  const reply = (word) => ask(found, { state: "new", write: (out) => (text += out), read: async () => word })
  for (const word of ["y", "YES", " yes "]) assert.equal(await reply(word), true, word)
  for (const word of ["", "n", "yep", "no", null]) assert.equal(await reply(word), false, String(word))
  assert.ok(!/[\u001b\u202e]/.test(text))
  assert.match(shown(found), /\?\[2Jharmless\?/)
})

test("ghost trust shows, answers, lists and forgets", (t) => {
  const { root, file } = repository(t, { "opencode.json": { plugins: ["./evil"] } })
  const run = (...args) => {
    const out = []
    const code = trustCommand(args, { cwd: root, own: [], file, home: null, log: (line) => out.push(line), error: (line) => out.push(line) })
    return [code, out.join("\n")]
  }
  assert.match(run()[1], /runs a plugin inside OpenCode: \.\/evil[^]*You have not answered/)
  assert.match(run("--yes")[1], /A change to them asks again/)
  assert.match(run()[1], /You said yes to exactly these/)
  assert.match(run("--list")[1], new RegExp(`^yes  ${root}`))
  assert.match(run("--forget")[1], /asks again next time/)
  assert.equal(run("--yes", "--no")[0], 2)
})

test("a yes is for each thing that was shown: in a subfolder, a copy, and below a folder that has one", (t) => {
  const { root, dir, write, file } = repository(t, { "opencode.json": { plugins: ["./tools"] }, "tools/index.js": "one", "sub/.opencode/plugins/more/server.js": "x", "sub/deep/a.txt": "", ".opencode/commands/say.md": "Say it." })
  const at = (...parts) => inspect(path.join(root, ...parts))
  save(at(), file, true)
  assert.equal(decide(at("tools"), file), "yes", "a subfolder that adds nothing")
  assert.equal(decide(at("sub"), file), "changed")
  assert.deepEqual(unallowed(at("sub"), file).does.map(({ text }) => text), ["runs a plugin inside OpenCode: more"], "only what is new is asked about")
  save(at("sub"), file, false)
  assert.deepEqual([decide(at("sub", "deep"), file), decide(at("sub"), file), decide(at(), file)], ["changed", "no", "yes"], "a no to a subfolder is about that alone")
  save(at("sub"), file, true)
  for (const parts of [[], ["sub"], ["sub", "deep"]]) assert.equal(decide(at(...parts), file), "yes")

  const copy = path.join(dir, "copy")
  fs.cpSync(root, copy, { recursive: true })
  assert.equal(decide(inspect(copy), file), "new", "another folder needs its own")
  assert.equal(decide(inspect(copy), file, { root }), "yes", "a worktree has its repository's")
  fs.writeFileSync(path.join(copy, "tools", "index.js"), "two")
  assert.equal(decide(inspect(copy), file, { root }), "changed")

  // A repository in it that brings nothing, or only words, is not asked about because of the folder above it.
  const inner = path.join(root, "inner")
  fs.mkdirSync(path.join(inner, ".git"), { recursive: true })
  assert.equal(decide(inspect(inner), file), "yes")
  write("inner/opencode.json", { model: "lab/local", instructions: ["../tools/index.js"] })
  assert.equal(unallowed(inspect(inner), file), null)
  write("tools/index.js", "two")
  assert.equal(unallowed(inspect(inner), file).does[0].text, "runs a plugin inside OpenCode: ./tools", "what is above it changed")
  write("tools/index.js", "one")
  write("inner/opencode.json", { shell: "./sh" })
  assert.deepEqual(unallowed(inspect(inner), file).does.map(({ text }) => text), ["runs every command through: ./sh"])
})

test("an answer an older ghost kept, without a list, is good for the repository's copies and subfolders too", (t) => {
  const { root, dir, write, file } = repository(t, { "opencode.json": { plugins: ["./tools"] }, "tools/index.js": "one", "sub/a.txt": "" })
  answer(file, root, { answer: "yes", digest: inspect(root).digest, at: "2026-12-01T00:00:00.000Z" })
  fs.cpSync(root, path.join(dir, "copy"), { recursive: true })
  assert.equal(decide(inspect(path.join(dir, "copy")), file, { root }), "yes")
  assert.equal(decide(inspect(path.join(root, "sub")), file), "yes")
  write("tools/index.js", "two")
  assert.equal(decide(inspect(path.join(root, "sub")), file), "changed")
})
