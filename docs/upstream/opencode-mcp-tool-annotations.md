# Expose MCP tool annotations to server plugins before execution

## Use case

[ghost](https://github.com/bromigos-org/ghost) runs on unmodified OpenCode. For
read-only jobs, ghost uses a user-reviewed list of tools per MCP server.
A plugin that could inspect the server's advertised tool metadata before
execution could use it as an additional input to that policy.
See [ghost#13](https://github.com/bromigos-org/ghost/issues/13).

## Request

Expose the optional MCP `annotations` object to server plugins at the point
where they can make a pre-execution policy decision. Associate the metadata
with the same server and tool identity OpenCode resolves for the call, so
two MCP servers can advertise tools with the same name without ambiguity.

Preserve the values advertised by the server, including explicit `false`,
and preserve omission. A plugin should be able to distinguish an omitted
`readOnlyHint` from an explicit `false`. MCP annotations are hints supplied
by the server. Plugins can apply their own trust policy, and OpenCode's
existing permission checks should still apply.
[MCP tools specification](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)

## How to verify

Use a local MCP server advertising tools with `readOnlyHint: true`,
`readOnlyHint: false`, and no annotations. Register a server plugin and
invoke each tool in OpenCode. The plugin should observe the corresponding
metadata before the server receives `tools/call`, with annotations absent
in the third case. Register a second server with a tool of the same name
and verify the plugin sees metadata for the server OpenCode actually calls.

## Version context

ghost pins OpenCode 2.4.5. Whether the current upstream plugin API already
exposes these annotations is unverified.
