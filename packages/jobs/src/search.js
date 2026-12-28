// The shell of a job that only searches (`shell: "search"`, registry.js): the commands it may run, and what else is
// looked at in a line before it runs.
//
// The host matches its rules against each command of a line as text. Here the line is read the way a shell reads it
// (quotes, escapes, redirects, substitutions), and one answer serves both sides: searchProblem says why a line is
// refused, isSearch says whether a line only searches (tools.js traitsOf).

// What such a job may run, as the host's rules (a `*` at the end matches the rest).
export const SHELL_SEARCH = [
  "rg *", "grep *", "find *", "ls", "ls *", "cat *", "head *", "tail *", "wc *",
  "git grep *", "git show *", "git log", "git log *", "git status", "git status *",
  "git diff", "git diff *", "git diff-tree *", "git diff-index *", "git diff-files", "git diff-files *",
]

// And what a job that reads our own records may run too (`records: true`): GitHub's runs, pull requests, issues and
// releases, read with the person's own gh. Each only reads.
export const SHELL_RECORDS = ["gh run list*", "gh run view*", "gh workflow list*", "gh workflow view*", "gh pr list*", "gh pr view*", "gh pr checks*", "gh pr diff*", "gh issue list*", "gh issue view*", "gh release list*", "gh release view*"]

// The list of a job with this policy (registry.js POLICIES).
export const searchList = (policy) => (policy?.records ? [...SHELL_SEARCH, ...SHELL_RECORDS] : SHELL_SEARCH)

export function matches(glob, line) {
  return glob.endsWith("*") ? line.startsWith(glob.slice(0, -1)) : line === glob
}

// --- reading a line ------------------------------------------------------------------------------------------------

const ESCAPES = { a: "\x07", b: "\b", e: "\x1b", E: "\x1b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v" }

