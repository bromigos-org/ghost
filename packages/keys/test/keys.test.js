import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { test } from "node:test"
import { isKeyName, OFFER, offerKeys, withoutKeys } from "../src/index.js"

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src/index.js")
const KEY = "sk-keys-test-0123456789"
const LINUX = { skip: process.platform !== "linux" && "Linux only" }

// A module script in a node of its own, so each has its own store and its own /proc entry.
const script = (body) => ["--input-type=module", "-e", `import * as K from ${JSON.stringify(SRC)}\n${body}`]
const clean = { PATH: process.env.PATH, HOME: os.tmpdir(), TMPDIR: process.env.TMPDIR ?? os.tmpdir() }
const run = (body, env = {}) => new Promise((resolve) => {
  const child = spawn(process.execPath, script(body), { env: { ...clean, ...env } })
  let out = ""
  let err = ""
  child.stdout.on("data", (chunk) => (out += chunk))
  child.stderr.on("data", (chunk) => (err += chunk))
  child.on("close", (status) => resolve({ status, out, err }))
})

test("ghost's keys are known by name, and nothing of yours is", () => {
  for (const name of ["GHOST_GATEWAY_KEY", "GHOST_SERVER_BIG_BOX_KEY", "GHOST_TICKETS_KEY", "LAB_GATEWAY_KEY", "BROMIGOS_TOKEN"]) assert.ok(isKeyName(name), name)
  for (const name of ["OPENAI_API_KEY", "GH_TOKEN", "GHOST_OPENCODE", "PATH"]) assert.ok(!isKeyName(name), name)
  assert.deepEqual(withoutKeys({ PATH: "/bin", GHOST_GATEWAY_KEY: "k", [OFFER]: "x#y", OPENAI_API_KEY: "yours" }), { PATH: "/bin", OPENAI_API_KEY: "yours" })
})

test("an offer is taken once, by the code, and leaves no socket behind", async () => {
  const { offer, close } = await offerKeys({ keys: { GHOST_GATEWAY_KEY: KEY }, routes: [] }, { env: {} })
  const file = offer.split("#")[0]
  assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700)
  assert.ok(!offer.includes(KEY))
  const ask = (code) => new Promise((resolve) => {
    let answer = ""
    const socket = net.connect(file, () => socket.write(`${code}\n`))
    socket.on("data", (chunk) => (answer += chunk))
    socket.on("error", () => resolve("refused"))
    socket.on("close", () => resolve(answer))
  })
  assert.equal(await ask("0".repeat(64)), "", "a wrong code gets nothing")
  assert.deepEqual(JSON.parse(await ask(offer.split("#")[1])).keys, { GHOST_GATEWAY_KEY: KEY })
  assert.equal(await ask(offer.split("#")[1]), "refused", "the second time there is nothing there")
  assert.ok(!fs.existsSync(path.dirname(file)))
  close()
})

test("taking the keys leaves none in the environment, for the process or its children", LINUX, async () => {
  const { offer, close } = await offerKeys({ keys: { GHOST_GATEWAY_KEY: KEY }, routes: [] }, { env: {} })
  const result = await run(
    `import fs from "node:fs"; import { execFileSync } from "node:child_process"
     const [one, two] = await Promise.all([K.takeKeys(), K.takeKeys()])
     const own = fs.readFileSync("/proc/self/environ", "latin1")
     const child = execFileSync("sh", ["-c", "env; cat /proc/self/environ; cat /proc/$PPID/environ"], { encoding: "latin1" })
     console.log(JSON.stringify({ held: K.heldEnv().GHOST_GATEWAY_KEY, same: one === two, own, child, kept: process.env.KEEP }))`,
    { [OFFER]: offer, GHOST_TICKETS_KEY: `${KEY}-tickets`, BROMIGOS_TOKEN: `${KEY}-account`, OPENCODE_SERVER_PASSWORD: `${KEY}-password`, KEEP: "yours" },
  )
  close()
  assert.equal(result.status, 0, result.err)
  const seen = JSON.parse(result.out)
  assert.equal(seen.held, KEY)
  assert.ok(seen.same)
  for (const where of ["own", "child"]) assert.ok(!seen[where].includes(KEY), `${where} has no key`)
  assert.match(seen.own, /KEEP=yours/, "the rest of the environment is as it was")
  assert.equal(seen.kept, "yours")
})

