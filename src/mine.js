import { resolveBoard } from './list.js';
import { formatCustomField } from './export.js';

/**
 * Collect the cards that the user takes part in, as one normalized snapshot.
 *
 * A card is "mine" when I am an assignee, I created it, I am in a members
 * custom field, the description or a comment mentions me (`@<my name>`), or I
 * wrote a comment on it. A card from the previous snapshot stays in the set
 * (sticky) until it has been archived in two snapshots in a row. Pinned cards
 * are always in the set.
 *
 * The snapshot is provider-neutral: `fields` is a flat map of readable text, so
 * a consumer can compare two snapshots without knowing Favro. Read only.
 */

const SNAPSHOT_VERSION = 1;

const asList = (value) => (Array.isArray(value) ? value : value == null ? [] : [value]);

/**
 * Remove the signature query from presigned S3 links. Favro signs each image
 * link again on every read, so without this the text changes on every run.
 */
export function stableText(text) {
  return String(text || '').replace(/(https:\/\/[^\s)"'<>]*amazonaws\.com\/[^\s?)"'<>]+)\?[^\s)"'<>]*/g, '$1');
}

function mentions(text, name) {
  if (!text || !name) return false;
  return String(text).toLowerCase().includes('@' + name.toLowerCase());
}

/** A small cache for widgets and columns, which many cards share. */
function makeBoardCache(api) {
  const widgets = new Map();
  const columnsByWidget = new Map();
  return {
    async widget(widgetCommonId) {
      if (!widgets.has(widgetCommonId)) widgets.set(widgetCommonId, await api.widget(widgetCommonId));
      return widgets.get(widgetCommonId);
    },
    async columnName(widgetCommonId, columnId) {
      if (!columnId) return null;
      if (!columnsByWidget.has(widgetCommonId)) {
        const map = new Map();
        try {
          for (const column of await api.columns(widgetCommonId)) map.set(column.columnId, column.name);
        } catch {
          // A column read can fail. The snapshot then shows the raw columnId.
        }
        columnsByWidget.set(widgetCommonId, map);
      }
      return columnsByWidget.get(widgetCommonId).get(columnId) || columnId;
    },
  };
}

/** Find the user that the credentials belong to. */
function findMe(lookup, email) {
  const me = lookup.users.find((user) => user.email?.toLowerCase() === String(email).toLowerCase());
  if (!me) throw new Error(`No Favro user with the email ${email} in this organization.`);
  return { id: me.userId, name: me.name, email: me.email };
}

/** Why a card is mine, from the card data alone (no comments). */
function reasonsFromCard(instances, me, lookup) {
  const why = new Set();
  for (const card of instances) {
    if ((card.assignments || []).some((a) => a.userId === me.id)) why.add('assignee');
    if (card.todoListUserId === me.id) why.add('assignee');
    if (card.createdByUserId === me.id) why.add('created');
    if (mentions(card.detailedDescription, me.name)) why.add('mentioned');
    for (const entry of card.customFields || []) {
      const definition = lookup.fieldDefinition(entry.customFieldId);
      if (definition?.type === 'Members' && asList(entry.value).includes(me.id)) {
        why.add('member-field:' + (definition.name || entry.customFieldId));
      }
    }
  }
  return why;
}

function reasonsFromComments(comments, me) {
  const why = new Set();
  for (const comment of comments) {
    if (comment.userId === me.id) why.add('commented');
    if (mentions(comment.comment, me.name)) why.add('mentioned');
  }
  return why;
}

