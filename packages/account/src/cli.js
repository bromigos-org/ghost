// `ghost sync`: one pass of your ghost sessions to your company's session store now, and what it did.
// While ghost runs it syncs by itself; this is for a check, or after the store was down.

import fs from "node:fs"
import path from "node:path"
import { accountConfig, createAccountSync, lockHistory } from "./index.js"
import { currentToken, keepInOneStore, keptSignIn, signIn, signOut } from "./signin.js"
import { forgetOwnerAccount, keepOwnerAccount, markSignedOut, ownerKey, ownerKeyDir, registerOwnerKey } from "./ownerproof.js"
import { computerName } from "./computer.js"

export const SYNC_USAGE = "usage: ghost sync [--json] [--history] [--quiet]"

export async function syncCommand(args, { config, configFile, stateHome, env = process.env, fetchImpl = fetch, token, log = console.log, error = console.error }) {
  const unknown = args.filter((arg) => !["--json", "--history", "--quiet"].includes(arg))
  if (unknown.length) {
    error(SYNC_USAGE)
    return 2
  }
  const account = accountConfig(config, { env, where: configFile })
  if (!account) {
    error(`ghost sync: no session store set. Put it in ${configFile}:\n\n  "account": { "store": "https://sessions.example.org" }\n\nUse your own lab's address (the url in bromigos ghosts.toml).`)
    return 2
  }
  const sync = createAccountSync(
    { events: path.join(stateHome, "ghost-shift", "sessions"), account, company: config.company ?? null, companyFolders: config.companyFolders ?? {}, mirror: config.mirror },
    { env, fetchImpl, configFile, ...(token ? { token } : {}) },
  )
  const json = args.includes("--json")
  // `--history`: the whole histories alone (what a running ghost starts by itself, history.js); `--quiet`: no words.
  const only = args.includes("--history")
  const say = args.includes("--quiet") ? () => {} : log
  if (only) return syncWhole(sync, { account, json, say, error: args.includes("--quiet") ? () => {} : error, note: error })
  const result = await sync.pass()
  if (json) log(JSON.stringify(result))
  else if (result.error === "signed_out" && !result.message) error("ghost sync: not signed in to your Bromigos account: run ghost login")
  else if (result.message) error(`ghost sync: ${result.message}`)
  else {
    const host = new URL(account.store).host
    log(`Sent ${result.sent} new event${result.sent === 1 ? "" : "s"} of ${result.sessions} session${result.sessions === 1 ? "" : "s"} to ${host}.`)
    if (result.skipped) log(`${result.skipped} session${result.skipped === 1 ? " belongs" : "s belong"} to no company of your account here (ghost.json "companyFolders" or "company" says which), so stayed on this computer.`)
    for (const refused of result.refused) log(`The store refused an event of ${refused.session}: ${refused.reason ?? "no reason given"}.`)
  }
  if (result.error || !account.history || json) return result.error ? (result.error === "unreachable" ? 4 : 3) : 0
  return syncWhole(sync, { account, json, say, error })
}

// `note` is heard with --quiet too: the ghost that started this writes it in its log (history.js watchHistory).
async function syncWhole(sync, { account, json, say, error, note = error }) {
  if (!sync.history) {
    error('ghost sync: whole histories stay on this computer: "account": { "history": true } in ghost.json sends them')
    return 2
  }
  const unlock = lockHistory(sync.stateDir)
  if (!unlock) {
    say("Your sessions' histories are being sent already (by the ghost that is running).")
    return 0
  }
  let told = Date.now()
  let result
  try {
    result = await sync.history({
      onProgress({ parts, bytes }) {
        if (json || Date.now() - told < 5000) return
        told = Date.now()
        say(`  ${parts} parts, ${(bytes / 1e6).toFixed(1)} MB so far`)
      },
    })
  } finally {
    unlock()
  }
  if (json) say(JSON.stringify(result))
  else if (result.error) error(`ghost sync: ${result.message ?? result.error}; what went up stays, and the next run carries on from there`)
  else if (!result.kept) say("This store keeps no whole histories; it has your ghost sessions' words.")
  else say(`Histories: ${result.parts} new part${result.parts === 1 ? "" : "s"} of ${result.sessions} session${result.sessions === 1 ? "" : "s"}, ${(result.bytes / 1e6).toFixed(1)} MB compressed.`)
  if (!json) for (const full of result.full) say(`${full.key}: ${full.message}`)
  if (!json) for (const { key, stream, turns, store } of result.behind) note(`ghost sync: ${key}${stream === "main" ? "" : ` (${stream})`} is not sent: your store has ${store} turns of it and this computer ${turns}. It is sent again when there are more here.`)
  if (!json) for (const held of result.held) say(`Not sent (${held.message}): ${held.key}`)
  return result.error ? (result.error === "unreachable" ? 4 : 3) : 0
}

