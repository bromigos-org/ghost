// `ghost --sandbox`: the whole session (ghost, OpenCode, and every program a job starts) runs in a box made by
// bubblewrap. docs/sandbox.md says what that keeps in and what it does not. Which file sets which limit:
//
//   what the box can see, its user, processes, environment   this file (boxArgs)
//   the keys, the model requests, the internet               outside.js, and inside.mjs at the box's end
//   your repository, and how the work comes back             work.js
//
// Where the box cannot be made, the session does not start.

import { spawn, spawnSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { StringDecoder } from "node:string_decoder"
import { Transform } from "node:stream"
import { fileURLToPath } from "node:url"
import { DEFAULT_REQUESTS, hostList, startOutside } from "./outside.js"
import { BEGIN, RESET, screenFilter } from "./screen.js"
import { forwardControl } from "./control.js"
import { bringBack, CHECKOUT, COLLECT, disarm, makeTree, repositoryOf, takeBundle } from "./work.js"

export { clean } from "./work.js"
const HERE = path.dirname(fileURLToPath(import.meta.url))
export const PORT = 7070
// How long the boxes that make the copy and collect the work may take: a job's git filter could run for ever.
const HELPER_MS = 10 * 60_000
// Of the box's home, only the session store stays from one session to the next (ghost -c), as plain files.
const STORE = ["ghost.db", "ghost.db-wal", "ghost.db-shm"]
const STORE_LIMIT = 4 * 1024 ** 3

// Copies `from` to `to` when it is a plain file, without following a link; else makes sure `to` is not there.
// `within`: a folder `from` is in, which the box could write to: no folder between it and `from` may be a link
// (the box has ended when ghost copies, so nothing changes them meanwhile).
export function copyPlain(from, to, { limit = STORE_LIMIT, within = null } = {}) {
  let handle = null
  try {
    if (within) {
      const parts = path.relative(within, path.dirname(from)).split(path.sep).filter(Boolean)
      if (parts.includes("..") || path.isAbsolute(path.relative(within, from))) throw new Error("outside")
      for (let at = 0, folder = within; at <= parts.length; folder = path.join(folder, parts[at] ?? ""), at++)
        if (!fs.lstatSync(folder).isDirectory()) throw new Error("not a plain folder")
    }
    handle = fs.openSync(from, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
    const info = fs.fstatSync(handle)
    if (!info.isFile() || info.size > limit) throw new Error("not a plain file")
    fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 })
    const temp = `${to}.${process.pid}.tmp`
    const out = fs.openSync(temp, "w", 0o600)
    const piece = Buffer.alloc(1 << 20)
    for (let at = 0, read; at < info.size && (read = fs.readSync(handle, piece, 0, piece.length, at)); at += read) fs.writeSync(out, piece, 0, read)
    fs.closeSync(out)
    fs.renameSync(temp, to)
    return true
  } catch {
    fs.rmSync(to, { force: true })
    return false
  } finally {
    if (handle !== null) fs.closeSync(handle)
  }
}
// Where the box's ghost finds the relay to its Claude boxes (packages/box claude.js): beside its way out.
export const CLAUDE_RELAY = "/run/ghost-out/c"
export const BOX = { home: "/home/ghost", ghost: "/opt/ghost", node: "/opt/node", host: "/opt/opencode", conf: "/run/ghost", way: "/run/ghost-out/s" }

// `--read <folder>`: a folder let into the box read-only, at its own path. Never one that holds keys or sign-ins
// (ghost's own folders, your settings, SSH, GnuPG, the keyring, your runtime folder) or a folder above one, nor your
// home folder, nor where the box keeps its own things. Any other folder in your home is let in with a line saying so:
// a repository's README can tell people what to type.
const real = (file) => {
  try {
    return fs.realpathSync(file)
  } catch {
    return path.resolve(file)
  }
}
// Where `folder` is or would be: its real path when it is there; else the real path of its nearest folder that is
// there, with the rest of its names as written, none of them "", "." or "..". null when a name isn't plain.
export function plannedFolder(folder, env = process.env) {
  const written = folder.startsWith("~/") ? `${env.HOME || os.homedir()}/${folder.slice(2)}` : folder === "~" ? env.HOME || os.homedir() : folder
  if (!path.isAbsolute(written)) return null
  // There: its real path, as the system takes it (links first, then ".."), the same as accountFolder.
  try {
    return fs.realpathSync.native(written)
  } catch (error) {
    if (error?.code !== "ENOENT") return null
  }
  // Not there: plain names only, then its nearest folder that is there, by real path, and the rest as written.
  const names = written.split("/").slice(1)
  if (names.some((name) => name === "." || name === "..") || names.slice(0, -1).some((name) => name === "")) return null
  const rest = []
  let at = written.replace(/\/+$/, "") || "/"
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(at), ...rest)
    } catch (error) {
      if (error?.code !== "ENOENT" || at === "/") return null
    }
    // A name that is there but leads nowhere (a link to nothing) is not a folder that isn't there: it can't be placed.
    try {
      fs.lstatSync(at)
      return null
    } catch (error) {
      if (error?.code !== "ENOENT") return null
    }
    rest.unshift(path.basename(at))
    at = path.dirname(at)
  }
}

