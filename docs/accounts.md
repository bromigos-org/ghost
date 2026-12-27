# Your own accounts

ghost has no models of its own. It runs on what you connect, with your own accounts:

```sh
ghost setup accounts
```

It shows each kind, whether it is connected, and what it needs. Pick a number; press Enter when you are done.

| | What it is | What you do |
| --- | --- | --- |
| ChatGPT | your ChatGPT plan | approve it in the browser, or with a code from another device |
| GitHub Copilot | your Copilot plan | approve a code on github.com |
| An API key | OpenAI, Anthropic, Gemini or OpenRouter, billed for what you use | paste the key; it is not shown |
| Claude Code | the Claude Code program you installed, on your own Claude plan; more plans take turns | sign in there once, with `/login`; another plan: `CLAUDE_CONFIG_DIR=FOLDER claude`, `/login` there, then `ghost setup --claude --account FOLDER` ([claude-code.md](claude-code.md#more-than-one-claude-plan)) |
| Local models | Ollama, LM Studio or vLLM on your own computers | name the ones ghost found |
| A gateway | one address of your own that serves several models | give its address and key |

**Not yet tried with a real account:** signing in to ChatGPT and to Copilot. Both have been tested with stand-ins only.

**One account is enough** for a Lead and a Builder. ghost then says in one line which jobs still have no model and
what they wait for. Those are mostly the reviewers and planners, which are strict: they stay off rather than run
on a model their chain does not name.

## From a script

```sh
ghost setup accounts --chatgpt            # --device for a code instead of a browser
ghost setup accounts --copilot
ghost setup accounts --key gemini < key-file    # openai, anthropic, gemini or openrouter
ghost setup accounts --claude             # the same as ghost setup --claude
ghost setup accounts --forget chatgpt     # the sign-in or key is removed here
```

## More than one Claude plan

Each Claude plan is a sign-in of its own, in a Claude Code folder of its own, made by you with `/login`:

```sh
CLAUDE_CONFIG_DIR=~/.claude-2 claude          # then /login, with that account
ghost setup --claude --account ~/.claude-2    # ghost takes turns on it after your usual sign-in
ghost doctor --models --check                 # lists every Claude sign-in, and which are signed in
```

When one plan runs out, the session goes on with the next sign-in, and its stream says so (`model.switched`, reason
`next_account`). Only when every sign-in is out does it move to ChatGPT, Copilot or your own models. ghost never
reads or keeps the sign-ins themselves: they stay in Claude Code's folders. More: [claude-code.md](claude-code.md#more-than-one-claude-plan).

## Where things are kept

- **Sign-ins and keys:** OpenCode does the sign-in and keeps it in ghost's own database
  (`~/.local/share/ghost-shift/ghost.db`, readable only by you). They are never in ghost.json, on a command line or in
  ghost's output. A key is checked with the service it belongs to first, and one that is refused is not kept.
- **Which model does what:** ghost.json's `accounts`, model names only. ghost picks from the models your account
  really lists: the newest general one for most work, the strongest for the hard jobs, a small one for small jobs.
  Run the command again to pick anew. It never picks a Claude Fable model, or an Opus newer than 5.5.

## How the jobs use them

An account plays the roles it is made for (ChatGPT the `chatgpt-` ones, Copilot the `copilot-` ones, Gemini the
`gemini-` ones), unless a gateway of yours already serves them or you mapped them yourself in `models`. It also
stands at the end of every other chain that is not strict. Each account is a plan of its own: when it runs out, or
its sign-in is refused, its sessions move to the next one ([reference.md](reference.md)). A chain you write may
name an account's model directly, such as `openai/<model>`.
