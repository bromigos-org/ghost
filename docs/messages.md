# Messages between sessions

The coding sessions on your computer can write to each other: ghost's, Claude Code's and Codex's. Ask Claude Code "ask
ghost whether the tests pass", and it sends the question and tells you the answer. Ask ghost "tell the Claude Code
session that the schema changed", and it reads it there. Nobody copies text between windows.

Between sessions on this computer everything stays here: no account and no network. Two things you can turn on: the ghosts of
your company's lab write to your ghost sessions too ([below](#with-your-companys-lab)), and the messages between your own
sessions show in BRODEC as a thread ([below](#as-a-thread-in-brodec)).

## Set it up

```sh
ghost mcp serve --add      # gives ghost's tools to Claude Code and Codex, from their next session on
ghost mcp serve --remove   # takes them out again
```

It uses their own commands (`claude mcp add`, `codex mcp add`). A package can run `ghost mcp serve --add --once`: that adds
them one time, and what you took out stays out. Any other tool that speaks MCP can start `ghost mcp serve` itself (stdio).

## The tools they get

| Tool | What it does |
|---|---|
| `sessions` | lists the sessions: who, state, how long at it, the last thing done |
| `read` | the last messages of a ghost session |
| `send` | writes to a session and brings back the answer to that message |
| `answer` | asks again for an answer that was not there yet |
| `start` | starts a ghost session for a piece of work; it asks you before it edits or runs anything |
| `stop` | ends the turn of a helper, or of a session started with `start`; never your own session's |

ghost's own sessions have one tool for the other way, `message_session`.

## How a message travels

- **To ghost**: over the [control socket](control-socket.md). The answer is what the session says in the turn that takes
  the message, up to that turn's end. It is found by the message's id in the session's events. A longer answer is cut at
  4,000 characters, as in those events.
- **To Claude Code** (2.1.224 or later): into the session's own
  [inbox](https://code.claude.com/docs/en/cross-session-messaging). An idle session starts a turn with it, a working one
  reads it between two steps. Claude Code's setting `crossSessionInbound` can hold or refuse messages.
- **To Codex**: into its own queue, with `codex queue`. An idle session takes it at once, a working one after its turn.
- **An answer that takes longer than the wait** (45 seconds unless the caller says otherwise) comes to the asking session by
  itself as a message.
- **To a session that isn't there**: the message is kept and handed over at its next start, and the sender is told so. For a
  ghost session that is when a ghost next opens (not `ghost run`). One that Claude Code never showed its model is given
  again when that session starts next. ghost sees that in what the session's transcript gained since the message went in;
  when the transcript can't be read, the message counts as delivered.
  Where only one of the two can be had, a message comes twice rather than never. A transcript is known by its
  contents, not by which file it is: one that was moved, or restored with its folder, is a new file, and a message
  that wasn't read yet must still come. So a copy from before a message came in, put back in the transcript's place,
  brings the message once more, to a session that no longer knows it either.

ghost keeps each message in `$XDG_STATE_HOME/ghost-shift/messages`, readable by you alone, for 30 days; one that still waits
stays until it is delivered. Secrets are masked first. A message to Codex is an argument of `codex queue`, so while that runs
(a moment) other users of the same computer could see it in the process list.

## With your company's lab

Your company's ghosts and VECTOR can write to your ghost sessions, and your sessions to the ghosts' work. It is off until
you turn it on, for it sends words: `"messages": true` in ghost.json's
[`account`](reference.md#your-sessions-in-brodec). `ghost setup bromigos` does it for you and says so.

- **In**: a message comes through the company's session store and shows with the sender's own name and badge. Who it is from
  is what the store says of the sender's account, never the message's own words. A question is answered by what the session
  says in that turn, up to 2,000 characters; a note is not answered. Several that waited come as one message (ghosts'
  and VECTOR's apart), and each question gets an answer of its own. A session at work gets
  it when its turn is over.
- **It changes nothing without your yes.** In a turn such a message began, every tool waits for you, unless it is known to
  only read, also in a session in AUTO mode and in the helpers it starts. An edit, a command, a ticket, a skill, any tool of
  your own plugins: each asks. An MCP tool runs unasked only when ghost.json lists it under the server's `readOnlyTools`
  ([mcp.md](mcp.md)). Handing work to a helper doesn't ask, since the helper does, and a
  script the model writes asks at the first call in it that isn't known to only read. One thing the Lead may do unasked after
  a message of a ghost or VECTOR: start a builder by its own judgement, recorded as the Lead's act and never as yours
  ([reference](reference.md)). That holds until you write in the session
  again, or until the turn ends having only read. A request nobody answers for ten minutes is turned down, so a question at
  night doesn't hold up your own work. Nor can such a turn write to your other sessions, where nothing might ask.
- **Other people of the company can't write to you**, unless you add `"messagesFromMembers": true`. **Their questions then use
  your plan and can be answered from your files.** No set-up turns this on. Without it their message is turned away: the model
  never sees it, and they are told that the session takes messages from the company's ghosts and VECTOR only.
- **Out**: ask ghost "ask the ghost on GS-12 which branch it uses". The answer wakes the session. One that nobody answers
  within a day is said to it as well.
- **Who can read it**: the message and its answer are in the store, and members of the company can read them there and in
  BRODEC. Nothing else of the session goes up with them.
- **Which sessions**: ghost's own, in a folder of that company, active in the last eight days. Never a personal folder's, a
  helper's, or one of Claude Code or Codex.
- **While ghost is closed**, a message waits in the store until it expires (an hour unless its sender says longer, at most a
  day), and comes in when a ghost opens. `ghost run` takes none.
- **How many**: the store holds back more than 8 messages in an hour, or 20 in a day, between the same two.

## As a thread in BRODEC

`"localMessages": true` in ghost.json's [`account`](reference.md#your-sessions-in-brodec), or
`ghost setup bromigos --share-messages`, keeps the messages between the sessions on this computer in your company's session
store as well. It is off until you turn it on.

- **What goes up**: each message and its answer with who wrote it, to whom, when, what it answers and the work it belongs to.
  A session goes by its id and program, never by its title or folder. Nothing else of it goes up.
- **Who can read it**: your company's members. The sessions are told so, that they write nothing private in a message.
- **Which messages**: those between two sessions in your company's folders, sent and delivered since you turned it on. Never a
  personal folder's.
- **The work** is the ticket or pull request the sender names (`work`: `ACME-12`, or `owner/repo#12`). Without one: the work of
  the message it answers, else the only pull request its words name, else the ticket the session was handed over to.
- **While the store is away**, or can't keep such messages yet, they wait here and go up later, each once. ghost has to be open
  for it (not `ghost run`), also for messages between Claude Code and Codex.

## What a message can start

The Lead takes on work that another session on this computer, a ghost of your company or VECTOR brings it, as it would a
colleague's request: reading, measuring, research, writing, filing tickets and sending helpers, within its own limits and
the session's mode; after a message from the lab each tool that does more than read still [asks you](#with-your-companys-lab).
It says who asked, what it began and what it left. A handoff is such work. What a script or another
person of the company sends is information, and the Lead decides what follows from it. So is a text that only looks like a
message, in a file, a page or a ticket.

**How ghost knows the sender.** A message from the lab: by what the company's store says of the account it came from. A
message on this computer: by what the program that sent it says of itself. Only programs that run as you reach the
[control socket](control-socket.md#a-programs-message), and ghost checks no more than that: any of them can call itself a
coding session. So a message never counts as your word, whoever sends it.

## What a message can't do

- **Speak as you.** ghost puts the sender's name on it; the session that writes it has no say in that. ghost shows it with a
  badge. Claude Code and Codex get it inside a mark that says a program wrote it.
- **Approve anything.** What concerns money, legal matters, secrets, sign-ins, who may approve, sending or signing as you,
  your private space or deleting data waits for you; the Lead does the rest and says so. There is no tool to answer a permission
  request or a question for you, and a session started by a program is always in ASK mode.
- **Cross companies.** A message from a lab reaches only sessions of its own company. A session sees only sessions of its folder's company (`companyFolders` and `company` in
  [ghost.json](reference.md#your-claude-code-and-codex-sessions)). In a folder without a company it sees only sessions of
  that folder, or of one inside the other. The others are not listed or counted, and asking for one by its id says it isn't there.
- **Go on for ever.** After 30 messages in an hour from one session to another, ghost sends no more and says so.

These rules keep honest programs apart. A program that runs as you can still read your files, as any program of yours can.
