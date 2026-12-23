// Records a Cursor agent transcript written by Cursor's own code, for cursor.test.js.
//
//   npm pack @cursor/sdk@1.7.0
//   node packages/transfer/test/cursor-sdk-record.mjs cursor-sdk-1.7.0.tgz            # rewrite the recording
//   node packages/transfer/test/cursor-sdk-record.mjs cursor-sdk-1.7.0.tgz --check    # exit 1 if it differs
//
// It runs the transcript writer that ships in Anysphere's own package: the functions of its TranscriptStore
// (dist/esm/858.js) that turn a chat's messages into the lines of agent-transcripts/<id>/<id>.jsonl, cut
// out of the tarball as they are and run unchanged in a fresh V8 context, composed the way its
// writeFromStateFull composes them for writeJsonl: messages that are not system or summary messages, one
// line per message, the turn_ended line, the metadata overview first, a line break at the end. Nothing of
// Cursor's code is kept in this repository: the tarball is read each time, and refused unless its sha256 is
// the one below. Only the output, cursor-sdk-recorded.jsonl, is committed. It needs no network and no
// Cursor account, but it does need the tarball, so the test suite reads the recording and does not run this.
import { createHash } from "node:crypto"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import vm from "node:vm"

export const SDK = { package: "@cursor/sdk", version: "1.7.0", file: "package/dist/esm/858.js", sha256: "b40a25c18372e3e4564797aa428b177285df61779ce28ee4938ce34aa6817bb6" }
export const RECORDING = new URL("./cursor-sdk-recorded.jsonl", import.meta.url)

// The chat handed to Cursor's writer, in the message shape its agent keeps (the AI SDK's: text, reasoning,
// image, tool-call and tool-result parts). It holds what the writer must drop or rewrite: a system message,
// a context-only first user message, Cursor's own context blocks, <think>, a tool result, a summary.
export const CHAT = {
  overview: "Fixing a flaky login test",
  turnEnded: { status: "success" },
  messages: [
    { role: "system", content: "Sample system text." },
    { role: "user", content: "<user_info>OS: linux. Shell: bash.</user_info>" },
    { role: "user", content: [{ type: "text", text: "<rules>Use two spaces.</rules>\nFix the flaky login test" }, { type: "image", image: "aGVsbG8=", mediaType: "image/png" }] },
    { role: "assistant", content: [{ type: "reasoning", text: "The test sleeps instead of waiting." }, { type: "text", text: "<think>scratch</think>Looking at the test." }, { type: "tool-call", toolCallId: "call_1", toolName: "run_terminal_cmd", args: { command: "npm test -- login" } }] },
    { role: "tool", content: [{ type: "tool-result", toolCallId: "call_1", toolName: "run_terminal_cmd", result: "1 failing" }] },
    { role: "assistant", content: "Earlier in this chat: a login test was looked at.", providerOptions: { cursor: { isSummary: true } } },
    { role: "assistant", content: [{ type: "text", text: "The login waited 100ms; it now waits for the page." }, { type: "tool-call", toolCallId: "call_2", toolName: "read_file", args: { path: "test/login.test.js" } }] },
    { role: "user", content: "Thanks" },
  ],
}

// A piece of the bundle from one marker up to (not including) another, refused when either is missing.
function cut(source, from, to) {
  const start = source.indexOf(from)
  if (start < 0) throw new Error(`not in Cursor's bundle: ${from}`)
  const end = source.indexOf(to, start + from.length)
  if (end < 0) throw new Error(`not in Cursor's bundle after ${from}: ${to}`)
  return source.slice(start, end)
}

export function writer(bundle) {
  const jsonl = bundle.indexOf("if(this.options.writeJsonl){")
  if (jsonl < 0) throw new Error("not in Cursor's bundle: the writeJsonl branch")
  const branch = bundle.slice(jsonl)
  const pieces = [
    cut(bundle, "function WL(e){", "BL.CARRIERS_BY_EXEC_ID_MAX"),
    cut(bundle, "const HL=[", ";"),
    cut(bundle, "function qL(e){", '["system_reminder","system-reminder"].map(WL)'),
    cut(bundle, "const GL=", ";function zL"),
    cut(bundle, "function dj(e){", "function gj("),
    cut(bundle, "function nj(e){", "async function ij("),
    cut(bundle, "function wj(e,t){", "class _j{"),
    `const lines=${cut(branch, "function(e){let t=e.filter(", "(d);let n=")};`,
    `const withOverview=${cut(branch, 'function(e,t){const r={type:"metadata"', "(n,t))")};`,
  ]
  const context = vm.createContext({ JSON, RegExp, Array, Object, String })
  vm.runInContext(`${pieces.join("\n")}\nthis.write=(chat)=>{const d=chat.messages.filter(oj);let n=[lines(d),...yj({turnEnded:chat.turnEnded}).jsonlLines].filter((e=>e.length>0)).join("\\n");if(n&&chat.overview)n=withOverview(n,chat.overview);return n?vj(n):""}`, context)
  return context.write
}

export function record(tarball) {
  const packed = fs.readFileSync(tarball)
  const sha = createHash("sha256").update(packed).digest("hex")
  if (sha !== SDK.sha256) throw new Error(`${tarball} is not ${SDK.package}@${SDK.version} (sha256 ${sha})`)
  // From the bytes just checked, never from a second read of the file.
  const bundle = execFileSync("tar", ["-xzOf", "-", SDK.file], { input: packed, maxBuffer: 64 * 1024 * 1024, encoding: "utf8" })
  return writer(bundle)(JSON.parse(JSON.stringify(CHAT)))
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [tarball, flag] = process.argv.slice(2)
  if (!tarball) throw new Error("name the tarball: npm pack @cursor/sdk@1.7.0")
  const written = record(tarball)
  if (flag === "--check") {
    const same = fs.readFileSync(RECORDING, "utf8") === written
    console.log(same ? "the recording is what Cursor's writer writes" : "the recording differs from what Cursor's writer writes")
    process.exit(same ? 0 : 1)
  }
  fs.writeFileSync(RECORDING, written)
  console.log(written)
}
