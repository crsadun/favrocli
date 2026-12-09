// Pure helpers for the comment commands. They have no network or file access,
// so the tests can check the request body and the output directly.

/**
 * Build the POST /comments request body. A threadId makes the new comment a
 * threaded reply inside that thread; without it the comment starts a new thread.
 */
export function commentRequestBody(cardCommonId, comment, threadId) {
  const body = { cardCommonId, comment };
  if (threadId) body.threadId = threadId;
  return body;
}

/**
 * Find the thread to reply in, given the parent's commentId. Every Favro comment
 * carries the threadId of its thread, so a reply to any comment in a thread uses
 * that same threadId. Returns { threadId, parentId } or { error }.
 */
export function replyThreadId(comments, replyCommentId) {
  const parent = comments.find((c) => c.commentId === replyCommentId);
  if (!parent) return { error: 'not-found' };
  if (!parent.threadId) return { error: 'no-thread' };
  return { threadId: parent.threadId, parentId: parent.commentId };
}

/**
 * Order comments into threads. Favro gives every comment a threadId. The first
 * comment (by created time) in a thread is the root; the others are replies to
 * it. Returns a flat array of rows: threads ordered by the root's created time,
 * each root followed by its replies in created order. Each row has replyTo: the
 * root's commentId for a reply, or null for a root.
 */
export function threadRows(comments, nameById = new Map()) {
  const byThread = new Map();
  for (const c of comments) {
    const key = c.threadId || c.commentId;
    if (!byThread.has(key)) byThread.set(key, []);
    byThread.get(key).push(c);
  }
  for (const list of byThread.values()) {
    list.sort((a, b) => new Date(a.created || 0) - new Date(b.created || 0));
  }
  const threads = [...byThread.values()].sort(
    (a, b) => new Date(a[0].created || 0) - new Date(b[0].created || 0)
  );

  const rows = [];
  for (const list of threads) {
    const rootId = list[0].commentId;
    list.forEach((c, i) => {
      rows.push({
        commentId: c.commentId,
        threadId: c.threadId || null,
        replyTo: i === 0 ? null : rootId,
        author: nameById.get(c.userId) || c.userId,
        userId: c.userId,
        created: c.created || null,
        lastUpdated: c.lastUpdated || null,
        comment: c.comment || '',
        attachments: (c.attachments || []).length,
      });
    });
  }
  return rows;
}

/** Count the distinct threads among the rows. */
export function countThreads(rows) {
  return new Set(rows.map((r) => r.threadId || r.commentId)).size;
}

/** Format the thread rows as plain text lines. Replies are indented. */
export function formatThreadRows(rows) {
  const out = [];
  for (const row of rows) {
    const edited = row.lastUpdated ? ' (edited)' : '';
    const files = row.attachments ? ` [${row.attachments} attachment(s)]` : '';
    const indent = row.replyTo ? '    ' : '';
    const reply = row.replyTo ? ` (reply to ${row.replyTo})` : '';
    out.push(
      `${indent}[${row.commentId}] ${row.author} - ${row.created || '?'}${edited}${files}${reply}`
    );
    const text = (String(row.comment).trim() || '(empty)')
      .split(/\r?\n/)
      .map((line) => indent + line)
      .join('\n');
    out.push(text);
    out.push('');
  }
  return out;
}