export const LOGIN_USAGE = "usage: ghost login [--store keyring|file] | ghost logout | ghost whoami [--json]"
const lockOf = (configFile) => path.join(path.dirname(configFile), "sign-in.lock")

// `ghost login`: sign in to your Bromigos account with a code you approve on any device; kept until `ghost logout`.
// `open(url)` opens the approval page in this computer's browser and answers whether it asked (bin/ghost.mjs gives
// openPage; nothing opens by default, so tests never start a browser). The address is printed either way.
export async function loginCommand(args, { config = {}, configFile, stateDir = null, beforeRegister = () => {}, open = () => false, env = process.env, fetchImpl = fetch, sleep, log = console.log, error = console.error }) {
  const at = args.indexOf("--store")
  const store = at >= 0 ? args[at + 1] : null
  const rest = args.filter((arg, i) => !(i === at || i === at + 1))
  if (rest.length || (at >= 0 && !["keyring", "file"].includes(store))) {
    error(LOGIN_USAGE)
    return 2
  }
  if ((env.BROMIGOS_TOKEN || "").trim()) error("ghost login: BROMIGOS_TOKEN is set here, so ghost uses that token, not this sign-in, until you unset it.")
  const kept = keptSignIn({ configFile, store, env })
  try {
    const got = await signIn({
      kept,
      lockFile: lockOf(configFile),
      afterWrite: () => {
        if (!keepInOneStore({ kept, configFile, env })()) error("ghost login: your login keyring kept an older sign-in it would not clear; it signs nothing for your builders")
      },
      env,
      fetchImpl,
      ...(sleep ? { sleep } : {}),
      show: ({ url, code, complete, narrow }) => {
        let opened = false
        try {
          opened = open(complete || url) === true
        } catch {}
        if (opened) log(`Opening your browser to sign in to your Bromigos account: approve the code ${code} there.\nIf it didn't open, open ${complete || url} on any device.`)
        else log(`To sign in to your Bromigos account, open ${complete || url} on any device and approve the code ${code}.`)
        if (narrow) log("This account service gives no session scopes yet, so ghost signs in but sends nothing to your store.")
        log("Waiting for you to approve it…")
      },
    })
    log(`Signed in as ${got.name || "your Bromigos account"}. ghost stays signed in on this computer until you run ghost logout (kept in ${kept.where === "keyring" ? "your login keyring" : "sign-in.json beside ghost.json, only you can read it"}).`)
    // Signed in: whatever an older login registered here goes (a newer login's stays, if one finished first), so no
    // older sign-in, wherever it is kept, signs again; this login signs once its own registration is kept. A login
    // that didn't finish changes nothing.
    try {
      if (stateDir && got.login) forgetOwnerAccount(stateDir, { olderThan: got.login })
    } catch (failure) {
      error(`ghost login: ${failure.message}`)
    }
    beforeRegister()
    await registerThisComputer({ signedIn: got, config, configFile, stateDir, env, fetchImpl, log, error })
    return 0
  } catch (failure) {
    error(`ghost login: ${failure.message}`)
    return failure.code === "unreachable" ? 4 : 3
  }
}

// The sign-in kept now is still this login's (a logout, or any login since, even of the same account, is not).
export const sameLogin = (kept, signedIn) => Boolean(kept && signedIn?.login && kept.login === signedIn.login && kept.sub === signedIn.sub)

// Your own ghost coordinates as you do (ownerproof.js): this computer's key, registered for your account in each company
// you own, so the store takes your Lead's builder calls as your asks. Nothing here stops a sign-in that worked.
async function registerThisComputer({ signedIn, config, configFile, stateDir, env, fetchImpl, log, error }) {
  if (!stateDir) return
  try {
    const account = accountConfig(config, { env, where: configFile })
    const sub = signedIn?.sub
    const token = signedIn?.access_token
    // A narrow sign-in (no session scopes yet) sends nothing to your store, as login says: nothing to register.
    const sends = String(signedIn?.scope ?? "").split(" ").includes("ghosts:send")
    if (!account || !sub || !token || !sends) return
    const key = ownerKey(stateDir)
    const done = await registerOwnerKey({ store: account.store, token, key, name: computerName(), fetchImpl })
    const good = done.companies.filter((one) => ["registered", "kept"].includes(one.status)).map((one) => one.company)
    // Only while the sign-in kept here is still this account's, checked under the lock logout takes: a logout or
    // another login since then wins.
    if (good.length && keepOwnerAccount(stateDir, sub, () => sameLogin(keptSignIn({ configFile, env }).read(), signedIn), signedIn.login)) {
      log(`Your ghost here may start your builders in ${good.join(", ")} (this computer's key ${key.fingerprint}; remove it in BRODEC's devices list to stop that).`)
    }
    const not = done.companies.filter((one) => !good.includes(one.company))
    if (done.error || not.length) error(`ghost login: this computer's key for your builders: ${done.error ?? not.map((one) => `${one.company} ${one.status.replace("_", " ")}`).join(", ")}`)
  } catch (failure) {
    error(`ghost login: this computer's key for your builders was not registered: ${failure.message}`)
  }
}

