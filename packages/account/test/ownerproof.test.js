import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { forgetOwnerAccount, keepOwnerAccount, markSignedOut, newAskKey, OWNER_DOMAIN, ownerKey, ownerSigner, registerOwnerKey, signOwnerCall, unreached } from "../src/ownerproof.js"
import { loginCommand, logoutCommand } from "../src/cli.js"
import { keptSignIn } from "../src/signin.js"
import { fakeAccountService } from "./fakes.mjs"

const made = []
const temp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-owner-"))
  made.push(dir)
  return dir
}
test.after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true })
})
// As the plugin reads it: the key's account, only for the login kept beside ghost.json now.
const liveOf = (state, configFile) =>
  ownerSigner(state, {
    signedIn: () => {
      try {
        return JSON.parse(fs.readFileSync(path.join(path.dirname(configFile), "sign-in.json"), "utf8"))
      } catch {
        return null
      }
    },
  })
const open = (proof) => {
  const [body, sig] = proof.split(".")
  return { text: Buffer.from(body, "base64url"), sig: Buffer.from(sig, "base64url"), payload: JSON.parse(Buffer.from(body, "base64url").toString("utf8")) }
}

test("a builder call is signed over exactly the call, its session and its turn", () => {
  const key = ownerKey(temp())
  const args = { company: "bromigos", card: "EXA-4526", kind: "engine", key: "ghost-key-0001", text: "words are not signed" }
  const proof = signOwnerCall({ key, sub: "owner-sub", company: "bromigos", op: "start", args, session: "ses_1", turn: "msg_2", now: () => 1_800_000_000_000, jti: "j".repeat(24) })
  const { text, sig, payload } = open(proof)
  assert.deepEqual(payload, { v: 1, sub: "owner-sub", company: "bromigos", op: "start", key: "ghost-key-0001", machine: key.key, session: "ses_1", turn: "msg_2", iat: 1_800_000_000, exp: 1_800_000_120, jti: "j".repeat(24), card: "EXA-4526", kind: "engine" })
  const publicKey = crypto.createPublicKey(key.privateKey)
  assert.ok(crypto.verify(null, Buffer.concat([Buffer.from(OWNER_DOMAIN), text]), publicKey, sig))
  assert.ok(!crypto.verify(null, text, publicKey, sig), "the domain is part of what is signed")
})

test("a call ghost can't sign goes unsigned", () => {
  const key = ownerKey(temp())
  const good = { key, sub: "owner-sub", company: "bromigos", op: "stop", args: { key: "ghost-key-0001", builder: "bld_x" }, session: "ses_1", turn: "msg_1" }
  assert.ok(signOwnerCall(good))
  for (const bad of [{ company: "Bromigos" }, { company: undefined }, { sub: "" }, { session: "a b" }, { turn: undefined }, { args: { key: "short" } }, { args: { key: "ghost-key-0001", card: 7 } }, { args: { key: "ghost-key-0001", card: "é" } }, { key: null }])
    assert.equal(signOwnerCall({ ...good, ...bad }), null, JSON.stringify(Object.keys(bad)))
  const steer = { ...good, op: "steer" }
  assert.equal(open(signOwnerCall({ ...steer, on: "vector:VECTOR" })).payload.on, "vector:VECTOR", "the Lead's own steer names whose message it was")
  assert.equal(open(signOwnerCall(steer)).payload.on, undefined, "on the person's own word: as before")
  for (const op of ["stop", "queue_pr"]) assert.equal(signOwnerCall({ ...good, op, on: "vector:VECTOR" }), null, `${op}: the person's alone`)
  assert.match(newAskKey(), /^ghost-[A-Za-z0-9_-]{20}$/)
})

