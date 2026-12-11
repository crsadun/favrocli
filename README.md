# favroclient v1.13.0

A command line client that authenticates to Favro and exports a card to Markdown,
with every image and attachment downloaded next to the file. The output is made for
an LLM: one `card.md` with relative links into an `assets/` directory.

Run `favro version` to print the version.

No npm dependencies. It needs Node 20 or newer (tested on Node 24).

## Install

Build the launcher once. It bundles the tool into one file and writes a
`favro.cmd` next to it:

```powershell
cd favroclient
npm install
npm run build          # writes dist\favro.cjs, dist\favro.cmd and dist\favro
```

Then call `dist\favro.cmd`, or add `dist` to your `PATH` and call `favro`.

You can also run it straight from the sources:

```powershell
node src\cli.js --help
```

### Why a launcher and not a single .exe

Node can build a single `favro.exe`. On some machines it does not run: building
it injects data into a copy of `node.exe`, which breaks the Authenticode
signature, and some endpoint protection quarantines a signed binary that no
longer matches its signature (access denied). The launcher
avoids this, because it never modifies a signed binary. It needs Node, which is
already installed. `scripts\build-exe.mjs` remains for a machine without that
restriction.

## 1. Create an API token

The Favro REST API does **not** accept your browser session or an Azure AD / SSO
token. It accepts HTTP Basic auth with your Favro user email and a personal API
token. OAuth2 is listed as a future feature, not a current one.

1. Log in to Favro in the browser with your Favro account, as usual.
2. Click your avatar, then **My profile**.
3. Open the **API tokens** tab and create a token.
4. Copy the token. Favro shows it once.

Favro's user interface is in English.

## 2. Log in

```powershell
favro login
```

It asks for your email and the token (the token input is hidden), verifies them
against `GET /organizations`, and lets you pick the organization.

The token is stored in `%USERPROFILE%\.favrocli\credentials.json`, base64 encoded,
**not encrypted**. The file sits under your user profile, so your Windows account
permissions protect it (SYSTEM, Administrators and you only). The tool runs no
PowerShell and starts no child process. The token never appears in a URL, a
command line or a log line. Keep the file private and revoke the token in Favro
if it leaks. Set `FAVRO_CONFIG_DIR` to move the directory.

Check the result:

```powershell
favro whoami
favro orgs
favro config          # shows the config file, the org and the Favro location
```

## Configure the Favro location

The Favro locations are stored in the same config file. The API location
defaults to `https://favro.com/api/v1`. The web location defaults to
`https://favro.com`, and the tool builds card deep links from it. Change them
without a new login:

```powershell
favro config set base-url https://favro.com/api/v1
favro config set web-url https://favro.com
favro config set org YOUR_ORG_ID
```

Per call, `--base-url <url>`, `--web-url <url>`, or the matching
`FAVRO_API_BASE_URL` and `FAVRO_WEB_URL` variables win over the stored value.

Remove the stored token:

```powershell
favro logout
```

Then revoke the token in Favro as well.

## 3. Export a card

```powershell
favro card ABC-1001
favro card ABC-1001 ABC-1002 ABC-1003      # a list, as many as fit
favro card 1001 --verbose
favro card ABC-1001 --json                   # machine readable result on stdout
favro card "https://favro.com/organization/<org>/<col>?card=ABC-1001"  # a pasted URL
```

Each argument is a sequential id (`ABC-1001` or `1001`) or a full Favro card
URL. The tool takes the id from the URL. One bad card does not stop the rest;
the run reports each card's status. `card.md` gets a deep link back to the card,
built from the Favro web URL and the card's collection.

## List cards on a board

A sequential id is org-wide, not per board. To find the ids on a board, list it:

```powershell
favro list --board "My Board"
favro list --board "My Board" --column "In progress"
favro list --board "My Board" --tag Epic --assignee "Cristiano"
favro list --board "My Board" --limit 20 --json
favro list --board "https://favro.com/organization/<org>/<collectionId>"
```

