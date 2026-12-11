# Changelog

All notable changes to favroclient. Dates are when the work was done.

## 1.13.0 - 2026-12-11

Attach a file to a card, and a description-image warning.

- New `favro attach <CARD> --file <path> [--mime-type <type>] [--comment <text>]
  --yes [--json]`. It uploads the file as a card attachment (`POST
  /cards/<cardId>/attachment` with the raw bytes). It plans first (exit 2 without
  `--yes`), refuses a file over 10 MiB before any request, guesses the MIME type
  from the extension, and with `--comment` posts a normal comment after the
  upload. It prints the attachment name and size, never the presigned `fileURL`.
- `FavroApi.request` gained a raw-body path for the upload, so retries, rate
  limits and the backend-identifier header work as for the JSON calls.
- Documented a caveat on `update --description`: the API returns description
  images as presigned S3 links valid about 24 hours, so rewriting a description
  that has images dead-links them the next day.
- Removed the note about API comments adding a "started a comment thread via API"
  block to the description: Favro no longer adds it.
- New unit tests in `test/attach.test.js`.

## 1.12.0 - 2026-12-09

Threaded replies. `favro comment --reply <commentId>` now posts a real threaded
reply, the same as "Reply" in the Favro web interface, instead of a new comment
that quotes the parent.

- Every Favro comment carries a `threadId`. `--reply` reads the parent comment's
  `threadId` and posts the new comment in that thread (`POST /comments` with a
  `threadId`). Replying to any comment in a thread lands the reply in that thread.
- `favro comments` groups the comments into threads: a reply is indented and
  marked "(reply to <rootCommentId>)". JSON output adds `threadId` and `replyTo`
  to each comment.
- README, `help` and `help --llm` describe the new behaviour. New unit tests in
  `test/comments.test.js` cover the request body and the thread output.

## 1.11.1 - 2026-11-12

Document the description block that API comments add. No behaviour change.

- On a card with a description, every comment posted through the API adds a
  block "<user> started a comment thread via API" to the description. A web
  comment does not. Headers do not change it, and the API cannot remove it.
- README (section on comments), `help` and `help --llm` describe the block, how
  to remove it in the web interface, and how to open a closed "Comments" panel.

## 1.11.0 - 2026-11-12

Card tags on `favro update`.

- `favro update <CARD> --tag <name>` adds a card tag; `--untag <name>` removes one.
  Repeat either for several. The name is matched against the organization's tags,
  case-insensitive, with emoji; the variation selector U+FE0F is ignored. A tag id
  works too. An unknown or ambiguous name fails before any write, with the
  candidates.
- A tag that the card already has (`--tag`) or does not have (`--untag`) is
  reported as unchanged, not as an error.
- The tool reads the card back after the write and exits 1 if the tags are not as
  planned. `--json` includes `tags.added`, `tags.removed` and `tags.unchanged`.
- API (measured 2026-11-12): `PUT /cards/{cardId}` takes `addTagIds`/`removeTagIds`
  and `addTags`/`removeTags`. `tags` in a `PUT` is ignored (HTTP 200, no change).
- Unit tests without network (`npm test`, `node --test`).

## 1.10.1 - 2026-11-09

Correct the rule for mentions and links in comments. No behaviour change.

- A mention needs square brackets: `[@Jane Doe]`. A plain `@Jane Doe` stays
  plain text and is not a mention (measured 2026-11-09). 1.9.0 said the opposite.
- A URL at the end of a sentence did not show as a link. Put each URL on its own
  line, after a blank line.
- README and `help --llm` say this, and tell the agent to read the comment back.

## 1.10.0 - 2026-11-07

A snapshot of "my" cards for change tracking.

- New read-only command `favro mine`. It prints one JSON snapshot of every card the
  user takes part in: assignee, creator, a members custom field, a mention in the
  description or a comment, or an own comment. The `fields` map holds readable text,
  so a consumer compares two snapshots without Favro knowledge.
- `--prev <file>` passes the previous snapshot. Comments are then read only for
  cards in the set and for active cards whose comment count changed. A card from
  the previous snapshot stays in the set until it was archived in two runs in a row.
- `--pin <CARD>` adds a card always. `--board` chooses the boards to scan; without
  it, the boards from `--prev` and the boards of the todo-list cards.
- The snapshot removes the signature query from presigned S3 image links, because
  Favro signs them again on every read.
- New config key `key-prefix` (and `--key-prefix`, `FAVRO_KEY_PREFIX`): the text
  before the sequential id, for example `ABC-`. The API does not expose it.

