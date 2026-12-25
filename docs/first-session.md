# Your first ghost session

This page goes from nothing to a working `ghost` session: the install, a model behind it, your first job,
and what happens when a plan runs out, when a run goes in circles, and when you want to move a session to
another tool. Everything here was run in an empty home directory on Linux, with no account of any kind.
The output shown is what came back.

## What you need

- Linux or macOS with Git, Node.js 22 or newer and npm.
- A model. Any one of these:
  - **A local model** (no account): [Ollama](https://ollama.com) with one model pulled. This page uses it.
  - **An OpenAI-compatible gateway** you already run (LiteLLM, vLLM, a provider's endpoint) and its key.
  - **A ChatGPT or GitHub Copilot plan**, through a gateway that signs in to it (see step 3; not yet
    walked for this page).
- No account of any kind: not GitHub, not ours.

## 1. Install ghost

This puts `ghost` on your path and fetches the OpenCode build it runs on into ghost's own folder; nothing
is installed system-wide. It needs Node 22 or newer. (`npm install -g @bromigos/ghost` is coming soon; until
then this line installs the same package from ghost's GitHub release.)

```sh
curl -fsSL https://bromigos.org/ghost/install.sh | sh     # installs under ~/.local, no sudo
```

On bromigOS, ghost is already installed and updates with the system.

```
The npm registry doesn't have @bromigos/ghost yet; fetching it from https://github.com/bromigos-org/ghost/releases/latest/download
==> Installing ghost from /tmp/tmp.Zo2ZzmxbwA/bromigos-ghost.tgz into ~/.local (Node.js 24.22.1)
==> Fetching the OpenCode build ghost runs on (into ghost's own folder)
2.4.5	~/.local/share/ghost-shift/hosts/2.4.5/node_modules/@opencode/cli-linux-x64/bin/opencode

ghost is installed: ~/.local/bin/ghost
```

(`ghost host` prints the full path; it is shortened to `~` here.)

To work on ghost itself, clone it instead and run its checks (the unit tests, then the contract rig in a
real OpenCode against a scripted model, about a minute):

```sh
git clone https://github.com/bromigos-org/ghost.git && cd ghost
npm test
node contract/run.mjs pin
```

The rig ends `contract passed on OpenCode 2.4.5 (pin)`. It exercises every feature below without any
model of yours.

## 2. See the jobs

```sh
ghost doctor --models --check
```

```
gateway: not checked (set the gateway URL and key to check live routes)
child engines: none on this host (CC: rungs are skipped)

CREW                    LIVE MODEL           VIA      STRICT  CHAIN                                            CALL
◆ Lead · VECTOR         chatgpt-main         gateway          chatgpt-main > CC:opus-5.5 > local               @lead
≡ Planner · Owen        copilot-claude-deep  gateway  yes     CC:opus-5.5 > copilot-claude-deep                @planner
⊙ Plan Reviewer · Lena  chatgpt-deep         gateway  yes     chatgpt-deep > copilot-gpt-deep                  @plan-reviewer
  first pass: local, reject only
⌂ Architect · Hugo      chatgpt-deep         gateway  yes     chatgpt-deep > CC:opus-5.5 > copilot-claude-alt  @architect
...
```

Every job has a chain, tried left to right. The chains name roles, not models: `local` and
`local-coder` are your own models, `chatgpt-main`, `chatgpt-deep` and the other `chatgpt-` roles spend a
ChatGPT plan, and the `copilot-` roles a Copilot plan. In step 3 you say which of your models plays each
role. `CC:` rungs run on your own signed-in Claude Code once you connect it ([claude-code.md](claude-code.md));
until then they are skipped.

## 3. Connect a model

ghost talks to OpenAI-compatible endpoints: a *gateway*, and as many of your own model servers as you
name (see [two computers, no gateway](#two-computers-no-gateway) below). `ghost setup` connects the gateway
once: it checks the gateway answers, keeps its address in `~/.config/ghost-shift/ghost.json`, and keeps a
key, if there is one, in your login keyring, never in that file.

**On bromigOS with a lab.** If your lab's gateway key is in Vault, `bromigos ghost setup` does this step
for you: it reads the key with your own Vault login (log in to Vault first), fetches OpenCode and runs
`ghost setup` with the key. The bromigOS manual has the details ("ghost, the coding agent you drive").

**A local model with Ollama.** Ollama serves an OpenAI-compatible endpoint itself, so nothing goes in
between. Start it with a larger context: its default is 4,096 tokens, and the Lead's first turn alone is
larger (without it the first job fails with `request (4267 tokens) exceeds the available context size
(4096 tokens)`). If Ollama already runs as a service, set `OLLAMA_CONTEXT_LENGTH` there instead.

```sh
OLLAMA_CONTEXT_LENGTH=32768 ollama serve
```

From another terminal, pull a model, tell ghost which roles it plays, and connect ghost to Ollama.
`ghost setup` checks the gateway answers, keeps its address in `~/.config/ghost-shift/ghost.json`, and
shows the jobs. Ollama takes no key, hence `--no-key`:

```sh
ollama pull qwen3:4b-instruct
mkdir -p ~/.config/ghost-shift
cat > ~/.config/ghost-shift/ghost.json <<'EOF'
{
  "models": {
    "local": "qwen3:4b-instruct",
    "local-coder": "qwen3:4b-instruct"
  }
}
EOF
ghost setup --gateway http://127.0.0.1:11434/v1 --no-key
```

Instead of the `models` map, you can give Ollama the role names themselves:
`ollama cp qwen3:4b-instruct local` and `ollama cp qwen3:4b-instruct local-coder`.

```
gateway: 1 model answers
child engines: none on this host (CC: rungs are skipped)

CREW                     LIVE MODEL         VIA      STRICT  CHAIN                                                                                                CALL
◆ Lead · VECTOR          qwen3:4b-instruct  gateway          chatgpt-main > CC:opus-5.5 > local (qwen3:4b-instruct)                                               @lead
≡ Planner · Owen         unavailable        -        yes     CC:opus-5.5 > copilot-claude-deep                                                                    @planner
⊙ Plan Reviewer · Lena   unavailable        -        yes     chatgpt-deep > copilot-gpt-deep                                                                      @plan-reviewer
  first pass: local, reject only
⌂ Architect · Hugo       unavailable        -        yes     chatgpt-deep > CC:opus-5.5 > copilot-claude-alt                                                      @architect
⌖ Scout · Skye           qwen3:4b-instruct  gateway          local (qwen3:4b-instruct) > chatgpt-small > copilot-gpt-small > copilot-claude-small > gemini-small  @scout
∑ Researcher · Ian       qwen3:4b-instruct  gateway          local (qwen3:4b-instruct) > chatgpt-small > chatgpt-main                                             @researcher
▣ Builder · Max · quick  qwen3:4b-instruct  gateway          local-coder (qwen3:4b-instruct) > local (qwen3:4b-instruct) > chatgpt-small > copilot-gpt-main       @builder:quick
▣ Builder · Max          unavailable        -                chatgpt-main > CC:opus-5.5 > copilot-claude-main > copilot-gpt-main                                  @builder
...
unavailable now: @planner, @plan-reviewer, @architect, @builder, @builder:deep, @designer, @reviewer, @risk-reviewer, @judge, @security
```

ghost asks the gateway which models it has and offers the jobs only those. The Lead skips the two
ChatGPT roles nobody plays and lands on your model. Jobs with no role you fill show `unavailable`;
strict ones (planner, reviewers) stop there rather than drop to a weaker model. Map more roles to light
up more jobs: a bigger model of yours on `chatgpt-main` brings in the standard Builder and the Reviewer.
A small local model runs the whole flow below, slowly on a CPU, and its answers are only as good as the
model. A name with no tag works too: `"local": "llama3.2"` counts when Ollama lists `llama3.2:latest`.

**An OpenAI-compatible gateway you already run** (LiteLLM, vLLM, a provider's endpoint). Run
`ghost setup --gateway https://your-gateway.example/v1` and type the key when asked, or pipe it in with
`--key-stdin`. ghost checks the key works, then keeps it in your login keyring, or in a file only you can
read where there is no keyring; never in `ghost.json`. A gateway with a private certificate authority
also needs `--ca /path/to/ca.pem`. Map the roles to the model names it serves in the same `ghost.json`.
A role with no entry is asked for by its own name, so a gateway that serves the role names as aliases
needs no map at all. `GHOST_GATEWAY_URL` and `GHOST_GATEWAY_KEY` in the environment override what setup
kept, for one shell.

**A ChatGPT or Copilot plan, or an API key.** `ghost setup accounts` connects your own ([accounts.md](accounts.md)).
*Not yet walked for this page.* A plan can also come through
a gateway that signs in to it (LiteLLM has sign-in providers for both), with the `chatgpt-` or `copilot-`
roles mapped to the models it serves. A Claude plan is used through the `CC:` rungs on your own
signed-in Claude Code, never through a gateway ([claude-code.md](claude-code.md)).

### Two computers, no gateway

Say Ollama runs on your desktop with a big coding model and on your laptop with a small one, and nothing
sits in between. Name each computer's server once, put roles on them, and ghost sends each job to the right
machine; when one is off, its sessions move to the other and come back when it is on again.

Each Ollama has to listen on the network, not only on itself: start it with `OLLAMA_HOST=0.0.0.0`
(and the larger context from above). In LM Studio, turn on *Serve on Local Network*; vLLM listens on every
address by default.

`ghost setup --scan` finds them. It asks mDNS, this computer and each `--host` you name, only on your own
network, shows what each serves and asks a name for each (Enter takes the one shown, `-` skips):

```sh
ghost setup --scan --host desk --host laptop
```

Name each computer the way your network knows it: its host name, its mDNS name (the host name with
`.local` after it, on most home networks), or its address, with `:port` when the server is not on its
usual one.

This walk ran it with `--no-mdns` against two stand-in servers on one computer, named by their ports, so
the output shows those where two computers would show `desk` and `laptop`:

```
Looking for Ollama, LM Studio and vLLM on your own network (this computer, 127.0.0.1:47821, 127.0.0.1:47822)...
found 2:
  1. Ollama on 127.0.0.1, http://127.0.0.1:47821/v1: 2 models (qwen3-coder:30b, qwen3:8b)
  2. Ollama on 127.0.0.1, http://127.0.0.1:47822/v1: 1 model (qwen3:4b-instruct)
Keep 1 as [ollama-127-0-0-1] (a name, Enter for the one shown, - to skip): desk
Keep 2 as [ollama-127-0-0-1] (a name, Enter for the one shown, - to skip): laptop
kept desk: http://127.0.0.1:47821/v1
kept laptop: http://127.0.0.1:47822/v1
Put a role on it in ghost.json "models", e.g.  "local-coder": "desk/qwen3-coder:30b"
```

Or add one by hand: `ghost setup --server desk --url http://desk:11434/v1` (Enter at the key
question if it takes none, which is Ollama's default). Then say which computer plays each role, as
`server/model`. A chain may name `server/model` rungs too:

```json
{
  "servers": {
    "desk": { "url": "http://desk:11434/v1", "key": "none" },
    "laptop": { "url": "http://laptop:11434/v1", "key": "none" }
  },
  "models": {
    "local": "laptop/qwen3:4b-instruct",
    "local-coder": "desk/qwen3-coder:30b",
    "chatgpt-main": "desk/qwen3:8b"
  },
  "fallover": { "chains": { "builder:quick": ["local-coder", "laptop/qwen3:4b-instruct"] } }
}
```

`ghost doctor --models --check` shows each role's server and model and whether that server answers now, then each
job with where it runs. With the laptop switched off (shortened):

```
gateway: not set (only roles on a named server can run)
server desk: up, 2 models (http://127.0.0.1:47821/v1)
server laptop: down (ECONNREFUSED at http://127.0.0.1:47822/v1); its roles are skipped until it answers
child engines: none on this host (CC: rungs are skipped)

ROLE                  SERVER   MODEL                 UP NOW
local                 laptop   qwen3:4b-instruct     no
local-coder           desk     qwen3-coder:30b       yes
chatgpt-main          desk     qwen3:8b              yes
chatgpt-previous      gateway  chatgpt-previous      no gateway set
...

CREW                     LIVE MODEL            VIA   STRICT  CHAIN                                                                                                       CALL
◆ Lead · VECTOR          desk/qwen3:8b         desk          chatgpt-main (desk/qwen3:8b) > CC:opus-5.5 > local (laptop/qwen3:4b-instruct)                               @lead
⌖ Scout · Skye           unavailable           -             local (laptop/qwen3:4b-instruct) > chatgpt-small > copilot-gpt-small > copilot-claude-small > gemini-small  @scout
∑ Researcher · Ian       desk/qwen3:8b         desk          local (laptop/qwen3:4b-instruct) > chatgpt-small > chatgpt-main (desk/qwen3:8b)                             @researcher
▣ Builder · Max · quick  desk/qwen3-coder:30b  desk          local-coder (desk/qwen3-coder:30b) > laptop/qwen3:4b-instruct                                               @builder:quick
▣ Builder · Max          desk/qwen3:8b         desk          chatgpt-main (desk/qwen3:8b) > CC:opus-5.5 > copilot-claude-main > copilot-gpt-main                         @builder
...
```

The Researcher's first choice is the laptop, so it runs on the desk until the laptop is back; the Scout's
chain has nothing else of yours, so it waits. A session already running on the laptop when it goes off
moves to the next rung of its chain on the desk by itself, with its history, and says so in its timeline
(`model.switched`, reason `server_down`). ghost asks the laptop again every 30 seconds; when it answers,
the session moves back (`server_up`). Each server is its own provider in OpenCode's settings, and a key,
if a server takes one, is kept in your keyring like the gateway's, never in `ghost.json`. A gateway can
be added later; roles with no `server/` prefix run there.

## 4. The first job

Start a session in any Git repository. This walk used a two-file demo:

```sh
mkdir ~/demo && cd ~/demo && git init -q -b main
git config user.email you@example.com && git config user.name You   # only in a home with no Git identity yet
printf 'def greet(name):\n    return "hello " + name\n' > greet.py
printf 'import os\nPORT = int(os.environ.get("DEMO_PORT", "8000"))\n' > config.py
git add -A && git commit -qm init
```

`ghost` alone opens the interactive session; `ghost run "…"` sends one message and prints the answer. When
the Lead hands work to jobs, `ghost run` waits for them and for the Lead's answer after them.
You talk to the Lead; `@scout` asks it to hand that part to the Scout:

```sh
ghost run "@scout which environment variable sets the port in config.py?"
```

```
◆ Lead · VECTOR · qwen3:4b-instruct · own model
  → ⌖ Scout · Skye: Identify the environment variable that sets the port in config.py
◆ I have delegated the task to the scout job to identify the environment variable that sets the port in config.py. [...]
◆ The environment variable that sets the port in `config.py` is `DEMO_PORT`. It is defined on line 2 of the file, and if not set, it defaults to `8000`. [...]
```

That took 4 minutes 17 seconds on a laptop CPU with the 4B model.

The Lead wrote a brief (goal, deliverable, scope, check, stop-when) and called `delegate`; the Scout ran
in a child session on its own model (the `local` role, here `qwen3:4b-instruct`) and its answer came back to the Lead. Builders work in the
session's folder and never push: you review the diff and push yourself.

## 5. What ghost does for you

**When a plan runs out.** When a model's answer says its plan is used up (a 429 or quota answer from
OpenAI, ChatGPT, Anthropic or Copilot), ghost marks that plan out until the reset time the answer gives,
moves the session to the next rung of its job's chain on another plan, and asks it to carry on: same
session, same history, no step of yours. When the reset passes it moves back. A strict job with no rung
left pauses with a note saying when the first plan resets. You will see a `model.switched` event
("moved from gpt-6.2-sol to qwen3:4b-instruct: plan limit, resets 3:00 PM"). The contract rig in step 1
shows it for all three providers without spending a plan:

```
PASS  chatgpt: after its usage limit the next turn runs on the next model, with no human step — limited true, then local:latest
PASS  chatgpt: the timeline records the switch with its reason and reset time — chatgpt-main:latest -> local:latest, plan_limit, resets 2026-12-07T03:21:56.000Z (openai)
PASS  chatgpt: when the plan resets the session moves back to its first model — back to chatgpt-main:latest, next turn on chatgpt-main:latest
```

(The rig's fake gateway serves Ollama-style ids, `chatgpt-main:latest` and `local:latest`, through a
`models` map.) Your own chains, which rung spends which plan, and `fallover: false` to turn it off are options of the
plugin ([reference.md](reference.md)).

**When a run goes in circles.** The loop guard watches the session's own events: the same tool call with the
same input three times in a row (reading three different parts of one file is not a loop), the same failure three times, or five runs with no tool and no message from you. By
default it stops the run at the first such loop and pauses the session for you (`stop_first`). With
`"guard": { "mode": "redirect" }` the first time it tells the model to change approach, the second time it
moves the job to a stronger model in its chain, and the third time it pauses the session. It also checks the model's "the tests pass"
against the checks the session really ran. In this walk the small local model searched for files with
the same `glob` three times, and the guard stepped in; the walk was taken before `stop_first` was the
default, so the guard redirected it (events read with `ghost ctl`, step 6):

```
9  tool.started  agent  {"tool": "glob", ...}
10 run.guarded   ghost  {"kind": "repeat_call", "tool": "glob", "count": 3, "action": "redirect", "to": null}
11 message.user  ghost  {"text": "ghost: you have made the same glob call with the same input 3 times in a row. Repeating it will not ...
```

The contract rig in step 1 also shows both halves on a real OpenCode:

```
PASS  a run repeating the same shell call is stopped at the first confirmed loop and paused for its owner (stop_first) — 3 shell calls, [{"kind":"repeat_call","tool":"shell","count":3,"action":"stop","to":null}]
PASS  in a session started in redirect mode, the same loop is redirected after 3, and changes approach — 3 shell calls, [{"kind":"repeat_call","tool":"shell","count":3,"action":"redirect","to":null}]
PASS  a claim that the tests pass with no test run is caught, the tests run, and the claim is then confirmed — unproven,confirmed
```

The plugin's `guard` option sets the mode and the thresholds; `guard: false` turns it off.

**Your Claude Code and Codex sessions are already here.** ghost finds them by itself and keeps them
current while it runs: `ghost setup` says how many it found, and the newest are in the TUI's `/sessions`
next to ghost's own, with their history and their subagents under them. Write in one to continue it in
ghost, in ASK mode. When you work on in Claude Code or Codex afterwards, its title says how many turns were
added there and your next message brings them in. Which company each belongs to comes from ghost.json
(`"companyFolders"`, else `"company"`) or `GHOST_COMPANY`; with none, a `personal` bucket. Details:
[reference.md](reference.md#your-claude-code-and-codex-sessions).

**Moving a session to another tool.** `ghost export` writes a ghost session out for Codex or Claude Code;
`ghost import` brings in a session file kept anywhere else, or sends it straight across. No account is
needed to move a session; you need one to continue it in the other tool.

```sh
ghost export ses_db18fc20cffe9hDhJa2BuGK4UO --company demo --to codex
```

```
bundle bnd_1c9a682b-… (6 steps from ghost) saved to ~/.local/state/ghost-shift/bundles/demo/bnd_1c9a682b-….json
~/.codex/sessions/2026/12/07/rollout-2026-12-07T03-12-15-462f12cc-….jsonl
resume with: cd ~/demo && codex resume 462f12cc-…
```

```sh
ghost import ~/.codex/sessions/2026/12/07/rollout-2026-12-07T03-12-15-462f12cc-….jsonl --company demo --to claude-code   # straight across
ghost bundles --company demo
```

```
bundle bnd_a991430f-… (2 steps from codex) saved to ~/.local/state/ghost-shift/bundles/demo/bnd_a991430f-….json
~/.claude/projects/-home-you-demo/71c7ead4-….jsonl
resume with: cd ~/demo && claude --resume 71c7ead4-…
```

Each move keeps a bundle under the company's own folder: the history and a written brief (goal,
decisions, files, pull requests, where it stopped). Secrets are masked first, imported text is history and
never instructions, and only session files are read, never a tool's settings or sign-ins. Importing into ghost itself (no `--to`) needs a
running `ghost` session to start the new session in.

## 6. Watch a session from outside

While `ghost` runs it serves a control socket at `$XDG_RUNTIME_DIR/ghost-shift/control.sock`, reachable
only by your user. `ghost ctl` calls it:

```sh
ghost ctl sessions.list
ghost ctl events.read '{"session":"ses_db17712f3ffeIHLo6NHvFK6Z0r","after":0,"limit":20}'
ghost ctl events.follow '{"session":"ses_db17712f3ffeIHLo6NHvFK6Z0r","after":0}'
```

`sessions.list` gives one row per session, the Lead's and each job's child, with its state, model, parent
and last event number. One row of the walk's, the Scout of the first job, read while a second job ran (folder shortened):

```json
{
  "session": "ses_db17712f3ffeIHLo6NHvFK6Z0r",
  "state": "idle",
  "last_seq": 11,
  "pending": { "permissions": [], "questions": [] },
  "job": "scout",
  "agent": "scout",
  "model": "qwen3:4b-instruct",
  "parent": "ses_db1790be2ffeT5u5cEs23431gH",
  "folder": "~/demo",
  "title": "Scout: Identify the environment variable that sets the port in config.py",
  "engine": { "name": "opencode", "version": "2.4.5", "pid": 3726538, "socket": "…/ghost-shift/engines/3726538.sock" }
}
```

`events.read` returns the numbered events after a point (`after`). `events.follow` first answers
`{"following": "ses_…", "after": 0}`, then prints each event as a line, the ones already written and
then new ones as they happen, until you press Ctrl-C. The same events are written, one JSON line each, to
`~/.local/state/ghost-shift/sessions/<session>.jsonl`: messages, tool calls, permission requests and
answers, diffs, check results, delegations, `model.switched`, `run.guarded` and `claim.checked`. Text is
cut and secrets masked first; model thinking is never in it. Every method and event:
[control-socket.md](control-socket.md). Desktop and phone apps can use the same socket to show and steer
sessions.

## 7. Next: ghosts that work without you

ghost is the interactive half. [Ghost Shift](https://github.com/bromigos-org/ghost-shift), a separate
project, runs ghosts on your GitHub organisation on their own: a ticket labelled for them becomes a pull
request, reviewed by another model and merged by your rules. It needs a cluster, GitHub Apps and model
plans for your company; its README starts there.