`--board` takes a board (widget) name, a widget id, a collection id, or a board
URL. A widget is one board. A collection groups several boards, so a collection
lists more cards.

Plain output is one line per card, in this order, separated by ` | `:

```
<sequentialId> | <column> | <tags> | <assignees> | <title>
```

The `sequentialId` is the number, for example `1001`. Pass it to `favro card`.
A missing tag or assignee shows as `-`. The count goes to stderr, so a pipe gets
only the card lines. `--json` prints an array with the same fields plus
`cardCommonId`, `cardId` and `archived`.

Filters (`--column`, `--tag`, `--assignee`) keep a card when the name contains
the text, case-insensitive. `--limit <n>` caps the number of cards. The command
reads every page of the Favro API. It is read only. It writes nothing.

## Show related cards

`favro links` shows the cards related to one card: its parent, its children, its
dependencies, and any card linked from its description. It is read only.

```powershell
favro links ABC-1001
favro links ABC-1001 --json
favro links <EPIC> --board "My Board"
```

Children come from a scan. Without `--board` the tool scans the card's own
collections. An epic's children usually live on a different board, so pass
`--board <name, id or URL>` to scan that board for the children.

The Favro API refuses a lookup by `cardCommonId` (HTTP 403). So a parent or a
dependency that is not in the scanned scope shows as `(no access)`. Pass the
board where it lives to resolve it. A read that fails is skipped; run with
`--verbose` to see which.

## Card dependencies

`favro depend` makes one card depend on another, or removes that. It writes to a
shared board, so it plans first (see "The write commands plan first"): without
`--yes` it resolves both cards and prints the plan (exit 2), and applies only
with `--yes`.

```powershell
favro depend ABC-2001 --on ABC-2002 --yes            # 2001 depends on 2002
favro depend ABC-2001 --on ABC-2002 --before --yes   # 2001 comes before 2002
favro depend ABC-2001 --remove ABC-2002 --yes        # remove the dependency
```

Both cards are a sequential id, a number or a card URL. The direction is
`--after` by default: CARD depends on OTHER, so CARD is after OTHER. `--before`
reverses it: CARD comes before OTHER. See the result with `favro links <CARD>`,
which lists the dependency as "this card is before" or "this card is after". The
command changes nothing else on the cards.

To change the direction of a dependency that already exists, run `--on` with the
other direction. Favro ignores an add for a pair that already has a dependency,
so the command removes the dependency first, then adds the new direction. It then
re-reads the card and fails (exit 1) if the direction did not change.

## Delete a card

`favro delete` deletes a card. It writes to a shared board, so it plans first:
without `--yes` it prints the plan (exit 2), and applies only with `--yes`.

```powershell
favro delete ABC-3001 --yes                         # delete the card (one board)
favro delete ABC-3001 --board "My Board" --yes   # delete one placement
favro delete ABC-3001 --all-boards --yes            # delete every placement
```

By default the command deletes one board placement, so a card on one board is
then gone. If the card is on several boards it refuses and lists them: use
`--board` to pick one placement, or `--all-boards` to delete every placement.

A deleted card goes to the Favro **Recycle Bin** and is restorable for 60 days
from the web UI (avatar menu, "Recycle bin"). There is no restore in the CLI,
because the API has no restore endpoint. The command uses `DELETE /cards/{cardId}`
with no query; the `everywhere=true` form returns 403 for a personal token. After
the delete it re-reads the card and fails (exit 1) if it is still there.

## List a board's custom fields

`favro field list` shows the custom fields in use on a board's cards. It is read
only. Use it to find a field's id and, for a select field, its value ids.

```powershell
favro field list --board "My Board"
favro field list --board "My Board" --json
```

Plain output is one line per field:

```
<name> | <type> | used <N> | id <customFieldId>
    <value>=<customFieldItemId>  <value>=<customFieldItemId>   (for a select)
```

