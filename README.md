<div align="center">

<img src="docs/media/ghost-mark.svg" width="112" alt="The ghost mark: a purple ghost with a terminal prompt for a face">

# ghost

**A coding agent for your terminal that gives each job to the right model, starting with your own,<br>
and keeps going when a plan runs out.**

[![CI](https://github.com/bromigos-org/ghost/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/bromigos-org/ghost/actions/workflows/ci.yml)
[![Licence: MIT OR Apache-2.0](https://img.shields.io/badge/licence-MIT%20OR%20Apache--2.0-blue)](#licence)
[![Node 22+](https://img.shields.io/badge/node-22%2B-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![Linux and macOS](https://img.shields.io/badge/platform-Linux%20%7C%20macOS-555)](#install)
[![Runs on OpenCode 2](https://img.shields.io/badge/runs%20on-OpenCode%202-6d28d9)](#how-it-compares)

[Install](#install) · [First session](#%EF%B8%8F-first-session-in-60-seconds) · [Features](#-what-makes-it-different) ·
[Docs](docs/first-session.md) · [Reference](docs/reference.md)

</div>

<picture>
  <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="docs/media/hero-dark-still.svg">
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/media/hero-light-still.svg">
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/hero-dark.svg">
  <img src="docs/media/hero-light.svg" width="100%" alt="A terminal: ghost setup connects to Ollama on this computer, then ghost run asks the Scout which environment variable sets the port in config.py. The Lead writes a brief, hands it to the Scout on the local model, and answers DEMO_PORT.">
</picture>

<p align="center"><sub>A real session with a 4B model on a CPU. Waits are shortened.</sub></p>

You talk to a **Lead**. The Lead hands each piece of work to a job (`@scout`, `@builder`, `@reviewer` and
17 more), each on the model that suits it: your own local models first, a paid plan when the work needs
it. No account, no telemetry, and your code goes only to the models you connect ([how](docs/reference.md#which-models-answer)).

## Install

**🐧 🍎 Linux or macOS, one line** (Node 22 or newer; installs under `~/.local`, no sudo):

```sh
curl -fsSL https://bromigos.org/ghost/install.sh | sh
```

**👻 With a Bromigos lab:** one command on a new computer, then one sign-in. It also fetches Node.js if there is
none, joins your lab's private network, connects its models and brings your sessions:

```sh
curl -fsSL https://bromigos.org/ghost/install.sh | sh -s -- --setup bromigos
```

**📦 With npm:** coming soon. Until `@bromigos/ghost` is on npm, use the line above: it installs the same
package from [ghost's GitHub release](https://github.com/bromigos-org/ghost/releases/latest), checked
against the release's sha256.

**🔥 On bromigOS:** nothing to do. ghost is already installed, and system updates keep it current.

ghost runs on [OpenCode](https://www.npmjs.com/package/@opencode/cli), unmodified. `ghost host pin`
fetches the OpenCode build ghost is tested with into ghost's own folder; nothing is installed system-wide.
To remove ghost: `curl -fsSL https://bromigos.org/ghost/install.sh | sh -s -- --uninstall`. It says what it leaves (your settings and
sessions) and how to delete that too.

## ⏱️ First session in 60 seconds

With [Ollama](https://ollama.com) on your computer:

```sh
ollama pull qwen3:4b-instruct
ollama cp qwen3:4b-instruct local          # ghost's jobs ask for the "local" role by name
ollama cp qwen3:4b-instruct local-coder
ghost setup --gateway http://127.0.0.1:11434/v1 --no-key
cd your-project
ghost                                      # or: ghost run "@scout where is the config read?"
```

`ghost setup` checks the gateway answers, saves it, and shows every job with the model it runs on now.
No local models? `ghost setup accounts` connects your own ChatGPT or Copilot plan, or an API key.
Using a hosted or company gateway? `ghost setup --gateway https://your-gateway.example/v1` asks for the
key and keeps it in your login keyring, never in a config file.

Every step with its real output: [docs/first-session.md](docs/first-session.md).

## ✨ What makes it different

- 🔀 **Keeps going when a plan runs out.** A ChatGPT or Copilot usage limit moves the session to
  the next model in the job's chain, on another plan. Same session, same history, nothing for you to do.
  When the limit resets, it moves back.
- 🧭 **Jobs, each with its own models.** 21 jobs, each with a chain of roles (`local`, `chatgpt-main`,
  `copilot-claude-deep` …). You say which of your models plays each role. Strict jobs, like the
  reviewers, stop rather than drop to a weaker model.
- 🏠 **Local first.** Scouting, research, triage and first-pass checks run on your own models. Paid plans
  are kept for planning, hard builds and the final review.
- 🌀 **Loop guard.** The same call three times, the same failure three times, or five turns going nowhere:
  ghost stops the run there and pauses it for you, which on our bench lost no passes and saved about a
  quarter of the tokens. `"guard": { "mode": "redirect" }` tries a new approach and a stronger model first.
- ✅ **Checks the claims.** "The tests pass" is checked against the checks the session really ran.
- 🚚 **Finds your Claude Code and Codex sessions by itself and keeps them current.** They are in ghost's
  session list as soon as they exist, updated as more work happens in them, with no import step; continue
  any of them in ghost with a written brief. `ghost export` hands a ghost session to Claude Code or Codex,
  ready to resume there.
- 🧳 **Your instructions and skills come with you.** AGENTS.md and CLAUDE.md, your own instructions file,
  and the Agent Skills you keep for Claude Code, Codex, Copilot, Cursor or Gemini CLI are read as they are.
  `ghost context` shows what a session gets; `ghost skills add` and `ghost skills pack` move a skill in and
  out as a folder or a zip; `ghost skills lock` and `ghost skills sync` install public skills pinned by commit,
  each only while its files, licence and safety scan still match ([docs/context.md](docs/context.md)).
- 🎫 **Tickets from the session.** With a ticket service you connect (off by default), the Lead files work
  it finds for later as a ticket in your company's tracker, written for the person who decides, and says
  which company and project it went to. `ghost ticket "<title>"` files one yourself ([docs/tickets.md](docs/tickets.md)).
- 🔌 **Scriptable.** A local control socket lists sessions, follows their events, steers them and answers
  their questions. `ghost serve` keeps one running with no screen, for programs that start sessions
  themselves ([docs/control-socket.md](docs/control-socket.md)).
- 🪟 **In Herdr's list.** In a [Herdr](https://herdr.dev) pane, a session shows in its list of agents with its title: at
  work, waiting for you or done ([docs/herdr.md](docs/herdr.md)).
- 🔓 **Open, on an unmodified OpenCode.** MIT or Apache-2.0. ghost uses only OpenCode's documented plugin
  API, so OpenCode's own updates keep working.

## 👀 See it work

### 🩺 Every job and the model it runs on now

`ghost doctor --models --check` asks your gateway what it serves, and shows which model each job runs on right
now and which jobs wait for a role you haven't filled.

<picture>
  <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="docs/media/doctor-dark-still.svg">
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/media/doctor-light-still.svg">
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/doctor-dark.svg">
  <img src="docs/media/doctor-light.svg" width="100%" alt="ghost doctor --models: a table of every job with its live model, how it is reached, whether it is strict, and its chain of roles. Jobs on the local roles run on the local model; jobs that need a paid plan show unavailable.">
</picture>

### 🔀 A plan runs out, and the session carries on

When a model's plan hits its usage limit, ghost moves the session to the next model in its chain, says so
in the session, and tells the model to carry on. It records why and until when, and moves back after the
reset.

<picture>
  <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="docs/media/plan-dark-still.svg">
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/media/plan-light-still.svg">
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/plan-dark.svg">
  <img src="docs/media/plan-light.svg" width="100%" alt="A ghost session in the terminal. The Lead's model, chatgpt-main, answers with ChatGPT's usage-limit error. The session shows Switched model to local and a note that the previous model hit its plan limit, and the same turn finishes on the local model with no human step.">
</picture>

<p align="center"><sub>Scripted model, real OpenCode: from ghost's contract rig, where the model answers with ChatGPT's real usage-limit reply.</sub></p>

### 🧵 Several jobs at once, each on its own model

The Lead hands out three goals in one reply, and the Scout, the Researcher and a quick Builder run at the
same time, each on its job's model. The Builder works in a git worktree of its own on a `ghost/` branch,
so jobs that write never share a checkout. On your own model as many run at once as its server carries, six at first;
on a plan's model three. When a model is full, a job takes the next one of its chain that has room, or waits, and the
Lead says why and about how long. What you asked for goes first in the line; private work never leaves your own models.

<picture>
  <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="docs/media/fanout-dark-still.svg">
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/media/fanout-light-still.svg">
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/fanout-dark.svg">
  <img src="docs/media/fanout-light.svg" width="100%" alt="A ghost session on the left and ghost ctl sessions.list on the right. The Lead makes three delegate calls in one reply; the list shows the Scout on local, the Researcher on chatgpt-small and the quick Builder on local-coder, all three working at once, then all three idle. The Builder's answer comes back to the Lead with its worktree and branch, and the Lead says all three answers are back.">
</picture>

<p align="center"><sub>Scripted model, real OpenCode: from ghost's contract rig. The Researcher's chain is set to start at chatgpt-small in <code>ghost.json</code>.</sub></p>

### 🚚 Hand a session to Codex or Claude Code

Export a ghost session, import it elsewhere, or go straight across. Each move keeps a bundle with the
history and a brief, and masks secrets first.

<picture>
  <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="docs/media/move-dark-still.svg">
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/media/move-light-still.svg">
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/move-dark.svg">
  <img src="docs/media/move-light.svg" width="100%" alt="ghost export writes the session out as a Codex session and prints the command to resume it; ghost import brings that Codex session into Claude Code and prints its resume command; ghost bundles lists the two saved bundles.">
</picture>

### 🌀 A run going in circles gets stopped

The same shell call three times in a row, and ghost steps in: say what you expected, then try something
else or report what blocks you. An unproven "tests pass" gets the tests run the same way.

<picture>
  <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="docs/media/guard-dark-still.svg">
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/media/guard-light-still.svg">
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/guard-dark.svg">
  <img src="docs/media/guard-light.svg" width="100%" alt="A ghost session in the terminal. The Builder runs the same shell command three times. ghost steps in with: you have made the same shell call with the same input 3 times in a row; say what you expected, then try a different approach, or stop and report what blocks you. The model then changes approach.">
</picture>

<p align="center"><sub>Scripted model, real OpenCode: from ghost's contract rig.</sub></p>

## How it compares

ghost is a layer on OpenCode, not a fork: everything OpenCode does, ghost does. What ghost adds:

| | What ghost adds |
| --- | --- |
| 🧭 **Models** | 21 jobs, each with a chain of roles you map to your own models and plans |
| 🔀 **Usage limits** | Moves to the next plan by itself, and back after the reset |
| 🖥️ **Your computers** | Jobs spread over several machines' models; one goes off, the session moves to another and back |
| 🌀 **Loops** | Redirect, then a stronger model, then a pause for you |
| ✅ **Claims** | "Tests pass" checked against the checks really run |
| 🚚 **Other tools** | Sessions move to and from Claude Code and Codex |
| 🛡️ **Other people's repositories** | Their own agent settings can run programs: ghost shows them and leaves them out until you say yes ([how](docs/reference.md#a-repositorys-own-settings)) |
| 🧳 **Your settings** | Kept apart: an OpenCode you already use keeps its own, and each running ghost keeps its own |
| 👻 **Its own look** | A theme for dark and light terminals, the crew by name with a mark each, and who pays for every answer ([how](docs/reference.md#how-ghost-looks)) |

Honest limits: Windows isn't supported yet, and rungs marked `CC:` are skipped unless you connect your own Claude
Code ([docs/claude-code.md](docs/claude-code.md)).

## ⚙️ Config

Everything lives in `~/.config/ghost-shift/ghost.json`, and all of it is optional.

```json
{
  "gateway": { "url": "https://your-gateway.example/v1", "key": "keyring" },
  "models": {
    "local": "qwen3:8b",
    "local-coder": "qwen3-coder:30b",
    "chatgpt-main": "gpt-6.2-sol"
  },
  "fallover": { "chains": { "builder:quick": ["local-coder", "local"] } },
  "guard": { "mode": "stop_first" }
}
```

| To set | Use |
| --- | --- |
| The gateway | `ghost setup` writes `gateway`. `GHOST_GATEWAY_URL` and `GHOST_GATEWAY_KEY` override it for one shell |
| Your own ChatGPT or Copilot plan, or an API key | `ghost setup accounts` walks you through each and writes `accounts` (model names only; sign-ins and keys stay in ghost's own database) ([docs/accounts.md](docs/accounts.md)) |
| A private certificate authority | `ghost setup --ca /path/to/ca.pem` |
| More servers of your own, no gateway needed | `ghost setup --server desk --url http://desk:11434/v1`, or `ghost setup --scan` to find Ollama, LM Studio and vLLM on your network, writes `servers`. Keys stay in your keyring |
| Which model plays each role | `models`. A role with no entry is asked for by its own name; `"desk/qwen3:8b"` puts it on the server named desk |
| Rungs marked `CC:` (optional) | `claude`. `ghost setup --claude` lets them run on the Claude Code you installed and signed in to, the Lead's when your ChatGPT plan runs out; `--lead` puts the Lead on it first, `--account FOLDER` another plan of yours that takes over when one runs out. Off until you set it ([docs/claude-code.md](docs/claude-code.md)) |
| Plan and server fallback | `fallover`. `false` turns it off; `probeMs` says how often a server that is down is asked again |
| Loop guard and claim checks | `guard`. `mode` is `stop_first` (the default: stop at the first loop), `redirect` or `off`; `false` turns it all off |
| How many jobs run at once | By itself: what your own server carries (three to twelve), three on a plan's model; past that a job goes to its next model or waits. `delegation.maxChildren` sets one number for every model, `delegation.overflow: false` makes jobs wait for their first model ([docs/reference.md#the-jobs](docs/reference.md#the-jobs)) |
| A git worktree for each job that writes code | `delegation.worktrees` (on by default). `false` has the job work in the Lead's folder instead ([docs/reference.md#the-jobs](docs/reference.md#the-jobs)) |
| How long a claimed task lasts | `tasks.claimMs` (10 minutes by default). Anything the job's session does renews it, and a claim whose job went quiet is given back ([docs/reference.md#the-jobs](docs/reference.md#the-jobs)) |
| When a review goes heavy | `review.lightMaxLines` (150 changed lines by default). Past it the Reviewer runs the checks and the Risk Reviewer is asked too ([docs/reference.md#the-jobs](docs/reference.md#the-jobs)) |
| Continue a session on another of your computers, whole (optional) | `account.history: true` where it runs (ghost, Claude Code or Codex), then `ghost continue` on the other, signed in to the same account ([docs/reference.md](docs/reference.md#continue-a-session-on-another-of-your-computers)) |
| A Lead that runs commands, and monitors | `jobs`, e.g. `{ "lead": { "shell": "full" } }` (the hard denies stay); `monitor` sets how long a monitor runs ([docs/reference.md#long-waits-background-shells-and-monitors](docs/reference.md#long-waits-background-shells-and-monitors)) |
| Herdr's list of agents | On by itself in a Herdr pane; `"herdr": false` turns it off ([docs/herdr.md](docs/herdr.md)) |
| Tickets in your tracker (optional) | `ghost tickets setup` writes `tickets`: a ticket service and your company map ([docs/tickets.md](docs/tickets.md)) |
| Your instructions and skills from other tools | Read by default: AGENTS.md, CLAUDE.md, your own instructions file, and the Agent Skills of Claude Code, Codex, Copilot, Cursor and Gemini CLI. `ghost context` shows them; `context` turns parts off ([docs/context.md](docs/context.md)) |
| An Agent Plugin (skills and MCP servers in one folder) | `ghost install <folder>` copies it into ghost's folder, adds its skills to every session and its servers to `mcp` ([docs/context.md](docs/context.md#install-an-agent-plugin)) |
| MCP servers your jobs can use | `ghost mcp add <name> --url <url>` or `ghost mcp add <name> -- <command>` writes `mcp`; `ghost mcp auth <name>` signs in ([docs/mcp.md](docs/mcp.md)) |
| Your sessions in BRODEC (optional) | `account`. `{ "store": "https://sessions.example.org" }` says where your company's session store is; `ghost login` signs in to your Bromigos account and `ghost logout` forgets it; signed in, your Lead's builder calls are signed with this computer's key and count as your own asks ([docs/reference.md#your-sessions-in-brodec](docs/reference.md#your-sessions-in-brodec)) |

The roles, the jobs and every option: [docs/reference.md](docs/reference.md).

## ❓ FAQ

<details>
<summary><b>Do I need an account?</b></summary>

No. ghost works with a local model and no account of any kind. You need accounts only for the paid plans
you choose to connect.
</details>

<details>
<summary><b>Where does my code go?</b></summary>

Only to the models you connect. ghost sends no telemetry. Sessions, logs and bundles stay in your own
folders (`~/.local/share/ghost-shift` and `~/.local/state/ghost-shift`).
</details>

<details>
<summary><b>Can I keep a session away from my files and keys?</b></summary>

On Linux, yes: `ghost --sandbox` runs the whole session in a box with no home folder, no keys and no network of
its own, and brings its work back as a branch for you to look at. See [docs/sandbox.md](docs/sandbox.md) for what
it keeps out and what it doesn't.
</details>

<details>
<summary><b>I already use OpenCode. Will ghost change it?</b></summary>

No. ghost keeps its own OpenCode build, settings and session database. Your OpenCode keeps its own.
Two ghosts at once don't change each other either: each runs with its own settings file, which never
changes while it runs, so starting a ghost with other settings never touches a running session.
</details>

<details>
<summary><b>Which models work?</b></summary>

Anything behind an OpenAI-compatible endpoint: Ollama, LiteLLM, vLLM, or a provider's API. ChatGPT and
Copilot plans work through a gateway that signs in to them, such as LiteLLM. Several at once, too: name each of your
computers' servers in `servers` and put roles on them, with no gateway in between
([two computers, no gateway](docs/first-session.md#two-computers-no-gateway)).
</details>

<details>
<summary><b>What is Ghost Shift?</b></summary>

A separate project: ghosts that take tickets from your GitHub organisation and open pull requests on
their own. ghost is the tool you drive; Ghost Shift is the crew that works without you. See
[bromigos-org/ghost-shift](https://github.com/bromigos-org/ghost-shift).
</details>

## 🤝 Contributing

Issues and pull requests are welcome. Before you open one:

```sh
npm test                      # unit tests, about 10 seconds
node contract/run.mjs pin     # our plugins in a real OpenCode, about a minute
```

The code is plain JavaScript with no dependencies. The core packages never import OpenCode; only
`adapters/opencode` does. The layout and the rules are in [docs/reference.md](docs/reference.md).
`npm test` fails when a test leaves anything in its temp folder; `tempDir()` in `test/temp.js` makes one
that removes itself.

## Releases

ghost releases itself, so a merged change doesn't wait for someone to remember:

- **Every weekday morning** (8:00 Pacific standard time, 9:00 in summer), when something has merged since
  the last release, the release schedule tags the newest commit of main that is green everywhere (tests, the
  contract, the Mac) with the next patch version (`vX.Y.Z`). What landed after it goes into the next one. The tests run again on the tag (on a Mac too), and the GitHub Release is published
  with the package and its checksum; the version is the tag's. On bromigOS, `bromigos update` brings it a
  few hours later.
- **By hand**, a version pull request (`ghost X.Y.Z`, package.json only) still works: once it merges, its
  merge commit is tagged and released the same way.
- **The notes** are the merged pull requests' titles since the last release, grouped by what they touched,
  each linked; a title the privacy check refuses is withheld.

A day with nothing merged, or only checks, tests and this page, means no release that day. So does a red main or a
version pull request still open: to hold releases for a while, leave one open. To switch them off, and on again:
`gh workflow disable release-schedule.yml -R bromigos-org/ghost` (`enable`).

Nothing here needs a secret: the workflow's own token tags and starts the release.
The reason is in the run's summary and on the open issue labelled `release-schedule`. The workflows are
`.github/workflows/release-schedule.yml`, `release-tag.yml` and `release.yml`; the decisions and the notes
are `scripts/release.mjs`.

## Licence

MIT OR Apache-2.0, at your choice ([LICENSE-MIT](LICENSE-MIT), [LICENSE-APACHE](LICENSE-APACHE)).
Third-party notices: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
