# MCP servers

Your jobs can use tools from MCP servers. ghost keeps the servers in `~/.config/ghost-shift/ghost.json` and
passes them to the OpenCode settings it starts with, so every session in every folder has them. OpenCode's
own MCP client connects them. A project's own `opencode.json` can add more servers for that folder.
The other way round, `ghost mcp serve` makes ghost a server for Claude Code and Codex: [messages.md](messages.md).

```sh
# A remote server. If it asks you to sign in, `ghost mcp auth docs` opens the sign-in page.
ghost mcp add docs --url https://mcp.example.com/mcp

# A remote server that takes a key: write the key as {env:NAME}, and set NAME in your environment (not one of
# ghost's own names, GHOST_..._KEY: those never reach OpenCode).
ghost mcp add search --url https://search.example.com/mcp --header "Authorization=Bearer {env:SEARCH_TOKEN}"

# A local server: the command after --, with its own flags.
ghost mcp add fs --env "ROOT=." -- npx -y @modelcontextprotocol/server-filesystem .

ghost mcp list
ghost mcp remove fs
ghost mcp auth docs      # sign in (OAuth), when the server asks for it
ghost mcp logout docs    # forget that sign-in
```

`ghost mcp add` options:

| Option | For | Means |
|---|---|---|
| `--url <url>` | remote | The server's address (Streamable HTTP). |
| `--header Name=Value` | remote | Sent with every request. Repeat for more. |
| `--scope "<scopes>"` | remote | The OAuth scopes to ask for. |
| `--client-id <id>` | remote | A client id registered with the server's sign-in service, when it has no CIMD or registration. |
| `--oauth-metadata <url>` | remote | Where the sign-in service's metadata lives, when the server does not publish it. |
| `--no-oauth` | remote | Never offer a sign-in (a server that takes a key in a header). |
| `--env NAME=Value` | local | An environment variable for the command. Repeat for more. |
| `--cwd <folder>` | local | The folder the command runs in. |
| `--protocol auto\|legacy\|2026-07-28` | both | Protocol negotiation. `auto` (the default) tries 2026-07-28, then the older handshake. |

ghost.json keeps each server in OpenCode's own shape, so you can copy an entry from an OpenCode settings file:

```json
{
  "mcp": {
    "servers": {
      "docs": { "type": "remote", "url": "https://mcp.example.com/mcp" },
      "fs": { "type": "local", "command": ["npx", "-y", "@modelcontextprotocol/server-filesystem", "."] }
    }
  }
}
```

An Agent Plugin's servers come in with it: `ghost install <folder>` adds the servers of its `mcp.json` here, each
marked `"plugin": "<name>"`, ghost's own key that OpenCode never sees ([context.md](context.md#install-an-agent-plugin)).

## Read-only jobs and MCP tools

Read-only jobs, such as the Scout and the reviewers, never call an MCP tool unless you have said it is
read-only. A server's own `readOnlyHint` and `destructiveHint` annotations are only its word, so ghost
asks you once:

```sh
ghost mcp trust docs                       # reads docs' tools; keeps the ones annotated read-only
ghost mcp trust docs --read-only search,get_page   # or name them yourself
ghost mcp trust docs --none                # read-only jobs call none of docs' tools
```

The list is kept as `readOnlyTools` on the server in ghost.json. It applies to servers a project's own
`opencode.json` adds as well: a read-only job's call to any unlisted MCP tool is refused with the reason.
A server that needs an OAuth sign-in can't be read by `ghost mcp trust`, so name its tools with
`--read-only`. Writing jobs, such as the Builder, keep every tool and ask before each call as usual.
How the labels work: [tools.md](tools.md).

## Secrets

ghost.json is readable by anyone who can read your home folder. A key belongs in your environment, not in
ghost.json: write it as `{env:NAME}` in a header or variable, and OpenCode fills it in when it starts.
`ghost mcp add` warns when an `Authorization`, cookie, token, secret, key or password value is written in
plain, and when a remote server on another machine is plain `http`.

## Signing in to a remote server

The sign-in is OpenCode's, following the MCP authorization spec (2026-07-28):

- It finds the server's sign-in service from its protected resource metadata (RFC 9728), or OAuth or
  OpenID Connect discovery.
- It names the server as the `resource` (RFC 8707).
- It identifies itself with a Client ID Metadata Document, so most servers need no registration.
  `--client-id` covers the ones that do.
- It uses PKCE.
- It checks the `iss` the sign-in service sends back (RFC 9207) before it redeems the code.
- It keeps the credential per issuer. When discovery names another sign-in service, OpenCode does not send
  the old token there; you sign in again.

The credentials live in ghost's own OpenCode database (`~/.local/share/ghost-shift/ghost.db`), not in ghost.json.
OpenCode's client document names the client as OpenCode, so a server's consent screen says OpenCode.

## What reaches you while a server works

| MCP feature | With ghost today |
|---|---|
| Tools | Yes. Each tool asks before it runs, like any other tool, unless the job's rules allow it. |
| Protocol 2026-07-28 | Yes, negotiated automatically (`protocol: auto`). Older servers use the initialize handshake. |
| OAuth sign-in | Yes, `ghost mcp auth <name>`, as above. |
| Elicitation (a server asks you something) | OpenCode shows it on its own screen. |
| Tasks (long-running calls) | No. OpenCode 2.4 does not offer the Tasks extension, so servers run such calls to the end inside the call. |