Custom fields are org-level, and Favro hides an empty field on a card, so the
list is built by scanning the board's cards. A field with no value anywhere does
not appear. Names can repeat: a board can have several fields with the same
name, each with its own id. `--json` prints an array with
`customFieldId`, `name`, `type`, `enabled`, `usedOnCards` and `items`.

## The card template

The board's card template pre-fills new cards in the web app. A board that has a
default card template also applies it to cards created over the API, and it
**ignores the description you send at create**. My Board has one, so
`favro create` there gets the board skeleton and **drops** any `--template`,
`--description` or `--description-file` you pass (it is discarded, not doubled).
A board with no default template starts empty; use `--template` for that case.
To set your own text on a templated board, create the card, then
`favro update <CARD> --description-file <path>` — update replaces the description
(the template's tasks and custom fields stay). This tool ships the skeleton and
can emit it.

```powershell
favro template                 # print the active skeleton
favro template builtin         # print the built-in default skeleton
favro template info            # source, built-in capture date, editable path
favro template save            # save it to ~/.favrocli/card-template.md to edit
favro template save --force    # overwrite the saved copy
favro template sync --board "My Board" --yes   # refresh from the board
```

The template is configurable, so it survives a change on the board. The tool
resolves it in this order: `--template-file <path>`, then the
`FAVRO_CARD_TEMPLATE_FILE` variable, then `~/.favrocli/card-template.md`, then the
built-in default. Edit the saved file to change what `--template` emits.

The built-in default is a generic example. To use your own card format, save it
once with `favro template save` and edit `~/.favrocli/card-template.md`, or point
`FAVRO_CARD_TEMPLATE_FILE` at a file of your own. That local override is yours
only: it is not part of this tool and is not included in the distribution, so each
user sets up their own.

`favro template sync` refreshes the saved copy **from a board**. It creates one
temporary card, reads the template Favro applied, then deletes the card, so it
writes to a shared board and needs `--yes`. If the board has no default template,
it keeps the existing skeleton and exits 1. `favro template info` shows when the
built-in default was captured.

## The write commands plan first

`create`, `update`, `comment` and `template sync` write to a shared board. They
all resolve everything first — the card, the board, the column, the fields and
the assignees. Then `--yes` decides what happens:

- **Without `--yes`**: the tool prints the planned change ("Would ...") and exits
  **2**, and writes nothing. So you see whether the resolution succeeds before
  you apply it. A typo such as `--column "Doen"` fails here with the real
  error, not only on the `--yes` run.
- **A resolution error** (a wrong card, an unknown column, an ambiguous name, a
  bad value) exits **1**, the same with or without `--yes`.
- **With `--yes`**: the tool applies the change.

So exit 2 means "resolved, not applied", and exit 1 means a resolution error. A
script can tell them apart. With `--json`, the plan is a JSON object with
`"applied": false`.

```powershell
favro update ABC-4001 --column "Done"          # plan only, exits 2
favro update ABC-4001 --column "Done" --yes    # applies
```

## Create and update cards

Both write to a shared board, so both plan first (see above) and apply with
`--yes`.

```powershell
favro create --board "My Board" --name "New card" --template --yes
favro create --board "My Board" --name "Bug X" --column "In progress" --tag Bug --yes
favro create --board "My Board" --name "Y" --description-file note.md --yes --json
favro update ABC-5001 --name "New title" --yes
favro update ABC-5001 --template --yes
favro update ABC-6001 --field "Business Priority=High" --yes
favro update ABC-6001 --field "Rating=4" --field "Reported by=Jane Doe" --yes
favro update ABC-6001 --assign "Cristiano Sadun" --yes
favro update ABC-6001 --unassign "alex@example.com" --yes
favro update ABC-6001 --assign "Cristiano Sadun" --complete "Cristiano Sadun" --yes
favro update ABC-6001 --uncomplete "Cristiano Sadun" --yes
favro update ABC-4001 --column "Done" --yes
favro update ABC-7001 --board "My Board" --column "In progress" --yes
favro update ABC-8001 --tag "🐛 Bug" --tag "⚠️ Prod issue" --yes
favro update ABC-8001 --untag "Tech debt" --yes
```

`create` needs a board (a widget), not a collection. On a board with a default
card template (like My Board) Favro applies the template and **ignores**
any `--template`, `--description` or `--description-file` you pass at create. To
set your own text there, create the card, then `favro update <CARD>
--description-file <path>` (update replaces the description; the template's tasks
and fields stay). On a board with no default template, give the description with
one of `--template`, `--description` or `--description-file`. Repeat `--tag` for
several tags. `create` prints the new card's sequential id, cardId and URL.

`update` changes the card name, description, custom fields, assignees, tags
and/or column. It resolves the card and every `--field`, `--assign`,
`--unassign`, `--tag`, `--untag` and `--column` before the write, so a wrong id,
an unknown field, an ambiguous name, or a bad value changes nothing.

**Do not rewrite a description that has images.** The API returns each image in
`detailedDescription` as a presigned S3 link valid for about 24 hours. Writing
the description back stores those temporary links, so the images dead-link the
next day. Change such a description in the web interface, or only when it has no
images.

`--assign "<user>"` adds an assignee; `--unassign "<user>"` removes one. The user
is a name or an e-mail (case-insensitive); repeat either for several. An assignee
is the person on the card, which is **not** the `Reported by` custom field (set that
with `--field "Reported by=..."`).

`--complete "<user>"` marks that assignee's work done (the checkmark on the
avatar); `--uncomplete "<user>"` undoes it. The user must already be an assignee,
so pass `--assign` in the same call when the user is new.

