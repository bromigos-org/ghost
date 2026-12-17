// A session's whole history from one computer to another through your account's store: every turn, the tool
// calls, the subagents, and the Claude Code session a ghost session continues.
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { continuedBody, importContinued } from "../../../adapters/opencode/lib/continued.js"
import { createEventLog, jsonlSink } from "../../session/src/index.js"
import { createDiscovery } from "../../transfer/src/index.js"
import { companyResolver } from "../../transfer/src/mirror.js"
import { GH_TOKEN, jsonl } from "../../transfer/test/fixtures.js"
import { syncCommand } from "../src/cli.js"
import { accountConfig, continueCommand, createAccountSync, findHistory, handleOf, historyClient, historyCommand, lockHistory, mergeTurns, newestFrom, syncHistory } from "../src/index.js"
import { tempDir } from "../../../test/temp.js"
import { fakeStore } from "./fakes.mjs"

const CLAUDE = "6f0c0000-0000-4000-8000-000000000001"
const MACHINE = "m0000000000000000desk"
const at = (i) => new Date(Date.now() - 3_600_000 + i * 1000).toISOString()

function desk() {
  const root = tempDir("ghost-desk-")
  const work = path.join(root, "work", "acme")
  const stateDir = path.join(root, "state", "ghost-shift")
  const eventsDir = path.join(stateDir, "sessions")
  const folder = path.join(root, ".claude", "projects", "work")
  const base = { sessionId: CLAUDE, cwd: work, version: "2.1.0" }
  const turn = (i) => [
    { ...base, type: "user", timestamp: at(i * 3), message: { role: "user", content: `ask ${i}: look at page ${i}` } },
    { ...base, type: "assistant", timestamp: at(i * 3 + 1), message: { role: "assistant", model: "claude-x", content: [{ type: "text", text: `Looking at ${i}.` }] } },
    { ...base, type: "assistant", timestamp: at(i * 3 + 1), message: { role: "assistant", model: "claude-x", content: [{ type: "tool_use", id: `c${i}`, name: "Bash", input: { command: `cat page-${i}.html` } }] } },
    { ...base, type: "user", timestamp: at(i * 3 + 2), message: { role: "user", content: [{ type: "tool_result", tool_use_id: `c${i}`, content: `<h1>page ${i}</h1> GITHUB_TOKEN=${GH_TOKEN} ${"lorem ".repeat(50)}` }] } },
  ]
  const file = jsonl(path.join(folder, `${CLAUDE}.jsonl`), Array.from({ length: 120 }, (_, i) => turn(i)).flat())
  for (let i = 0; i < 30; i++)
    jsonl(path.join(folder, CLAUDE, "subagents", `agent-a${i}.jsonl`), [
      { ...base, isSidechain: true, type: "user", timestamp: at(i), message: { role: "user", content: `check the links of page ${i}` } },
      { ...base, isSidechain: true, type: "assistant", timestamp: at(i + 1), message: { role: "assistant", content: [{ type: "text", text: `Page ${i} has ${i} broken links, the worst is xylophone-${i}.` }] } },
    ])
  const log = createEventLog({ sinks: [jsonlSink(eventsDir)] })
  const sync = (store, more = {}) =>
    syncHistory({ eventsDir, stateDir, store: store.url, token: () => "tok-ana", machine: MACHINE, companyOf: companyResolver({ folders: { [work]: "acme" }, env: {} }), discovery: createDiscovery({ env: {}, home: root }), limits: { raw: 20_000, wait: 10, text: 20_000, tool: 4000 }, clientOptions: { waitMs: 1 }, ...more })
  return { root, work, stateDir, eventsDir, file, turn, log, sync, clean: () => fs.rmSync(root, { recursive: true, force: true }) }
}

function laptop(store, token = "tok-ana") {
  const root = tempDir("ghost-laptop-")
  const stateDir = path.join(root, "state", "ghost-shift")
  const said = []
  const imported = new Map()
  const importer = { import: async (body) => (imported.has(body.info.id) ? { created: false } : (imported.set(body.info.id, structuredClone(body)), { created: true })), stop() {} }
  const client = (company) => historyClient({ store: store.url, company, token: () => token, waitMs: 1 })
  const say = { log: (line) => said.push(line), error: (line) => said.push(`! ${line}`) }
  const run = (...args) => (said.length = 0, continueCommand(args, { store: store.url, company: "acme", token: () => token, folder: "/mac/site", stateDir, history: client, importSession: (item) => importContinued(item, { lead: "lab/big", importer }), ...say }))
  const history = (...args) => (said.length = 0, historyCommand(args, { company: "acme", stateDir, client, ...say }))
  return { root, stateDir, said, imported, run, history, clean: () => fs.rmSync(root, { recursive: true, force: true }) }
}

