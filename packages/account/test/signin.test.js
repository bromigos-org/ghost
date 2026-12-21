import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { createEventLog, jsonlSink } from "../../session/src/index.js"
import { accessToken, createAccountSync, currentToken, keptSignIn, signInFile } from "../src/index.js"
import { loginCommand, logoutCommand, whoamiCommand } from "../src/cli.js"
import { fakeAccountService, fakeStore } from "./fakes.mjs"
import { tempDir } from "../../../test/temp.js"

const quick = () => Promise.resolve()

function home() {
  const root = tempDir("ghost-signin-")
  const configFile = path.join(root, "config", "ghost-shift", "ghost.json")
  return { root, configFile, events: path.join(root, "state", "ghost-shift", "sessions"), work: path.join(root, "work") }
}

test("ghost login with a Bromigos account links ghost to BRODEC: its sessions land under that account, and it stays signed in (brodec#712)", async () => {
  const accounts = {}
  const service = await fakeAccountService({ accounts, sub: "acct-ana", name: "ana" })
  const store = await fakeStore({ accounts, members: { acme: ["acct-ana"] } })
  const { configFile, events, work } = home()
  // No PATH: no secret-tool, so the sign-in is kept in the file (never the tester's own keyring).
  const env = { BROMIGOS_AUTH_URL: service.url }
  try {
    const lines = []
    const code = await loginCommand([], { configFile, env, sleep: quick, log: (line) => lines.push(line), error: (line) => lines.push(line) })
    assert.equal(code, 0, lines.join("\n"))
    assert.match(lines[0], /open http:\/\/127\.0\.0\.1:\d+\/activate\?user_code=ABCD-EFGH on any device and approve the code ABCD-EFGH/)
    assert.match(lines.at(-1), /^Signed in as ana\. ghost stays signed in on this computer until you run ghost logout/)
    assert.equal(service.state.polls, 2, "it waited while the code was pending")
    assert.equal(service.state.scopes[0], "openid offline_access profile email lab:read ghosts:send", "never ghosts:answer or ghosts:share")
    const kept = JSON.parse(fs.readFileSync(signInFile(configFile), "utf8"))
    assert.equal(fs.statSync(signInFile(configFile)).mode & 0o777, 0o600)
    assert.deepEqual([kept.sub, kept.name, kept.how, kept.refresh_token], ["acct-ana", "ana", "device", "ref-1"])

    // A ghost started later (a new process: nothing in memory) sends its session under that account.
    const log = createEventLog({ sinks: [jsonlSink(events)] })
    await log.emit("ses_linked", "session.started", { folder: work })
    await log.emit("ses_linked", "state.changed", { state: "working" })
    const sync = createAccountSync({ events, account: { store: store.url }, companyFolders: { [work]: "acme" } }, { env, configFile })
    const result = await sync.pass()
    assert.deepEqual([result.sent, result.error], [2, null])
    const [session] = [...store.sessions.values()]
    assert.equal(session.opened_by, "acct-ana", "the same account BRODEC reads with")

    // whoami says who, and where the sessions go.
    const said = []
    assert.equal(await whoamiCommand([], { config: { account: { store: store.url } }, configFile, env, log: (line) => said.push(line) }), 0)
    assert.deepEqual(said, ["Signed in as ana.", `Your ghost sessions go to ${new URL(store.url).host}.`])
  } finally {
    await service.close()
    await store.close()
  }
})