`--column "<name or id>"` moves the card to that column on its board. A card has
one instance per board, so the move needs the board. Without `--board` the tool
uses the card's only board, and refuses with the list if the card is on more than
one. `--board <name, id or URL>` chooses the board. The column is matched by name
(case-insensitive) or id; several matches are refused with the ids. It prints the
old and the new column.

`--tag "<name>"` adds a card tag (the tags the board shows on the card);
`--untag "<name>"` removes one. Repeat either for several. The name is matched
against the organization's tags, case-insensitive; the emoji variation selector
(U+FE0F) is ignored, so `"⚠ Prod issue"` matches `"⚠️ Prod issue"`. A tag id works
too. An unknown name fails with the tags that contain the text; a name that
matches several tags fails with their ids. A tag that the card already has
(`--tag`) or does not have (`--untag`) is reported as unchanged, not as an error.
After the write the tool reads the card again and exits 1 if the tags are not as
planned. `--json` gives `tags.added`, `tags.removed` and `tags.unchanged`. A card
tag is not a Tags custom field; set that with `--field`.

Card tags in the API (measured 2026-11-12, on a throwaway card): `PUT
/cards/{cardId}` takes `addTagIds`/`removeTagIds` (tag ids) and
`addTags`/`removeTags` (tag names); all four work. `tags` in a `PUT` is ignored:
HTTP 200, no change, with ids or names. `tags` works only in `POST /cards` (create,
names). `addTags` with a name that matches no tag may create a new organization
tag (not tested),
so the tool resolves the name first and sends `addTagIds`. The tags belong to the
card: every placement of the card shows the same tags. The tool writes to the
board placement.

`--field "<name>=<value>"` sets a custom field; repeat it for several. The field
is matched by name (case-insensitive) among the board's fields, or by id. A name
that matches several fields is refused with the ids — pass the id to pick the
right one. The value is matched by
type: a select takes the value name, a rating a number 0-5, a members field a
user name or e-mail, a tags field tag names (comma-separate several). Run `favro
field list --board <BOARD>` to see the fields and their allowed values.

## A snapshot of my cards

`favro mine` prints one JSON snapshot of every card that you take part in. It is
read only. A tool that runs it each day and compares two snapshots sees every
change on those cards, because the Favro API has no activity log and no
`lastUpdated` on a card.

