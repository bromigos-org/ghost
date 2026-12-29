# Tool labels

Every tool a ghost job can reach has three labels, in `packages/jobs/src/tools.js`:

| Label | Means |
|---|---|
| `readOnly` | It changes nothing outside the session: no file, no command with effects, no ticket, no other job. |
| `destructive` | It can change or remove something a person would have to put back: an edit, or a shell command. |
| `parallelSafe` | It may run at the same time as the job's other calls. |

| Tool (the permission action) | Read-only | Destructive | Parallel-safe |
|---|---|---|---|
| `read`, `glob`, `grep`, `list`, `webfetch`, `websearch` | yes | no | yes |
| `todowrite` (the session's own list), `question` (waits for a person) | yes | no | no |
| `edit` (OpenCode's write, edit, patch, multiedit, apply_patch) | no | yes | no |
| `shell` (any command) | no | yes | no |
| `shell` running a plain search (`rg`, `grep`, `git log`, `git diff`, `ls`, `cat`, ... alone, in a pipe or in a chain) | yes | no | yes |
| `shell` reading GitHub's records with `gh` (`gh run`, `workflow`, `pr`, `issue` or `release` with `list` or `view`; `gh pr checks`, `gh pr diff`) | yes | no | yes |
| `delegate` (hands work to another job), `continue_job` (more words to one that was handed out) | no | no | yes |
| `subagent` (the host's own; every job is denied it) | no | no | yes |
| `tasks` (the goal's shared task list: claims live with the session, and every change takes the list's lock) | yes | no | yes |
| `ticket` (files a ticket) | no | no | no |

## What the labels do

- **Registration.** `validateRegistry` refuses a tool without all three labels, a label that isn't `true` or
  `false`, and a tool that is both read-only and destructive. `npm test` holds the list to that.
- **Read-only jobs.** Each tool policy says whether it is read-only (`readOnly` in `POLICIES`). Today that is
  `readOnly`, `readOnlyWeb` and `readOnlyRecords` (the Analyst's: it may also read GitHub's runs, pull requests
  and issues with `gh`). A read-only policy may reach only read-only tools, and `validateRegistry`
  checks that. The OpenCode adapter denies every other tool to such a job, whatever its other rules allow.
  `readOnlyRun` writes no file but runs commands such as tests, so it is not a read-only job (the two reviewers and
  Security).
- **A shell that only searches.** Such a job's shell runs the commands listed in `packages/jobs/src/search.js`, alone,
  in a pipe or in a chain. A command that would write a file or start a program (`>`, `find -delete`, `rg --pre`,
  `git log --output`, a variable set on the way, ...) is refused with one sentence that names the plain way.
  `2>/dev/null` and `2>&1` stay. The same check decides the label above. It doesn't look at file names: `rg x *`
  runs as it is, so in a folder with a file named like an option, write `rg x -- *`.
- **Destructive calls are logged.** A `tool.started` event whose call is destructive carries
  `destructive: true` in the session's record ([control-socket.md](control-socket.md)). In ASK mode such calls
  also wait for an answer, as every edit and command already does.
- **Running calls together.** `batches(calls)` splits a job's calls, in the order the model made them, into
  groups that may run at once. A run of parallel-safe calls is one group, and every other call runs alone. A
  tool the list doesn't know runs alone. OpenCode schedules its own tool calls, so with OpenCode this is the
  rule an adapter or host follows when it runs them.

## MCP tools

A tool from an MCP server is named `<server>_<tool>` by OpenCode, and that is also its permission action.
The server's own annotations (`readOnlyHint`, `destructiveHint`) are hints, which the MCP spec says to
treat as untrusted unless you trust the server. So ghost labels every MCP tool the worst way: not
read-only, destructive, not parallel-safe. The exceptions are the tools you list as read-only for that
server in ghost.json (`readOnlyTools`).

- `ghost mcp trust <server>` reads the server's tool list once. It shows what its annotations say and
  keeps the tools marked `readOnlyHint: true` and not `destructiveHint: true`.
- `--read-only a,b` names the tools yourself.
- `--none` clears the list.

A read-only job is never offered an MCP tool outside that list:

- For servers in ghost.json, the job's rules deny `<server>_*` except the listed tools, so the model
  does not see the others.
- For any other server, a project's own `opencode.json` included, ghost's permission hook denies the
  call when it is made. OpenCode drops annotations before a plugin can see them, which is why the list
  is yours rather than read live.

Writing jobs keep every MCP tool, asked for as usual.

A `permissions` list in a project's `opencode.json` is appended to every agent's rules after ghost's, so it
can widen them (an allow-all there undoes the hiding). The call-time check does not depend on the rules,
so a read-only job still cannot run an unlisted MCP tool.

To add a tool, add it to `TOOLS` with all three labels. A tool that is not read-only is then denied to
read-only jobs without further change.
