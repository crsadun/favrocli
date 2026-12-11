#!/usr/bin/env node
import readline from 'node:readline';
import path from 'node:path';
import { promises as fs } from 'node:fs';

import { FavroApi, FavroError } from './api.js';
import {
  loadCredentials,
  saveCredentials,
  deleteCredentials,
  updateConfig,
  readPublicConfig,
  credentialsPath,
  configDir,
  resolveSecret,
  resolveEmail,
  resolveOrganizationId,
  resolveBaseUrl,
  resolveWebUrl,
} from './config.js';
import { DEFAULT_BASE_URL, DEFAULT_WEB_URL } from './api.js';
import { buildLookup, exportCard } from './export.js';
import { listCards, resolveBoard } from './list.js';
import { cardLinks } from './links.js';
import { collectMine } from './mine.js';
import { listBoardFields, fieldsForCard, resolveField, buildCustomFieldEntry, resolveUserId } from './fields.js';
import { planTagChange, tagRequestBody, formatTagPlan, tagPlanJson, tagDifferences } from './tags.js';
import { replyThreadId, threadRows, countThreads, formatThreadRows } from './comments.js';
import { guessMimeType, formatSize, ensureWithinLimit } from './attach.js';
import { CARD_TEMPLATE, CARD_TEMPLATE_CAPTURED, CARD_TEMPLATE_SOURCE } from './template.js';

// Keep this in step with the "version" field in package.json.
const VERSION = '1.13.0';

const USAGE = `favro ${VERSION} - read Favro cards from the command line.

Usage:
  favro login    [credential options]
  favro logout
  favro whoami   [credential options]
  favro orgs     [credential options]
  favro config   [show | set <key> <value> | path]
  favro list     --board <name|id|url> [list options] [credential options]
  favro field list --board <name|id|url> [--json] [credential options]
  favro links <cardId|url> [--board <name|id|url>] [--json] [credential options]
  favro card <cardId|url> [<cardId|url> ...] [options] [credential options]
  favro depend <cardId|url> (--on <OTHER> [--before|--after] | --remove <OTHER>) --yes
  favro delete <cardId|url> [--board <name|id|url> | --all-boards] --yes [--json]
  favro comments <cardId|url> [--json] [credential options]
  favro mine     [--board <name|id|url>]... [--pin <cardId>]... [--prev <file>] [--out <file>]
  favro comment <cardId|url> --body <text> [--reply <commentId>] --yes [credential options]
  favro attach <cardId|url> --file <path> [--mime-type <t>] [--comment <text>] --yes [--json]
  favro template [show | builtin | info | save [--force] | sync --board <b> --yes]
  favro create --board <name|id> --name <text> [create options] --yes
  favro update <cardId|url> [--name <text>] [--template] [--field "name=value"]
               [--assign <user>] [--unassign <user>]
               [--tag <name>] [--untag <name>]
               [--column <name|id> [--board <name|id|url>]] --yes
  favro version
  favro help [--llm]

Create options:
  --board <name|id|url>   The board (widget) to create the card on. Required.
  --name <text>           The card title. Required.
  --column <name>         The column to place the card in.
  --template              Add the tool's card skeleton as the description.
  --template-file <path>  Use this file as the template.
  --description <text>    Use this text as the description.
  --description-file <p>  Read the description from a file.
  --tag <name>            Add a tag. Repeat --tag for several.
  --yes                   Apply the write. Without it, the tool resolves
                          everything, prints the plan, and exits 2 (no write).

Note: if the board has a default card template, Favro applies it and IGNORES the
description you send at create. On My Board it does: --template,
--description and --description-file are all dropped, and the board template is
used. Use --template only on a board with no default template. To set your own
text on a templated board, create the card, then run
"favro update <CARD> --description-file <path>". Update replaces the description;
the template's tasks and custom fields stay on the card.

Update options: --name, --template, --template-file, --description,
  --description-file, --field, --assign, --unassign, --complete, --uncomplete,
  --tag, --untag, --column, --board, --yes. The card is a sequential id or a URL.
  --tag "<name>" adds a card tag; --untag "<name>" removes one. Repeat either for
  several. The name is matched against the organization's tags (case-insensitive,
  emoji included); a tag id works too. An unknown or ambiguous name changes
  nothing. A tag the card already has (--tag) or lacks (--untag) is "unchanged".
  --assign "<user>" adds an assignee; --unassign "<user>" removes one. The user
  is a name or an e-mail (case-insensitive). Repeat either for several. An
  assignee is the person on the card, not the "Reported by" field (that is --field).
  --complete "<user>" marks that assignee done; --uncomplete "<user>" undoes it.
  The user must already be an assignee, so pass --assign in the same call if new.
  --column "<name or id>" moves the card to that column on its board. A card can
  sit on several boards; without --board the tool uses the only board, and
  refuses if the card is on more than one. --board <name|id|url> chooses the
  board. An unknown or ambiguous column changes nothing. It prints the old and
  the new column.
  --field "<name>=<value>" sets a custom field. Repeat --field for several.
  The field is matched by name (case-insensitive) among the board's fields, and
  the value by name too: a select takes the value name, a rating a number 0-5, a
  members field a user name or e-mail, a tags field a tag name (comma-separate
  several). An empty value clears the field: --field "Business Priority=".
  A name that matches several fields (for example several "Status" fields) is refused
  with the ids listed; use the id in place of the name. An unknown field or a
  value that is not allowed fails before anything is written.
  Run "favro field list --board <BOARD>" to see the fields and their values.

Depend options:
  --on <OTHER>         Add a dependency: CARD depends on OTHER. OTHER is a
                       sequential id, a number or a card URL.
  --before             CARD comes before OTHER (CARD blocks OTHER).
  --after              CARD comes after OTHER (CARD depends on OTHER). Default.
  --remove <OTHER>     Remove the dependency between CARD and OTHER.
  --yes                Apply the write. Without it, the tool resolves both cards,
                       prints the plan, and exits 2 (no write).

Comment options:
  --body <text>        The comment text.
  --body-file <path>   Read the comment text from a file.
  --reply <commentId>  Post a threaded reply under this comment, the same as
                       "Reply" in the Favro web interface. Get the id with
                       "favro comments <CARD>".
  --yes                Apply the write. Without it, the tool resolves everything,
                       prints the plan, and exits 2 (no write).
  --json               Print the new comment id and card URL as JSON.

Attach options:
  --file <path>        The file to upload. Required. Maximum 10 MiB.
  --mime-type <type>   The content type. Guessed from the extension if omitted.
  --comment <text>     Also post this text as a normal comment after the upload.
  --yes                Apply the write. Without it, the tool prints the plan and
                       exits 2 (no upload).
  --json               Print the attachment name, size and ids as JSON.

"favro comments <CARD>" lists the comments on a card with their ids, the author,
the date and the text. It is read only. Add --json for a JSON array.

List options:
  --board <name|id|url>   The board (widget) or collection to list. Required.
  --column <name>         Keep cards whose column name contains this text.
  --tag <name>            Keep cards with a tag name that contains this text.
  --assignee <name>       Keep cards with an assignee name that contains this text.
  --limit <n>             Show at most n cards.
  --json                  Print the cards as a JSON array on stdout.

Field list options (read only):
  --board <name|id|url>   The board to read the custom fields from. Required.
  --json                  Print the fields as a JSON array on stdout.
  It lists the custom fields in use on the board's cards: name, type, usage
  count, id, and for a select field its values with their ids. Duplicate names
  (for example several "Status") each show with their own id.

Give one or more cards. Each one is a sequential id (ABC-1001 or 1001) or a
full Favro card URL. Add as many as fit on the command line.

Config keys for "favro config set": base-url, web-url, org, email.
Example: favro config set web-url https://favro.com

Credential options (they work with every command):
  --email <address>        Favro account email.
  --token <value>          API token. It appears in the process list.
  --token-file <path>      File that holds the API token. Safer.
  --password <value>       Account password instead of a token.
  --password-file <path>   File that holds the account password. Safer.
  --org <id>               organizationId to use.
  --base-url <url>         Favro API location. Default https://favro.com/api/v1
  --web-url <url>          Favro web location for card links. Default https://favro.com

Card options:
  --out <directory>   Where to write. Default: ~/.favrocli/cards
                      The default is protected by your Windows user profile.
  --json              Print the result as JSON on stdout.
  --verbose           Print every API call and every download to stderr.

When an option is omitted:
  - Credentials: the tool uses the stored login. Run "favro whoami" to see it.
  - --json: the command prints human text. Pass --json for machine output.
  - --yes: a write command (comment, create, update, template sync) resolves
    everything first (card, board, column, fields, assignees). Without --yes it
    prints the planned change and exits 2 without writing. A resolution error
    (wrong card, unknown column, bad value) exits 1, the same as with --yes. Pass
    --yes to apply. Exit 2 means "resolved, not applied"; exit 1 means an error.
  - card --out: cards go to ~/.favrocli/cards.
  - list filters (--column/--tag/--assignee): no filter, so all cards. --board
    is required. --limit: all cards.
  - links --board: scans the card's own collections. Pass --board for an epic
    whose children are on another board.
  - create --column: the board's default column. On a board with a default
    template (My Board), any description you pass at create is ignored
    and the board template is used; set your own text with "favro update" after.
    --tag: no tag.
  - update: only the fields you pass change; pass at least one.

Order of precedence: command line, then environment, then stored credentials.

Environment:
  FAVRO_EMAIL, FAVRO_TOKEN, FAVRO_TOKEN_FILE, FAVRO_PASSWORD,
  FAVRO_PASSWORD_FILE, FAVRO_ORGANIZATION_ID, FAVRO_API_BASE_URL,
  FAVRO_WEB_URL, FAVRO_KEY_PREFIX, FAVRO_CONFIG_DIR, FAVRO_ASSET_HOSTS

The credentials and the Favro locations live in ~/.favrocli/credentials.json.

A card id is the sequential id, for example ABC-1001 or 1001.

Create an API token in Favro: click your avatar, then "My profile",
then the "API tokens" tab.

Run "favro help --llm" for a compact contract written for an LLM agent.
`;