```powershell
favro config set key-prefix ABC-          # once: the text before the sequential id
favro mine --out C:\temp\mine.json
favro mine --prev C:\temp\mine.json --out C:\temp\mine.json   # the next run
favro mine --board "My Board" --pin ABC-1001
```

A card is in the set when you are an assignee, you created it, you are in a
members custom field (for example `Reported by`), the description or a comment
mentions you (`@<your name>`), or you wrote a comment. A card from `--prev`
stays in the set until it was archived in two runs in a row. `--pin` adds a card
always.

Without `--board`, the command scans the boards from `--prev` and the boards
that hold your todo-list cards. A card on another board is found only when you
are its assignee, or when you pass its board or pin it.

With `--prev`, comments are read only for cards in the set and for active cards
whose comment count changed. Measured on My Board (a few hundred cards): the
first run takes about 45 s, a run with `--prev` about 7 s.

Each card has `id`, `key`, `title`, `url`, `why` (the reasons it is in the set),
`fields` (a flat map of readable text: Board, Column, Archived, Members, Tags,
Tasks, Dependencies, Attachments, Start, Due, every custom field, Description)
and `comments`. `favro help --llm` has the full layout. Signed S3 image links lose
their signature query, so the text does not change on every run.

## Read and add comments

`favro comments` lists the comments on a card with their ids. It is read only.

```powershell
favro comments ABC-5001
favro comments ABC-5001 --json
```

Plain output groups the comments into threads: one block per comment,
`[<commentId>] <author> - <date>` then the text. A reply is indented and marked
`(reply to <rootCommentId>)`. JSON output adds `threadId` and `replyTo` to each
comment (`replyTo` is the root comment's id for a reply, or `null` for the first
comment of a thread). Use the id for a reply.

`favro comment` adds one comment to a card. It writes to a shared board, so it
plans first (see "The write commands plan first"): without `--yes` it resolves
the card and prints the plan (exit 2), and applies only with `--yes`.

```powershell
favro comment ABC-5001 --body "Waiting for review" --yes
favro comment ABC-5001 --body-file C:\temp\note.txt --yes
favro comment ABC-5001 --body "Agreed" --reply EXAMPLECOMMENTID1 --yes
```

Give the text with `--body <text>` or `--body-file <path>`, not both. The command
resolves the card first, so a wrong id fails before any write. It prints the new
`commentId` and the card URL. On a card with a description, Favro also adds a
block to the description (see "API comments add a block to the description").

**Mentions:** write the name in square brackets with `@`, as Favro shows it (for
example `[@Jane Doe]`), in the comment body. A plain `@Jane Doe` without the
brackets stays plain text and is not a mention (confirmed on a test card). The
name must match a member of the workspace.

**Links:** put each URL on its own line, after a blank line. A URL at the end of a
sentence did not show as a link (same comment). After the fix the stored text was
`...ready for test: \n\nhttps://github.com/...`. Read the comment back with
`favro comments <CARD> --json` to check both.

**Replies:** `--reply <commentId>` posts a real threaded reply, the same as
"Reply" in the Favro web interface. Every Favro comment carries a `threadId`; the
tool reads the parent comment's `threadId` and posts the new comment in that
thread (measured 2026-12-09: `POST /comments` with a `threadId` makes a real
thread). Reply to any comment in a thread and the reply lands in that thread. Get
the id from `favro comments <CARD>`.

The "Comments" panel: the panel at the right of an open card holds the
comments. Its "»" button closes the panel, and the comments then disappear from
the card view. The "Comments" button at the top right of the card opens the panel
again. The comment icon on a block opens the panel too.

### For an LLM agent

Tell the agent one line: the program location and the command. For example:

```
favro card <CARD_ID> --json
```

Then run `favro help --llm`. It prints a compact contract: the command, the
output layout, the exit codes, and the rule that the images are already on disk.
Point the agent at the `card.md` file the command writes.

### Credentials on the command line

Normally the stored credentials are enough. To pass them per call, in order of
preference:

