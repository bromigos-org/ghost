// Read-only copies of the repositories you name in ghost.json, which ghost makes and keeps current itself, so a job
// that answers "is this so in the code" never reads a checkout somebody left behind weeks ago:
//
//   "repositories": {
//     "shop": { "from": "https://git.example/acme/shop.git" },
//     "infra": { "from": "https://git.example/acme/infra.git", "branch": "release", "git": ["acme-git"], "company": "acme" }
//   }
//
// `branch`: the repository's own main branch when left out. `git`: the command to use in git's place to reach that
// server, such as one that signs in for you; git itself when left out, with your own sign-ins. `company`: only for
// sessions in that company's folders. Never an address with a password in it.
//
// In $XDG_DATA_HOME/ghost-shift/repositories/<name>/: `mirror.git` (that one branch, with its history), one folder in
// `at/` for each commit handed out, and `current`, a link to the newest. A commit's folder never changes, so a job
// reads the same code from its first file to its last. One that nobody was given for a day goes.

import { execFile } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"

const run = promisify(execFile)
const NAME = /^[A-Za-z0-9][\w.-]{0,63}$/
const BRANCH = /^(?!-)(?!.*(\.\.|\/\/|@\{))[\w./+-]{1,200}(?<![./])$/
const COMPANY = /^[a-z0-9][a-z0-9-]*$/
export const FRESH_MS = 5 * 60_000 // a copy looked at this recently is current
const RETRY_MS = 60_000 // after a failure
const WAIT_MS = 20_000 // how long a job's start waits; the fetch itself goes on
const FETCH_MS = 20 * 60_000 // a first copy of a large repository
const KEEP_MS = 24 * 3600_000
const REF = "refs/ghost/current"

export function copiesRoot(env = process.env) {
  return path.join(env.XDG_DATA_HOME || path.join(env.HOME || os.homedir(), ".local", "share"), "ghost-shift", "repositories")
}

// ghost.json's "repositories" as a list. Throws with what is wrong.
export function readRepositories(value, { home = os.homedir() } = {}) {
  if (value === undefined) return []
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`"repositories" maps a name to { "from": "<address>" }`)
  return Object.entries(value).map(([name, entry]) => {
    const bad = (why) => new Error(`"repositories": ${name}: ${why}`)
    if (!NAME.test(name)) throw bad("a name is letters, digits, dots, dashes")
    if (!entry || typeof entry !== "object" || Array.isArray(entry) || typeof entry.from !== "string") throw bad(`{ "from": "<address>" } is missing`)
    const extra = Object.keys(entry).find((key) => !["from", "branch", "git", "company"].includes(key))
    if (extra) throw bad(`there is no "${extra}" (from, branch, git, company)`)
    const from = entry.from.trim().replace(/^~(?=\/)/, home)
    if (/^(https?|ssh):\/\//.test(from)) {
      const url = URL.canParse(from) ? new URL(from) : null
      if (!url?.hostname || url.hostname.startsWith("-")) throw bad("that address isn't one")
      if (url.password || (url.username && url.protocol !== "ssh:")) throw bad("no sign-in in the address: git's own, or a command in \"git\"")
    } else if (!path.isAbsolute(from) && !/^[\w.-]+@[\w][\w.-]*:[^-\s]\S*$/.test(from)) throw bad(`"from" is an https or ssh address, or a folder's full path`)
    if (entry.branch !== undefined && !(typeof entry.branch === "string" && BRANCH.test(entry.branch))) throw bad(`"branch" is a branch's name`)
    if (entry.git !== undefined && !(Array.isArray(entry.git) && entry.git.length && entry.git.every((word) => typeof word === "string" && word))) throw bad(`"git" is a command as a list of words`)
    if (entry.company !== undefined && !(typeof entry.company === "string" && COMPANY.test(entry.company))) throw bad(`"company" is a company's name`)
    return { name, from, branch: entry.branch ?? null, git: (entry.git ?? ["git"]).map((word) => word.replace(/^~(?=\/)/, home)), company: entry.company ?? null }
  })
}

const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"))
  } catch {
    return null
  }
}
const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === "EPERM"
  }
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
// git's own words, one line of them, without anything that could be a sign-in.
const why = (error) =>
  (error.killed ? "it took too long" : ((lines) => lines.find((line) => /^(fatal|error|remote): \S/i.test(line)) ?? lines.at(-1) ?? "git failed")(String(error.stderr || error.message).trim().split("\n"))).replace(/\/\/[^/@\s]*@/g, "//").slice(0, 200)

