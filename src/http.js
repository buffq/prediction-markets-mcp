/**
 * Pure-HTTP JSON client with strict official API host allowlist, exponential backoff,
 * AbortSignal timeout, and bounded concurrency helpers.
 *
 * Zero external runtime dependencies; works with native Node >= 20 `fetch` or any
 * injected `fetchImpl` (for offline unit tests or Apify proxy tunneling).
 */

export const ALLOWED_API_HOSTS = Object.freeze([
  'gamma-api.polymarket.com',
  'clob.polymarket.com',
  'api.elections.kalshi.com'
]);

export const DEFAULT_USER_AGENT =
  'ClearBid-PredictionMarkets/1.0.0 (+https://github.com/buffq/prediction-markets-mcp)';

export class HttpError extends Error {
  constructor(message, { status = 0, url = '', bodySnippet = '' } = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.url = url;
    this.bodySnippet = bodySnippet;
  }
}

/**
 * Enforce that outbound URLs strictly target official Polymarket or Kalshi JSON APIs.
 *
 * @param {string} rawUrl
 * @param {readonly string[]} [allowedHosts]
 * @returns {URL}
 */
export function assertAllowedApiUrl(rawUrl, allowedHosts = ALLOWED_API_HOSTS) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl));
  } catch {
    throw new HttpError(`Invalid API URL: ${rawUrl}`, { url: String(rawUrl) });
  }
  if (parsed.protocol !== 'https:') {
    throw new HttpError(`Refusing non-HTTPS API request: ${parsed.protocol}`, { url: parsed.toString() });
  }
  const host = parsed.hostname.toLowerCase();
  if (!allowedHosts.includes(host)) {
    throw new HttpError(`Disallowed API host "${host}" (allowed: ${allowedHosts.join(', ')})`, {
      url: parsed.toString()
    });
  }
  return parsed;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableStatus(status) {
  return status === 408 || status === 429 || (status >= 500 && status <= 599);
}

/**
 * Execute an async mapper over `items` with strictly bounded concurrency.
 * Preserves input ordering in the returned array.
 *
 * @template T, R
 * @param {T[]} items
 * @param {number} concurrency
 * @param {(item: T, index: number) => Promise<R>} worker
 * @returns {Promise<R[]>}
 */
export async function mapWithConcurrency(items, concurrency, worker) {
  if (!Array.isArray(items) || items.length === 0) return [];
  const limit = Math.max(1, Math.min(items.length, Math.floor(Number(concurrency) || 1)));
  const results = new Array(items.length);
  let cursor = 0;

  async function runWorker() {
    while (true) {
      const idx = cursor;
      cursor += 1;
      if (idx >= items.length) break;
      results[idx] = await worker(items[idx], idx);
    }
  }

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
  return results;
}

export class PredictionHttpClient {
  /**
   * @param {object} [options]
   * @param {typeof globalThis.fetch} [options.fetchImpl]
   * @param {number} [options.timeoutMs]
   * @param {number} [options.maxRetries]
   * @param {number} [options.baseDelayMs]
   * @param {number} [options.requestDelayMs]
   * @param {string} [options.userAgent]
   * @param {readonly string[]} [options.allowedHosts]
   */
  constructor(options = {}) {
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.timeoutMs = Math.max(500, Number(options.timeoutMs ?? 12_000));
    this.maxRetries = Math.max(0, Math.min(5, Number(options.maxRetries ?? 2)));
    this.baseDelayMs = Math.max(50, Number(options.baseDelayMs ?? 300));
    this.requestDelayMs = Math.max(0, Number(options.requestDelayMs ?? 0));
    this.userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
    this.allowedHosts = options.allowedHosts ?? ALLOWED_API_HOSTS;
    this.stats = {
      requests: 0,
      retries: 0,
      errors: 0
    };
  }

  /**
   * Perform a GET request expecting JSON.
   *
   * @param {string} url
   * @param {{ allowNotFound?: boolean, headers?: Record<string, string> }} [options]
   * @returns {Promise<any>}
   */
  async getJson(url, { allowNotFound = false, headers = {} } = {}) {
    const validatedUrl = assertAllowedApiUrl(url, this.allowedHosts).toString();
    let lastError = null;

    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      if (attempt > 0) {
        this.stats.retries += 1;
        const backoff = this.baseDelayMs * 2 ** (attempt - 1);
        const jitter = Math.floor(Math.random() * 120);
        await sleep(backoff + jitter);
      } else if (this.requestDelayMs > 0) {
        await sleep(this.requestDelayMs);
      }

      this.stats.requests += 1;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);

      try {
        const res = await this.fetchImpl(validatedUrl, {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            'User-Agent': this.userAgent,
            ...headers
          },
          signal: controller.signal
        });

        clearTimeout(timer);

        if (res.status === 404 && allowNotFound) {
          return null;
        }

        if (!res.ok) {
          let snippet = '';
          try {
            snippet = (await res.text()).slice(0, 240);
          } catch {
            // ignore body read error
          }
          const err = new HttpError(`HTTP ${res.status} from ${validatedUrl}`, {
            status: res.status,
            url: validatedUrl,
            bodySnippet: snippet
          });
          if (isRetryableStatus(res.status) && attempt < this.maxRetries) {
            lastError = err;
            continue;
          }
          this.stats.errors += 1;
          throw err;
        }

        const text = await res.text();
        if (!text || !text.trim()) return null;
        try {
          return JSON.parse(text);
        } catch (parseErr) {
          this.stats.errors += 1;
          throw new HttpError(`Invalid JSON from ${validatedUrl}: ${parseErr.message}`, {
            status: res.status,
            url: validatedUrl,
            bodySnippet: text.slice(0, 200)
          });
        }
      } catch (err) {
        clearTimeout(timer);
        if (err instanceof HttpError && err.status > 0 && !isRetryableStatus(err.status)) {
          throw err;
        }
        lastError =
          err?.name === 'AbortError'
            ? new HttpError(`Request timed out after ${this.timeoutMs}ms: ${validatedUrl}`, {
                status: 408,
                url: validatedUrl
              })
            : err;
        if (attempt >= this.maxRetries) {
          this.stats.errors += 1;
          throw lastError;
        }
      }
    }

    this.stats.errors += 1;
    throw lastError || new HttpError(`Request failed: ${validatedUrl}`, { url: validatedUrl });
  }
}

export function createHttpClient(options = {}) {
  return new PredictionHttpClient(options);
}