const LLM_HELP = `# favro ${VERSION} - tool contract

PURPOSE
  Export one or more Favro cards to local Markdown with every image and
  attachment already downloaded. Use it to read a Favro card. Do not fetch
  favro.com yourself: the card page is a single page application and returns
  no card data to an HTTP client.

HOW TO INVOKE
  Windows cmd:  <INSTALL_DIR>\\dist\\favro.cmd <args>
  PowerShell:   <INSTALL_DIR>\\dist\\favro.ps1 <args>
  Replace <INSTALL_DIR> with the folder that holds this tool. Run
  "favro config" to print the config file location.

DEFAULTS WHEN AN OPTION IS OMITTED (read this before guessing)
  Credentials: omit --email/--token/--org and the tool uses the stored login
    ("favro whoami" shows it). Omit --base-url/--web-url to use favro.com.
  --json: omit it and the command prints human text to stdout. Pass it for a
    JSON object or array instead.
  --yes: a write command (comment, create, update, template sync) first resolves
    EVERYTHING (card, board, column, fields, assignees). Without --yes it prints
    the planned change ("Would ...") and exits 2 WITHOUT writing. A resolution
    error (wrong card, unknown column, ambiguous name, bad value) exits 1, the
    SAME as with --yes, so the first real error shows without writing. Pass --yes
    to apply. Exit 2 = resolved but not applied; exit 1 = resolution error.
    With --json the plan is a JSON object with "applied": false.
  card <CARD>: omit --out and the cards go to ~/.favrocli/cards.
  list: --board is REQUIRED. Omit --column/--tag/--assignee and no filter runs
    (all cards). Omit --limit and every card is returned.
  field list: --board is REQUIRED. Omit --json and it prints text. Read only.
  field list: --board is REQUIRED. Omit --json and it prints text. Read only.
  links <CARD>: omit --board and the tool scans the card's own collections for
    children. An epic's children usually live on another board, so pass --board
    to scan there.
  create: --board and --name are REQUIRED. Omit --column and Favro uses the
    board's default column. On a board with a default card template (My Board), the description you pass at create is IGNORED (dropped, not doubled);
    the board template is used. Set your own text with "favro update" afterwards.
    On a board with no default template, omit the description options and the
    card is empty. Omit --tag and no tag is added.
  depend <CARD>: give --on <OTHER> to add or --remove <OTHER> to remove a
    dependency. --after (default) = CARD depends on OTHER; --before = CARD before
    OTHER. --on with a dependency that already exists in the other direction
    changes the direction (remove then add; a plain add is ignored). Without --yes
    it prints the plan (exit 2); --yes applies.
  delete <CARD>: deletes a card. Default deletes one board placement (a card on one
    board is then gone); on several boards it refuses, so pass --board to pick one
    or --all-boards to delete every placement. The card goes to the Favro Recycle
    Bin, restorable for 60 days in the web UI only. Without --yes it prints the plan
    (exit 2); --yes applies.
  comments <CARD>: read only; omit --json for text. comment <CARD>: omit --reply
    for a normal top-level comment. --reply <commentId> quotes a comment, because
    Favro has no threads. --yes is required to post. To mention a person, write
    [@<their name>] WITH the square brackets (e.g. "[@Jane Doe]"); a plain
    "@Jane Doe" stays plain text. Put each URL on its own line after a blank
    line, or it may not show as a link. Read the comment back to check.
  update <CARD>: it changes only what you pass. Omit every one of --name/
    --template/--description/--description-file/--field and it errors (nothing to
    do). --field "name=value" sets a custom field; repeat for several. A field
    name that matches several fields on the board (several with the same name) is
    refused with the ids; pass the id. --assign/--unassign <user> add or remove
    an assignee (a name or e-mail); repeat for several. --complete/--uncomplete
    <user> mark an existing assignee done or not done. --column <name|id> moves
    the card to a column on its board; without --board it uses the card's only
    board and refuses if the card is on more than one. --yes is required.
  comment <CARD>: give exactly one of --body or --body-file.
  template: with no subcommand it prints the active template.

MAIN COMMAND
  favro card <CARD> [<CARD> ...] [--out <DIR>] [--json]

  CARD      A sequential id ("ABC-1001" or "1001") or a full Favro card URL.
            Pass one card, or many cards separated by spaces.
  --out     Output directory. Default: ~/.favrocli/cards, which is protected by
            the user's Windows profile. Read the absolute paths from --json.
  --json    Print a JSON result object on stdout instead of plain text.

LIST COMMAND (read only, no export)
  favro list --board <BOARD> [--column <C>] [--tag <T>] [--assignee <A>]
             [--limit <N>] [--json]

  BOARD     A board (widget) name, a widget id, a collection id, or a board URL.
            A widget is one board. A collection groups several boards.
  Use it to find card ids. A sequential id is org-wide, not per board, so
  guessing neighbour numbers hits cards on boards you cannot read.

  Plain output: one line per card, in this order, separated by " | ":
    <sequentialId> | <column> | <tags> | <assignees> | <title>
  The sequentialId is the number, for example 1001. Pass it to "favro card".
  A missing tag or assignee shows as "-". The count goes to stderr.

  JSON output (--json): an array of
    {"sequentialId":1001,"cardCommonId":"...","cardId":"...","column":"...",
     "tags":[...],"assignees":[...],"title":"...","archived":false}

LINKS COMMAND (read only)
  favro links <CARD> [--board <BOARD>] [--json]

  Show the cards related to one card: its parent, its children, its
  dependencies, and any card linked from its description. Use it to see what
  hangs under an epic.
  Children come from a scan. Without --board the tool scans the card's own
  collections. An epic's children usually live on a different board, so pass
  --board <name|id|url> to scan that board for the children.
  The API refuses a lookup by cardCommonId (HTTP 403), so a parent or a
  dependency that is not in the scanned scope shows as "(no access)". Pass the
  board where it lives to resolve it. A read that fails is skipped and noted on
  stderr with --verbose.
  Plain output has one section each: Parent, Children, Dependencies, and Linked
  in description. Each card line is:
    <sequentialId>  <title>
  JSON output (--json): {card, parent, children:[...], dependencies:[...],
  descriptionLinks:[...], scannedBoard, childrenComplete}.
  "childrenComplete" is false when the scan read nothing or a read failed.
  parentCardId is the parent's cardId. A child is a card whose parentCardId is
  this card's cardId. GET /cards/{cardId} resolves a parent or dependency.

TEMPLATE COMMAND
  favro template                 Print the active skeleton to stdout.
  favro template builtin         Print the built-in default skeleton.
  favro template info            Show the active source, the built-in capture
                                 date, and the editable-copy path.
  favro template save [--force]  Save the active skeleton to
                                 ~/.favrocli/card-template.md to edit.
  favro template sync --board <BOARD> --yes
                                 Refresh the saved skeleton from a board. WRITES:
                                 it creates one temporary card, reads the applied
                                 template, then deletes the card. It resolves the
                                 board first; without --yes it prints the plan and
                                 exits 2 without writing. If the board has no
                                 default template, it keeps the skeleton (exit 1).

  A board with a default card template applies it over the API too, so a card
  created there is not empty. A board without one starts empty; use --template
  for that case. The active template is configurable: --template-file, then
  FAVRO_CARD_TEMPLATE_FILE, then ~/.favrocli/card-template.md, then the built-in.

CREATE COMMAND (writes to a shared board)
  favro create --board <BOARD> --name <TITLE> [--column <C>]
               [--template | --description <text> | --description-file <path>]
               [--template-file <path>] [--tag <name> ...] --yes [--json]

  --board must be a board (widget), not a collection. It resolves the board, the
  column and the description first. Without --yes it prints the plan ("Would
  create ...") and exits 2 without creating; a resolution error exits 1. Pass
  --yes to create.
  TEMPLATE COLLISION (measured 2026-09-19): if the board has a default card
  template, Favro applies it and IGNORES the description you pass at create.
  My Board does this: --template, --description and --description-file
  are DROPPED; the new card gets the board template, not your text. It is not
  doubled, it is discarded. So on such a board do not pass a description at
  create. To set your own text, create the card, then run
  "favro update <CARD> --description-file <path>": update REPLACES the description
  text, though the template's tasks and custom fields stay on the card.
  On a board with NO default template, create uses the description you pass, or
  --template for the skeleton. It prints the new card's sequentialId, cardId, URL.

UPDATE COMMAND (writes to a shared board)
  favro update <CARD> [--name <text>]
               [--template | --description <text> | --description-file <path>]
               [--template-file <path>] [--field "name=value" ...]
               [--assign <user> ...] [--unassign <user> ...]
               [--complete <user> ...] [--uncomplete <user> ...]
               [--tag <name> ...] [--untag <name> ...]
               [--column <name|id> [--board <name|id|url>]] --yes [--json]

  Changes the card name, its description, its custom fields, its assignees, its
  tags and/or its column. It resolves the card and every --field, --assign,
  --unassign, --complete, --uncomplete, --tag, --untag and --column before the
  write, so a wrong
  id, an unknown field, an ambiguous name, or a bad value changes nothing.
  Without --yes it prints the plan ("Would move ..." / "Would update ...") and
  exits 2 without writing; a resolution error exits 1. Pass --yes to apply.
  IMAGES IN THE DESCRIPTION: do not rewrite a description that has images. The API
  returns each image in detailedDescription as a presigned S3 link valid for about
  24 hours. Writing the description back stores those temporary links, so the
  images dead-link the next day. Change such a description in the web interface,
  or only when it has no images.
  --field "<name>=<value>" sets a custom field. Repeat for several. Matching:
    - the field by name (case-insensitive) among the board's fields, or by id;
      a name that matches several fields is REFUSED with the ids (this board has
      several fields with the same name); pass the id to disambiguate.
    - the value by type: Single select -> the value name; Multiple select ->
      comma-separated value names; Rating -> a number 0-5; Number -> a number;
      Members -> a user name or e-mail (comma-separate several); Tags -> tag
      names (comma-separated); Text/Date/Link -> the literal; Checkbox/Vote ->
      true or false. An unknown value lists the allowed ones and writes nothing.
    - an EMPTY value clears the field: --field "Business Priority=" removes the
      value (for members and tags it removes what is on the card).
  --assign "<user>" / --unassign "<user>" add or remove an assignee (the person
    on the card). The user is a name or an e-mail, matched case-insensitively;
    repeat either for several. This is the card's assignee, NOT the "Reported by"
    custom field (set that with --field "Reported by=...").
  --complete "<user>" / --uncomplete "<user>" mark an assignee's work done or not
    done (the checkmark on the avatar). The user must already be an assignee, so
    pass --assign in the same call when the user is new.
  --column "<name or id>" moves the card to a column on its board. The move needs
    the board, because a card has one instance per board. Without --board the
    tool uses the card's only board, and REFUSES if the card is on more than one
    (it lists the boards). --board <name|id|url> chooses the board. The column is
    matched by name (case-insensitive) or id; several matches are refused with
    the ids. The API move uses PUT /cards with columnId AND widgetCommonId.
  --tag "<name>" / --untag "<name>" add or remove a CARD TAG (the tags the board
    shows on the card, e.g. "🐛 Bug", "⚠️ Prod issue"). Repeat for several. The
    name is matched against the organization's tags (GET /tags),
    case-insensitive; the emoji variation selector U+FE0F is ignored. A tag id
    works too. An unknown name is REFUSED with the tags that contain the text; a
    name that matches several tags is REFUSED with their ids. A tag the card
    already has (--tag) or does not have (--untag) is NOT an error: it is
    reported as unchanged ("Tag ... unchanged: already on the card"). If every
    tag is unchanged and nothing else changes, the plan says "Nothing to
    change." (still exit 2 without --yes; exit 0 with --yes and no write).
    After the write the tool reads the card back and exits 1 if the tags are not
    as planned. --json adds "tags": {"added":[{tagId,name}], "removed":[...],
    "unchanged":[{tagId,name,reason}]}. A card tag is NOT a Tags custom field
    (set that with --field). API (measured 2026-11-12): PUT /cards takes
    addTagIds/removeTagIds (the tool sends these) or addTags/removeTags (names);
    "tags" in a PUT is ignored (200, no change).
  "changed" lists what changed, e.g. ["name","field:Business Priority",
    "assign:Cristiano Sadun","tag:🐛 Bug","untag:Epic"].
  Find fields and values with "favro field list --board <BOARD>".

FIELD COMMAND (read only)
  favro field list --board <BOARD> [--json]

  List the custom fields in use on the board's cards. For each field it prints
  the name, the type (Single select, Rating, Members, Tags, ...), how many cards
  use it, and the field id. For a select field it also prints each value with its
  id. Custom fields are org-level and Favro hides an empty field, so the list is
  built by scanning the board's cards; a field with no value anywhere will not
  appear. Duplicate names are real: a board can have several fields with the
  same name, each with a different id.
  Plain output: one line per field
    <name> | <type> | used <N> | id <customFieldId>
  and, for a select, an indented line of "<value>=<customFieldItemId>" pairs.
  JSON output (--json): an array of {customFieldId, name, type, enabled,
  usedOnCards, items:[{customFieldItemId, name}]}.

DEPEND COMMAND (writes to a shared board)
  favro depend <CARD> --on <OTHER> [--before|--after] --yes [--json]
  favro depend <CARD> --remove <OTHER> --yes [--json]

  Make CARD depend on OTHER, or remove that. Both CARD and OTHER are a sequential
  id, a number or a card URL. It resolves both cards first. Without --yes it
  prints the plan and exits 2 without writing; a resolution error exits 1.
  Direction: --after (default) means CARD depends on OTHER (CARD is after OTHER);
  --before means CARD comes before OTHER. The read side is "favro links <CARD>",
  which lists dependencies as "this card is before/after". In the API, isBefore
  describes the OTHER card: isBefore=true means the other card comes before this
  card (so this card is after). --after stores isBefore=true; --before false.
  The API move is PUT /cards/{cardId} with addDependencies ({cardId, isBefore})
  or removeDependencies ([cardId]), using each card's BOARD placement cardId (a
  card can have several instances; a non-board one is ignored). If --on is given
  and a dependency to OTHER already exists in the other direction, it CHANGES the
  direction: the API ignores addDependencies for a pair that already has a
  dependency, so the tool removes it first, then adds the new direction. After the
  write it re-reads the card and FAILS (exit 1) if the dependency is not there, or
  for --on if its direction did not change, because the API can accept a request
  and silently ignore it. It changes nothing else.
  JSON output: {applied, card, other, action, isBefore}.

DELETE COMMAND (writes to a shared board)
  favro delete <CARD> [--board <name|id|url> | --all-boards] --yes [--json]

  Delete a card. CARD is a sequential id, a number or a card URL. It resolves the
  card first; without --yes it prints the plan and exits 2 without deleting, and a
  resolution error exits 1. By default it deletes ONE board placement: if the card
  is on one board it is then gone; if it is on several boards it refuses and lists
  them, so use --board to pick one, or --all-boards to delete every placement.
  The deleted card goes to the Favro Recycle Bin and is restorable for 60 days in
  the web UI (avatar menu > Recycle bin); the API has no restore endpoint. The API
  move is DELETE /cards/{cardId} with no query (the everywhere=true form returns
  403 for a personal token here). After the write it re-reads the card and FAILS
  (exit 1) if it is still there, because the API can accept a request and silently
  ignore it. It changes nothing else.
  JSON output: {applied, card, cardCommonId, scope, boards}.

MINE COMMAND (read only)
  favro mine [--board <B>]... [--pin <CARD>]... [--prev <file>] [--out <file>]
             [--key-prefix <text>]

  Print one JSON snapshot of every card that the user takes part in. A card is
  in the set when the user is an assignee, created it, is in a members custom
  field, is mentioned ("@<name>") in the description or a comment, or wrote a
  comment. A card from --prev stays in the set until it was archived in two
  snapshots in a row. --pin adds a card always.
  --board   Boards to scan (repeat). Omitted: the boards from --prev plus the
            boards that hold the user's todo-list cards.
  --prev    The previous snapshot. Comments are read only for cards in the set
            and for active cards whose comment count changed, so a run with
            --prev costs fewer API calls. Pass the whole previous output back.
            A missing file counts as no previous snapshot.
  --out     Write the snapshot to this file (atomic) instead of stdout.
  --key-prefix  Text before the sequential id in "key", for example "ABC-".
            Omitted: FAVRO_KEY_PREFIX, then the stored "key-prefix" config
            value, else none.
  JSON: {version, provider, me:{id,name}, takenAt, cards:[{id, key, title, url,
  why:[...], fields:{<name>: <text>}, comments:[{id, author, authorId, mine,
  created, lastUpdated, text, mentionsMe}]}], scan:{boards, numComments}}.
  "why" values: assignee, created, mentioned, commented, member-field:<name>,
  pinned, previous. "fields" is a flat map of readable text (Board, Column,
  Archived, Members, Tags, Tasks, Dependencies, Attachments, Start, Due, every
  custom field, Description), so two snapshots compare without Favro knowledge.

COMMENTS COMMAND (read only)
  favro comments <CARD> [--json]

  List the comments on a card, grouped into threads. Threads are ordered by the
  first comment's date; inside a thread the replies follow the root in date
  order. Plain output per comment: "[<commentId>] <author> - <ISO date>" then the
  text; a reply is indented and marked "(reply to <rootCommentId>)". JSON output
  (--json): an array of {commentId, threadId, replyTo, author, userId, created,
  lastUpdated, comment, attachments}. replyTo is the root comment's id for a
  reply, or null for the first comment of a thread. Use it to get a commentId for
  "comment --reply".

COMMENT COMMAND (writes to a shared board)
  favro comment <CARD> --body <text> [--reply <commentId>] --yes [--json]
  favro comment <CARD> --body-file <path> --yes [--json]

  CARD      A sequential id or a full Favro card URL.
  --body / --body-file   The comment text. Give exactly one.
  --reply <commentId>    Post a threaded reply, the same as "Reply" in the Favro
            web interface. The tool reads the parent comment's threadId and posts
            the new comment in that thread (measured 2026-12-09: POST /comments
            with a threadId makes a real thread). Reply to any comment in a thread
            and the reply lands in that thread. Get the id with "favro comments
            <CARD>". A wrong id fails before any write.
  --yes     Applies the post. It resolves the card (and the --reply parent)
            first. Without --yes it prints the plan ("Would post ...") and exits
            2 without posting; a resolution error exits 1.
  MENTIONS: write the person's name with @ inside square brackets, as Favro shows
  it (for example "[@Jane Doe]"). A plain "@Jane Doe" without brackets stays
  plain text and is not a mention (measured 2026-11-09). The name must match a
  member of the workspace.
  LINKS: put each URL on its own line, after a blank line. A URL at the end of a
  sentence did not show as a link. Read the comment back with
  "favro comments <CARD> --json" to check the mention and the links.
  It adds one comment and changes nothing else. It prints the new commentId and
  the card URL, or a JSON object with commentId, repliedTo, cardCommonId,
  created, cardUrl.

ATTACH COMMAND (writes to a shared board)
  favro attach <CARD> --file <path> [--mime-type <type>] [--comment <text>] --yes [--json]

  Uploads a file as an attachment on the card (POST /cards/<cardId>/attachment with
  the raw bytes). The Favro web interface lists the file under the card
  description.
  CARD      A sequential id or a full Favro card URL.
  --file <path>   The file to upload. Required. Maximum 10 MiB; a larger file is
            refused before any request.
  --mime-type <type>   The content type. When omitted it is guessed from the
            extension (txt, md, pdf, png, jpg/jpeg, json, csv), else
            application/octet-stream.
  --comment <text>   After the upload, post this text as a normal top-level
            comment on the card. It is a separate comment, NOT a file attached to
            a comment.
  --yes     Applies the upload. It resolves the card and reads the file first.
            Without --yes it prints the plan ("Would attach ...") and exits 2
            without uploading; a resolution error exits 1.
  It prints the attachment name and the size. It does NOT print the fileURL, which
  is a presigned S3 link. --json prints { cardId, sequentialId, name, size,
  mimeType, commentId }, where commentId is null without --comment.
  Do not post a comment unless the user asked for that exact comment.

OUTPUT LAYOUT
  <DIR>/<CARD_ID>/card.md          The card as Markdown. Read this file.
  <DIR>/<CARD_ID>/card.raw.json    The raw API response. Read it only if
                                   card.md is missing something.
  <DIR>/<CARD_ID>/assets/<file>    Every image and attachment, already on disk.

STRUCTURE OF card.md
  1. YAML front matter: title, sequentialId, cardId, cardCommonId,
     organizationId, url (the card in the web app), startDate, dueDate,
     archived, tags, assignees, ratings, commentCount, attachmentCount,
     exportedAt.
  2. "# <CARD_ID> <title>"
  3. "## Board placement"  table of board, column, archived.
  4. "## Card data"        table of tags, assignees, dates, time on board.
  5. "## Custom fields"    table of field name, type, value. Rating fields
                           read as "4 / 5".
  6. "## Description"      the card description, verbatim Markdown.
  7. "## Tasks"            tasklists as "- [x]" check boxes.
  8. "## Attachments"      links to files in assets/.
  9. "## Comments"         one "### Comment N - <author> - <ISO date>" per
                           comment, in date order, with its attachments.
 10. "## Download problems" appears only when a file failed to download.

IMAGES
  Every image link in card.md is a relative path such as
  "assets/diagram-c213c4ba.png". The file is already on disk. Read it from
  disk. Never request the original URL: Favro signs it and it expires.

EXIT CODES
  0  every card was exported
  1  a card was not found, or authentication failed, or the run errored
  2  the command was not recognised

STREAMS
  stdout  progress lines, or the JSON result with --json
  stderr  warnings and errors

JSON RESULT (with --json)
  {"outputDir":"...","cards":[{"cardId":"ABC-1001","status":"ok",
   "title":"...","url":"<card web URL or null>","markdown":"<absolute path>",
   "raw":"<absolute path>","assetDir":"...","assets":4,"comments":3}],
   "failed":0}
  A failed card has "status":"not-found" and no paths.

AUTHENTICATION
  The tool reads stored credentials first, so normally no flag is needed.
  Check with: favro whoami
  If that fails, the user must run "favro login". Do not invent a token.
  Never print the token and never pass it on a command line if a file exists:
  use --token-file <path>.

LIMITS
  The token carries the user's Favro permissions. A card the user cannot open
  in Favro is not readable here and returns "not-found".
`;