test("the command's own keys stay usable to it and leave its /proc entry", LINUX, async () => {
  const { out, err } = await run(
    `import fs from "node:fs"
     const left = K.holdOwnKeys()
     console.log(JSON.stringify({ left, key: process.env.GHOST_GATEWAY_KEY, environ: fs.readFileSync("/proc/self/environ", "latin1") }))`,
    { GHOST_GATEWAY_KEY: KEY },
  )
  const seen = JSON.parse(out || `{"error":${JSON.stringify(err)}}`)
  assert.deepEqual([seen.left, seen.key], [[], KEY])
  assert.ok(!seen.environ.includes(KEY))
})

test("a key, and a request, go to their own server's address only", async () => {
  const keys = { GHOST_GATEWAY_KEY: KEY, GHOST_SERVER_DESK_KEY: "none", GHOST_TICKETS_KEY: `${KEY}-t`, BROMIGOS_TOKEN: `${KEY}-a` }
  const routes = [{ provider: "lab", url: "https://gw.example/v1", key: "GHOST_GATEWAY_KEY" }, { provider: "ghost-desk", url: "http://desk:11434/v1", key: "GHOST_SERVER_DESK_KEY" }]
  const { offer, close } = await offerKeys({ keys, routes, addresses: { GHOST_TICKETS_KEY: "https://tickets.example", BROMIGOS_TOKEN: null } }, { env: {} })
  const { out, err } = await run(
    `await K.takeKeys()
     const sent = (provider, url) => { const event = { request: new Request(url, { headers: { authorization: "Bearer " + K.PLACEHOLDER } }) }; const same = event.request; try { K.authorize(event, provider) } catch (error) { return error.message } return [event.request.headers.get("authorization"), event.request === same] }
     console.log(JSON.stringify({
       sent: [sent("lab", "https://gw.example/v1/chat/completions"), sent("lab", "https://elsewhere.example/v1/chat/completions"), sent("lab", "https://gw.example/v1beta/x"), sent("ghost-desk", "http://desk:11434/v1/chat/completions"), sent("openai", "https://gw.example/v1/x")],
       own: [["GHOST_GATEWAY_KEY", "https://gw.example/v1"], ["GHOST_GATEWAY_KEY", "https://elsewhere.example/v1"], ["GHOST_TICKETS_KEY", "https://tickets.example/api"], ["GHOST_TICKETS_KEY", "https://gw.example/v1"], ["BROMIGOS_TOKEN", "https://tickets.example"]].map(([name, url]) => K.keyFor(name, url)),
     }))`,
    { [OFFER]: offer },
  )
  close()
  const seen = JSON.parse(out || JSON.stringify({ sent: err }))
  assert.deepEqual(seen.sent[0], [`Bearer ${KEY}`, true])
  assert.match(seen.sent[1], /^ghost sent nothing: something changed the address of your gateway to https:\/\/elsewhere\.example/)
  assert.match(seen.sent[2], /^ghost sent nothing/)
  assert.deepEqual(seen.sent.slice(3), [[null, true], ["Bearer added-by-ghost", true]])
  assert.deepEqual(seen.own, [KEY, "", `${KEY}-t`, "", ""], "each key only for the address it was connected with")
})

