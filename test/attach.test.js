import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';

import {
  guessMimeType,
  formatSize,
  ensureWithinLimit,
  MAX_ATTACHMENT_BYTES,
} from '../src/attach.js';
import { FavroApi, FavroError } from '../src/api.js';

// --- pure helpers ----------------------------------------------------------

test('guessMimeType maps known extensions and defaults the rest', () => {
  assert.equal(guessMimeType('a.txt'), 'text/plain');
  assert.equal(guessMimeType('a.md'), 'text/markdown');
  assert.equal(guessMimeType('a.pdf'), 'application/pdf');
  assert.equal(guessMimeType('a.PNG'), 'image/png');
  assert.equal(guessMimeType('photo.jpg'), 'image/jpeg');
  assert.equal(guessMimeType('photo.jpeg'), 'image/jpeg');
  assert.equal(guessMimeType('d.json'), 'application/json');
  assert.equal(guessMimeType('d.csv'), 'text/csv');
  assert.equal(guessMimeType('archive.zip'), 'application/octet-stream');
  assert.equal(guessMimeType('noext'), 'application/octet-stream');
});

test('formatSize', () => {
  assert.equal(formatSize(512), '512 B');
  assert.equal(formatSize(2048), '2.0 KB');
  assert.equal(formatSize(5 * 1024 * 1024), '5.0 MB');
});

test('ensureWithinLimit allows the limit and refuses over it', () => {
  assert.doesNotThrow(() => ensureWithinLimit(MAX_ATTACHMENT_BYTES));
  assert.throws(() => ensureWithinLimit(MAX_ATTACHMENT_BYTES + 1), /over the .* Favro limit/);
});

// --- FavroApi.attachToCard with a stubbed fetch ----------------------------

test('attachToCard: POST path, query, headers and raw body', async () => {
  const calls = [];
  const original = global.fetch;
  global.fetch = async (url, opts) => {
    calls.push({ url: url.toString(), opts });
    return new Response(JSON.stringify({ name: 'f.txt', fileURL: 'https://s3/x' }), {
      status: 201,
      headers: { 'content-type': 'application/json' },
    });
  };
  try {
    const api = new FavroApi({ email: 'e@x', token: 't', organizationId: 'org', baseUrl: 'https://favro.test/api/v1' });
    const bytes = Buffer.from('hello bytes');
    const result = await api.attachToCard('CID1', { filename: 'f.txt', mimeType: 'text/plain', bytes });

    assert.equal(result.name, 'f.txt');
    assert.equal(calls.length, 1);
    const { url, opts } = calls[0];
    assert.equal(opts.method, 'POST');
    const u = new URL(url);
    assert.equal(u.pathname, '/api/v1/cards/CID1/attachment');
    assert.equal(u.searchParams.get('filename'), 'f.txt');
    assert.equal(u.searchParams.get('mimeType'), 'text/plain');
    assert.equal(opts.headers['Content-Type'], 'application/octet-stream');
    assert.equal(opts.headers.Accept, 'application/json');
    assert.equal(opts.headers.organizationId, 'org');
    assert.ok(String(opts.headers.Authorization).startsWith('Basic '));
    assert.equal(Buffer.from(opts.body).toString(), 'hello bytes');
  } finally {
    global.fetch = original;
  }
});

test('attachToCard: an HTTP 4xx becomes a FavroError', async () => {
  const original = global.fetch;
  global.fetch = async () =>
    new Response(JSON.stringify({ message: 'bad request' }), {
      status: 400,
      headers: { 'content-type': 'application/json' },
    });
  try {
    const api = new FavroApi({ email: 'e@x', token: 't', organizationId: 'org', baseUrl: 'https://favro.test/api/v1' });
    await assert.rejects(
      () => api.attachToCard('CID1', { filename: 'f.txt', mimeType: 'text/plain', bytes: Buffer.from('x') }),
      (error) => error instanceof FavroError && error.status === 400
    );
  } finally {
    global.fetch = original;
  }
});

// --- command flows: drive commandAttach in-process with a stubbed fetch -----
// The CLI self-runs on import unless FAVROCLI_NO_MAIN is set. Credentials come
// from env so loadCredentials needs no file. fetch is stubbed, so no network.

process.env.FAVROCLI_NO_MAIN = '1';
process.env.FAVRO_EMAIL = 'test@example.com';
process.env.FAVRO_TOKEN = 'secret-token';
process.env.FAVRO_ORGANIZATION_ID = 'org';
const CONFIG_DIR = await fs.mkdtemp(path.join(os.tmpdir(), 'favro-cfg-'));
process.env.FAVRO_CONFIG_DIR = CONFIG_DIR;
delete process.env.FAVRO_API_BASE_URL;