export async function logoutCommand(args, { configFile, stateDir = null, env = process.env, fetchImpl = fetch, log = console.log, error = console.error }) {
  if (args.length) {
    error(LOGIN_USAGE)
    return 2
  }
  // Signed out, ghost signs no builder call here: the key stays, registered, until you remove it in BRODEC. Nothing
  // about that key stops the sign-out itself.
  // The login being signed out and any older one: a newer login's registration, kept while this logout waited, stays.
  const login = keptSignIn({ configFile, env }).read()?.login ?? null
  const forget = () => {
    try {
      // No sign-in read here (none, one from before marks, or a keyring that won't answer now): every registration
      // goes, so nothing signs once the keyring answers again.
      if (stateDir) forgetOwnerAccount(stateDir, login ? { olderThan: login, orSame: true } : {})
    } catch (failure) {
      error(`ghost logout: ${failure.message}`)
    }
  }
  forget()
  // From here, no login made before now signs again here, whatever comes back late (ownerproof.js). If that line
  // can't be written, the key itself goes: this computer then signs for no one until the next login makes a new one.
  try {
    if (stateDir) markSignedOut(stateDir)
  } catch (failure) {
    error(`ghost logout: ${failure.message}; this computer's builder key is removed instead`)
    try {
      fs.rmSync(path.join(ownerKeyDir(stateDir), "key.pem"), { force: true })
    } catch (again) {
      error(`ghost logout: this computer's builder key could not be removed either (${again.message}); remove it in BRODEC's devices list`)
    }
  }
  const gone = await signOut({ kept: keptSignIn({ configFile, env }), lockFile: lockOf(configFile), env, fetchImpl })
  // Again once the sign-in is gone: a registration that came back while the revocation was on its way may have kept
  // the account (it signs nothing anyway: ghost signs only while the kept sign-in names it). A keyring that would not
  // let go of the sign-in: every registration here goes, so nothing signs for it.
  if (gone.was && gone.cleared === false) {
    error("ghost logout: your login keyring would not clear the sign-in; ghost signs nothing for your builders here until you sign in again")
    try {
      if (stateDir) forgetOwnerAccount(stateDir)
    } catch (failure) {
      error(`ghost logout: ${failure.message}`)
    }
  } else forget()
  log(gone.was ? `Signed out${gone.name ? ` of ${gone.name}` : ""}. ghost works the same, and keeps your sessions on this computer.` : "ghost was not signed in.")
  if ((env.BROMIGOS_TOKEN || "").trim()) error("BROMIGOS_TOKEN is still set here, and ghost uses it until you unset it.")
  return 0
}

export async function whoamiCommand(args, { config, configFile, env = process.env, fetchImpl = fetch, log = console.log, error = console.error }) {
  if (args.some((arg) => arg !== "--json")) {
    error(LOGIN_USAGE)
    return 2
  }
  const kept = keptSignIn({ configFile, env })
  const got = await currentToken({ kept, lockFile: lockOf(configFile), env, fetchImpl })
  const saved = got.from === "kept" ? kept.read() : null
  const account = accountConfig(config, { env, where: configFile })
  const state = {
    signed_in: Boolean(got.token),
    from: got.from ?? null,
    name: got.name ?? null,
    sub: got.sub ?? null,
    kept_in: saved ? kept.where : null,
    why: got.token ? null : got.why,
    store: account?.store ?? null,
  }
  if (args.includes("--json")) log(JSON.stringify(state))
  else if (!state.signed_in) log(got.why === "revoked" ? "Signed out: the account service no longer takes this sign-in. Run ghost login." : got.why === "unreachable" ? `Signed in, but ${got.message}; ghost tries again.` : "Not signed in. Run ghost login.")
  else {
    log(state.from === "environment" ? "Signed in with the token in BROMIGOS_TOKEN." : `Signed in as ${state.name || state.sub || "your Bromigos account"}.`)
    log(state.store ? `Your ghost sessions go to ${new URL(state.store).host}.` : 'No session store set, so your sessions stay here. Put it in ghost.json: "account": { "store": "https://sessions.example.org" }')
  }
  return state.signed_in || got.why === "unreachable" ? 0 : 3
}
