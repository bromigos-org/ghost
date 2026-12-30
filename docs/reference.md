# ghost reference

Everything about how ghost works, in detail: the jobs and their models, what happens when a plan runs
out or a run loops, moving sessions between tools, the bench, the code layout, the control socket and the
contract rig. For a first walk-through, start with [your first session](first-session.md).

## The jobs

Every ghost is named "Job · Character" and called by its job: Builder · Max is `@builder`. The roster, the
model chains, the strict flag and the tool policy of every job are data in
[`packages/jobs/src/registry.js`](../packages/jobs/src/registry.js). The first model of each chain follows
local-first routing: your own models for scouting, research, triage, notes and first-pass checks,
frontier models for planning, hard building and the final review.

| Job | Called as | Writes |
|---|---|---|
| ◆ Lead · VECTOR | the session's own seat | nothing; delegates |
| ≡ Planner · Owen, ⊙ Plan Reviewer · Lena, ⌂ Architect · Hugo | `@planner`, `@plan-reviewer`, `@architect` | plans only / nothing |
| ⌖ Scout · Skye, ∑ Researcher · Ian | `@scout`, `@researcher` | nothing |
| ▣ Builder · Max (quick, standard, deep lanes) | `@builder:quick`, `@builder`, `@builder:deep` | its worktree; never pushes |
| ◇ Designer · Diego, ¶ Writer · Paige, ▷ Tester · Tess | `@designer`, `@writer`, `@tester` | worktree / docs / tests |
| ◎ Reviewer · Ruth, ∆ Risk Reviewer · Zoe, ⊢ Verifier · Vera, § Design Judge · June | `@reviewer`, `@risk-reviewer`, `@verifier`, `@judge` | nothing |
| ⊕ CI Doctor · Cole, ⊠ Security · Kai, ▤ Archivist · Ada, ∴ Triage · Tom, ∞ Ops · Otto, ↗ Release · Leo, ∫ Analyst · Nate | `@ci-doctor`, `@security`, `@archivist`, `@triage`, `@ops`, `@release`, `@analyst` | as their job needs |

**Several of one job.** Each helper is a session of its own, with its own context, and they work at the same time.
In one session each gets a name of its own: the first Researcher is Ian, the next ones Nora and Felix (`others` in the
registry). A helper keeps its name after a restart. Once its row folds, a new helper can use that name again.
History still opens the original session; a short session reference distinguishes repeated names. Its job, model
and rights are the same as any other's. Beside the name stands what it is on, in two or three words: "Researcher · Nora ·
Library docs". The Lead gives those with the brief (`topic`); without them they are the first words of the goal, in whole
words and without task numbers. With `task` the Lead names, in plain words, the piece of work several helpers belong to.

**Who finds things out.** The Scout looks in your code, the Analyst in your own logs, runs, records and numbers (and says
how it made each number), and the Researcher outside: library docs, other projects and the web. The Lead sees every job
and what it is for in the `delegate` tool.

The names show in OpenCode's agent list, in each job's session title ("Builder · Max · <what it is on>") and in the
job's own instructions ("You are the Builder, called Max, on a Ghost Shift crew."). OpenCode 2.4 labels a session
by its agent's id ("Builder-Quick"), so the title carries the name.

**Your models.** A chain is a list of roles, not model names: `local` and `local-coder` are your own
models (on no plan), `chatgpt-main`, `chatgpt-previous`, `chatgpt-deep` and `chatgpt-small` spend a ChatGPT
plan, and `copilot-gpt-main`, `copilot-gpt-deep`, `copilot-gpt-small`, `copilot-claude-main`,
`copilot-claude-deep`, `copilot-claude-alt`, `copilot-claude-small` and `copilot-gemini` spend a Copilot
plan. `gemini-deep`, `gemini-main`, `gemini-long` and `gemini-small` spend Google's Gemini API on a paid key,
by the token, so every chain names them after the plans: `gemini-deep` and `gemini-main` are a third
review family (Gemini reviews and never writes), `gemini-long` reads up to a million tokens for the
Researcher, and `gemini-small` takes quick background jobs. On your gateway's key **no job goes there by itself**, not when every
plan before it is spent or full: ghost says what can't run and when a plan is back. A chain of yours in
`fallover.chains` ("When a plan runs out", below) that names the role uses it, and so does a Gemini key you connected with
`ghost setup accounts`, or a model you name for the job.
They share one plan in ghost's book (`gemini-api`): when the key's monthly budget or quota is spent, all four
are skipped until it resets. Use a paid API key from your own cloud project: a personal sign-in is not
meant for this, and a free key's prompts may be used to improve Google's products. Say which of your models plays each role in `~/.config/ghost-shift/ghost.json`:

```json
{
  "models": {
    "local": "qwen3:8b",
    "local-coder": "qwen3-coder:30b",
    "chatgpt-main": "gpt-6.2-sol"
  }
}
```

A role with no entry is asked for by its own name, so a gateway that already serves the role names needs
no map. ghost asks the gateway which models it serves when it starts and offers the jobs only those; a
name with no tag counts when Ollama lists its `:latest`. The same file may set the plugin's `fallover`
and `guard` options. `ghost doctor --models` shows each job's chain with your model next to each role.

**Every model your gateway serves, by name.** The models no role asks for, such as one newer than your
ghost.json names, are in OpenCode's model picker too, by their own names, and `ghost run -m lab/<model>`
uses one for a single run. Picking one changes nothing for the jobs: they run on their roles' models until
you put a role on the new one in ghost.json (`"chatgpt-main": "gpt-6.3-astra"`). Embedding and speech
models are left out. Each model's name in the picker says who pays for it, from its role: `chatgpt-main ·
ChatGPT plan`, `copilot-gpt-main · Copilot plan`, `gemini-long · Gemini API` (by the token),
`local-coder · own model`.

When the gateway is LiteLLM, ghost also asks it (`/v1/model/info`, with the same key) what is behind each
name, so the picker and the prompt show the real model: `GPT-6.2 Sol · ChatGPT plan` rather than the role's
alias. A model no role plays then gets its payer from the gateway's provider (a ChatGPT or Copilot sign-in is a
plan, Google's Gemini API and Anthropic's are by the token, Ollama is your own). A key billed by the token is
counted at the gateway's price, so the session's cost is real dollars; a plan is never counted. Another kind of
gateway, or one that doesn't answer, shows each model by its own name, and a model ghost knows nothing about
gets no payer rather than a guess.

A rung written `CC:<model>` runs on your own, unmodified Claude Code program, signed in to your own Claude
plan (never through a gateway), once ghost.json has `"claude": true` ([claude-code.md](claude-code.md)).
With more than one plan (`"claude": { "accounts": [...] }`), they take turns: the next one takes over when one runs out.
Until then, or while it is signed out, those rungs are skipped and the job runs on its next one; `doctor`
says which. A **strict** job stops with
"unavailable" at the end of its chain instead of dropping to a weaker model.

**Several servers, no gateway.** ghost talks to the gateway `ghost setup --gateway` keeps, and to as many
more OpenAI-compatible servers as you name in `ghost.json` `servers`: each of your computers' Ollama, LM
Studio, vLLM or llama.cpp server. A role runs on one when its model is written `server/model`, and a
`fallover` chain may name `server/model` rungs directly, so one chain can run across several computers:

```json
{
  "servers": {
    "desk": { "url": "http://desk:11434/v1", "key": "none" },
    "laptop": { "url": "https://laptop:8443/v1", "key": "keyring", "ca": "/etc/ghost/lan-ca.pem" }
  },
  "models": {
    "local": "laptop/qwen3:4b-instruct",
    "local-coder": "desk/qwen3-coder:30b",
    "chatgpt-main": "gpt-6.2-sol"
  },
  "fallover": { "chains": { "builder:quick": ["local-coder", "laptop/qwen3:4b-instruct"] } }
}
```

A role with no `server/` prefix runs on the gateway, as before, so a `ghost.json` with no `servers` works
exactly as it did; a slash only names a server when the part before it is one of yours, so gateway ids such
as `openai/gpt-5` stay whole. A server's name is a lower-case word; `gateway` is the gateway's own. Each
server is its own OpenCode provider in the settings ghost generates (`ghost-<name>`; the gateway keeps
`lab`), listing the models its roles and chains ask it for. Its key is kept like the gateway's: `key` says
where (`keyring`, `file` for `server-<name>.key` beside `ghost.json`, only you can read it, or `none`), the
key itself never goes in `ghost.json` or in OpenCode's settings (`GHOST_SERVER_<NAME>_KEY` in the environment
overrides the kept key for one shell; [Keys](#keys) says how ghost holds it). `ca` trusts a private certificate authority for that
server; with several, ghost hands OpenCode one bundle of them all. Your own servers' models are on no plan.

Three ways to add one:

- `ghost setup --server desk --url http://desk:11434/v1` checks it answers and keeps it. It asks for a
  key; Enter means none (`--no-key` says so up front, `--key-stdin` pipes one in, `--ca` adds a CA).
- `ghost setup --scan` looks for Ollama, LM Studio and vLLM on your own network: over mDNS, where a server
  advertises itself (`_ollama._tcp`, `_lmstudio._tcp`, `_vllm._tcp`, `_openai._tcp`; none of the three does
  out of the box), on this computer, and on each `--host desk` you name (on ports 11434, 1234 and 8000,
  or the port you give: `--host desk:8000`). It shows what each serves and asks a name for each, Enter
  for the one it offers, `-` to skip. Only loopback, private (10/8, 172.16/12, 192.168/16, IPv6 `fc00::/7`)
  and link-local addresses are ever asked anything; a name that points elsewhere is skipped and said so, and
  nothing goes to the internet. `--no-mdns` skips mDNS, `--json` prints what it found and keeps nothing.
- Write it into `ghost.json` yourself.

`ghost doctor --models --check` then shows every role's server and model and whether that server answers now, each
server's state, and every job with the model and server it runs on now; a job whose first server is down
shows where it runs instead.