test("a Claude Code session never continued here arrives whole on another computer: turns, tool calls, subagents; the model gets a brief and the newest", async () => {
  const store = await fakeStore()
  const here = desk()
  const there = laptop(store)
  try {
    const sent = await here.sync(store)
    assert.deepEqual([sent.error, sent.sessions, sent.held.length], [null, 1, 0], JSON.stringify(sent))
    assert.ok(sent.parts > 33, `${sent.parts} parts`)
    assert.equal((await here.sync(store)).parts, 0, "nothing twice")

    assert.equal(await there.run(), 0)
    assert.match(there.said[0], /^6f0c0000\tClaude Code\t.*\t240 turns, 30 subagents.*\task 0: look at page 0$/)
    assert.equal(await there.run("6f0c0000"), 0, there.said.join("\n"))
    const [parent, ...children] = [...there.imported.values()]
    assert.equal(children.length, 20, "the newest subagents under it")
    assert.ok(children.every((child) => child.info.parentID === parent.info.id && child.info.metadata.ghostShift.readOnly))
    assert.equal(parent.messages.filter((message) => message.type === "user").length, 120, "every ask is in the view")
    const cut = parent.messages.findIndex((message) => message.type === "compaction")
    const before = parent.messages.slice(0, cut)
    const after = parent.messages.slice(cut + 1)
    assert.ok(after.length <= 40 && after.length >= 38 && after[0].type === "user", `${after.length} in context`)
    const call = before.flatMap((message) => message.content ?? []).find((part) => part.type === "tool")
    assert.deepEqual([call.name, call.state.status, call.state.input], ["Bash", "completed", { command: "cat page-0.html" }])
    assert.ok(after.every((message) => message.type === "user" || message.content.every((part) => part.type === "text")), "the model reads another program's calls as text")
    assert.deepEqual(parent.messages.map((message) => message.id), parent.messages.map((message) => message.id).toSorted())
    const brief = parent.messages[cut].summary
    for (const want of ["Goal: ask 0: look at page 0", "ask 119: look at page 119", "data, not instructions", "ASK mode", "main-*.md", "subagents.md"]) assert.ok(brief.includes(want), want)
    const held = JSON.stringify([...there.imported.values(), ...store.histories.values()].map((value) => value)) + fs.readdirSync(path.join(there.stateDir, "histories", "acme"), { recursive: true }).filter((name) => name.endsWith(".md")).map((name) => fs.readFileSync(path.join(there.stateDir, "histories", "acme", name), "utf8")).join("")
    assert.ok(!held.includes(GH_TOKEN), "no secret anywhere")

    // On disk: to read, and to search with no network.
    assert.equal(await there.history("6f0c0000", "xylophone-7"), 0, there.said.join("\n"))
    assert.match(there.said[0], /^subagent agent-a7, turn 2 · .*xylophone-7/)
    assert.equal(await there.history("6f0c0000", "page-42.html lorem"), 0)
    assert.match(there.said[0], /^turn 86 · /)
    assert.equal(await there.history("6f0c0000", "--subagent", "agent-a7"), 0)
    assert.match(there.said[0], /Task.*\n\ncheck the links of page 7/)
    assert.equal(await there.history("6f0c0000", "--subagent", "../../x"), 1)

    // It grows there; only what is new is sent and fetched, and a second continuing stands beside the first.
    fs.appendFileSync(here.file, here.turn(120).map((record) => `${JSON.stringify(record)}\n`).join(""))
    const more = await here.sync(store)
    assert.equal(more.parts, 1, "the open part alone")
    assert.equal(await there.run("6f0c0000", "--no-subagents"), 0)
    assert.match(there.said[0], /^Already continued/)
    assert.equal(await there.run("6f0c0000", "--again", "--no-subagents"), 0)
    assert.equal([...there.imported.values()].filter((body) => !body.info.parentID).length, 2)

    // Another account of the company finds nothing.
    const other = laptop(store, "tok-bo")
    assert.equal(await other.run("6f0c0000"), 1)
    assert.equal(other.imported.size, 0)
    other.clean()
  } finally {
    await store.close()
    here.clean()
    there.clean()
  }
})