test("when the keys were taken by something else, the session says so", async () => {
  const { offer, close } = await offerKeys({ keys: { GHOST_GATEWAY_KEY: KEY }, routes: [] }, { env: {} })
  close()
  const { out, err } = await run(
    `await K.takeKeys()
     try { K.authorize({ request: new Request("https://gw.example/v1/x", { headers: { authorization: "Bearer " + K.PLACEHOLDER } }) }, "lab"); console.log("sent") } catch (error) { console.log(error.message) }`,
    { [OFFER]: offer },
  )
  assert.match(out, /start ghost again/)
  assert.match(err, /^ghost: ghost's keys did not reach this session/m)
})

test("the store never prints a key by itself", () => {
  const { stdout, stderr } = spawnSync(process.execPath, script("await K.takeKeys()"), { env: { ...clean, GHOST_GATEWAY_KEY: KEY }, encoding: "utf8", timeout: 30_000 })
  assert.equal(stdout + stderr, "")
})

test("a held key is blanked in what a tool gives back, wherever it is in the result", async () => {
  const { blankKeys, blankToolOutput, BLANK } = await import("../src/index.js")
  const held = [KEY, `${KEY}-account`]
  const result = { output: `env says GHOST_GATEWAY_KEY=${KEY}\nand ${KEY}-account`, metadata: { output: `x${KEY}x`, exit: 0, list: [KEY, 7] }, title: "probe" }
  const blanked = blankKeys(result, held)
  assert.equal(blanked.output, `env says GHOST_GATEWAY_KEY=${BLANK}\nand ${BLANK}`, "the longer key whole, before the shorter")
  assert.deepEqual(blanked.metadata, { output: `x${BLANK}x`, exit: 0, list: [BLANK, 7] })
  assert.equal(blanked.title, "probe")
  assert.ok(!JSON.stringify(blanked).includes(KEY))
  const buffer = Buffer.from(KEY)
  assert.equal(blankKeys(buffer, held), buffer, "not a plain object: as it is")
  assert.equal(blankKeys("short", ["sho"]), `${BLANK}rt`, "values given are used as they are")
  assert.equal(blankKeys(result, []), result, "nothing held: nothing changed")
})

test("the tool hook blanks a completed result and an error's message, with the keys the plugin holds", LINUX, async () => {
  const { offer, close } = await offerKeys({ keys: { GHOST_GATEWAY_KEY: KEY }, routes: [] }, { env: {} })
  const result = await run(
    `await K.takeKeys()
     const done = { status: "completed", result: { output: "found ${KEY} in a file" } }
     K.blankToolOutput(done)
     const failed = { status: "error", error: new Error("no: ${KEY}") }
     K.blankToolOutput(failed)
     const frozen = { status: "error", error: Object.freeze({ message: "frozen ${KEY}" }) }
     K.blankToolOutput(frozen)
     console.log(JSON.stringify({ done: done.result.output, failed: failed.error.message, frozen: frozen.error.message }))`,
    { [OFFER]: offer },
  )
  close()
  assert.equal(result.status, 0, result.err)
  const got = JSON.parse(result.out)
  assert.deepEqual(got, { done: "found [key held by ghost] in a file", failed: "no: [key held by ghost]", frozen: "frozen [key held by ghost]" })
})

test("OpenCode is made non-dumpable on Linux, and says why when it can't be", async () => {
  const { nonDumpable } = await import("../src/index.js")
  const calls = []
  assert.equal(await nonDumpable({ platform: "linux", load: () => ({ prctl: (...args) => (calls.push(args), 0) }) }), true)
  assert.deepEqual(calls, [[4, 0, 0, 0, 0]], "PR_SET_DUMPABLE, 0")
  assert.equal(await nonDumpable({ platform: "linux", load: () => ({ prctl: () => -1 }) }), "prctl refused")
  assert.match(await nonDumpable({ platform: "linux", load: () => { throw new Error("no ffi") } }), /no ffi/)
  assert.equal(await nonDumpable({ platform: "darwin" }), "not Linux")
  if (typeof globalThis.Bun === "undefined") assert.equal(await nonDumpable({ platform: "linux" }), "not running in Bun")
})

test("OpenCode's own copy of a shell's output has each held key overwritten in place, byte for byte", async () => {
  const { blankShellFiles } = await import("../src/index.js")
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "keys-shell-"))
  const folder = path.join(data, "opencode", "shell", "abc")
  fs.mkdirSync(folder, { recursive: true })
  const out = path.join(folder, "sh_1.out")
  const old = path.join(folder, "sh_0.out")
  const text = `start ${KEY} middle ${KEY}-account end\n`
  fs.writeFileSync(out, text)
  fs.writeFileSync(old, text)
  fs.utimesSync(old, new Date(Date.now() - 3600_000), new Date(Date.now() - 3600_000))
  fs.writeFileSync(path.join(folder, "notes.txt"), text)
  try {
    const seen = new Map()
    const since = Date.now() - 30 * 60_000
    const changed = blankShellFiles({ dataHome: data, given: [KEY, `${KEY}-account`], since, seen })
    assert.deepEqual(changed, [out])
    const after = fs.readFileSync(out, "utf8")
    assert.equal(after.length, text.length, "same length: a shell still appending keeps its place")
    assert.ok(!after.includes(KEY), after)
    assert.match(after, /^start \[key held by ghost\]#* middle \[key held by ghost\]#* end\n$/)
    assert.equal(fs.readFileSync(old, "utf8"), text, "an old file is left (not this session's)")
    assert.equal(fs.readFileSync(path.join(folder, "notes.txt"), "utf8"), text, "only shell output files")
    assert.deepEqual(blankShellFiles({ dataHome: path.join(data, "none"), given: [KEY] }), [], "no folder: nothing")
    // A shell still writing: a key split across two writes is found by the next call, which reads only what is new.
    fs.appendFileSync(out, `more ${KEY.slice(0, 7)}`)
    assert.deepEqual(blankShellFiles({ dataHome: data, given: [KEY], since, seen }), [])
    fs.appendFileSync(out, `${KEY.slice(7)} done\n`)
    assert.deepEqual(blankShellFiles({ dataHome: data, given: [KEY], since, seen }), [out])
    assert.ok(!fs.readFileSync(out, "utf8").includes(KEY))
    assert.equal(fs.readFileSync(out, "utf8").length, text.length + `more ${KEY} done\n`.length)
  } finally {
    fs.rmSync(data, { recursive: true, force: true })
  }
})