## 1.9.0 - 2026-11-04

Document that @mentions in comments work over the API.

- `favro comment` already posts mentions: write `@` and the person's name as Favro
  shows it (for example `@Jane Doe`) in the comment body, and Favro resolves the
  mention and e-mails the person. Measured that this works over the API. A read of
  the comment (in `favro comments`) returns the mention as plain `@Name` text,
  because Favro stores it that way; the plain text does not mean the mention failed.
- Added this to `favro help`, `favro help --llm` and the README, so an agent does
  not wrongly warn that the mention might be plain text. No behaviour change.

## 1.8.1 - 2026-11-02

Clearer message when `favro delete` gets an unknown card.

- The Favro API returns 403 (not an empty list) when a card is resolved by a
  sequential id that does not exist or that the user cannot see. `favro delete` now
  maps that 403 on the initial read to "Card not found, or you cannot access it",
  instead of the generic "refused the request". A 403 on the delete itself still
  shows the refusal message.

## 1.8.0 - 2026-11-02

Delete a card.

- `favro delete <CARD> [--board <name|id|url> | --all-boards] --yes [--json]` —
  delete a card. By default it deletes one board placement, so a card on one board
  is then gone; a card on several boards is refused with the list, and `--board`
  picks one placement while `--all-boards` deletes every placement. It plans first
  (prints the plan and exits 2 without `--yes`), and after the write it re-reads
  the card and fails (exit 1) if it is still there.
- The deleted card goes to the Favro Recycle Bin and is restorable for 60 days
  from the web UI (avatar menu, "Recycle bin"). The API has no restore endpoint.
  The move is `DELETE /cards/{cardId}` with no query; the `everywhere=true` form
  is not used because it returns 403 for a personal token.

## 1.7.3 - 2026-11-02

Let `favro depend` change the direction of an existing dependency.

- `favro depend <CARD> --on <OTHER>` with a dependency that already exists in the
  other direction now changes the direction. Favro ignores `addDependencies` for a
  pair that already has a dependency, so an add alone could not flip it: the
  command reported success but the direction stayed. The command now removes the
  dependency first and then adds the new direction.
- The post-write check now verifies the direction (`isBefore`), not only that the
  dependency is present, so it no longer reports a flip that did not happen.

## 1.7.2 - 2026-11-02

Fix the dependency direction in `favro depend` and `favro links`.

- `isBefore` on a dependency describes the OTHER card (the one in the entry):
  isBefore=true means the other card comes before this card. The tool had this
  backwards, so `--after`/`--before` were swapped against the Favro board, in both
  the write and the read.
- `favro depend --after` (default) now stores isBefore=true (CARD after OTHER),
  and `--before` stores isBefore=false. `favro links` now reads isBefore=true as
  "this card is after". The user-facing meaning of --after/--before and the
  README are unchanged; only the wrong internal mapping is fixed.

## 1.7.1 - 2026-11-02

Fix `favro depend`: it reported success but wrote nothing on some cards.

- A dependency references a card's BOARD placement cardId. A card can have
  several instances (a board placement plus non-board ones such as a todo list),
  and `cards[0]` is often a non-board instance. The command used `cards[0].cardId`
  for the other card, so Favro accepted the request (HTTP 200) and ignored it.
  The command now uses each card's board placement cardId, and prefers a board
  both cards share.
- The command now re-reads the card after the write and fails (exit 1) if the
  dependency is not there (for add) or is still there (for remove). So it no
  longer reports a change that did not happen.

## 1.7.0 - 2026-11-02

Card dependencies.

- `favro depend <CARD> --on <OTHER> [--before|--after] --yes` adds a dependency,
  and `favro depend <CARD> --remove <OTHER> --yes` removes it. Both cards are a
  sequential id, a number or a card URL. `--after` (default) means CARD depends
  on OTHER (CARD is after OTHER); `--before` reverses it. It resolves both cards
  first, prints the plan and exits 2 without `--yes`, and exits 1 on a resolution
  error. See the result with `favro links <CARD>`.
- Verified against the live API: the write is PUT /cards/{cardId} with
  `addDependencies` ({cardId, isBefore}) or `removeDependencies` ([cardId]).

## 1.6.0 - 2026-10-21

Plan first on the write commands.

