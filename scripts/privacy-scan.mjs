#!/usr/bin/env node
// The privacy check for this public repository: every tracked file, before it is merged.
//
//   node scripts/privacy-scan.mjs [dir]     exit 0 clean, 1 with findings (one line each)
//   node scripts/privacy-scan.mjs --message REV   the same for that commit's message, which is published with it
//
// It refuses what must never be published: private network addresses and hosts, Vault paths and
// commands, local paths with a user's name in them, e-mail addresses that are not examples, credential
// shapes, session links, internal tracker keys and binary files outside docs/media. A credential is
// reported by where it is, never by its value. Example placeholders are fine: /home/runner/ (CI's own
// home), addresses at example domains, `~/...` for the home folder.

import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

// [label, pattern, secret]: a secret's match is never printed.
export const RULES = [
  ["a private network address", /(?<![\d.])(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}(?![\d.])/, false],
  ["a shared-address-space (tailnet) address", /(?<![\d.])100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}(?![\d.])/, false],
  ["a host of a private network", /(?<![\w.-])(?!(?:self|cls)\.)(?:[a-z0-9-]+\.)+(?<!cluster\.)(?<!svc\.)(?:local|lan|internal|home\.arpa)\b(?![\w(.-])|\b[\w-]+\.ts\.net\b/, false],
  // Bromigos's own lab: a computer learns its addresses from the signed-in account, never from this repository.
  ["a Bromigos host other than the site and the account service", /(?<![\w.-])(?!(?:auth|account|www)\.bromigos\.org)(?:[a-z0-9-]+\.)+bromigos\.org\b/, false],
  ["a Vault path", /\b(?:secret|kv)\/(?:data|metadata)\/[\w.-]+|\bsecret\/[\w-]+\/[\w-]+\//, false],
  ["a Vault command", /\bvault\s+(?:kv|login|token)\b/, false],
  ["a session link", /claude\.ai\/code\/session_|\bsession_01[A-Za-z0-9]{16,}/, false],
  ["a local path", /\/(?:home|Users)\/(?!runner\/)[a-z][\w-]*\/|\/mnt\/[A-Za-z]\w*\//, false],
  ["a person's e-mail address", /[A-Za-z0-9._%+-]+@(?![\w.-]*\b(?:example|invalid|test|localhost)\b)(?!(?:anthropic\.com|github\.com|users\.noreply\.github\.com|openai\.com|opencode\.ai)\b)[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/, false],
  ["a person's GitHub no-reply address", /\b\d+\+[\w-]+@users\.noreply\.github\.com\b/, false],
  ["an internal tracker key", /\bBROMI-\d+\b/, false],
  ["a private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/, true],
  ["a token-like string (GitHub)", /\bgh[pousr]_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{30,}/, true],
  ["a token-like string (Anthropic)", /\bsk-ant-[A-Za-z0-9_-]{20,}/, true],
  ["a token-like string (API key)", /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}|\b(?:sk|rk)_live_[A-Za-z0-9]{16,}/, true],
  ["a token-like string (Google)", /\bAIza[0-9A-Za-z_-]{35}\b/, true],
  ["a token-like string (AWS)", /\b(?:AKIA|ASIA)(?![A-Z0-9]{9}EXAMPLE\b)[A-Z0-9]{16}\b/, true],
  ["a token-like string (Slack)", /\bxox[abpsr]-[A-Za-z0-9-]{10,}/, true],
  ["a token-like string (npm)", /\bnpm_[A-Za-z0-9]{36}\b/, true],
  ["a token-like string (Vault)", /\bhv[sbr]\.[A-Za-z0-9_-]{20,}/, true],
  ["a token-like string (JWT)", /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, true],
]

// This file holds the patterns it looks for, so it is not scanned itself.
const SKIP = new Set(["scripts/privacy-scan.mjs"])
const BINARY = /\.(png|jpe?g|webp|gif|ico|pdf|woff2?)$/i

export function scanText(file, text) {
  const found = []
  text.split("\n").forEach((line, index) => {
    for (const [what, pattern, secret] of RULES) {
      const match = line.match(pattern)
      if (match) found.push({ file, line: index + 1, what, match: secret ? "" : match[0].slice(0, 80) })
    }
  })
  return found
}

export function scan(dir) {
  let files
  try {
    files = execFileSync("git", ["ls-files", "-z"], { cwd: dir, encoding: "utf8" }).split("\0").filter(Boolean)
  } catch {
    files = []
    const walk = (sub) => {
      for (const entry of fs.readdirSync(path.join(dir, sub), { withFileTypes: true })) {
        if (entry.name === ".git" || entry.name === "node_modules") continue
        const rel = path.join(sub, entry.name)
        entry.isDirectory() ? walk(rel) : files.push(rel)
      }
    }
    walk("")
  }
  const found = []
  for (const file of files.sort()) {
    if (SKIP.has(file)) continue
    const data = fs.readFileSync(path.join(dir, file))
    if (BINARY.test(file) || data.subarray(0, 8192).includes(0)) {
      if (!file.startsWith("docs/media/")) found.push({ file, line: 0, what: "a binary file outside docs/media", match: "" })
      continue
    }
    found.push(...scanText(file, data.toString("utf8")))
  }
  return found
}

// Started through a link too: this must never end well without having looked (macOS's temporary folder is a link).
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // A message git can't give ends this with an error, never with "clean".
  const found = process.argv[2] === "--message"
    ? scanText("the commit's message", execFileSync("git", ["log", "-1", "--format=%B", "--end-of-options", process.argv[3] ?? "HEAD", "--"], { encoding: "utf8" }))
    : scan(path.resolve(process.argv[2] ?? "."))
  for (const f of found) console.log(`${f.file}:${f.line}: ${f.what}${f.match ? ` (${f.match})` : ""}`)
  console.log(found.length ? `privacy scan: ${found.length} finding(s); not for a public repository` : "privacy scan: clean")
  process.exitCode = found.length ? 1 : 0
}
