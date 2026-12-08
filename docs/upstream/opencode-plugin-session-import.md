# Expose session import to server plugins

## Use case

[ghost](https://github.com/bromigos-org/ghost) runs on unmodified OpenCode. It shows a person's Claude Code
and Codex sessions in OpenCode's own session list, with their history, so the TUI's `/sessions` lists
them and they can be continued there. OpenCode 2.4.5's import API
(`POST /api/experimental/session/import`, used by `opencode session import`) does exactly what is needed:
it adds a session with its messages and runs nothing.

A server plugin cannot call it. The plugin context has `session.create`, `prompt` and `synthetic`, but
`prompt` and `synthetic` add to the inbox and are delivered only when the session next runs. Under the TUI
the plugin cannot reach the TUI's private server over HTTP either. So ghost starts a second
`opencode serve` (127.0.0.1, its own password, no plugins, the same database) only to call the import
route, and stops it when idle.

## Request

Add `session.import` (and, for completeness, `session.export`) to the server plugin context, with the
same payload and result as the HTTP route: `{ info, messages, location }` in, the session out, 409 when a
session with that id exists. Nothing else changes: the route's validation and its "runs nothing"
behaviour stay as they are.

## How to verify

From a server plugin under the TUI, call `ctx.session.import` with a session id, a `location`, and one
user and one assistant message. `/sessions` lists it at once, opening it shows both messages, no model
call is made, and calling it again with the same id returns 409.

## Version context

ghost pins OpenCode 2.4.5. Whether a later release adds this is unverified.