// Options that are flags, not values.
const FLAGS = new Set(['verbose', 'help', 'version', 'json', 'llm', 'yes', 'template', 'force', 'before', 'after', 'allBoards']);

/** Return an option as an array, so a repeated option such as --tag collects. */
const asArray = (value) => (value === undefined ? [] : Array.isArray(value) ? value : [value]);

function toCamelCase(name) {
  return name.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
}

function parseArguments(argv) {
  const positional = [];
  const options = {};
  for (let index = 0; index < argv.length; index++) {
    const item = argv[index];
    if (item === '--') {
      positional.push(...argv.slice(index + 1));
      break;
    }
    if (item.startsWith('--')) {
      const [rawName, inlineValue] = item.slice(2).split(/=(.*)/s);
      const name = toCamelCase(rawName);
      let value;
      if (inlineValue !== undefined) value = inlineValue;
      else if (FLAGS.has(name)) value = true;
      else value = argv[++index];
      // A repeated option becomes an array, so --tag a --tag b collects both.
      if (Object.prototype.hasOwnProperty.call(options, name)) {
        options[name] = [...asArray(options[name]), value];
      } else {
        options[name] = value;
      }
    } else if (item === '-h') {
      options.help = true;
    } else if (item === '-v') {
      options.verbose = true;
    } else {
      positional.push(item);
    }
  }
  return { positional, options };
}

function ask(question, { hidden = false } = {}) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) {
      // Print the prompt once, then stop echoing what the user types.
      rl._writeToOutput = function writeToOutput(text) {
        if (text.includes(question)) rl.output.write(question);
      };
    }
    rl.question(question, (answer) => {
      if (hidden) rl.output.write('\n');
      rl.close();
      resolve(answer.trim());
    });
  });
}

async function makeApi(options) {
  const credentials = await loadCredentials(options);
  return {
    api: new FavroApi({
      email: credentials.email,
      token: credentials.token,
      organizationId: credentials.organizationId,
      baseUrl: credentials.baseUrl,
      webUrl: credentials.webUrl,
      verbose: Boolean(options.verbose),
    }),
    credentials,
  };
}