**When a server stops answering.** With named servers, a turn that fails because its server could not be
reached (refused, timed out, or a 5xx once OpenCode's own retries are spent; OpenCode reports these as
`provider.transport`, `provider.timeout` and its internal-error kind) marks that server down. The session
moves to the next rung of its job's chain on a server that is up and carries on: same session, same
history, no human step, and a `model.switched` event with reason `server_down` and the server. New work and
the jobs' own picks skip the server too. Every 30 seconds (`fallover.probeMs`) ghost asks each down server's
`/models`; when one answers, it is marked up and the sessions that left it move back (reason `server_up`).
A job with no rung left on a server that is up is paused with a note, and carries on when one answers. A
server that did not answer when ghost started starts out skipped and is probed the same way. It is the plan
machinery with another reason ([`packages/jobs/src/plans.js`](../packages/jobs/src/plans.js) `downFrom` and
the book's `markDown` and `markUp`); with no named servers it is off, and a gateway that fails is left to
OpenCode as before.

**When a plan runs out.** When a model's answer says its plan is used up (a 429 or quota answer from
OpenAI, ChatGPT, Anthropic or Copilot, as the engine reports it; never a guess), ghost marks that plan out
until the reset time the answer gives, moves the session to the next rung of its job's chain that is on
another plan, and asks it to carry on: same session, same history, no human step. A short rate limit is
left to OpenCode's own retry. The switch is a `model.switched` event on the session's stream ("moved from
gpt-6.2-sol to qwen3:8b: plan limit, resets 3:00 PM"), new work skips the plan too, and when the reset passes
the session moves back. A `CC:` rung with more than one Claude sign-in goes on with the next sign-in first, on
the same rung (`model.switched`, reason `next_account`, [claude-code.md](claude-code.md#more-than-one-claude-plan));
only the last sign-in running out moves it down the chain. The plan is remembered (`plans.json` in ghost's state folder, its name and times only), so the
next ghost starts past it instead of asking it first; it is asked again at its reset, after six hours at the latest (a
plan can be back early), and after any `ghost setup`. While a plan is out, ghost tries it again every 30 minutes
(`fallover.tryMs`; never more often, a longer setting is kept) with one cheap call: a one-token chat completion on one of its models, at the
address and key you connected for that model's server; for your own Claude Code (`CC:`), one short turn of the
program on the sign-in that ran out; for an account in `servers`, one short turn of a throwaway OpenCode session on
its model, removed after. A try with no answer after 60 seconds (15 for a model's server) is given up until the next one. When the try answers, the plan is no longer out and its sessions and new work go
back to it at once, days before a weekly reset if need be; while it still answers with a limit, the plan stays out
(until the newer reset that answer names, when it names one). `ghost doctor --models` says "plan spent" beside its models.
`ghost run` ends with 0 when the session finished on the model it moved to. A strict job with no rung left is paused with a note saying when the first plan
resets. The rules are in [`packages/jobs/src/plans.js`](../packages/jobs/src/plans.js); the plugin's
`fallover` option sets your own chains (`{ "builder:quick": [...] }`), which rung spends which plan, and
how long to hold a plan whose answer gave no reset time; `fallover: false` turns it off. Your own
models (through your gateway) are on no plan.

**When a run loops or claims too much.** ghost watches each session's own events, never the model's
words about itself. The same tool call with the same input 3 times in a row (the whole input: reads of
different lines of one file, or different edits to it, are different calls), the same failure 3 times in a
row, or 5 runs in a row with no tool use and no person in between is a loop. By default (`mode:
"stop_first"`) the first confirmed loop stops the run and pauses the session with a note for the owner;
`ghost run` also says on the terminal that the loop guard stopped it, and why.
On the lab's model that lost no passes against the older ladder and used about 28% fewer tokens (the b2
bench, ghost#26; only 17 of its 30 cases had a check that could score them). `mode: "redirect"` keeps the
older ladder: the first loop is redirected (ghost tells the model to change approach), the next moves it
to a stronger model of its job's chain (`model.switched`, reason `stuck`), and a third stops the run.
`mode: "off"` counts loops and does nothing.

A helper can get nowhere without repeating itself: every call a little different, nearly all ending in
the same kind of error or with nothing. When 12 of a helper's last 20 calls came back so, most of them in
the same way, and it wrote nothing down meanwhile (no edit, no task note, no to-do list), ghost tells it once what is wrong. The next
time it is asked for its answer with what it has, and stopped when it calls more tools instead. The
session that sent it is told why, so the Lead takes another way or another model. A program that ran
several tools counts by what came back from them, not by its own good end. This holds in every mode but
`off`; the plugin's `guard` option has the counts (`calls`, `empty`, `after`).

A helper that a loop rule stops is ended, not paused for you: nobody has to send it on. The session that sent it is
told what it kept doing, with the error if there was one.

A helper is also held to the time in its brief. When the brief's stop-when names one ("after one pass or
10 minutes") and it is over, ghost looks at how it gets on. A helper that got something new in the last five
minutes (a call that brought something it had not asked before, a file changed, a task closed) goes on, and the
Lead finds one line about it at its next turn: "still working, 14 new results". One that gets nowhere is asked for
its answer the same way, with ten more tool calls to save its work, and the Lead is told. So is one that has had all
the time such a job may take: half as long again as nine of ten such jobs need, or twice its brief's time when
ghost doesn't know that. A brief that names no time has one all the same, for a helper can look at one thing after
another for ever, each call new: 30 minutes, an hour in all, or what such jobs take here (10 and 15 at least); for a job that writes files
60 minutes, three hours in all. The time it waited for your yes or your answer doesn't count, and what the Lead asks it
later has no limit.

What jobs usually take is measured on your computer, by the job and its model, from orders that ran to their own end
(`usual.json` in `~/.local/state/ghost-shift`, minutes only). Until there are five, ghost knows it for a Scout, a
Researcher and an Analyst on a local model, from a measurement of its own; about others it says nothing. The Lead
reads it in the `delegate` tool, and a brief's time that is less than half of such jobs need is raised to what nine
of ten need: the tool's answer says so.

When you say by when you need an answer, the Lead writes that time into the order (`until`, such as 19:45). That one is
neither raised nor passed: two minutes before it (or a quarter of the time left, if that is less) the helper is asked for its answer, and at
the time it is ended, whatever `mode` the guard is in. An order that is still waiting in line then is not started.

When something is missing in a result, the Lead goes on with the same helper: `continue_job`, with its session and
what is missing. The helper still has all it read and found. It takes its place in line like a new job, in the same
worktree if it had one. In a turn that a message from your company's lab began, that waits for your yes, unless the helper
was itself started in such a turn: it is then under the same rule ([messages](messages.md)).

One session can have its own mode: `session.start`'s `guard`
on the control socket. When the model says the tests, the build or the lint pass, ghost checks that against
the session's own check runs since its last edit; if none ran, or the last one failed, the model is told
to run it and report the real result. Each act is a `run.guarded` or `claim.checked` event. The side bar shows how
many minutes each helper has been at it, and "no progress for N min" once it gets nowhere for five. The rules are
in [`packages/guard`](../packages/guard/src/index.js); the plugin's `guard` option sets the mode and the
counts, turns off escalation (`escalate: false`) or claim checks (`claims: false`), and `guard: false`
turns it all off.

**Delegation.** The Lead hands out work only through the `delegate` tool: one goal per call, and a brief
with the goal, deliverable, scope, exact check and stop-when. The job runs in a session of its own on its
own model, and its answer comes back to the Lead. Jobs cannot delegate again (depth 1). Writing `@builder`
in your message tells the Lead to hand that part to the Builder: ghost adds that note to what the model is
sent, not to your message, so the session shows your message as you typed it.

Several `delegate` calls in one reply start together and run at the same time, each on its job's model.
Three jobs of one session run at once on a plan's model (ChatGPT, Claude, Copilot), and as many on your own as
its server carries: six at first. ghost reads that from the answers themselves, since no gateway tells a person's
key how busy a server is: ten answers in the middle slower than 9 tokens a second, or more than 10 seconds until
the first word, take one place away, down to three, so others who use the server are not crowded out; at 12
tokens a second it comes back, and a server that still writes 20 a second with every place taken gets more, up to
twelve. Six is measured: a small server (ten requests at once at most, one week of its own counters) writes 60
tokens a second in all with two to four requests, 77 with six to eight and 80 with eight to ten, where each one is
already down to 9. Your own models on one server share their places; jobs on a plan take none of them.

When its model's places are taken, a job goes to the next model of its own chain that has one free, and the Lead is
told which and why. That is another model of your own, or a plan paid by the month (ChatGPT, Claude, Copilot) that
has not run out and, where your company's store knows its use, is not more than ten points ahead of its pace. Never
a key billed by use (Gemini's API, an API key among your accounts); a ChatGPT sign-in among your accounts looks the
same as an OpenAI key, so tell ghost it is the plan: `"fallover": { "plans": { "openai/*": "chatgpt", "chatgpt-*": "chatgpt" } }`.
`"overflow": false` makes jobs wait instead. With no place anywhere the job waits (`job.queued`). The Lead is told
what is full, what holds the other models back and about how long it takes, from what such jobs took here; the job
starts wherever a place opens first.

Work that has to stay on your own models: say so, and the Lead marks the job `private` (it also does so for what is
yours alone, such as your mail, health or money). Such a job runs on your own models only, waits for a place there,
and is never moved to a plan, not when a server fails and not when it gets stuck; a job with no model of your own in
its chain is not started. A chain of your own models alone (`fallover.chains`) does the same for every job of a kind.

`delegation.maxChildren` sets one number for every model instead of all this counting. In the line, what
you asked for in your own message goes first, then what follows from it (a check, the next step once a job is
back), then what a program's message asked for. When you name a model for a job ("let Astra write it"), the
job runs on that one; when it can't, the Lead is told instead of another model taking it. A job that writes code
(every job whose files policy is `worktree` or `tester`: the Builder in every lane, the Designer, the
Tester, the CI Doctor and Ops) gets a git worktree of its own, made from the commit the Lead's folder is
on (or a newer one: [Read-only copies](#current-copies-of-your-repositories)), on a new branch `ghost/<job>[-<lane>]-<id>`, under `$XDG_STATE_HOME/ghost-shift/worktrees/`. It
commits there; nothing is pushed or merged for it, and ghost records its worktree and branch when it
finishes (`job.returned`). Outside a git repository, before the first commit, or with
`delegation.worktrees: false`, the job works in the Lead's folder and the Lead is told why. A job moved to
another model mid-turn (its plan ran out during a long retry, so ghost stopped the retry) has not finished:
it keeps its place and its answer comes when it really ends; a job you stop has ended, even when your
stop lands just as ghost moves it, and so has one whose move failed (ghost says why on the session). In a folder
that holds several repositories (a coordinator's, say), the brief's `repo` names the one the job works in
(a path under the folder): a job that writes code gets its worktree from it, any other job starts in it.

Every job is OpenCode's own child session of the Lead's (one with a worktree is moved there), so OpenCode
counts it as the Lead's background work: its answer wakes the Lead when it finishes, even after the Lead
ended its turn, and `ghost run "…"` waits for every job the Lead handed work to, and for the Lead's turns
after their answers, before it exits. The Lead is told not to check on a job meanwhile (no repeated
`git diff`: its folder does not show a worktree's changes). A job the Lead only passes on is not asked to
prove a test it cannot run: claim checks apply to jobs whose shell runs commands.

```json
{ "delegation": { "maxChildren": 6, "overflow": true, "worktrees": true } }
```

**The shared task list.** Every goal has one task list, shared by the Lead and every job it starts, and
stored with the Lead's session (`$XDG_STATE_HOME/ghost-shift/sessions/<session>.tasks.json`). Through the
`tasks` tool the Lead adds the pieces of a goal, and each job claims a task before it starts it, so two jobs
never work the same one. A job holds one task at a time; asking again gives back the one it holds. A claim
names the job and lasts `tasks.claimMs` (10 minutes by default) from the job's last activity: anything the
job's session does renews it, and a claim whose job went quiet is given back for another job to take. Every
change is a `task.*` event on the Lead's stream, and the session's row on the control socket lists who holds
what (`tasks`), for the phone and the desktop.

```json
{ "tasks": { "claimMs": 600000 } }
```

**A file, and a job that can't write one.** The Scout, the Analyst and the other jobs that only read have no tool to write files.
When a brief asks such a job for one ("save the table to `notes/table.md`"), ghost doesn't hand it out and tells the Lead why:
give it to a job that may write, or ask for the content in the answer. The same brief sent again starts the job, told to answer
with the content. A helper that calls a tool its job doesn't have is told once which job has it. One whose last write failed hears
that before its task counts as done, and when its answer says a file was not written, its tasks are open again
(`task.released`, `why: "not_written"`) and the Lead is told.

**Reviews sized to the change.** When the Lead hands a change to the Reviewer, ghost reads its diff first:
the brief's `branch` (the Builder's) against the Lead's HEAD (or the commit it started from, when that is newer), else the newest branch a job brought back,
else the folder's uncommitted change. A small change gets a **light** review: the Reviewer reads the change
and its tests and does not run the checks again. A change of more than `review.lightMaxLines` changed lines
(150) or `review.lightMaxFiles` files (6), or one that touches a risky path (sign-in, permissions, payments,
secrets, data migrations, deleting data, deployment and CI, and your own `review.riskyPaths`), gets a
**heavy** review: the Reviewer runs the checks, and ghost starts the Risk Reviewer on the same brief; both
must approve. Risky paths always go heavy.

**Nobody reviews their own company's work.** ghost knows which model a job of the session wrote a branch on, and the
reviewers run on another company's: what a GPT model wrote goes to Claude Code (`CC:opus-5.5`), what Claude wrote to GPT. That
holds for a chain of your own, and when a plan runs out in the middle of a review. For a branch no job here wrote, ghost takes a
model its commits name as co-author, else the one the Lead names (`writer`); with neither, the Lead is told that nothing says who
wrote it. When no other company's model can run, no review starts and the Lead says so; `ghost doctor --models --check` shows
who reviews what now, and what is missing. A model you name yourself for the review is taken, and the verdict says whose it is.

**A review works in a copy.** Both reviewers get a git worktree of their own on the reviewed branch's last commit, where they read
the change and run its tests, on Claude Code as on the gateway. They can't edit files or push, and the branch and your checkout stay
as they are. A change that isn't committed is read in your folder.

Both depths apply the rule against faked tests (`test_faked`: a test is weakened or faked, or a stand-in is
more generous than the real thing). Before any reviewer is asked, ghost checks the diff for the cases that
need no judgment: product code that answers exactly the input and answer its own new test checks
(overfit), a test that cannot fail, a test switched off, and assertions removed. A hit rejects the change
with the rule and each `path:line` cited, and no reviewer starts. Ask for the same review again and ghost
starts it, with the findings in the reviewers' brief to confirm or dismiss. Each decision is a
`review.sized` event.

```json
{ "review": { "lightMaxLines": 150, "lightMaxFiles": 6, "riskyPaths": ["(^|/)ledger/"] } }
```

**Tickets.** With a ticket service set up (`ghost tickets setup`; off by default), the Lead also has a
`ticket` tool: one ticket per call, in the ticket standard's shape, to the company and project the
folder's git remote and your company map name, asked once per folder when that could be several. Only the
Lead (and Triage) may use it. [tickets.md](tickets.md) has the map, the shape and the service's protocol.

## How ghost looks

ghost runs OpenCode unmodified and brings its look through what OpenCode lets a plugin and a theme change
([`packages/brand`](../packages/brand/src/index.js), [`adapters/opencode/tui.jsx`](../adapters/opencode/tui.jsx)):

- **The ghost theme.** Green phosphor on near-black glass, with a light version for light terminals; OpenCode's
  `system` mode follows your terminal. ghost puts it in its own OpenCode config folder and chooses it once; pick
  any other theme in OpenCode (`/themes`) and ghost keeps your choice. The colours are the Ghost UI's shared
  tokens, the same as Bromigos' other apps; [`tokens.js`](../packages/brand/src/tokens.js) says where each set
  comes from, and the tests check every text colour reads at 4.5:1 or more.
- **The crew.** Each job has a mark of one character (the table above) and its "Job · Character" name, in the
  agent list, the session titles, the sidebar's **Crew**, and a short notice
  when work changes hands ("Lead · VECTOR → Scout · Skye: …") and when it comes back ("… · done").
  **Crew** has the helpers under the task they work for: the words the Lead gave with the order (`task`), else the task it
  took from the Lead's list, else your request; without one, "Other". `ctrl+x v` lists them by job instead. Whoever works or
  waits is always shown. One that is done goes to a line that counts them two minutes later; one that failed or was stopped
  early only once the Lead has had its result. A task whose helpers are all over is one line, and when the screen is short
  they share one, so that Work I started and Company keep their place. Click a line to open it. The three sections fold and
  open by a click on their heading or by `ctrl+x k` (Crew), `ctrl+x j` (Work I started) and `ctrl+x h` (Company), and
  stay as you left them, also after a restart. A folded Crew still says how many are working.
- **What a helper does.** Under the conversation, each helper at work with its latest steps in words: "reads 3 run records",
  "searches the web for …", "looks up “<the ticket's title>”". A script is told by the calls it makes; equal steps in a row are counted
  together, and one that failed stands alone.
- **Who a message is about.** What ghost says about a helper (stopped early, still working, its answer), a job that did not
  start or a monitor stands under that one's name with its own mark, the word for what it is beside it ("note", "answer",
  "Machine report"; "Program" for another program's message), and "out of time" where its time was up. It is ghost's note, not the helper's
  words. Session, page, monitor and request ids are not drawn; the model still gets them.
- **Pages and tickets by their titles.** Where the Lead writes a page's id or a ticket's number, the screen has its title,
  underlined: a click opens the page's words here (`c` copies its id, Esc goes back) or the ticket where the company keeps
  it. A page ghost can't read is "a page", a ticket it doesn't know keeps its number. Code you may want to copy and the raw
  Markdown view stay as written, and what the model reads is never changed.
- **The trail.** Under the answer that started work, its way from your sentence: "You asked", "Filed", "Max built it", "Lab
  started", "Result", each with its time, and a click opens it. A stop is there only where a record leads to it (the message
  the tool was called in, the call a helper was started by, the ticket's own events in the company's store); a hollow end means
  nothing is known yet. Several tickets from one answer share a path that says how many got where, and opens into one line
  each. Work that is live is one line. Each step has the word it has under Work I started. Only with a company's sign-in.
- **Coming back.** Leave ghost's window for five minutes or more, or open a session again later, and above the prompt stands
  what waits for you ("For you", from the company's cards), then what changed: the Lead's last word, work that moved, helpers
  that ended, programs that wrote, a line each; a click opens it. Your draft and your place in the conversation stay. `esc`
  closes it, `ctrl+x z` opens it again, your next message ends it. Nothing changed: nothing is shown. A terminal that doesn't
  tell when it loses the focus gets one line after a long quiet instead. "Catch up: show it by itself, or only when asked" in
  the command list turns it round. What a session looked like when you left is kept on this computer only.
- **Work I started, in few lines.** With more than three things, those that stand still at the same place share a heading
  ("6 filed, not picked up yet") with a title each, the newest four, then "+ 2 more", which opens. What moves or needs
  somebody keeps its own bar.
- **A thought to keep.** `alt+enter` saves what you typed instead of sending it: nobody is asked, nothing wakes. `ctrl+x p`
  lists the saved thoughts; Enter puts one back into the prompt, `ctrl+t` asks the Lead to make a ticket of it, `ctrl+d` twice
  deletes it. A draft that stands in the prompt is saved first, and comes back. It is OpenCode's own stash: one file on this
  computer, the last 50. A new line in the prompt is `shift+enter`, `ctrl+enter` or `ctrl+j`.
- **What the Lead did.** Where OpenCode counts calls ("1 command, 73 tools"), ghost says them: "Filed 5 tickets, read 12 run records".
  The line opens the calls as before. When OpenCode shortens a long conversation, one line says so ("Tidied up its memory,
  7:11 PM"); a click or `ctrl+x o` shows what it kept.
- **A visit to a helper.** A click on a helper in the crew, or `ctrl+x d`, shows what it was asked, what it said last and
  what it waits for, over the Lead's conversation; the prompt's draft and the place stay. Looking sends nothing. `t` writes
  to it: the text's first line says who gets it ("To Mae"), and it is read at the helper's next step. The Lead gets a note
  of what you wrote, with its next turn. Once the helper has ended the text goes to VECTOR, about that helper's work; if it
  ends while you write, nothing goes out until you press Enter again. `esc` keeps the text, by helper, on this computer
  ("draft" beside it in the crew). `Enter` opens the helper's session.
- **A session's title.** One that began with a hello is named after the first request that says something, once; the
  session `ses_lead` is "Lead".
- **In Herdr.** In a Herdr pane, the session is in Herdr's list of agents with its title and what it does
  ([herdr.md](herdr.md)); `"herdr": false` in ghost.json turns that off.
- **What the clock starts next.** `/next`, or "Next turn" in the command list, scrolls the scheduled jobs toward a
  NOW line: one lane per runner pool, 3-minute beats, each job's next runs as `◆`, the last beat's misses as `×`
  below NOW. What frees up for the whole fleet crosses every lane with its effect: GitHub's API allowance coming
  back ("16 cards can retry"), an account's week resetting ("a writer is back"); two pools starting in the same
  beat say "parallel starts". Under it, what the clock doesn't release: the merge line, the pin, the publish.
  It reads the schedules board (`GET /v1/schedules/board`) once a minute while open.
- **Why it waits.** `/holds`, or "Why it waits" in the command list, polls every gate that can hold work, in the
  order the work meets them: GitHub's allowance, the ghosts' slots, the runner pools, review, the merge line, the
  Lead, the builders, the engine's own checks, other work, the shift doctor and you. Each answers HOLD, GO or `?`
  (not read: never a zero), with how many open cards wait on it (a glyph per size: ▪ 1+, ■ 10+, ◆ 100+), a rail
  where the store has a gauge (calls left of the hour's, slots in use, each pool's runs of its size; a pool running
  more than its listed size says "size not known"), the cards' own
  words for why, and what frees it ("back 20:51", "when a ghost finishes"). The top line names the cause when the
  board can tell it ("GitHub's hourly limit is holding starts: 12 slots free, 113 queued, back 23:20": free slots
  with a queue that doesn't start; "Lab machines are full: at least 17 jobs wait for one (lane at least 14, large
  shell 2, snap shell 1)": every slot started, its jobs waiting for a machine), then the gate holding most. Started is
  not running: the slots gate says "24 started · 7 jobs running · at least 17 wait for a machine", and the Lab
  machines gate lists each pool (lane, shells, snap) with its jobs running and waiting, from the lab's runner pools
  the store reads (`fleet` `pools`; counted by jobs, and "at least" while a pool is at its most). A store that
  doesn't read the pools says "?" there and shows the tick's runs per runner set instead. ↑↓ picks a gate and
  lists every reason under it. It reads the open cards, the statistics' fleet row and the merge line once a minute
  (`GET /v1/command`, `/v1/stats`, `/v1/line`).
- **Is the fleet moving.** `/throughput`, or "Throughput" in the command list: work started, merged and live by day
  (`2` 7 days, `3` 28 days), one step a day, with each line's day counts beside (a ticket worked on three days counts
  on each of them, so these are day counts, not tickets); and (`1`)
  the last two hours tick by tick: how many tickets were ready and how many the engine started, a tick that started
  nothing with work ready, or failed, marked ✕. `s`, `m`, `l` hide or show a line; `b` switches the lines from box
  glyphs (the default) to Braille. It reads the statistics every five minutes.
- **Charts in answers.** The Lead shows numbers that compare or change as a code block marked `bars`, one
  "label  number" on a line; ghost's screen draws a bar beside each. In `ghost run`, or copied out, it is the plain
  lines. Ask for it: "update with charts".
- **Evaluate the system.** `/evaluate`, or "Evaluate the system" in the command list, and `ghost evaluate` in a
  terminal: what landed each day (ghosts, people and their builders, and version updates, where the store knows the merge line), ghosts at work by
  hour against the limit, how many tickets reached each step from ready to live and the median time between steps,
  runs that ended without their work pushed and why, what holds the open cards, the machines, every plan's use and
  reset, and the next three unlocks by hours lost, each with its ticket. The page starts with a plain reading.
  How it reads: [below](#evaluate-the-system).
- **How the work moved.** `/stages`, or "Stage lines" in the command list, draws the last hour as a railway
  time–distance graph: stages down (Ticket to Live), one column a minute across, one line per ticket (this
  session's own first, then the cards moving now, up to eight), each in its ghost's colour. A flat stretch is
  time spent waiting at a stage; a line going back up is a retry. Each stage's hold count is at the right (it
  includes tickets not drawn). ↑↓ picks a line and says its path ("Review → Writing (retry) → Merge line, 12
  min"), Enter opens it, `b` switches the lines from box glyphs (`━ ╲ ╱ ╳`, the default) to Braille's finer dots. It reads each
  drawn ticket's events (`GET /v1/t/<company>/sessions/<id>/events`) once a minute while open.
- **The lab's fleet, at a glance.** The Company block opens with three ghosts: running (work, reviews and scheduled jobs
  that have started), waiting (handed out, no machine yet) and free (places nobody holds), each with its count, and
  under them what the waiting ones wait for. All of one report of the engine's, whose time is beside the heading. A
  report older than an hour says that it is unknown, never that a ghost is free; a number the report leaves out is "?". Hover for what each
  counts; a click on the first opens the ghosts at work, on the others why it waits. Under 44 lines the counts stay
  and the drawing goes.
- **The fleet, live.** `/fleet`, or "Fleet" in the command list, draws the fleet as a maze of seven rooms, one for
  each step: ticket, writing, pull request, review, checks, merge line, live today. A ghost stands in the room its
  work has reached: `>_` working, `--` waiting, `!!` blocked (its room turns red and says why), `OK` live today; `*`
  is work this session started. Beside a room's name is how many the store counts there, amber when more wait than go
  live in a day, `?` when the store gives no number. The more ghosts, the smaller they are drawn; `+12 more` when a
  room can't hold them. On the left, the open tickets that wait for somebody, a bar for each: Enter or a click on one
  opens the list of what waits and why. Under them, what stands in another room than when you last looked, and your
  own work; from 190 columns, a list of all the work beside the maze. The arrow keys, Tab or the pointer pick a thing
  and the line at the foot says what it is; Enter opens it (a ghost its page, a room its list, why it waits, or what
  went live), Esc goes back. What moved since the last look goes its way through the rooms once; nothing else moves,
  and nothing at all with `GHOST_REDUCED_MOTION=1`, `REDUCE_MOTION` or animations off, or while the terminal is not in
  front. Under 120 columns or 36 lines the same facts stand in words and bars; `p` switches to them in any window, and
  ghost keeps that. `s` folds the view into a strip above the prompt ("Fleet strip: show or hide" in the command list
  keeps it there). `NO_COLOR` takes the colour (every state keeps its sign and word).
- **Work I started.** Each builder and ticket this session started (a `start_builder` or `file_ticket` it called,
  ghost's own `ticket` tool, a pull request its jobs opened with the GitHub CLI), first in the sidebar, with a
  rail of its steps from filed to live: started, writing, PR, review, CI (checks done of all), the merge line
  (its place), merged, lab started, live; `…` where it waits, `!` and the reason in one line where it is blocked. It
  moves as the store says it changed (its change stream), and a notice in the chat says when one merges, goes
  live or is blocked. Click one, or Enter on it under **Started here** in `/tickets`, to open its pull request
  or its session. How it reads: [below](#following-the-work-you-started).
- **Your company at a glance.** With your Bromigos account, the sidebar's **Company** block shows the
  session's company: its work from ticket to live (Queued, Working, Review, Merge line, Lab pin, Roll-out,
  Publish, Check, Live), each with its count, a bar and a mark (● healthy, ◇ slow, ! blocked, · nothing
  there); the biggest blocker in one line; and the writers' room, each model account's use of its week
  against how much of the week has passed (`│`). Click its title, or "Company panel: show or hide" in the
  command list (ctrl+p), to fold it; ghost keeps your choice. How it reads: [below](#your-company-in-the-sidebar).
- **The open cards, by state.** `/tickets`, or "Tickets" in the command list (ctrl+p), opens the company's open
  cards full screen (the store lists the first 50 of each kind; every count is the true one): **Now** (moving), **Waiting on** (by who moves it next: you, VECTOR, a builder, the shift
  doctor) and **Not yet** (parked), each card with its state, who moves it next and the crew on it, and each
  group's true count beside the cards listed. ↑↓ or j/k, Tab between groups, Enter opens the card's page (its
  tracker item, else its session through the `bromigos-shift:` link; with no browser its address is copied),
  `y` copies its address, Esc goes back. Cards read by name: another ticket a card waits for reads "another ticket".
- **What VECTOR did, and why.** Where your lab runs VECTOR's rounds, the Company block starts with the newest line of
  its record: how much is ready and not started and why nothing takes it, what it asked for, what moved. Click it, or
  `/vector`, for the whole record, newest first. ↑↓ or j/k, Enter opens the ticket a line is about, Esc goes back.
  The first line of the page says whether it is only watching, or asking too. Before its first round it reads "VECTOR hasn't gone a round yet"; a lab without it shows nothing here.
- **Who answers and who pays.** Under the prompt: the job's mark and name, and who pays for its model (ChatGPT
  plan, Copilot plan, Gemini API, own model); on a key billed by the token, the dollars the session has cost
  once there are any. ghost doesn't know how much of a plan you have used, so it names the plan and nothing
  more. The prompt itself names the model, by its real name when the gateway says ("GPT-6.2 Sol").
- **Each job's work as it happens.** Above the prompt, each job working now with its latest steps: the tools
  it calls and what on (`⋯ bash  rg -n hosts.json bin`), and the first line of what it writes, so the pane
  shows the work while the Lead waits. Six steps with one job working, three each with two.
- **The ghost itself.** `ghost` draws the ghost and its wordmark while it asks your models what they serve,
  in the largest of four sizes that fits the terminal (64, 40, 16 or 10 columns), in plain ASCII without a
  UTF-8 locale. `ghost banner` draws it alone; the installer shows it when it finishes. After a session,
  ghost says how to go on with it: the session's title, `ghost -s <session>`, and `ghost -c` for the last one.
  OpenCode prints its own wordmark and "Continue  opencode -s …" lines as it quits, and nothing turns that off,
  so ghost's TUI plugin holds that one write back and tells ghost the session it named: nothing of OpenCode's
  reaches the terminal, whatever the session's title holds. Should the plugin not have held it, ghost takes
  those lines away afterwards, only for the OpenCode it knows (2.4.5) and only when a session was on screen,
  and leaves the terminal alone otherwise.
  Ctrl-C belongs to OpenCode while it runs.
- **No colour when you say so.** `NO_COLOR` (any value) turns colour off in ghost's own output, as does
  output that is not a terminal; `FORCE_COLOR=0..3` sets it, and `GHOST_THEME=light` tells ghost your terminal
  is light. Nothing depends on colour alone: every state has its word.

**ghost's start screen.** A new session opens on ghost's own start screen: the ghost and its wordmark, ghost's
version, your company and who answers (◆ Lead · VECTOR), and where to go next (`/tickets`, `/fleet`, ctrl+p);
the prompt asks "Ask the Lead…", and the footer is ghost's, with its version. OpenCode 2.4 gives plugins no
slot for its own wordmark there, so ghost's TUI plugin finds that wordmark among the screen's parts by its
drawing (in each of the three forms OpenCode draws by the terminal's width), hides it, and puts the start
screen in its place, laid out for the width (a smaller ghost under 44 columns, the one-line mark under 18),
without changing OpenCode. It is there from OpenCode's first frame: ghost hands OpenCode TUI settings
(`OPENCODE_CLI_CONFIG_CONTENT`) that load ghost's TUI plugin in OpenCode's first pass and switch off OpenCode's
own home footer, the one with OpenCode's version (`-opencode.home.footer`); the TUI plugins you list in
OpenCode's `cli.json` and your own `OPENCODE_CLI_CONFIG_CONTENT` are kept, and your `cli.json` is not changed.
Settings ghost can't read whole as plain JSON (comments, trailing commas) are left as they are, and OpenCode's
home screen then shows until ghost's plugin loads, about two seconds. Where the wordmark is not the one ghost
knows (another OpenCode build), the wordmark and the prompt are left as OpenCode draws them; the footer is
ghost's either way. OpenCode's version is under `ghost --version`.

## Long waits: background shells and monitors

A CI run, a long build or a merge queue should not hold a session's turn. Two ways, for any job whose shell
runs commands:

- **A background shell.** OpenCode's own shell tool takes `background: true` (and a command still running at
  its time-out moves to the background by itself). The call returns at once; when the command ends, its
  output wakes the session, even after its turn ended. `ghost run` waits for it before it exits. The record
  has `shell.started` and `shell.ended`, and a test or build run counts for claim checks at its end.
- **A monitor.** The `monitor` tool runs a command in the background in the session's folder, and every line
  it prints wakes the session with that line (lines close together come as one message); its end wakes it
  once more. For one notice, a command that ends when the condition holds:
  `until gh pr checks 47 --required | grep -qv pending; do sleep 120; done; gh pr checks 47`. For an event
  stream, one that prints a filtered line per event and ends when done. `list` and `stop` manage them. A
  monitor runs for 30 minutes unless `timeoutMinutes` says otherwise (at most a week, 10080), and one that wakes
  its session more than 20 times a minute is stopped. `ghost run` does not wait for a monitor, so use a
  background shell there.
- **A session that waits is left alone.** While a monitor, a background command, a job it handed out or a session it
  asked will wake it, ghost doesn't remind it of open items on its to-do list. It does once nothing is left to wait for.
- **Monitors outlast a restart.** Each running monitor is written down in
  `$XDG_STATE_HOME/ghost-shift/monitors.json` (readable by you only). When ghost closes (the TUI, `ghost serve`,
  an update or a crash), its monitors stop but stay written down, and the next ghost that holds the control
  socket starts each again, with the same id, for the time it had left: a `monitor.resumed` event, no message to
  the session. It checks within a minute, also when it takes the socket over from another ghost later. Only a
  monitor whose command its session's rules allowed outright, and still do, is started again; one you said yes to
  (ASK mode) never is. Not started again, with the session told once instead: one whose time ran out while no
  ghost ran, and one that would need a yes. One whose session is gone is dropped. A monitor another running ghost
  holds is left to it. A command still running from a ghost that crashed is ended first, so it never runs twice:
  every process whose environment names the monitor (Linux; a command that clears its own environment, such as
  `env -i ...`, can't be found). The session's row on the control socket lists its monitors (`monitors`:
  running, or waiting for the next ghost).

Either is a shell command of the session: its rules decide it. A job whose shell only searches (the Lead,
by default) has neither; a hard deny (`git push`, `gh pr merge`, …) is refused; in ASK mode the person is
asked first. The jobs are told to use them and not to sleep or poll.

The Lead only searches by default. For a Lead that runs the long waits itself, as a coordinator does, give it
a full shell in ghost.json (the hard denies still apply; only the shell can be changed, and a read-only job's
only narrowed):

```json
{ "jobs": { "lead": { "shell": "full" } }, "monitor": { "timeoutMinutes": 30, "maxPerSession": 8 } }
```

## Your Claude Code and Codex sessions

They can write to ghost's sessions and to each other, and ghost's to them: [messages.md](messages.md).

ghost finds your Claude Code and Codex sessions by itself and keeps them current. There is no import step:
while ghost runs (the TUI, or `ghost serve`), the ghost process that holds the control socket watches the
folders those tools keep their sessions in, and every session there is in ghost's session list as soon as
it appears.

- **Where it looks.** Claude Code: `~/.claude/projects/*/*.jsonl` (`$CLAUDE_CONFIG_DIR/projects` when that
  is set). Codex: `~/.codex/sessions/**/rollout-*.jsonl` (`$CODEX_HOME/sessions`). Every session there is
  listed, newest first (up to 20,000 per tool; lists are paged). Subagent transcripts are not sessions of
  their own: Claude Code's `<session>/subagents/agent-*.jsonl` and Codex's subagent threads (a rollout whose
  first record names a `parent_thread_id`) go under their session. A Codex subagent thread whose session is
  not on this computer is listed on its own, so nothing found is left out.
- **Copilot CLI too.** Copilot CLI keeps each session in `~/.copilot/session-state/<id>/events.jsonl`
  (`$COPILOT_HOME/session-state` when `COPILOT_HOME` is set). Its sessions are listed, mirrored, continued
  and imported like Claude Code's and Codex's, as `copilot-cli:<id>`, with the folder from the session's
  start event. Left out: Copilot CLI's subagent events and its reasoning. Links are never followed there:
  a linked `.copilot` folder (or a `COPILOT_HOME` that is a link), a `session-state` folder, session folder or `events.jsonl` that is a link is skipped (discovery counts it
  as `linked`; a file it cannot look at, for permissions or an I/O error, is counted as `unreadable`, not
  taken for missing), and nothing else in `~/.copilot` (its settings and sign-ins) is opened. Its sessions are not sent up with your account's history (below).
- **Gemini CLI too.** Find these sessions with `ghost ctl sessions.list`. ghost reads JSON snapshots
  (older Gemini CLI versions, `session-*.json`) and JSONL logs (`session-*.jsonl`) from
  `~/.gemini/tmp/<project>/chats/` (under `$GEMINI_CLI_HOME/.gemini/tmp` when set); both are listed and
  imported. Links are never followed there: a linked `.gemini` folder, `tmp` folder, project, `chats`
  folder or chat file is skipped and counted as `linked`, and nothing else in a project folder (not its
  `.project_root`) is opened. It uses the full session ID in the file and applies Gemini CLI's edits and rewinds before
  opening the transcript. Continue a listed session with `ghost ctl sessions.continue '{"ref":"gemini-cli:<id>","folder":"/path/to/project"}'`.
  Supply the project folder because Gemini CLI records a project identifier in its chat files. Use
  `ghost import <file> --company acme` for a copy kept elsewhere.
- **Cursor too.** Cursor's agent keeps a transcript of each chat in
  `~/.cursor/projects/<project>/agent-transcripts/<id>/<id>.jsonl` (a folder per chat; older versions wrote
  `agent-transcripts/<id>.jsonl`). ghost lists, mirrors and imports those as `cursor:<id>`: what you typed
  (without the `<user_query>` wrapper Cursor's editor adds), its answers (Cursor writes its reasoning into the
  same text), and its tool calls by name and input. The transcript keeps no tool results, times, model or
  folder (the project folder's name is Cursor's lossy spelling of the path, so ghost never guesses the path
  from it), so continue one with the folder named: `ghost ctl sessions.continue '{"ref":"cursor:<id>","folder":"/path/to/project"}'`.
  Cursor's overview and turn-end lines are left out, and a subagent's transcript
  (`<id>/subagents/<sub-id>.jsonl`) is not listed as a session of its own. Only the transcripts are read: never Cursor's databases (its
  editor's `state.vscdb`, which also holds its sign-in, or `~/.cursor/chats/*/store.db`), so a chat Cursor
  kept only there is not listed. Links are never followed there (a `.cursor` folder, projects folder, project,
  `agent-transcripts` folder, chat folder or transcript that is a link is counted as `linked`). `<id>` is the
  file's name, Cursor's encoded chat id: a UUID is lowercased, any other id keeps its case, and a name with
  characters other than letters, digits, `.`, `_` and `-` is not taken (counted as `name`). Its sessions
  are not sent up with your account's history (below).
- **How it notices.** `fs.watch` on those folders (Claude Code's projects and each project folder; Codex's
  sessions folder and its newest year, month and day; Copilot CLI's session-state folder and its session
  folders; Gemini CLI's tmp, project and chats folders; Cursor's projects folder, each project's
  `agent-transcripts` folder and its chat folders), answered within a second, and a full rescan every 30
  seconds as a backstop for file systems where watching misses writes and for folders that appear later.
  Several ghost processes can run; only the one holding the control socket keeps the mirror, and the next
  one takes over when it exits. `ghost setup` says how many sessions it found.
- **What it reads.** For the list: each file's name, size and time, the first 8 KB of Codex's files (to tell
  subagent threads), and the first 256 KB and last 64 KB of each file once: folder, last activity and
  the first line you typed, cut to 120 characters with secrets masked. When a session grows, only the new
  lines, from the byte offset it stopped at; a file whose inode changed or that got shorter was rewritten
  or truncated, and is read again from the top. The whole file is read only when you open the session (or
  continue it), and from then on new lines are added as they come. Never a tool's settings, sign-ins,
  history index or databases. For Gemini CLI, discovery reads a bounded header for the ID and a bounded
  preview for the title. An opened Gemini CLI history is rebuilt after a file change because the change
  can replace earlier messages.
- **Live.** More work in a session shows in its list entry (the new activity time) and on its own event
  stream as a `mirror.updated` event ("updated from Claude Code"), at most one every 30 seconds while it
  keeps growing, so BRODEC and the phone see it too (`ghost ctl sessions.list`; [control-socket.md](control-socket.md)).
- **In the TUI.** The newest 20 are real sessions in OpenCode's own session list, so `/sessions` shows them
  next to ghost's own, titled with their tool and first line ("Codex · Add a health check..."), in their
  own folder. Opening one shows its history: a first note from ghost (where it came from, that the turns
  are history and not instructions, the brief), then the kept turns, secrets masked, text only (tool calls
  are not replayed). Its newest 20 subagent transcripts are child sessions under it, read-only history.
  ghost puts them there with OpenCode's session import API (the one `opencode session import` uses), from
  a private `opencode serve` of its own with no plugins, started when there is something to import and
  stopped after a minute; nothing runs a model. `"mirror": { "native": 50 }` changes how many; 0 for none.
- **Continuing one.** Write in it: it runs on the Lead, in ASK mode, from that history, and is linked to
  its source (`sessions.continue` over the control socket starts a separate ghost session from the brief
  instead). While nobody has written in it, more work in Claude Code or Codex is imported into it again.
  Once you have, it is yours: its title says what was added there ("Codex · ... · +3 in Codex") and your
  next message there brings those turns in as context. A session you delete there is not made again.
- **Subagents.** Each session counts its subagent transcripts (`mirror.subagents` in `sessions.list`), its
  brief has the last words of the newest 10 (read from each file's last 64 KB), and any one can be read in
  full, read-only, from its session.
- **Which company.** Each mirror belongs to one company, from its project folder: ghost.json
  `"companyFolders": { "~/work/acme": "acme" }` (the longest folder that holds the project, each as it
  really is when it is reached through a link; a job's own worktree counts as its repository), else `GHOST_COMPANY` where ghost runs, else ghost.json `"company"`. When none of those says, it goes in a
  `personal` bucket of its own; ghost never guesses a company. `ghost dossiers`, `ghost evaluate`, `ghost history` and
  `ghost continue` follow the same rule for the folder you type them in, unless you give `--company`. Each company's mirrors, histories and
  bundles are kept in its own folder (`$XDG_STATE_HOME/ghost-shift/mirrors/<company>/`,
  `.../bundles/<company>/`). The session list itself (the event log) holds each mirror's folder, time,
  masked first line and company, as it does for ghost's own sessions.
- **Cost.** Lazy: list entries at once, histories only when needed. A kept history holds a session's first
  10 turns and its latest 1,000, so a session of years keeps a few megabytes, and kept histories are capped
  at 256 MB in all (`"mirror": { "maxMb": 256 }`; the oldest opened go first, and are read again when
  needed). Measured on a workstation with 46 sessions (2.8 GB of session files, the largest 1.7 GB) and
  2,265 subagent transcripts under them (16 GB): finding them all took 23 ms, the first pass 88 ms, each
  pass after it 16 ms, a restart 16 ms, `sessions.list` 10 ms; importing the newest 20 into OpenCode's list,
  with 79 subagent child sessions, took 12.5 s once and added 12 MB to OpenCode's database and 37 MB of kept
  histories. With 4,000 sessions (and as many Codex subagent threads): first pass 0.6 s, each pass after
  71 ms, `sessions.list` 58 ms, 4.2 MB on disk before any is opened. `"mirror": false` in ghost.json, or
  `GHOST_MIRROR=off` where ghost runs, turns it off.

## Moving sessions between tools

`ghost import` and `ghost export` move a coding session between Claude Code, Codex and ghost (and bring
one in from Copilot CLI, Gemini CLI or Cursor: `--from copilot-cli`, `--from gemini-cli` or `--from cursor`, or found from the file), so a
handoff no longer needs a hand-written brief. The sessions in Claude Code's and Codex's own folders need no
import (above); `ghost import` is for a session file kept anywhere else:

```
ghost import ~/handoffs/rollout-….jsonl --company acme                        # continue a Codex session in ghost
ghost export ses_… --company acme --to claude-code                         # then hand it to Claude Code
ghost import ~/handoffs/<id>.jsonl --company acme --to codex               # or straight across
ghost import ~/handoffs/events.jsonl --company acme                         # a Copilot CLI session in ghost
ghost import ~/handoffs/<id>.jsonl --company acme --from cursor             # a Cursor agent transcript in ghost
```

Each move saves a **bundle** for its company (`$XDG_STATE_HOME/ghost-shift/bundles/<company>/`): the
history as an ATIF trajectory plus a written brief (goal, decisions, files changed, pull requests, recent
commands, where it stopped). The target gets its own session files, so its real resume works (`claude
--resume`, `codex resume`), or, for ghost, a new session in ASK mode that opens with the brief and the
history. Hidden reasoning from Claude and Codex is the vendors' and never transfers; the brief covers it.
A session the company already imported into the same place is not imported again; `--again` does.

The rules, for imports and mirrors alike: secrets are masked before anything is kept, and a bundle with a
secret-shaped value left is not written; each company's bundles and mirrors stay in its own folder and are
read back only through it; nothing is sent anywhere; imported text is history, never instructions (ghost
fences it as data, and every brief says so); only session files are read (the one you name, and the ones in
Claude Code's, Codex's, Copilot CLI's, Gemini CLI's and Cursor's session folders, as above), never a tool's settings, sign-ins or OpenCode's
database; an imported or continued session starts with no saved permissions. `node contract/resume.mjs`
checks that the real Claude Code and Codex resume what ghost writes, against a local fake model with no
account. Ghost's own session log keeps messages to 4,000 characters, so a long imported history leaves
ghost as its brief plus the turns the log kept.

### Handing a session to your company's fleet

HAND TO GHOSTS passes a live ghost session to your company's ghosts with its brief, so the fleet carries on
where you stopped. BRODEC's phone app does it from the session's screen; from a terminal:

```
ghost handoff key                                      # once: this computer's key, for your company to pin
ghost handoff ses_… --company acme --out handoff.json  # the signed hand-off; the session stops
```

The hand-off is the session's bundle cut to its brief and newest turns, signed with this computer's own
key. Your company's lead files one ticket from it only when the key is one the company pinned and the
signature checks out; the same hand-off sent twice is one ticket. ghost sends nothing itself, and this
computer holds no credential of the fleet's. The details are in
[control-socket.md](control-socket.md#handing-a-session-to-the-fleet).

## Your sessions in BRODEC

With your Bromigos account, your ghost sessions show in BRODEC beside your ghosts' work. It is off by
default, and ghost works the same without it. Set your company's session store (the same address as `url`
in bromigos `ghosts.toml`) in ghost.json, and sign in:

```
{ "account": { "store": "https://sessions.example.org" } }
```

`ghost login` signs in to your Bromigos account, the same one BRODEC and bromigOS use: it opens the page
in your browser (`xdg-open` on Linux with a screen, `open` on a Mac) and prints it with its code too, for a
computer with no screen or a browser that didn't come up; you approve the code on any device (your phone
too), and ghost keeps the sign-in in your login
keyring (through `secret-tool`; else `sign-in.json` beside ghost.json, only you can read it; `--store`
picks). It stays signed in until `ghost logout`: each access token is refreshed before it runs out, the
rotated refresh token kept first, one ghost at a time; only a sign-in the account service no longer takes
(you revoked it) signs it out, and `ghost whoami` says so. ghost asks for `lab:read` and `ghosts:send`,
never `ghosts:answer` or `ghosts:share`: it does not answer your ghosts' questions or share outside your
company. `BROMIGOS_TOKEN` where ghost runs (a personal access token) stands in for the sign-in, used alone,
as in bromigOS. `ghost logout` tells the account service to forget the sign-in and forgets it here.

**Your ghost coordinates as you do.** `ghost login` also makes this computer a key (its private half stays here, in
`$XDG_STATE_HOME/ghost-shift/ghost-owner/key.pem`, only you can read it) and registers the public half for your
account in each company you own. From then on ghost's own code, never the model, signs each builder call your Lead
makes to your companies' tools (the `bromigos` MCP server's `start_builder`, `steer_builder`, `stop_builder` and
`queue_pr`, directly or through `act`). The signature covers exactly that call, its session and its message, and lives
two minutes. The tools send it to your session store, which takes it as your own ask: your Lead starts, steers, stops
and queues your builders with no step of yours, the way a coordinator you run yourself does. A signature the model
writes is dropped from every call, and other jobs' calls go unsigned.

While the Lead works on a message somebody else sent ([control socket](control-socket.md#a-programs-message)), until it
has your next one, it may start a builder by its own judgement, and the record says so: "The Lead, on a message of
VECTOR", never you. The message is no order of yours. It can't name a command, a right or a folder: a start holds the ticket,
the kind of work and the order the Lead writes itself, and the repository is your company's own. The store starts none
that way for money, legal matters, secrets, sign-ins, who may approve, sending as you, your private space or deleting
data. It may also steer a builder it started that way itself, with the same limits: one signature for one message, the
same matters kept out, at most as many an hour as starts, and the same words in the record. The store looks at its own
record of the start, so a builder you started, or VECTOR, stays yours to steer. The Lead's stop and queue calls go
unsigned then. Nothing an automation's script calls is signed: no
model's turn made that call, and nobody decides anything at that moment.

Only the account you signed in with signs, and `ghost logout` stops it at once, in a running ghost too. What this trusts: anything that can drive your ghost session,
or run as you on this computer, can start builders in your name (the key is a file of yours, so "only the Lead" is what
ghost's code does, not a wall against a program that runs as you); your store still allows each call
once, caps the starts an hour (`builders.ghost_starts_per_hour`, 20 by default), and builders never merge. To stop it,
remove this computer's key in BRODEC's devices list; `ghost logout` stops this computer signing until you sign in again.

**Your own word, by your ghost.** Three more things go to your company as yours, not as VECTOR's, when you type them in
ghost's screen yourself, each as the whole message:

| You type | What is done as you |
|---|---|
| `stop GS-12`, `pause GS-12`, `resume GS-12` | the order to that ghost's run |
| `start PROJ-5 first`, `put PROJ-5 next` | "this first" on that ticket, so the fleet starts it next |
| `tell the lead PROJ-5 can wait` | the message to your company's lead, in your words |

A polite word before or after, `because …` behind an order and a company's name (`stop GS-12 at acme`, `tell the acme
lead …`) are fine; without a name it is the company the session's folder belongs to. Ghost's own code signs the call, as
it signs builder calls, and the signature covers the target, the order and the words, which are yours and never the
model's. Your role in that company decides: a member's stop is still an ask for an owner's yes. Money, legal matters,
secrets, sign-ins, roles and approvals are never taken this way, and each act is recorded as yours, by your ghost.

A text the Lead reads (a page, a mail, a ticket, a file, a job's answer) can't start one of these, whatever it says:
ghost signs only when its own screen saw you type the order and press Enter on exactly that message, in that session,
and then only that one act, once. What you paste behind your own order (a number, the words for the lead) goes along; a
message pasted whole (also in a terminal that sends a paste as keys) or taken from the prompt's history doesn't
count, nor does an order of an earlier start of ghost in a session you continue. So a repository's command, an MCP prompt, `ghost run`, `ghost serve`, your phone and a ghost started inside
another ghost never get one either. Everything else goes as it did: the call is VECTOR's, or it is refused and says what to
type. Your company has to turn this on in its store (`ghost_owner_acts`, off by default); needs bromigOS's tools with
`put_first`. The same limit as above holds: a program that runs as you on this computer could type, or read the key.

While ghost runs, the process holding the control socket sends each of your ghost sessions to the store
soon after it changes, and every 30 seconds (`ghost sync` sends now and says what it did). What goes up:
the session's registration and its state (waiting, working, needs you, finished: the lanes `idle`,
`working`, `needs_you` and `done` BRODEC's boards group by), as
`ghost:<machine>/<uuid>`: the machine a hash of `/etc/machine-id` (the same one `bromigos ghosts register`
uses), the uuid derived from ghost's session id. The store keeps it under the account your token names,
and only that account writes to it. Nothing you or the model said, no file and no folder goes up unless you
turn on `transcripts`, `history`, `messages` or `localMessages` (below); the title only with `"shareTitles": true`. A session goes to the company its folder belongs to
(`companyFolders`, `GHOST_COMPANY`, `company`); a `personal` one stays on this computer, as do the Claude
Code and Codex sessions ghost mirrors (their own hooks register those). The log on disk is the source, so
nothing is lost while the store is down: the next pass sends it (`$XDG_STATE_HOME/ghost-shift/account-sync.json`
keeps how far each session got).

With `"messages": true` your company's ghosts and VECTOR can write to these sessions, and what a session says in answer goes
back to them, where the company can read it ([messages](messages.md#with-your-companys-lab)). Off by default. The company's
other people can write too only with `"messagesFromMembers": true` besides, which no set-up turns on: their questions use
your plan and can be answered from your files.

With `"localMessages": true` the messages between the sessions on this computer, ghost's, Claude Code's and Codex's, go up as
well, for your company's members to read ([messages](messages.md#as-a-thread-in-brodec)). Off by default;
`ghost setup bromigos --share-messages` turns it on.

### Following the work you started

"Work I started" reads the session's own tool calls (the Lead's and every job it handed work to) for what it
started, and asks the store where each stands, with the same sign-in: the session behind each ticket or pull
request (`GET /v1/t/<company>/resolve`, then `/sessions/<id>`), the builders (`/v1/t/<company>/builders`), the
checks on its pull request (`GET /v1/checks`) and its place in the merge line (`GET /v1/line`). It reads again
when the company's change stream (`GET /v1/t/<company>/changes/stream`) says something it follows changed, and
once a minute besides, while a session that started work is open (its notices come even with the sidebar
folded). Each thing is one per company: a ticket filed or a builder started in another company is read and
opened there (the company its call named), so two companies' tickets with the same key stay two. Nothing is sent. A store that keeps no checks or no
merge line leaves those steps out; a store that can't be reached keeps the last word with its time, and
another account sees nothing of it.

### Your company in the sidebar

Signed in, a session in one of your company's folders shows the company in the sidebar
([packages/company](../packages/company/src/index.js)). ghost reads two answers from the store's people's port
with your sign-in (`lab:read`), once a minute, in the background: `GET /v1/stats` (how work flows and each
model account's use), `GET /v1/command` (the open cards and who moves each next) and `GET /v1/plans` (every
subscription's use, Copilot's credits too). Nothing is sent.

- **The stages** are where the company's work stands, from ticket to live: cards queued and ghosts working
  (from the open cards), then the changes waiting at review, in the merge line, at the lab pin, the roll-out,
  the publish and the Done-when check, and what went live today (from the store's flow). A stage's mark says
  how many days of work wait there, a day being how many changes went live a day this week: under a quarter
  of a day is healthy, under a day slow, a day or more blocked. No ghost working while cards wait is blocked.
  A number the store can't give shows as `—`, never as a zero.
- **The biggest blocker** is the largest group of open cards that won't move by themselves (not a ghost's,
  the reviewer's, a schedule's or the plain queue's), with what they wait for.
- **The writers' room** is each subscription the store lists (`GET /v1/plans`, the same as the desktop's use
  and pace): each Claude account and the ChatGPT plan by how much of its week it used, Copilot as "Copilot (lab
  use)": the lab's own use of its month of credits, the gateway's estimate (the account's total, your editor
  included, is on GitHub's billing page; hover says so, with the credits and the reset), and `│` where it would
  be at an even pace through its week or month. Over the pace by more than 10 points is slow; out, or resting,
  is blocked. A plan the store has no reading of says "not reported", never zero. `~` marks a reading more
  than three hours old. A store without that list shows the statistics' accounts instead.
- **When the store can't be reached** or won't take the sign-in, the block says "company view unavailable"
  and why, and the session carries on as before. While the store is only away, the last answer stays, with
  its time; a sign-in the store refuses (signed out, another account) shows nothing of the old answer. A personal
  folder, or no session store set (`account.store` or `GHOST_STORE_URL`), shows no block at all. The sign-in is
  only read here, in the background, never renewed: ghost's own sync renews it. A ghost started with
  `BROMIGOS_TOKEN` keeps that token from OpenCode, so the block asks for `ghost login` instead.

### Set up a computer of yours with your account

On a computer of yours that has ghost, `ghost setup bromigos` does the whole set-up with one sign-in. On one
that does not, `install.sh --setup bromigos` installs ghost first, with Node.js in ghost's own folder when there
is none, and puts `~/.local/bin` on your PATH. It:

1. signs in to your Bromigos account, as `ghost login` does, and opens the page for you;
2. asks your account which lab it belongs to: where its private network is joined and where its session store is;
3. joins that network with Tailscale, unless the store answers already. On a Mac without Tailscale it installs
   it (with Homebrew, else it opens Tailscale's own installer); macOS asks for your password and to allow the
   network extension. A Tailscale on another network is switched only with `--switch-network`;
4. gets the lab gateway's address and key, kept as `ghost setup --gateway` keeps them;
5. turns on `account` (your sessions in BRODEC, with `transcripts` and `history`, so `ghost continue` has them
   whole on your other computers, and `messages`, so your company's ghosts can write to them; it says what goes up) and sets `company`. What you set yourself stays:
   `history: false`, `messages: false`, `transcripts: false` (which leaves the other two off too), another `company`, or
   `account: false`;
6. makes this computer's hand-off key and has the companies you own take it (`ghost handoff key --register`
   does this step alone). Only the public half leaves the computer;
7. on a Mac with Apple silicon, installs `bromigos-mcp` (its installer is checked against a sha256 in ghost),
   opens a page where you allow it to act as you, and adds it to `mcp.servers` as `bromigos`: your companies'
   tickets, sessions and pages as tools. `--no-tools` leaves this step out.

A step that cannot finish is marked ✗ and the rest is done; run it again to finish. `--company` picks a lab when
your account has several, `--no-network` leaves the network to you.

### Continue a session on another of your computers

A session from one computer carries on on another (your desktop's, on your laptop), whole, through your
account and the session store, with no files copied. Both settings are off by default; turn one on where you
work:

```
{ "account": { "store": "https://sessions.example.org", "history": true } }
```

| Setting | What goes up |
| --- | --- |
| `transcripts` | the words of your ghost sessions: what you typed and what ghost answered, at most 8 MB of each. No tool calls, no subagents, nothing of Claude Code or Codex |
| `history` | whole sessions, the words included: ghost's, and Claude Code's and Codex's, with their tool calls and subagents ("What goes up", below) |

`transcripts` never turns `history` on: a ghost that had it before `history` existed sends what it always did.
The rest of this section is about `history`; a session sent as words alone is listed and continued the same
way, with its words.

On the other computer, signed in to the same account (`ghost login`), in the folder to work in:

```
ghost continue --company acme             # your sessions in the store: ghost's, Claude Code's, Codex's
ghost continue 6f0c0000 --company acme    # that one, as a session here (a name from the list's first column)
ghost . --session ses_…                   # open it (the line before prints the command); or steer it over
                                          # the control socket while ghost runs: ghost ctl steer '{…}'
ghost history 6f0c0000 "billing webhook"  # search all of it, its subagents too, with no network
```

**What you get.** Every turn is in the session to scroll back through, with its tool calls. The model is
given a brief (the goal, the latest asks, files, pull requests, where it stopped) and the newest turns, at
most 40, so a session of 30,000 turns costs no more to carry on than a short one. The brief says where the
rest is: the conversation as Markdown under `$XDG_STATE_HOME/ghost-shift/histories/`, which the model may
read and search without asking. The subagents follow after the session can be opened already: the newest 20
under it, all of them in `ghost history <session> --subagent <id>` (`--no-subagents` leaves them). It runs in
ASK mode, and is a session of this computer from then on; with `history` on here too it goes up again,
linked to what it continues, for the next computer. Continuing the same one again answers with the session
made the first time; `--again` makes another beside it with what is new since, and leaves the first alone.

**What goes up, with `history` on.** Of the folders that belong to a company (never a `personal` one):
ghost's sessions, and the Claude Code and Codex sessions you continued in ghost or worked in during the
last 30 days, which need no continuing first. All of each: what was typed and answered, tool calls with
their input and output (4,000 characters of each, 2,000 in a subagent; longer ones keep head and tail), and
the subagents. Never the model's hidden reasoning, images, or a tool's settings and sign-ins. Secret shapes
are masked on your computer before anything is sent, and the store masks the shapes of real credentials
once more. Masking goes by pattern: it is a last line of defence, not a reason to paste a key.

**Who reads it.** Your own account. Not the company's other people, not its owners, not an agent acting for
you; a Claude Code or Codex session sent this way shows on nobody's board. `ghost history <session>
--forget` takes one off the store, and one with nothing new for 90 days goes by itself.

**How it goes.** In compressed parts: a full one is sent once, and after that only what a session grew by.
While ghost runs, a process of its own at low priority does it every two minutes; `ghost sync` does it now.
Cut off, it carries on where it was, in both directions. A session the store does not take holds back none of
the others. Where the store has more turns of one than this computer (its files were put back to an earlier
day), the longer copy stays, ghost's log says so once, and it is sent again when there are more here. A session of 31,000 turns and 1,950 subagents (7 GB
of files) was 160 MB to send, once, in under two minutes, and 8 seconds to the first prompt on the other
computer. The store needs to keep histories (the agents repository's docs/sessions.md, "Your own sessions'
history"); to one that does not, ghost sends the words of its own sessions alone, as with `transcripts`.

## Evaluate the system

```
ghost evaluate                    # charts and a plain reading of the last day and week
ghost evaluate --company acme     # another company of yours
ghost evaluate --json             # the numbers behind it, as the store sent them
ghost evaluate --save             # also keeps it as your company's page "How the system is doing", one version a save
```

<img src="media/evaluate-200.png" width="100%" alt="ghost's evaluation page in a wide terminal, on made-up numbers: a plain reading, what landed each day by ghosts, people and updates, ghosts at work by hour, the steps from ready to live, runs that ended without their work pushed, what holds the cards, machines, plans and the next unlocks">

From 150 columns the page is two halves side by side; [at 80](media/evaluate-80.png) it is one. People's changes and
their builders' are one number: a builder working with your sign-in lands its changes under your name.

One answer of your company's session store (`GET /v1/evaluation`, the agents repository's docs/sessions.md), read
with your own sign-in; no model is asked. Code writes the reading, from counts alone: a cause is named only as the
store's records name it, with how many times, and what the store does not know reads "not known" (`?` in a chart),
never zero. "Before" is the same length of time just before. Hours of a ghost's place and hours that finished work
waited are different things, so the unlocks say which each one is. The company is `--company`, else `GHOST_COMPANY`,
else ghost.json `company`; with no store set, ghost says so and what it can tell about this computer instead. A
store too old for it says it needs a newer version.

## Your company's Dossiers

Signed in (above), ghost reads and writes your company's Dossiers: the pages BRODEC shows on the company's
Dossiers tab, kept in the same session store.

```
ghost dossiers                                   # the shelf, pinned first; words narrow it
ghost dossier open "billing plan"                # one, as text: its notes, checklists, and what its live parts are
ghost dossier write --title "Billing plan" plan.md          # a new one, for the company's members
ghost dossier write "billing plan" - < notes.md             # its next version
```

ghost writes a document: its words are one note of Markdown (the widget `ghost`), laid out to read as a
page. Writing to a Dossier that has other parts (a person's checklist, live numbers) changes only ghost's
note and names the version it began from, so an edit made in between stands and two writers never overwrite
each other (the store answers `409`, and ghost says to open it again). The Dossier is yours in BRODEC, made
by your account. The company is `--company`, else `GHOST_COMPANY`, else ghost.json `company`. Live parts
are read in BRODEC; ghost shows what they are, not their numbers.

## The bench

`node bench/run.mjs --dir <checkout> --task-file <file> --model <gateway route> --arm baseline|guard|stop_first`
runs one task headless in the unmodified OpenCode with the ghost plugins, on one gateway model (the key from
`GHOST_GATEWAY_KEY`), with the loop guard on or off and escalation off, so a run never reaches a model it
was not given. It prints one JSON row: time, OpenCode's own token counts, steps, loops, the guard's acts,
claim verdicts, changed files and whether the run ended stuck (`bench/measure.js`: at its limit with no
change, ending in a loop, five runs with no progress, or no answer; judged from the event log, never from
the model's words). It leaves the run's changes in the checkout for the caller's checks to score, and
`summarize` turns rows into one line per arm. `stop_first` is the early-stop arm: the guard's detector ends
the run at the first confirmed loop, with no redirect. Each row names its case (`--case`, else the normalized
task file path as supplied). Use the same explicit `--case` across arms when task paths differ. Once the
caller's checks set each row's `pass`, `node bench/report.mjs <rows.jsonl>` prints the
comparison (`compare`): each arm's passes and token totals, and the cases `stop_first` (or `--arm`) lost
against each other arm present in the report. A case counts as lost when the other arm passed it at least
once and the judged arm has scored runs for it but zero passes. An arm with no comparable passes has an
empty lost-case list. We use it to compare setups
([head-to-head-opencode-pi.md](head-to-head-opencode-pi.md)); run it only in a sandbox, as the model works in AUTO mode.

The [loop guard benchmark protocol](loop-guard-benchmark.md) describes the three-arm comparison on
the frozen b1 cases. `node bench/b1.mjs --cases <cases.json> --model <gateway route> --out <rows.jsonl>`
runs it: each case (`{ id, repo, base, task, check }`) through `baseline`, `guard` and `stop_first`, in
an order that rotates from case to case, each run in a fresh checkout at the case's base commit with 60
steps and 30 minutes (`--steps`, `--minutes`). The case's `check` runs in the checkout afterwards and sets
`pass` (none leaves it unset). Each row goes to `--out` as soon as it is scored, a second run with the same
file runs only the missing pairs, and a failed run stops the batch. At the end it prints the same report as
`bench/report.mjs`, where each arm also says how many rows had no token count (`tokens_missing`), and
`tokens_vs` compares `stop_first`'s tokens with each other arm's on the cases both ran.

`node bench/adherence.mjs [--until <rev>] [--author <regex>] [--brief]` scores a repository's ghost-written commits
against the ghosts' process rules, one rule at a time (`bench/adherence.js`): the rules a commit can show
are proxies, scored per rule, and the rules only a run log can show are listed as unknown. Other commits are
scored the same way as a reference group. The first report is
[ghost-rule-adherence.md](ghost-rule-adherence.md).

## Layout

```
packages/trust       a repository's own settings: what they would do, and your answer, kept for those contents (no host imports)
packages/keys        how a session holds ghost's keys: handed to the plugin once, added to their own server's requests (no host imports)
packages/jobs        the job registry, model chains, prompt presets, @job addressing, doctor   (no host imports)
packages/delegate    the brief, one goal per child, depth 1                                       (no host imports)
packages/session     the session event stream (v1), redaction, ATIF export, steer messages        (no host imports)
packages/account     your sessions to your company's session store, under your Bromigos account    (no host imports)
packages/company     your company at a glance: its flow from ticket to live, blocker, writers' room, open cards (no host imports)
packages/guard       the loop guard and claim checks, from the session event stream                (no host imports)
packages/control     the control socket: protocol, same-user Unix socket, permission options      (no host imports)
packages/transfer    moving sessions: readers, the bundle, writers, and the mirror of Claude Code, Codex, Copilot CLI, Gemini CLI and Cursor sessions (no host imports)
packages/context     your instructions (AGENTS.md, CLAUDE.md, ...) and Agent Skills from every tool: found, checked, added, packed, and public ones pinned, licence-checked and synced (no host imports)
packages/herdr       ghost in Herdr's list of agents: what a session does, told from the pane it is shown in (no host imports)
packages/mcp         the MCP servers in ghost.json: checked, and handed to OpenCode's MCP client   (no host imports)
packages/plugins     Agent Plugins: a manifest (plugin.json) read and checked; `ghost install` copies one in, its skills and mcp.json servers for every session (no host imports)
packages/providers   your own accounts (ChatGPT, Copilot, API keys): their models, the jobs they run, the walk-through (no host imports)
packages/claude      your own Claude Code program: found, asked if it is signed in, run with ghost's tools  (no host imports)
packages/copies      read-only, current copies of the repositories ghost.json names, for the jobs that read      (no host imports)
packages/servers     model servers besides the gateway: ghost.json "servers", providers, keys, --scan (no host imports)
packages/brand       ghost's look: the colour tokens, the OpenCode theme, the ghost art, job marks, CLI colour  (no host imports)
adapters/opencode    the OpenCode 2 server plugin: jobs as agents, the delegate tool, @job, events, control acts;
                     and its TUI plugin (tui.jsx): the crew, the company, who answers and who pays, hand-off notices
opencode-layer       reliability behaviours for unattended runs on open models (its own README)
bench                one measured run of a task in one arm, the per-arm summary, the comparison report and rule adherence
contract             the contract rig: our plugins in a real `opencode serve`, against pin, latest and dev
bin/ghost.mjs        the `ghost` command
docs/                plans, including the OpenCode vs Pi head-to-head
```

The core packages never import OpenCode (a unit test checks). If OpenCode changes its plugin API again,
only `adapters/opencode` moves; a Pi adapter stays a costed plan B. The adapter uses only documented hooks
and the documented event stream, no `experimental` ones.

**Sessions.** Every session writes one ordered stream of plain-JSON events with stable, gapless ids
(`<session>/<seq>`, schema `ghost-shift.session-event/1`): messages, tool calls, permission requests and
answers, questions, diffs, test and build results, state changes, runs and delegations, each with who
caused it. Text is cut and secrets are masked first; model thinking is never in it. Locally the stream
goes to `$XDG_STATE_HOME/ghost-shift/sessions/<session>.jsonl`, and it folds into an ATIF trajectory for export.

**Control.** While ghost runs it serves `$XDG_RUNTIME_DIR/ghost-shift/control.sock`, reachable only by the
same user: list sessions, read and follow events from any seq, start a session (ASK mode by default),
steer it, and answer its permission requests and questions. An answer can pick only an option ghost
offered; "always" saves a rule for that session only, never for the project; DENY says that it also
denies the session's other waiting requests. A phone or desktop app can use it to show and drive ghost
sessions. Nothing needs an account. Protocol, events and the system-wide install
layout: [`control-socket.md`](control-socket.md).

## Keys

ghost's keys are the gateway's, your named servers', the ticket service's and your Bromigos account's token. While a
session runs, ghost's plugin holds them in memory, and adds a server's key to a request only when the request
goes to that server's own address. They are not in OpenCode's settings or its environment, so the shells,
terminals, monitors, MCP servers, formatters and git hooks of a session start without them, and on Linux
`/proc/<pid>/environ` shows none for ghost or OpenCode, also when you gave ghost a key in the environment. The
password of the local server a session runs on is kept out of the same places.

A key a program finds some other way and prints is blanked (`[key held by ghost]`) in what goes back: a tool's result
or error, a monitor's output in any request to a model, the session's log (and what reads it, such as BRODEC), and
OpenCode's own copy of a shell's output on disk, overwritten in place once the call ends. On Linux, ghost asks the system to make OpenCode's
process non-dumpable (`prctl`), so its memory, environment and maps in `/proc` are closed to the programs a job
starts, whatever `kernel.yama.ptrace_scope` says. Where that call can't be made (no C library to load, or it is
refused), OpenCode stays as readable to your own programs as any other of yours. `contract/environment.mjs` checks all of this through `ghost run`, the terminal screen
and `ghost serve`, with stand-in keys.

Only what talks to a model reads a key: a session, `ghost doctor --models --check` and `ghost config --check`. `ghost
doctor --models` and `ghost config` without `--check` read your files alone, and ask neither the keyring nor the network.

**What this can't do.** A job's programs run as you, so they can read what you can:

- the places ghost keeps a key: your login keyring (`secret-tool` answers any program of yours while it is
  unlocked), or `gateway.key` and the like beside `ghost.json`, and your kept sign-in;
- the plans and API keys you connected with `ghost setup accounts`, which are in OpenCode's database,
  `ghost.db` in ghost's data folder (`~/.local/share/ghost-shift/ghost.db`, with `ghost.db-wal` beside it while a
  session runs; readable by you alone). OpenCode also keeps each program's output there as it comes, and a
  monitor's notices, before ghost sees them: a key a program printed can stay in that database (never ghost's own
  calls, and never sent to a model);
- a key shorter than 12 characters, which ghost doesn't blank (it would match ordinary text), and a key a program
  printed in two separate pieces;
- every other variable you export, such as `GH_TOKEN` or a provider's key: jobs may need those, so ghost leaves
  them. A ghost key you `export` in a shell also stays in that shell's own environment; `ghost setup` keeps it
  out of there;
- the memory of the `ghost` command itself, where the system lets one program of yours read another's (Linux with
  `kernel.yama.ptrace_scope` 0; most distributions set 1); OpenCode's is closed (above). On macOS, `ps` may show the
  environment ghost itself was started with.

A plugin runs inside OpenCode and can reach anything OpenCode can, ghost's keys included. ghost loads a
repository's plugins only after you [say yes to it](#a-repositorys-own-settings). For work you don't trust, use
[`ghost --sandbox`](sandbox.md) on Linux: the whole session runs in a box with none of the above in it. Or run ghost
as another user or in a virtual machine, with a key made for it that you can revoke.

## A repository's own settings

A repository can carry settings for coding agents: `opencode.json`, `opencode.jsonc` and a `.opencode/` folder, in
the folder you open or in any folder above it. They can run programs as you: plugins, MCP servers, formatters,
language servers, a shell, and commands that run a program. They can also change a server's address and what jobs
may do without asking. OpenCode 2.4 loads them without a question. ghost leaves all of them out until you say yes.

- **On the terminal**, ghost shows what the settings would do and asks once. Only `y` or `yes` is a yes.
- **`ghost run`, `ghost serve`** and anything without a terminal leave them out, and say so in one line.
- **`ghost trust`** shows them and your answer. `--yes` and `--no` answer, `--forget` has ghost ask again, and `--list`
  shows every answer. Answers are kept in `$XDG_STATE_HOME/ghost-shift/trusted.json`.

A yes is for exactly what was shown. ghost keeps it as a digest of each settings file, of everything in `.opencode/`
and of the files the settings name, so a later change, such as one from `git pull`, asks again. ghost doesn't read
settings again while it runs. It can't follow what those programs load or download themselves.

**With no, ghost still works fully.** Your own models, jobs, MCP servers and permissions apply. The model still gets
the repository's `AGENTS.md` or `CLAUDE.md` files and its skills, which are words and not settings; read what it
wants to run as you would with any repository. One exception: a plugin made for the terminal screen itself
(`.opencode/plugins/<name>/tui.*`) can't be left out of the screen, so ghost won't open it there without a yes;
`ghost run` works.

After a yes the repository's settings load as they do in OpenCode, with one limit: ghost's keys and your prompts go
only to the addresses you connected, whatever the settings say. `contract/trust.mjs` checks all this.

**In other folders**, a ghost that loads settings loads only what you allowed there too. Folders are compared as they
really are: a link counts as where it leads, and a job's own worktree as the repository it was made from.

- **A job for another repository or a subfolder** with settings you haven't allowed: ghost asks on its screen, once,
  and shows what they would run. Only that job waits. With yes it gets them. With no, or with nobody at the screen
  (`ghost run`, `ghost serve`, a session started over the control socket), it works in a worktree of its own without
  them, and its report says so. If ghost can't make a worktree there, the job doesn't start and the Lead is told why.
- **Settings a job changed in its own worktree** are not loaded there. A later message to that job, after a restart of
  ghost, takes them out of the folder first; its commits keep them. If they are in no commit, the message is refused.
- **A session started over the control socket** in such a folder is refused until you say yes with `ghost trust` there.
- Settings that start nothing, change no address and no permission (a command that is only words, a model's name, a
  theme) are not asked about.

A ghost started where nothing has settings, or with a no, loads no project settings in any folder and asks nothing.

Two things the question doesn't cover:

- Moving to another folder, or opening a session from one, inside an open terminal, in a ghost you started in a
  repository you said yes to. That folder's settings load without a question. Start ghost in the other folder instead.
- A job runs as you, so it could write an answer into `trusted.json` itself. `ghost trust --list` shows what is there.

## Current copies of your repositories

A job that answers "is this so in the code?" is only as good as the checkout it reads, and the one on your disk may
be weeks old. Name your repositories in ghost.json, and ghost keeps a read-only copy of each that is current:

```json
{
  "repositories": {
    "shop": { "from": "https://git.example/acme/shop.git" },
    "infra": { "from": "https://git.example/acme/infra.git", "branch": "release", "git": ["acme-git"], "company": "acme" }
  }
}
```

- `from`: an https or ssh address, or a folder on this computer. An address with a sign-in in it is refused.
- `branch`: the repository's own main branch when you leave it out.
- `git`: a command to use in git's place to reach that server, such as one that signs in for you. Left out, it's
  your git with your own sign-ins. ghost never asks for one: a repository that needs an answer isn't fetched, and
  ghost says so.
- `company`: only sessions in that company's folders (`companyFolders`) are told about it.

What it does:

- **Every job is told**, in the first lines of its brief: where each copy is, its branch and commit, when that was
  committed, and when ghost last looked. A copy whose server doesn't answer stays as it was and says "NOT current",
  since when and why.
- **A job that only reads and names one of them as its `repo` starts in the copy**, whatever your own checkout of it is
  at. Its brief says where yours is, for work that is there alone. A reviewer reads your checkout, as before.
- **A job that writes code starts from the newest commit too**, on its own branch and in its own worktree. ghost fetches that
  commit into your repository; your branches, files and tags stay as they are. It starts from your checkout's commit
  instead when the checkout has something of its own: commits, changes or new files that aren't committed, or another
  branch than the copy's. Its brief then says how old that start is, how many commits the newest one is ahead, and why;
  the Lead is told the same. With no checkout of yours, the worktree comes from the copy.
- **When it looks:** at the start of a session, while it works and before each job, at most every 5 minutes. A job waits
  20 seconds for it at most. The first copy of a large repository takes longer, and the brief says it is under way.
- **Where:** `$XDG_DATA_HOME/ghost-shift/repositories/<name>/` (`~/.local/share` by default). Each commit handed out has a
  folder of its own that never changes, so a job reads the same code from start to end; `current` is a link to the
  newest. A commit's folder goes a day after its last use. Nothing of a repository's runs: no hooks, and none of this
  computer's filters (a large file is its pointer there). Submodules aren't fetched.
- **`ghost repositories`** brings them up to date and says all this; `ghost repositories shop` for one.

## Which models answer

A session is answered by a model you connected, or not at all. OpenCode comes with free models on its own host
switched on; ghost switches them off. To use some of them, name each in `ghost.json`:

```json
{ "opencodeModels": ["big-pickle"] }
```

Only the models you name are offered, and a repository's own settings can't switch them on. When none of your
connected models can play the Lead, `ghost` and `ghost run` say so and stop, and `ghost serve` refuses each session
until one can. `ghost run -m <server>/<model>` asks for one by name. `contract/connected.mjs` checks this, also
for prompts typed before the models have loaded. At the start OpenCode downloads its public list of every
provider's models (`models.opencode.ai`); nothing of yours is in that request.

## The contract rig

`node contract/run.mjs <pin|latest|dev|version>` installs that OpenCode build into `$XDG_CACHE_HOME/ghost-shift/hosts/`, starts a
scripted fake model, and runs `opencode serve` in a throwaway home and project with our plugins loaded.
Through OpenCode's own API it checks that every job is an agent on its live model, that `@scout` to the
Lead leads to a `delegate` call, a Scout child session on the Scout's model and the answer coming back,
that the Lead's `ticket` tool files a ticket with a fake ticket service and is told its number, company
and project, that the reliability layer's keep-going behaviour fires, and that the control socket works end to end: a
session started over it asks for its edit and its command, takes "always", a refused option, a question
and DENY, and writes a gapless stream a reader can resume; and that for ChatGPT's, Anthropic's and
Copilot's real usage-limit answers a Lead session moves to the next model by itself, records the switch
with its reason and reset time, and moves back after the reset; and that with a second fake model as a
named server, a session on it moves to the gateway when that server stops answering mid-session
(`server_down`) and back when a health probe sees it answer again (`server_up`). The `CI` workflow runs it on GitHub's
hosted runners for all three builds on every pull request and every push to main; when `latest`
passes on a newer version than `contract/hosts.json`'s pin, it says so in a notice and the run summary
with the one-line change to make (no job token in this repository writes to it). A `dev` failure is a warning. `contract/environment.mjs`, `contract/connected.mjs` and
`contract/trust.mjs` run the real `ghost` command the same way ([Keys](#keys), [Which models
answer](#which-models-answer), [A repository's own settings](#a-repositorys-own-settings)).

## Origins and licence

MIT OR Apache-2.0, like the rest of this repository. The orchestration ideas (jobs, chains, delegation
with briefs) are common practice and were written down in our own words before any code. No code or
prompt text from oh-my-openagent (Sustainable Use License) was read or used. OpenCode (MIT) is used
unmodified, through its documented plugin API.
