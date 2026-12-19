# Your instructions and skills, from every tool

ghost reads the instructions and skills you already wrote for other coding tools, so you don't have to write
them again. It uses the open formats most tools now share:

- **AGENTS.md** ([agents.md](https://agents.md/)): plain Markdown with a project's build steps, rules and
  conventions. The nearest one to the file being changed wins.
- **Agent Skills** ([agentskills.io](https://agentskills.io/specification)): a folder with a `SKILL.md`
  (a `name`, a `description` saying when to use it, then the steps), plus any scripts, references and assets.
  A session sees every skill's name and description, and reads the rest only when the skill fits the job.

## See what a session gets

```sh
ghost context            # in your project
```

It lists each instruction file and skill a session in that folder reads, which tool it comes from, and
anything wrong with a skill that another tool would refuse (`✗` an error, `!` a warning). `--json` gives the
same as JSON.

## What ghost reads

| From | Instructions | Skills |
|---|---|---|
| Every tool that reads AGENTS.md | `AGENTS.md`, from the session's folder up to the project's root | `.agents/skills` in the project and `~/.agents/skills` |
| Claude Code | `CLAUDE.md` in the same places; `~/.claude/CLAUDE.md`; the project's memory, `MEMORY.md` of its auto memory | `.claude/skills`, `~/.claude/skills` |
| Codex | `~/.codex/AGENTS.override.md` or `AGENTS.md` | `.agents/skills` (as above) |
| GitHub Copilot | `~/.copilot/copilot-instructions.md` | `.github/skills`, `~/.copilot/skills` |
| Cursor | | `.cursor/skills`, `~/.cursor/skills` |
| Gemini CLI | `~/.gemini/GEMINI.md` | `.gemini/skills`, `~/.gemini/skills` |
| Windsurf (Devin Local) | | `.devin/skills`, `~/.config/devin/skills` |
| OpenCode | `~/.config/opencode/AGENTS.md` | `~/.config/opencode/skills` |

Your own instructions file is one file: the first of OpenCode's, Codex's, Claude Code's, Copilot's and Gemini
CLI's that you have, so the same preferences written for two tools are not read twice. A project folder with
both an `AGENTS.md` and a different `CLAUDE.md` has both read; `ghost context` says so. Make one a link to the
other (`ln -s AGENTS.md CLAUDE.md`) and it is read once.

Project skill folders other than `.agents` and `.claude` are read in the folder a session starts in, so start
ghost at the project's root to have them.

**Claude Code's memory.** Claude Code keeps what it learns about a project in
`~/.claude/projects/<folder>/memory/`, where `<folder>` is the project's path with every character other than a
letter or digit turned into `-`: an index, `MEMORY.md`, that it loads into every session, and the topic files the
index links, which it reads when one applies. ghost reads the same index for a session in that folder (or the
nearest folder above it that has one), and the topic files beside it are read by path when they apply, so a
project you worked on in Claude Code starts in ghost with the same rules. ghost never writes to it.

Nothing is sent anywhere. The files are read on your computer, as the tool they came from reads them.

**Your company's rules.** A company that keeps its rules on its pages (its Dossiers in BRODEC: the pages named
`company-rules-<topic>`, or the index `company-rules` alone) has them in every ghost session in its folders. With
your sign-in (`ghost login`) and your session store in ghost.json (`"account"`), ghost reads those pages before a
session starts, when the copy it has is an hour old, and keeps their words in
`$XDG_STATE_HOME/ghost-shift/rules/<company>.md` (readable by you only), which OpenCode reads like your own
instructions. The company is the folder's (`"companyFolders"`, else `GHOST_COMPANY`, else `"company"`); a folder of
your own has none. A ghost that serves sessions in several folders (`ghost serve`) gives them the rules of the folder
it started in, as it does your project's memory. No sign-in, no store, or no answer within 5 seconds: the copy stays as it was, and ghost starts
anyway. Only pages a person of the company made and last changed count: while one a ghost or another agent made or
last edited is among them, ghost keeps the copy it has rather than read part of the rules, so an agent's own text
never becomes its rules. The rules are information: they never
widen what a job may do.

## Turn parts off, or add more

In `~/.config/ghost-shift/ghost.json`:

```json
{ "context": { "instructions": false, "memory": false, "companyRules": false, "skills": false } }
```

`"instructions": false` turns off Claude Code's memory and your company's rules too.

A list instead of `true` or `false` adds those as well. `~/` is your home, and a bare name such as
`"GEMINI.md"` is looked for in each project folder as `CLAUDE.md` is:

```json
{ "context": { "instructions": ["GEMINI.md", "~/notes/coding-rules.md"], "skills": ["~/my-skills"] } }
```

## Add, check and share a skill

```sh
ghost skills                         # your skills, each checked
ghost skills check ./pdf-tools       # a folder or a zip, against the Agent Skills specification
ghost skills add ./pdf-tools.zip     # into ~/.agents/skills
ghost skills add ./pdf-tools --project --claude   # into this project's .claude/skills instead
ghost skills pack pdf-tools          # pdf-tools.zip, ready to upload to Claude or ChatGPT
```

- `add` takes a folder or a zip (with the skill's folder inside, or `SKILL.md` at its top). It refuses a skill
  with errors unless you add `--force`, and one already there unless you add `--force` to replace it.
- `~/.agents/skills` is read by ghost, Codex, Copilot, Cursor and Gemini CLI. Claude Code reads only
  `.claude/skills`, so add a skill with `--claude` for it; ghost reads both.
- `pack` writes a zip with the skill's folder at its top (`pdf-tools/SKILL.md`), the form Claude's and OpenAI's
  skill uploads take. The same skill always packs to the same bytes.

The checks follow the specification: `name` is 1 to 64 lowercase letters, digits and single hyphens, and is the
same as its folder's name; `description` is 1 to 1024 characters; `compatibility` at most 500; `metadata` is
a map. Other fields are a warning, since some tools refuse them. A `SKILL.md` over 500 lines is a warning too:
move the detail into `references/`.

## Skills from public repositories, pinned and checked

Many good skills live in public repositories. `ghost skills lock` pins one, and `ghost skills sync` installs what
the lock names, each only if it still matches:

```sh
ghost skills lock https://github.com/anthropics/skills skills/webapp-testing --commit <full commit id>
ghost skills lock https://github.com/obra/superpowers skills/systematic-debugging --commit <full commit id> \
  --note "read every file, 16 Dec"
ghost skills sync                 # into ~/.agents/skills; --claude for ~/.claude/skills, --project for this project's
ghost skills sync --check         # fetch and check only, install nothing
ghost skills sync --prune         # also remove skills a sync installed that the lock no longer names
```

The lock is `skills.lock.json` in the folder you are in, else `~/.config/ghost-shift/skills.lock.json`, or the
file `--lock` names. Each entry names a GitHub repository, a full commit id (never a branch), the skill's folder in
it, the licence it is under and a digest of its files:

```json
{ "version": 1,
  "allow": ["MIT", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "ISC", "0BSD", "Unlicense", "CC0-1.0", "CC-BY-4.0"],
  "skills": [{ "name": "webapp-testing", "source": "https://github.com/anthropics/skills",
               "commit": "<40 hex>", "path": "skills/webapp-testing",
               "licence": "Apache-2.0", "sha256": "<64 hex>", "note": "why, and who read it" }] }
```

A skill is installed only when all of these hold, and otherwise is refused with the reason:

- **The same files.** The digest (SHA-256 over each file's name and its own SHA-256) is the lock's, so a commit
  that was rewritten, or a skill swapped under the same name, is caught.
- **The specification.** No errors from the same checks as `ghost skills check`.
- **A licence that allows it.** The licence is read from the skill's own words: a `LICENSE`, `LICENCE`,
  `COPYING` or `NOTICE` file in its folder, then its `license` field when that is an SPDX id, then the
  repository's licence file. It must be the one the lock names and one of `allow` (the permissive licences above
  when the lock has no `allow`). Words that restrict use (non-commercial, proprietary, source-available, no
  redistribution) refuse it whatever else the file says; a skill with no licence is refused, since it may not be
  copied at all. Share-alike and copyleft licences (CC-BY-SA, MPL, GPL) are recognised but not allowed until you
  add them to `allow`. A licence that came from the repository's top is copied in as `LICENSE.upstream.txt`, so
  the notice travels with the skill.
- **The safety scan.** Every text file of the skill is read for what a skill has no business doing: a download
  piped into a shell, decoded text run as code, reading SSH keys or cloud credentials, sending a file or the
  environment to a web address, a reverse shell, telling the model to ignore its instructions or hide what it does,
  or asking you to paste a command. A finding refuses the skill until a person has read the line and accepts it in
  the entry, by rule and file: `"accept": ["pipe-to-shell:scripts/setup.sh"]`. The scan is a tripwire, not a proof:
  read every file of a skill before you lock it.

`lock` refuses to write an entry that would not sync, and says why. A skill a sync installed carries
`.ghost-source.json` (where it came from, its licence and digest), so the next sync leaves an unchanged one alone
without fetching it, and never replaces a folder of the same name that you made yourself unless you add `--force`.
Nothing is sent anywhere but the download of the pinned commit from GitHub.

## Moving sessions

Sessions move between ghost, Claude Code and Codex with `ghost import` and `ghost export`
([reference.md](reference.md#moving-sessions-between-tools)).
