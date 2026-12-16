// Skills from other people's repositories, pinned and checked: `ghost skills lock` and `ghost skills sync`.
//
// A lock file names each skill by where it lives (a GitHub repository, a commit and a folder), the licence
// it is under and a digest of its files. `sync` fetches exactly that commit, and installs a skill only when
// all of these hold:
//
//   - its files are the ones the lock was made from (the same digest), so a changed or moved commit is caught;
//   - it follows the Agent Skills specification (skill.js `check`, no errors);
//   - its licence, read from its own words (licence.js), is the one the lock names and one the lock allows;
//   - the safety scan (scan.js) finds nothing the lock has not accepted by rule and file.
//
// What it installs it marks with `.ghost-source.json` (where it came from, its licence, its digest), so a
// later sync knows its own skills from a person's, leaves an unchanged one alone, and with --prune removes
// one the lock no longer names. A licence that came from the repository's top is copied in beside the skill
// as LICENSE.upstream.txt, so the notice travels with the files.
//
// The lock:
//
//   { "version": 1,
//     "allow": ["MIT", "Apache-2.0", ...],          optional; the permissive list (licence.js) when absent
//     "skills": [{ "name": "webapp-testing",
//                  "source": "https://github.com/<owner>/<repo>",
//                  "commit": "<40 hex>", "path": "skills/webapp-testing",
//                  "licence": "Apache-2.0", "sha256": "<64 hex>",
//                  "accept": ["pipe-to-shell:scripts/setup.sh"],   optional, after a person read those lines
//                  "note": "why we take it, who read it" }] }   optional

import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { detect, isLicenceFile, PERMISSIVE } from "./licence.js"
import { findingKey, scan } from "./scan.js"
import { check, errorsOf, frontmatter, NAME_RE } from "./skill.js"
import { readZip } from "./zip.js"

export const LOCK_NAME = "skills.lock.json"
export const MARKER = ".ghost-source.json"
export const MAX_ARCHIVE = 64 * 1024 * 1024
const SOURCE_RE = /^https:\/\/github\.com\/([A-Za-z0-9_.-]{1,100})\/([A-Za-z0-9_.-]{1,100})$/
const COMMIT_RE = /^[0-9a-f]{40}$/
const SHA_RE = /^[0-9a-f]{64}$/
const KEYS = new Set(["name", "source", "commit", "path", "licence", "sha256", "accept", "note"])

// A skill's folder path in its repository: "" for the top, else a relative path with no "." or ".." parts.
export function cleanPath(value) {
  const text = String(value ?? "").replace(/^\.\/?/, "").replace(/\/+$/, "")
  if (text === "" || text === ".") return ""
  if (text.startsWith("/") || text.includes("\\") || text.split("/").some((part) => !part || part === "." || part === "..")) throw new Error(`the path "${text.slice(0, 80)}" is not a folder inside the repository`)
  return text
}

