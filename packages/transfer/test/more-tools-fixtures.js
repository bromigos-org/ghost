// Copilot CLI sessions where Copilot CLI keeps them, made up for the tests, in its own shape. Where the
// shape comes from (read 2026-12-19 from the published npm packages' type definitions and
// source, never run):
//   Copilot CLI  @github/copilot-sdk 1.0.34, dist/generated/session-events.d.ts: every event is
//                { id, parentId, timestamp, type, data, agentId? }; session.start's data { sessionId, version,
//                producer, copilotVersion, startTime, selectedModel?, context: { cwd, gitRoot?, branch? } };
//                user.message { content, transformedContent? }; assistant.message { messageId, content,
//                toolRequests?: [{ toolCallId, name, arguments }], reasoningText?, parentToolCallId? };
//                tool.execution_start { toolCallId, toolName, arguments }; tool.execution_complete
//                { toolCallId, success, result?: { content }, error?: { message } }. Its README: sessions
//                live in ~/.copilot/session-state/{sessionId}/ (COPILOT_HOME moves ~/.copilot).
//                dist/generated/rpc.d.ts names the session's event log events.jsonl. Checked again on
//                2026-12-19 against the package fetched from npm (npm pack @github/copilot-sdk@1.0.34).
//                copilot-sdk-session-events.json records those types' fields (required or optional), and
//                more-tools.test.js holds every event made here to them: nothing missing, nothing extra.
import fs from "node:fs"
import path from "node:path"
import { GH_TOKEN, jsonl, OPENAI_KEY } from "./fixtures.js"

export const COPILOT_ID = "3c1d0000-0000-4000-8000-000000000001"

// A Copilot CLI session: a person's message, an answer with a shell call and its result, a subagent's events
// (agentId) and a failed tool call.
export function copilotSession(copilotHome, { id = COPILOT_ID, cwd = "/work/api", first = "Fix the flaky login test", at = "2026-12-06T18:00:00.000Z" } = {}) {
  let n = 0
  const event = (type, data, extra = {}) => ({ id: `ev-${++n}`, parentId: n > 1 ? `ev-${n - 1}` : null, timestamp: at, type, data, ...extra })
  const file = jsonl(path.join(copilotHome, "session-state", id, "events.jsonl"), [
    event("session.start", { sessionId: id, version: 1, producer: "copilot-agent", copilotVersion: "1.0.129", startTime: at, selectedModel: "claude-sonnet-5-5", context: { cwd, gitRoot: cwd, branch: "main" } }),
    event("user.message", { content: first, transformedContent: `<current_datetime>${at}</current_datetime>\n${first}` }),
    event("assistant.message", { messageId: "m1", content: "Running the test to see it fail.", reasoningText: "HIDDEN-REASONING", toolRequests: [{ toolCallId: "call_1", name: "bash", arguments: { command: `GITHUB_TOKEN=${GH_TOKEN} npm test` } }] }),
    event("tool.execution_start", { toolCallId: "call_1", toolName: "bash", arguments: { command: `GITHUB_TOKEN=${GH_TOKEN} npm test` } }),
    event("assistant.message", { messageId: "s1", content: "SUBAGENT words", parentToolCallId: "call_9" }, { agentId: "agent-1" }),
    event("tool.execution_complete", { toolCallId: "call_1", success: true, result: { content: "1 failing: login waits 100ms" } }),
    event("session.model_change", { newModel: "gpt-6.2-sol", previousModel: "claude-sonnet-5-5" }),
    event("assistant.message", { messageId: "m2", content: "", toolRequests: [{ toolCallId: "call_2", name: "edit", arguments: { path: "test/login.test.js" } }] }),
    event("tool.execution_complete", { toolCallId: "call_2", success: false, error: { message: "file changed on disk" } }),
    event("assistant.message", { messageId: "m3", content: `Fixed: the test now waits for the page. Your key ${OPENAI_KEY} was not needed.`, model: "gpt-6.2-sol" }),
  ])
  // What discovery must never open: its settings and sign-ins.
  fs.writeFileSync(path.join(copilotHome, "config.json"), '{"logged_in_users":["NEVER-READ"]}')
  return file
}
