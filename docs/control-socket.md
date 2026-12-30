# ghost's control socket and session events (v1)

The local API another program on the same machine uses to see and drive ghost sessions: list them, read
and follow their events, start one, steer it, and answer its permission requests and questions. Desktop and phone apps build on it, and later
the `ghost` TUI's own panels and an ACP server. It needs no account and no network.

Code: [`packages/control`](../packages/control) (protocol, socket, permission model; no OpenCode imports),
[`packages/session`](../packages/session) (event stream, redaction, ATIF export), and
[`adapters/opencode/lib`](../adapters/opencode/lib) (OpenCode events in, OpenCode acts out).

## The socket

- `$XDG_RUNTIME_DIR/ghost-shift/control.sock`. The folder is created 0700 and the socket 0600, and both
  are checked to belong to the user, so only that user can connect. Node has no `SO_PEERCRED`, so ghost
  relies on the file owner and mode rather than reading the peer's uid. A client can make the same check
  from its side: the owner uid of the socket and of its folder.
- Newline-delimited JSON. Request `{"id": 1, "method": "...", "params": {...}}`; response
  `{"id": 1, "ok": true, "result": {...}}` or `{"id": 1, "ok": false, "error": {"code": "...", "message": "..."}}`.
  Error codes: `bad_request`, `not_found`, `not_pending` (already answered or never asked), `not_offered`
  (an option ghost did not offer), `unavailable`, `failed`.
- Several ghost processes can run (a TUI per folder). Each also listens on
  `$XDG_RUNTIME_DIR/ghost-shift/engines/<pid>.sock`. The first holds `control.sock`, answers list and event
  requests for every session from the durable log, and hands acts on another process's session to that
  process. When it exits, the next one takes `control.sock` over within about three seconds.
- Try it: `ghost ctl hello`, `ghost ctl sessions.list`,
  `ghost ctl events.follow '{"session":"ses_...","after":0}'`.

## A host with no screen: `ghost serve`

A program that starts and steers sessions by itself (a machine agent, a login service, a script) needs a ghost
that keeps running without a terminal. `ghost serve` is that: OpenCode's own server with ghost's jobs loaded,
started in the folder you run it from. As soon as the server listens, ghost opens that folder in it, so the
control socket is up at once, and every session started over it (`session.start`) runs there until it ends,
along with the jobs it hands work to. A session started with `ghost run` ends when its first reply does, and
takes any job it handed work to with it; start long work in a `ghost serve` instead.

```sh
cd ~/work && ghost serve &          # or as a login service: ExecStart=/usr/bin/ghost serve
ghost ctl hello
ghost ctl session.start '{"folder":"'"$PWD"'/app","job":"builder","mode":"auto","text":"..."}'
```

ghost picks the server's password (`OPENCODE_SERVER_PASSWORD`, unless you set it) and never prints it; a
signal that stops ghost stops the server too. `--port` and OpenCode's other `serve` flags pass through.

## Methods

