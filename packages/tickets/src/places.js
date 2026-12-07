// Which company and project a folder's tickets go to.
//
// The company map is a JSON file you keep in your own config (its path is ghost.json's "tickets.companies");
// nothing about any company is in ghost itself:
//
//   { "schema": 1, "companies": [
//       { "id": "acme", "name": "Acme", "orgs": ["acme-org"], "exclude_repos": ["scratch-*"],
//         "projects": [ { "id": "ACME", "name": "Acme", "default_repo": "", "repos": [] } ] } ] }
//
// A folder's git remote (origin, else the first) names a host, an owner and a repository. The companies
// whose `orgs` hold the owner, with the repository not excluded, are its company; of their projects, the
// ones whose `default_repo` is the repository or whose `repos` list it, else every project. One company
// and one project: that is the place. More than one, or none: the person is asked once, and the answer is
// kept for that folder ($XDG_STATE_HOME/ghost-shift/ticket-places.json).

import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/

export function loadCompanies(file) {
  let map
  try {
    map = JSON.parse(fs.readFileSync(file, "utf8"))
  } catch (error) {
    throw new Error(`the company map ${file} could not be read: ${error.code === "ENOENT" ? "no such file" : error.message}`)
  }
  const problems = []
  if (!map || map.schema !== 1 || !Array.isArray(map.companies)) problems.push(`it needs { "schema": 1, "companies": [...] }`)
  const seen = new Set()
  for (const [i, company] of (map?.companies ?? []).entries()) {
    const at = `companies[${i}]`
    if (!NAME.test(company?.id ?? "")) problems.push(`${at}.id is a short name (letters, digits, . _ -)`)
    if (seen.has(company?.id)) problems.push(`${at}.id ${company.id} is there twice`)
    seen.add(company?.id)
    if (!Array.isArray(company?.orgs) || company.orgs.some((org) => !NAME.test(org))) problems.push(`${at}.orgs is a list of GitHub owners`)
    if (company?.exclude_repos !== undefined && (!Array.isArray(company.exclude_repos) || company.exclude_repos.some((glob) => typeof glob !== "string")))
      problems.push(`${at}.exclude_repos is a list of names or globs`)
    if (!Array.isArray(company?.projects) || !company.projects.length) problems.push(`${at}.projects lists at least one project`)
    for (const [j, project] of (company?.projects ?? []).entries()) {
      if (!NAME.test(project?.id ?? "")) problems.push(`${at}.projects[${j}].id is the tracker's project identifier`)
      if (project?.default_repo !== undefined && typeof project.default_repo !== "string") problems.push(`${at}.projects[${j}].default_repo is a repository name or ""`)
      if (project?.repos !== undefined && (!Array.isArray(project.repos) || project.repos.some((repo) => typeof repo !== "string")))
        problems.push(`${at}.projects[${j}].repos is a list of repository names`)
    }
  }
  if (problems.length) throw new Error(`the company map ${file}: ${problems.join("; ")}`)
  return map.companies
}

// "git@github.com:acme-org/shop.git", "https://github.com/acme-org/shop", "ssh://git@host/acme-org/shop.git"
export function parseRemote(url) {
  const text = String(url ?? "").trim()
  const match = text.match(/^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?([^/:]+)(?::\d+)?[:/](.+?)(?:\.git)?\/?$/i)
  if (!match) return null
  const parts = match[2].split("/").filter(Boolean)
  if (parts.length < 2) return null
  return { host: match[1].toLowerCase(), owner: parts.at(-2), repo: parts.at(-1) }
}

export function folderRemote(folder) {
  const git = (args) => execFileSync("git", ["-C", folder, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10_000 }).trim()
  try {
    const names = git(["remote"]).split("\n").filter(Boolean)
    const name = names.includes("origin") ? "origin" : names[0]
    return name ? parseRemote(git(["remote", "get-url", name])) : null
  } catch {
    return null
  }
}

const glob = (pattern) => new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`, "i")

const label = (company, project) => `${company.name ?? company.id} / ${project.name ? `${project.name} (${project.id})` : project.id}`
const place = (company, project, how) => ({ company: company.id, project: project.id, label: label(company, project), how })

// -> { place: { company, project, label, how } } or { ask: [{ company, project, label }], why }
export function resolvePlace({ companies, remote, remembered = null }) {
  const all = companies.flatMap((company) => company.projects.map((project) => place(company, project, "asked")))
  if (remembered) {
    const known = all.find((p) => p.company === remembered.company && p.project === remembered.project)
    if (known) return { place: { ...known, how: "remembered for this folder" } }
  }
  if (!remote) return { ask: all, why: "this folder has no git remote to tell the company by" }
  const owned = companies.filter((company) => company.orgs.some((org) => org.toLowerCase() === remote.owner.toLowerCase()) && !(company.exclude_repos ?? []).some((pattern) => glob(pattern).test(remote.repo)))
  if (!owned.length) return { ask: all, why: `no company in the map has ${remote.owner}/${remote.repo}` }
  const options = owned.flatMap((company) => {
    const named = company.projects.filter((project) => project.default_repo === remote.repo || (project.repos ?? []).includes(remote.repo))
    return (named.length ? named : company.projects).map((project) => place(company, project, named.length ? `${remote.repo} is this project's repository` : `${remote.owner} is this company's`))
  })
  if (options.length === 1) return { place: options[0] }
  return { ask: options, why: `${remote.owner}/${remote.repo} could go to ${options.length} projects` }
}

// The answers people gave, by folder.
export function placesFile(env = process.env) {
  return path.join(env.XDG_STATE_HOME || path.join(env.HOME || os.homedir(), ".local", "state"), "ghost-shift", "ticket-places.json")
}

function readPlaces(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"))
    return data && typeof data === "object" && !Array.isArray(data) ? data : {}
  } catch {
    return {}
  }
}

// The answer kept for this folder or the nearest folder above it.
export function rememberedPlace(folder, { file = placesFile() } = {}) {
  const places = readPlaces(file)
  for (let at = path.resolve(folder); ; at = path.dirname(at)) {
    if (places[at]) return places[at]
    if (path.dirname(at) === at) return null
  }
}

export function rememberPlace(folder, { company, project }, { file = placesFile() } = {}) {
  const places = readPlaces(file)
  places[path.resolve(folder)] = { company, project }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(temp, `${JSON.stringify(places, null, 2)}\n`, { mode: 0o600 })
  fs.renameSync(temp, file)
}