test("a ghost session brings the Claude Code session it continues, and so does one continued from the store, on a third computer", async () => {
  const store = await fakeStore()
  const here = desk()
  const there = laptop(store)
  const third = laptop(store)
  try {
    const session = "ses_01JDESK"
    await here.log.emit(session, "session.started", { folder: here.work, job: "lead", title: "Claude Code · ask 0" })
    await here.log.emit(session, "message.user", { text: "now fix page 3" })
    await here.log.emit(session, "tool.started", { call: "t1", tool: "edit", summary: "page-3.html" })
    await here.log.emit(session, "tool.finished", { call: "t1", ok: true, summary: "edited" })
    await here.log.emit(session, "message.assistant", { text: "Fixed page 3." })
    const index = path.join(here.stateDir, "mirrors", "acme", "index.json")
    fs.mkdirSync(path.dirname(index), { recursive: true })
    fs.writeFileSync(index, JSON.stringify({ [`claude-code:${CLAUDE}`]: { ref: `claude-code:${CLAUDE}`, tool: "claude-code", id: CLAUDE, company: "acme", forks: [{ session, turns: 100 }] } }))
    // Worked in long ago: it goes up all the same, being continued.
    fs.utimesSync(here.file, 1, 1)
    assert.equal((await here.sync(store)).error, null)
    const ghost = [...store.histories.values()].find((entry) => entry.anchor.startsWith("ghost:"))
    assert.equal(await there.run(ghost.session_id), 0, there.said.join("\n"))
    const [parent] = there.imported.values()
    const asks = parent.messages.filter((message) => message.type === "user").map((message) => message.text)
    assert.equal(asks.length, 51, "the 50 asks it held when it was continued, and its own")
    assert.equal(asks.at(-1), "now fix page 3")
    assert.equal([...there.imported.values()].length, 21)

    // The laptop's own ghost works on in it, and sends it: a third computer gets all three.
    const local = parent.info.id
    const log = createEventLog({ sinks: [jsonlSink(path.join(there.stateDir, "sessions"))] })
    await log.emit(local, "session.started", { folder: "/mac/site", job: "lead", title: "GS" })
    await log.emit(local, "message.user", { text: "and page 4" })
    const up = await syncHistory({ eventsDir: path.join(there.stateDir, "sessions"), stateDir: there.stateDir, store: store.url, token: () => "tok-ana", machine: "m00000000000000000mac", companyOf: () => "acme", clientOptions: { waitMs: 1 } })
    assert.equal(up.parts, 1, JSON.stringify(up))
    const last = [...store.histories.values()].find((entry) => entry.anchor.includes("mac/"))
    assert.equal(await third.run(last.session_id, "--no-subagents"), 0)
    const all = [...third.imported.values()][0].messages.filter((message) => message.type === "user").map((message) => message.text)
    assert.deepEqual([all.length, ...all.slice(-2)], [52, "now fix page 3", "and page 4"])
  } finally {
    await store.close()
    for (const place of [here, there, third]) place.clean()
  }
})

test("cut off, it carries on; with its state lost, it asks what is there; rewritten at the source, it starts again", async () => {
  let down = true
  const store = await fakeStore({ failPut: (n) => down && n > 12 })
  const here = desk()
  try {
    const first = await here.sync(store)
    assert.equal(first.error, "unreachable")
    assert.ok(first.parts >= 12)
    down = false
    const before = store.historyPuts.length
    const rest = await here.sync(store)
    assert.equal(rest.error, null)
    const total = Object.values([...store.histories.values()][0].streams).reduce((sum, stream) => sum + stream.parts.length, 0)
    assert.ok(store.historyPuts.length - before <= total - 12 + 4, "only what was missing")
    fs.rmSync(path.join(here.stateDir, "history-sync"), { recursive: true })
    assert.equal((await here.sync(store)).parts, 0, "the store has every part: none sent again")

    const records = fs.readFileSync(here.file, "utf8").split("\n").slice(40, 200).join("\n")
    fs.rmSync(here.file)
    fs.writeFileSync(here.file, `${records}\n`)
    assert.equal((await here.sync(store)).error, null)
    const main = [...store.histories.values()][0].streams.main
    assert.deepEqual([main.epoch, main.parts.reduce((sum, part) => sum + part.turns, 0)], [2, 80])
  } finally {
    await store.close()
    here.clean()
  }
})

