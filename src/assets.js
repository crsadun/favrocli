import { promises as fs } from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';

const EXTENSION_BY_TYPE = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/svg+xml': '.svg',
  'image/bmp': '.bmp',
  'image/tiff': '.tif',
  'application/pdf': '.pdf',
  'text/plain': '.txt',
  'application/zip': '.zip',
};

/** Make a file name that Windows and Linux both accept. */
export function safeFileName(name, fallback = 'file') {
  const cleaned = String(name || '')
    .replace(/[<>:"/\|?*\u0000-\u001f]/g, '-')
    .replace(/\s+/g, '_')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 80);
  return cleaned || fallback;
}

function nameFromUrl(url) {
  try {
    const parsed = new URL(url);
    const base = decodeURIComponent(parsed.pathname.split('/').filter(Boolean).pop() || '');
    return safeFileName(base, 'asset');
  } catch {
    return 'asset';
  }
}

// Set FAVRO_ASSET_HOSTS to a comma separated list to download files from more
// hosts, for example an internal wiki that a card links to.
const EXTRA_HOSTS = (process.env.FAVRO_ASSET_HOSTS || '')
  .split(',')
  .map((host) => host.trim().toLowerCase())
  .filter(Boolean);

/** True if the URL points at a Favro upload, its S3 storage or an allowed host. */
export function isFavroUpload(url) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (host.includes('favro') || host.includes('amazonaws') || host.includes('s3')) return true;
    return EXTRA_HOSTS.some((allowed) => host === allowed || host.endsWith('.' + allowed));
  } catch {
    return false;
  }
}

/**
 * Collect every asset URL that a Markdown or HTML fragment refers to.
 * It always takes images. It takes ordinary links only for Favro uploads.
 */
export function findAssetUrls(text) {
  if (!text) return [];
  const found = new Set();

  const push = (url) => {
    if (!url) return;
    const trimmed = url.trim().replace(/^<|>$/g, '');
    if (/^https?:\/\//i.test(trimmed)) found.add(trimmed);
  };

  for (const match of text.matchAll(/!\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) push(match[1]);
  for (const match of text.matchAll(/<img[^>]+src\s*=\s*["']([^"']+)["']/gi)) push(match[1]);
  for (const match of text.matchAll(/(?<!!)\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    if (isFavroUpload(match[1])) push(match[1]);
  }
  for (const match of text.matchAll(/<a[^>]+href\s*=\s*["']([^"']+)["']/gi)) {
    if (isFavroUpload(match[1])) push(match[1]);
  }

  return [...found];
}

/**
 * Downloads files once per URL and keeps the map from URL to local path.
 * Favro serves attachments as presigned S3 links, so the download must not
 * send the Authorization header. Favro hosted files get a second try with it.
 */
export class AssetStore {
  constructor({ directory, relativePrefix = 'assets', api = null, verbose = false }) {
    this.directory = directory;
    this.relativePrefix = relativePrefix;
    this.api = api;
    this.verbose = verbose;
    this.byUrl = new Map();
    this.usedNames = new Set();
    this.failures = [];
  }

  log(message) {
    if (this.verbose) process.stderr.write(`[assets] ${message}\n`);
  }

  reserveName(base, extension) {
    let candidate = base.toLowerCase().endsWith(extension.toLowerCase())
      ? base
      : base + extension;
    let counter = 2;
    while (this.usedNames.has(candidate.toLowerCase())) {
      const stem = candidate.slice(0, candidate.length - extension.length);
      candidate = `${stem}-${counter}${extension}`;
      counter += 1;
    }
    this.usedNames.add(candidate.toLowerCase());
    return candidate;
  }

  async download(url, preferredName) {
    if (this.byUrl.has(url)) return this.byUrl.get(url);

    let response;
    try {
      response = await fetch(url, { redirect: 'follow' });
      if ((response.status === 401 || response.status === 403) && this.api && /favro\.com/i.test(url)) {
        this.log(`retrying ${url} with authentication`);
        response = await fetch(url, {
          redirect: 'follow',
          headers: { Authorization: this.api.authorizationHeader },
        });
      }
    } catch (error) {
      this.failures.push({ url, reason: error.message });
      return null;
    }

    if (!response.ok) {
      const reason = `HTTP ${response.status}`;
      this.failures.push({ url, reason });
      process.stderr.write(`Warning: could not download ${url} (${reason}).\n`);
      return null;
    }

    const contentType = (response.headers.get('content-type') || '').split(';')[0].trim();
    const fromUrl = nameFromUrl(url);
    let base = safeFileName(preferredName || fromUrl, 'asset');
    let extension = path.extname(base);
    if (!extension) extension = EXTENSION_BY_TYPE[contentType] || path.extname(fromUrl) || '.bin';

    // A short hash of the URL keeps two different files with the same name apart.
    const hash = crypto.createHash('sha1').update(url).digest('hex').slice(0, 8);
    const stem = base.slice(0, base.length - path.extname(base).length) || 'asset';
    const fileName = this.reserveName(`${stem}-${hash}`, extension);

    await fs.mkdir(this.directory, { recursive: true });
    const absolutePath = path.join(this.directory, fileName);
    const buffer = Buffer.from(await response.arrayBuffer());
    await fs.writeFile(absolutePath, buffer);
    this.log(`saved ${fileName} (${buffer.length} bytes)`);

    const record = {
      url,
      fileName,
      absolutePath,
      relativePath: `${this.relativePrefix}/${fileName}`,
      bytes: buffer.length,
      contentType,
    };
    this.byUrl.set(url, record);
    return record;
  }

  /** Download every asset in the text and point the links at the local copies. */
  async localiseText(text) {
    if (!text) return text;
    let result = text;
    for (const url of findAssetUrls(text)) {
      const record = await this.download(url);
      if (!record) continue;
      result = result.split(url).join(record.relativePath);
    }
    return result;
  }
}