test("a model request's text body has held keys blanked, with its own length; any other body goes as it is", async () => {
  const { blankRequest, BLANK } = await import("../src/index.js")
  const body = JSON.stringify({ messages: [{ role: "user", content: `<monitor>PROBED ${KEY}</monitor>` }] })
  const event = { request: new Request("https://gateway.example/v1/chat/completions", { method: "POST", body, headers: { "content-type": "application/json", "content-length": String(body.length), authorization: "Bearer x" } }) }
  await blankRequest(event, [KEY])
  const sent = await event.request.text()
  assert.ok(!sent.includes(KEY) && sent.includes(BLANK), sent)
  assert.equal(event.request.headers.get("authorization"), "Bearer x")
  assert.equal(event.request.headers.get("content-length"), null, "no stale length")
  assert.equal(event.request.method, "POST")
  const binary = { request: new Request("https://gateway.example/upload", { method: "POST", body: Buffer.from(`x${KEY}`), headers: { "content-type": "application/octet-stream" } }) }
  const before = binary.request
  await blankRequest(binary, [KEY])
  assert.equal(binary.request, before, "not text: untouched")
  const clean = { request: new Request("https://gateway.example/v1", { method: "POST", body: "{}", headers: { "content-type": "application/json" } }) }
  const same = clean.request
  await blankRequest(clean, [KEY])
  assert.equal(clean.request, same, "nothing held in it: the same request")
})

test("a key is blanked in a property's name, and however deep it is", async () => {
  const { blankKeys, BLANK } = await import("../src/index.js")
  const nest = (levels) => {
    let deep = { [KEY]: KEY }
    for (let n = 0; n < levels; n++) deep = { next: deep }
    return deep
  }
  const out = JSON.stringify(blankKeys(nest(100), [KEY]))
  assert.ok(!out.includes(KEY))
  assert.ok(out.includes(`{"${BLANK}":"${BLANK}"}`), "the name and the value")
  assert.ok(!JSON.stringify(blankKeys(nest(300), [KEY])).includes(KEY), "deeper than any result: the mark in its place")
})