// The lock, read strictly: every wrong entry named, never a guess.
export function parseLock(text, file = LOCK_NAME) {
  let lock
  try {
    lock = JSON.parse(text)
  } catch (error) {
    throw new Error(`${file}: not JSON (${error.message})`)
  }
  const wrong = []
  if (!lock || typeof lock !== "object" || Array.isArray(lock)) throw new Error(`${file}: not an object`)
  if (lock.version !== 1) wrong.push(`"version" is ${JSON.stringify(lock.version)}; this ghost reads 1`)
  const allow = lock.allow ?? PERMISSIVE
  if (!Array.isArray(allow) || !allow.every((id) => typeof id === "string" && id && id !== "restricted")) wrong.push(`"allow" is a list of SPDX licence ids`)
  if (!Array.isArray(lock.skills)) wrong.push(`"skills" is a list`)
  const names = new Set()
  for (const [index, entry] of (Array.isArray(lock.skills) ? lock.skills : []).entries()) {
    const at = `skills[${index}]${entry && typeof entry.name === "string" ? ` (${entry.name.slice(0, 64)})` : ""}`
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      wrong.push(`${at} is not an object`)
      continue
    }
    for (const key of Object.keys(entry)) if (!KEYS.has(key)) wrong.push(`${at}: unknown key "${key.slice(0, 40)}"`)
    if (typeof entry.name !== "string" || entry.name.length > 64 || !NAME_RE.test(entry.name)) wrong.push(`${at}: "name" is 1-64 of a-z, 0-9 and single hyphens`)
    else if (names.has(entry.name)) wrong.push(`${at}: the name is in the lock twice`)
    else names.add(entry.name)
    if (typeof entry.source !== "string" || !SOURCE_RE.test(entry.source)) wrong.push(`${at}: "source" is https://github.com/<owner>/<repo>`)
    if (typeof entry.commit !== "string" || !COMMIT_RE.test(entry.commit)) wrong.push(`${at}: "commit" is a full 40-character commit id, never a branch`)
    try {
      cleanPath(entry.path)
    } catch (error) {
      wrong.push(`${at}: ${error.message}`)
    }
    if (typeof entry.licence !== "string" || !entry.licence) wrong.push(`${at}: "licence" names the SPDX id the skill is under`)
    if (typeof entry.sha256 !== "string" || !SHA_RE.test(entry.sha256)) wrong.push(`${at}: "sha256" is the skill's digest (ghost skills lock writes it)`)
    if (entry.accept !== undefined && !(Array.isArray(entry.accept) && entry.accept.every((key) => typeof key === "string" && /^[a-z-]+:.+$/.test(key)))) wrong.push(`${at}: "accept" is a list of "<rule>:<file>"`)
    if (entry.note !== undefined && typeof entry.note !== "string") wrong.push(`${at}: "note" is text`)
  }
  if (wrong.length) throw new Error(`${file}:\n  ${wrong.join("\n  ")}`)
  return { version: 1, allow: [...allow], skills: lock.skills.map((entry) => ({ ...entry, path: cleanPath(entry.path) })) }
}

// The digest of a skill's files: SHA-256 over each file's name and its own SHA-256, in name order. The same
// files give the same digest wherever they were packed, and the marker ghost writes is never one of them.
export function digest(files) {
  const hash = crypto.createHash("sha256")
  for (const file of [...files].filter((f) => f.name !== MARKER).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    hash.update(file.name, "utf8")
    hash.update("\0")
    hash.update(crypto.createHash("sha256").update(file.data).digest("hex"))
    hash.update("\n")
  }
  return hash.digest("hex")
}

// The archive of one commit of a GitHub repository, as GitHub serves it.
export function archiveUrl(source, commit) {
  const match = SOURCE_RE.exec(source)
  if (!match || !COMMIT_RE.test(commit)) throw new Error(`cannot fetch ${source} at ${commit}`)
  return `https://codeload.github.com/${match[1]}/${match[2]}/zip/${commit}`
}

async function download(url, fetchImpl) {
  const response = await fetchImpl(url, { redirect: "follow", headers: { "user-agent": "ghost-skills-sync" } })
  if (!response.ok) throw new Error(`${url} answered ${response.status}`)
  const length = Number(response.headers?.get?.("content-length") ?? 0)
  if (length > MAX_ARCHIVE) throw new Error(`${url} is ${length >> 20} MiB; at most ${MAX_ARCHIVE >> 20}`)
  const bytes = Buffer.from(await response.arrayBuffer())
  if (bytes.length > MAX_ARCHIVE) throw new Error(`${url} is over ${MAX_ARCHIVE >> 20} MiB`)
  return bytes
}

