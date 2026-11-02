import { FavroError } from './api.js';
import { resolveBoard } from './list.js';

/**
 * Show the cards related to one card: its parent, its children, its
 * dependencies, and any card linked from its description. Read only.
 *
 * The data model, checked against the live API on 2026-09-18:
 * - parentCardId holds the parent's cardId (NOT its cardCommonId). A card can
 *   have several cardId values, one per board placement.
 * - a child is a card whose parentCardId is one of this card's cardId values.
 * - dependencies[] hold {cardId, cardCommonId, isBefore, ...}.
 * - the description links to a card with "?card=<sequential id>".
 * - GET /cards/{cardId} returns one card, even on a board not otherwise read.
 *   GET /cards?cardCommonId=... returns 403, so cardCommonId is not resolvable.
 */

function summariseCard(card) {
  return {
    sequentialId: card.sequentialId,
    cardCommonId: card.cardCommonId,
    cardId: card.cardId,
    title: card.name,
    archived: Boolean(card.archived),
  };
}

function descriptionCardRefs(text) {
  if (!text) return [];
  // Only a real Favro card link counts, that is "?card=<id>". A bare mention in
  // prose, for example "ISO-8601", is not a link and must not become one.
  const numbers = new Set();
  for (const match of text.matchAll(/[?&]card=([A-Za-z]*-?\d+)/g)) {
    numbers.add(match[1].replace(/\D/g, ''));
  }
  return [...numbers];
}

export async function cardLinks({ api, cardId, board = null, verbose = false }) {
  const note = (message) => {
    if (verbose) process.stderr.write(`[links] ${message}\n`);
  };

  const targetEntities = await api.cardsBySequentialId(cardId);
  if (targetEntities.length === 0) {
    throw new Error(`Card not found: ${cardId}. Check the id and your access to the board.`);
  }
  const target = targetEntities[0];
  // A card can sit on several boards, each with its own cardId and its own copy
  // of the placement fields. Merge across the placements:
  // - a child points to one of the cardIds, so collect them all;
  // - parentCardId is set only on the placement where the break-down was made;
  // - dependencies and the description are the same, so take what is there.
  const targetCardIds = new Set(targetEntities.map((entity) => entity.cardId).filter(Boolean));
  const parentCardId = targetEntities.map((entity) => entity.parentCardId).find(Boolean) || null;
  const dependencyList = [];
  const dependencySeenIds = new Set();
  for (const entity of targetEntities) {
    for (const dependency of entity.dependencies || []) {
      if (dependency.cardId && !dependencySeenIds.has(dependency.cardId)) {
        dependencySeenIds.add(dependency.cardId);
        dependencyList.push(dependency);
      }
    }
  }
  const description =
    targetEntities.map((entity) => entity.detailedDescription || '').sort((a, b) => b.length - a.length)[0] || '';

  // Resolve one card by its cardId. This works even off the scanned board.
  const idCache = new Map();
  const getById = async (id) => {
    if (!id) return null;
    if (idCache.has(id)) return idCache.get(id);
    try {
      const card = await api.request('/cards/' + encodeURIComponent(id));
      idCache.set(id, card);
      return card;
    } catch (error) {
      if (error instanceof FavroError && (error.status === 403 || error.status === 404)) {
        note(`cannot read card ${id}: HTTP ${error.status}`);
        idCache.set(id, null);
        return null;
      }
      throw error;
    }
  };

  // Decide the scan scope for the children. With --board, scan that board.
  // Without it, scan the collections the card itself sits on.
  const scanQueries = [];
  let scannedBoardName = null;
  if (board) {
    const resolved = await resolveBoard(api, board);
    scannedBoardName = resolved.name;
    scanQueries.push(
      resolved.kind === 'widget' ? { widgetCommonId: resolved.id } : { collectionId: resolved.id }
    );
  } else {
    const collectionIds = new Set();
    for (const entity of targetEntities) {
      if (!entity.widgetCommonId) continue;
      try {
        const widget = await api.widget(entity.widgetCommonId);
        for (const id of widget?.collectionIds || []) collectionIds.add(id);
      } catch (error) {
        if (!(error instanceof FavroError)) throw error;
      }
    }
    for (const collectionId of collectionIds) scanQueries.push({ collectionId });
  }

  // Run the scan. It finds the children and resolves description links cheaply.
  const scanCards = [];
  const bySeq = new Map();
  let scanReadFailed = false;
  for (const query of scanQueries) {
    try {
      const cards = await api.listAll('/cards', { ...query, descriptionFormat: 'plaintext' });
      for (const card of cards) {
        scanCards.push(card);
        if (!bySeq.has(Number(card.sequentialId))) bySeq.set(Number(card.sequentialId), card);
      }
    } catch (error) {
      if (!(error instanceof FavroError)) throw error;
      scanReadFailed = true;
      note(`could not read ${JSON.stringify(query)}: HTTP ${error.status}`);
    }
  }

  // Parent: resolve the parent's cardId directly.
  let parent = null;
  if (parentCardId) {
    const card = await getById(parentCardId);
    parent = card ? summariseCard(card) : { cardId: parentCardId, unreadable: true };
  }

  // Children: scanned cards whose parentCardId is one of this card's cardIds.
  const children = [];
  const childrenSeen = new Set();
  for (const card of scanCards) {
    if (!targetCardIds.has(card.parentCardId)) continue;
    if (childrenSeen.has(card.cardCommonId)) continue;
    childrenSeen.add(card.cardCommonId);
    children.push(summariseCard(card));
  }
  children.sort((a, b) => Number(a.sequentialId) - Number(b.sequentialId));

  // Dependencies: resolve each by its cardId.
  const dependencies = [];
  for (const dependency of dependencyList) {
    const card = await getById(dependency.cardId);
    dependencies.push({
      // isBefore describes the OTHER card: true means the other card comes
      // before this card, so this card is after it.
      direction: dependency.isBefore ? 'this card is after' : 'this card is before',
      ...(card ? summariseCard(card) : { cardId: dependency.cardId, unreadable: true }),
    });
  }

  // Cards linked from the description, resolved by sequential id.
  const descriptionLinks = [];
  const linkSeen = new Set();
  for (const seq of descriptionCardRefs(description)) {
    if (Number(seq) === Number(target.sequentialId) || linkSeen.has(seq)) continue;
    linkSeen.add(seq);
    let card = bySeq.get(Number(seq));
    if (!card) {
      try {
        card = (await api.cardsBySequentialId(String(seq)))[0] || null;
      } catch (error) {
        if (error instanceof FavroError && (error.status === 403 || error.status === 404)) {
          note(`cannot read card ${seq}: HTTP ${error.status}`);
          card = null;
        } else {
          throw error;
        }
      }
    }
    if (card) descriptionLinks.push(summariseCard(card));
  }
  descriptionLinks.sort((a, b) => Number(a.sequentialId) - Number(b.sequentialId));

  return {
    card: summariseCard(target),
    parent,
    children,
    dependencies,
    descriptionLinks,
    scannedCards: scanCards.length,
    scannedBoard: scannedBoardName,
    childrenComplete: scanQueries.length > 0 && !scanReadFailed,
  };
}