```powershell
favro card ABC-1001 --email you@example.com --token-file C:\secret\favro.txt
favro card ABC-1001 --password-file C:\secret\favro-pw.txt
favro card ABC-1001 --token <value>        # visible in the process list
favro card ABC-1001 --password <value>     # visible in the process list
```

Prefer `--token-file` and `--password-file`. A bare `--token` or `--password`
appears in the process list and the shell history, and the tool warns when you
use one.

Both `ABC-1001` and `1001` work. The API expects the number, so the tool strips
the prefix and retries with the raw text if the number finds nothing.

Result. The default output is `~/.favrocli/cards`, under your user profile.
Your Windows account permissions protect it (SYSTEM, Administrators and you
only), like the config file. A card can hold internal data, so it must not land
in a shared or a OneDrive-synced folder. Use `--out` to choose another folder.

```
~/.favrocli/cards/
  ABC-1001/
    card.md            Markdown, with links rewritten to assets/
    card.raw.json      The raw API response, for checking anything the Markdown drops
    assets/
      diagram-c213c4ba.png
      spec-c7fee68a.pdf
```

`card.md` contains:

- YAML front matter: title, ids, dates, tags, assignees, every Rating field, counts
- Board placement: every board and column the card sits on
- Card data: tags, assignees, start and due date, time on board
- Custom fields: a table with the field name, its type and a readable value
  (Rating, Status, Members, Vote, Tags, Checkbox, Date, Timeline, Time, Link, …)
- Description: the card description as Markdown, with every image pointing at a
  local file in `assets/`
- Tasks: every tasklist as Markdown check boxes
- Attachments: local links
- Comments: in date order, with the author name, the date, the body and the
  attachments

## Options and environment

| Option | Meaning |
| --- | --- |
| `--out <directory>` | Where to write. Default `~/.favrocli/cards` |
| `--org <id>` | Use another organizationId for this run |
| `--base-url <url>` | Favro API location for this run |
| `--web-url <url>` | Favro web location for the card links |
| `--json` | Print the result as JSON on stdout |
| `--verbose` | Print every API call and every download to stderr |

| Variable | Meaning |
| --- | --- |
| `FAVRO_EMAIL` | Favro user email. Wins over the stored credentials |
| `FAVRO_TOKEN` | API token. Wins over the stored credentials |
| `FAVRO_TOKEN_FILE` | File that holds the API token |
| `FAVRO_PASSWORD` | Account password instead of a token |
| `FAVRO_PASSWORD_FILE` | File that holds the account password |
| `FAVRO_ORGANIZATION_ID` | Organization id |
| `FAVRO_API_BASE_URL` | Favro API location. Default `https://favro.com/api/v1` |
| `FAVRO_WEB_URL` | Favro web location. Default `https://favro.com` |
| `FAVRO_KEY_PREFIX` | Text before the sequential id in `favro mine`, for example `ABC-` |
| `FAVRO_CONFIG_DIR` | Where to store the credentials. Default `~/.favrocli` |
| `FAVRO_ASSET_HOSTS` | Extra hosts to download linked files from, comma separated |

Use the environment variables on a build server, where a stored login is not
available.

## How it handles the API

- **Base URL** `https://favro.com/api/v1`
- **Auth** `Authorization: Basic base64(email:token)`
- **Organization** the `organizationId` header on every route except
  `GET /organizations`, which is a user level route and rejects the header
- **Description format** `descriptionFormat=markdown`, so no HTML conversion is needed
- **Pagination** follows `requestId` and `page`, and echoes the
  `X-Favro-Backend-Identifier` header so every page hits the same backend node
- **Rate limits** reads `X-RateLimit-Remaining` and warns when fewer than 10 calls
  remain. On HTTP 429 it waits for the number of seconds in `X-RateLimit-Delay`
  (or `Retry-After`), otherwise it backs off exponentially. No limit is hard coded.
  Note: the Favro documentation spells the limit header `X-RateLimit-Limt`.