- `create`, `update`, `comment` and `template sync` now resolve everything (the
  card, the board, the column, the fields, the assignees, the reply parent)
  before they look at `--yes`. Without `--yes` they print the planned change
  ("Would ...") and exit **2**, and write nothing. A resolution error (a wrong
  card, an unknown column, an ambiguous name, a bad value) exits **1**, the same
  with or without `--yes`. With `--yes` they apply the change.
- So exit 2 means "resolved, not applied", and exit 1 means a resolution error.
  A typo now shows its real error on the plan run, not only on the apply run.
  With `--json` the plan is a JSON object with `"applied": false`.

## 1.5.0 - 2026-10-21

Move a card to another column.

- `favro update <CARD> --column "<name or id>" [--board <name|id|url>] --yes` —
  move a card to a column on its board. A card has one instance per board, so the
  move needs the board: without `--board` the tool uses the card's only board and
  refuses with the list if the card is on more than one. The column is matched by
  name (case-insensitive) or id; several matches are refused with the ids. It
  prints the old and the new column. Measured against the live API: the move is
  PUT /cards with both `columnId` and `widgetCommonId` (`columnId` alone does not
  move the card). `--column` combines with the other update options.

## 1.4.0 - 2026-10-09

Assignees.

- `favro update <CARD> --assign "<user>" --unassign "<user>" --yes` — add or
  remove a card's assignees. The user is a name or an e-mail, matched
  case-insensitively; repeat either for several. Verified against the live API
  (`addAssignmentIds` / `removeAssignmentIds`). An assignee is the person on the
  card, not the "Reported by" custom field.
- `favro update <CARD> --complete "<user>" --uncomplete "<user>" --yes` — mark an
  assignee's work done or not done (the checkmark on the avatar). Verified against
  the live API (`completeAssignments: [{userId, completed}]`). The user must
  already be an assignee; pass `--assign` in the same call when the user is new.

## 1.3.0 - 2026-10-08

Comments: read and reply.

- `favro comments <CARD> [--json]` — list the comments on a card with their ids,
  author, date and text. Read only.
- `favro comment <CARD> --reply <commentId> --body <text> --yes` — reply to a
  comment. Favro card comments are a flat list with no threads (measured: the API
  ignores every parent/reply field), so the reply posts a new comment that quotes
  the parent. A wrong commentId fails before any write.

## 1.2.0 - 2026-09-19

Custom fields.

- `favro field list --board <BOARD> [--json]` — list the custom fields in use on
  a board's cards: name, type, usage count, id, and, for a select, its values
  with their ids. Read only. Duplicate names (several fields can share a name) each show with their own id.
- `favro update <CARD> --field "<name>=<value>" [--field ...] --yes` — set one or
  more custom fields on a card. The field is matched by name (or id) and the
  value by name: a select takes the value name, a rating a number 0-5, a members
  field a user name or e-mail, a tags field tag names. An unknown field, an
  ambiguous name, or a value that is not allowed fails before anything is
  written, and lists the valid options.

## 1.1.2 - 2026-09-19

- Document the create-time template collision: on a board with a default card
  template (My Board), Favro applies the template and ignores the
  description sent at create. To set your own text, create the card, then
  `favro update <CARD> --description-file <path>`. Corrected the earlier wording
  that said the skeleton was doubled; it is discarded.

## 1.1.1 - 2026-09-18

- Help states, for every command, what happens when an option is omitted (the
  defaults), in both `favro help` and `favro help --llm`.

## 1.1.0 - 2026-09-18

New commands beyond reading a card.

- `favro list --board <BOARD>` — list a board's cards, with column, tag,
  assignee and limit filters. Read only, paginated.
- `favro links <CARD>` — show a card's parent, children, dependencies and the
  cards linked from its description.
- `favro comment <CARD> --body <text> --yes` — add one comment.
- `favro create --board <BOARD> --name <TITLE> --yes` — create a card.
- `favro update <CARD> --yes` — change a card's name or description.
- `favro template` — print, save or sync the card skeleton.
- `favro version` — print the version.
- Writes require `--yes`. Card output defaults to `~/.favrocli/cards`. The config
  gains a web location for card deep links.

## initial - 2026-09-15

The first version, before version numbers.

- Authenticate to Favro with a personal API token over HTTP Basic
  (`favro login`, `logout`, `whoami`, `orgs`).
- `favro card <CARD>` — export a card to Markdown with every image and
  attachment downloaded next to it, plus a deep link back to Favro.
- `favro config` — show and set the organization and the Favro locations.
- Credentials stored under `~/.favrocli`, protected by the user profile.