export function createCopies({ list = [], env = process.env, now = Date.now, exec = run, waitMs = WAIT_MS } = {}) {
  const root = copiesRoot(env)
  const at = (entry, ...more) => path.join(root, entry.name, ...more)
  const state = (entry) => {
    const kept = readJson(at(entry, "state.json"))
    return kept?.from === entry.from && kept.wanted === entry.branch ? kept : null
  }
  const keep = (entry, value) => {
    const file = at(entry, "state.json")
    fs.writeFileSync(`${file}.${process.pid}`, JSON.stringify(value), { mode: 0o600 })
    fs.renameSync(`${file}.${process.pid}`, file)
  }
  // Nothing of a repository's runs: no hooks, no filters of its attributes. Nobody is asked anything.
  const quiet = { ...env, GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "", SSH_ASKPASS: "", GIT_LFS_SKIP_SMUDGE: "1", GIT_OPTIONAL_LOCKS: "0" }
  if (!quiet.GIT_SSH_COMMAND) quiet.GIT_SSH_COMMAND = "ssh -oBatchMode=yes"
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_COMMON_DIR"]) delete quiet[key]
  // The mirror is named outright: some people's git refuses to find a bare one by itself (safe.bareRepository).
  const call = async (words, cwd, timeout = 5 * 60_000, more = {}) => {
    const job = exec(words[0], words.slice(1), { cwd, env: { ...quiet, ...(cwd === root ? {} : { GIT_DIR: cwd }), ...more }, encoding: "utf8", timeout, maxBuffer: 16 * 1024 * 1024 })
    job.child?.stdin?.end()
    return (await job).stdout.trim()
  }
  const git = (entry, ...args) => call(["git", ...args], at(entry, "mirror.git"))

  async function locked(entry, work) {
    const file = at(entry, "lock")
    for (;;) {
      try {
        fs.writeFileSync(file, String(process.pid), { flag: "wx" })
        break
      } catch (error) {
        if (error.code !== "EEXIST") throw error
        const pid = Number(fs.readFileSync(file, "utf8").trim() || 0)
        if (pid ? !alive(pid) : now() - fs.statSync(file).mtimeMs > 10_000) fs.rmSync(file, { force: true })
        else await sleep(200)
      }
    }
    try {
      return await work()
    } finally {
      fs.rmSync(file, { force: true })
    }
  }

  const fresh = (entry, kept) => Boolean(kept) && now() - kept.tried < (kept.error ? RETRY_MS : FRESH_MS) && (Boolean(kept.error) || fs.existsSync(`${at(entry, "at", kept.commit.slice(0, 12))}.ok`))

  async function fetch(entry) {
    const mirror = at(entry, "mirror.git")
    if (!state(entry) && fs.existsSync(mirror)) await drop(entry)
    if (!fs.existsSync(path.join(mirror, "HEAD"))) {
      fs.mkdirSync(mirror, { recursive: true, mode: 0o700 })
      await git(entry, "init", "--quiet", "--bare", ".")
      for (const [key, value] of [["core.hooksPath", "/dev/null"], ["core.fsmonitor", "false"], ["protocol.ext.allow", "never"], ["submodule.recurse", "false"], ["advice.detachedHead", "false"]]) await git(entry, "config", key, value)
    }
    // Above the repository's own attributes, for every folder made from here: none of this computer's filters runs, whatever
    // name the repository asks for.
    fs.mkdirSync(path.join(mirror, "info"), { recursive: true })
    fs.writeFileSync(path.join(mirror, "info", "attributes"), "* -filter\n")
    let branch = entry.branch ?? state(entry)?.branch ?? null
    const get = async (name) => call([...entry.git, "fetch", "--quiet", "--no-tags", "--no-recurse-submodules", entry.from, `+refs/heads/${name}:${REF}`], mirror, FETCH_MS)
    const ask = async () => {
      const said = (await call([...entry.git, "ls-remote", "--symref", entry.from, "HEAD"], mirror)).match(/^ref: refs\/heads\/(\S+)\s+HEAD$/m)?.[1]
      if (!said || !BRANCH.test(said)) throw new Error("it does not say which branch is its main one: name it in \"branch\"")
      return said
    }
    if (!branch) await get((branch = await ask()))
    else
      await get(branch).catch(async (error) => {
        // The main branch may have another name now.
        const other = entry.branch ? branch : await ask()
        if (other === branch) throw error
        await get((branch = other))
      })
    const [commit, date] = (await git(entry, "log", "-1", "--format=%H %cI", REF)).split(" ")
    const folder = at(entry, "at", commit.slice(0, 12))
    if (!fs.existsSync(`${folder}.ok`)) {
      await erase(entry, folder)
      await git(entry, "worktree", "add", "--quiet", "--force", "--detach", folder, commit)
      await call(["chmod", "-R", "a-w", folder], root)
      fs.writeFileSync(`${folder}.ok`, "")
    }
    const link = at(entry, `current.${process.pid}`)
    fs.rmSync(link, { force: true })
    fs.symlinkSync(path.join("at", commit.slice(0, 12)), link)
    fs.renameSync(link, at(entry, "current"))
    return { commit, date, branch }
  }

  async function erase(entry, folder) {
    fs.rmSync(`${folder}.ok`, { force: true })
    if (!fs.existsSync(folder)) return
    await call(["chmod", "-R", "u+w", folder], root)
    await fs.promises.rm(folder, { recursive: true, force: true })
    await git(entry, "worktree", "prune").catch(() => {})
  }

  const folders = (entry) => (fs.existsSync(at(entry, "at")) ? fs.readdirSync(at(entry, "at")).filter((name) => !name.endsWith(".ok")) : [])

  // Everything of a repository that has another address now.
  async function drop(entry) {
    for (const name of folders(entry)) await erase(entry, at(entry, "at", name))
    // Again when git's own housekeeping, still running there, writes a file meanwhile: a mirror half gone would be taken for the new one.
    for (const name of ["mirror.git", "at", "current", "state.json"]) await fs.promises.rm(at(entry, name), { recursive: true, force: true, maxRetries: 10 })
  }

  async function tidy(entry, commit) {
    for (const name of folders(entry)) {
      const used = fs.statSync(at(entry, "at", `${name}.ok`), { throwIfNoEntry: false })?.mtimeMs ?? 0
      if (name !== commit.slice(0, 12) && now() - used > KEEP_MS) await erase(entry, at(entry, "at", name))
    }
  }

  const going = new Map()
  function refresh(entry) {
    if (going.has(entry.name)) return going.get(entry.name)
    if (fresh(entry, state(entry))) return Promise.resolve()
    const work = (async () => {
      fs.mkdirSync(at(entry), { recursive: true, mode: 0o700 })
      await locked(entry, async () => {
        const kept = state(entry)
        if (fresh(entry, kept)) return // another ghost did it while this one waited
        const base = { from: entry.from, wanted: entry.branch }
        try {
          const got = await fetch(entry)
          keep(entry, { ...base, ...got, tried: now(), checked: now(), error: null })
          await tidy(entry, got.commit).catch(() => {})
        } catch (error) {
          keep(entry, { ...base, ...(state(entry) ?? {}), tried: now(), error: why(error) })
        }
      })
    })()
      .catch(() => {})
      .finally(() => going.delete(entry.name))
    going.set(entry.name, work)
    return work
  }

  // What there is of one now: { name, folder, current, commit, date, branch, checked, error }; folder is null before the first copy.
  function look(entry) {
    const kept = state(entry)
    const folder = kept?.commit ? at(entry, "at", kept.commit.slice(0, 12)) : null
    const there = Boolean(folder && fs.existsSync(`${folder}.ok`))
    if (there) {
      const time = new Date(now())
      fs.utimesSync(`${folder}.ok`, time, time)
    }
    return { name: entry.name, folder: there ? folder : null, current: at(entry, "current"), commit: kept?.commit ?? null, date: kept?.date ?? null, branch: kept?.branch ?? entry.branch, checked: kept?.checked ?? null, error: kept?.error ?? null, going: going.has(entry.name) }
  }

  // How a checkout of the person's stands to one of the copies in `seen`: { name, branch, commit, mirror, head, date, behind, own }.
  // `behind`: how many commits the copy's is ahead of its HEAD; `own`: what is only there, in words, or null. Null when it is not
  // behind, or is no checkout of one of them: a name alone doesn't make it one, a common commit does. Writes nothing in it.
  async function stand(seen, folder, name) {
    const there = (...args) => call(["git", "-C", folder, ...args], root)
    try {
      const [common, objects] = (await there("rev-parse", "--path-format=absolute", "--git-common-dir", "--git-path", "objects")).split("\n")
      const copy = seen.find((one) => one.folder && one.name === name) ?? seen.find((one) => one.folder && one.name === path.basename(path.dirname(common)))
      if (!copy) return null
      const head = await there("rev-parse", "HEAD")
      const mirror = path.join(root, copy.name, "mirror.git")
      const both = (...args) => call(["git", ...args], mirror, undefined, { GIT_ALTERNATE_OBJECT_DIRECTORIES: JSON.stringify(objects) })
      await both("merge-base", head, copy.commit)
      const behind = Number(await both("rev-list", "--count", `${head}..${copy.commit}`))
      if (!behind) return null
      const ahead = Number(await both("rev-list", "--count", `${copy.commit}..${head}`))
      const branch = await there("symbolic-ref", "--short", "--quiet", "HEAD").catch(() => null)
      const changed = await there("status", "--porcelain")
      const own = [
        ahead ? `has ${commits(ahead)} of its own` : null,
        branch === copy.branch ? null : branch ? `is on the branch ${branch}` : "is on no branch",
        changed ? "has changes that are not committed" : null,
      ].filter(Boolean)
      return { name: copy.name, branch: copy.branch, commit: copy.commit, mirror, head, date: await both("log", "-1", "--format=%cI", head), behind, own: own.length ? own.join(", ") : null }
    } catch {
      return null
    }
  }

  const of = (company) => list.filter((entry) => !entry.company || entry.company === company)

  return {
    has: (name, company = null) => of(company).some((entry) => entry.name === name),
    names: (company = null) => of(company).map((entry) => entry.name),
    // Each one, current when its server answers in time; else as it was last, which it says.
    async now(company = null, { wait = waitMs } = {}) {
      const mine = of(company)
      let timer
      const late = new Promise((resolve) => (timer = setTimeout(resolve, wait)))
      await Promise.race([Promise.all(mine.map(refresh)), late])
      clearTimeout(timer)
      return mine.map(look)
    },
    // Looks after them without anybody waiting.
    tend: (company = null) => void of(company).forEach(refresh),
    place: (name) => path.join(root, name, "current"),
    stand,
  }
}