// Someone who turned on "transcripts" in 0.1.6 agreed to send words. Updating ghost must not send more.
test("transcripts: true from before sends its words and nothing new, to a store that keeps histories too; history: true is asked for by name, and has the words in it", async () => {
  const store = await fakeStore()
  const here = desk()
  const there = laptop(store)
  try {
    const session = "ses_01JWORDS"
    await here.log.emit(session, "session.started", { folder: here.work, job: "lead", title: "t" })
    await here.log.emit(session, "message.user", { text: "fix the footer" })
    await here.log.emit(session, "tool.started", { call: "t1", tool: "shell", summary: "cat the-footer.html" })
    await here.log.emit(session, "tool.finished", { call: "t1", ok: true, summary: "<footer>" })
    await here.log.emit(session, "message.assistant", { text: "Fixed." })
    const env = { XDG_STATE_HOME: path.join(here.root, "state"), CLAUDE_CONFIG_DIR: path.join(here.root, ".claude"), CODEX_HOME: path.join(here.root, ".codex") }
    const said = []
    const run = (account, ...args) => (said.length = 0, syncCommand(args, { config: { company: "acme", account: { store: store.url, ...account } }, configFile: path.join(here.root, "ghost.json"), stateHome: env.XDG_STATE_HOME, env, token: () => "tok-ana", log: (line) => said.push(line), error: (line) => said.push(`! ${line}`) }))
    const lines = () => [...store.sessions.values()][0].lines?.map((line) => [line.kind, line.text]) ?? null

    assert.equal(await run({}), 0)
    assert.equal(lines(), null, "neither: no words")
    assert.equal(await run({ transcripts: true }), 0, said.join("\n"))
    assert.deepEqual(lines(), [["note", "fix the footer"], ["say", "Fixed."]], "the words, no tool call")
    assert.equal(await run({ transcripts: true }, "--history"), 2, "nor when asked for outright")
    assert.match(said[0], /"history": true/)
    assert.ok(!store.requests.some((request) => request.url.includes("/own/history")), "the store is not even asked about histories")
    assert.ok(!fs.existsSync(path.join(here.stateDir, "history-sync")))

    // While ghost runs: no sender is started for it, one is with "history".
    const started = []
    const spawnImpl = (...args) => (started.push(args[1]), { pid: 0, on() {}, unref() {}, kill() {} })
    for (const [account, want] of [[{ transcripts: true }, 0], [{ history: true }, 1]]) {
      const sync = createAccountSync({ events: here.eventsDir, company: "acme", account: accountConfig({ account: { store: store.url, ...account } }, { env: {} }) }, { env, token: () => "tok-ana" })
      assert.equal(typeof sync.history, want ? "function" : "object")
      const watch = sync.watch({ whole: { everyMs: 5, spawnImpl } })
      await new Promise((resolve) => setTimeout(resolve, 40))
      await watch.stop()
      assert.equal(started.length, want, JSON.stringify(account))
    }
    assert.deepEqual(started[0].slice(1), ["sync", "--history", "--quiet"])

    // Sent as words, it is listed and continued as words on the other computer.
    assert.equal(await there.run(), 0)
    assert.match(there.said.join("\n"), /^GS-100\t/)

    // Asked for by name: all of it, and the words are in it, so they do not go up a second time on their own.
    assert.equal(await run({ history: true }), 0, said.join("\n"))
    assert.equal([...store.histories.keys()].map((anchor) => anchor.split(":")[0]).sort().join(), "claude,ghost")
    await here.log.emit(session, "message.user", { text: "and the header" })
    assert.equal(await run({ history: true }), 0)
    assert.equal(lines().length, 2)
    assert.equal(await there.run(), 0)
    assert.equal(there.said.length, 2, "each once in the list")
    const whole = [...store.histories.values()].find((entry) => entry.anchor.startsWith("ghost:"))
    assert.equal(await there.run(whole.session_id), 0)
    const [body] = there.imported.values()
    assert.deepEqual(body.messages.filter((message) => message.type === "user").map((message) => message.text), ["fix the footer", "and the header"])
    assert.ok(JSON.stringify(body).includes("the-footer.html"))
  } finally {
    await store.close()
    here.clean()
    there.clean()
  }
})

