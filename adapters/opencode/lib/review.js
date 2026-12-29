// A review sized to its change (packages/review): when the Lead hands work to the Reviewer, ghost reads the
// change's diff, picks the depth (light, or heavy with the Risk Reviewer as well) and checks it for faked
// tests before any reviewer is asked.
//
// The change: the delegate brief's `branch` (the Builder's, as its answer names it) against the Lead's HEAD;
// one that started from a newer commit than that HEAD (lib/worktree.js) is read against its start;
// without it, the newest branch a job of this session came back with (job.returned); without that, the
// folder's uncommitted change. A change ghost cannot read is reviewed heavy.
//
// A faked test rejects the change with rule test_faked cited and starts no reviewer. Asked again for the very
// same change, ghost starts the review and hands the reviewers its findings to judge: a person or the Lead
// who disagrees with the check is never stuck.

import { execFile } from "node:child_process"
import crypto from "node:crypto"
import { promisify } from "node:util"
import { companyNamed, policyOf } from "../../../packages/jobs/src/index.js"
import { depthNote, FAKED_TEST_RULE, rejectionText, sizeReview } from "../../../packages/review/src/index.js"

const run = promisify(execFile)
const git = async (cwd, args) => (await run("git", ["-C", cwd, ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })).stdout

// The commit a job's branch started from, by git's own record of the branch, when the Lead's HEAD does not have it: against
// HEAD, everything that was new in the repository would count as the job's change. Else null.
export async function startOf(folder, branch) {
  if (!folder || !/^ghost\//.test(branch ?? "")) return null
  try {
    const [start, how] = (await git(folder, ["log", "--walk-reflogs", "--format=%H%x09%gs", `refs/heads/${branch}`, "--"])).trim().split("\n").at(-1).split("\t")
    if (!how?.startsWith("branch: Created from")) return null
    return await git(folder, ["merge-base", "--is-ancestor", start, "HEAD"]).then(() => null, (error) => (error.code === 1 ? start : null))
  } catch {
    return null
  }
}

export async function changeDiff(folder, branch, start = null) {
  if (!folder) throw new Error("the Lead's folder is not known")
  return branch ? git(folder, ["diff", "--no-color", "--no-ext-diff", `${start ?? "HEAD"}...${branch}`]) : git(folder, ["diff", "--no-color", "--no-ext-diff", "HEAD"])
}

// The commit a review compares a branch with, or null outside a repository.
const baseOf = (folder, start) => (start ? Promise.resolve(start) : git(folder, ["rev-parse", "HEAD"]).then((at) => at.trim())).catch(() => null)

// The model that wrote the change, from the record of the session's jobs: the one the job of that branch (or the last one
// that wrote here, for a change not committed) ran on last. Another's branch: a model its newest commits name as co-author.
async function writerOf({ events, folder, caller, branch, base }) {
  const job = events(caller).findLast((event) => event.type === "job.delegated" && (branch ? event.data.branch === branch : !event.data.branch && policyOf(event.data.job).files === "worktree"))
  if (job) return events(job.data.child).findLast((event) => event.type === "model.switched" && event.data.to)?.data.to ?? job.data.model ?? null
  if (!branch || !base) return null
  const said = await git(folder, ["log", "-20", "--format=%(trailers:key=Co-Authored-By,valueonly)", `${base}..${branch}`, "--"]).catch(() => "")
  return said.split("\n").map((line) => line.replace(/<.*/, "").trim()).find((name) => companyNamed(name)) ?? null
}

// events(session) -> its record.
export function createReviews({ log = null, options = {}, diffOf = changeDiff, events = () => [] } = {}) {
  const returned = new Map() // caller session -> the newest branch a job came back with
  const rejected = new Set() // hashes of changes ghost already rejected once
  return {
    // The hub feeds it the session events: job.returned names a branch.
    seen(event) {
      if (event?.type === "job.returned" && event.data?.branch) returned.set(event.session, event.data.branch)
    },
    // -> { reject: text } or { note, jobs, sized, branch, writer }: `writer`, the model that wrote it, or null when nothing says
    async size({ folder, branch, caller }) {
      const which = branch || returned.get(caller) || null
      const start = await startOf(folder, which)
      const base = which ? await baseOf(folder, start) : null
      const writer = await writerOf({ events, folder, caller, branch: which, base })
      let diff
      try {
        diff = await diffOf(folder, which, start)
      } catch (error) {
        const why = `ghost could not read the change (${String(error.stderr || error.message).trim().split("\n")[0]})`
        const sized = { depth: "heavy", why: [why], lines: null, files: null, risky: [], findings: [], verdict: "to_review", jobs: ["reviewer", "risk-reviewer"] }
        await log?.emit(caller, "review.sized", { ...sized, branch: which }).catch(() => {})
        return { note: depthNote(sized), jobs: sized.jobs, sized, branch: which, writer }
      }
      const sized = sizeReview(diff, options)
      const hash = crypto.createHash("sha256").update(diff).digest("hex")
      const again = sized.findings.length > 0 && rejected.has(hash)
      await log?.emit(caller, "review.sized", { depth: sized.depth, why: sized.why, lines: sized.lines, files: sized.files, risky: sized.risky, findings: sized.findings, verdict: again ? "to_review" : sized.verdict, branch: which }).catch(() => {})
      if (sized.findings.length && !again) {
        rejected.add(hash)
        return { reject: `${rejectionText(sized.findings)}\nIf you are sure the check is wrong, ask for the same review again: the reviewers then judge these findings.`, sized }
      }
      const findings = sized.findings.length
        ? `\nghost's own check found these under rule ${FAKED_TEST_RULE.id}, and the Lead asked for the review anyway. Confirm or dismiss each one, citing the test:\n${sized.findings.map((finding) => `- ${finding.path}:${finding.line} (${finding.kind}): ${finding.why}`).join("\n")}`
        : ""
      const target = which ? `\nThe change: branch ${which} against ${start ? `${start.slice(0, 12)}, the commit it started from, which is newer than the Lead's HEAD` : "the Lead's HEAD"}${base ? `: git diff ${base.slice(0, 12)}...${which}` : "."}` : "\nThe change: the Lead's folder's uncommitted change."
      return { note: `${depthNote(sized)}${target}${findings}`, jobs: sized.jobs, sized, branch: which, writer }
    },
  }
}
