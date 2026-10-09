import { FavroError } from './api.js';
import { resolveBoard } from './list.js';

/**
 * List the custom fields in use on a board. Read only.
 *
 * Favro custom fields are defined at the organization level; the definition has
 * no board scope, and Favro hides a field on a card when it has no value. So the
 * tool finds a board's fields by scanning the board's cards and taking the union
 * of the custom fields that appear, with a per-field usage count. It reads each
 * field's name, type and select values from GET /customfields/{id}, not from a
 * guessed table.
 */
export async function listBoardFields({ api, board }) {
  const resolved = await resolveBoard(api, board);
  const query = resolved.kind === 'widget' ? { widgetCommonId: resolved.id } : { collectionId: resolved.id };
  const cards = await api.listAll('/cards', query);

  const counts = new Map();
  for (const card of cards) {
    for (const entry of card.customFields || []) {
      counts.set(entry.customFieldId, (counts.get(entry.customFieldId) || 0) + 1);
    }
  }

  const defCache = new Map();
  const fields = [];
  for (const [customFieldId, usedOnCards] of counts) {
    let def = defCache.get(customFieldId);
    if (def === undefined) {
      try {
        def = await api.request('/customfields/' + encodeURIComponent(customFieldId));
      } catch (error) {
        if (!(error instanceof FavroError)) throw error;
        def = null;
      }
      defCache.set(customFieldId, def);
    }
    fields.push({
      customFieldId,
      name: def?.name || '(unknown)',
      type: def?.type || 'unknown',
      enabled: def?.enabled ?? null,
      usedOnCards,
      items: (def?.customFieldItems || []).map((item) => ({
        customFieldItemId: item.customFieldItemId,
        name: item.name,
      })),
    });
  }

  // Most-used first, so the board's real fields lead and stray fields sink.
  fields.sort((a, b) => b.usedOnCards - a.usedOnCards || String(a.name).localeCompare(b.name));

  return { board: resolved, fields, scannedCards: cards.length };
}

/**
 * Gather the custom fields on the board(s) a card sits on, so "update --field"
 * can resolve a field by name. Returns full definitions (name, type, items).
 */
export async function fieldsForCard(api, cardEntities) {
  const widgetIds = [...new Set(cardEntities.map((e) => e.widgetCommonId).filter(Boolean))];
  const byId = new Map();
  for (const widgetId of widgetIds) {
    const { fields } = await listBoardFields({ api, board: widgetId });
    for (const field of fields) if (!byId.has(field.customFieldId)) byId.set(field.customFieldId, field);
  }
  return [...byId.values()];
}

/**
 * Resolve one "--field name=value" against the board's fields.
 * The field is matched by exact id, else by name (case-insensitive). A name
 * that matches several fields is refused, with the ids listed.
 */
export function resolveField(fieldName, boardFields) {
  const byId = boardFields.filter((f) => f.customFieldId === fieldName);
  if (byId.length === 1) return byId[0];
  const byName = boardFields.filter((f) => String(f.name).toLowerCase() === fieldName.toLowerCase());
  if (byName.length === 1) return byName[0];
  if (byName.length === 0) {
    throw new Error(
      `No custom field named "${fieldName}" on this board. Run "favro field list --board <BOARD>" to see them.`
    );
  }
  throw new Error(
    `"${fieldName}" matches several fields; pass the id instead. Candidates: ` +
      byName.map((f) => `${f.name} (${f.type}) id=${f.customFieldId}`).join(' | ')
  );
}

/**
 * Resolve a user token (name or e-mail) to a userId, case-insensitively. An
 * e-mail or exact name wins; otherwise a name that contains the text. A token
 * that matches several users is refused with their names.
 */
export function resolveUserId(users, token) {
  const text = String(token).trim();
  const exact = users.filter(
    (u) =>
      String(u.email || '').toLowerCase() === text.toLowerCase() ||
      String(u.name || '').toLowerCase() === text.toLowerCase()
  );
  const hits = exact.length ? exact : users.filter((u) => String(u.name || '').toLowerCase().includes(text.toLowerCase()));
  if (hits.length === 1) return hits[0].userId;
  if (hits.length === 0) throw new Error(`No user matches "${text}".`);
  throw new Error(`"${text}" matches several users: ${hits.map((u) => u.name).join(', ')}.`);
}

