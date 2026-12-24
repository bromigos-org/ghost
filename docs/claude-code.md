# Claude Code in ghost

Some jobs' chains have rungs written `CC:opus-5.5`. They are skipped unless you turn this on. Then they run on the
Claude Code program you installed, unmodified and signed in by you, and count against your own Claude plan.

This has been tested with a stand-in program and with the real Claude Code without a plan, not yet on a real Claude
plan.

## Turn it on

1. Install [Claude Code](https://code.claude.com/docs/en/setup) and sign in to it: run `claude`, then `/login`.
2. Tell ghost to use it:

   ```sh
   ghost setup --claude          # the jobs whose chains name it
   ghost setup --claude --lead   # the Lead on it first: the session you talk to runs on Claude
   ```

3. `ghost doctor --models --check` says `Claude Code: 2.1.350, signed in; the CC: rungs run on it`, and shows the jobs
   that run on it now.

It is off until you do this, even with `claude` installed: ghost sends your code only to models you connect.
`ghost setup --no-claude` turns it off again. It writes ghost.json's `claude`: `true`, or
`{ "command": "/path/to/claude", "lead": true, "accounts": [] }`.

## More than one Claude plan

If you have more than one Claude plan, ghost can take turns on them. Sign in to each one yourself, each in a
Claude Code folder of its own, then add the folder:

```sh
CLAUDE_CONFIG_DIR=~/.claude-work claude      # then /login there, with the other account
ghost setup --claude --account ~/.claude-work
ghost setup --claude --no-account ~/.claude-work   # stop using it
```

ghost.json then says `"claude": { "accounts": ["~/.claude-work"] }`. Your usual sign-in comes first, then each folder
in the order you added it. When one plan runs out, the session goes on with the next sign-in: a new Claude Code
program starts there from the session's history, and OpenCode tries the step again. The sign-in that ran out is
passed over until its reset (or for an hour, when Claude Code gave no reset time). Only when every sign-in is out
does the session move down its chain to ChatGPT, Copilot and your own models, and it comes back at the earliest reset.

Each move to the next sign-in is a `model.switched` event on the session's stream, reason `next_account`: the rung
stays the same (`CC:opus-5.5` to `CC:opus-5.5`), and `account` names the sign-in it left and the one it goes on
with (`your usual sign-in`, or the folder, with your home as `~`), with its place (`number` of `of`). When the plan
ran out it carries the reset (`resets_at`); a sign-in that was signed out says `why: "signed_out"`. Only the move
off the last sign-in is a `plan_limit` move to the next rung of the chain.

Three plans, say, signed in as `~/.claude` (your usual one), `~/.claude-2` and `~/.claude-3`:

```sh
CLAUDE_CONFIG_DIR=~/.claude-2 claude          # then /login, with your second account
CLAUDE_CONFIG_DIR=~/.claude-3 claude          # then /login, with your third
ghost setup --claude --account ~/.claude-2
ghost setup --claude --account ~/.claude-3
ghost doctor --models --check                 # Claude sign-ins: 3 of 3, used in this order: your usual one, ...
```

Each folder is checked like your usual sign-in (`claude auth status` with `CLAUDE_CONFIG_DIR` set to it): it must be
a claude.ai login, never a token, a key or a cloud provider, and one that is signed out is passed over (`ghost doctor
--models --check` says which). The folder is the only variable ghost sets; one in your own environment is still
never used. Use plans that are yours: each counts against its own account's limits.

## Only your own sign-in, and Opus 5.5 at most

- **Your `/login` on this computer, and nothing else.** ghost starts Claude Code without any `ANTHROPIC_*` or
  `CLAUDE*` variable and without any settings file, yours or a repository's. So a token, API key, gateway
  address, cloud provider, API key helper or `CLAUDE_CONFIG_DIR` from there never reaches it. When the only
  sign-in is one of those, the engine stays off and the doctor says why. If Claude Code ever reports that it
  would use another credential, ghost stops it. The one exception is a folder you added with `--account`: ghost
  sets `CLAUDE_CONFIG_DIR` to it, and to nothing else, and checks its sign-in the same way.
- **Opus 5.5 and smaller:** a `CC:` rung names a version, such as `CC:opus-5.5`, `CC:sonnet-5` or `CC:haiku-4.5`. A
  Fable model, a newer Opus, or a name with no version (`opus`, `best`) is skipped in a chain and refused
  if asked for by name. ghost sets no fallback model, and stops Claude Code if it moves to another one.

## The Lead on Claude

Once Claude Code is connected, the Lead goes to it when your ChatGPT plan runs out, before your own model
(`chatgpt-main > CC:opus-5.5 > local`), and back when that resets. The Lead's chain holds one
model of a plan: a second runs out with the first. While Claude isn't connected or signed in, ghost says once what to run.

With `--lead`, the Lead's chain is `CC:opus-5.5 > chatgpt-main > copilot-claude-main > local`:
your Claude plan first, then ChatGPT, Copilot and your own model as each runs out, and back when it resets.
Delegating, the task list, monitors, tickets and your MCP servers all work there. `--no-lead` gives the Lead its
usual chain back, and a `fallover.chains.lead` you wrote yourself is always the one used. A Lead on Claude
spends your plan on every turn, so it is a choice of its own.

## What ghost does with it, and what it never does

- It runs the published program through its documented
  [non-interactive mode](https://code.claude.com/docs/en/headless), and asks `claude auth status` whether you are
  signed in.
- It never reads, copies, keeps or passes on Claude Code's sign-in, has no Claude sign-in of its own, and never
  sends your plan's usage through a gateway.
- What you use counts against your plan's limits, like any other `claude -p`
  ([Anthropic's help page](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan)).
  Anthropic's [terms](https://code.claude.com/docs/en/legal-and-compliance) are between you and Anthropic: the
  plans assume ordinary, individual use, so sign in with your own account, for your own work.

ghost is not made, endorsed or supported by Anthropic.

## How a job runs on it

A session on a `CC:` rung is a session like any other: it shows in the list and on your phone, you can steer
it, stop it and answer its questions, and a Builder still works in its own git worktree.

- **Its only tools are ghost's.** Claude Code is started with none of its own (`--tools ""`) and gets the job's
  over MCP. Each call runs in OpenCode, so the job's permission rules decide it: a read-only job stays
  read-only, `git push` stays refused, and ASK mode asks you first. Your Claude Code settings, hooks, MCP
  servers and CLAUDE.md are not loaded there; the job's own instructions, which include your project's, are.
- **One program per session,** kept for 30 minutes between turns. After that, or when the session was on another
  model in between, a new one starts from the session's history as text (long tool results are cut).
- **Nothing lands in Claude Code's own session list:** the session is ghost's.
- **When your plan runs out,** Claude Code says so and when it resets. With more than one sign-in, the session goes
  on with the next one first (`model.switched`, reason `next_account`). When none is left, it moves to the next rung of its
  chain (ChatGPT, then Copilot, then your own models, as the chain says), keeps its history, and goes back
  after the reset. If Claude Code is signed out, its rungs are held for an hour (`fallover.holdMs`) and the
  switch says `signed_out`.

The code: [`packages/claude`](../packages/claude/src/index.js) (the program) and
[`adapters/opencode/lib/claude.js`](../adapters/opencode/lib/claude.js) (how it becomes a model of OpenCode's).
