# Tickets from a ghost session

Work found in a session that shouldn't be done now (a bug next to the one you're fixing, a gap, a follow-up)
can become a ticket in your company's tracker without leaving the terminal. The Lead files one with its
`ticket` tool, and you can file one with `ghost ticket "<title>"`. Every ticket says which company and
project it went to.

This is an optional connector, **off by default**. ghost works the same without it, and nothing about any
company is in ghost itself. It needs two things you provide:

- **A ticket service**: a small HTTP service that holds your tracker's credentials and files the item. The
  tracker's token is never on your machine, in `ghost.json` or in a model's reach. Run your own, or use one
  your company runs. The protocol is below.
- **A company map**: a JSON file in your own config that says which repositories belong to which company
  and project.

## Set it up

```sh
ghost tickets setup --url https://tickets.example --companies ~/.config/ghost-shift/companies.json
```

`setup` reads the map, asks the service who it is with the key (typed when asked, or piped in with
`--key-stdin`), and saves nothing if either fails. Then it keeps the service's URL and the map's path in
`ghost.json`. The key goes in your login keyring, or in a file only you can read
(`~/.config/ghost-shift/tickets.key`) where there is no keyring, as the gateway's key does. It is never
written into `ghost.json`. `GHOST_TICKETS_KEY` in the environment overrides it.

```json
{ "tickets": { "url": "https://tickets.example", "companies": "companies.json", "key": "keyring" } }
```

A relative `companies` path is read from `ghost.json`'s own folder.

`"tickets": false`, or no `tickets` at all, turns it off. The Lead then has no `ticket` tool.

## The company map

```json
{
  "schema": 1,
  "companies": [
    {
      "id": "acme",
      "name": "Acme",
      "orgs": ["acme-org"],
      "exclude_repos": ["scratch-*"],
      "projects": [
        { "id": "WEB", "name": "Website", "default_repo": "site" },
        { "id": "OPS", "name": "Operations", "repos": ["infra", "runbooks"] }
      ]
    }
  ]
}
```

`id` is a company's short name, which the ticket service knows it by. `orgs` are its GitHub owners, and
`exclude_repos` (names or globs) are repositories that aren't its. A project's `id` is the tracker's
identifier for it. Its `default_repo` and `repos` say which repositories' work goes there.

## Which company and project

ghost reads the folder's git remote (`origin`, else the first) and looks it up in the map:

1. A place you chose for this folder before, or for a folder above it, wins.
2. Otherwise, the companies whose `orgs` have the remote's owner, unless the repository is excluded.
3. Of their projects, the ones whose `default_repo` is the repository or whose `repos` list it. When none
   name it, all of the company's projects count.
4. One company and one project: that's where the ticket goes.

When it could be several, or the folder has no remote, or no company has it, ghost asks.
- `ghost ticket` at a terminal shows the choices as a numbered list.
- The Lead's tool returns them, and the Lead asks you, then files again with the project you chose.

Either way the answer is kept for that folder (`~/.local/state/ghost-shift/ticket-places.json`), so it
asks once. `ghost tickets where` shows where this folder's tickets go and why. `--project <ID>` or
`--project <company>/<ID>` says it outright.

## What a ticket says

A ticket has two readers, in order:
1. **The person who decides.** They need the outcome, why it matters and what yes or no leads to, in under
   a minute.
2. **Whoever does the work.** They need the files, the evidence and a check.

ghost lays the ticket out from its fields; nobody writes layout:

- **The title** names the result a person would notice, starting with a verb: "Make the cart total match
  the receipt". It is 8 to 70 characters, with no code, paths, flags, ids, references or `Prefix:`.
- **What this is**, **Why it matters**, **If you accept**, **If you decline**, **Size and risk**: one to
  three short sentences each, in everyday words, none saying the same as another, with no commands, paths
  or ids.
- **Who raised it**: ghost writes it. It says the Lead of a ghost session, or the person who ran
  `ghost ticket`.
- **Details for whoever does the work**:
  - the files;
  - the evidence;
  - **Done when**: one check someone can run or read;
  - a starting point and what's not in scope, if known;
  - the kind and size;
  - the repository.
- Last, one line: `For the system: key ghost-session/<session>/<hash>` (or `ghost-cli/<hash>`). The key is
  the ticket's identity: the same ticket from the same session is filed once.

A ticket that falls short is not sent. ghost says what to fix, and the Lead fixes it and files again. The
rules follow [Ghost Shift's ticket standard](https://github.com/bromigos-org/ghost-shift).

**`ghost-ready`.** `--ready` (or the tool's `ready: true`) asks the service to hand the ticket to the
company's ghosts as soon as it is filed. The Lead sets it only when you asked for that. Whether a ticket
filed this way may start work is the service's and the company's rule, not ghost's.

## Filing one yourself

```sh
ghost ticket "Make the cart total match the receipt" \
  --what "The cart shows a total that is a cent off for some baskets of three items." \
  --why "Two customers wrote in this week about wrong totals on their receipts." \
  --accept "A ghost rounds the total the way the receipts do, and adds a test." \
  --decline "Totals stay a cent off now and then, and support keeps answering emails." \
  --risk "Small: about 20 lines in the cart. Low risk, with a test." \
  --done-when "The cart test for a three-item basket passes with the receipt's total." \
  --files cart.py,test_cart.py --kind fix --size 20
```

At a terminal, ghost asks for each section you left out. Other options:
- `--dry-run` shows the ticket and where it would go, and sends nothing.
- `--json` prints the outcome as JSON.
- `--from ticket.json` reads the fields from a file.

It answers with the item: `Filed ACME-41 in Acme / Website (WEB): Make the cart total match the receipt`.

## The protocol (ghost-shift.tickets/1)

Every request carries `Authorization: Bearer <key>`.

`GET <url>/v1/ghost/hello` answers `200 { "schema": 1, "protocol": "ghost-shift.tickets/1", "companies":
["acme", ...] }`. `401` or `403` means the key is refused.

`POST <url>/v1/ghost/tickets` takes:

```json
{
  "schema": 1,
  "company": "acme",
  "project": "WEB",
  "key": "ghost-session/ses_.../3f2a9c0d1e7b",
  "title": "Make the cart total match the receipt",
  "text": "What this is\n...\n\nFor the system: key ghost-session/ses_.../3f2a9c0d1e7b",
  "ready": false,
  "origin": { "repo": "acme-org/site" }
}
```

It answers `200 { "result": "created" | "present" | "refused", "ref": "WEB-41", "url": "https://...", "why": "..." }`.
- `present`: an item with this key exists already, and nothing new was filed.
- `refused`: the service's own rules said no, and `why` says which.

`text` is plain text: the service escapes it for its tracker. ghost sends nothing else. It doesn't send
your folder's path, the session's messages or your code.

Each call to the Lead's tool is a `ticket.filed` event on the session's stream
([control-socket.md](control-socket.md)). The event has the result, the company, project, ref, url, title
and `ready`.