async function commandLogin(options) {
  // Take the values from the command line or the environment when they are
  // there, and ask for the rest.
  const fromOptions = resolveEmail(options);
  const email = fromOptions ? fromOptions.value : await ask('Favro user email: ');
  if (!email) throw new Error('The email address is required.');

  const secret = await resolveSecret(options);
  let token = secret?.value;
  if (!token) {
    process.stdout.write('Create the token in Favro under "My profile" > "API tokens".\n');
    token = await ask('Favro API token (hidden): ', { hidden: true });
  }
  if (!token) throw new Error('The API token or password is required.');

  const baseUrl = resolveBaseUrl(options);
  const api = new FavroApi({ email, token, baseUrl, verbose: Boolean(options.verbose) });

  process.stdout.write(`Checking the credentials against ${baseUrl}...\n`);
  const organizations = await api.organizations();
  if (organizations.length === 0) {
    throw new Error('The credentials work, but no organization is shared with this user.');
  }

  let organizationId = resolveOrganizationId(options);
  if (!organizationId) {
    if (organizations.length === 1) {
      organizationId = organizations[0].organizationId;
      process.stdout.write(`Using the only organization: ${organizations[0].name}\n`);
    } else {
      process.stdout.write('\nAvailable organizations:\n');
      organizations.forEach((organization, index) => {
        process.stdout.write(`  ${index + 1}. ${organization.name}  (${organization.organizationId})\n`);
      });
      const choice = await ask('Select a number, or paste an organizationId: ');
      const asNumber = Number(choice);
      organizationId = Number.isInteger(asNumber) && organizations[asNumber - 1]
        ? organizations[asNumber - 1].organizationId
        : choice;
    }
  }

  const webUrl = resolveWebUrl(options);
  const file = await saveCredentials({ email, token, organizationId, baseUrl, webUrl });
  process.stdout.write(`\nLogin complete. Credentials saved to ${file}\n`);
  process.stdout.write(`Organization: ${organizationId}\n`);
  if (baseUrl !== DEFAULT_BASE_URL) process.stdout.write(`Favro API location: ${baseUrl}\n`);
  if (webUrl !== DEFAULT_WEB_URL) process.stdout.write(`Favro web location: ${webUrl}\n`);
  process.stdout.write(
    'The token is stored base64 encoded, not encrypted. The file sits in your\n' +
      'user profile, so your Windows account permissions protect it. Keep the\n' +
      'file private. Revoke the token in Favro if it leaks.\n'
  );
}

async function commandLogout() {
  const removed = await deleteCredentials();
  process.stdout.write(
    removed ? `Credentials removed from ${credentialsPath()}\n` : 'No stored credentials found.\n'
  );
  process.stdout.write('Remember to revoke the token in Favro if it is no longer needed.\n');
}

async function commandWhoami(options) {
  const { api, credentials } = await makeApi(options);
  const organizations = await api.organizations();
  const current = organizations.find((item) => item.organizationId === credentials.organizationId);

  process.stdout.write(`Email:          ${credentials.email}  (from ${credentials.emailSource})\n`);
  process.stdout.write(`Token:          from ${credentials.tokenSource}\n`);
  process.stdout.write(
    `Organization:   ${current ? current.name + ' (' + current.organizationId + ')' : credentials.organizationId || 'not set'}\n`
  );
  process.stdout.write(`Favro API:      ${credentials.baseUrl}\n`);
  process.stdout.write(`Favro web:      ${credentials.webUrl}\n`);
  process.stdout.write(`Config file:    ${credentialsPath()}\n`);

  if (credentials.organizationId) {
    const users = await api.users();
    const me = users.find((user) => user.email?.toLowerCase() === credentials.email.toLowerCase());
    if (me) {
      process.stdout.write(`Favro user:   ${me.name} (${me.userId})\n`);
      process.stdout.write(`Role:         ${me.organizationRole}\n`);
    }
  }
  if (api.lastRateLimit) {
    const rate = api.lastRateLimit;
    process.stdout.write(`Rate limit:   ${rate.remaining} of ${rate.limit} left, resets ${rate.reset}\n`);
  }
}

async function commandField(args, options) {
  const action = args[0] || 'list';
  if (action !== 'list') {
    throw new Error(`Unknown field action: ${action}. Use "favro field list".`);
  }
  if (!options.board) throw new Error('Give --board <name, id or URL>.');

  const { api, credentials } = await makeApi(options);
  if (!credentials.organizationId) {
    throw new Error('No organizationId. Run "favro login", or pass --org <id>.');
  }

  const { board, fields } = await listBoardFields({ api, board: options.board });

  // The count note goes to stderr, so stdout stays clean for a pipe.
  process.stderr.write(`${fields.length} custom field(s) in use on ${board.name}.\n`);

  if (options.json) {
    process.stdout.write(JSON.stringify(fields, null, 2) + '\n');
    return;
  }

  for (const field of fields) {
    process.stdout.write(
      `${field.name} | ${field.type} | used ${field.usedOnCards} | id ${field.customFieldId}\n`
    );
    if (field.items.length) {
      process.stdout.write('    ' + field.items.map((i) => `${i.name}=${i.customFieldItemId}`).join('  ') + '\n');
    }
  }
}

async function commandConfig(args, options) {
  const action = args[0];

  if (!action || action === 'show') {
    const config = await readPublicConfig();
    process.stdout.write(`Config directory: ${configDir()}\n`);
    process.stdout.write(`Config file:      ${credentialsPath()}\n`);
    if (!config) {
      process.stdout.write('Status:           no stored credentials. Run "favro login".\n');
      return;
    }
    process.stdout.write(`Email:            ${config.email || 'not set'}\n`);
    process.stdout.write(`Organization:     ${config.organizationId || 'not set'}\n`);
    process.stdout.write(`Favro API:        ${config.baseUrl}\n`);
    process.stdout.write(`Favro web:        ${config.webUrl}\n`);
    process.stdout.write(`Key prefix:       ${config.keyPrefix || '(none)'}\n`);
    process.stdout.write(`Token storage:    ${config.storage}\n`);
    return;
  }

  if (action === 'set') {
    const key = args[1];
    const value = args[2];
    if (!key || value === undefined) {
      throw new Error('Usage: favro config set <base-url|web-url|org|email|key-prefix> <value>');
    }
    const keyMap = {
      'base-url': 'baseUrl',
      baseurl: 'baseUrl',
      'web-url': 'webUrl',
      weburl: 'webUrl',
      org: 'organizationId',
      email: 'email',
      'key-prefix': 'keyPrefix',
      keyprefix: 'keyPrefix',
    };
    const field = keyMap[key.toLowerCase()];
    if (!field) throw new Error(`Unknown config key: ${key}. Use base-url, web-url, org, email or key-prefix.`);

    const { file } = await updateConfig({ [field]: value });
    process.stdout.write(`Set ${key} = ${value}\nSaved to ${file}\n`);
    return;
  }

  if (action === 'path') {
    process.stdout.write(credentialsPath() + '\n');
    return;
  }

  throw new Error(`Unknown config action: ${action}. Use show, set or path.`);
}

async function commandOrgs(options) {
  const { api } = await makeApi(options);
  for (const organization of await api.organizations()) {
    process.stdout.write(`${organization.organizationId}  ${organization.name}\n`);
  }
}

async function commandList(options) {
  const asJson = Boolean(options.json);
  const { api, credentials } = await makeApi(options);
  if (!credentials.organizationId) {
    throw new Error('No organizationId. Run "favro login", or pass --org <id>.');
  }

  const { board, rows } = await listCards({ api, options });

  // The count note goes to stderr, so stdout stays clean for a pipe.
  process.stderr.write(`${rows.length} card(s) on ${board.name} (${board.kind}).\n`);

  if (asJson) {
    process.stdout.write(JSON.stringify(rows, null, 2) + '\n');
    return;
  }

  const width = rows.length ? Math.max(...rows.map((row) => String(row.sequentialId).length)) : 4;
  for (const row of rows) {
    const seq = String(row.sequentialId).padStart(width);
    const tags = row.tags.length ? row.tags.join(', ') : '-';
    const assignees = row.assignees.length ? row.assignees.join(', ') : '-';
    process.stdout.write(`${seq} | ${row.column} | ${tags} | ${assignees} | ${row.title}\n`);
  }
}

/**
 * Turn one argument into a card sequential id.
 * It accepts a plain id such as ABC-1001 or 1001, or a full Favro card URL.
 * From a URL it takes the "card" query parameter, or a ABC-1001 pattern.
 */
function extractCardId(argument) {
  const text = String(argument).trim();
  if (/^[A-Za-z]+-\d+$/.test(text) || /^\d+$/.test(text)) return text;

  if (/https?:\/\//i.test(text) || /favro\.com/i.test(text) || text.includes('card=')) {
    try {
      const fromParam = new URL(text).searchParams.get('card');
      if (fromParam) return fromParam;
    } catch {
      const inQuery = text.match(/[?&]card=([^&\s]+)/);
      if (inQuery) return decodeURIComponent(inQuery[1]);
    }
    const pattern = text.match(/([A-Za-z]+-\d+)/);
    if (pattern) return pattern[1];
  }
  return text;
}