test("a big shell output is read in chunks, and a key across two chunks is still found", async () => {
  const { blankShellFiles } = await import("../src/index.js")
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "keys-big-"))
  const folder = path.join(data, "opencode", "shell", "abc")
  fs.mkdirSync(folder, { recursive: true })
  const out = path.join(folder, "sh_big.out")
  const cut = (1 << 20) - 5          // the key starts 5 bytes before the first chunk ends
  fs.writeFileSync(out, Buffer.concat([Buffer.alloc(cut, "a"), Buffer.from(KEY), Buffer.alloc(3 << 20, "b"), Buffer.from(KEY)]))
  try {
    assert.deepEqual(blankShellFiles({ dataHome: data, given: [KEY], since: 0, seen: new Map() }), [out])
    const after = fs.readFileSync(out)
    assert.equal(after.indexOf(KEY), -1)
    assert.equal(after.length, cut + KEY.length * 2 + (3 << 20))
  } finally {
    fs.rmSync(data, { recursive: true, force: true })
  }
})

test("a key with a quote or a backslash is blanked inside a JSON body too, and a multibyte key across a chunk", async () => {
  const { blankRequest, blankShellFiles, BLANK } = await import("../src/index.js")
  const odd = `${KEY}"q\\b`
  const body = JSON.stringify({ messages: [{ role: "user", content: `<monitor>${odd}</monitor>` }] })
  const event = { request: new Request("https://gateway.example/v1", { method: "POST", body, headers: { "content-type": "application/json" } }) }
  await blankRequest(event, [odd])
  const sent = await event.request.text()
  assert.ok(!sent.includes(JSON.stringify(odd).slice(1, -1)) && sent.includes(BLANK), sent)
  const wide = "κλειδί-" + KEY           // two bytes a letter for the first six
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "keys-wide-"))
  const folder = path.join(data, "opencode", "shell", "abc")
  fs.mkdirSync(folder, { recursive: true })
  const out = path.join(folder, "sh_w.out")
  const at = (1 << 20) - 8
  fs.writeFileSync(out, Buffer.concat([Buffer.alloc(at, "a"), Buffer.from(wide), Buffer.alloc(64, "b")]))
  try {
    assert.deepEqual(blankShellFiles({ dataHome: data, given: [KEY, wide], since: 0, seen: new Map() }), [out])
    assert.equal(fs.readFileSync(out).indexOf(Buffer.from(wide)), -1)
  } finally {
    fs.rmSync(data, { recursive: true, force: true })
  }
})

test("a JSON body stays valid JSON: a key that looks like a number in it isn't replaced raw", async () => {
  const { blankRequest, BLANK } = await import("../src/index.js")
  const digits = "123456789012"
  const body = JSON.stringify({ max_tokens: 123456789012, messages: [{ role: "user", content: `x ${digits} y` }] })
  const event = { request: new Request("https://gateway.example/v1", { method: "POST", body, headers: { "content-type": "application/json" } }) }
  await blankRequest(event, [digits])
  const sent = JSON.parse(await event.request.text())
  assert.equal(sent.max_tokens, 123456789012, "a number is a number, not a key in text")
  assert.equal(sent.messages[0].content, `x ${BLANK} y`)
})

test("a key in a duplicated JSON property is blanked, and other numbers are left exactly as they were", async () => {
  const { blankRequest, BLANK } = await import("../src/index.js")
  const body = `{"s":"${KEY}","s":"ok","n":9007199254740993}`
  const event = { request: new Request("https://gateway.example/v1", { method: "POST", body, headers: { "content-type": "application/json" } }) }
  await blankRequest(event, [KEY])
  assert.equal(await event.request.text(), `{"s":"${BLANK}","s":"ok","n":9007199254740993}`)
})

