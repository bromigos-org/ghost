# ghost in Herdr

[Herdr](https://herdr.dev) is a terminal with panes for coding agents, and a list of them all: which one works, which one
waits for you. A ghost session in a Herdr pane is in that list by itself. There is nothing to set up.

- **Its name** is "ghost · " and the session's title, such as "ghost · Fix the login form". Before the first message it is "ghost".
- **Working**: its turn runs, or a helper of it still does.
- **Blocked**: it waits for you. A permission or a question is open, here or in a helper. One that AUTO mode answers doesn't count.
- **Idle**, or **done** until you looked: nothing runs.
- **Helpers** have no line of their own. They are a count: "working · 2 helpers".
- When you leave ghost, or it is killed, its line goes.

A click on the line opens the pane, and so does `herdr agent focus <pane>`. `herdr agent send <pane> "text"` types into the
session's prompt without sending it; `herdr pane send-keys <pane> enter` sends it.

What Herdr shows depends on its own settings. As it comes, the list has the name and a sign for the state. The words
("working · 2 helpers") show with `state_text` in its `[ui.sidebar.agents]` rows.

## A session in tmux

Herdr doesn't look into tmux. A ghost that runs there doesn't report: it can't know which terminal shows it, or whether
one does. The terminal that is attached can:

```sh
ghost pane --session ses_lead --label "VECTOR · Lead" -- tmux attach-session -t =lead
```

It runs the command, and as long as that runs, the pane is in the list with what the session does. Two terminals on one
session have a line each, and detaching takes only its own away. `--label` is the name to show; without it the name is
"ghost · " and the title. Outside Herdr it only runs the command. On bromigOS, `bromigos lead` does this for you.

## Not in the list

- `ghost run`, `ghost serve`, and a ghost started by another program without a terminal.
- A Herdr that itself runs inside tmux, screen or Zellij: its panes look like theirs.
- With `ghost --sandbox` the line says "ghost · sandbox" and no state, since the session's record stays in the box.

## Turn it off

```json
{ "herdr": false }
```

in `~/.config/ghost-shift/ghost.json`. Where Herdr isn't, nothing is sent and nothing waits for it.

## What is sent

Only to Herdr, over its socket on this computer: the name, the state, the number of helpers and the session's id. Herdr
doesn't show the id; version 0.7.4 keeps ids only for the agents it knows itself, and drops ghost's.