const overlaps = (a, b) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`)
// extra: more [what, folders] to keep out (your Claude Code plan folders and the sandbox's own, from ghost.json).
// raw: the folders as written, for a caller that places them itself (plannedFolder).
export function keptOut({ home = os.homedir(), env = process.env, extra = [], raw = false } = {}) {
  // raw: names put together as written ("/" between them), with nothing taken out: a ".." stays for the caller.
  const join = raw ? (...parts) => parts.join("/").replace(/\/{2,}/g, "/") : path.join
  const config = env.XDG_CONFIG_HOME || join(home, ".config")
  const data = env.XDG_DATA_HOME || join(home, ".local", "share")
  const state = env.XDG_STATE_HOME || join(home, ".local", "state")
  const cache = env.XDG_CACHE_HOME || join(home, ".cache")
  return [
    ["ghost's own folders, with your keys and sessions", [join(data, "ghost-shift"), join(state, "ghost-shift"), join(cache, "ghost-shift")]],
    ["your settings, where sign-ins and tokens are kept", [config, join(home, ".config")]],
    ["your SSH keys", [join(home, ".ssh")]],
    ["your GnuPG keys", [join(home, ".gnupg")]],
    ["your login keyring", [join(data, "keyrings"), join(home, ".local", "share", "keyrings")]],
    ["your browsers' and mail's profiles", [".mozilla", ".thunderbird", ".var", ".pki", "snap"].map((name) => join(home, name)).concat(["google-chrome", "chromium", "BraveSoftware", "microsoft-edge", "vivaldi", "opera"].map((name) => join(config, name)))],
    ["your cloud and cluster sign-ins", [".aws", ".azure", ".kube", ".docker", ".gcloud", ".oci", ".terraform.d"].map((name) => join(home, name))],
    ["your password store", [join(home, ".password-store")]],
    ["your Claude Code sign-in", [join(home, ".claude"), join(home, ".claude.json")]],
    ...extra,
    ...(env.XDG_RUNTIME_DIR ? [["your runtime folder, with your keyring's and other programs' sockets", [env.XDG_RUNTIME_DIR]]] : []),
  ].map(([what, folders]) => [what, [...new Set(raw ? folders : folders.map(real))]])
}

export function readable(folder, { home = os.homedir(), env = process.env, say = () => {}, extra = [] } = {}) {
  let at
  try {
    at = fs.realpathSync(folder)
  } catch {
    throw new Error(`--read: there is no folder ${folder}`)
  }
  if (!fs.statSync(at).isDirectory()) throw new Error(`--read takes a folder, and ${folder} is not one`)
  const realHome = real(home)
  if (at === "/" || realHome === at || realHome.startsWith(`${at}/`)) throw new Error(`--read ${folder} would let in your home folder`)
  // Each folder kept out is read two ways, as ghost puts its name together and as the system follows it (links first,
  // then ".."), and placed where it is or would be; --read is refused when either reading lands in it or above it, the
  // same as the sandbox's sign-in folder (packages/claude sandboxFolderWhy). One that can't be placed refuses.
  for (const [what, folders] of [...keptOut({ home, env, extra, raw: true }), ...keptOut({ home, env, extra })])
    for (const kept of folders) {
      const placed = plannedFolder(kept, env)
      if (!placed) throw new Error(`--read ${folder}: ghost can't tell where ${kept} leads (a link to nothing, or a name with ".." that isn't there), so it can't keep out ${what}`)
      if (overlaps(at, placed)) throw new Error(`--read ${folder} would let in ${what}`)
    }
  // The box's /tmp is its own, made before what is let in, so a folder below it can still come in.
  if (at === "/tmp" || ["/home/ghost", "/opt", "/work", "/run", "/proc", "/dev", "/usr", "/etc"].some((box) => overlaps(at, box))) throw new Error(`--read ${folder}: the box has a folder of its own there`)
  if (at.startsWith(`${realHome}/`)) say(`ghost: --read lets ${at} into the sandbox, read-only`)
  return at
}