// One skill's files out of its commit's archive, and the licence files at the repository's top:
// { files, rootFiles }. `cache` keeps each archive for the run, so skills from one repository download once.
export async function fetchSkill(entry, { fetchImpl = globalThis.fetch, cache = new Map() } = {}) {
  const url = archiveUrl(entry.source, entry.commit)
  if (!cache.has(url)) cache.set(url, download(url, fetchImpl))
  const bytes = await cache.get(url)
  const prefix = entry.path ? `${entry.path}/` : ""
  const strip = (name) => name.slice(name.indexOf("/") + 1)
  const keep = (name) => {
    const inside = strip(name)
    return (prefix ? inside.startsWith(prefix) : true) || (!inside.includes("/") && isLicenceFile(inside))
  }
  const files = []
  const rootFiles = []
  for (const file of readZip(bytes, { keep })) {
    const inside = strip(file.name)
    if (!inside.includes("/") && isLicenceFile(inside)) rootFiles.push({ name: inside, data: file.data })
    if (prefix ? inside.startsWith(prefix) : true) files.push({ name: inside.slice(prefix.length), data: file.data })
  }
  return { files: files.filter((file) => file.name), rootFiles }
}

// What stands between a fetched skill and its install: { ok, reasons, licence, from, findings, sha256 }.
// With `pinned` false (making a lock) the digest is computed, not compared, and the licence is read, not held
// to the entry's.
export function verify(entry, { files, rootFiles }, { allow = PERMISSIVE, pinned = true } = {}) {
  const reasons = []
  const main = files.find((file) => file.name === "SKILL.md")
  if (!main) return { ok: false, reasons: [`no SKILL.md in ${entry.path || "the repository's top"} at ${entry.commit.slice(0, 12)}`], findings: [] }
  const sha256 = digest(files)
  if (pinned && sha256 !== entry.sha256) reasons.push(`its files changed: digest ${sha256.slice(0, 12)}, the lock says ${entry.sha256.slice(0, 12)}`)
  const text = main.data.toString("utf8")
  for (const problem of errorsOf(check(text, entry.name))) reasons.push(`Agent Skills: ${problem.text}`)
  const field = frontmatter(text)?.data?.license
  const { licence, from } = detect({ files, field, rootFiles })
  if (!licence) reasons.push("no licence found (a skill without one may not be copied)")
  else if (licence === "restricted") reasons.push(`its licence restricts use (${from})`)
  else {
    if (!allow.includes(licence)) reasons.push(`${licence} (${from}) is not on the lock's allow list`)
    if (pinned && licence !== entry.licence) reasons.push(`the lock says ${entry.licence}, its files say ${licence} (${from})`)
  }
  const accepted = new Set(entry.accept ?? [])
  const findings = scan(files)
  const open = findings.filter((finding) => !accepted.has(findingKey(finding)))
  for (const finding of open) reasons.push(`safety: ${finding.about}, ${finding.file}:${finding.line} (accept "${findingKey(finding)}" once a person has read it)`)
  return { ok: !reasons.length, reasons, licence, from, findings, sha256 }
}

function readMarker(folder) {
  try {
    return JSON.parse(fs.readFileSync(path.join(folder, MARKER), "utf8"))
  } catch {
    return null
  }
}

const sameSource = (marker, entry) => marker && marker.source === entry.source && marker.commit === entry.commit && marker.path === entry.path && marker.sha256 === entry.sha256 && marker.licence === entry.licence

// Install one verified skill into base/<name>, through a staging folder, with its marker.
function install(base, entry, { files, rootFiles }, verdict) {
  const target = path.join(base, entry.name)
  const staging = `${target}.syncing-${process.pid}`
  fs.rmSync(staging, { recursive: true, force: true })
  const written = [...files]
  if (verdict.from?.startsWith("repository ")) {
    const upstream = rootFiles.find((file) => `repository ${file.name}` === verdict.from)
    if (upstream && !files.some((file) => file.name === "LICENSE.upstream.txt")) written.push({ name: "LICENSE.upstream.txt", data: upstream.data })
  }
  for (const file of written) {
    const out = path.join(staging, ...file.name.split("/"))
    if (!out.startsWith(`${staging}${path.sep}`)) throw new Error(`${file.name} would land outside the skill's folder`)
    fs.mkdirSync(path.dirname(out), { recursive: true })
    fs.writeFileSync(out, file.data, { mode: file.name.startsWith("scripts/") ? 0o755 : 0o644 })
  }
  const marker = { source: entry.source, commit: entry.commit, path: entry.path, licence: entry.licence, licence_from: verdict.from, sha256: entry.sha256 }
  fs.writeFileSync(path.join(staging, MARKER), `${JSON.stringify(marker, null, 2)}\n`)
  fs.rmSync(target, { recursive: true, force: true })
  fs.renameSync(staging, target)
}

