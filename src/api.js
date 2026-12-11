import { commentRequestBody } from './comments.js';

// The default Favro API location. The config file or an option can override it.
export const DEFAULT_BASE_URL = 'https://favro.com/api/v1';

// The default Favro web location. The tool builds card deep links from it.
export const DEFAULT_WEB_URL = 'https://favro.com';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class FavroError extends Error {
  constructor(message, { status, body, url } = {}) {
    super(message);
    this.name = 'FavroError';
    this.status = status;
    this.body = body;
    this.url = url;
  }
}

/**
 * HTTP client for the Favro API v1.
 * It adds Basic authentication, the organizationId header, pagination and
 * rate limit back off. It never logs the token.
 */
export class FavroApi {
  constructor({ email, token, organizationId, baseUrl, webUrl, verbose = false, maxRetries = 5 }) {
    this.email = email;
    this.token = token;
    this.organizationId = organizationId;
    this.baseUrl = (baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.webUrl = (webUrl || DEFAULT_WEB_URL).replace(/\/+$/, '');
    this.verbose = verbose;
    this.maxRetries = maxRetries;
    // The API pins a paginated request to one backend node.
    this.backendIdentifier = null;
    this.lastRateLimit = null;
  }

  get authorizationHeader() {
    return 'Basic ' + Buffer.from(`${this.email}:${this.token}`, 'utf8').toString('base64');
  }

  log(message) {
    if (this.verbose) process.stderr.write(`[favro] ${message}\n`);
  }

  readRateLimit(headers) {
    // The Favro documentation spells the header "X-RateLimit-Limt".
    const limit = headers.get('x-ratelimit-limt') ?? headers.get('x-ratelimit-limit');
    const remaining = headers.get('x-ratelimit-remaining');
    const reset = headers.get('x-ratelimit-reset');
    const delay = headers.get('x-ratelimit-delay');
    if (limit == null && remaining == null) return;
    this.lastRateLimit = { limit, remaining, reset, delay };
    this.log(`rate limit: ${remaining ?? '?'} of ${limit ?? '?'} left, resets ${reset ?? '?'}`);
    if (remaining != null && Number(remaining) <= 10) {
      process.stderr.write(
        `Warning: only ${remaining} Favro API calls left in this window. Reset: ${reset ?? 'unknown'}.\n`
      );
    }
  }

  retryDelayMs(response, attempt) {
    // Trust the server first. Fall back to exponential back off.
    const fromApi = response.headers.get('x-ratelimit-delay');
    const retryAfter = response.headers.get('retry-after');
    const seconds = Number(fromApi ?? retryAfter);
    if (Number.isFinite(seconds) && seconds > 0) return Math.min(seconds * 1000, 300_000);
    return Math.min(1000 * 2 ** attempt, 60_000);
  }

  async request(pathname, { query = {}, method = 'GET', headers = {}, body, rawBody } = {}) {
    const url = new URL(this.baseUrl + pathname);
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
    }

    const requestHeaders = {
      Authorization: this.authorizationHeader,
      Accept: 'application/json',
      'User-Agent': 'favroclient/1.0',
      ...headers,
    };
    if (this.organizationId) requestHeaders.organizationId = this.organizationId;
    if (this.backendIdentifier) requestHeaders['X-Favro-Backend-Identifier'] = this.backendIdentifier;
    // A raw body (for a file upload) is sent as-is; a JSON body is stringified.
    if (rawBody !== undefined) {
      if (!requestHeaders['Content-Type']) requestHeaders['Content-Type'] = 'application/octet-stream';
    } else if (body !== undefined) {
      requestHeaders['Content-Type'] = 'application/json';
    }
    const fetchBody = rawBody !== undefined ? rawBody : body === undefined ? undefined : JSON.stringify(body);

    for (let attempt = 0; ; attempt++) {
      this.log(`${method} ${url.pathname}${url.search}`);
      const response = await fetch(url, {
        method,
        headers: requestHeaders,
        body: fetchBody,
      });

      this.readRateLimit(response.headers);
      const identifier = response.headers.get('x-favro-backend-identifier');
      if (identifier) this.backendIdentifier = identifier;

      if (response.status === 429 || (response.status >= 500 && response.status < 600)) {
        if (attempt >= this.maxRetries) {
          throw new FavroError(
            `Favro API gave HTTP ${response.status} after ${attempt + 1} attempts.`,
            { status: response.status, url: url.toString() }
          );
        }
        const waitMs = this.retryDelayMs(response, attempt);
        process.stderr.write(`HTTP ${response.status}. Waiting ${Math.round(waitMs / 1000)} s, then retrying.\n`);
        await sleep(waitMs);
        continue;
      }

      const text = await response.text();
      let payload = null;
      if (text) {
        try {
          payload = JSON.parse(text);
        } catch {
          payload = text;
        }
      }

      if (!response.ok) {
        const detail = typeof payload === 'string' ? payload.slice(0, 200) : payload?.message;
        throw new FavroError(
          `Favro API gave HTTP ${response.status} for ${url.pathname}: ${detail ?? 'no message'}`,
          { status: response.status, body: payload, url: url.toString() }
        );
      }

      return payload;
    }
  }