test("kept signed in: an access token about to run out is refreshed, the rotated refresh token kept first; only a refused refresh signs out", async () => {
  const accounts = {}
  const service = await fakeAccountService({ accounts, expiresIn: 3600 })
  const { configFile } = home()
  const env = { BROMIGOS_AUTH_URL: service.url }
  try {
    assert.equal(await loginCommand(["--store", "file"], { configFile, env, sleep: quick, log: () => {}, error: () => {} }), 0)
    const kept = keptSignIn({ configFile, env })
    const lockFile = path.join(path.dirname(configFile), "sign-in.lock")
    let clock = Date.now()
    const now = () => clock
    assert.equal((await currentToken({ kept, lockFile, env, now })).token, "acc-1", "still good: no refresh")
    clock += 3600_000 // an hour later, as after a night asleep
    const refreshed = await currentToken({ kept, lockFile, env, now })
    assert.equal(refreshed.token, "acc-2")
    assert.equal(kept.read().refresh_token, "ref-2", "the rotated refresh token is kept")
    assert.ok(!service.state.refresh.has("ref-1"), "the old one is spent")
    assert.equal(fs.existsSync(lockFile), false, "the lock is let go")
    // Two ghosts at once never spend the same refresh token: one refreshes, the other reads what it kept.
    clock += 3600_000
    const both = await Promise.all([currentToken({ kept, lockFile, env, now }), currentToken({ kept, lockFile, env, now })])
    assert.deepEqual(both.map((got) => got.token), ["acc-3", "acc-3"])
    // The service down: the sign-in stays, nothing is lost.
    clock += 3600_000
    const offline = () => Promise.reject(new TypeError("fetch failed"))
    const down = await currentToken({ kept, lockFile, env, now, fetchImpl: offline })
    assert.deepEqual([down.token, down.why], [null, "unreachable"])
    assert.equal(kept.read().refresh_token, "ref-3")
    assert.equal((await currentToken({ kept, lockFile, env, now })).token, "acc-4")
    // Revoked elsewhere: signed out, and it says so.
    service.state.refresh.clear()
    clock += 3600_000
    const revoked = await currentToken({ kept, lockFile, env, now })
    assert.deepEqual([revoked.token, revoked.why], [null, "revoked"])
    assert.equal(kept.read().revoked, true, "kept as revoked: nothing here takes it as a sign-in any more")
    const again = await currentToken({ kept, lockFile, env, now, fetchImpl: () => assert.fail("asked the service again") })
    assert.deepEqual([again.token, again.why], [null, "revoked"])
    // A refresh that read the record before it was marked, and waited on the lock meanwhile, finds it revoked there.
    const marked = kept.read()
    let reads = 0
    const before = { ...kept, read: () => (reads++ === 0 ? { ...marked, revoked: undefined } : kept.read()) }
    const waited = await currentToken({ kept: before, lockFile, env, now, fetchImpl: () => assert.fail("asked the service again") })
    assert.deepEqual([waited.token, waited.why], [null, "revoked"])
    assert.equal(reads, 2, "it read again under the lock")
  } finally {
    await service.close()
  }
})

test("ghost logout revokes and forgets the sign-in; BROMIGOS_TOKEN stands in for it, alone", async () => {
  const accounts = {}
  const service = await fakeAccountService({ accounts })
  const { configFile } = home()
  const env = { BROMIGOS_AUTH_URL: service.url }
  try {
    assert.equal(await loginCommand([], { configFile, env, sleep: quick, log: () => {}, error: () => {} }), 0)
    assert.equal(await accessToken({ env, configFile }), "acc-1")
    assert.equal(await accessToken({ env: { ...env, BROMIGOS_TOKEN: "bmg_pat_x" }, configFile }), "bmg_pat_x")
    const said = []
    assert.equal(await logoutCommand([], { configFile, env, log: (line) => said.push(line) }), 0)
    assert.match(said[0], /^Signed out of ana\./)
    assert.deepEqual(service.state.revoked, ["ref-1"])
    assert.equal(fs.existsSync(signInFile(configFile)), false)
    assert.equal(await accessToken({ env, configFile }), null)
    const after = []
    assert.equal(await whoamiCommand(["--json"], { config: {}, configFile, env, log: (line) => after.push(line) }), 3)
    assert.equal(JSON.parse(after[0]).signed_in, false)
  } finally {
    await service.close()
  }
})

test("an account service with no session scopes yet still signs in, and says what that means; a declined code says so", async () => {
  const accounts = {}
  const service = await fakeAccountService({ accounts, refuseScopes: true })
  const { configFile } = home()
  const env = { BROMIGOS_AUTH_URL: service.url }
  try {
    const lines = []
    assert.equal(await loginCommand([], { configFile, env, sleep: quick, log: (line) => lines.push(line), error: () => {} }), 0)
    assert.equal(service.state.scopes[1], "openid offline_access profile email")
    assert.ok(lines.some((line) => /gives no session scopes yet/.test(line)))
    assert.equal(await loginCommand(["--store", "nowhere"], { configFile, env, log: () => {}, error: () => {} }), 2)
  } finally {
    await service.close()
  }
})
