/**
 * Card tags (the tags the board shows on a card), not a Tags custom field.
 *
 * Tag names are matched against the organization's tags (GET /tags). The match
 * is case-insensitive, ignores leading and trailing spaces, and ignores the
 * emoji variation selector U+FE0F, so "⚠ Prod issue" and "⚠️ Prod issue" match
 * the same tag. A tag id is accepted too. A name that matches no tag or several
 * tags is refused before any write.
 */

/** Normal form of a tag name for comparison. */
export function normalizeTagName(name) {
  return String(name ?? '')
    .normalize('NFC')
    .replace(/️/g, '')
    .trim()
    .toLowerCase();
}

/** Resolve one tag name or tag id against the organization's tags. */
export function resolveTag(token, orgTags) {
  const raw = String(token ?? '').trim();
  if (!raw) throw new Error('A tag name is empty.');

  const byId = orgTags.filter((t) => t.tagId === raw);
  if (byId.length === 1) return byId[0];

  const wanted = normalizeTagName(raw);
  const byName = orgTags.filter((t) => normalizeTagName(t.name) === wanted);
  if (byName.length === 1) return byName[0];
  if (byName.length > 1) {
    // Several tags share the name apart from case or U+FE0F. An exact match picks one.
    const exact = byName.filter((t) => t.name === raw);
    if (exact.length === 1) return exact[0];
    throw new Error(
      `Several tags match "${raw}": ${byName.map((t) => `"${t.name}" (id=${t.tagId})`).join(', ')}. ` +
        'Pass the tag id in place of the name.'
    );
  }

  const near = orgTags.filter((t) => normalizeTagName(t.name).includes(wanted)).slice(0, 10);
  const hint = near.length
    ? ` Tags that contain the text: ${near.map((t) => `"${t.name}"`).join(', ')}.`
    : ' No tag contains the text.';
  throw new Error(`No tag "${raw}" in the organization.${hint}`);
}

/**
 * Plan a tag change. cardTagIds are the tag ids on the card now.
 * Returns the tags to add, to remove, the unchanged ones (with the reason), and
 * the tag ids the card must have after the write.
 */
export function planTagChange({ cardTagIds, addTokens = [], removeTokens = [], orgTags }) {
  const current = new Set(cardTagIds || []);
  const add = [];
  const remove = [];
  const unchanged = [];
  const seen = new Set();

  const addResolved = addTokens.map((token) => resolveTag(token, orgTags));
  const removeResolved = removeTokens.map((token) => resolveTag(token, orgTags));

  for (const tag of addResolved) {
    if (removeResolved.some((r) => r.tagId === tag.tagId)) {
      throw new Error(`Tag "${tag.name}" is in both --tag and --untag.`);
    }
  }

  for (const tag of addResolved) {
    if (seen.has(tag.tagId)) continue;
    seen.add(tag.tagId);
    if (current.has(tag.tagId)) unchanged.push({ tagId: tag.tagId, name: tag.name, reason: 'already on the card' });
    else add.push({ tagId: tag.tagId, name: tag.name });
  }
  for (const tag of removeResolved) {
    if (seen.has(tag.tagId)) continue;
    seen.add(tag.tagId);
    if (current.has(tag.tagId)) remove.push({ tagId: tag.tagId, name: tag.name });
    else unchanged.push({ tagId: tag.tagId, name: tag.name, reason: 'not on the card' });
  }

  const expected = new Set(current);
  for (const tag of add) expected.add(tag.tagId);
  for (const tag of remove) expected.delete(tag.tagId);

  return { add, remove, unchanged, expectedTagIds: [...expected] };
}

/** The PUT /cards body part for a tag plan. Empty when nothing changes. */
export function tagRequestBody(plan) {
  const body = {};
  if (plan.add.length) body.addTagIds = plan.add.map((t) => t.tagId);
  if (plan.remove.length) body.removeTagIds = plan.remove.map((t) => t.tagId);
  return body;
}

/** Text lines for a tag plan: "Would ..." for a plan, past tense after the write. */
export function formatTagPlan(plan, { planned = true } = {}) {
  const lines = [];
  const names = (list) => list.map((t) => `"${t.name}"`).join(', ');
  if (plan.add.length) lines.push(`${planned ? 'Would add' : 'Added'} tags: ${names(plan.add)}.`);
  if (plan.remove.length) lines.push(`${planned ? 'Would remove' : 'Removed'} tags: ${names(plan.remove)}.`);
  for (const tag of plan.unchanged) lines.push(`Tag "${tag.name}" unchanged: ${tag.reason}.`);
  return lines;
}

/** The --json form of a tag plan. */
export function tagPlanJson(plan) {
  const strip = (list) => list.map((t) => ({ tagId: t.tagId, name: t.name }));
  return {
    added: strip(plan.add),
    removed: strip(plan.remove),
    unchanged: plan.unchanged.map((t) => ({ tagId: t.tagId, name: t.name, reason: t.reason })),
  };
}

/** Compare the tag ids on a card with the expected ids. Returns the differences. */
export function tagDifferences(actualTagIds, expectedTagIds) {
  const actual = new Set(actualTagIds || []);
  const expected = new Set(expectedTagIds || []);
  return {
    missing: [...expected].filter((id) => !actual.has(id)),
    extra: [...actual].filter((id) => !expected.has(id)),
  };
}
