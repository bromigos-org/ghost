// A review sized to its change (packages/review): when the Lead hands work to the Reviewer, ghost reads the
// change's diff, picks the depth (light, or heavy with the Risk Reviewer as well) and checks it for faked
// tests before any reviewer is asked.
//
// The change: the delegate brief's `branch` (the Builder's, as its answer names it) against the Lead's HEAD;
// without it, the newest branch a job of this session came back with (job.returned); without that, the
// folder's uncommitted change. A change ghost cannot read is reviewed heavy.
//
// A faked test rejects the change with rule test_faked cited and starts no reviewer. Asked again for the very
// same change, ghost starts the review and hands the reviewers its findings to judge: a person or the Lead
// who disagrees with the check is never stuck.

import { execFile } from "node:child_process"
import crypto from "node:crypto"
import { promisify } from "node:util"
import { depthNote, FAKED_TEST_RULE, rejectionText, sizeReview } from "../../../packages/review/src/index.js"

const run = promisify(execFile)
const git = async (cwd, args) => (await run("git", ["-C", cwd, ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })).stdout

export async function changeDiff(folder, branch) {
  if (!folder) throw new Error("the Lead's folder is not known")
  return branch ? git(folder, ["diff", "--no-color", "--no-ext-diff", `HEAD...${branch}`]) : git(folder, ["diff", "--no-color", "--no-ext-diff", "HEAD"])
}

export function createReviews({ log = null, options = {}, diffOf = changeDiff } = {}) {
  const returned = new Map() // caller session -> the newest branch a job came back with
  const rejected = new Set() // hashes of changes ghost already rejected once
  return {
    // The hub feeds it the session events: job.returned names a branch.
    seen(event) {
      if (event?.type === "job.returned" && event.data?.branch) returned.set(event.session, event.data.branch)
    },
    // -> { reject: text } or { note, jobs, sized }
    async size({ folder, branch, caller }) {
      const which = branch || returned.get(caller) || null
      let diff
      try {
        diff = await diffOf(folder, which)
      } catch (error) {
        const why = `ghost could not read the change (${String(error.stderr || error.message).trim().split("\n")[0]})`
        const sized = { depth: "heavy", why: [why], lines: null, files: null, risky: [], findings: [], verdict: "to_review", jobs: ["reviewer", "risk-reviewer"] }
        await log?.emit(caller, "review.sized", { ...sized, branch: which }).catch(() => {})
        return { note: depthNote(sized), jobs: sized.jobs, sized }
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
      const target = which ? `\nThe change: branch ${which} against the Lead's HEAD.` : "\nThe change: the Lead's folder's uncommitted change."
      return { note: `${depthNote(sized)}${target}${findings}`, jobs: sized.jobs, sized }
    },
  }
}
