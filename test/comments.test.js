import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  commentRequestBody,
  replyThreadId,
  threadRows,
  countThreads,
  formatThreadRows,
} from '../src/comments.js';

test('commentRequestBody: a top-level comment has no threadId', () => {
  assert.deepEqual(commentRequestBody('CARD1', 'hello'), { cardCommonId: 'CARD1', comment: 'hello' });
});

test('commentRequestBody: a reply carries the threadId', () => {
  assert.deepEqual(commentRequestBody('CARD1', 'hi', 'THREAD1'), {
    cardCommonId: 'CARD1',
    comment: 'hi',
    threadId: 'THREAD1',
  });
});

test('commentRequestBody: an empty threadId stays a top-level comment', () => {
  assert.deepEqual(commentRequestBody('CARD1', 'hi', ''), { cardCommonId: 'CARD1', comment: 'hi' });
  assert.deepEqual(commentRequestBody('CARD1', 'hi', null), { cardCommonId: 'CARD1', comment: 'hi' });
});

// A thread: root A and reply B share threadId T1. C is its own thread T2.
const COMMENTS = [
  { commentId: 'C', threadId: 'T2', userId: 'u1', comment: 'third', created: '2026-12-09T10:02:00Z' },
  { commentId: 'B', threadId: 'T1', userId: 'u2', comment: 'reply to A', created: '2026-12-09T10:01:00Z' },
  { commentId: 'A', threadId: 'T1', userId: 'u1', comment: 'first', created: '2026-12-09T10:00:00Z' },
];
const NAMES = new Map([
  ['u1', 'Alice'],
  ['u2', 'Bob'],
]);

test('replyThreadId: finds the parent thread, including from a reply', () => {
  assert.deepEqual(replyThreadId(COMMENTS, 'A'), { threadId: 'T1', parentId: 'A' });
  // Replying to B (itself a reply) still lands in thread T1.
  assert.deepEqual(replyThreadId(COMMENTS, 'B'), { threadId: 'T1', parentId: 'B' });
});

test('replyThreadId: unknown id and missing threadId', () => {
  assert.deepEqual(replyThreadId(COMMENTS, 'ZZ'), { error: 'not-found' });
  assert.deepEqual(replyThreadId([{ commentId: 'X' }], 'X'), { error: 'no-thread' });
});

test('threadRows: groups by thread, root before reply, threads by root date', () => {
  const rows = threadRows(COMMENTS, NAMES);
  assert.deepEqual(
    rows.map((r) => [r.commentId, r.threadId, r.replyTo, r.author]),
    [
      ['A', 'T1', null, 'Alice'],
      ['B', 'T1', 'A', 'Bob'],
      ['C', 'T2', null, 'Alice'],
    ]
  );
});

test('threadRows: falls back to userId when the name is unknown, counts attachments', () => {
  const rows = threadRows(
    [{ commentId: 'A', threadId: 'T1', userId: 'u9', comment: 'x', attachments: [{}, {}] }],
    NAMES
  );
  assert.equal(rows[0].author, 'u9');
  assert.equal(rows[0].attachments, 2);
});

test('countThreads', () => {
  assert.equal(countThreads(threadRows(COMMENTS, NAMES)), 2);
});

test('formatThreadRows: indents a reply and marks the parent', () => {
  const lines = formatThreadRows(threadRows(COMMENTS, NAMES));
  const text = lines.join('\n');
  assert.match(text, /\[A\] Alice - 2026-12-09T10:00:00Z\nfirst/);
  // The reply line is indented and names the root comment.
  assert.match(text, /^ {4}\[B\] Bob - .*\(reply to A\)$/m);
  assert.match(text, /^ {4}reply to A$/m);
  // C is a new thread, not indented.
  assert.match(text, /^\[C\] Alice - .*\nthird/m);
});

test('formatThreadRows: edited and attachment markers', () => {
  const lines = formatThreadRows([
    {
      commentId: 'A',
      threadId: 'T1',
      replyTo: null,
      author: 'Alice',
      created: '2026-12-09T10:00:00Z',
      lastUpdated: '2026-12-09T11:00:00Z',
      comment: 'x',
      attachments: 1,
    },
  ]);
  assert.match(lines[0], /\(edited\)/);
  assert.match(lines[0], /\[1 attachment\(s\)\]/);
});
