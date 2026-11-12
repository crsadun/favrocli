import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeTagName,
  resolveTag,
  planTagChange,
  tagRequestBody,
  formatTagPlan,
  tagPlanJson,
  tagDifferences,
} from '../src/tags.js';

const ORG_TAGS = [
  { tagId: 'bug', name: '🐛 Bug' },
  { tagId: 'prod', name: '⚠️ Prod issue' },
  { tagId: 'debt', name: 'Tech debt' },
  { tagId: 'legacy', name: 'Legacy cleanup' },
  { tagId: 'epic1', name: 'Epic' },
  { tagId: 'epic2', name: 'epic' },
  { tagId: 'dup1', name: 'Double' },
  { tagId: 'dup2', name: 'double ' },
];

test('normalizeTagName ignores case, spaces and U+FE0F', () => {
  assert.equal(normalizeTagName('  ⚠️ Prod Issue '), normalizeTagName('⚠ prod issue'));
});

test('resolveTag matches case-insensitive, with emoji', () => {
  assert.equal(resolveTag('🐛 bug', ORG_TAGS).tagId, 'bug');
  assert.equal(resolveTag('⚠️ Prod issue', ORG_TAGS).tagId, 'prod');
  assert.equal(resolveTag('⚠ prod issue', ORG_TAGS).tagId, 'prod');
  assert.equal(resolveTag('TECH DEBT', ORG_TAGS).tagId, 'debt');
});

test('resolveTag accepts a tag id', () => {
  assert.equal(resolveTag('legacy', ORG_TAGS).name, 'Legacy cleanup');
});

test('resolveTag picks the exact name among case variants', () => {
  assert.equal(resolveTag('Epic', ORG_TAGS).tagId, 'epic1');
  assert.equal(resolveTag('epic', ORG_TAGS).tagId, 'epic2');
});

test('resolveTag refuses an ambiguous name with the candidates', () => {
  assert.throws(() => resolveTag('DOUBLE', ORG_TAGS), /Several tags match "DOUBLE".*id=dup1.*id=dup2/);
});

test('resolveTag refuses an unknown name with near names', () => {
  assert.throws(() => resolveTag('Bu', ORG_TAGS), /No tag "Bu".*"🐛 Bug"/);
  assert.throws(() => resolveTag('zzz', ORG_TAGS), /No tag "zzz".*No tag contains/);
  assert.throws(() => resolveTag('  ', ORG_TAGS), /empty/);
});

test('planTagChange: a tag already on the card is unchanged', () => {
  const plan = planTagChange({ cardTagIds: ['bug', 'prod'], addTokens: ['🐛 Bug'], orgTags: ORG_TAGS });
  assert.deepEqual(plan.add, []);
  assert.deepEqual(plan.remove, []);
  assert.deepEqual(plan.unchanged, [{ tagId: 'bug', name: '🐛 Bug', reason: 'already on the card' }]);
  assert.deepEqual(tagRequestBody(plan), {});
  assert.deepEqual(formatTagPlan(plan), ['Tag "🐛 Bug" unchanged: already on the card.']);
});

test('planTagChange: add and remove', () => {
  const plan = planTagChange({
    cardTagIds: ['bug', 'debt'],
    addTokens: ['legacy cleanup', 'Legacy cleanup'],
    removeTokens: ['Tech debt', '⚠️ Prod issue'],
    orgTags: ORG_TAGS,
  });
  assert.deepEqual(plan.add, [{ tagId: 'legacy', name: 'Legacy cleanup' }]);
  assert.deepEqual(plan.remove, [{ tagId: 'debt', name: 'Tech debt' }]);
  assert.deepEqual(plan.unchanged, [{ tagId: 'prod', name: '⚠️ Prod issue', reason: 'not on the card' }]);
  assert.deepEqual(new Set(plan.expectedTagIds), new Set(['bug', 'legacy']));
  assert.deepEqual(tagRequestBody(plan), { addTagIds: ['legacy'], removeTagIds: ['debt'] });
  assert.deepEqual(formatTagPlan(plan), [
    'Would add tags: "Legacy cleanup".',
    'Would remove tags: "Tech debt".',
    'Tag "⚠️ Prod issue" unchanged: not on the card.',
  ]);
  assert.deepEqual(formatTagPlan(plan, { planned: false }).slice(0, 2), [
    'Added tags: "Legacy cleanup".',
    'Removed tags: "Tech debt".',
  ]);
  assert.deepEqual(tagPlanJson(plan), {
    added: [{ tagId: 'legacy', name: 'Legacy cleanup' }],
    removed: [{ tagId: 'debt', name: 'Tech debt' }],
    unchanged: [{ tagId: 'prod', name: '⚠️ Prod issue', reason: 'not on the card' }],
  });
});

test('planTagChange refuses one tag in both --tag and --untag', () => {
  assert.throws(
    () => planTagChange({ cardTagIds: [], addTokens: ['🐛 Bug'], removeTokens: ['🐛 bug'], orgTags: ORG_TAGS }),
    /both --tag and --untag/
  );
});

test('planTagChange: one unknown name fails the whole plan', () => {
  assert.throws(
    () => planTagChange({ cardTagIds: [], addTokens: ['🐛 Bug', 'nope'], orgTags: ORG_TAGS }),
    /No tag "nope"/
  );
});

test('tagDifferences', () => {
  assert.deepEqual(tagDifferences(['a', 'b'], ['a', 'b']), { missing: [], extra: [] });
  assert.deepEqual(tagDifferences(['a', 'c'], ['a', 'b']), { missing: ['b'], extra: ['c'] });
});