- **Attachments** are presigned S3 links that expire. They are downloaded without
  the `Authorization` header, because signed S3 links reject extra auth. A file on
  `favro.com` that returns 401 or 403 is retried with authentication.
  If a download fails, `card.md` gets a "Download problems" section listing the
  URL, so you can export the card again and get fresh links.

## Reference data

Cards refer to users, tags and custom fields by id. The tool reads `/users`,
`/tags` and `/customfields` once per run and resolves the names. If one of those
calls fails, the export still runs and shows the raw ids.

## Limits and open items

- **No OAuth2.** Favro API v1 supports Basic auth with a password or an API token
  only. The documentation names OAuth2 as a future feature.
- **The token acts as you.** It carries your Favro identity and your permissions,
  so a card you cannot open in the web interface stays unreadable here.
- **A personal token binds a shared service to one person.** For a service, ask
  for a dedicated Favro service account rather than using your own token.
- **The card deep link is not written** into `card.md`. The URL format is not
  documented, and a guessed URL would be worse than none.
- **Attachment field names** are not fully documented. The tool accepts
  `fileURL`, `fileUrl`, `url` and `href`, and `name`, `fileName` or `filename`.
  `card.raw.json` shows what the API actually returned.

## Attach a file

`favro attach` uploads a file as an attachment on a card. It writes to a shared
board, so it plans first (see "The write commands plan first"): without `--yes`
it resolves the card, reads the file and prints the plan (exit 2), and uploads
only with `--yes`.

```powershell
favro attach ABC-1001 --file C:\temp\report.pdf --yes
favro attach ABC-1001 --file notes.md --comment "Added the notes" --yes
favro attach ABC-1001 --file data.bin --mime-type application/octet-stream --yes
```

The file goes to `POST /cards/<cardId>/attachment` as raw bytes. Favro lists it
under the card description in the web interface. The maximum is 10 MiB; a larger
file is refused before any request. The MIME type is guessed from the extension
(`txt`, `md`, `pdf`, `png`, `jpg`/`jpeg`, `json`, `csv`), or pass `--mime-type`.

With `--comment <text>` the tool also posts that text as a normal comment on the
card after the upload (a separate comment, not a file attached to a comment).

It prints the attachment name and size. It does **not** print the `fileURL`,
which is a presigned S3 link. `--json` prints
`{ cardId, sequentialId, name, size, mimeType, commentId }`.

## Layout

```
src/cli.js       Commands, argument parsing, hidden token prompt
src/config.js    Credential store (base64, file permissions), env fallback
src/api.js       HTTP client: auth, headers, pagination, rate limit back off
src/list.js      Resolves a board and lists its cards
src/links.js     Parent, children, dependencies and description links
src/mine.js      The snapshot of my cards (favro mine)
src/fields.js    Lists a board's custom fields and builds field updates
src/tags.js      Resolves card tag names and plans a tag change
src/template.js  The built-in card skeleton and its capture date
src/assets.js    Finds asset URLs, downloads them, rewrites the links
src/export.js    Builds card.md from the card, the comments and the reference data
test/            Unit tests without network: npm test
```

## Give it to a colleague

Build a distributable zip:

```powershell
npm run package
```

It writes `release\favrocli.zip`. The zip holds the bundled tool, the three
launchers, the `README.md`, an `INSTALL.md` and the installers. It carries no
credentials.

The colleague unzips it and runs the installer: `install.cmd` on Windows,
`bash install.sh` on macOS and Linux. The installer checks Node 20 or newer and
offers to install it (winget or Homebrew), copies the files to a folder
(default `C:\tools\favrocli` or `~/tools/favrocli`), puts that folder on the
PATH, and runs `favro version` and `favro help --llm` as a test. On Windows,
without administrator rights, it changes the user PATH and says how to get the
machine PATH. Then the colleague runs `favro login` with their own Favro API
token. The installer sources are in `scripts/install/`.

## License

Apache License 2.0. Copyright 2026 Cristiano Sadun. See [LICENSE](LICENSE).