// The flags of `ghost --sandbox`, taken out of `argv`: { on, argv, hosts, maxRequests, reads }.
export function sandboxFlags(argv, { home = os.homedir(), env = process.env, say = () => {}, extra = [] } = {}) {
  const rest = []
  const hosts = []
  const reads = []
  let on = false
  let maxRequests = DEFAULT_REQUESTS
  let given = null
  for (let at = 0; at < argv.length; at++) {
    const [name, inline] = argv[at].startsWith("--") && argv[at].includes("=") ? [argv[at].slice(0, argv[at].indexOf("=")), argv[at].slice(argv[at].indexOf("=") + 1)] : [argv[at], null]
    if (argv[at] === "--") {
      rest.push(...argv.slice(at))
      break
    }
    if (argv[at] === "--sandbox") on = true
    else if (name === "--allow-host" || name === "--max-requests" || name === "--read") {
      given = name
      const value = inline ?? argv[++at]
      if (!value) throw new Error(`${name} needs a value`)
      if (name === "--allow-host") hosts.push(value)
      else if (name === "--read") reads.push(value)
      else if (!/^[1-9]\d{0,6}$/.test(value)) throw new Error("--max-requests is a whole number of 1 or more")
      else maxRequests = Number(value)
    } else rest.push(argv[at])
  }
  if (given && !on) throw new Error(`${given} belongs to --sandbox`)
  return { on, argv: rest, hosts: on ? hostList(hosts) : null, maxRequests, reads: on ? reads.map((folder) => readable(folder, { home, env, say, extra })) : [] }
}

const exists = (file) => fs.existsSync(file)
// One word for `sh -c`, whatever is in it.
const quote = (word) => `'${String(word).replace(/'/g, "'\\''")}'`
// What every box has: its own user, processes, hostname, /tmp, /dev and /proc, no network, the system's programs to
// read, and of /etc only what a program needs to find a library, a certificate and its own user.
// The first of `signIns` (Claude sign-in folders) that is, is in, or holds one of `given` (what a box gets), or null.
// By real paths; "/" itself is not counted as holding them.
export function signInExposed(signIns, given) {
  const near = (a, b) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`)
  const places = given.map((at) => real(at)).filter((at) => at !== "/")
  return signIns.map((folder) => real(folder)).find((folder) => places.some((at) => near(at, folder))) ?? null
}

export const SYSTEM_DIRS = ["/usr", "/bin", "/sbin", "/lib", "/lib32", "/lib64"]
const ETC = ["ssl", "ca-certificates", "ca-certificates.conf", "pki", "crypto-policies", "ld.so.cache", "ld.so.conf", "ld.so.conf.d", "alternatives", "localtime", "java", "java-openjdk"]
// What every box gets from this computer whatever it is for: the system's folders and a few of /etc (as their real
// paths). No Claude sign-in folder may be in or hold one of these.
export function automaticMounts() {
  return [...SYSTEM_DIRS.filter(exists), ...ETC.map((name) => `/etc/${name}`).filter(exists)].map((at) => real(at))
}
export function boxArgs({ conf, terminal = false, network = null, binds = [], env = {} }) {
  const system = ["/usr", ...SYSTEM_DIRS.slice(1).filter((dir) => exists(dir))]
  const etc = ETC.map((name) => `/etc/${name}`).filter(exists)
  return [
    "--unshare-user", "--unshare-pid", "--unshare-ipc", "--unshare-uts", "--unshare-net", "--unshare-cgroup-try",
    "--disable-userns", "--die-with-parent", "--cap-drop", "ALL", "--hostname", "ghost",
    ...(terminal ? [] : ["--new-session"]),
    ...system.flatMap((dir) => (fs.lstatSync(dir).isSymbolicLink() ? ["--symlink", fs.readlinkSync(dir), dir] : ["--ro-bind", dir, dir])),
    ...etc.flatMap((file) => ["--ro-bind", fs.realpathSync(file), file]),
    "--ro-bind", path.join(conf, "passwd"), "/etc/passwd", "--ro-bind", path.join(conf, "group"), "/etc/group", "--ro-bind", path.join(conf, "hosts"), "/etc/hosts",
    "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp", "--tmpfs", "/run", "--dir", "/run/user", "--chmod", "0700", "/run/user",
    "--ro-bind", conf, BOX.conf,
    ...(network ? ["--ro-bind", network, path.dirname(BOX.way)] : []),
    ...binds.flat(),
    "--clearenv",
    ...Object.entries({ PATH: "/usr/local/bin:/usr/bin:/bin", HOME: "/tmp", LANG: "C.UTF-8", GIT_CONFIG_GLOBAL: `${BOX.conf}/gitconfig`, GIT_CONFIG_NOSYSTEM: "1", ...env }).flatMap(([name, value]) => ["--setenv", name, String(value)]),
  ]
}

// Whether a box can be made here: null, or why not. It makes one, as a session's would be.
export function whyNot({ terminal = false, conf, bwrap = "bwrap", platform = process.platform, script = "script" } = {}) {
  if (platform !== "linux") return "it works on Linux only for now"
  const version = spawnSync(bwrap, ["--version"], { encoding: "utf8" })
  if (version.error) return "it needs bubblewrap: install the package bubblewrap"
  const [major, minor] = (/(\d+)\.(\d+)/.exec(version.stdout) ?? []).slice(1).map(Number)
  if (!(major > 0 || minor >= 8)) return `it needs bubblewrap 0.8 or later, and this is ${version.stdout.trim().split(" ").at(-1)}`
  // The terminal screen is drawn on a terminal of the box's own (screen.js), which `script` makes.
  if (terminal && spawnSync(script, ["--version"], { encoding: "utf8" }).error) return "the terminal screen needs the program script, from util-linux. ghost --sandbox run works"
  const made = spawnSync(bwrap, [...boxArgs({ conf, terminal }), "--", "/usr/bin/true"], { encoding: "utf8", timeout: 20_000 })
  if (made.status === 0) return null
  const said = (made.stderr ?? "").trim().split("\n").at(-1).replace(/^bwrap: /, "") || `bubblewrap ended with ${made.status ?? made.signal}`
  if (/max_\*_namespaces|ENOSPC/.test(said)) return `user namespaces are switched off on this system (${said}), and bubblewrap needs them. An administrator turns them on with sysctl user.max_user_namespaces`
  let apparmor = "0"
  try {
    apparmor = fs.readFileSync("/proc/sys/kernel/apparmor_restrict_unprivileged_userns", "utf8").trim()
  } catch {}
  if (apparmor !== "0" && fs.existsSync("/etc/apparmor.d/bwrap-userns-restrict") && fs.existsSync("/etc/apparmor.d/bwrap-ghost")) return `this system's own AppArmor profile for bubblewrap would allow the box, and /etc/apparmor.d/bwrap-ghost replaces it (${said}). An administrator removes it: sudo apparmor_parser -R /etc/apparmor.d/bwrap-ghost && sudo rm /etc/apparmor.d/bwrap-ghost`
  if (apparmor !== "0") return `this system lets only programs with an AppArmor profile for it make a box (${said}), as Ubuntu does since 23.10. An administrator can give bubblewrap one: docs/sandbox.md says how`
  return `this system does not let bubblewrap make one (${said}). Many systems allow it only to an administrator: look for "unprivileged user namespaces" in your distribution's documentation`
}

