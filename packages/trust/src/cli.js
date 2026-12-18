// `ghost trust`: what a repository's own settings would do, and the person's answer to them.
import path from "node:path"
import { answer, answers, decide, inspect, summary } from "./index.js"

const USAGE = "usage: ghost trust [folder] [--yes | --no | --forget]   or   ghost trust --list"
const short = (file, home) => (home && file.startsWith(`${home}${path.sep}`) ? `~${file.slice(home.length)}` : file)

// What the settings would do, a line each, with the file that says so.
export function shown(found, { home } = {}) {
  const lines = found.does.map(({ text, from }) => `  - ${clean(text)}  (${short(from, home)})`)
  if (found.screen) lines.push(`  - loads a plugin into the terminal screen  (${short(found.screen, home)})`)
  if (!lines.length) lines.push(...found.files.slice(0, 10).map((file) => `  - ${short(file, home)}`))
  return lines.join("\n")
}

// A repository chose these words: no control characters, so it cannot redraw the question, and no endless line.
const clean = (text) => text.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069]/g, "?").slice(0, 200)

export function save(found, file, yes) {
  answer(file, found.root, { answer: yes ? "yes" : "no", digest: found.digest, at: new Date().toISOString() })
}

// The question on a terminal. Only "y" or "yes" is a yes; Enter, Ctrl-C and anything else are a no.
export async function ask(found, { state, home, read, write }) {
  write(`\n${short(found.root, home)} ${state === "changed" ? "has changed its own settings for coding agents since you last answered" : "comes with its own settings for coding agents"}. They can run programs as you:\n\n${shown(found, { home })}\n\nSay yes only if you trust everyone who can change this repository.\nWith no, ghost works here with your own settings.\n`)
  return /^\s*y(es)?\s*$/i.test((await read("Load this repository's settings? [y/N] ")) ?? "")
}

export function trustCommand(args, { cwd, own, file, home, log, error }) {
  const flags = args.filter((arg) => arg.startsWith("--"))
  const folders = args.filter((arg) => !arg.startsWith("--"))
  if (flags.length > 1 || folders.length > 1 || flags.some((flag) => !["--yes", "--no", "--forget", "--list"].includes(flag))) return error(USAGE), 2
  if (flags[0] === "--list") {
    const kept = Object.entries(answers(file))
    log(kept.length ? kept.map(([root, entry]) => `${entry.answer === "yes" ? "yes" : "no "}  ${short(root, home)}  (${String(entry.at).slice(0, 10)})`).join("\n") : "You have not answered for any repository yet.")
    return 0
  }
  const found = inspect(path.resolve(cwd, folders[0] ?? "."), { own })
  const where = short(found.root, home)
  if (flags[0] === "--forget") return answer(file, found.root, null), log(`${where}: forgotten; ghost asks again next time.`), 0
  const state = decide(found, file)
  if (state === "none") return log(`${where} has no settings of its own.`), 0
  if (flags[0]) {
    if (!found.digest) return error(`ghost: ${where} has more in its settings than ghost can check, so it can't keep an answer for it`), 1
    save(found, file, flags[0] === "--yes")
    log(`${where}: ${flags[0] === "--yes" ? `ghost loads its settings (${summary(found.does)}) from the next start. A change to them asks again.` : "ghost leaves its settings out."}`)
    return 0
  }
  log(`${where} has its own settings:\n\n${shown(found, { home })}\n\n${{ yes: "You said yes to exactly these.", no: "You said no to these: ghost leaves them out.", changed: "They changed since you answered: ghost leaves them out until you answer again.", new: "You have not answered: ghost leaves them out." }[state]}\nghost trust --yes loads them, ghost trust --no leaves them out.`)
  return 0
}