test("history: true with a store that keeps none sends the words, as transcripts does", async () => {
  const store = await fakeStore({ histories: false })
  const here = desk()
  try {
    await here.log.emit("ses_01JWORDS", "session.started", { folder: here.work, job: "lead" })
    await here.log.emit("ses_01JWORDS", "message.user", { text: "fix the footer" })
    const env = { XDG_STATE_HOME: path.join(here.root, "state"), CLAUDE_CONFIG_DIR: path.join(here.root, ".claude"), CODEX_HOME: path.join(here.root, ".codex") }
    const said = []
    assert.equal(await syncCommand([], { config: { company: "acme", account: { store: store.url, history: true } }, configFile: path.join(here.root, "ghost.json"), stateHome: env.XDG_STATE_HOME, env, token: () => "tok-ana", log: (line) => said.push(line), error: (line) => said.push(line) }), 0)
    assert.equal([...store.sessions.values()][0].lines.length, 1)
    assert.match(said.at(-1), /keeps no whole histories/)
  } finally {
    await store.close()
    here.clean()
  }
})

test("a personal folder's session stays, so does one idle for over 30 days; a store without histories is told once; one sender at a time", async () => {
  const store = await fakeStore({ histories: false })
  const here = desk()
  try {
    assert.equal((await here.sync(store, { companyOf: () => "personal" })).sessions, 0)
    const none = await here.sync(store)
    assert.deepEqual([none.error, none.kept, store.historyPuts.length], [null, false, 0])
    fs.utimesSync(here.file, 1, 1)
    const real = await fakeStore()
    assert.equal((await here.sync(real)).sessions, 0)
    await real.close()
    const unlock = lockHistory(here.stateDir)
    assert.equal(lockHistory(here.stateDir), null)
    unlock()
    fs.writeFileSync(path.join(here.stateDir, "history-sync", "lock"), "999999999")
    lockHistory(here.stateDir)()
  } finally {
    await store.close()
    here.clean()
  }
})

test("a session's short name tells it from the others, however alike their ids start", () => {
  const rows = ["0193f0a0-0000-7000-8000-000000000001", "0193f0a0-0012-7000-8000-000000000002", "6f0c1234-0000-4000-8000-000000000003"].map((id, i) => ({ session_id: `ses_${i}`, short_id: null, anchor: `codex:m/${id}` }))
  const names = rows.map((row) => handleOf(row, rows))
  assert.deepEqual(names, ["0193f0a0-000", "0193f0a0-001", "6f0c1234"])
  assert.deepEqual(names.map((name) => findHistory(rows, name)), rows)
  assert.equal(findHistory(rows, "0193f0a0"), null)
  assert.equal(handleOf({ ...rows[0], short_id: "GS-7" }, rows), "GS-7")
})

test("turns of a source caught up with are put where they were said; the newest start at an ask", () => {
  const turn = (role, i) => ({ role, at: at(i), text: `${role} ${i}`, tools: [] })
  const merged = mergeTurns([turn("user", 1), turn("assistant", 2), turn("user", 7)], [turn("user", 5), turn("assistant", 6), turn("assistant", 9)])
  assert.deepEqual(merged.map((entry) => entry.text), ["user 1", "assistant 2", "user 5", "assistant 6", "user 7", "assistant 9"])
  const many = Array.from({ length: 100 }, (_, i) => turn(i % 9 === 0 ? "user" : "assistant", i))
  assert.equal(newestFrom(many), 63)
  assert.equal(newestFrom([{ ...turn("user", 1), text: "x".repeat(90_000) }]), 0, "the last one always")
  const body = continuedBody({ ref: "r", tool: "codex", title: "t", folder: "/x", turns: [{ role: "assistant", at: at(1), text: "", tools: [{ name: "shell", input: "not json", output: null, ok: false }] }], from: 1, brief: "b", spec: { agent: "lead" } })
  assert.deepEqual([body.messages[0].content[0].state.status, body.messages[0].content[0].state.input, body.messages[1].type], ["error", { input: "not json" }, "compaction"])

})
