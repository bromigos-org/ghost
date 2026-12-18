# MCP tool annotations and elicitation for server plugins

Two issue drafts for OpenCode, ready to post. Nothing here has been posted: posting is a person's call.
Each draft stands alone, so it can be filed as its own issue. Both describe what ghost saw against the
OpenCode version it pins, 2.4.5 ([contract/hosts.json](../../contract/hosts.json)). Their claims about
OpenCode were checked against its published 2.4.5 packages: see "Where the claims come from" at the end
(not part of either draft). Whether a later release already does what they ask is unverified.

---

## Draft 1: Pass MCP tool annotations to server plugins

### Use case

[ghost](https://github.com/bromigos-org/ghost) runs on unmodified OpenCode. Some of its agents are
read-only (a scout, reviewers), and they must never call an MCP tool that writes or deletes. The MCP spec
gives each tool `annotations` (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`), and
says to treat them as untrusted unless the client trusts the server. So a plugin that wants to decide
"read-only agent, read-only tool?" needs the annotations, and then decides itself whether to trust them.

A server plugin cannot see them. The plugin context's tool list (`ctx.tool.list()`) gives an MCP tool's
name and its server (`options.namespace`), and the permission `evaluate` hook gives the action
(`<server>_<tool>`), but neither carries the annotations the server sent. So ghost
([ghost#13](https://github.com/bromigos-org/ghost/pull/13)) has to:

- connect to each MCP server a second time, outside OpenCode (`ghost mcp trust <server>`), only to read
  `tools/list` and its annotations;
- keep the result as a list in its own config, which goes stale when the server changes its tools;
- deny a read-only agent's call to any tool of a server that is not in that list (a project's own
  `opencode.json` servers included), because it cannot read their annotations at all. A server that
  needs an OAuth sign-in can't be read by the second connection, so the person has to name its tools by
  hand.

### Request

Expose each MCP tool's `annotations` to server plugins, exactly as the server sent them in `tools/list`
(no defaults filled in, no merging):

- on the entries of `ctx.tool.list()` for MCP tools, e.g. `{ name, options: { namespace, annotations } }`;
- on the permission `evaluate` event for a call to an MCP tool, so a hook can decide from the call
  alone.

A tool whose server sent no annotations has none (`undefined`), so a plugin can apply the spec's
defaults itself (not read-only, destructive). Nothing else changes: OpenCode keeps its own use of
annotations as it is today (Code Mode marks a tool idempotent when it sends `readOnlyHint` or
`idempotentHint`), it adds no new trust or permission policy, and trusting them stays the plugin's
decision.

### How to verify

Run a stdio MCP server with two tools, `search` with `annotations: { readOnlyHint: true }` and `wipe`
with `annotations: { destructiveHint: true }`. From a server plugin:

1. `ctx.tool.list()` returns both, with those annotations on each.
2. In a permission `evaluate` hook, a call to `<server>_wipe` carries `{ destructiveHint: true }`.
3. A third tool with no annotations shows none.

(ghost's own contract rig uses such a server: [contract/fake-mcp.mjs](https://github.com/bromigos-org/ghost/blob/a5b353362cb28c8ca0f7febcb995b15fbb8d3076/contract/fake-mcp.mjs).)

### What it would let ghost drop

`ghost mcp trust`'s second connection and the stale-list problem: the call-time check in
[adapters/opencode/lib/permissions.js](https://github.com/bromigos-org/ghost/blob/a5b353362cb28c8ca0f7febcb995b15fbb8d3076/adapters/opencode/lib/permissions.js) (`readOnlyGuard`)
could read the annotations of the tool being called, for any server, including ones that need a sign-in,
and still let the person decide which servers to trust.

---

## Draft 2: Let a server plugin see and answer an MCP elicitation

### Use case

[ghost](https://github.com/bromigos-org/ghost) lets a person follow and answer a running OpenCode session
from elsewhere (another terminal, a phone) through a server plugin. Permission requests and an agent's
own questions work: an agent's question arrives as a form (`form.created`, `metadata.kind: "question"`)
of its session, and the plugin answers it with `ctx.session.form.reply` / `ctx.session.form.cancel`.

An MCP server's question (MCP elicitation, form mode or URL mode) does not. In 2.4.5 it arrives as a form
with `sessionID: "global"` and `metadata: { kind: "mcp-elicitation", server, message }`; a URL-mode
request has one field of `type: "external"` with the `url`. Two things are missing:

1. **Which session asked.** The form belongs to no session, though the request comes while a tool call
   of that server is running in a session. ghost
   ([ghost#12](https://github.com/bromigos-org/ghost/pull/12)) guesses: it sends the question to the
   sessions with a call to a `<server>_*` tool running, and when none is, to every working session. Two
   sessions calling the same server both see it.
2. **Answering it.** A form's only results are answered and cancelled, and OpenCode sends the server
   `accept` for an answered form and `cancel` for anything else, so nobody can send the spec's
   `decline`. Whether a plugin may answer a "global" form at all is not documented: the reply route
   checks the form's owner against the session in its path, so `ctx.session.form.reply` with
   `sessionID: "global"` may work, as the TUI's own reply does, but nothing promises it. So ghost
   tells the remote person the question is answered "at the machine", on OpenCode's own screen.
   Someone following the session from elsewhere sees that a server is waiting, but cannot let it go on.

### Request

- When OpenCode can tell which tool call an elicitation belongs to (it arrives while that server's
  `tools/call` is running, and the server relates the request to that call, as the MCP SDKs let it), put that call's session on
  the form (`sessionID`) and the call's id in `metadata` (e.g. `metadata.callID`). Keep `"global"` only
  for a request that belongs to no call.
- Let a server plugin answer an `mcp-elicitation` form with the three results the MCP spec defines:
  accept (with the form's content, checked against the schema the server requested), decline and
  cancel. Through `ctx.session.form.reply` / `ctx.session.form.cancel` with the form's own session (or
  `"global"`, documented as supported) would be enough; a separate decline would map to the spec's
  `decline` result.
- For URL mode, accepting means the person has opened the page; the plugin never fetches it. Nothing else
  changes: the TUI keeps showing the form, and whichever side answers first settles it
  (`form.replied` / `form.cancelled` as today).

### How to verify

With an MCP server whose tool asks a form-mode question during `tools/call`:

1. Start a session that calls the tool. `form.created` carries that session's id, not `"global"`, and
   the call's id.
2. From a server plugin, `ctx.session.form.reply` with valid content: the server gets `accept` with that
   content, the tool call finishes, and the TUI's form closes.
3. Repeat and cancel from the plugin: the server gets `cancel`. A reply that does not match the requested
   schema is refused.
4. Repeat and decline from the plugin: the server gets `decline`, not `cancel`, and the tool call
   finishes with whatever the server returns for a declined request.
5. Start two sessions that each call the tool of the same server at once. Each `form.created` carries its
   own session's id and call id; answering one session's form settles only that form, and the other
   session's form stays open until it is answered.
6. With a URL-mode question, replying from the plugin sends `accept` and nothing fetches the URL.

### What it would let ghost drop

The guess in [adapters/opencode/lib/translate.js](https://github.com/bromigos-org/ghost/blob/a5b353362cb28c8ca0f7febcb995b15fbb8d3076/adapters/opencode/lib/translate.js) (`askedBy`)
and the `answer_at: "machine"` limit in
[adapters/opencode/lib/engine.js](https://github.com/bromigos-org/ghost/blob/a5b353362cb28c8ca0f7febcb995b15fbb8d3076/adapters/opencode/lib/engine.js) (`machineOnly`): MCP questions
would reach only the session that asked and could be answered over the control socket like any other
question ([docs/control-socket.md](https://github.com/bromigos-org/ghost/blob/a5b353362cb28c8ca0f7febcb995b15fbb8d3076/docs/control-socket.md), "Questions").

---

## Where the claims come from (not part of either draft)

Read on 2026-12-18 from OpenCode's published npm packages at the pinned version, 2.4.5:
`@opencode/plugin`, `@opencode/schema`, `@opencode/client` and the Linux build `@opencode/cli-linux-x64`
(fetched with `npm pack <name>@2.4.5`). Nothing was run: the type files were read, and the CLI's
bundled JavaScript was searched as text. Paths are inside each package.

Draft 1, annotations:

- `@opencode/schema` `dist/tool.d.ts:65-81`: a tool's `Options` hold `namespace`, `permission` and
  `codemode`, and no annotations. `@opencode/plugin` `dist/promise/tool.d.ts:22-25`: `ctx.tool.list()`
  returns that `Info` with an `id`.
- `@opencode/plugin` `dist/promise/permission.d.ts:7-16`: the `evaluate` event is `sessionID`, `agent`,
  `action`, `resources`, `metadata`, `source`, `effect`, `message`.
- The CLI bundle's `@opencode/McpTool` service adds each MCP tool as
  `{ name, options: { namespace, codemode }, ... }`. It reads `annotations.readOnlyHint` and
  `idempotentHint` only to mark the tool `idempotent` for Code Mode, and asks permission with
  `metadata: { input }`. So the annotations reach OpenCode but not a plugin.

Draft 2, elicitation:

- `@opencode/schema` `dist/form.js:93-98`: a form's `sessionID` is a plain string only because "MCP
  elicitation temporarily needs the `"global"` sentinel owner, which is not a real session".
- `@opencode/schema` `dist/form.js:110-116`: a form's state is `pending`, `answered` or `cancelled`.
  There is no declined state.
- The CLI bundle's elicitation handler asks with `sessionID: "global"` and
  `metadata: { kind: "mcp-elicitation", server, message }` (URL mode adds `elicitationID` and one
  `external` field with the `url`). It returns `accept` (with the answer as `content`) when the form
  was answered, and `cancel` otherwise.
- `@opencode/client` `dist/promise/generated/types.d.ts:5086-5098`: `session.form.reply` takes
  `{ sessionID, formID, answer }` and `session.form.cancel` takes `{ sessionID, formID, message? }`.
  The CLI bundle's reply route looks the form up by `formID` and answers "not found" when the form's
  owner is not the `sessionID` in the path. The TUI replies to a "global" form through the same route.

Not checked: a plugin's reply to a "global" form against a running OpenCode. Ghost has not relied on
it (adapters/opencode/lib/engine.js:42). Also not checked: anything after 2.4.5.