/** Build the flat, readable field map of one card. */
async function buildFields(instances, lookup, boards) {
  // The board instance carries the column. A todo-list instance has no board.
  const main = instances.find((card) => card.widgetCommonId) || instances[0];
  const placements = [];
  let collectionId = null;
  for (const card of instances) {
    if (!card.widgetCommonId) continue;
    const widget = await boards.widget(card.widgetCommonId);
    const column = await boards.columnName(card.widgetCommonId, card.columnId);
    if (!collectionId && widget?.collectionIds?.length) collectionId = widget.collectionIds[0];
    placements.push({ board: widget?.name || card.widgetCommonId, column: column || '-' });
  }
  placements.sort((a, b) => a.board.localeCompare(b.board));

  const fields = {};
  fields.Board = placements.map((p) => p.board).join(', ') || '-';
  fields.Column = placements.length > 1
    ? placements.map((p) => `${p.board}: ${p.column}`).join('; ')
    : placements[0]?.column || '-';
  fields.Archived = String(instances.every((card) => card.archived));
  fields.Members = (main.assignments || [])
    .map((a) => lookup.userName(a.userId) + (a.completed ? ' (done)' : ''))
    .sort()
    .join(', ') || '-';
  fields.Tags = asList(main.tags)
    .map((tag) => (typeof tag === 'string' ? lookup.tagName(tag) : tag?.name || String(tag)))
    .sort()
    .join(', ') || '-';
  fields.Tasks = main.tasksTotal ? `${main.tasksDone || 0}/${main.tasksTotal}` : '-';
  fields.Dependencies = String((main.dependencies || []).length);
  fields.Attachments = asList(main.attachments)
    .map((a) => a?.name || a?.fileName || '?')
    .sort()
    .join(', ') || '-';
  if (main.startDate) fields.Start = main.startDate;
  if (main.dueDate) fields.Due = main.dueDate;

  // Custom fields. Names can repeat (several "Status" fields), so a repeated
  // name gets the field id as a suffix.
  const named = [];
  for (const entry of main.customFields || []) {
    const definition = lookup.fieldDefinition(entry.customFieldId);
    named.push({ name: definition?.name || entry.customFieldId, id: entry.customFieldId, entry, definition });
  }
  const counts = new Map();
  for (const item of named) counts.set(item.name, (counts.get(item.name) || 0) + 1);
  for (const item of named) {
    const key = counts.get(item.name) > 1 ? `${item.name} (${item.id.slice(0, 6)})` : item.name;
    fields[key] = String(formatCustomField(item.entry, item.definition, lookup));
  }

  fields.Description = stableText(main.detailedDescription);
  return { fields, collectionId, main };
}

/**
 * Collect the snapshot.
 * @param {object} args
 * @param {import('./api.js').FavroApi} args.api
 * @param {object} args.lookup   from buildLookup()
 * @param {string} args.email    the user's email
 * @param {string[]} args.boardArgs  boards to scan (name, id or URL); empty = automatic
 * @param {string[]} args.pins   sequential ids that are always in the set
 * @param {object|null} args.prev  the previous snapshot, or null
 * @param {string} args.keyPrefix  text before the sequential id, for example "ABC-"
 * @param {(msg: string) => void} args.log
 */