const TMP_DIR = await fs.mkdtemp(path.join(os.tmpdir(), 'favro-files-'));
const NOTES = path.join(TMP_DIR, 'notes.md');
await fs.writeFile(NOTES, '# hello');

after(async () => {
  await fs.rm(CONFIG_DIR, { recursive: true, force: true });
  await fs.rm(TMP_DIR, { recursive: true, force: true });
});

const { commandAttach } = await import('../src/cli.js');

const CARD = { cardId: 'CID1', cardCommonId: 'CC1', sequentialId: 1001, name: 'Test Card', widgetCommonId: 'W1' };

function jsonResponse(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });
}

function defaultRouter(url, opts) {
  const method = opts.method || 'GET';
  const p = url.pathname;
  if (method === 'GET' && p.endsWith('/cards')) {
    return jsonResponse({ entities: [CARD], pages: 1, page: 0, requestId: 'r1' });
  }
  if (method === 'POST' && /\/cards\/CID1\/attachment$/.test(p)) {
    return jsonResponse({ name: 'report.pdf', fileURL: 'https://s3.example/presigned' }, 201);
  }
  if (method === 'POST' && p.endsWith('/comments')) {
    return jsonResponse({ commentId: 'CM1', threadId: 'T1' });
  }
  return jsonResponse({ message: 'unexpected' }, 404);
}

// Stub global.fetch only (do NOT touch process.stdout: overriding it collides
// with the test reporter's own writes). Assert behavior via the captured fetch
// calls and the exit code. commandAttach's own prints go to the terminal.
async function drive(router, fn) {
  const calls = [];
  const originalFetch = global.fetch;
  global.fetch = async (url, opts = {}) => {
    const u = new URL(String(url));
    calls.push({ url: u, method: opts.method || 'GET', opts });
    return router(u, opts);
  };
  try {
    await fn();
  } finally {
    global.fetch = originalFetch;
  }
  return { calls };
}

test('attach: dry run resolves but does not upload (exit 2)', async () => {
  const savedExit = process.exitCode;
  let exitDuringRun;
  const { calls } = await drive(defaultRouter, async () => {
    await commandAttach(['ABC-1001'], { file: NOTES });
    exitDuringRun = process.exitCode;
  });
  process.exitCode = savedExit; // do not let the plan's exit 2 leak to the suite
  assert.equal(exitDuringRun, 2);
  assert.equal(calls.filter((c) => /attachment$/.test(c.url.pathname)).length, 0);
});

test('attach: uploads the raw bytes with filename and guessed MIME type', async () => {
  const { calls } = await drive(defaultRouter, () =>
    commandAttach(['ABC-1001'], { file: NOTES, yes: true, json: true })
  );
  const upload = calls.find((c) => c.method === 'POST' && /attachment$/.test(c.url.pathname));
  assert.ok(upload, 'the upload request was made');
  assert.equal(upload.url.searchParams.get('filename'), 'notes.md');
  assert.equal(upload.url.searchParams.get('mimeType'), 'text/markdown');
  assert.equal(upload.opts.headers['Content-Type'], 'application/octet-stream');
  assert.equal(Buffer.from(upload.opts.body).toString(), '# hello');
});

test('attach --comment posts a comment after the upload', async () => {
  const { calls } = await drive(defaultRouter, () =>
    commandAttach(['ABC-1001'], { file: NOTES, comment: 'Added it', yes: true, json: true })
  );
  const upload = calls.find((c) => c.method === 'POST' && /attachment$/.test(c.url.pathname));
  assert.ok(upload, 'the upload happened before the comment');
  const comment = calls.find((c) => c.method === 'POST' && c.url.pathname.endsWith('/comments'));
  assert.ok(comment, 'the comment request was made');
  assert.equal(JSON.parse(comment.opts.body).comment, 'Added it');
});

test('attach: an unknown card (403 on resolve) fails before any upload', async () => {
  const router = (url, opts) =>
    (opts.method || 'GET') === 'GET' && url.pathname.endsWith('/cards')
      ? jsonResponse({ message: 'no access' }, 403)
      : defaultRouter(url, opts);
  await assert.rejects(
    drive(router, () => commandAttach(['ABC-9999'], { file: NOTES, yes: true })),
    /Card not found/
  );
});

test('attach: a missing file fails before any request', async () => {
  const missing = path.join(TMP_DIR, 'nope.txt');
  await assert.rejects(
    drive(defaultRouter, () => commandAttach(['ABC-1001'], { file: missing, yes: true })),
    /File not found/
  );
});
