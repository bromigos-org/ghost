# Let server plugins respond to MCP form elicitation

## Use case

[ghost](https://github.com/bromigos-org/ghost) runs on unmodified OpenCode and
relays session questions to clients over a local control socket. Its pinned
OpenCode 2.4.5 already exposes `ctx.session.form.reply` for ordinary session
forms. We'd like a plugin to relay an MCP server's form elicitation to a
person using a remote client and return their answer to that MCP server.
See [ghost#12](https://github.com/bromigos-org/ghost/issues/12) and the
[control socket documentation](https://github.com/bromigos-org/ghost/blob/main/docs/control-socket.md).

## Request

For MCP form-mode `elicitation/create`, expose a pending request to server
plugins with an opaque request ID, the owning session and MCP server
identity, and the message and requested schema needed to render the form.
Extend the session form API if it can carry that information and all three
MCP response actions.

Provide a plugin method to complete the pending request with `accept` and
schema-valid content, `decline`, or `cancel`. Validate accepted content
before forwarding it, reject unknown or already completed requests, and
resolve each request once even if a TUI reply and a plugin reply arrive
together. Keep the normal local prompt available when a plugin does not
handle the request. This request covers form mode.
[MCP elicitation specification](https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation)

## How to verify

Use a local MCP tool that sends `elicitation/create` while its tool call is
pending. Have a server plugin observe the request and submit the person's
answer without using the OpenCode TUI. The originating server should
receive an `accept` response with matching content, and its tool call should
finish. In separate runs, verify that `decline` and `cancel` reach the
server as distinct actions, invalid accepted content is rejected, and a
second reply cannot complete the request again.

## Version context

The local ghost adapter exercises ordinary session forms. MCP form
elicitation through the current upstream plugin API is unverified.