// Sync every skill of the lock into `base`: [{ name, state: installed|unchanged|checked|refused|pruned, reasons }].
// check: fetch and verify only. force: replace a folder of the same name that ghost did not install.
export async function syncLock(lock, base, { fetchImpl, check: checkOnly = false, force = false, prune = false } = {}) {
  const cache = new Map()
  const results = []
  for (const entry of lock.skills) {
    const target = path.join(base, entry.name)
    const marker = readMarker(target)
    if (!checkOnly && sameSource(marker, entry)) {
      results.push({ name: entry.name, state: "unchanged", reasons: [] })
      continue
    }
    if (!checkOnly && fs.existsSync(target) && !marker && !force) {
      results.push({ name: entry.name, state: "refused", reasons: [`${target} is a skill ghost did not install; --force replaces it`] })
      continue
    }
    let fetched
    try {
      fetched = await fetchSkill(entry, { fetchImpl, cache })
    } catch (error) {
      results.push({ name: entry.name, state: "refused", reasons: [`fetch: ${error.message}`] })
      continue
    }
    const verdict = verify(entry, fetched, { allow: lock.allow })
    if (!verdict.ok) {
      results.push({ name: entry.name, state: "refused", reasons: verdict.reasons })
      continue
    }
    if (!checkOnly) {
      fs.mkdirSync(base, { recursive: true })
      install(base, entry, fetched, verdict)
    }
    results.push({ name: entry.name, state: checkOnly ? "checked" : "installed", reasons: [], licence: verdict.licence })
  }
  if (prune && !checkOnly && fs.existsSync(base)) {
    const named = new Set(lock.skills.map((entry) => entry.name))
    for (const folder of fs.readdirSync(base, { withFileTypes: true })) {
      if (!folder.isDirectory() || named.has(folder.name)) continue
      if (!readMarker(path.join(base, folder.name))) continue
      fs.rmSync(path.join(base, folder.name), { recursive: true, force: true })
      results.push({ name: folder.name, state: "pruned", reasons: [] })
    }
  }
  return results
}

// A lock entry for a skill at a commit, read from its files: { entry, verdict }. The licence is what the files
// say; the caller decides whether to write it (only when verdict.ok).
export async function lockEntry({ source, commit, path: folder, name, accept, note }, { fetchImpl, allow = PERMISSIVE } = {}) {
  const base = { name: name ?? "", source, commit, path: cleanPath(folder), licence: "", sha256: "0".repeat(64) }
  if (!SOURCE_RE.test(source)) throw new Error(`the source is https://github.com/<owner>/<repo>, not ${String(source).slice(0, 80)}`)
  if (!COMMIT_RE.test(commit ?? "")) throw new Error("--commit is a full 40-character commit id, never a branch")
  const fetched = await fetchSkill(base, { fetchImpl })
  const main = fetched.files.find((file) => file.name === "SKILL.md")
  const declared = main ? frontmatter(main.data.toString("utf8"))?.data?.name : null
  base.name = name ?? (typeof declared === "string" ? declared : path.basename(base.path || source))
  if (accept?.length) base.accept = [...accept]
  if (note) base.note = note
  const verdict = verify(base, fetched, { allow, pinned: false })
  const entry = { ...base, licence: verdict.licence ?? "", sha256: verdict.sha256 ?? "" }
  if (!entry.accept) delete entry.accept
  return { entry, verdict }
}