  /** Read every page of a paginated endpoint and return one flat array. */
  async listAll(pathname, query = {}) {
    const entities = [];
    let page = 0;
    let pages = 1;
    let requestId = null;

    do {
      const pageQuery = { ...query };
      if (requestId) {
        pageQuery.requestId = requestId;
        pageQuery.page = page;
      }
      const payload = await this.request(pathname, { query: pageQuery });

      if (Array.isArray(payload)) return payload;
      if (!payload || !Array.isArray(payload.entities)) {
        return payload ? [payload] : [];
      }

      entities.push(...payload.entities);
      pages = Number(payload.pages ?? 1);
      requestId = payload.requestId ?? null;
      page = Number(payload.page ?? page) + 1;
    } while (page < pages && requestId);

    return entities;
  }

  organizations() {
    // This route is user level. It must not carry an organizationId header.
    const saved = this.organizationId;
    this.organizationId = null;
    return this.listAll('/organizations').finally(() => {
      this.organizationId = saved;
    });
  }

  users() {
    return this.listAll('/users');
  }

  customFields() {
    return this.listAll('/customfields');
  }

  tags() {
    return this.listAll('/tags');
  }

  comments(cardCommonId) {
    return this.listAll('/comments', { cardCommonId });
  }

  /**
   * Upload a file as an attachment on a card. `bytes` is a Buffer of the raw
   * file content. Returns the Attachment object { name, fileURL, thumbnailURL? }.
   */
  attachToCard(cardId, { filename, mimeType, bytes }) {
    return this.request('/cards/' + encodeURIComponent(cardId) + '/attachment', {
      method: 'POST',
      query: { filename, mimeType },
      rawBody: bytes,
    });
  }

  /** Create one comment on a card. Pass threadId to reply in an existing thread. */
  createComment(cardCommonId, comment, threadId) {
    return this.request('/comments', {
      method: 'POST',
      body: commentRequestBody(cardCommonId, comment, threadId),
    });
  }

  /** Create a card. `body` must include name; widgetCommonId places it on a board. */
  createCard(body) {
    return this.request('/cards', { method: 'POST', body });
  }

  /** Update a card by its cardId. */
  updateCard(cardId, body) {
    return this.request('/cards/' + encodeURIComponent(cardId), { method: 'PUT', body });
  }

  /**
   * Delete a card by its cardId. With no query this removes the addressed
   * placement; a card that is on one board only is then gone entirely. The
   * deleted card goes to the Favro Recycle Bin (restorable for 60 days in the
   * web UI). The `everywhere=true` form is not used: it returns 403 for a
   * personal token here.
   */
  deleteCard(cardId) {
    return this.request('/cards/' + encodeURIComponent(cardId), { method: 'DELETE' });
  }

  columns(widgetCommonId) {
    return this.listAll('/columns', { widgetCommonId });
  }

  /**
   * Find a card by its sequential id.
   * The API expects the number. The tool also accepts the "ABC-1001" form and
   * falls back to the raw text if the number returns nothing.
   */
  async cardsBySequentialId(sequentialId) {
    const candidates = [];
    const match = String(sequentialId).trim().match(/^([A-Za-z]+-)?(\d+)$/);
    if (match) candidates.push(match[2]);
    const raw = String(sequentialId).trim();
    if (!candidates.includes(raw)) candidates.push(raw);

    for (const candidate of candidates) {
      const cards = await this.listAll('/cards', {
        cardSequentialId: candidate,
        descriptionFormat: 'markdown',
      });
      if (cards.length > 0) return cards;
      this.log(`no card found for cardSequentialId=${candidate}`);
    }
    return [];
  }

  async widget(widgetCommonId) {
    try {
      return await this.request(`/widgets/${encodeURIComponent(widgetCommonId)}`);
    } catch {
      return null;
    }
  }

  async column(columnId) {
    try {
      return await this.request(`/columns/${encodeURIComponent(columnId)}`);
    } catch {
      return null;
    }
  }
}
