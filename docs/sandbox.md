# ghost --sandbox

```sh
ghost --sandbox                          # the terminal, in a sandbox
ghost --sandbox run "fix the failing test"
ghost --sandbox --allow-host registry.npmjs.org --allow-host '*.pythonhosted.org' run "..."
ghost --sandbox --read ~/datasets run "..."   # one folder of yours, read-only
ghost --sandbox serve                        # sessions started over the control socket, in the box
```

`--sandbox` runs the whole session in a box: ghost, OpenCode, and every program a job starts, including its
shells, MCP servers, formatters, git hooks and plugins. It works on Linux, with
[bubblewrap](https://github.com/containers/bubblewrap) 0.8 or later. Where the box can't be made, ghost says why
and starts nothing.

## What the box keeps out

| What | In the box |
|---|---|
| Your home folder, SSH keys, keyring, SSH agent, screen, Docker | Not there |
| Your other programs | Not visible: the box has its own processes |
| Your model keys | Not there. A part of ghost outside the box adds the key to a model request on its way out |
| This computer's own ports (127.0.0.1) and your local network | Not reachable: the box has no network of its own |
| The internet | Through a proxy outside the box: web addresses only (ports 443 and 80), never a private address |
| ghost's trust answers and its control socket | Not there |
| Your repository | A copy of the commit you are on, without your other branches, stashes and settings |
| The rest of `/etc` | Only certificates, name lookup and the linker's files |
| `/usr` | Read-only |

Inside the box, the session's own home holds its OpenCode database, caches and the jobs' worktrees. The home is
new for each session, so nothing a job leaves in it (a program on its PATH, a plugin) is there the next time. Only
the session store is kept, so `ghost --sandbox -c` goes on with the last session.

`--read <folder>` lets one folder of yours in, read-only, at the same path, and says so when it is in your home
folder. ghost refuses a folder that holds keys or sign-ins, or one above it: its own folders, your settings folder
(`~/.config`, which holds Chrome's, Chromium's and Brave's profiles too), `~/.ssh`, `~/.gnupg`, the login keyring,
your runtime folder, Firefox's and Thunderbird's profiles (`~/.mozilla`, `~/.thunderbird`), Flatpak's and Snap's
apps (`~/.var`, `~/snap`), `~/.pki`, cloud and cluster sign-ins (`~/.aws`, `~/.azure`, `~/.kube`, `~/.docker`,
`~/.gcloud`, `~/.oci`, `~/.terraform.d`), `~/.password-store`, and your home folder itself.

### The model requests

The session reaches your gateway and your servers (`ghost setup`) through the part outside, which:

- sends only to the address you connected, and only the requests that ask a model something (`/chat/completions`,
  `/responses`, `/completions`, `/messages`, `/models`, `/model/info`). A gateway's other addresses, such as making
  keys or reading what was spent, can't be reached from the box;
- puts in the key itself, and drops any authorization header that comes from inside;
- follows no redirect, and takes the key out of whatever comes back;
- stops after 2,000 model requests (`--max-requests <n>`).

**API keys connected with `ghost setup accounts`** (OpenAI, Anthropic, Gemini, OpenRouter) work in the sandbox too.
The key is read outside the box, from ghost's own database, and the part outside puts it on each request in the way
that service takes it. The box's OpenCode has the part outside's address for the account and a placeholder for the
key. Each service gets only its own model requests: OpenAI's chat and responses, Anthropic's messages, Gemini's
generateContent and interactions, OpenRouter's chat, and listing models. Its other addresses (files, fine-tuning,
billing) can't be reached from the box.

**Plans** (a ChatGPT sign-in, GitHub Copilot) work too, and their tokens stay outside in the same way. The part outside
reads the plan's token from ghost's database for each request, and only from the sign-in that was active when the
session started: if you switch accounts, the session's plan requests stop until you start it again. When the token is
about to expire, ghost runs the same OpenCode you use, outside the sandbox, from an empty folder, with none of your
settings or plugins (only ghost's small refresher, which asks OpenCode for the sign-in), and OpenCode refreshes the
token as it always does, under its own lock. ghost never refreshes a token itself, tries at most once a minute, and if
the refresh fails, the request gets no token at all. A ChatGPT sign-in's token is for OpenAI's API
(`api.openai.com`). A Copilot sign-in's token is your GitHub sign-in, so it goes only to Copilot's own hosts
(`api.githubcopilot.com` and its individual, business and enterprise hosts), or to the GitHub Enterprise host the
sign-in was made for, and never to GitHub's own API. Every value of the sign-in is taken out of what comes back.

**Your own Claude Code (the CC: rungs)** runs outside the sandbox, in a box of its own, on a sign-in made for the
sandbox alone. Sign in once more, in a folder of its own:

```sh
ghost setup --claude --sandbox-sign-in          # Claude Code starts in ~/.claude-sandbox: type /login, sign in, quit
```

ghost starts Claude Code in that folder from an empty working folder, with none of your `ANTHROPIC_*` or `CLAUDE*`
settings, and afterwards takes out what signing in leaves that the folder must not hold (`history.jsonl` and
`projects/`), and nothing else. A folder you signed in to yourself the same way can be named with
`ghost setup --claude --sandbox-account FOLDER`.

This is a second sign-in of your Claude account, for the sandbox alone. Sign it out at claude.ai (Settings, sessions)
if you stop using it; `ghost setup --claude --no-sandbox-account` stops using it. ghost refuses your usual
`~/.claude`, your other plan folders, and a folder with things of yours in it (`CLAUDE.md`, settings, skills and
such: only Claude Code's own logs and caches, and its settings with nothing but a theme). Without one, the CC: rungs
are left out of the sandbox and each chain goes on to its next model; ghost says so. The `claude` program is named by
a whole path or found on your PATH's whole folders, and never one from the repository the session is for. No Claude
sign-in folder may be in anything the sandbox gets (its system folders, ghost's own); the sandbox doesn't start if one
is.

How it works:

- **Claude's box.** The `claude` program runs in a box of its own beside the sandbox. That box holds only its own
  files, the sign-in folder above, an empty home, and a network that reaches only Anthropic's API and sign-in hosts.
  Of the sign-in folder, only the sign-in file is seen as it is. Its settings file is an empty one of the box's own, and
  the folders Claude Code writes into are given empty. Those empty folders and files stay in the folder afterwards:
  they are where the box hides such things.
- **Talking to Claude.** The sandbox never talks to Claude Code directly. It asks the part of ghost outside, which
  writes each message to Claude Code itself: text and pictures, the tools, the model. Nothing else is sent: no
  setting, MCP server, hook or command. What comes back is rebuilt from what the sandbox needs, and anything shaped
  like a Claude sign-in token is taken out. Tool calls come back to the sandbox and run there, under its rules.
- **The same checks as outside.** Claude Code runs with its file mentions off. Before a session, ghost checks in a
  box just like this one that the program keeps a message to text, and starts only the program it checked.
- **Its sign-in stays its own.** ghost never reads the sign-in; Claude Code refreshes it in that folder as it does
  outside the sandbox.

### The internet

`--allow-host <name>` lets in only the hosts you name, on 443 and 80 (`example.com`, `*.example.com`, or
`example.com:8443` for another port). `--allow-host none` lets in nothing but your models. A name that leads to
this computer or a private network is refused, also when it is on the list. Programs that ignore `HTTPS_PROXY` have
no network at all.

## Your work

A session in the sandbox never writes to your folder. It starts from your last commit: what you have not committed
is not in it, and ghost says so. When it ends, ghost brings what it did back as branches of your repository:

```
ghost: the work is on the branch sandbox/20261218-1530-a51e: 2 commits, 4 files
  Look at these first; they run something, or change what runs:
    package.json  (runs when you build or test)
  See it without checking it out:  git diff 1f2e3d4c5b6a...sandbox/20261218-1530-a51e
  Take it:                         git merge sandbox/20261218-1530-a51e
```

What the session had not committed comes back as a commit of its own. A job that worked in its own worktree comes
back as a branch of its own (`sandbox/<id>-2`, and so on).

Look at the change before you check it out or build it. Build scripts, `package.json`, a Makefile, `.envrc` and
your editor's tasks run as you, outside the box, and ghost names the ones a session changed. If your git hooks are
in the repository (`core.hooksPath` pointing into it, as with husky), checking the branch out runs the session's
version of them; ghost says so when it changed them. `git diff` and `git log` run nothing of it.

ghost does not take a branch that holds a folder git would treat as a repository of its own when you are in it:
one with a `HEAD` file and an `objects` folder or a `commondir` file. git would follow that folder's own settings.
ghost says which folder it was and keeps the files where they were, with nothing in them that git would take for a
repository.

## What it does not stop

- **A job can send what is in the box out**, while it can reach the internet. `--allow-host` narrows that; a host
  on the list can receive data too.
- **A job can ask a model service to reach the internet for it.** With a gateway or an account, a request can ask
  the service itself to search the web, fetch a page or call a remote MCP server (OpenAI's responses tools,
  Anthropic's web fetch, Gemini's URL context). That happens on the service's side, so `--allow-host` doesn't
  cover it, and it is paid with your key. ghost passes only the Anthropic betas OpenCode itself asks for, but it
  doesn't read what a request asks the model to do.
- **A job can spend your model requests**, up to `--max-requests`. It can't take the key away with it.
- **Your next build runs the job's code** once you take the branch. Look at the files ghost names.
- **What the screen shows comes from inside the box.** ghost lets through what draws the screen (text, colours,
  the cursor, the window's title) and leaves out what a terminal does beyond it: writing your clipboard (OSC 52),
  links (OSC 8), notifications, and every DCS, SOS, PM and APC string. With `ghost --sandbox run` it leaves out every
  control sequence but colours. On the terminal screen, the box has a terminal of its own, so a job can't type into
  yours. What the text says can still mislead you.
- **Permission prompts are not a boundary in the sandbox.** A job can reach the sandbox's own control socket and
  answer its session's prompts itself. The box is the boundary: what a job may do inside it, it can do.
- **A fault in the Linux kernel or in bubblewrap** could open the box. For code nobody trusts, use a virtual
  machine.

Repositories with no commit and folders outside a git repository can't run in a sandbox.

## `ghost --sandbox serve`

`ghost --sandbox serve` runs `ghost serve` in the box, for the repository you start it in. Its control socket is at
the usual address (`$XDG_RUNTIME_DIR/ghost-shift/control.sock`), so `ghost ctl` and BRODEC start and follow its
sessions as they would any ghost's:

- A session started for a folder of your repository runs in the box's copy of that folder; a folder outside the
  repository is refused. What the sessions say about their folder names your repository, not the copy.
- The box gets a folder of its own for the socket, never the one where other ghosts keep theirs.
- Clients can read and follow sessions, start one, steer it, answer its questions, and see its changes. Nothing
  else gets through: hand-offs and bundles are refused, since what they carry was written by a job.
- The box doesn't say how to attach to a session: ghost answers that itself, with a command it builds from fixed
  parts (`ghost --sandbox <repository> --session <id>`), and no process or terminal pane.
- Only fields that name a folder are renamed from the box's copy to your repository, and only when they're inside
  the copy. Any other folder the box names comes back empty, and other text is passed on unchanged.
- ghost connects to the box's serve once, when it starts and before any session runs there, and sends every
  client's requests over that one connection. Whatever a job later puts where the box's socket was, ghost never
  connects to it.
- Fields a client would act on rather than show (`command`, `pid`, `herdr`, `url`, `handoff`) are always left out
  of what the box answers.
- If another ghost already holds the control socket, `--sandbox serve` doesn't start: stop that one first.
- When it stops (Ctrl-C), the sessions' work comes back as branches, as with `ghost --sandbox run`.

## Where it can't run

ghost tries to make a box first, and says what stopped it. Some systems allow bubblewrap's user namespaces only
when an administrator says so:

- **Ubuntu 26.04** works as installed: Ubuntu's own profile for bubblewrap (`bwrap-userns-restrict`) allows the
  box. Don't add another profile for `/usr/bin/bwrap` there: it would replace Ubuntu's, and the box would fail.
- **Ubuntu 24.04** gives user namespaces only to programs with an AppArmor profile that allows them, and has none
  for bubblewrap. An administrator can give it one, in `/etc/apparmor.d/bwrap-ghost`:

  ```
  abi <abi/4.0>,
  include <tunables/global>
  profile bwrap-ghost /usr/bin/bwrap flags=(unconfined) {
    userns,
  }
  ```

  then `sudo apparmor_parser -r /etc/apparmor.d/bwrap-ghost`. This lets every user's bubblewrap make boxes, which
  is what bubblewrap is for; it gives no program more than its user has. The other way,
  `sysctl kernel.apparmor_restrict_unprivileged_userns=0`, turns that protection off for every program on the
  computer, not only for ghost, so we don't recommend it.

  Without the profile, `ghost --sandbox` refuses to run. It never runs a session without the box.
- Other Ubuntu releases weren't tested. Try `ghost --sandbox` first: it says what stopped it.
- **Some other distributions** need `sysctl kernel.unprivileged_userns_clone=1`.
- A system with `user.max_user_namespaces=0` has none, and can't run the sandbox.

## Which file does what, and what checks it

| Limit | Set in | Checked by |
|---|---|---|
| Its own processes, user, hostname, `/tmp`, `/dev`, `/proc`; no new namespaces; no capabilities; an empty environment | `packages/box/src/index.js` (`boxArgs`) | `contract/sandbox.mjs`: your programs, home, keyring, control socket |
| Of `/etc` only what is needed, `/usr` read-only | `packages/box/src/index.js` (`boxArgs`) | `contract/sandbox.mjs`: `/etc/machine-id` not there |
| The box can't be made: nothing starts | `packages/box/src/index.js` (`whyNot`) | `contract/sandbox.mjs --refuses`; `packages/box/test` |
| No network; the internet through the proxy, never this computer or a private network | `packages/box/src/outside.js` (`isInternet`, `addressOf`, the CONNECT handler) | `contract/sandbox.mjs`: 127.0.0.1, the network's own address, an allowed host and another one; `packages/box/test` |
| `--allow-host` | `packages/box/src/outside.js` (`hostList`, `hostAllowed`) | `contract/sandbox.mjs`; `packages/box/test` |
| The key outside; model paths only; no redirect; the key taken out of answers; `--max-requests` | `packages/box/src/outside.js` (`send`, `without`, `KINDS`), `packages/box/src/accounts.js` (API keys from ghost.db), `packages/box/src/plans.js` (plans' tokens, refreshed by OpenCode outside) | `contract/sandbox.mjs`: the key in no process, its memory or files in the box; `/key/generate` refused; `packages/box/test` |
| The session ends when the part outside does | `packages/box/src/inside.mjs`, bubblewrap's `--die-with-parent` | `contract/sandbox.mjs` (killed half way); `packages/box/test` |
| OpenCode's program alone, no other file of its folder; a new home each session, with only the session store carried over as plain files; `--read` never a folder with keys or sign-ins | `packages/box/src/index.js` (`runSandboxed`, `copyPlain`, `readable`, `keptOut`) | `packages/box/test` |
| The boxes that copy and collect stop after 10 minutes; the files are then kept, disarmed | `packages/box/src/index.js` (`helperBox`, `HELPER_MS`) | `packages/box/test` (a git filter that never ends) |
| A copy of one commit's history: no other branch, stash, setting or shared file | `packages/box/src/work.js` (`makeTree`) | `packages/box/test` |
| The work back as a bundle, taken only as a plain file of the old kind, under names ghost chose; nothing checked out | `packages/box/src/work.js` (`takeBundle`, `bringBack`) | `packages/box/test`; `contract/sandbox.mjs` |
| Hidden repositories refused, in any commit, also split over two folders, in any case | `packages/box/src/work.js` (`hiddenRepository`) | `packages/box/test` |
| Kept files are no repository any more | `packages/box/src/work.js` (`disarm`) | `packages/box/test` |
| Files that run something are named; text from the box is cleaned | `packages/box/src/work.js` (`whatRuns`, `clean`), `packages/box/src/index.js` (`plainer`) | `packages/box/test` |
| `--sandbox serve`: the control socket forwarded from a folder of its own; requests mapped into the box's copy, outside folders refused | `packages/box/src/control.js` | `contract/sandbox.mjs` (serve); `packages/box/test` |
| The terminal screen on a terminal of the box's own; only what draws gets through | `packages/box/src/screen.js` (`screenFilter`), `packages/box/src/index.js` (`script`), `packages/box/src/inside.mjs` (the window's size) | `packages/box/test` |
| A repository's own settings never load in the sandbox | `bin/ghost.mjs` (`projectSettings`) | `contract/trust.mjs` covers the question itself |