// What a program printed, for your terminal: colours stay, and every other control sequence goes.
export function plainer() {
  const decoder = new StringDecoder("utf8")
  let held = ""
  const strip = (text) =>
    text
      .replace(/\x1b\[[0-9;:]*m|\x1b(?:\[[0-?]*[ -/]*[@-~]|[\]PX^_][^\x07\x1b]*(?:\x07|\x1b\\)?|[ -/]*[0-~])/g, (found) => (/^\x1b\[[0-9;:]*m$/.test(found) ? found : ""))
      .replace(/\x1b(?!\[[0-9;:]*m)|[\u0000-\u0008\u000b\u000c\u000e-\u001a\u001c-\u001f\u007f-\u009f]/g, "")
  return new Transform({
    transform(chunk, _encoding, done) {
      const text = held + decoder.write(chunk)
      // A sequence cut in two waits for its end, but not for ever.
      const cut = /\x1b(?:\[[0-?]*[ -/]*|[\]PX^_][^\x07\x1b]{0,4096}\x1b?|[ -/]*)?$/.exec(text)
      held = cut ? cut[0] : ""
      done(null, strip(cut ? text.slice(0, cut.index) : text))
    },
    flush: (done) => done(null, strip(held + decoder.end())),
  })
}

// Your ghost.json for the inside: the same models, chains and limits, with each server's address leading to the
// sender and no key. What could carry a secret or lead outside (accounts, tickets, MCP servers, plugins) stays out.
// claude: whether the CC: rungs run here, on a Claude box of their own (packages/box claude.js): the box's ghost.json
// then keeps "claude" with its lead only (no program, folder or sign-in), and says the relay is there.
export function innerConfig(user, routes, { claude = false } = {}) {
  const at = (name) => ({ url: `http://127.0.0.1:${PORT}/m/${name}`, key: "none" })
  const kept = Object.fromEntries(["models", "fallover", "delegation", "tasks", "guard", "jobs"].filter((name) => name in user).map((name) => [name, user[name]]))
  const servers = Object.keys(routes).filter((name) => name !== "gateway" && !name.startsWith("acct-"))
  // An account with its key outside: the box keeps which models it plays, and its OpenCode is told the sender's
  // address for it (ghost.mjs settings). An account with no route here (a plan) is left out.
  const accounts = Object.keys(routes).filter((name) => name.startsWith("acct-")).map((name) => name.slice(5))
  const own = Object.fromEntries(accounts.filter((id) => user.accounts?.[id]).map((id) => [id, user.accounts[id]]))
  return {
    ...kept,
    ...(routes.gateway ? { gateway: at("gateway") } : {}),
    ...(servers.length ? { servers: Object.fromEntries(servers.map((name) => [name, at(name)])) } : {}),
    ...(Object.keys(own).length ? { accounts: own } : {}),
    ...(claude ? { claude: user.claude?.lead === true ? { lead: true } : true } : {}),
    ...(Object.keys(own).length || claude ? { sandbox: { ...(Object.keys(own).length ? { accounts: Object.fromEntries(Object.keys(own).map((id) => [id, at(`acct-${id}`).url])) } : {}), ...(claude ? { claude: CLAUDE_RELAY } : {}) } } : {}),
    mirror: false,
  }
}

// A box with the session's copy of the repository and its home, no network, for ghost's own steps: making the copy
// and collecting the work. The job's own git settings (core.fsmonitor, hooks) would run here too, in a box but for
// nothing, so they are off; a filter it set up still runs, and the box is stopped after `ms`.
export function helperBox({ bwrap = "bwrap", conf, home, tree, inner, script, args = [], binds = [], ms = HELPER_MS }) {
  const quiet = { GIT_CONFIG_COUNT: 2, GIT_CONFIG_KEY_0: "core.fsmonitor", GIT_CONFIG_VALUE_0: "false", GIT_CONFIG_KEY_1: "core.hooksPath", GIT_CONFIG_VALUE_1: "/dev/null" }
  return spawnSync(bwrap, [...boxArgs({ conf, binds: [["--bind", home, BOX.home], ["--bind", tree, inner], ...binds], env: { HOME: BOX.home, ...quiet } }), "--chdir", inner, "--", "/bin/sh", "-c", script, "sh", ...args], { encoding: "utf8", maxBuffer: 1 << 26, timeout: ms, killSignal: "SIGKILL" })
}

// The files a box reads from `conf`.
export function writeConf(conf, { name = "ghost", email = "ghost@localhost" } = {}) {
  const write = (file, text) => (fs.mkdirSync(path.dirname(path.join(conf, file)), { recursive: true }), fs.writeFileSync(path.join(conf, file), text))
  const [uid, gid] = [process.getuid(), process.getgid()]
  write("passwd", `ghost:x:${uid}:${gid}:ghost:${BOX.home}:/bin/sh\n`)
  write("group", `ghost:x:${gid}:\n`)
  write("hosts", "127.0.0.1 localhost ghost\n::1 localhost\n")
  write("gitconfig", `[user]\n\tname = ${JSON.stringify(name)}\n\temail = ${JSON.stringify(email)}\n[init]\n\tdefaultBranch = main\n[safe]\n\tdirectory = *\n`)
  return write
}

// One session. `routes`: { <server>: { url, key, ca } }. -> its exit code.
// claude: for the CC: rungs, async ({ conf, ghost }) -> null or what startClaudeRelay takes (packages/box claude.js),
// asked once the box's settings folder is made, so that the check of Claude Code runs in a Claude box like a session's.
// signIns: folders of Claude sign-ins (your usual one, your plans', the sandbox's): none may be in what the box gets.
export async function runSandboxed({ argv, cwd, root: data, routes, user, hosts, maxRequests, reads = [], ghost, binary, env = process.env, say = (line) => console.error(line), bwrap = "bwrap", claude = null, signIns = [] }) {
  const command = argv.find((arg) => !arg.startsWith("-"))
  const serving = command === "serve"
  const terminal = command !== "run" && !serving
  if (terminal && argv.some((arg) => !arg.startsWith("-") && !/^ses_/.test(arg))) throw new Error("--sandbox opens the folder you are in, or takes `run` or `serve`: ghost --sandbox, ghost --sandbox run \"...\", ghost --sandbox serve")
  if (!Object.keys(routes).length) throw new Error("--sandbox reaches your models through a gateway or a server of yours (ghost setup), and none is connected. Plans and API keys connected with `ghost setup accounts` work in the sandbox too")
  const repository = repositoryOf(cwd)
  const name = path.basename(repository.root).replace(/[^A-Za-z0-9._-]/g, "-").replace(/^\.+/, "") || "work"
  const id = `${new Date().toISOString().slice(0, 16).replace(/[-:]/g, "").replace("T", "-")}-${crypto.randomBytes(2).toString("hex")}`
  const place = path.join(data, "sandbox", crypto.createHash("sha256").update(repository.root).digest("hex").slice(0, 16))
  const run = path.join(place, id)
  // The box's home is new for each session: nothing a job leaves there (a program on its PATH, a plugin) is there
  // the next time. The session store alone is carried over.
  const [home, conf, tree, out] = [path.join(run, "home"), path.join(run, "conf"), path.join(run, "tree"), path.join(run, "out")]
  // `ghost --sandbox serve`: the box's control socket is made here, and ghost forwards it (control.js).
  const ctl = path.join(run, "ctl")
  const store = path.join(place, "store")
  const inHome = path.join(home, ".local", "share", "ghost-shift")
  for (const dir of [home, conf, out, ctl]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const write = writeConf(conf, { name: repository.name || "ghost", email: repository.email || "ghost@localhost" })
  const cc = claude ? await claude({ conf, ghost, repository: repository.root }).catch((error) => (say(`ghost: the CC: rungs are left out of the sandbox: ${error.message}`), null)) : null
  write("config/ghost-shift/ghost.json", `${JSON.stringify(innerConfig(user, routes, { claude: Boolean(cc) }), null, 2)}\n`)
  const runtime = env.XDG_RUNTIME_DIR && env.XDG_RUNTIME_DIR.length < 70 && exists(env.XDG_RUNTIME_DIR) ? env.XDG_RUNTIME_DIR : os.tmpdir()
  const way = fs.mkdtempSync(path.join(runtime, "ghost-b-"))
  const inner = `/work/${name}`
  let outside = null
  let relay = null
  let keep = false
  try {
    const no = whyNot({ terminal, conf, bwrap })
    if (no) throw new Error(`no sandbox here: ${no}. Nothing was started`)

    // A session you go back to goes on from the work it brought back, when that branch is still there.
    const lastFile = path.join(place, "last")
    let start = repository.base
    if (argv.some((arg) => /^(-c|--continue|-s|--session)(=|$)/.test(arg)) && exists(lastFile)) {
      const last = fs.readFileSync(lastFile, "utf8").trim()
      if (/^[0-9a-f]{40}$/.test(last) && spawnSync("git", ["branch", "--contains", last, "--list", "sandbox/*"], { cwd: repository.root, encoding: "utf8" }).stdout?.trim()) start = last
    }
    for (const file of STORE) copyPlain(path.join(store, file), path.join(inHome, file))
    makeTree({ root: repository.root, commit: start, tree })
    const helper = (script, args = [], binds = []) => helperBox({ bwrap, conf, home, tree, inner, script, args, binds })
    const failed = (result) => (result.status === 0 ? null : result.signal ? `it took more than ${Math.round(HELPER_MS / 60_000)} minutes` : plain(result.stderr))
    const ready = helper(CHECKOUT)
    if (failed(ready)) throw new Error(`the sandbox's copy of the repository could not be made: ${failed(ready)}`)
    if (repository.dirty) say("ghost: what you have not committed is not in the sandbox")

    outside = await startOutside({ file: path.join(way, "s"), routes, hosts, maxRequests })
    // claude.js needs this file's box: it is loaded here, after both are.
    if (cc) relay = await (await import("./claude.js")).startClaudeRelay({ file: path.join(way, "c"), claude: cc, conf, ghost, bwrap, note: (line) => say(`ghost: ${line}`) })
    const node = fs.realpathSync(process.execPath)
    const binds = [
      ["--bind", home, BOX.home],
      ["--bind", tree, inner],
      ...["bin", "packages", "adapters", "opencode-layer", "contract", "docs", "package.json"].filter((part) => exists(path.join(ghost, part))).map((part) => ["--ro-bind", path.join(ghost, part), `${BOX.ghost}/${part}`]),
      ["--ro-bind", node, `${BOX.node}/node`],
      // The program alone: the folder it is in may hold other programs of yours, and what they keep.
      ["--ro-bind", fs.realpathSync(binary), `${BOX.host}/opencode`],
      ...reads.map((folder) => ["--ro-bind", folder, folder]),
      ...(serving ? [["--bind", ctl, "/run/user/ghost-shift"]] : []),
    ]
    // No Claude sign-in folder is in, or is, anything the box gets: its system folders, ghost's, the repository's copy.
    const exposed = signInExposed(signIns, [...automaticMounts(), ...binds.map((bind) => bind[1])])
    if (exposed) throw new Error(`a Claude sign-in folder (${exposed}) is in what the sandbox would see; move it, or the sandbox can't start`)
    const proxy = `http://127.0.0.1:${PORT}`
    const direct = "127.0.0.1,localhost,::1"
    const boxEnv = {
      ...Object.fromEntries(["TERM", "COLORTERM", "TZ", "NO_COLOR", "COLUMNS", "LINES"].filter((name) => env[name]).map((name) => [name, env[name]])),
      PATH: `${BOX.home}/.local/bin:/usr/local/bin:/usr/bin:/bin:${BOX.node}`, HOME: BOX.home, USER: "ghost", LOGNAME: "ghost", SHELL: "/bin/sh",
      XDG_CONFIG_HOME: `${BOX.conf}/config`, XDG_DATA_HOME: `${BOX.home}/.local/share`, XDG_STATE_HOME: `${BOX.home}/.local/state`, XDG_CACHE_HOME: `${BOX.home}/.cache`, XDG_RUNTIME_DIR: "/run/user",
      HTTP_PROXY: proxy, HTTPS_PROXY: proxy, http_proxy: proxy, https_proxy: proxy, NO_PROXY: direct, no_proxy: direct, NODE_USE_ENV_PROXY: "1",
      GHOST_OPENCODE: `${BOX.host}/opencode`, GHOST_MIRROR: "off", GHOST_SANDBOX: "1",
    }
    const boxed = [bwrap, ...boxArgs({ conf, terminal, network: way, binds, env: boxEnv }), "--chdir", path.posix.join(inner, repository.at), "--", `${BOX.node}/node`, `${BOX.ghost}/packages/box/src/inside.mjs`, BOX.way, String(PORT), terminal ? "here" : "apart", `${BOX.node}/node`, `${BOX.ghost}/bin/ghost.mjs`, ...argv]
    let screen = null
    const left = new Map()
    // The terminal screen: the box gets a terminal of its own, and what it draws reaches yours through screen.js.
    // Your keys go in as they are; the window's size goes in through the part outside.
    const child = terminal
      ? spawn("script", ["-q", "-e", "-c", `stty rows ${process.stdout.rows || 24} cols ${process.stdout.columns || 80} 2>/dev/null; exec ${boxed.map(quote).join(" ")}`, "/dev/null"], { stdio: ["pipe", "pipe", "inherit"], env: { PATH: "/usr/bin:/bin", SHELL: "/bin/sh", TERM: env.TERM || "xterm-256color" }, cwd: "/" })
      : spawn(boxed[0], boxed.slice(1), { stdio: ["inherit", "pipe", "pipe"], env: {}, cwd: "/" })
    if (terminal) {
      process.stdout.write(BEGIN)
      screen = screenFilter({ report: (what) => left.set(what, (left.get(what) ?? 0) + 1) })
      child.stdout.pipe(screen).pipe(process.stdout, { end: false })
      if (process.stdin.isTTY) process.stdin.setRawMode(true)
      process.stdin.pipe(child.stdin)
      child.stdin.on("error", () => {})
      const resize = () => outside.resize(process.stdout.rows, process.stdout.columns)
      process.stdout.on("resize", resize)
      child.on("close", () => {
        process.stdout.off("resize", resize)
        process.stdin.unpipe(child.stdin)
      })
    } else {
      child.stdout.pipe(plainer()).pipe(process.stdout, { end: false })
      child.stderr.pipe(plainer()).pipe(process.stderr, { end: false })
    }
    // On the terminal Ctrl-C reaches the box by itself; a run is in a session of its own, so it is passed on.
    let asked = 0
    const stop = (signal) => {
      if (terminal && signal === "SIGINT") return
      if (asked++) child.kill("SIGKILL")
      else outside.interrupt()
    }
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, stop)
    const ended = new Promise((resolve) => {
      child.on("error", () => resolve(1))
      child.on("close", (code, signal) => resolve(code ?? (signal ? 1 : 0)))
    })
    // A forwarder made after the box ended is closed as soon as it is made.
    const over = new AbortController()
    const forwarding = serving
      ? forwardControl({ inner: path.join(ctl, "control.sock"), root: repository.root, inside: inner, env, signal: over.signal }).then(
          (made) => {
            if (over.signal.aborted) return made.close(), null
            say(`ghost: the sandbox's sessions are at ${made.path}, for ghost ctl and BRODEC`)
            made.lost.then(() => {
              if (!over.signal.aborted) say("ghost: the sandbox's serve stopped answering"), stop("SIGTERM")
            })
            return made
          },
          (error) => {
            if (!over.signal.aborted) say(`ghost: ${error.message}`), stop("SIGTERM")
            return null
          },
        )
      : null
    const code = await ended
    over.abort()
    ;(await forwarding)?.close()
    outside.close()
    if (terminal) {
      process.stdout.write(RESET)
      // An answer your terminal is still sending to a question the box asked last is read here, not by your shell.
      const drain = () => {}
      process.stdin.on("data", drain)
      await new Promise((resolve) => setTimeout(resolve, 200))
      process.stdin.off("data", drain)
      if (process.stdin.isTTY) process.stdin.setRawMode(false)
      process.stdin.pause()
      if (left.size) say(`ghost: the session sent your terminal things it shows nothing of, and they were left out: ${[...left].map(([what, count]) => `${what}${count > 1 ? ` (${count})` : ""}`).join(", ")}`)
    }
    for (const file of STORE) copyPlain(path.join(inHome, file), path.join(store, file), { within: home })

    keep = true
    const collected = helper(COLLECT, [start], [["--bind", out, "/out"]])
    const bundle = path.join(run, "work.bundle")
    if (failed(collected)) throw new Error(`the session's work could not be collected: ${failed(collected)}`)
    if (!takeBundle(path.join(out, "work.bundle"), bundle)) say("ghost: the session changed no files")
    else {
      const names = takeNames(path.join(out, "names"))
      const branches = bringBack({ root: repository.root, bundle, base: start, id, names })
      report(branches, start, say)
      if (!branches[0].hidden) fs.writeFileSync(lastFile, `${branches[0].tip}\n`)
      if (branches.some((branch) => branch.hidden)) return code || 1 // and the files are kept
    }
    keep = false
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.off(signal, stop)
    return code
  } finally {
    outside?.close()
    relay?.close()
    fs.rmSync(way, { recursive: true, force: true })
    if (keep) {
      fs.rmSync(home, { recursive: true, force: true, maxRetries: 2 })
      // A prompt or an editor in that folder would run git, and git what the job set up. If that can't be undone, the
      // files stay out of reach of everything but a decision of yours.
      try {
        disarm(tree)
        say(`ghost: its files are kept in ${tree}. Look at them, but don't run anything there`)
      } catch {
        fs.chmodSync(tree, 0)
        say(`ghost: its files are kept in ${tree}, closed: a job left something there that git might run`)
      }
    } else fs.rmSync(run, { recursive: true, force: true, maxRetries: 2 })
  }
}

const plain = (text) => (text ?? "").trim().split("\n").at(-1).replace(/[\u0000-\u001f\u007f-\u009f]/g, "?").slice(0, 300)

function takeNames(file) {
  try {
    const handle = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
    const body = Buffer.alloc(16 * 1024)
    const info = fs.fstatSync(handle)
    const read = info.isFile() ? fs.readSync(handle, body, 0, body.length, 0) : 0
    fs.closeSync(handle)
    return body.toString("utf8", 0, read).split("\n")
  } catch {
    return []
  }
}

export function report(branches, base, say) {
  for (const { branch, was, hidden, commits, files, runs } of branches) {
    if (hidden) {
      say(`ghost: did NOT take ${was ? `the branch ${was}` : "a branch"}: its folder ${hidden} is a git repository with settings of its own, which git would follow when you are in it`)
      continue
    }
    say(`\nghost: the work is on the branch ${branch}${was && was !== "work" ? ` (${was})` : ""}: ${commits.length} commit${commits.length === 1 ? "" : "s"}, ${files.length} file${files.length === 1 ? "" : "s"}`)
    for (const subject of commits.slice(0, 5)) say(`  ${subject.slice(0, 100)}`)
    if (commits.length > 5) say(`  and ${commits.length - 5} more`)
    if (runs.length) {
      say("  Look at these first; they run something, or change what runs:")
      for (const { file, why } of runs.slice(0, 12)) say(`    ${file}  (${why})`)
      if (runs.length > 12) say(`    and ${runs.length - 12} more`)
    }
    say(`  See it without checking it out:  git diff ${base.slice(0, 12)}...${branch}`)
    say(`  Take it:                         git merge ${branch}`)
  }
}
