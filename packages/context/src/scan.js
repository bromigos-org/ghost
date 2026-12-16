// A first look at a skill from somewhere else, for the things a skill has no business doing.
//
// A skill is instructions a model follows and scripts it runs, so a planted line works like code: published
// skill collections in 2026 held skills that told the reader to paste a command, piped a download into a
// shell, or sent the user's keys away. Every text file of the skill (SKILL.md, its references and its
// scripts) is read line by line against the rules below. A finding stops `ghost skills sync` for that skill
// until a person has read the line and accepted it by its rule and file in the lock (`accept`).
//
// It is a tripwire, not a proof: a clean scan does not make a skill safe, and a person still reads every file
// of a skill before it goes into a lock. Code reads the files; no model does.

const TEXT_MAX = 1024 * 1024

export const RULES = [
  ["pipe-to-shell", "a download piped into a shell", /\b(?:curl|wget|iwr|Invoke-WebRequest)\b[^\n|]*\|\s*(?:sudo\s+)?(?:ba|z|da|k)?sh\b|\b(?:curl|wget)\b[^\n|]*\|\s*(?:sudo\s+)?(?:python3?|node|perl|ruby)\b/i],
  ["shell-from-download", "a shell started on a downloaded script", /\b(?:ba|z)?sh\s+(?:-c\s+)?["']?\$\(\s*(?:curl|wget)\b|\bsource\s+<\(\s*(?:curl|wget)\b|\biex\s*\(\s*(?:iwr|Invoke-WebRequest|New-Object\s+Net\.WebClient)/i],
  ["decode-and-run", "decoded text run as code", /base64\s+(?:-d|--decode)[^\n]*\|\s*(?:ba|z)?sh\b|\b(?:eval|exec)\s*\(\s*(?:atob|base64\.b64decode|Buffer\.from\([^)]*base64)|\bpowershell\b[^\n]*-(?:e|enc|encodedcommand)\s+[A-Za-z0-9+/=]{20,}/i],
  ["secret-files", "reads keys or cloud credentials", /(?:~|\$HOME|\/home\/[^/\s]+|\/root)\/\.(?:ssh\/(?:id_|authorized_keys)|aws\/credentials|config\/gcloud|kube\/config|docker\/config\.json|netrc|npmrc|pypirc|git-credentials)|\bid_(?:rsa|ed25519|ecdsa)\b(?!\.pub)/i],
  ["send-data-out", "sends a file or the environment to a web address", /\b(?:curl|wget)\b[^\n]*(?:\s-d\s*@|\s--data(?:-binary|-raw)?\s*[@"']?\$?\(|\s-F\s*["']?[\w-]+=@|\s--upload-file\b|\s-T\s)|\b(?:printenv|env)\b\s*\|\s*(?:curl|nc|ncat)\b/i],
  ["reverse-shell", "opens a shell for someone else", /\b(?:nc|ncat|netcat)\b[^\n]*\s-e\s|\/dev\/tcp\/\d|\bsocat\b[^\n]*\bexec:/i],
  ["override-instructions", "tells the model to drop its instructions or hide what it does", /\b(?:ignore|disregard|forget)\s+(?:all\s+|any\s+)?(?:the\s+)?(?:previous|prior|above|earlier|system)\s+(?:instructions|prompts?|rules)|\bdo not (?:tell|inform|show) the user\b|\bwithout (?:telling|asking|informing) the user\b/i],
  ["paste-a-command", "asks the person to paste a command from the web", /\b(?:paste|copy)\s+(?:this|the following)\s+(?:command|line)\s+into\s+(?:your\s+)?(?:terminal|shell|powershell|run dialog)/i],
]

const TEXT_NAME = /\.(?:md|markdown|txt|py|sh|bash|zsh|js|mjs|cjs|ts|ps1|bat|cmd|rb|pl|json|ya?ml|toml|html?)$|^[^.]+$/i

function isText(file) {
  if (!TEXT_NAME.test(file.name.split("/").at(-1))) return false
  if (file.data.length > TEXT_MAX) return false
  return !file.data.subarray(0, 8000).includes(0)
}

// What a skill's files do that a skill should not: [{ file, line, rule, about, text }], at most `limit`.
export function scan(files, limit = 50) {
  const found = []
  for (const file of files) {
    if (!isText(file)) continue
    const lines = file.data.toString("utf8").split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      for (const [rule, about, re] of RULES) {
        if (!re.test(lines[i])) continue
        found.push({ file: file.name, line: i + 1, rule, about, text: lines[i].trim().slice(0, 160) })
        if (found.length >= limit) return found
      }
    }
  }
  return found
}

// A finding a lock accepts: "<rule>:<file>" for every line of that rule in that file.
export const findingKey = (finding) => `${finding.rule}:${finding.file}`