const commits = (count) => `${count} commit${count === 1 ? "" : "s"}`
const ago = (ms) => {
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 1) return "just now"
  if (minutes < 120) return `${minutes} min ago`
  return minutes < 2880 ? `${Math.floor(minutes / 60)} hours ago` : `${Math.floor(minutes / 1440)} days ago`
}

// One line about one copy, for a job and for `ghost repositories`.
export function copyLine(copy, { now = Date.now() } = {}) {
  if (!copy.folder) return `${copy.name}: no copy yet (${copy.error ? `it could not be fetched: ${copy.error}` : "it is being fetched for the first time"})`
  const looked = copy.error || now - copy.checked > 2 * FRESH_MS
  return `${copy.name}: ${copy.folder} (${copy.branch} at ${copy.commit.slice(0, 12)}, committed ${ago(now - Date.parse(copy.date))}; ${looked ? `NOT current: last looked at ${ago(now - copy.checked)}${copy.error ? `, since then: ${copy.error}` : ""}` : `looked at ${ago(now - copy.checked)}`})`
}

// The first lines of a job's brief. `start`: the copy it starts in; `own`: the Lead's own checkout of that repository.
export function copiesNote(copies, { start = null, own = null, now = Date.now() } = {}) {
  if (!copies.length) return ""
  return [
    "The repositories as they are now, read-only copies ghost keeps current:",
    ...copies.map((copy) => `- ${copyLine(copy, { now })}`),
    "For what is in the code, read these and name the commit you read. Any other checkout on this computer may be old.",
    ...(start ? [`You start in the copy of ${start}.${own ? ` The Lead's own checkout of it is ${own}: read that one only for work that is there and nowhere else.` : ""}`] : []),
  ].join("\n")
}

// Where a job that writes starts when that is behind the copy, for its brief. `why`: why it did not start from the newest.
export function behindNote(stand, why, { now = Date.now() } = {}) {
  return `That start is old: committed ${ago(now - Date.parse(stand.date))}, and the newest commit of ${stand.name} (${stand.commit.slice(0, 12)} on ${stand.branch}) is ${commits(stand.behind)} ahead. ghost left it there because ${why}. See in the copy of ${stand.name} what has changed since in the files you touch, and say in your answer which commit you started from.`
}

// The same for the model that hands out the jobs, in words that stay the same from day to day.
export function copiesWords(places, { tool = "delegate" } = {}) {
  if (!places.length) return ""
  return [
    "Read-only copies of these repositories, which ghost keeps current by itself:",
    ...places.map(({ name, current }) => `- ${name}: ${current}`),
    `For what is in their code now, read there, not in another checkout on this computer: that one may be weeks old. \`${tool}\` with \`repo\` set to one of these names starts a job that only reads in its copy, and every job is told where they are, at which commit and how old. \`ghost repositories\` says the same to you.`,
  ].join("\n")
}

// `ghost repositories [name]`: brings them up to date and says where they are.
export async function repositoriesCommand(args, { copies, list, company = null, log, error }) {
  if (args.length > 1 || args.some((arg) => arg.startsWith("-"))) return error("usage: ghost repositories [name]"), 2
  if (!list.length) return log('No repositories are named in ghost.json ("repositories": { "shop": { "from": "https://git.example/acme/shop.git" } }).'), 0
  const seen = (await copies.now(company, { wait: FETCH_MS })).filter((copy) => !args.length || copy.name === args[0])
  if (!seen.length) return error(args.length ? `ghost: ghost.json names no repository ${args[0]} for this folder` : "ghost: none of the repositories in ghost.json is for this folder's company"), 1
  for (const copy of seen) log(copyLine(copy))
  return seen.some((copy) => copy.error || !copy.folder) ? 1 : 0
}
