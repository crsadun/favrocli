import { FavroError } from './api.js';

const ciIncludes = (haystack, needle) =>
  String(haystack || '').toLowerCase().includes(String(needle).toLowerCase());

/** Read only the reference data that the list needs: users and tags. */
async function buildLightLookup(api) {
  const [users, tags] = await Promise.all([
    api.users().catch(() => []),
    api.tags().catch(() => []),
  ]);
  const userById = new Map(users.map((user) => [user.userId, user.name]));
  const tagById = new Map(tags.map((tag) => [tag.tagId, tag.name]));
  return {
    userName: (id) => userById.get(id) || id,
    tagName: (id) => tagById.get(id) || id,
  };
}

/** Take the board id from a Favro board URL, or null if the text is not a URL. */
function boardIdFromUrl(text) {
  if (!/https?:\/\//i.test(text) && !/favro\.com/i.test(text) && !text.includes('/organization/')) {
    return null;
  }
  try {
    const parts = new URL(text).pathname.split('/').filter(Boolean);
    const index = parts.indexOf('organization');
    if (index >= 0 && parts[index + 2]) return parts[index + 2];
  } catch {
    // fall through to the pattern match
  }
  const match = text.match(/organization\/[^/]+\/([0-9a-f]{16,})/i);
  return match ? match[1] : null;
}

/**
 * Resolve --board to a widget or a collection.
 * The argument is a widget name, a widget id, a collection id, or a board URL.
 * A widget is one board. A collection groups several boards.
 */
export async function resolveBoard(api, argument) {
  const candidate = boardIdFromUrl(argument) || String(argument).trim();

  if (/^[0-9a-f]{16,}$/i.test(candidate)) {
    try {
      const widget = await api.request('/widgets/' + candidate);
      return { kind: 'widget', id: candidate, name: widget.name };
    } catch (error) {
      if (!(error instanceof FavroError)) throw error;
    }
    try {
      const collection = await api.request('/collections/' + candidate);
      return { kind: 'collection', id: candidate, name: collection.name };
    } catch (error) {
      if (!(error instanceof FavroError)) throw error;
    }
    throw new Error(`No board or collection with id ${candidate}. Check your access to it.`);
  }

  const widgets = await api.listAll('/widgets', {}).catch(() => []);
  const collections = await api.listAll('/collections', {}).catch(() => []);
  const asWidget = (w) => ({ kind: 'widget', id: w.widgetCommonId, name: w.name });
  const asCollection = (c) => ({ kind: 'collection', id: c.collectionId, name: c.name });
  const lower = candidate.toLowerCase();

  // Exact name matches win over "contains" matches, and a widget does not
  // shadow a collection with the same name. Only fall back to "contains" when
  // nothing matches exactly.
  const pick = (widgetHits, collectionHits, label) => {
    const hits = [...widgetHits.map(asWidget), ...collectionHits.map(asCollection)];
    if (hits.length === 1) return hits[0];
    if (hits.length > 1) {
      throw new Error(
        `Several ${label} "${candidate}": ${hits.map((h) => `${h.name} (${h.kind})`).join(', ')}. ` +
          'Use the exact name or the id.'
      );
    }
    return null;
  };

  const exact = pick(
    widgets.filter((w) => String(w.name).toLowerCase() === lower),
    collections.filter((c) => String(c.name).toLowerCase() === lower),
    'boards match'
  );
  if (exact) return exact;

  const contains = pick(
    widgets.filter((w) => ciIncludes(w.name, candidate)),
    collections.filter((c) => ciIncludes(c.name, candidate)),
    'boards contain'
  );
  if (contains) return contains;

  throw new Error(`No board matches "${candidate}". Give an exact board name, a board id, or a board URL.`);
}

/** Build a map from columnId to column name for the cards in scope. */
async function buildColumnMap(api, board, cards) {
  const widgetIds =
    board.kind === 'widget'
      ? [board.id]
      : [...new Set(cards.map((card) => card.widgetCommonId).filter(Boolean))];

  const map = new Map();
  for (const widgetId of widgetIds) {
    try {
      const columns = await api.listAll('/columns', { widgetCommonId: widgetId });
      for (const column of columns) map.set(column.columnId, column.name);
    } catch {
      // A column read can fail. The list still shows the raw columnId.
    }
  }
  return map;
}

/**
 * List the cards on a board.
 * It paginates the Favro API, resolves the names, applies the filters and
 * returns the rows. It does not write anything.
 */
export async function listCards({ api, options }) {
  if (!options.board) throw new Error('Give --board <name, id or URL>.');

  const board = await resolveBoard(api, options.board);
  const lookup = await buildLightLookup(api);

  const query = board.kind === 'widget' ? { widgetCommonId: board.id } : { collectionId: board.id };
  const raw = await api.listAll('/cards', query);
  const columns = await buildColumnMap(api, board, raw);

  // A card can appear once per lane. Keep one row per card.
  const seen = new Set();
  let rows = [];
  for (const card of raw) {
    if (seen.has(card.cardCommonId)) continue;
    seen.add(card.cardCommonId);
    rows.push({
      sequentialId: card.sequentialId,
      cardCommonId: card.cardCommonId,
      cardId: card.cardId,
      column: columns.get(card.columnId) || card.columnId || '-',
      tags: (card.tags || []).map((tag) => (typeof tag === 'string' ? lookup.tagName(tag) : tag?.name || String(tag))),
      assignees: (card.assignments || []).map((assignment) => lookup.userName(assignment.userId)),
      title: card.name,
      archived: Boolean(card.archived),
    });
  }

  if (options.column) rows = rows.filter((row) => ciIncludes(row.column, options.column));
  if (options.tag) rows = rows.filter((row) => row.tags.some((tag) => ciIncludes(tag, options.tag)));
  if (options.assignee) {
    rows = rows.filter((row) => row.assignees.some((name) => ciIncludes(name, options.assignee)));
  }

  rows.sort((a, b) => Number(a.sequentialId) - Number(b.sequentialId));

  const limit = Number(options.limit);
  if (Number.isInteger(limit) && limit > 0) rows = rows.slice(0, limit);

  return { board, rows, total: seen.size };
}