/**
 * Build the customFields entry for PUT /cards from a field definition and a raw
 * value string. It resolves value names to ids and validates by type. It throws
 * a clear error before any write when the value is not allowed.
 */
export async function buildCustomFieldEntry({ def, rawValue, api, current = null }) {
  const id = def.customFieldId;
  const value = String(rawValue).trim();
  // An empty value clears the field. Each type needs its own "empty" shape,
  // measured against the API (a single-select clears with value:null, not []).
  const clearing = value === '';
  const currentIds = Array.isArray(current?.value) ? current.value : [];

  // A board-field object (from listBoardFields) carries "items"; a raw API
  // definition carries "customFieldItems". Accept either.
  const items = def.items || def.customFieldItems || [];

  const toItemId = (name) => {
    const exact = items.filter((i) => String(i.name).toLowerCase() === name.toLowerCase());
    if (exact.length === 1) return exact[0].customFieldItemId;
    if (exact.length === 0) {
      throw new Error(
        `"${name}" is not a value of "${def.name}". Allowed: ${items.map((i) => i.name).join(', ') || '(none)'}.`
      );
    }
    throw new Error(`"${name}" is ambiguous among the values of "${def.name}".`);
  };
  const parts = (text) => text.split(',').map((s) => s.trim()).filter(Boolean);

  switch (def.type) {
    case 'Single select':
      return { customFieldId: id, value: clearing ? null : [toItemId(value)] };
    case 'Multiple select':
      return { customFieldId: id, value: clearing ? null : parts(value).map(toItemId) };
    case 'Rating': {
      // Clearing uses total:0 (total:null is rejected by the API).
      if (clearing) return { customFieldId: id, total: 0 };
      const n = Number(value);
      if (!Number.isInteger(n) || n < 0 || n > 5) throw new Error(`"${def.name}" is a rating 0-5, got "${value}".`);
      return { customFieldId: id, total: n };
    }
    case 'Number': {
      if (clearing) return { customFieldId: id, total: 0 };
      const n = Number(value);
      if (!Number.isFinite(n)) throw new Error(`"${def.name}" takes a number, got "${value}".`);
      return { customFieldId: id, total: n };
    }
    case 'Members': {
      // Verified shape: members:{addUserIds, removeUserIds}. Reading returns
      // value:[userId]. Clearing removes the current user ids.
      if (clearing) return { customFieldId: id, members: { addUserIds: [], removeUserIds: currentIds } };
      const users = await api.users();
      const ids = parts(value).map((token) => {
        const exact = users.filter(
          (u) =>
            String(u.email || '').toLowerCase() === token.toLowerCase() ||
            String(u.name || '').toLowerCase() === token.toLowerCase()
        );
        const hits = exact.length ? exact : users.filter((u) => String(u.name || '').toLowerCase().includes(token.toLowerCase()));
        if (hits.length === 1) return hits[0].userId;
        if (hits.length === 0) throw new Error(`No user matches "${token}" for "${def.name}".`);
        throw new Error(`"${token}" matches several users for "${def.name}": ${hits.map((u) => u.name).join(', ')}.`);
      });
      return { customFieldId: id, members: { addUserIds: ids, removeUserIds: [] } };
    }
    case 'Tags':
      // Verified shape: tags:{addTags (names), removeTagIds (ids)}. Reading
      // returns value:[tagId]. addTags resolves names to tags. Clearing removes
      // the current tag ids.
      if (clearing) return { customFieldId: id, tags: { addTags: [], removeTagIds: currentIds } };
      return { customFieldId: id, tags: { addTags: parts(value), removeTagIds: [] } };
    case 'Text':
      return { customFieldId: id, value: clearing ? null : value };
    case 'Link':
      return { customFieldId: id, link: clearing ? null : { url: value } };
    case 'Date':
      return { customFieldId: id, value: clearing ? null : value };
    case 'Checkbox':
    case 'Voting':
    case 'Vote': {
      if (clearing) return { customFieldId: id, value: false };
      const yes = ['true', 'yes', '1', 'ja', 'on'].includes(value.toLowerCase());
      const no = ['false', 'no', '0', 'nei', 'off'].includes(value.toLowerCase());
      if (!yes && !no) throw new Error(`"${def.name}" takes true or false, got "${value}".`);
      return { customFieldId: id, value: yes };
    }
    default:
      throw new Error(`Setting a "${def.type}" field ("${def.name}") is not supported yet.`);
  }
}