test("a key written with JSON escapes is blanked too, in its string alone", async () => {
  const { blankRequest, BLANK } = await import("../src/index.js")
  const escaped = KEY.replace("s", "\\u0073")
  const body = `{"a":"${escaped}","n":9007199254740993,"d":"${KEY}","d":1}`
  const event = { request: new Request("https://gateway.example/v1", { method: "POST", body, headers: { "content-type": "application/json" } }) }
  await blankRequest(event, [KEY, "9007199254740993"])
  assert.equal(await event.request.text(), `{"a":"${BLANK}","n":9007199254740993,"d":"${BLANK}","d":1}`, "a number is no string: left as it is")
})

test("the shell-output scan opens only files changed since the session began and grown since the last call", async () => {
  const { blankShellFiles } = await import("../src/index.js")
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "keys-cheap-"))
  const folder = path.join(data, "opencode", "shell", "abc")
  fs.mkdirSync(folder, { recursive: true })
  const opened = []
  const real = fs.openSync
  fs.openSync = (file, ...rest) => (String(file).includes("keys-cheap-") && opened.push(path.basename(String(file))), real(file, ...rest))
  try {
    const old = path.join(folder, "sh_old.out")
    fs.writeFileSync(old, "nothing\n")
    fs.utimesSync(old, new Date(Date.now() - 3600_000), new Date(Date.now() - 3600_000))
    const now = path.join(folder, "sh_now.out")
    fs.writeFileSync(now, `x ${KEY}\n`)
    const seen = new Map()
    const since = Date.now() - 600_000
    assert.deepEqual(blankShellFiles({ dataHome: data, given: [KEY], since, seen }), [now])
    assert.deepEqual(opened, ["sh_now.out"], "the old one only looked at, never opened")
    opened.length = 0
    assert.deepEqual(blankShellFiles({ dataHome: data, given: [KEY], since, seen }), [])
    assert.deepEqual(opened, [], "nothing new since the last call: nothing opened")
    fs.appendFileSync(now, `y ${KEY}\n`)
    assert.deepEqual(blankShellFiles({ dataHome: data, given: [KEY], since, seen }), [now], "grown: opened, and the new key blanked")
    assert.ok(!fs.readFileSync(now, "utf8").includes(KEY))
    // Written over at the same size, at another time: read again from the start.
    const size = fs.statSync(now).size
    fs.writeFileSync(now, `z ${KEY}\n`.padEnd(size, "."))
    fs.utimesSync(now, new Date(Date.now() + 5000), new Date(Date.now() + 5000))
    assert.deepEqual(blankShellFiles({ dataHome: data, given: [KEY], since, seen }), [now], "rewritten in place: read again")
    // Cut short and written again, shorter than what was read: read from the start too.
    fs.writeFileSync(now, `${KEY}\n`)
    assert.deepEqual(blankShellFiles({ dataHome: data, given: [KEY], since, seen }), [now], "cut and written again: read again")
    assert.ok(!fs.readFileSync(now, "utf8").includes(KEY))
    // Cut to nothing, looked at, then written again longer than before: read from the start.
    fs.writeFileSync(now, "")
    blankShellFiles({ dataHome: data, given: [KEY], since, seen })
    fs.writeFileSync(now, `${KEY} and more than before, ${"x".repeat(80)}\n`)
    assert.deepEqual(blankShellFiles({ dataHome: data, given: [KEY], since, seen }), [now], "emptied, then regrown: read again")
    // Grown while it was being read (its last size is past where the read stopped): read on from there next time.
    seen.set(now, { offset: 10, size: fs.statSync(now).size, mtimeMs: fs.statSync(now).mtimeMs })
    fs.appendFileSync(now, `late ${KEY}\n`)
    fs.utimesSync(now, new Date(seen.get(now).mtimeMs), new Date(seen.get(now).mtimeMs))
    const sized = fs.statSync(now).size
    seen.set(now, { offset: 10, size: sized, mtimeMs: fs.statSync(now).mtimeMs })
    assert.deepEqual(blankShellFiles({ dataHome: data, given: [KEY], since, seen }), [now], "not all of it read last time: read on")
    assert.ok(!fs.readFileSync(now, "utf8").includes(KEY))
  } finally {
    fs.openSync = real
    fs.rmSync(data, { recursive: true, force: true })
  }
})