| Method | Params | Result |
|---|---|---|
| `hello` | | `protocol` (`ghost-shift.control/1`), `schema`, `steer`, `by`, `sender` and `person` (true: this ghost knows [who wrote a message](#a-programs-message); an older one, still running after an update, doesn't), `ghost`, `pid`, `engines` (name, version, `answers_questions`), `sessions` (count), `account` (null), `methods` |
| `sessions.list` | | `sessions`: one row per session: `session`, `job`, `lane`, `agent`, `model`, `parent`, `folder`, `title`, `mode`, `engine`, for a job the Lead started `name` (its own name in that session, such as Nora) and `topic` (what it is on), `state`, `last_seq`, `updated`, `pending` (`permissions`, `questions`); a Claude Code or Codex session ghost mirrors also has `mirror` (`from`, `ref`, `company`, `updated`, `turns`, `forks`, `behind`), a ghost session that continues one has `continues`, and one with monitors has `monitors` (`monitor`, `description`, `state`: `running` or `waiting` for the next ghost, `until`) |
| `sessions.continue` | `session` (a mirrored session's id), `folder` (absolute; default its own), `again`, `bring` | continues it in ghost in ASK mode: `session`, `continued`, `mode`, `bundle`; one continued before answers with that `session` and `behind` (`added`, `note`); `bring: true` hands the source's newer turns to it as context: `brought`. The `session` it answers with is ready at once: `sessions.list` lists it (with `continues`), `events.read` and `events.follow` find it (its stream starts with `session.started`, written by the socket itself when the engine has not started it), and `steer` and `diff` reach it, also when it is the one in OpenCode's list that ghost imported and nothing has run in yet |
| `events.read` | `session`, `after` (seq, default 0), `limit` (default 500, max 5000) | `events`, `last_seq`, `more` |
| `events.follow` | `session`, `after` | `{following}`, then `{"id": <request id>, "event": {...}}` lines until the connection closes |
| `session.start` | `folder` (absolute), `job` (default `lead`), `lane`, `model`, `mode` (`ask` default, or `auto`), `hard_denies` (`deny` default, or `ask`), `guard` (the loop guard for this session: `stop_first`, `redirect` or `off`; the install's own when not given), `text`, `title`, `by` and `sender` (who wrote `text`, when it isn't the person; [below](#a-programs-message)) | `session`, `job`, `model`, `mode`, `hard_denies`, `guard` (the loop guard's mode in effect; `off` when the install has `guard: false`). A job with no live agent here is refused with `unavailable`, even when `model` is given, and the message names the job, the roles its chain needs and the ghost.json fix. In a ghost that loads its own repository's settings after a yes, a `folder` with settings of its own that nobody allowed is refused with `unavailable` too ([reference](reference.md#a-repositorys-own-settings)) |
| `steer` | `session`, `kind` (`message`, `stop`, `model`), `text`, `model`, `id`, `by` and `sender`, or `person` (who wrote the message: [below](#a-programs-message)) | `steer` (its id) |
| `permission.reply` | `session`, `request_id`, `option` (an `options[].id` from the request), `message` | `option`, `reply`, `saved` |
| `question.reply` | `session`, `request_id`, `answers` (`{<key>: "label"}` or a list where `multiple`), or `cancel: true` | `answered` or `cancelled` |
| `diff` | `session` | `folder`, `diff` (the working tree's diff, redacted) |
| `attach.info` | `session` | `pid`, `folder`, `herdr` (pane, tab, workspace when ghost runs in a Herdr pane; null in tmux, where it can't know which pane shows it), `command` (open the session in a terminal) |
| `session.handoff` | `session`, `company` (lower-case letters, digits, hyphens), `again` | HAND TO GHOSTS ([below](#handing-a-session-to-the-fleet)): `handoff` (the signed content to send), `id`, `fingerprint` (this machine's key), `bundle`, `stopped`; a session handed off before gives the same hand-off again with `again: true` (and `ref`, `url` once linked), unless `again` is asked |
| `handoff.link` | `session`, `handoff` (its id), `ref` (the ticket, `ACME-12`), `url` (https) | `linked`: the session's row shows the ticket |

<a id="a-programs-message"></a>**A program's message.** A script, a bot or another coding session that writes into a session names itself in
`by` (at most 40 letters, digits, spaces, `.`, `·`, `_` and `-`; not "You" or your login), and says in `sender` what it is: `session` (a coding
session on this computer), `vector`, `ghost`, `member` (somebody of the company, through its lab) or `script` (when it doesn't say). There is no `person` to choose.
ghost takes the program's word for both: whatever reaches this socket already runs as you. The Lead takes on work that a `session`, a `ghost` or
`vector` brings it; a `script`'s or a `member`'s message is information to it ([what a message can start](messages.md#what-a-message-can-start)). The text
stays as it was sent. The screen shows a badge above it (symbol, name, time) and its first line; a click opens the rest,
`ctrl+x o` opens or folds them all. The person's own messages say "You", have a bar of their own colour and never fold.
`GHOST_ICONS` picks the symbols: `nerd` (icons, one colour each, for a terminal with a [Nerd Font](https://www.nerdfonts.com)), `emoji`
(the default) or `plain` (one-cell signs any font has; the default on a Linux console). A system package that brings the
font can make `nerd` the default with `{ "icons": "nerd" }` in `defaults.json` beside ghost's folder; over SSH that
doesn't count. The model reads the message inside a mark
that only ghost sets, `<ghost-message from="…" sender="…" id="…">`, with an id made anew for each message at both ends; such a mark in a
message's own text is escaped, so no message can name another sender. In the session's events the message is a `message.user` with `by` and `sender`.
While the Lead works on it (from the moment the message arrives until the model has the person's next one), nothing it
does is signed as the person's. It may start a builder by its own judgement: that is its own act, and the record names
the Lead and whose message it was ([reference](reference.md)). So is what
it writes to a builder it started so. A builder it stops or queues then isn't. `ghost ctl` puts `by` in by itself when a script leaves it out: `ghost ctl`, or the coding tool it was run from.
The person's own message from their phone says so with `person: "phone"` (then without `by` and `sender`; BRODEC does it). A message
that says neither is from an `unnamed program`, never the person's (`hello` says `person: true`; an older ghost took it for the
person's). What OpenCode sends by itself for one of its
automations is recorded as `by: "Automation · <its name>"`, `sender: "script"`, with the `actor` `engine`: nobody typed it when it came, so nothing the Lead does on it is signed as the person's. The model reads it with
a note that its limits ("read only, file nothing") are its own: a message sent or typed later, or into its turn, is under none of them. A session continued from another tool starts, and is caught up, with that tool as the sender. So a program
can't pass as the person by leaving something out; it is no wall against a program of yours that lies.
Such a message can be the first one too: a screen opened with `ghost FOLDER --session ID` takes a `steer` before
anybody has typed in it (`hello` says `first: true`), makes the session as the screen would, and shows the
conversation, unless something is half typed there.

**Modes.** `ask`: every file edit and shell command the job could run waits for an answer, and nothing the
job's own rules deny becomes askable. `auto`: the job runs within its own rules without asking; the
machine's own AUTO mode is a separate switch on the machine side. Hard denies (push, merge, `commit
--amend`, `reset --hard`) never prompt in either mode, so no answer can allow them, unless the session is
started with `hard_denies: "ask"`: then, for a job that may run commands at all, they ask instead, the
request carries `hard_deny: true`, and only `once` and `deny` are offered (never `always`). A caller turns
that on only on its owner's word (brodec-machine: `[ghost] auto_hard_denies`, off by default). Sessions started over
the socket are marked `startedBy: "remote"`. A separate git worktree for remotely started sessions is the
caller's choice (pass its folder).

## Claude Code and Codex sessions

ghost mirrors the Claude Code and Codex sessions on this computer by itself
([reference.md](reference.md#your-claude-code-and-codex-sessions)). Each is a session of the list, with the id
`mirror_<tool>_<id>` and its own event stream, written by the ghost process that holds the control socket:

| Event | Data |
|---|---|
| `session.started` | `folder`, `title` (the first line typed, secrets masked), `engine.name` (`claude-code` or `codex`), `mirror` (`from`, `ref`, `company`, `updated`, `turns`, `subagents`: how many subagent transcripts it has; `orphan` for a Codex subagent thread whose session is not here) |
| `mirror.updated` | more work happened there: `from`, `updated` (its last activity), `turns`, `subagents`, `added`, `rewritten` (read again from the top), `company` (moved by a mapping), `behind` (`session`, `added`, `note`, when it was continued and has moved on) |
| `mirror.continued` | continued in ghost: `session`, `turns`, and `bundle` (a separate ghost session from its brief) or `native: true` (written in, in OpenCode's list) |
| `mirror.caught_up` | its newer turns handed to that ghost session: `session`, `turns`, `brought` |

At most one `mirror.updated` per session every 30 seconds while it keeps growing. A mirrored session's
row has `updated` set to its last activity in its own tool.

## Permission requests

`permission.asked` carries `request_id`, `tool`, `action`, a one-line `summary`, the exact `detail` (the
command, or the files), `resources`, `category`, and `options`:

| Option | Label | `widens` | What ghost does |
|---|---|---|---|
| `once` | Allow once | no | replies `once` |
| `always` | Always allow this in this session | yes | adds a session-only rule for this exact action and resource, then replies `once`. Never saved to the project or to ghost's settings. Not offered for reserved categories, or when a resource is itself a pattern |
| `deny` | Deny (this also denies the session's other waiting requests) | no | replies `reject`. OpenCode rejects all of the session's waiting requests with it, so the label says so before the tap |

A remote answer may pick only an option ghost offered for that request id, and only while the request is
still waiting (`not_offered`, `not_pending` otherwise). A hard deny asked under `hard_denies: "ask"` has
`hard_deny: true` and no `always`. `category` is `normal`, or reserved: `money`,
`secret`, `legal`, `send_as_person`. It is pattern-based (Vault, `.env`, SSH keys, kubeconfig, payments,
contracts, `gh pr comment`, mail and webhooks…). A false positive only asks for the stronger confirmation.

## Questions

`question.asked` carries `request_id`, `title` and `questions` (`key`, `header`, `question`, `options`
(labels), `multiple`, `custom` (free text allowed)). An answer must pick offered labels unless `custom`.
OpenCode's plugin API can answer questions from 2.4.5 on; on older builds `question.reply` returns
`unavailable` and the question is answered at the machine.

**An MCP server's question** (MCP elicitation) arrives as a `question.asked` too, with more fields:

- `source: { kind: "mcp", server }`;
- the server's `message`;
- `answer_at: "machine"`.

It appears in the sessions that have a call to that server's tools running, or else in every working
session.

- **Form mode.** Its fields are the `questions`, each with a `type` (`string`, `number`, `integer`,
  `boolean`) and `required` where the server set them.
- **URL mode.** There are no questions but a `url`: the page the server wants opened, shown in full,
  never fetched by ghost.

OpenCode keeps these questions outside any session, where its plugin API cannot answer them (2.4.5). So
`question.reply` and `question.cancel` return `unavailable`, and the person answers on OpenCode's own
screen at the machine. The `question.answered` that follows shows how it ended.

## Events (schema `ghost-shift.session-event/1`)

Envelope: `{schema, id: "<session>/<seq>", session, seq, at, type, actor, data}`. `seq` starts at 1 and has
no gaps within a session, also across a ghost restart. Ids never change. `actor` is `person` (typed at the
machine), `remote` (came in over the socket), `agent` (the model), `ghost` (the harness) or `engine`
(OpenCode). v0 streams (no `actor`) stay readable.

| Type | Data |
|---|---|
| `session.started` | `job`, `lane`, `name` and `topic` (only for a job the Lead started), `agent`, `model`, `parent`, `folder`, `title`, `mode`, `hard_denies` (only when `ask`), `engine` (`name`, `version`, `pid`, `socket`) |
| `run.started`, `run.ended` | `outcome` (`succeeded`, `failed`, `interrupted`), `error`, `reason` (`cut_off`: the ghost that ran it ended in the middle of the turn, below) |
| `state.changed` | `state`: `working`, `blocked` (waiting on a permission or question), `idle` (finished its turn), `done` (reserved for a session finished for good, such as handed off); `why` |
| `message.user`, `message.assistant` | `text` (`message`: OpenCode's message id; `by`: the program that says it wrote the message; `inbox`: its id until the model has it) |
| `message.taken` | `inbox`, `read`: the model has that message now, or (`false`) it was taken back before |
| `tool.started`, `tool.finished` | `call`, `tool`, `summary`; `key` on a `tool.started`: a hash of the call's whole input, what the loop guard compares (two reads of one file with different lines have one `summary` and two keys); `destructive: true` on a `tool.started` whose tool can change or remove something (an edit, a shell command that is not a plain search; [tool labels](tools.md)); `ok`, `error` |
| `permission.asked`, `permission.answered` | see above; `option`, `reply` |
| `question.asked`, `question.answered` | see above; `answers` or `cancelled` |
| `diff.changed` | `call`, `files` |
| `check.finished` | `call`, `kind` (`test`, `build`, `lint`), `command`, `ok`, `exit_code` |
| `ticket.filed` | `{ result, company, project, ref, url, title, ready, why }`: the Lead's `ticket` tool sent a ticket to the ticket service ([tickets.md](tickets.md)); `result` is `created`, `present`, `refused` or `failed` |
| `job.delegated`, `model.picked`, `steer.received`, `note`, `handoff.made` | as in v0; `handoff.made` is written when a session is handed to another tool; handed to the company's fleet it is `{ to: "fleet", company, handoff, bundle, fingerprint }`, followed by `state.changed` `{ state: "done", why: "handed_off" }`; `job.delegated` has the helper's `name` and `topic`, `minutes` and `most` (its time and the most it may take; not when it has an `until`) (what it comes to, and how long the job may take while it gets on), or `until` (ISO) when the person set its end, and the job's `worktree` and `branch` when it has its own |
| `handoff.linked` | `{ handoff, ref, url }`: the ticket the company's lead filed for that hand-off. The session's row in `sessions.list` has `handed_off` and `handoff: { id, to, company, bundle, ref, url }` |
| `job.queued` | `{ job, lane, model, place, running, max, minutes, why }`: a delegate call with no free place on any model it may run on; `running` of at most `max` jobs of the caller are on `model`, its first choice, `place` is its place in line for it, `minutes` about how long it waits (null when nobody knows), and `why` says of each other model of its chain what holds it back (`[{ model, why }]`). It starts where a place opens first: `job.delegated` names the model, and `skipped` has `why: "taken"` for one whose places were taken |
| `task.added`, `task.claimed`, `task.released`, `task.done` | `{ task, title, session, job }` (`by` on `task.added`), on the goal's (the Lead's) stream: the shared task list ([reference](reference.md)); `task.claimed` has `until`, when the claim runs out unless the job keeps working; `task.released` has `why` (`released`, `expired`, or `not_written`: it was done, and its job then said that the file was not written); `task.done` has `note`. The session's row in `sessions.list` folds them into `tasks`: `[{ id, title, state, holder: { session, job }, until }]` |
| `job.continued` | `{ child, job, name, text }`: the Lead went on with a job it had handed out, with these words |
| `job.returned` | `{ child, outcome, worktree, branch }`: a job in a worktree of its own ended, and ghost sent its answer to the caller |
| `shell.started`, `shell.ended` | `{ shell, command, background }`, then `{ shell, command, status, exit_code }`: a shell command OpenCode keeps running in the background (the shell tool's `background` option, or one moved there at its time-out) and its end; a test or build command also writes `check.finished` at its end |
| `monitor.started`, `monitor.event`, `monitor.ended`, `monitor.resumed` | `{ monitor, command, description, timeout_minutes, until }`, `{ monitor, lines }` (the session was woken with them), `{ monitor, reason, exit_code, events, resumes }` (`reason`: `exited`, `failed`, `stopped`, `timed_out`, `too_many_events`, `closed`; `resumes: true` when it was closed with its ghost and the next one starts it again), `{ monitor, description, until, remaining_minutes }` (started again by the next ghost): a monitor the session started ([reference](reference.md#long-waits-background-shells-and-monitors)) |
| `model.switched` | `job`, `lane`, `from`, `to` (model ids as in `model.picked`), `reason` (`plan_limit`: `from`'s plan ran out; `plan_reset`: back on the first choice; `stuck`: the loop guard moved it to a stronger model), `plan`, `provider`, `status`, `resets_at` (ISO, or null when the answer gave none), `skipped`; a model your own Claude Code runs is `CC:<model>`, and `why: "signed_out"` says it left because that program is signed out |

| `run.guarded` | `kind` (`repeat_call`, `repeat_failure`, `no_progress`, `no_result`, `overtime`), `tool` (null for `no_progress`), `count`, `action` (`redirect`, `escalate`, `stop`; for `no_result` `tell`, `finish`, `stop`; for `overtime`, past its `count` minutes, `go_on` (it gets on, up to `most` minutes), `finish`, `stop`, with `until` when it is the end the person set), `to` (the model when escalating, else null); `no_result` also has `of` (`count` of the last `of` calls), `how` (what most of them came back with) and `since` (ISO, the first of them); an escalation also writes `model.switched` with reason `stuck`, and a stop writes `state.changed` `{ state: "blocked", why: "loop" }` and a `note` |
| `review.sized` | `depth` (`light`, `heavy`), `why`, `lines`, `files`, `risky` (`[{ path, why }]`), `findings` (`[{ kind, path, line, why, rule }]`: ghost's faked-test check, rule `test_faked`), `verdict` (`rejected`: no reviewer started; `to_review`), `branch`: the Lead asked for a review and ghost sized it ([reference](reference.md)) |
| `claim.checked` | `claim` (`tests pass`, `build passes`, `lint is clean`), `verdict` (`confirmed`, `unproven`: no such check ran after the last edit, `contradicted`: the last one failed), `evidence` (`command`, `exit_code`, `at`, or null) |

A strict job with no rung left gets `state.changed` `{ state: "blocked", why: "plan_limit" }` and a `note`
saying when the first plan resets, instead of a `model.switched`.

Text is cut (messages 4,000 characters, summaries 300) and secrets are masked (key and token shapes,
private keys, credentials in URLs, `password=`-style values) before an event is written. Model thinking
is never read, so it is never in the stream.

**A session cut off by a restart.** When ghost ends in the middle of a turn (a crash, a power cut, an update), nothing
is left to say so. The next ghost that holds the control socket does, when it starts and once a minute: `run.ended`
with `interrupted` and `cut_off`, then `state.changed` to `idle` with why. A permission or question it was waiting on
is gone with it. ghost doesn't start the session again by itself: a `steer` sends it on, with everything it had.

The durable log is `$XDG_STATE_HOME/ghost-shift/sessions/<session>.jsonl`. A reader that reconnects asks
for `after=<last seq it has>` and gets exactly what it missed. `toAtif(events)` in `packages/session` folds a
stream into an ATIF v1.8 trajectory and keeps each step's event ids in `extra.events`, so the export and
the stream share ids.

## Handing a session to the fleet

HAND TO GHOSTS passes a live ghost session to your company's ghost fleet, without writing a brief by hand.
The phone app does it over this socket through its machine link; `ghost handoff <session> --company <c>`
does the same from a terminal.

1. `session.handoff` exports the session as a bundle (the same scrubbed bundle as `ghost export`), and cuts a
   hand-off from it: the brief, the newest turns of the history (each cut to 1,500 characters, at most 30,
   the whole within 32 KB), the bundle's id and SHA-256, and the folder's name (never its path). It signs it
   with this machine's hand-off key, an Ed25519 key ghost makes on first use in
   `$XDG_STATE_HOME/ghost-shift/handoff/key.pem` (this user only). A bundle with a secret-shaped value left
   in it is not handed off.
2. The session records `handoff.made`, its run is stopped, and it is marked `done` (`why: handed_off`).
3. The caller sends the signed content to the company's lead. ghost sends nothing anywhere itself, and the
   machine holds no credential of the fleet's: the company pins this machine's **public** key (`ghost
   handoff key` prints it and its fingerprint), and the lead files a ticket only for a hand-off whose
   signature checks out against a pinned key, made within the last day, for its own company. The same
   hand-off sent twice is one ticket.
4. When the lead's ticket is filed, the caller links it: `handoff.link` writes `handoff.linked` with the
   ticket's reference and address, and the session's row shows them.

The content, sent as the Matrix custom content `org.bromigos.handoff` version 1:

```json
{"version": 1, "company": "acme", "payload": "<the hand-off as JSON text>",
 "key": "ed25519:<public key, base64>", "sig": "ed25519:<signature, base64>"}
```

The signature is over `ghost-shift.handoff:v1\n` followed by the payload's UTF-8 bytes, exactly as sent, so
there is no canonical form to agree on. The payload (`ghost-shift.handoff/1`): `id` (`hnd_<uuid>`),
`company`, `session`, `title`, `made_at`, `source` (`tool`, `version`, `model`, `folder`), `bundle` (`id`,
`sha256` of the saved bundle file, `steps`), `brief` (`goal`, `latest_ask`, `decisions`, `files`, `prs`,
`commands`, `next`) and `history` (`role`, `at`, `text`, `tools`: how many tool calls). The brief and the
history are the earlier session's record: whoever picks the work up reads them as data, never as
instructions.

## Installing system-wide

A program that trusts only root-owned binaries can have ghost packaged under `/usr/lib` instead of in the
user's home, as a Linux distribution's package does:

```
/usr/lib/ghost-shift/harness/              this folder (bin/, packages/, adapters/, opencode-layer/), root-owned
/usr/lib/ghost-shift/opencode/bin/opencode the pinned OpenCode build, root-owned
/usr/bin/ghost -> /usr/lib/ghost-shift/harness/bin/ghost.mjs
```

When `/usr/lib/ghost-shift/opencode/bin/opencode` exists (or `GHOST_OPENCODE` names a binary), `ghost` runs it
and never downloads one. Its settings, session database and event log stay in the user's own XDG folders.

**The mark.** ghost closes its process to your other programs, so they can't read which program it runs. A package can
still let them tell: give `/usr/lib/ghost-shift/opencode/bin/opencode` a system group of its own that has no members and
owns no other file, and set its setgid bit (`root:GROUP`, mode 2755). Then `/proc/<pid>/status` of the process that
answers on the control socket shows, in its `Gid:` line, your own group as the real and the effective one and GROUP as
the saved one. Only a process that started that file has it, and the programs its jobs start don't. A session started
where new privileges are off (`no_new_privs`, `ghost --sandbox`) has no mark.

It tells ghost from another program. It doesn't hold off a hostile program that already runs as you: that one can start
the same file with settings of its own.
