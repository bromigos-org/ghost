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

## Turn parts off, or add more

In `~/.config/ghost-shift/ghost.json`:

```json
{ "context": { "instructions": false, "memory": false, "skills": false } }
```

`"instructions": false` turns off Claude Code's memory too.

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

## Moving sessions

Sessions move between ghost, Claude Code and Codex with `ghost import` and `ghost export`
([reference.md](reference.md#moving-sessions-between-tools)).