export async function collectMine({ api, lookup, email, boardArgs = [], pins = [], prev = null, keyPrefix = '', log = () => {} }) {
  const me = findMe(lookup, email);
  const boards = makeBoardCache(api);
  const prevCards = new Map((prev?.cards || []).map((card) => [card.id, card]));
  const prevCommentCounts = prev?.scan?.numComments || {};

  // All instances of each card, by cardCommonId.
  const instancesById = new Map();
  const addInstance = (card) => {
    const list = instancesById.get(card.cardCommonId) || [];
    if (!list.some((c) => c.cardId === card.cardId)) list.push(card);
    instancesById.set(card.cardCommonId, list);
  };

  // 1. My todo list: the cards I am assigned to.
  const todo = await api.listAll('/cards', { todoList: true, descriptionFormat: 'markdown' });
  log(`${todo.length} card(s) in the todo list`);
  todo.forEach(addInstance);

  // 2. The boards to scan.
  const scanTargets = [];
  if (boardArgs.length) {
    for (const argument of boardArgs) scanTargets.push(await resolveBoard(api, argument));
  } else {
    // Automatic: the boards of the previous run, plus the boards that hold my
    // todo-list cards. Find those boards only for cards not placed yet.
    const known = new Map((prev?.scan?.boards || []).map((b) => [b.id, b]));
    const unplaced = new Set(todo.map((card) => card.cardCommonId));
    for (const target of known.values()) scanTargets.push(target);
    for (const target of scanTargets) await scanBoard(target);
    for (const [id, list] of instancesById) if (list.some((c) => c.widgetCommonId)) unplaced.delete(id);
    for (const id of unplaced) {
      for (const card of await api.listAll('/cards', { cardCommonId: id, descriptionFormat: 'markdown' })) {
        addInstance(card);
        if (card.widgetCommonId && !known.has(card.widgetCommonId)) {
          const widget = await boards.widget(card.widgetCommonId);
          const target = { kind: 'widget', id: card.widgetCommonId, name: widget?.name || card.widgetCommonId };
          known.set(target.id, target);
          scanTargets.push(target);
          await scanBoard(target);
        }
      }
    }
  }
  if (boardArgs.length) for (const target of scanTargets) await scanBoard(target);

  async function scanBoard(target) {
    if (target.scanned) return;
    target.scanned = true;
    const query = target.kind === 'widget' ? { widgetCommonId: target.id } : { collectionId: target.id };
    const cards = await api.listAll('/cards', { ...query, descriptionFormat: 'markdown' });
    log(`${cards.length} card instance(s) on ${target.name}`);
    cards.forEach(addInstance);
  }

  // 3. Pinned cards, and previous cards that are not on a scanned board.
  const pinnedIds = new Set();
  for (const pin of pins) {
    const found = await api.cardsBySequentialId(pin);
    if (found.length === 0) {
      log(`pinned card not found: ${pin}`);
      continue;
    }
    for (const card of found) {
      addInstance(card);
      pinnedIds.add(card.cardCommonId);
    }
  }
  for (const id of prevCards.keys()) {
    if (!instancesById.has(id)) {
      const found = await api.listAll('/cards', { cardCommonId: id, descriptionFormat: 'markdown' }).catch(() => []);
      found.forEach(addInstance);
    }
  }

  // 4. Decide which cards are mine. Fetch comments where they can matter.
  const numComments = {};
  const result = [];
  for (const [id, instances] of instancesById) {
    const main = instances.find((card) => card.widgetCommonId) || instances[0];
    const archived = instances.every((card) => card.archived);
    numComments[id] = main.numComments || 0;

    const why = reasonsFromCard(instances, me, lookup);
    if (pinnedIds.has(id)) why.add('pinned');
    const wasMine = prevCards.has(id);

    // Comments: always for a card in the set; for another active card only when
    // its comment count changed, to find new mentions and my own comments.
    const countChanged = prevCommentCounts[id] !== numComments[id];
    const inSet = why.size > 0 || wasMine;
    let comments = null;
    if (main.numComments > 0 && (inSet || (!archived && countChanged))) {
      comments = await api.comments(id);
      for (const reason of reasonsFromComments(comments, me)) why.add(reason);
    }

    if (why.size === 0 && !wasMine) continue;
    if (why.size === 0 && wasMine) why.add('previous');
    // Drop a card that was archived already in the previous snapshot, unless it
    // is pinned. The consumer sees the archive in one snapshot, then the card leaves.
    if (archived && prevCards.get(id)?.fields?.Archived === 'true' && !pinnedIds.has(id)) continue;
    // An archived card that was never mine is not news.
    if (archived && !wasMine && !pinnedIds.has(id)) continue;

    const { fields, collectionId } = await buildFields(instances, lookup, boards);
    const key = keyPrefix + main.sequentialId;
    const webUrl = (api.webUrl || 'https://favro.com').replace(/\/+$/, '');
    result.push({
      id,
      key,
      title: main.name,
      url: collectionId
        ? `${webUrl}/organization/${main.organizationId}/${collectionId}?card=${encodeURIComponent(key)}`
        : null,
      why: [...why].sort(),
      fields,
      comments: (comments || [])
        .slice()
        .sort((a, b) => new Date(a.created || 0) - new Date(b.created || 0))
        .map((c) => ({
          id: c.commentId,
          author: lookup.userName(c.userId),
          authorId: c.userId,
          mine: c.userId === me.id,
          created: c.created || null,
          lastUpdated: c.lastUpdated || null,
          text: stableText(c.comment),
          mentionsMe: mentions(c.comment, me.name),
        })),
    });
  }

  result.sort((a, b) => a.key.localeCompare(b.key, undefined, { numeric: true }));
  return {
    version: SNAPSHOT_VERSION,
    provider: 'favro',
    me: { id: me.id, name: me.name },
    takenAt: new Date().toISOString(),
    cards: result,
    // State for the next run. A consumer passes the whole snapshot back with --prev.
    scan: {
      boards: scanTargets.map(({ kind, id, name }) => ({ kind, id, name })),
      numComments,
    },
  };
}
