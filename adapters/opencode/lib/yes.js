// Which settings may load where, in a ghost that loads project settings: only what a person said yes to
// (packages/trust). Such a ghost reads the settings of every folder a session is in, and OpenCode has no way to leave
// one folder's out. So before a job goes to another folder, the person is asked, when one is at the screen; with a no,
// or nobody there, the job gets a worktree without those settings.

import { execFile } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { promisify } from "node:util"
import { repositoryOf } from "../../../packages/transfer/src/mirror.js"
import { clean, shown } from "../../../packages/trust/src/cli.js"
import { answersFile, decide, inspect, real, rootOf, save, summary, unallowed } from "../../../packages/trust/src/index.js"
import { worktreesRoot } from "./worktree.js"

const run = promisify(execFile)
const LINES = 12 // of what it would run, so that the choices stay on the screen
const own = (env) => [env.XDG_CONFIG_HOME ?? ""].filter(Boolean)

// What in `folder` still needs a yes, or null: { folder, found, root, state, what, why }. Folders are taken as they
// really are, and a worktree ghost made has the answers of its repository.
export function needsYes(folder, env = process.env) {
  if (!env.GHOST_PROJECT_ROOT || !folder) return null
  const at = real(folder)
  // The folder this ghost was started in: its settings are loaded, and are not read again while it runs.
  if (env.GHOST_PROJECT_FOLDER && at === real(env.GHOST_PROJECT_FOLDER)) return null
  const found = inspect(folder, { own: own(env) })
  const source = repositoryOf(at, real(worktreesRoot(env)), { nearest: true })
  const root = source ? rootOf(source) : found.root
  const file = answersFile(env)
  const options = { root, own: own(env) }
  const state = decide(found, file, options)
  if (state === "yes" || (source && decide(found, file) === "yes")) return null
  const asked = unallowed(found, file, options)
  if (!asked) return null
  const what = asked.does.length ? summary(asked.does) : "its settings"
  return { folder, found: asked, root, state, what, why: `${folder} has settings of its own that nobody has allowed (${what}): run \`ghost trust\` there, or start ghost in that folder, which leaves them out` }
}

// The folders from a worktree's top to `below` that have settings, with their names.
function levels(tree, below) {
  const folders = [tree]
  for (const part of below.split(path.sep).filter(Boolean)) folders.push(path.join(folders.at(-1), part))
  return folders.map((folder) => ({ folder, names: fs.existsSync(folder) ? fs.readdirSync(folder).filter((name) => /^(opencode\.jsonc?|\.opencode)$/i.test(name)) : [] })).filter(({ names }) => names.length)
}

// Takes the settings out of a worktree ghost made, in `below` and every folder above it: git keeps them as they are in
// every commit made there, and shows no change. Throws when some are left.
export async function leaveOut(tree, below = "", env = process.env) {
  for (const { folder, names } of levels(tree, below)) {
    const { stdout } = await run("git", ["-C", folder, "ls-files", "-z", "--", ...names.map((name) => `:(literal)${name}`)], { maxBuffer: 64 * 1024 * 1024 })
    const kept = stdout.split("\0").filter(Boolean)
    for (let i = 0; i < kept.length; i += 500) await run("git", ["-C", folder, "update-index", "--skip-worktree", "--", ...kept.slice(i, i + 500)])
    for (const name of names) fs.rmSync(path.join(folder, name), { recursive: true, force: true })
  }
  if (needsYes(path.join(tree, below), env)) throw new Error("some of its settings can't be left out")
}

// Before a message wakes a session whose folder this ghost has not loaded yet, such as a job's after a restart: settings
// nobody allowed there (a job can change its worktree's) are taken out first, when a commit has them all. Answers the
// line for the message, or null; throws when they can't be left out.
export async function beforeWaking(folder, env = process.env) {
  const need = needsYes(folder, env)
  if (!need) return null
  const at = real(folder)
  const no = (why) => Object.assign(new Error(`${need.why}. They can't be left out of it: ${why}`), { code: "unavailable" })
  if (!repositoryOf(at, real(worktreesRoot(env)), { nearest: true })) throw no("ghost did not make that folder")
  const tree = rootOf(at)
  const below = path.relative(tree, at)
  const { stdout } = await run("git", ["-C", tree, "status", "--porcelain", "--ignored", "--untracked-files=all", "--", ...levels(tree, below).flatMap(({ folder, names }) => names.map((name) => `:(literal)${path.relative(tree, path.join(folder, name))}`))], { maxBuffer: 64 * 1024 * 1024 })
  if (stdout) throw no("some of them are in no commit")
  await leaveOut(tree, below, env).catch((error) => {
    throw no(error.message)
  })
  return `(From ghost: the settings in ${tree} (${need.what}) are not the ones that were allowed, so they were taken out of the folder and are not loaded. Your commits still have them. Say so in your report.)`
}

// The question on ghost's screen, in the session that wants to send a job there. One question for each set of settings,
// however many jobs wait for it. Answers "yes", "no" or null (put away without an answer). Only a person can answer a
// form: no tool of a model's can.
export function createPerson({ ctx, env = process.env, everyMs = 500 }) {
  const open = new Map()
  const put = async (need, sessionID) => {
    const place = clean(env.HOME && need.root.startsWith(`${env.HOME}${path.sep}`) ? `~${need.root.slice(env.HOME.length)}` : need.root)
    const lines = shown(need.found, { home: env.HOME }).split("\n")
    if (lines.length > LINES) lines.splice(LINES - 1, Infinity, `  - and ${lines.length - LINES + 1} more: \`ghost trust\` there shows them all`)
    const form = await ctx().session.form.create({
      sessionID,
      title: "Another folder's settings",
      // Not kind "question": such a one could also be answered over the control socket, and this one is for the screen.
      metadata: { kind: "ghost.settings" },
      fields: [
        {
          key: "settings",
          title: "Load them?",
          description: `A job is to work in ${place}, which ${need.state === "changed" ? "has changed its own settings for coding agents since you last answered" : "comes with its own settings for coding agents"}. They can run programs as you:\n\n${lines.join("\n")}\n\nSay yes only if you trust everyone who can change this repository. The job works either way.`,
          type: "string",
          options: [
            { value: "no", label: "Leave them out", description: "The job works in a copy of its own without them" },
            { value: "yes", label: "Load them", description: "Exactly these; a change asks again" },
          ],
          custom: false,
        },
      ],
    })
    const formID = form?.id ?? form?.data?.id
    for (;;) {
      const got = await ctx().session.form.get({ sessionID, formID })
      const state = (got?.data ?? got)?.state
      if (state?.status === "answered") {
        const yes = state.answer?.settings === "yes"
        // What was shown is what was answered: settings that changed meanwhile are left out this time.
        const now = inspect(need.folder, { own: own(env) })
        if (!now.digest || now.digest !== need.found.digest) return "no"
        save(now, answersFile(env), yes, { own: own(env) })
        return yes ? "yes" : "no"
      }
      if (state?.status !== "pending") return null
      await new Promise((resolve) => setTimeout(resolve, everyMs))
    }
  }
  return {
    // Somebody is at the screen of this ghost, and the session is theirs, not one started from elsewhere.
    here: (session) => env.GHOST_SCREEN === "1" && typeof ctx()?.session?.form?.create === "function" && typeof ctx().session.form.get === "function" && session?.metadata?.ghostShift?.startedBy !== "remote",
    ask(need, sessionID) {
      const key = `${need.root}\0${need.found.digest}`
      if (!open.has(key)) open.set(key, put(need, sessionID).catch(() => null).finally(() => open.delete(key)))
      return open.get(key)
    },
  }
}
