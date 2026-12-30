// A brief that asks for a file, and a job that can't write one. Host-neutral.

import { actionsFor, getJob, JOBS, policyOf } from "../../jobs/src/index.js"

// A path as a brief names it: with a slash in it, or a file's name with its ending. An address is none.
const PATH = String.raw`[\`"']?((?:~|\.{1,2})?/?[\w@.-]+(?:/[\w@.-]+)+/?|/[\w@.-]+|[\w-]+(?:\.[\w-]+)*\.(?:md|mdx|txt|json|jsonl|csv|tsv|html|ya?ml|toml|log|diff|patch|sql|py|js|ts|sh|svg|png|pdf))(?![\w/:])`
// An order to write, at the start of a sentence or after "and", "then", ...: not "find what writes to src/log.js".
const ORDER = new RegExp(String.raw`(?:^|[.;:,!?\n]\s*|\b(?:and|then|also|please|to)\s+)(?:[-*]\s*)?(?:write|save|put|store|export)\s+(?!nothing\b|no\b|down\b)(?:[^.;\n]{0,100}?\b(?:to|in|into|as|at|under)\s+(?:the (?:file|folder)\s+)?)?${PATH}`, "i")
// What the deliverable is: "a report saved to notes/x.md", "the file notes/x.md".
const RESULT = new RegExp(String.raw`(?:\b(?:written|saved|stored|exported)\s+(?:to|in|into|as|at|under)\s+(?:the (?:file|folder)\s+)?|^\s*(?:a|an|the|one)?\s*(?:new\s+)?(?:[\w-]+\s+)?(?:file|report|document|page)\s+(?:at|in|under|named|called)?\s*)${PATH}`, "i")
const INLINE = /\binline\b|\bin (?:your|its|the) (?:answer|reply)\b/i

// The file a brief asks for, or null: none, or it wants the content in the answer.
export function fileIn(brief = {}) {
  const said = [brief.goal, brief.deliverable, brief.stopWhen].map((text) => String(text ?? ""))
  if (said.some((text) => INLINE.test(text))) return null
  for (const text of said) {
    const found = ORDER.exec(text)
    if (found) return found[1].replace(/\.$/, "")
  }
  return RESULT.exec(said[1])?.[1].replace(/\.$/, "") ?? null
}

// Whether a job can write a file at all: with the edit tools, or by a command. jobs: ghost.json's "jobs".
export function writesFiles(job, jobs = {}) {
  const { files, shell } = policyOf(job, jobs)
  return files !== "none" || shell === "run" || shell === "full"
}

// Who has a tool (an action of packages/jobs tools.js), in a few words; the Lead's own when no other job has it.
export function whoHas(action, jobs = {}) {
  if (action === "edit") return "the Writer (documents) and the Builder (any file)"
  const names = JOBS.filter((entry) => !entry.primary && actionsFor(policyOf(entry.id, jobs)).includes(action)).map((entry) => `the ${entry.name}`)
  return names.length ? names.slice(0, 2).join(" and ") : `the ${getJob("lead").name}`
}

// An answer that says a file was not written: in its own name ("I could not write the file"), or, when it had tried to write
// one (`tried`), in any words. Without that, "the file is not saved" may be what it found out about the code.
const NOT = String.raw`(?:could ?n[o'’]t|could not|cannot|can ?n[o'’]t|was(?:n['’]t| not) able to|(?:was |am )?unable to|failed to|did(?:n['’]t| not))`
const FILE = String.raw`(?:\bfile|\breport|\bdocument|\bit\b|${PATH})`
const OWN = new RegExp(String.raw`(?:\b(?:I|we)\s+(?:\w+\s+)?|(?:^|[.!\n]\s*))${NOT}\s+(?:\w+\s+)?(?:write|save|create|store)\b[^.\n]{0,80}${FILE}`, "i")
const ANY = [
  new RegExp(String.raw`${FILE}[^.\n]{0,60}\b(?:was|were|is|has|could|can)(?:n['’]t| ?not)\s+(?:be(?:en)?\s+)?(?:written|saved|created|stored)\b`, "i"),
  /\bno file (?:was|is|has been) (?:written|saved|created)\b/i,
  /\b(?:write|writing|saving)\b[^.\n]{0,60}\b(?:failed|was (?:denied|refused|blocked))\b/i,
]
export const saysUnwritten = (text, { tried = false } = {}) => OWN.test(String(text ?? "")) || (tried && ANY.some((pattern) => pattern.test(String(text ?? ""))))