// $'...': its value, and where it ends. An escape this doesn't know makes the word one we can't read (`known` false).
function ansi(text, start) {
  let value = ""
  let known = true
  let i = start
  while (i < text.length && text[i] !== "'") {
    if (text[i] !== "\\") {
      value += text[i++]
      continue
    }
    const code = /^\\(?:x([0-9a-fA-F]{1,2})|u([0-9a-fA-F]{1,4})|U([0-9a-fA-F]{1,8})|([0-7]{1,3}))/.exec(text.slice(i, i + 10))
    if (code) {
      const point = code[4] ? Number.parseInt(code[4], 8) & 255 : Number.parseInt(code[1] ?? code[2] ?? code[3], 16)
      if (point > 0x10ffff) known = false
      else value += String.fromCodePoint(point)
      i += code[0].length
      continue
    }
    const next = text[i + 1] ?? ""
    if (next in ESCAPES) value += ESCAPES[next]
    else if (/[\\'"?]/.test(next)) value += next
    else known = false
    i += 2
  }
  return { value, known, end: i + 1 }
}

// The end of a bracket that opened just before `start`, past quotes and brackets inside it.
function closing(text, start, open, close) {
  let depth = 1
  for (let i = start; i < text.length; i++) {
    const c = text[i]
    if (c === "\\") i++
    else if (c === "'" && open !== "{") i = Math.max(i, text.indexOf("'", i + 1))
    else if (c === open) depth++
    else if (c === close && --depth === 0) return i + 1
  }
  return text.length
}

// A line as its commands: `commands` [[word]], `redirects` [{ op, target }], and `clear`, false when something in it
// isn't read here (a function, arithmetic, `[[`, a word built inside `${...}`), so that nobody calls it a plain search.
// A word: { value, raw (as written), plain (no quotes or escapes), fills: [{ name, quoted }] (what the shell fills in later; name null
// when it isn't a simple variable), lead (its text before the first of these), brace (an unquoted `{`) }.
function readLine(text) {
  const out = { commands: [], redirects: [], clear: true }
  scan(text, 0, false, out)
  return out
}

const DEEPEST = 30
function scan(text, start, nested, out, depth = 0) {
  if (depth > DEEPEST) {
    out.deep = true
    out.clear = false
    return text.length
  }
  let i = start
  let word = null
  let command = []
  let redirect = null
  let here = []
  const at = () => (word ??= { value: "", plain: true, fills: [], lead: null, brace: false, from: i })
  const fill = (name, quoted) => {
    const w = at()
    w.lead ??= w.value
    w.fills.push({ name, quoted })
  }
  const endWord = () => {
    if (!word) return
    word.raw = text.slice(word.from, i)
    if (redirect) out.redirected = true
    if (redirect === "<<" || redirect === "<<-") here.push({ mark: word.value, tabs: redirect === "<<-" })
    else if (redirect) out.redirects.push({ op: redirect, target: word })
    else command.push(word)
    redirect = null
    word = null
  }
  const endCommand = () => {
    endWord()
    if (redirect) out.clear = false
    redirect = null
    if (command.length) out.commands.push(command)
    command = []
  }
  // `$...` at i, in or out of double quotes.
  const dollar = (quoted) => {
    const rest = text.slice(i)
    if (rest.startsWith("$((") || rest.startsWith("$[")) {
      out.clear = false
      fill(null, quoted)
      i = rest[1] === "[" ? closing(text, i + 2, "[", "]") : closing(text, i + 2, "(", ")")
      return
    }
    if (rest.startsWith("$(")) {
      fill(null, quoted)
      i = scan(text, i + 2, true, out, depth + 1)
      return
    }
    if (rest.startsWith("${")) {
      const end = closing(text, i + 2, "{", "}")
      const inner = text.slice(i + 2, end - 1)
      if (/^[A-Za-z_]\w*$/.test(inner)) fill(inner, quoted)
      else {
        out.clear = false
        fill(null, quoted)
        // ${NAME:=value} and zsh's ${NAME::=value} set the variable.
        const set = /^([A-Za-z_]\w*):{0,2}=/.exec(inner)
        if (set) out.sets ??= `\${${set[0]}`
      }
      i = end
      return
    }
    const name = /^\$([A-Za-z_]\w*)/.exec(rest)?.[1]
    if (name) {
      fill(name, quoted)
      i += name.length + 1
    } else if (/^\$[\d@*#?$!-]/.test(rest)) {
      fill(null, quoted)
      i += 2
    } else {
      at().value += "$"
      i++
    }
  }
  const backtick = (quoted) => {
    let end = i + 1
    while (end < text.length && text[end] !== "`") end += text[end] === "\\" ? 2 : 1
    scan(text.slice(i + 1, end).replace(/\\([\\`$])/g, "$1"), 0, false, out, depth + 1)
    fill(null, quoted)
    i = end + 1
  }

  while (i < text.length) {
    const c = text[i]
    const next = text[i + 1]
    if (c === "\\") {
      if (next !== "\n") {
        const w = at()
        w.plain = false
        w.value += next ?? ""
      }
      i += 2
    } else if (c === "'") {
      const end = text.indexOf("'", i + 1)
      const w = at()
      w.plain = false
      w.value += text.slice(i + 1, end < 0 ? undefined : end)
      i = end < 0 ? text.length : end + 1
    } else if (c === "$" && next === "'") {
      const read = ansi(text, i + 2)
      const w = at()
      w.plain = false
      if (!read.known) fill(null, true)
      w.value += read.value
      i = read.end
    } else if (c === '"' || (c === "$" && next === '"')) {
      at().plain = false
      i += c === "$" ? 2 : 1
      while (i < text.length && text[i] !== '"') {
        if (text[i] === "\\") {
          const escaped = text[i + 1] ?? ""
          if (escaped !== "\n") at().value += /[$`"\\]/.test(escaped) ? escaped : `\\${escaped}`
          i += 2
        } else if (text[i] === "$") dollar(true)
        else if (text[i] === "`") backtick(true)
        else at().value += text[i++]
      }
      i++
    } else if (c === "$") dollar(false)
    else if (c === "`") backtick(false)
    else if (/[ \t\r]/.test(c)) {
      endWord()
      i++
    } else if (c === "#" && !word) {
      while (i < text.length && text[i] !== "\n") i++
    } else if (c === "\n") {
      endCommand()
      i++
      // The text of `<<MARK`, up to its mark. The host reads the commands in it.
      for (const { mark, tabs } of here) {
        while (i < text.length) {
          const end = text.indexOf("\n", i) < 0 ? text.length : text.indexOf("\n", i)
          const line = text.slice(i, end)
          i = end + 1
          if ((tabs ? line.replace(/^\t+/, "") : line) === mark) break
          if (/`|\$\(/.test(line)) out.clear = false
        }
      }
      here = []
    } else if ((c === "<" || c === ">" || (c === "=" && !word)) && next === "(") {
      // A substitution whose place in the line is a file's name, which is never an option.
      at().value += "/dev/fd/"
      out.clear &&= c === "<"
      i = scan(text, i + 2, true, out, depth + 1)
    } else if (/[<>]/.test(c) && command[0]?.value === "[[" && command.at(-1).value !== "]]") {
      at().value += c // a comparison
      i++
    } else if (c === "<" || c === ">" || (c === "&" && next === ">")) {
      // The number of the stream before it (2>file) is not a word of its own.
      if (word?.plain && /^\d+$/.test(word.value) && !word.fills.length) word = null
      endWord()
      const op = /^(?:&>>?|<<<|<<-?|<>|<&|<|>>?[&|!]?)/.exec(text.slice(i))[0]
      redirect = op
      i += op.length
    } else if (c === "(" && command.length === 0 && !word && next === "(") {
      out.clear = false
      i = closing(text, i + 1, "(", ")")
    } else if (c === "(" && word) {
      // name(), or a list or a pattern in brackets.
      out.clear = false
      const end = closing(text, i + 1, "(", ")")
      word.value += text.slice(i, end)
      i = end
    } else if (c === ")" && nested) {
      endCommand()
      return i + 1
    } else if (/[;&|()]/.test(c)) {
      // The bracket after a pattern of `case`: the pattern is no command.
      if (c === ")" && command.length + (word ? 1 : 0) === 1) {
        word = null
        command = []
        out.clear = false
      }
      endCommand()
      i++
    } else {
      const w = at()
      if (c === "{") w.brace = true
      w.value += c
      i++
    }
  }
  endCommand()
  return i
}

// --- what is not a search ------------------------------------------------------------------------------------------

const KEYWORDS = new Set(["if", "then", "elif", "else", "while", "until", "do", "!", "{"])
const CLOSERS = new Set(["done", "fi", "esac", "}"])
const SETTERS = new Set(["export", "declare", "typeset", "local", "readonly", "integer", "float"])
const FIND_ACTIONS = {
  "-delete": ["deletes what it finds", "run the same find without it and name what it lists"],
  ...Object.fromEntries(["-exec", "-execdir", "-ok", "-okdir"].map((name) => [name, ["runs a command on what it finds", "run the same find without it, then read or search the files it lists"]])),
  ...Object.fromEntries(["-fprint", "-fprint0", "-fprintf", "-fls"].map((name) => [name, ["writes a file", "use -print, -printf or -ls, whose output comes back to you"]])),
}
const NO_FILE = "leave it out, since the output comes back to you anyway"

const optionOf = (value) => value.split("=")[0]
// Git also takes the beginning of a long option, as long as only one option begins that way.
const short = (value, option, least) => optionOf(value).length >= least && option.startsWith(optionOf(value))

// The option in these words (after the command's own) that writes or starts something, or null: [what, why, instead].
function optionProblem(program, sub, words) {
  if (program === "find") {
    const found = words.find((word) => Object.hasOwn(FIND_ACTIONS, word.value))
    return found ? [`find ${found.value}`, ...FIND_ACTIONS[found.value]] : null
  }
  // The word after -e is what to search for, whatever it looks like (rg -ne --pre).
  const own = words.filter((word, n) => n === 0 || !/^(?:--regexp|-[^-efgjmrtABCEMTdO]*e)$/.test(words[n - 1].value))
  for (const { value } of own) {
    if (program === "rg" && ["--pre", "--hostname-bin"].includes(optionOf(value))) return [`rg ${optionOf(value)}`, "starts a program", "leave it out and search the files themselves"]
    if (program === "git" && sub === "grep" && (short(value, "--open-files-in-pager", 4) || /^-[^-efmABCO]*O/.test(value))) return [`git grep ${optionOf(value).slice(0, 40)}`, "opens the files in a program", "use -l, which lists their names"]
    if (program === "git" && sub !== "grep" && sub !== "status") {
      if (short(value, "--output", 4)) return [`git ${sub} ${optionOf(value)}`, "writes a file", NO_FILE]
      if (short(value, "--ext-diff", 5)) return [`git ${sub} ${optionOf(value)}`, "starts a program", "leave it out, since git shows the change itself"]
    }
    // -w is --web everywhere but in `gh run list`, where it names the workflow.
    if (program === "gh" && (optionOf(value) === "--web" || (/^-[cdvy]*w(?:=|$)/.test(value) && !(sub === "run" && words[0]?.value === "list")))) return [`gh ${sub} ${optionOf(value)}`, "opens a browser", "leave it out, since the text comes back to you"]
  }
  return null
}

// A word the shell finishes only when it runs the line, so that it could still become one of those options. The
// environment's own names (HOME, PWD) can't: nothing in the line may set them.
const environment = (name) => /^(?!BASH|ZSH)[A-Z][A-Z0-9_]*$/.test(name ?? "")
function openWord(word) {
  if (word.brace && (/(?:^|[{,])-/.test(word.value) || /\{(?!\w+\.\.\w+)[^}]*\.\./.test(word.value))) return true
  return word.fills.some(({ name, quoted }) => !environment(name) && (!quoted || word.lead === "" || word.lead.startsWith("-")))
}

// A command without the shell's own words around it: { words } to check, { sets: name }, or {} when nothing runs.
function bare(command) {
  let words = command
  while (words.length && words[0].plain && KEYWORDS.has(words[0].value)) words = words.slice(1)
  if (!words.length) return {}
  const [first, second] = words
  const set = /^([A-Za-z_]\w*)(?:\[[^=]*\])?\+?=/.exec(first.value)
  if (set) return { sets: `${set[1]}=` }
  if (!first.plain) return { words }
  if (SETTERS.has(first.value)) return { sets: first.value }
  if (["for", "select"].includes(first.value)) {
    // The names it fills: small letters only, for a big one may be the environment's, and zsh's `path` is PATH.
    const until = words.findIndex((word, n) => n > 1 && word.value === "in")
    const names = (until < 0 ? words.slice(1, 2) : words.slice(1, until)).map((word) => word.value)
    const own = names.find((name) => !/^[a-z_][a-z0-9_]*$/.test(name) || name === "path")
    return own === undefined ? {} : { sets: `${first.value} ${own}` }
  }
  if (first.value === "case" || CLOSERS.has(first.value)) return {}
  if (first.value === "cd" && second && words.length === 2) return {}
  return { words }
}

const HARMLESS = new Set(["/dev/null", "/dev/stdout", "/dev/stderr"])
function redirectProblem({ op, target }) {
  if (/^(?:>&|<&)$/.test(op) && /^\d*-?$/.test(target.value) && target.value && !target.fills.length) return null
  if (op === "<<<" || (op === "<" && !/^\/dev\/(?:tcp|udp)\//.test(target.value) && !(target.value.startsWith("/dev/") && target.fills.length))) return null
  if (op === "<" || op === "<&") return [`${op} ${target.value}`, "opens a connection", "leave it out"]
  if (op !== "<>" && !target.fills.length && HARMLESS.has(target.value)) return null
  return [`${op} ${target.value}`, "writes a file", NO_FILE]
}

function problemOf(line) {
  if (line.deep) return ["$(", "is nested too deep here to be checked", "split the command up"]
  for (const redirect of line.redirects) {
    const problem = redirectProblem(redirect)
    if (problem) return problem
  }
  const setting = (what) => [what, "sets a variable for the commands after it", "write the value itself where it is needed"]
  if (line.sets) return setting(line.sets)
  for (const command of line.commands) {
    const { sets, words } = bare(command)
    if (sets) return setting(sets)
    if (!words) continue
    const program = words[0].value
    if (!["find", "rg", "git", "gh"].includes(program)) continue
    const sub = program === "git" || program === "gh" ? (words[1]?.value ?? "") : null
    const rest = words.slice(sub === null ? 1 : 2)
    // What comes after `--` is never an option; find knows no such mark.
    const end = program === "find" ? -1 : rest.findIndex((word) => word.value === "--" && !word.fills.length)
    const mine = end < 0 ? rest : rest.slice(0, end)
    const problem = optionProblem(program, sub, mine)
    if (problem) return problem
    const open = mine.find(openWord)
    if (open) return [open.raw, `is filled in by the shell and could become an option of ${program} that writes or starts something`, program === "find" ? "write that word out" : "write that word out, or put it after --"]
  }
  return null
}

// Why this line is more than a search: { what, why, instead }, or null when nothing in it writes or starts something.
// Whether its programs are on the list is for the host's rules; this looks at what the programs are asked to do.
export function searchProblem(command) {
  const problem = problemOf(readLine(String(command ?? "")))
  if (!problem) return null
  const [what, why, instead] = problem
  const shown = what.replace(/[\s`]+/g, " ").trim()
  return { what: shown.length > 60 ? `${shown.slice(0, 59)}…` : shown, why, instead }
}

// Whether a line only searches: every command of it is on the list, and nothing in it writes or starts something.
export function isSearch(command, list = SHELL_SEARCH) {
  const line = readLine(String(command ?? ""))
  if (!line.clear || problemOf(line)) return false
  const run = line.commands.map((words) => bare(words).words).filter(Boolean)
  // The host's rules see a redirect as more of the command's text: `cat < a` fits `cat *`.
  const more = line.redirected ? " " : ""
  const listed = (words) => words[0].plain && !words[0].fills.length && list.some((glob) => matches(glob, words.map((word) => word.value).join(" ") + (words.length === 1 ? more : "")))
  return run.length > 0 && run.every(listed)
}