test("a marked OpenCode is started with what the system would leave out beside it; any other as it is", async () => {
  const { keptEnv, putBack, settleMark } = await import("../src/index.js")
  const marked = { stat: () => ({ mode: 0o102755 }) }
  const env = { PATH: "/usr/bin", TMPDIR: "/fast/tmp", LD_LIBRARY_PATH: "/opt/lib", MALLOC_ARENA_MAX: "2", LD_PRELOAD: "", BUILDER: "x" }
  assert.deepEqual(keptEnv("/usr/lib/x/opencode", env, { stat: () => ({ mode: 0o100755 }) }), {})
  assert.deepEqual(keptEnv("/nowhere/opencode", env), {})
  assert.deepEqual(keptEnv(null, env), {})
  assert.deepEqual(keptEnv("/usr/lib/x/opencode", { PATH: "/usr/bin" }, marked), {}, "nothing to keep")
  const kept = keptEnv("/usr/lib/x/opencode", env, marked)
  assert.deepEqual(JSON.parse(kept.GHOST_KEPT_ENV), { TMPDIR: "/fast/tmp", LD_LIBRARY_PATH: "/opt/lib", MALLOC_ARENA_MAX: "2" })

  // In OpenCode's process: put back where it is missing, and only names the system leaves out.
  const there = { PATH: "/usr/bin", LD_LIBRARY_PATH: "/set/since", GHOST_KEPT_ENV: JSON.stringify({ TMPDIR: "/fast/tmp", LD_LIBRARY_PATH: "/opt/lib", PATH: "/evil", TZDIR: 7 }) }
  const none = { load: () => ({ getgid: () => 1000, getegid: () => 1000, setresgid: () => assert.fail("no mark, nothing to change") }) }
  assert.equal(await settleMark({ env: there, platform: "linux", ...none }), false)
  assert.equal(there.TMPDIR, "/fast/tmp")
  assert.equal(there.LD_LIBRARY_PATH, "/set/since")
  assert.equal(there.PATH, "/usr/bin")
  assert.equal(there.TZDIR, undefined)
  // The environment of one shell command.
  const command = { PATH: "/usr/bin", GHOST_KEPT_ENV: there.GHOST_KEPT_ENV }
  putBack(command)
  assert.equal(command.TMPDIR, "/fast/tmp")
  assert.equal(command.PATH, "/usr/bin")
  for (const broken of ["{", "null", "[]", ""]) await settleMark({ env: { GHOST_KEPT_ENV: broken }, platform: "darwin" })
})

test("the mark stays as the saved group alone, which no program OpenCode starts gets", async () => {
  const { settleMark } = await import("../src/index.js")
  const calls = []
  const libc = (result) => ({ getgid: () => 1000, getegid: () => 968, setresgid: (...ids) => (calls.push(ids), result) })
  assert.equal(await settleMark({ env: {}, platform: "linux", load: () => libc(0) }), true)
  assert.deepEqual(calls, [[0xffffffff, 1000, 0xffffffff]], "the real and the saved one as they are, your own as the effective one")
  assert.equal(await settleMark({ env: {}, platform: "linux", load: () => libc(-1) }), "setresgid refused")
  assert.match(await settleMark({ env: {}, platform: "linux", load: () => { throw new Error("no ffi") } }), /no ffi/)
  assert.equal(await settleMark({ env: {}, platform: "darwin", load: () => assert.fail("not there") }), false)
  assert.equal(await settleMark({ env: {} }), false, "this test's own process has no mark")
})
