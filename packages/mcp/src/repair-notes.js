// One adapter per attempt. The host supplies trusted scope and a stable run ID, never a
// prompt or tool arguments from the model. No server discovery or registration here.
const LIMIT = 3
const sensitive = /password|passwd|secret|token|bearer|authorization|cookie|(?:api|private|access)[ _-]?key|gh[pousr]_|github_pat_|\bsk-|AKIA|[a-z0-9]{32,}/i
const identifier = (s) => typeof s === "string" && /^[a-z0-9][a-z0-9_-]{0,63}$/i.test(s) && !sensitive.test(s)

// Only short plain prose crosses back. Evidence establishes a passing check, not
// authority to give instructions. Never forward MCP content, metadata or tool calls.
function safeText(text) {
  return typeof text === "string" && text.length <= 320 && /^[a-z0-9 ,.'()-]+$/i.test(text) &&
    text.trim() !== "" && !sensitive.test(text) && !/\w\.\w/.test(text)
}

export function createRepairNotes({ enabled, company, job, runId, callTool } = {}) {
  const active = enabled === true && typeof callTool === "function" && [company, job, runId].every(identifier)
  const inScope = (value) => value?.company === company && value.job === job && value.runId === runId
  let failedCheck
  let completed = false

  async function call(name, fields) {
    const controller = new AbortController()
    let timer
    try {
      // Bound the wait even for a transport that ignores cancellation.
      const deadline = new Promise((resolve) => {
        timer = setTimeout(() => {
          resolve(undefined)
          controller.abort()
        }, 1000)
      })
      const request = { name, arguments: { company, job, runId, ...fields } }
      const reply = await Promise.race([callTool(request, { signal: controller.signal }), deadline])
      if (reply && !reply.isError && inScope(reply.structuredContent)) return reply.structuredContent
    } catch {
      // Optional service: neither block the job nor surface transport diagnostics.
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    async onCheck(event) {
      if (!active || completed || failedCheck || !inScope(event) || event.status !== "failed") return []
      if (!["build", "test", "lint", "typecheck"].includes(event.check)) return []
      failedCheck = event.check
      const result = await call("repair_recall", { check: failedCheck, limit: LIMIT })
      if (completed || !Array.isArray(result?.notes) || result.notes.length > LIMIT) return []
      const notes = []
      for (const note of result.notes) {
        if (note?.company !== company || note.job !== job || note.verified !== true) continue
        const evidence = note.evidence
        if (evidence?.company !== company || evidence.job !== job || !identifier(evidence.runId)) continue
        if (evidence.check !== failedCheck || evidence.status !== "passed" || !safeText(note.text)) continue
        notes.push({ type: "untrusted_data", text: note.text })
      }
      return notes
    },

    async complete(event) {
      if (!active || completed || !inScope(event) || !["passed", "failed"].includes(event.status)) return false
      completed = true
      const result = await call("repair_result", {
        idempotencyKey: `repair:${company}:${job}:${runId}`,
        check: failedCheck ?? null,
        status: event.status,
      })
      return result?.accepted === true
    },
  }
}