test("the signer is this computer's key and the account login kept, and only both", () => {
  const dir = temp()
  assert.equal(ownerSigner(dir), null, "nothing yet")
  const key = ownerKey(dir)
  assert.equal(ownerSigner(dir), null, "a key, no account")
  keepOwnerAccount(dir, "owner-sub")
  assert.deepEqual({ ...ownerSigner(dir), key: ownerSigner(dir).key.key }, { sub: "owner-sub", key: key.key })
  assert.equal(fs.statSync(path.join(dir, "ghost-owner", "account.json")).mode & 0o077, 0, "this user only")
  forgetOwnerAccount(dir)
  assert.equal(ownerSigner(dir), null, "signed out: nothing is signed")
})

test("login registers the key in each company you own and says what each answered", async () => {
  const key = ownerKey(temp())
  const seen = []
  const fetchImpl = async (url, options = {}) => {
    seen.push([options.method ?? "GET", new URL(url).pathname, options.body ? JSON.parse(options.body) : null, options.redirect])
    const at = new URL(url).pathname
    const json = (status, body) => ({ status, json: async () => body })
    if (at === "/v1/me") return json(200, { tenants: [{ slug: "bromigos", role: "owner" }, { slug: "nolgia", role: "member" }, { slug: "other", role: "owner" }] })
    if (at === "/v1/t/bromigos/own/ghost-owner-keys") return json(200, { status: "registered" })
    return json(409, { error: { code: "taken" } })
  }
  const done = await registerOwnerKey({ store: "https://sessions.example.org", token: "t", key, name: "workstation", fetchImpl })
  assert.deepEqual(done, { companies: [{ company: "bromigos", status: "registered" }, { company: "other", status: "taken" }] })
  assert.deepEqual(seen.slice(1).map(([method, at, body]) => [method, at, body]), [
    ["POST", "/v1/t/bromigos/own/ghost-owner-keys", { key: key.key, name: "workstation" }],
    ["POST", "/v1/t/other/own/ghost-owner-keys", { key: key.key, name: "workstation" }],
  ])
  assert.ok(seen.every((call) => call[3] === "error"), "no redirect carries the token")
  assert.deepEqual(await registerOwnerKey({ store: "https://x", token: "t", key, name: "w", fetchImpl: async () => ({ status: 503, json: async () => null }) }), { error: "the session store answered 503", companies: [] })
  const untrusted = async () => {
    throw Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("unable to verify the first certificate"), { code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE" }) })
  }
  const said = await registerOwnerKey({ store: "https://x", token: "t", key, name: "w", fetchImpl: untrusted })
  assert.match(said.error, /doesn't trust the session store's certificate \(UNABLE_TO_VERIFY_LEAF_SIGNATURE\).*ghost login again/)
  assert.match(unreached("CERT_HAS_EXPIRED"), /certificate is wrong \(CERT_HAS_EXPIRED\)/)
  assert.match(unreached("ERR_TLS_CERT_ALTNAME_INVALID"), /made for another name/)
  assert.match(unreached("ECONNREFUSED"), /did not answer \(ECONNREFUSED\)/)
})

test("login registers for the account just signed in, and a failed registration leaves no one signing", async () => {
  const state = temp()
  const configFile = path.join(temp(), "ghost-shift", "ghost.json")
  ownerKey(state)
  keepOwnerAccount(state, "earlier-account")
  const service = await fakeAccountService({ accounts: {}, sub: "acct-new", name: "new" })
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
  const storeAnswers = (keys) => async (url, options = {}) => {
    if (!String(url).startsWith("https://sessions.example.org")) return fetch(url, options)
    const at = new URL(url).pathname
    if (at === "/v1/me") return json(200, { tenants: [{ slug: "bromigos", role: "owner" }] })
    if (at === "/v1/t/bromigos/own/ghost-owner-keys") return json(keys, keys === 200 ? { status: "registered" } : {})
    return json(404, {})
  }
  const lines = []
  const quiet = { log: (line) => lines.push(line), error: (line) => lines.push(line), sleep: () => Promise.resolve() }
  const env = { BROMIGOS_AUTH_URL: service.url }
  const config = { account: { store: "https://sessions.example.org" } }
  try {
    assert.equal(await loginCommand([], { config, configFile, stateDir: state, env, fetchImpl: storeAnswers(503), ...quiet }), 0, lines.join("\n"))
    assert.equal(liveOf(state, configFile), null, "the earlier account no longer signs, and the new one isn't registered")
    assert.match(lines.at(-1), /this computer's key for your builders: bromigos failed/)
    assert.equal(await loginCommand([], { config, configFile, stateDir: state, env, fetchImpl: storeAnswers(200), ...quiet }), 0, lines.join("\n"))
    assert.equal(liveOf(state, configFile).sub, "acct-new", "the account just signed in")
    assert.match(lines.at(-1), /Your ghost here may start your builders in bromigos/)
    // A logout while the registration is on its way: it never signs again.
    forgetOwnerAccount(state)
    const slow = async (url, options) => {
      if (String(url).endsWith("/own/ghost-owner-keys")) fs.rmSync(path.join(path.dirname(configFile), "sign-in.json"), { force: true })
      return storeAnswers(200)(url, options)
    }
    assert.equal(await loginCommand([], { config, configFile, stateDir: state, env, fetchImpl: slow, ...quiet }), 0)
    assert.equal(ownerSigner(state), null, "signed out before the registration came back: nothing signs")
    // A registration that comes back while logout waits on the revocation: logout still ends with nothing signing.
    assert.equal(await loginCommand([], { config, configFile, stateDir: state, env, fetchImpl: storeAnswers(200), ...quiet }), 0)
    assert.equal(ownerSigner(state).sub, "acct-new")
    let raced = false
    const mark = JSON.parse(fs.readFileSync(path.join(state, "ghost-owner", "account.json"), "utf8")).login
    const revoking = async (url, options) => {
      if (/revoke/.test(String(url))) {
        keepOwnerAccount(state, "acct-new", () => true, mark)
        raced = true
      }
      return fetch(url, options)
    }
    assert.equal(await logoutCommand([], { configFile, stateDir: state, env, fetchImpl: revoking, ...quiet }), 0)
    assert.equal(ownerSigner(state), null, "logged out: this login's registration, kept again meanwhile, is forgotten")
    assert.equal(liveOf(state, configFile), null, "and nothing signs")
    assert.ok(raced, "the account was kept again while the revocation was on its way")
  } finally {
    await service.close()
  }
})

test("keeping the account checks the sign-in under the same lock logout takes", async () => {
  const state = temp()
  const signedIn = path.join(temp(), "sign-in.json")
  fs.writeFileSync(signedIn, "{}")
  const lock = path.join(state, "ghost-owner", "account.lock")
  fs.mkdirSync(path.dirname(lock), { recursive: true })
  fs.writeFileSync(lock, "")
  // Another ghost (a logout) holds the lock, removes the sign-in, then lets go.
  const other = spawn(process.execPath, ["-e", `setTimeout(() => { require("fs").rmSync(${JSON.stringify(signedIn)}); require("fs").rmSync(${JSON.stringify(lock)}) }, 300)`])
  const exited = new Promise((resolve) => other.on("exit", resolve))
  const kept = keepOwnerAccount(state, "acct-new", () => fs.existsSync(signedIn))
  await exited
  assert.equal(kept, false, "it waited for the lock, then found the sign-in gone")
  assert.equal(ownerSigner(state), null)
  assert.equal(fs.existsSync(lock), false, "the lock is let go")
})

test("a lock is never taken over, and forgetting goes ahead under a live one", () => {
  const state = temp()
  ownerKey(state)
  keepOwnerAccount(state, "acct-new")
  assert.equal(ownerSigner(state).sub, "acct-new", "signing before")
  const lock = path.join(state, "ghost-owner", "account.lock")
  fs.writeFileSync(lock, "999999999 dead-holder")
  forgetOwnerAccount(state, { waitMs: 100 })
  assert.equal(ownerSigner(state), null, "forgotten while another holds the lock")
  assert.equal(fs.readFileSync(lock, "utf8"), "999999999 dead-holder", "its lock is never removed by another")
  fs.rmSync(lock)
})

test("whatever is left in account.json, ghost signs only while the sign-in kept here names that account", () => {
  const state = temp()
  ownerKey(state)
  keepOwnerAccount(state, "acct-old", () => true, "000000000000001-a")
  let kept = { sub: "acct-old", login: "000000000000001-a" }
  const read = () => ownerSigner(state, { signedIn: () => kept })
  assert.equal(read().sub, "acct-old")
  kept = null
  assert.equal(read(), null, "logged out: a keeper that wrote account.json late signs nothing")
  kept = { sub: "acct-new", login: "000000000000002-b" }
  assert.equal(read(), null, "another account signed in: the old account's file signs nothing")
  kept = { sub: "acct-old", login: "000000000000003-c" }
  assert.equal(read(), null, "the same account signed in again: the old login's file signs nothing")
})

test("logout waits for a refresh on its way, and works with a broken key folder", async () => {
  const configFile = path.join(temp(), "ghost-shift", "ghost.json")
  fs.mkdirSync(path.dirname(configFile), { recursive: true })
  fs.writeFileSync(path.join(path.dirname(configFile), "sign-in.json"), JSON.stringify({ sub: "acct-a" }))
  const lock = path.join(path.dirname(configFile), "sign-in.lock")
  fs.writeFileSync(lock, "")
  const brokenState = path.join(temp(), "a-file-not-a-folder")
  fs.writeFileSync(brokenState, "")
  const said = []
  const out = logoutCommand([], { configFile, stateDir: brokenState, env: {}, log: (line) => said.push(line), error: (line) => said.push(line) })
  await new Promise((resolve) => setTimeout(resolve, 300))
  assert.ok(fs.existsSync(path.join(path.dirname(configFile), "sign-in.json")), "it waits while a refresh holds the lock")
  fs.rmSync(lock)
  assert.equal(await out, 0)
  assert.equal(fs.existsSync(path.join(path.dirname(configFile), "sign-in.json")), false, "then signs out")
  assert.ok(said.some((line) => line.startsWith("ghost logout: ")), "the key folder's trouble is said, and stopped nothing")
})

test("a store address login can't read is said, and the sign-in still worked", async () => {
  const service = await fakeAccountService({ accounts: {}, sub: "acct-new", name: "new" })
  const lines = []
  try {
    const code = await loginCommand([], { config: { account: { store: "not a url" } }, configFile: path.join(temp(), "ghost-shift", "ghost.json"), stateDir: temp(), env: { BROMIGOS_AUTH_URL: service.url }, sleep: () => Promise.resolve(), log: (line) => lines.push(line), error: (line) => lines.push(line) })
    assert.equal(code, 0, lines.join("\n"))
    assert.ok(lines.some((line) => /^Signed in as new/.test(line)))
  } finally {
    await service.close()
  }
})

test("a login that doesn't finish leaves the earlier account signing", async () => {
  const state = temp()
  ownerKey(state)
  keepOwnerAccount(state, "acct-earlier")
  const lines = []
  const refuse = async () => new Response(JSON.stringify({ error: "invalid_client" }), { status: 400, headers: { "content-type": "application/json" } })
  const code = await loginCommand([], { config: {}, configFile: path.join(temp(), "ghost-shift", "ghost.json"), stateDir: state, env: { BROMIGOS_AUTH_URL: "https://auth.invalid" }, fetchImpl: refuse, sleep: () => Promise.resolve(), log: (line) => lines.push(line), error: (line) => lines.push(line) })
  assert.notEqual(code, 0)
  assert.equal(ownerSigner(state).sub, "acct-earlier")
})

test("overlapping logins of one account: the earlier login's late registration keeps nothing", async () => {
  const service = await fakeAccountService({ accounts: {}, sub: "acct-same", name: "same" })
  const state = temp()
  const configFile = path.join(temp(), "ghost-shift", "ghost.json")
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
  let release
  const held = new Promise((resolve) => (release = resolve))
  let reached
  const atRegistration = new Promise((resolve) => (reached = resolve))
  const store = (keys, wait = null) => async (url, options = {}) => {
    if (!String(url).startsWith("https://sessions.example.org")) return fetch(url, options)
    const at = new URL(url).pathname
    if (at === "/v1/me") return json(200, { tenants: [{ slug: "bromigos", role: "owner" }] })
    if (wait) {
      reached()
      await wait
    }
    return json(keys, keys === 200 ? { status: "registered" } : {})
  }
  const quiet = { log: () => {}, error: () => {}, sleep: () => Promise.resolve() }
  const env = { BROMIGOS_AUTH_URL: service.url }
  const config = { account: { store: "https://sessions.example.org" } }
  const live = () => ownerSigner(state, { signedIn: () => JSON.parse(fs.readFileSync(path.join(path.dirname(configFile), "sign-in.json"), "utf8")) })
  try {
    // The first login's registration is held at the store; a second login of the same account finishes meanwhile, and
    // its own registration fails.
    const first = loginCommand([], { config, configFile, stateDir: state, env, fetchImpl: store(200, held), ...quiet })
    await atRegistration
    assert.equal(await loginCommand([], { config, configFile, stateDir: state, env, fetchImpl: store(503), ...quiet }), 0)
    release()
    assert.equal(await first, 0)
    assert.equal(live(), null, "the earlier login's registration came back late: nothing signs")
    assert.equal(fs.existsSync(path.join(state, "ghost-owner", "account.json")), false, "and it kept nothing")
  } finally {
    await service.close()
  }
})

test("moving the sign-in to the keyring leaves no older sign-in file to be read first", async () => {
  const bin = temp()
  const vault = path.join(temp(), "keyring.json")
  // A stand-in for secret-tool: store, lookup and clear, one secret, in a file.
  fs.writeFileSync(path.join(bin, "secret-tool"), `#!/bin/sh
case "$1" in
  store) cat > ${JSON.stringify(vault)} ;;
  lookup) [ -f ${JSON.stringify(vault)} ] && cat ${JSON.stringify(vault)} || exit 1 ;;
  clear) rm -f ${JSON.stringify(vault)} ;;
esac
`, { mode: 0o755 })
  const first = await fakeAccountService({ accounts: {}, sub: "acct-file", name: "file" })
  const second = await fakeAccountService({ accounts: {}, sub: "acct-ring", name: "ring" })
  const state = temp()
  const configFile = path.join(temp(), "ghost-shift", "ghost.json")
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
  const store = async (url, options = {}) => {
    if (!String(url).startsWith("https://sessions.example.org")) return fetch(url, options)
    return new URL(url).pathname === "/v1/me" ? json(200, { tenants: [{ slug: "bromigos", role: "owner" }] }) : json(200, { status: "registered" })
  }
  const quiet = { log: () => {}, error: () => {}, sleep: () => Promise.resolve() }
  const config = { account: { store: "https://sessions.example.org" } }
  const env = { PATH: `${bin}:/usr/bin:/bin` }
  const live = () => ownerSigner(state, { signedIn: () => keptSignIn({ configFile, env }).read() })
  try {
    assert.equal(await loginCommand(["--store", "file"], { config, configFile, stateDir: state, env: { ...env, BROMIGOS_AUTH_URL: first.url }, fetchImpl: store, ...quiet }), 0)
    assert.equal(live().sub, "acct-file")
    assert.equal(await loginCommand(["--store", "keyring"], { config, configFile, stateDir: state, env: { ...env, BROMIGOS_AUTH_URL: second.url }, fetchImpl: store, ...quiet }), 0)
    assert.equal(fs.existsSync(path.join(path.dirname(configFile), "sign-in.json")), false, "the older file is gone")
    assert.equal(live().sub, "acct-ring", "the account just signed in signs, never the file's")
    // And back to a file: the keyring's sign-in goes, so a logout leaves nothing of either to sign with.
    assert.equal(await loginCommand(["--store", "file"], { config, configFile, stateDir: state, env: { ...env, BROMIGOS_AUTH_URL: first.url }, fetchImpl: store, ...quiet }), 0)
    assert.equal(fs.existsSync(vault), false, "the keyring's older sign-in is cleared")
    assert.equal(await logoutCommand([], { configFile, stateDir: state, env, fetchImpl: store, ...quiet }), 0)
    assert.equal(live(), null, "signed out: nothing signs")
  } finally {
    await first.close()
    await second.close()
  }
})

test("a logout forgets only its own login's registration, never a newer one", () => {
  const state = temp()
  ownerKey(state)
  keepOwnerAccount(state, "acct-same", () => true, "000000000000002-new")
  forgetOwnerAccount(state, { onlyLogin: "000000000000001-old" })
  assert.equal(JSON.parse(fs.readFileSync(path.join(state, "ghost-owner", "account.json"), "utf8")).login, "000000000000002-new", "a newer login's stays")
  forgetOwnerAccount(state, { onlyLogin: null })
  assert.ok(fs.existsSync(path.join(state, "ghost-owner", "account.json")), "a sign-in from before marks forgets no marked registration")
  forgetOwnerAccount(state, { onlyLogin: "000000000000002-new" })
  assert.equal(fs.existsSync(path.join(state, "ghost-owner", "account.json")), false, "its own goes")
})

test("a newer login drops what an older one registered, never the other way round", () => {
  const state = temp()
  ownerKey(state)
  const older = "000000000000001-aaaa"
  const newer = "000000000000002-bbbb"
  keepOwnerAccount(state, "acct", () => true, newer)
  forgetOwnerAccount(state, { olderThan: older })
  assert.equal(JSON.parse(fs.readFileSync(path.join(state, "ghost-owner", "account.json"), "utf8")).login, newer, "an older login, come back late, drops nothing newer")
  forgetOwnerAccount(state, { olderThan: newer })
  assert.ok(fs.existsSync(path.join(state, "ghost-owner", "account.json")), "the same login's stays at its own login")
  forgetOwnerAccount(state, { olderThan: newer, orSame: true })
  assert.equal(fs.existsSync(path.join(state, "ghost-owner", "account.json")), false, "its logout drops it")
  keepOwnerAccount(state, "acct", () => true, older)
  forgetOwnerAccount(state, { olderThan: newer })
  assert.equal(fs.existsSync(path.join(state, "ghost-owner", "account.json")), false, "a newer login drops an older one's")
})

test("a keyring that won't clear leaves an older login that signs nothing", async () => {
  const bin = temp()
  const vault = path.join(temp(), "keyring.json")
  fs.writeFileSync(path.join(bin, "secret-tool"), `#!/bin/sh
case "$1" in
  store) cat > ${JSON.stringify(vault)} ;;
  lookup) [ -f ${JSON.stringify(vault)} ] && cat ${JSON.stringify(vault)} || exit 1 ;;
  clear) exit 1 ;;
esac
`, { mode: 0o755 })
  const service = await fakeAccountService({ accounts: {}, sub: "acct-one", name: "one" })
  const state = temp()
  const configFile = path.join(temp(), "ghost-shift", "ghost.json")
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
  const store = (keys) => async (url, options = {}) => {
    if (!String(url).startsWith("https://sessions.example.org")) return fetch(url, options)
    return new URL(url).pathname === "/v1/me" ? json(200, { tenants: [{ slug: "bromigos", role: "owner" }] }) : json(keys, keys === 200 ? { status: "registered" } : {})
  }
  const lines = []
  const quiet = { log: (line) => lines.push(line), error: (line) => lines.push(line), sleep: () => Promise.resolve() }
  const config = { account: { store: "https://sessions.example.org" } }
  const env = { PATH: `${bin}:/usr/bin:/bin`, BROMIGOS_AUTH_URL: service.url }
  const live = () => ownerSigner(state, { signedIn: () => keptSignIn({ configFile, env }).read() })
  try {
    assert.equal(await loginCommand(["--store", "keyring"], { config, configFile, stateDir: state, env, fetchImpl: store(200), ...quiet }), 0)
    assert.equal(live().sub, "acct-one")
    // A file login whose registration fails; the keyring won't clear its older sign-in.
    assert.equal(await loginCommand(["--store", "file"], { config, configFile, stateDir: state, env, fetchImpl: store(503), ...quiet }), 0)
    assert.ok(lines.some((line) => /keyring kept an older sign-in/.test(line)))
    assert.equal(await logoutCommand([], { configFile, stateDir: state, env, fetchImpl: store(200), ...quiet }), 0)
    assert.ok(fs.existsSync(vault), "the older keyring sign-in is still there")
    assert.equal(live(), null, "and it signs nothing: the newer login dropped its registration")
    // Signed in to the keyring alone, then out, with the keyring still refusing to clear: nothing signs.
    assert.equal(await loginCommand(["--store", "keyring"], { config, configFile, stateDir: state, env, fetchImpl: store(200), ...quiet }), 0)
    assert.equal(live().sub, "acct-one")
    assert.equal(await logoutCommand([], { configFile, stateDir: state, env, fetchImpl: store(200), ...quiet }), 0)
    assert.ok(lines.some((line) => /keyring would not clear the sign-in/.test(line)))
    assert.equal(live(), null, "the keyring kept the sign-in, and nothing signs")
  } finally {
    await service.close()
  }
})

test("a logout that can't read the sign-in leaves nothing signing", async () => {
  const state = temp()
  ownerKey(state)
  keepOwnerAccount(state, "acct", () => true, "000000000000005-mark")
  const bin = temp()
  // A keyring that won't answer now.
  fs.writeFileSync(path.join(bin, "secret-tool"), "#!/bin/sh\nexit 1\n", { mode: 0o755 })
  const lines = []
  const code = await logoutCommand([], { configFile: path.join(temp(), "ghost-shift", "ghost.json"), stateDir: state, env: { PATH: `${bin}:/usr/bin:/bin` }, fetchImpl: () => assert.fail("no call"), log: (line) => lines.push(line), error: (line) => lines.push(line) })
  assert.equal(code, 0)
  assert.equal(fs.existsSync(path.join(state, "ghost-owner", "account.json")), false, "every registration went")
})

test("after a logout, no login made before it is kept or signs, even when its sign-in comes back", () => {
  const state = temp()
  ownerKey(state)
  const before = "000000000000010-mark"
  keepOwnerAccount(state, "acct", () => true, before)
  const live = (kept) => ownerSigner(state, { signedIn: () => kept })
  assert.equal(live({ sub: "acct", login: before }).sub, "acct")
  markSignedOut(state, () => 20)
  assert.equal(live({ sub: "acct", login: before }), null, "its sign-in came back (a keyring that answers again): nothing signs")
  assert.equal(keepOwnerAccount(state, "acct", () => true, before), false, "a late registration of it keeps nothing")
  assert.equal(keepOwnerAccount(state, "acct", () => true, "000000000000020-same-ms"), false, "a login in the logout's own millisecond is not after it")
  fs.writeFileSync(path.join(state, "ghost-owner", "signed-out"), "garbage")
  assert.equal(keepOwnerAccount(state, "acct", () => true, "000000000000099-mark"), false, "an unreadable line: nothing is kept")
  fs.writeFileSync(path.join(state, "ghost-owner", "signed-out"), "000000000000020\n")
  const after = "000000000000030-mark"
  assert.equal(keepOwnerAccount(state, "acct", () => true, after), true, "a login after the logout is kept")
  assert.equal(live({ sub: "acct", login: after }).sub, "acct")
})

test("a logout line that can't be read, or is malformed, stops a registration that was signing", () => {
  const state = temp()
  ownerKey(state)
  const mark = "000000000000010-mark"
  keepOwnerAccount(state, "acct", () => true, mark)
  const live = () => ownerSigner(state, { signedIn: () => ({ sub: "acct", login: mark }) })
  assert.equal(live().sub, "acct")
  const line = path.join(state, "ghost-owner", "signed-out")
  for (const bad of [" 000000000000005\n", "000000000000005\n\n", "\t000000000000005"]) {
    fs.writeFileSync(line, bad)
    assert.equal(live(), null, JSON.stringify(bad))
  }
  fs.rmSync(line)
  fs.mkdirSync(line)
  assert.equal(live(), null, "a line that can't be read (here a folder): nothing signs")
  fs.rmSync(line, { recursive: true })
  assert.equal(live().sub, "acct", "no line: as before")
})

test("a logout that can't write its line removes the key, so nothing signs", async () => {
  const state = temp()
  const key = ownerKey(state)
  keepOwnerAccount(state, "acct", () => true, "000000000000010-mark")
  // The line can't be written: a folder stands where its temporary file goes.
  fs.mkdirSync(path.join(state, "ghost-owner", "signed-out.tmp"))
  const lines = []
  const code = await logoutCommand([], { configFile: path.join(temp(), "ghost-shift", "ghost.json"), stateDir: state, env: {}, log: (line) => lines.push(line), error: (line) => lines.push(line) })
  assert.equal(code, 0)
  assert.ok(lines.some((line) => /builder key is removed instead/.test(line)), lines.join("\n"))
  assert.equal(fs.existsSync(path.join(state, "ghost-owner", "key.pem")), false)
  assert.equal(ownerSigner(state, { signedIn: () => ({ sub: "acct", login: "000000000000010-mark" }) }), null)
  assert.ok(key.key)
})

test("ghost login opens the approval page in the browser, and still prints it", async () => {
  const service = await fakeAccountService({ accounts: {}, sub: "acct-open", name: "open" })
  const lines = []
  const opened = []
  try {
    const code = await loginCommand([], { config: {}, configFile: path.join(temp(), "ghost-shift", "ghost.json"), stateDir: temp(), env: { BROMIGOS_AUTH_URL: service.url }, open: (url) => (opened.push(url), true), sleep: () => Promise.resolve(), log: (line) => lines.push(line), error: (line) => lines.push(line) })
    assert.equal(code, 0, lines.join("\n"))
    assert.equal(opened.length, 1)
    assert.match(opened[0], /\/activate\?user_code=ABCD-EFGH$/, "the page with the code filled in")
    const said = lines.join("\n")
    assert.match(said, /Opening your browser/)
    assert.ok(said.includes(opened[0]) && said.includes("ABCD-EFGH"), "the address and the code are printed too")
  } finally {
    await service.close()
  }
})

test("ghost login with no browser to open says where to go, as before", async () => {
  const service = await fakeAccountService({ accounts: {}, sub: "acct-headless", name: "headless" })
  const lines = []
  try {
    const failing = () => {
      throw new Error("no browser")
    }
    const code = await loginCommand([], { config: {}, configFile: path.join(temp(), "ghost-shift", "ghost.json"), stateDir: temp(), env: { BROMIGOS_AUTH_URL: service.url }, open: failing, sleep: () => Promise.resolve(), log: (line) => lines.push(line), error: (line) => lines.push(line) })
    assert.equal(code, 0, lines.join("\n"))
    assert.ok(lines.some((line) => /^To sign in to your Bromigos account, open .*\/activate\?user_code=ABCD-EFGH on any device and approve the code ABCD-EFGH\.$/.test(line)))
    assert.ok(!lines.join("\n").includes("Opening your browser"))
  } finally {
    await service.close()
  }
})
