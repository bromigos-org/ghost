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
| `shell` running a plain search (`rg`, `grep`, `git log`, `git diff`, `ls`, `cat`, ... with no pipe, redirect or chain) | yes | no | yes |
| `delegate` (hands work to another job) | no | no | yes |
| `subagent` (the host's own; every job is denied it) | no | no | yes |
| `ticket` (files a ticket) | no | no | no |

## What the labels do

- **Registration.** `validateRegistry` refuses a tool without all three labels, a label that isn't `true` or
  `false`, and a tool that is both read-only and destructive. `npm test` holds the list to that.
- **Read-only jobs.** Each tool policy says whether it is read-only (`readOnly` in `POLICIES`). Today that is
  `readOnly` and `readOnlyWeb`. A read-only policy may reach only read-only tools, and `validateRegistry`
  checks that. The OpenCode adapter denies every other tool to such a job, whatever its other rules allow.
  `readOnlyRun` writes no file but runs commands such as tests, so it is not a read-only job.
- **Destructive calls are logged.** A `tool.started` event whose call is destructive carries
  `destructive: true` in the session's record ([control-socket.md](control-socket.md)). In ASK mode such calls
  also wait for an answer, as every edit and command already does.
- **Running calls together.** `batches(calls)` splits a job's calls, in the order the model made them, into
  groups that may run at once. A run of parallel-safe calls is one group, and every other call runs alone. A
  tool the list doesn't know runs alone. OpenCode schedules its own tool calls, so with OpenCode this is the
  rule an adapter or host follows when it runs them.

To add a tool, add it to `TOOLS` with all three labels. A tool that is not read-only is then denied to
read-only jobs without further change.