async function commandCard(cardArgs, options) {
  if (cardArgs.length === 0) throw new Error('Give at least one card id or URL, for example ABC-1001.');
  const cardIds = cardArgs.map(extractCardId);

  const asJson = Boolean(options.json);
  const say = (text) => {
    if (!asJson) process.stdout.write(text);
  };

  const { api, credentials } = await makeApi(options);
  if (!credentials.organizationId) {
    throw new Error('No organizationId. Run "favro orgs", then "favro login --org <id>".');
  }

  // The default output sits under the user profile, in ~/.favrocli/cards. Your
  // Windows account permissions protect it, like the config file. A card can
  // hold internal data, so it must not land in a shared or synced folder.
  const usingDefault = !options.out;
  const outputDir = path.resolve(options.out || path.join(configDir(), 'cards'));
  await fs.mkdir(outputDir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') await fs.chmod(outputDir, 0o700);
  if (usingDefault && !options.json) {
    process.stdout.write(`Writing to ${outputDir} (protected by your user profile).\n`);
  }

  const lookup = await buildLookup(api, { verbose: Boolean(options.verbose) });

  // Each card is independent. One failure never stops the rest of the list.
  const results = [];
  for (const cardId of cardIds) {
    say(`Reading ${cardId}...\n`);
    try {
      const cards = await api.cardsBySequentialId(cardId);
      if (cards.length === 0) {
        process.stderr.write(`Not found: ${cardId}. Check the id and your access to the board.\n`);
        results.push({ cardId, status: 'not-found' });
        continue;
      }

      const result = await exportCard({
        api,
        lookup,
        cards,
        label: cardId,
        outputDir,
        verbose: Boolean(options.verbose),
      });

      results.push({
        cardId,
        status: 'ok',
        title: cards[0].name,
        url: result.cardUrl || null,
        markdown: result.markdownPath,
        raw: result.rawPath,
        assetDir: path.join(result.cardDir, 'assets'),
        assets: result.assetCount,
        failedAssets: result.failedAssets,
        comments: result.commentCount,
      });

      say(`  Written: ${result.markdownPath}\n`);
      say(
        `  ${result.commentCount} comment(s), ${result.assetCount} file(s) downloaded` +
          (result.failedAssets ? `, ${result.failedAssets} failed` : '') +
          '\n'
      );
    } catch (error) {
      // A 403 usually means no access to that card. A 404 means it is gone.
      const status = error instanceof FavroError && error.status === 403 ? 'forbidden' : 'error';
      process.stderr.write(`Skipped ${cardId}: ${error.message.split('\n')[0]}\n`);
      results.push({ cardId, status, error: error.message.split('\n')[0] });
    }
  }

  const failed = results.filter((item) => item.status !== 'ok').length;
  if (asJson) {
    process.stdout.write(JSON.stringify({ outputDir, cards: results, failed }, null, 2) + '\n');
  }
  if (failed > 0) process.exitCode = 1;
}

async function commandLinks(args, options) {
  const cardArg = args[0];
  if (!cardArg) throw new Error('Give a card id or URL: favro links <CARD>');
  const cardId = extractCardId(cardArg);

  const asJson = Boolean(options.json);
  const { api, credentials } = await makeApi(options);
  if (!credentials.organizationId) {
    throw new Error('No organizationId. Run "favro login", or pass --org <id>.');
  }

  const result = await cardLinks({
    api,
    cardId,
    board: options.board || null,
    verbose: Boolean(options.verbose),
  });

  if (asJson) {
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    return;
  }

  const line = (card) => {
    if (card.unreadable) return `  ${card.cardCommonId} (no access)`;
    const archived = card.archived ? ' [archived]' : '';
    return `  ${card.sequentialId}  ${card.title}${archived}`;
  };

  process.stdout.write(`Card ${cardId}  ${result.card.title}\n\n`);

  process.stdout.write('Parent:\n');
  process.stdout.write((result.parent ? line(result.parent) : '  (none)') + '\n\n');

  const childHeader = result.childrenComplete
    ? `Children (${result.children.length}):`
    : `Children (${result.children.length}, board scan incomplete):`;
  process.stdout.write(childHeader + '\n');
  process.stdout.write((result.children.length ? result.children.map(line).join('\n') : '  (none)') + '\n\n');

  process.stdout.write(`Dependencies (${result.dependencies.length}):\n`);
  process.stdout.write(
    (result.dependencies.length
      ? result.dependencies.map((d) => `  ${d.direction}: ${line(d).trim()}`).join('\n')
      : '  (none)') + '\n\n'
  );

  process.stdout.write(`Linked in description (${result.descriptionLinks.length}):\n`);
  process.stdout.write(
    (result.descriptionLinks.length ? result.descriptionLinks.map(line).join('\n') : '  (none)') + '\n'
  );
}

function customTemplatePath() {
  return path.join(configDir(), 'card-template.md');
}

/**
 * Resolve the card template, in order:
 * 1. --template-file <path>
 * 2. FAVRO_CARD_TEMPLATE_FILE
 * 3. ~/.favrocli/card-template.md, if it exists
 * 4. the built-in default
 * So the template is configurable without a code change.
 */
async function resolveTemplate(options = {}) {
  if (options.templateFile) return { text: await fs.readFile(options.templateFile, 'utf8'), source: options.templateFile };
  if (process.env.FAVRO_CARD_TEMPLATE_FILE) {
    return { text: await fs.readFile(process.env.FAVRO_CARD_TEMPLATE_FILE, 'utf8'), source: 'FAVRO_CARD_TEMPLATE_FILE' };
  }
  try {
    const text = await fs.readFile(customTemplatePath(), 'utf8');
    return { text, source: customTemplatePath() };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return { text: CARD_TEMPLATE, source: 'built-in default' };
}

/** Resolve the description from --template, --description or --description-file. */
async function resolveDescription(options) {
  const hasTemplate = Boolean(options.template || options.templateFile);
  const sources = [hasTemplate, options.description !== undefined, Boolean(options.descriptionFile)].filter(
    Boolean
  ).length;
  if (sources > 1) {
    throw new Error('Use only one of --template, --description, --description-file.');
  }
  if (hasTemplate) return (await resolveTemplate(options)).text;
  if (options.description !== undefined) return String(options.description);
  if (options.descriptionFile) return await fs.readFile(options.descriptionFile, 'utf8');
  return undefined;
}

/** Resolve a column name to its columnId within a widget. */
async function resolveColumnId(api, widgetCommonId, name) {
  const columns = await api.columns(widgetCommonId);
  const lower = String(name).toLowerCase();
  let hits = columns.filter((c) => String(c.name).toLowerCase() === lower);
  if (hits.length === 0) hits = columns.filter((c) => String(c.name).toLowerCase().includes(lower));
  if (hits.length === 1) return hits[0].columnId;
  if (hits.length === 0) {
    throw new Error(`No column matches "${name}". Columns: ${columns.map((c) => c.name).join(', ')}.`);
  }
  throw new Error(`Several columns match "${name}": ${hits.map((c) => c.name).join(', ')}.`);
}

function cardUrlFrom(webUrl, organizationId, collectionId, sequentialId) {
  if (!collectionId) return null;
  const base = (webUrl || 'https://favro.com').replace(/\/+$/, '');
  return `${base}/organization/${organizationId}/${collectionId}?card=${encodeURIComponent(sequentialId)}`;
}

async function fileExists(file) {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

async function commandTemplate(args, options) {
  const action = args[0] || 'show';

  if (action === 'builtin') {
    process.stdout.write(CARD_TEMPLATE + '\n');
    return;
  }

  if (action === 'info') {
    const resolved = await resolveTemplate(options);
    const file = customTemplatePath();
    process.stdout.write(`Active template source: ${resolved.source}\n`);
    process.stdout.write(`Active template length: ${resolved.text.length} chars\n`);
    process.stdout.write(`Built-in captured:      ${CARD_TEMPLATE_CAPTURED} from ${CARD_TEMPLATE_SOURCE}\n`);
    process.stdout.write(`Built-in length:        ${CARD_TEMPLATE.length} chars\n`);
    process.stdout.write(`Editable copy:          ${file} (${(await fileExists(file)) ? 'present' : 'not saved'})\n`);
    return;
  }

  if (action === 'save') {
    const resolved = await resolveTemplate(options);
    const file = customTemplatePath();
    if ((await fileExists(file)) && !options.force) {
      process.stderr.write(`${file} exists. Re-run "favro template save --force" to overwrite it.\n`);
      process.exitCode = 2;
      return;
    }
    await fs.mkdir(configDir(), { recursive: true, mode: 0o700 });
    await fs.writeFile(file, resolved.text, { mode: 0o600 });
    process.stdout.write(`Saved the template to ${file}\n`);
    process.stdout.write('Edit that file to change what "--template" emits.\n');
    return;
  }

  if (action === 'sync') {
    await commandTemplateSync(options);
    return;
  }

  if (action !== 'show') {
    throw new Error(
      `Unknown template action: ${action}. Use show, builtin, info, save or sync.`
    );
  }

  const resolved = await resolveTemplate(options);
  process.stderr.write(`template source: ${resolved.source}\n`);
  process.stdout.write(resolved.text + '\n');
}

/**
 * Sync the saved template from a board. It creates one temporary card on the
 * board, reads the template Favro applied, then deletes the card. It writes to
 * a shared board, so it needs --yes. If the board has no default template, it
 * keeps the existing template instead of saving an empty one.
 */
async function commandTemplateSync(options) {
  if (!options.board) throw new Error('Give --board <name, id or URL> to sync the template from.');

  const { api, credentials } = await makeApi(options);
  if (!credentials.organizationId) {
    throw new Error('No organizationId. Run "favro login", or pass --org <id>.');
  }

  const board = await resolveBoard(api, options.board);
  if (board.kind !== 'widget') {
    throw new Error(`--board must be a board, not a collection. "${board.name}" is a collection.`);
  }

  // The board is resolved. Without --yes, print the plan and stop (exit 2).
  if (!options.yes) {
    if (options.json) {
      process.stdout.write(JSON.stringify({ applied: false, board: board.name }, null, 2) + '\n');
    } else {
      process.stdout.write(
        `Would sync the template from ${board.name} by creating and deleting one probe card.\n` +
          'Re-run with --yes to apply.\n'
      );
    }
    process.exitCode = 2;
    return;
  }

  const probeName = 'favrocli template sync - delete me';
  let created = null;
  let description = '';
  try {
    created = await api.createCard({ name: probeName, widgetCommonId: board.id, descriptionFormat: 'markdown' });
    if (!created?.cardId) throw new Error('No cardId returned; aborting.');
    const read = await api.request('/cards/' + created.cardId, { query: { descriptionFormat: 'markdown' } });
    // Only continue if the card we read is the one we created.
    if (read.cardId !== created.cardId || read.cardCommonId !== created.cardCommonId || read.name !== probeName) {
      throw new Error('SAFETY: the read card does not match the created one.');
    }
    description = read.detailedDescription || '';
  } finally {
    if (created?.cardId) {
      try {
        await api.request('/cards/' + created.cardId, { method: 'DELETE', query: { everywhere: true } });
      } catch (error) {
        process.stderr.write(
          `WARNING: could not delete the probe card. Delete it by hand: cardId ${created.cardId} ` +
            `seq ${created.sequentialId} (HTTP ${error.status}).\n`
        );
      }
    }
  }

  if (!description.trim()) {
    process.stderr.write(
      `The board "${board.name}" has no default card template. Nothing to sync.\n` +
        'Kept the existing template. Use --template only where a board has no default.\n'
    );
    process.exitCode = 1;
    return;
  }

  const file = customTemplatePath();
  await fs.mkdir(configDir(), { recursive: true, mode: 0o700 });
  await fs.writeFile(file, description, { mode: 0o600 });
  process.stdout.write(`Synced the template from ${board.name} (${description.length} chars).\n`);
  process.stdout.write(`Saved to ${file}. "--template" now uses it.\n`);
}

async function commandCreate(options) {
  if (!options.board) throw new Error('Give --board <name, id or URL>.');
  const name = options.name || options.title;
  if (!name) throw new Error('Give --name <text> for the card title.');
  const description = await resolveDescription(options);
  const tags = asArray(options.tag);

  const { api, credentials } = await makeApi(options);
  if (!credentials.organizationId) {
    throw new Error('No organizationId. Run "favro login", or pass --org <id>.');
  }

  const board = await resolveBoard(api, options.board);
  if (board.kind !== 'widget') {
    throw new Error(
      `--board must be a board, not a collection. "${board.name}" is a collection. ` +
        'Pass a board name, a widget id, or a board URL of a single board.'
    );
  }
  const widgetCommonId = board.id;

  const body = { name, widgetCommonId, descriptionFormat: 'markdown' };
  let columnName = null;
  if (options.column) {
    body.columnId = await resolveColumnId(api, widgetCommonId, options.column);
    const columns = await api.columns(widgetCommonId).catch(() => []);
    columnName = columns.find((c) => c.columnId === body.columnId)?.name || options.column;
  }
  if (description !== undefined) body.detailedDescription = description;
  if (tags.length) body.tags = tags;

  // Everything is resolved. Without --yes, print the plan and stop (exit 2).
  if (!options.yes) {
    if (options.json) {
      process.stdout.write(
        JSON.stringify(
          { applied: false, board: board.name, name, column: columnName, tags: tags.length ? tags : undefined },
          null,
          2
        ) + '\n'
      );
    } else {
      const where = columnName ? ` in column "${columnName}"` : '';
      const withTags = tags.length ? ` with tags ${tags.join(', ')}` : '';
      process.stdout.write(`Would create a card "${name}" on ${board.name}${where}${withTags}.\n`);
      process.stdout.write('Re-run with --yes to apply.\n');
    }
    process.exitCode = 2;
    return;
  }

  const created = await api.createCard(body);

  const widget = await api.widget(widgetCommonId).catch(() => null);
  const collectionId = widget?.collectionIds?.[0] || null;
  const url = cardUrlFrom(credentials.webUrl, created.organizationId, collectionId, created.sequentialId);

  const result = {
    applied: true,
    sequentialId: created.sequentialId,
    cardId: created.cardId,
    cardCommonId: created.cardCommonId,
    board: board.name,
    url,
  };
  if (options.json) {
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    return;
  }
  process.stdout.write(`Created card ${created.sequentialId} on ${board.name}.\n`);
  process.stdout.write(`cardId: ${created.cardId}\n`);
  process.stdout.write(`card:   ${url || '(no link)'}\n`);
}

async function commandUpdate(args, options) {
  const cardArg = args[0];
  if (!cardArg) throw new Error('Give a card: favro update <CARD> [--name ...] [--template] --yes');
  const cardId = extractCardId(cardArg);
  const name = options.name || options.title;
  const description = await resolveDescription(options);
  const fieldArgs = asArray(options.field);
  const assignTokens = asArray(options.assign);
  const unassignTokens = asArray(options.unassign);
  const completeTokens = asArray(options.complete);
  const uncompleteTokens = asArray(options.uncomplete);
  const moveColumn = options.column;
  const tagTokens = asArray(options.tag);
  const untagTokens = asArray(options.untag);

  if (
    !name &&
    description === undefined &&
    fieldArgs.length === 0 &&
    assignTokens.length === 0 &&
    unassignTokens.length === 0 &&
    completeTokens.length === 0 &&
    uncompleteTokens.length === 0 &&
    tagTokens.length === 0 &&
    untagTokens.length === 0 &&
    !moveColumn
  ) {
    throw new Error(
      'Nothing to update. Give --name, --description, --description-file, --template, --field, --assign, --unassign, --complete, --uncomplete, --tag, --untag, or --column.'
    );
  }

  const { api, credentials } = await makeApi(options);
  if (!credentials.organizationId) {
    throw new Error('No organizationId. Run "favro login", or pass --org <id>.');
  }

  const cards = await api.cardsBySequentialId(cardId);
  if (cards.length === 0) {
    throw new Error(`Card not found: ${cardId}. The tool did not change anything.`);
  }
  const card = cards[0];

  const body = {};
  const changed = [];
  if (name) {
    body.name = name;
    changed.push('name');
  }
  if (description !== undefined) {
    body.detailedDescription = description;
    body.descriptionFormat = 'markdown';
    changed.push('detailedDescription');
  }

  // Resolve every custom field BEFORE the write, so a bad name or value fails
  // without changing anything.
  if (fieldArgs.length > 0) {
    const boardFields = await fieldsForCard(api, cards);
    // The current value of each field on the card, so clearing members/tags can
    // remove what is there.
    const currentByField = new Map();
    for (const entry of cards.flatMap((x) => x.customFields || [])) {
      if (!currentByField.has(entry.customFieldId)) currentByField.set(entry.customFieldId, entry);
    }
    const entries = [];
    for (const arg of fieldArgs) {
      const eq = String(arg).indexOf('=');
      if (eq < 0) throw new Error(`--field must be "name=value" (use "name=" to clear), got "${arg}".`);
      const fieldName = String(arg).slice(0, eq).trim();
      const rawValue = String(arg).slice(eq + 1);
      const def = resolveField(fieldName, boardFields);
      const current = currentByField.get(def.customFieldId) || null;
      entries.push(await buildCustomFieldEntry({ def, rawValue, api, current }));
      changed.push('field:' + def.name + (rawValue.trim() === '' ? ' (cleared)' : ''));
    }
    body.customFields = entries;
  }

  // Assignees: resolve every user name or e-mail to a userId before the write.
  if (
    assignTokens.length > 0 ||
    unassignTokens.length > 0 ||
    completeTokens.length > 0 ||
    uncompleteTokens.length > 0
  ) {
    const users = await api.users();
    if (assignTokens.length > 0) {
      body.addAssignmentIds = assignTokens.map((token) => {
        const id = resolveUserId(users, token);
        changed.push('assign:' + token);
        return id;
      });
    }
    if (unassignTokens.length > 0) {
      body.removeAssignmentIds = unassignTokens.map((token) => {
        const id = resolveUserId(users, token);
        changed.push('unassign:' + token);
        return id;
      });
    }
    // completeAssignments takes {userId, completed}. The user must be an
    // assignee; pass --assign in the same call if needed.
    const completions = [];
    for (const token of completeTokens) {
      completions.push({ userId: resolveUserId(users, token), completed: true });
      changed.push('complete:' + token);
    }
    for (const token of uncompleteTokens) {
      completions.push({ userId: resolveUserId(users, token), completed: false });
      changed.push('uncomplete:' + token);
    }
    if (completions.length) body.completeAssignments = completions;
  }

  // Move to a column. A card has one instance per board, so the move must go to
  // the instance on the chosen board, and the PUT needs columnId AND
  // widgetCommonId (columnId alone does not move the card). Resolve everything
  // before the write.
  let targetCardId = card.cardId;
  let move = null;
  if (moveColumn) {
    const widgetEntities = cards.filter((e) => e.widgetCommonId);

    let widgetId;
    let boardName;
    if (options.board) {
      const resolved = await resolveBoard(api, options.board);
      if (resolved.kind !== 'widget') {
        throw new Error(`--board must be a board, not a collection. "${resolved.name}" is a collection.`);
      }
      widgetId = resolved.id;
      boardName = resolved.name;
    } else {
      const widgetIds = [...new Set(widgetEntities.map((e) => e.widgetCommonId))];
      if (widgetIds.length === 0) {
        throw new Error(`Card ${cardId} is not on a board, so it cannot move to a column.`);
      }
      if (widgetIds.length > 1) {
        const names = [];
        for (const id of widgetIds) {
          const widget = await api.widget(id).catch(() => null);
          names.push(widget?.name || id);
        }
        throw new Error(
          `Card ${cardId} is on several boards. Use --board to choose: ${names.join(', ')}.`
        );
      }
      widgetId = widgetIds[0];
      const widget = await api.widget(widgetId).catch(() => null);
      boardName = widget?.name || widgetId;
    }

    const entity = widgetEntities.find((e) => e.widgetCommonId === widgetId);
    if (!entity) {
      throw new Error(`Card ${cardId} is not on board "${boardName || widgetId}", so it cannot move there.`);
    }

    const columns = await api.columns(widgetId);
    const byId = columns.filter((c) => c.columnId === moveColumn);
    const byName = columns.filter((c) => String(c.name).toLowerCase() === String(moveColumn).toLowerCase());
    let targetColumn;
    if (byId.length === 1) {
      targetColumn = byId[0];
    } else if (byName.length === 1) {
      targetColumn = byName[0];
    } else if (byName.length > 1) {
      throw new Error(
        `Several columns match "${moveColumn}": ${byName.map((c) => `${c.name} (id=${c.columnId})`).join(', ')}. Use the id.`
      );
    } else {
      throw new Error(
        `No column "${moveColumn}" on the board. Columns: ${columns.map((c) => c.name).join(', ')}.`
      );
    }

    const fromName = columns.find((c) => c.columnId === entity.columnId)?.name || entity.columnId || '(none)';
    body.columnId = targetColumn.columnId;
    body.widgetCommonId = widgetId;
    targetCardId = entity.cardId;
    move = { board: boardName || widgetId, from: fromName, to: targetColumn.name };
    changed.push(`column:${fromName} -> ${targetColumn.name}`);
  }

  // Card tags (not a Tags custom field). Resolve every name against the
  // organization's tags before the write. The tags belong to the card, so every
  // placement shows the same tags; the write goes to the board placement, as for
  // dependencies, unless a column move already chose the placement.
  let tagPlan = null;
  if (tagTokens.length > 0 || untagTokens.length > 0) {
    const orgTags = await api.tags();
    tagPlan = planTagChange({
      cardTagIds: card.tags || [],
      addTokens: tagTokens,
      removeTokens: untagTokens,
      orgTags,
    });
    Object.assign(body, tagRequestBody(tagPlan));
    for (const tag of tagPlan.add) changed.push('tag:' + tag.name);
    for (const tag of tagPlan.remove) changed.push('untag:' + tag.name);
    if (!move) {
      const boardPlacement = cards.find((e) => e.widgetCommonId);
      if (boardPlacement) targetCardId = boardPlacement.cardId;
    }
  }

  const result = {
    sequentialId: card.sequentialId,
    cardId: targetCardId,
    cardCommonId: card.cardCommonId,
    changed,
    move,
    tags: tagPlan ? tagPlanJson(tagPlan) : undefined,
    applied: Boolean(options.yes),
  };
  const isTagChange = (c) => c.startsWith('tag:') || c.startsWith('untag:');
  const nothingToWrite = Object.keys(body).length === 0;

  // Everything is resolved. Without --yes, print the plan and stop (exit 2).
  if (!options.yes) {
    if (options.json) {
      process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    } else {
      const others = changed.filter((c) => !c.startsWith('column:') && !isTagChange(c));
      if (move) {
        process.stdout.write(
          `Would move ${card.sequentialId} on ${move.board} from "${move.from}" to "${move.to}".\n`
        );
      }
      if (others.length) process.stdout.write(`Would update ${card.sequentialId}: ${others.join(', ')}.\n`);
      if (tagPlan) {
        for (const line of formatTagPlan(tagPlan)) process.stdout.write(`${card.sequentialId}: ${line}\n`);
      }
      process.stdout.write(nothingToWrite ? 'Nothing to change.\n' : 'Re-run with --yes to apply.\n');
    }
    process.exitCode = 2;
    return;
  }

  if (!nothingToWrite) await api.updateCard(targetCardId, body);

  // Read the card again and check that the tags are as planned.
  if (tagPlan && (tagPlan.add.length || tagPlan.remove.length)) {
    const after = await api.cardsBySequentialId(String(card.sequentialId));
    const entity = after.find((e) => e.cardId === targetCardId) || after[0];
    const diff = tagDifferences(entity?.tags || [], tagPlan.expectedTagIds);
    if (diff.missing.length || diff.extra.length) {
      throw new Error(
        `Card ${card.sequentialId}: the tags are not as planned after the write. ` +
          `Missing tag ids: ${diff.missing.join(', ') || '-'}. Unexpected tag ids: ${diff.extra.join(', ') || '-'}.`
      );
    }
  }

  if (options.json) {
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    return;
  }
  const notTags = result.changed.filter((c) => !isTagChange(c));
  if (nothingToWrite) process.stdout.write(`Card ${card.sequentialId}: nothing to change.\n`);
  else if (notTags.length) process.stdout.write(`Updated card ${card.sequentialId}. Changed: ${notTags.join(', ')}.\n`);
  if (move) process.stdout.write(`Moved from "${move.from}" to "${move.to}".\n`);
  if (tagPlan) {
    for (const line of formatTagPlan(tagPlan, { planned: false })) {
      process.stdout.write(`${card.sequentialId}: ${line}\n`);
    }
    if (tagPlan.add.length || tagPlan.remove.length) process.stdout.write('Read back: the tags are as planned.\n');
  }
}

async function commandDepend(args, options) {
  const cardArg = args[0];
  if (!cardArg) throw new Error('Give a card: favro depend <CARD> --on <OTHER> --yes');
  const cardId = extractCardId(cardArg);

  const adding = options.on !== undefined;
  const removing = options.remove !== undefined;
  if (adding === removing) {
    throw new Error('Give exactly one of --on <OTHER> (add) or --remove <OTHER> (remove).');
  }
  if (options.before && options.after) throw new Error('Use either --before or --after, not both.');
  if (removing && (options.before || options.after)) {
    throw new Error('--before and --after apply only to --on.');
  }
  const otherId = extractCardId(adding ? options.on : options.remove);

  const { api, credentials } = await makeApi(options);
  if (!credentials.organizationId) {
    throw new Error('No organizationId. Run "favro login", or pass --org <id>.');
  }

  const aCards = await api.cardsBySequentialId(cardId);
  if (aCards.length === 0) throw new Error(`Card not found: ${cardId}. The tool did not change anything.`);
  const bCards = await api.cardsBySequentialId(otherId);
  if (bCards.length === 0) throw new Error(`Card not found: ${otherId}. The tool did not change anything.`);
  if (aCards[0].cardCommonId === bCards[0].cardCommonId) throw new Error('A card cannot depend on itself.');

  // A dependency references a card's BOARD placement cardId (the entity with a
  // widgetCommonId), not a todo-list placement. A card can have several entities;
  // cards[0] is often a non-board one, and writing to it is silently ignored.
  // So pick a board placement for each card, and prefer a board they share.
  const aBoards = aCards.filter((e) => e.widgetCommonId);
  const bBoards = bCards.filter((e) => e.widgetCommonId);
  if (aBoards.length === 0) throw new Error(`Card ${cardId} is not on a board, so it cannot have a dependency.`);
  if (bBoards.length === 0) throw new Error(`Card ${otherId} is not on a board, so it cannot have a dependency.`);
  const bWidgets = new Set(bBoards.map((e) => e.widgetCommonId));
  const aEnt = aBoards.find((e) => bWidgets.has(e.widgetCommonId)) || aBoards[0];
  const bEnt = bBoards.find((e) => e.widgetCommonId === aEnt.widgetCommonId) || bBoards[0];
  const subjectCardId = aEnt.cardId;
  const otherCardId = bEnt.cardId;
  const otherCommonId = bCards[0].cardCommonId;
  const otherName = bCards[0].name;

  // Read the subject board instance's current dependencies, to detect a
  // duplicate or find the one to remove, and to verify the write afterwards.
  const readDeps = async () => {
    const full = await api.request('/cards/' + subjectCardId, { query: { descriptionFormat: 'plaintext' } });
    return full.dependencies || [];
  };
  const existing = (await readDeps()).find((d) => d.cardCommonId === otherCommonId) || null;

  let isBefore;
  let flipping = false;
  let planLine;
  let doneLine;
  if (adding) {
    // isBefore describes the OTHER card: true = OTHER comes before CARD.
    // Default --after: CARD depends on OTHER, so OTHER comes first => isBefore=true.
    // --before: CARD comes first, so OTHER comes after => isBefore=false.
    const cardBefore = Boolean(options.before);
    isBefore = !cardBefore;
    const rel = cardBefore ? 'before' : 'after';
    if (existing && Boolean(existing.isBefore) === isBefore) {
      process.stdout.write(`${cardId} is already ${rel} ${otherId}. Nothing to do.\n`);
      return;
    }
    // A dependency to the other card already exists but in the other direction.
    // Favro ignores addDependencies for a pair that already has a dependency, so
    // the direction would not change. Remove it first, then add the new direction.
    flipping = Boolean(existing);
    if (flipping) {
      planLine = `Would change the direction: ${cardId} comes ${rel} ${otherId} (${otherName}).`;
      doneLine = `${cardId} now comes ${rel} ${otherId}.`;
    } else {
      planLine = cardBefore
        ? `Would make ${cardId} come before ${otherId} (${otherName}).`
        : `Would make ${cardId} depend on ${otherId} (${otherName}); ${cardId} is after ${otherId}.`;
      doneLine = cardBefore
        ? `${cardId} now comes before ${otherId}.`
        : `${cardId} now depends on ${otherId} (${cardId} is after ${otherId}).`;
    }
  } else {
    if (!existing) {
      throw new Error(`${cardId} has no dependency on ${otherId}. Nothing to remove.`);
    }
    planLine = `Would remove the dependency between ${cardId} and ${otherId} (${otherName}).`;
    doneLine = `Removed the dependency between ${cardId} and ${otherId}.`;
  }

  const result = {
    applied: Boolean(options.yes),
    card: cardId,
    other: otherId,
    action: adding ? 'add' : 'remove',
    isBefore: adding ? isBefore : undefined,
  };

  // Everything is resolved. Without --yes, print the plan and stop (exit 2).
  if (!options.yes) {
    if (options.json) {
      process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    } else {
      process.stdout.write(planLine + '\nRe-run with --yes to apply.\n');
    }
    process.exitCode = 2;
    return;
  }

  if (adding) {
    // For a flip, remove the existing dependency first: Favro ignores an add for
    // a pair that already has a dependency, so an add alone cannot change it.
    if (flipping) {
      await api.updateCard(subjectCardId, { removeDependencies: [existing.cardId] });
    }
    await api.updateCard(subjectCardId, { addDependencies: [{ cardId: otherCardId, isBefore }] });
  } else {
    await api.updateCard(subjectCardId, { removeDependencies: [existing.cardId] });
  }

  // Verify the write took effect. The API can accept a dependency request and
  // silently ignore it, so a write command must check the result, including the
  // direction: an add for an existing pair is ignored and leaves the old direction.
  const after = (await readDeps()).find((d) => d.cardCommonId === otherCommonId) || null;
  if (adding) {
    if (!after) {
      throw new Error(
        `The dependency was not created: Favro accepted the request but ${cardId} still has no dependency on ${otherId}. Nothing changed.`
      );
    }
    if (Boolean(after.isBefore) !== isBefore) {
      throw new Error(
        `The dependency direction did not change: ${cardId} is still on the other side of ${otherId}. Nothing changed.`
      );
    }
  } else if (after) {
    throw new Error(
      `The dependency was not removed: ${cardId} still depends on ${otherId} after the request. Nothing changed.`
    );
  }

  if (options.json) {
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    return;
  }
  process.stdout.write(doneLine + '\n');
  process.stdout.write(`Run "favro links ${cardId}" to see the dependencies.\n`);
}

async function commandDelete(args, options) {
  const cardArg = args[0];
  if (!cardArg) throw new Error('Give a card: favro delete <CARD> --yes');
  const cardId = extractCardId(cardArg);
  const allBoards = Boolean(options.allBoards);
  if (options.board && allBoards) {
    throw new Error('Use either --board (one placement) or --all-boards, not both.');
  }

  const { api, credentials } = await makeApi(options);
  if (!credentials.organizationId) {
    throw new Error('No organizationId. Run "favro login", or pass --org <id>.');
  }

  // Resolve the card first. The API returns 403 (not an empty list) for a
  // sequential id that does not exist or that the user cannot see, so map that to
  // a clear "not found" message instead of the generic refusal.
  let cards;
  try {
    cards = await api.cardsBySequentialId(cardId);
  } catch (error) {
    if (error instanceof FavroError && error.status === 403) {
      throw new Error(`Card not found, or you cannot access it: ${cardId}. The tool did not delete anything.`);
    }
    throw error;
  }
  if (cards.length === 0) throw new Error(`Card not found: ${cardId}. The tool did not delete anything.`);
  const cardCommonId = cards[0].cardCommonId;
  const name = cards[0].name;
  const boardEntities = cards.filter((e) => e.widgetCommonId);

  const widgetName = async (id) => (await api.widget(id).catch(() => null))?.name || id;

  // Decide which placements to delete. A delete with no query removes one
  // placement; a card on one board only is then gone. --all-boards removes every
  // placement, so the whole card goes to the Recycle Bin.
  let targetCardIds;
  let boardNames;
  let scope;
  if (allBoards) {
    targetCardIds = cards.map((e) => e.cardId);
    boardNames = [];
    for (const e of boardEntities) boardNames.push(await widgetName(e.widgetCommonId));
    scope = 'all-boards';
  } else if (options.board) {
    const resolved = await resolveBoard(api, options.board);
    if (resolved.kind !== 'widget') {
      throw new Error(`--board must be a board, not a collection. "${resolved.name}" is a collection.`);
    }
    const entity = boardEntities.find((e) => e.widgetCommonId === resolved.id);
    if (!entity) throw new Error(`Card ${cardId} is not on board "${resolved.name}", so there is nothing to delete there.`);
    targetCardIds = [entity.cardId];
    boardNames = [resolved.name];
    scope = 'one-board';
  } else {
    const widgetIds = [...new Set(boardEntities.map((e) => e.widgetCommonId))];
    if (widgetIds.length > 1) {
      const names = [];
      for (const id of widgetIds) names.push(await widgetName(id));
      throw new Error(
        `Card ${cardId} is on several boards. Use --board to delete one placement, or --all-boards to delete it everywhere. Boards: ${names.join(', ')}.`
      );
    }
    if (widgetIds.length === 0) {
      // Not on a board: delete its single instance.
      targetCardIds = [cards[0].cardId];
      boardNames = [];
    } else {
      const entity = boardEntities.find((e) => e.widgetCommonId === widgetIds[0]);
      targetCardIds = [entity.cardId];
      boardNames = [await widgetName(widgetIds[0])];
    }
    scope = 'one-board';
  }

  const where =
    scope === 'all-boards'
      ? boardNames.length
        ? `from all boards (${boardNames.join(', ')})`
        : 'everywhere'
      : boardNames.length
        ? `from board "${boardNames[0]}"`
        : '';
  const tail = 'It goes to the Favro Recycle Bin, restorable for 60 days in the web UI.';
  const planLine = `Would delete card ${cardId} (${name})${where ? ' ' + where : ''}. ${tail}`;
  const doneLine = `Deleted card ${cardId} (${name})${where ? ' ' + where : ''}. ${tail}`;

  const result = {
    applied: Boolean(options.yes),
    card: cardId,
    cardCommonId,
    scope,
    boards: boardNames,
  };

  // Everything is resolved. Without --yes, print the plan and stop (exit 2).
  if (!options.yes) {
    if (options.json) process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    else process.stdout.write(planLine + '\nRe-run with --yes to apply.\n');
    process.exitCode = 2;
    return;
  }

  for (const id of targetCardIds) {
    // When several placements go, deleting the card can take the rest with it, so
    // a later delete may 404. Ignore that; the read below is the real check.
    try {
      await api.deleteCard(id);
    } catch (error) {
      if (scope !== 'all-boards') throw error;
    }
  }

  // Verify the delete took effect. The API can accept a request and ignore it.
  // A read of a card that is fully deleted no longer resolves (the sequential-id
  // query returns 403), so a throw here means the card is gone.
  let after;
  try {
    after = await api.cardsBySequentialId(cardId);
  } catch {
    after = null;
  }
  if (after === null || after.length === 0) {
    // Gone entirely. Correct for a full delete, and also fine for a one-placement
    // delete of a card that was only on that board.
  } else if (scope === 'all-boards') {
    throw new Error(`The card was not fully deleted: ${cardId} still exists after the request. Some placements may remain.`);
  } else {
    const targetWidget = boardEntities.find((e) => targetCardIds.includes(e.cardId))?.widgetCommonId || null;
    if (targetWidget && after.some((e) => e.widgetCommonId === targetWidget)) {
      throw new Error(`The card was not deleted: ${cardId} is still on board "${boardNames[0]}".`);
    }
    if (!targetWidget) {
      throw new Error(`The card was not deleted: ${cardId} still exists after the request.`);
    }
  }

  if (options.json) {
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    return;
  }
  process.stdout.write(doneLine + '\n');
}

async function commandMine(options) {
  const { api, credentials } = await makeApi(options);
  if (!credentials.organizationId) {
    throw new Error('No organizationId. Run "favro login", or pass --org <id>.');
  }
  let prev = null;
  if (options.prev) {
    try {
      prev = JSON.parse(await fs.readFile(options.prev, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error(`Could not read --prev ${options.prev}: ${error.message}`);
    }
  }
  const log = (message) => {
    if (options.verbose) process.stderr.write(`[mine] ${message}\n`);
  };
  const lookup = await buildLookup(api, { verbose: Boolean(options.verbose) });
  const snapshot = await collectMine({
    api,
    lookup,
    email: credentials.email,
    boardArgs: asArray(options.board),
    pins: asArray(options.pin).map(extractCardId),
    prev,
    keyPrefix: credentials.keyPrefix,
    log,
  });
  const text = JSON.stringify(snapshot, null, 2) + '\n';
  process.stderr.write(`${snapshot.cards.length} card(s) in the set.\n`);
  if (options.out) {
    const temp = options.out + '.tmp';
    await fs.writeFile(temp, text, 'utf8');
    await fs.rename(temp, options.out);
    return;
  }
  process.stdout.write(text);
}

async function commandComments(args, options) {
  const cardArg = args[0];
  if (!cardArg) throw new Error('Give a card: favro comments <CARD>');
  const cardId = extractCardId(cardArg);

  const { api, credentials } = await makeApi(options);
  if (!credentials.organizationId) {
    throw new Error('No organizationId. Run "favro login", or pass --org <id>.');
  }

  const cards = await api.cardsBySequentialId(cardId);
  if (cards.length === 0) throw new Error(`Card not found: ${cardId}.`);
  const card = cards[0];

  const comments = await api.comments(card.cardCommonId);
  const users = await api.users().catch(() => []);
  const nameById = new Map(users.map((u) => [u.userId, u.name]));

  // Group the comments into threads. Each row carries its threadId and, for a
  // reply, the root comment's id in replyTo.
  const rows = threadRows(comments, nameById);
  const threads = countThreads(rows);

  process.stderr.write(
    `${rows.length} comment(s) in ${threads} thread(s) on ${cardId} (${card.name}).\n`
  );
  if (options.json) {
    process.stdout.write(JSON.stringify(rows, null, 2) + '\n');
    return;
  }
  for (const line of formatThreadRows(rows)) process.stdout.write(line + '\n');
}

async function commandComment(args, options) {
  const cardArg = args[0];
  if (!cardArg) {
    throw new Error('Give a card: favro comment <CARD> --body <text> --yes');
  }
  const cardId = extractCardId(cardArg);

  // Read the comment body from --body or --body-file. Exactly one is required.
  if (options.body !== undefined && options.bodyFile) {
    throw new Error('Use either --body or --body-file, not both.');
  }
  let body;
  if (options.body !== undefined) {
    body = options.body;
  } else if (options.bodyFile) {
    body = await fs.readFile(options.bodyFile, 'utf8');
  } else {
    throw new Error('Give the comment text with --body <text> or --body-file <path>.');
  }
  body = body.replace(/\s+$/, '');
  if (!body.trim()) throw new Error('The comment body is empty.');

  const { api, credentials } = await makeApi(options);
  if (!credentials.organizationId) {
    throw new Error('No organizationId. Run "favro login", or pass --org <id>.');
  }

  // Resolve the card first, so a wrong id fails before any write.
  const cards = await api.cardsBySequentialId(cardId);
  if (cards.length === 0) {
    throw new Error(`Card not found: ${cardId}. The tool did not post anything.`);
  }
  const card = cards[0];

  // Optional reply. Favro gives every comment a threadId; a reply is a new
  // comment posted with the parent's threadId, so it shows in the same thread.
  // The --reply value is the parent's commentId (see "favro comments <CARD>").
  let repliedTo = null;
  let threadId = null;
  if (options.reply) {
    const existing = await api.comments(card.cardCommonId);
    const resolved = replyThreadId(existing, options.reply);
    if (resolved.error === 'not-found') {
      throw new Error(
        `No comment with id ${options.reply} on ${cardId}. Run "favro comments ${cardId}" to see the ids.`
      );
    }
    if (resolved.error === 'no-thread') {
      throw new Error(`Comment ${options.reply} has no threadId, so the tool cannot reply to it.`);
    }
    repliedTo = resolved.parentId;
    threadId = resolved.threadId;
  }

  // Build the deep link from the card's collection, if it is known.
  let collectionId = null;
  for (const entity of cards) {
    if (!entity.widgetCommonId) continue;
    const widget = await api.widget(entity.widgetCommonId);
    if (widget?.collectionIds?.length) {
      collectionId = widget.collectionIds[0];
      break;
    }
  }
  const webUrl = (api.webUrl || 'https://favro.com').replace(/\/+$/, '');
  const cardUrl = collectionId
    ? `${webUrl}/organization/${card.organizationId}/${collectionId}?card=${encodeURIComponent(cardId)}`
    : null;

  // Everything is resolved. Without --yes, print the plan and stop (exit 2).
  if (!options.yes) {
    if (options.json) {
      process.stdout.write(
        JSON.stringify(
          { applied: false, cardId, cardCommonId: card.cardCommonId, repliedTo, threadId, cardUrl },
          null,
          2
        ) + '\n'
      );
    } else {
      const what = repliedTo ? `a reply to ${repliedTo}` : 'a comment';
      process.stdout.write(`Would post ${what} to ${cardId} (${card.name}).\n`);
      process.stdout.write('Re-run with --yes to apply.\n');
    }
    process.exitCode = 2;
    return;
  }

  const result = await api.createComment(card.cardCommonId, body, threadId);

  if (options.json) {
    process.stdout.write(
      JSON.stringify(
        {
          applied: true,
          cardId,
          cardCommonId: card.cardCommonId,
          commentId: result.commentId,
          repliedTo,
          threadId: result.threadId || threadId || null,
          created: result.created || null,
          cardUrl,
        },
        null,
        2
      ) + '\n'
    );
    return;
  }

  process.stdout.write(`Comment posted to ${cardId} (${card.name}).\n`);
  if (repliedTo) {
    process.stdout.write(`(threaded reply to ${repliedTo}, thread ${result.threadId || threadId})\n`);
  }
  process.stdout.write(`commentId: ${result.commentId}\n`);
  process.stdout.write(`card:      ${cardUrl || '(no link)'}\n`);
}

export async function commandAttach(args, options) {
  const cardArg = args[0];
  if (!cardArg) {
    throw new Error('Give a card: favro attach <CARD> --file <path> --yes');
  }
  const seqId = extractCardId(cardArg);

  if (!options.file) throw new Error('Give the file to attach with --file <path>.');
  const filePath = options.file;

  // Read the file and check the size before any request.
  let bytes;
  try {
    bytes = await fs.readFile(filePath);
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new Error(`File not found: ${filePath}. The tool did not upload anything.`);
    }
    throw error;
  }
  ensureWithinLimit(bytes.length);

  const filename = path.basename(filePath);
  const mimeType = options.mimeType || guessMimeType(filename);

  const { api, credentials } = await makeApi(options);
  if (!credentials.organizationId) {
    throw new Error('No organizationId. Run "favro login", or pass --org <id>.');
  }

  // Resolve the card first, so a wrong id fails before any write. A 403 means
  // the card does not exist or this token cannot see it.
  let cards;
  try {
    cards = await api.cardsBySequentialId(seqId);
  } catch (error) {
    if (error instanceof FavroError && error.status === 403) {
      throw new Error(`Card not found, or you cannot access it: ${seqId}. The tool did not upload anything.`);
    }
    throw error;
  }
  if (cards.length === 0) {
    throw new Error(`Card not found: ${seqId}. The tool did not upload anything.`);
  }
  const card = cards[0];
  // Upload against a board placement cardId when there is one; a non-board
  // placement can silently ignore the write.
  const target = cards.find((entity) => entity.widgetCommonId) || card;

  // Everything is resolved. Without --yes, print the plan and stop (exit 2).
  if (!options.yes) {
    if (options.json) {
      process.stdout.write(
        JSON.stringify(
          { applied: false, cardId: target.cardId, sequentialId: seqId, name: filename, size: bytes.length, mimeType },
          null,
          2
        ) + '\n'
      );
    } else {
      process.stdout.write(`Would attach ${filename} (${formatSize(bytes.length)}) to ${seqId} (${card.name}).\n`);
      process.stdout.write('Re-run with --yes to apply.\n');
    }
    process.exitCode = 2;
    return;
  }

  const attachment = await api.attachToCard(target.cardId, { filename, mimeType, bytes });

  let commentId = null;
  if (options.comment) {
    const result = await api.createComment(card.cardCommonId, options.comment);
    commentId = result.commentId;
  }

  const name = attachment?.name || filename;
  if (options.json) {
    process.stdout.write(
      JSON.stringify(
        { cardId: target.cardId, sequentialId: seqId, name, size: bytes.length, mimeType, commentId },
        null,
        2
      ) + '\n'
    );
    return;
  }

  process.stdout.write(`Attached ${name} (${formatSize(bytes.length)}) to ${seqId} (${card.name}).\n`);
  if (commentId) process.stdout.write(`comment posted: ${commentId}\n`);
}

async function main() {
  const { positional, options } = parseArguments(process.argv.slice(2));
  const command = positional[0];

  if (options.version || command === 'version') {
    process.stdout.write(`favro ${VERSION}\n`);
    return;
  }

  if (command === 'help' || options.help || !command) {
    const wantsLlm = options.llm || positional[1] === 'llm' || positional[1] === '--llm';
    process.stdout.write(wantsLlm ? LLM_HELP : USAGE);
    return;
  }

  switch (command) {
    case 'login':
      return commandLogin(options);
    case 'logout':
      return commandLogout();
    case 'whoami':
      return commandWhoami(options);
    case 'orgs':
    case 'organizations':
      return commandOrgs(options);
    case 'list':
      return commandList(options);
    case 'field':
    case 'fields':
      return commandField(positional.slice(1), options);
    case 'links':
      return commandLinks(positional.slice(1), options);
    case 'template':
      return commandTemplate(positional.slice(1), options);
    case 'create':
      return commandCreate(options);
    case 'update':
      return commandUpdate(positional.slice(1), options);
    case 'depend':
      return commandDepend(positional.slice(1), options);
    case 'delete':
      return commandDelete(positional.slice(1), options);
    case 'mine':
      return commandMine(options);
    case 'comments':
      return commandComments(positional.slice(1), options);
    case 'comment':
      return commandComment(positional.slice(1), options);
    case 'attach':
      return commandAttach(positional.slice(1), options);
    case 'config':
      return commandConfig(positional.slice(1), options);
    case 'card':
    case 'cards':
      return commandCard(positional.slice(1), options);
    default:
      process.stderr.write(`Unknown command: ${command}\n\n${USAGE}`);
      process.exitCode = 2;
  }
}

// Run the CLI, unless a test imports this module (then it drives the exported
// command functions directly).
if (!process.env.FAVROCLI_NO_MAIN)
  main().catch((error) => {
  if (error instanceof FavroError && error.status === 401) {
    process.stderr.write('Authentication failed. The email, the token or the password is wrong or revoked.\n');
    process.stderr.write('Run "favro login" again.\n');
  } else if (error instanceof FavroError && error.status === 403) {
    process.stderr.write('The Favro API refused the request. Check your access to that organization or board.\n');
  } else {
    process.stderr.write(`Error: ${error.message}\n`);
  }
  process.exitCode = 1;
});
