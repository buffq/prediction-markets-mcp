/**
 * Pure-HTTP Kalshi Public Trade API v2 Adapter (Zero API Key, Zero Browser).
 *
 * Endpoints (`https://api.elections.kalshi.com/trade-api/v2`):
 *  - `GET /events?limit={n}&status=open&with_nested_markets=true`
 *  - `GET /markets?limit={n}&status=open&mve_filter=exclude`
 *  - `GET /markets/{ticker}`
 *  - `GET /markets/{ticker}/orderbook?depth={d}`
 *  - `GET /markets/trades?ticker={ticker}&limit={n}`
 *
 * CRITICAL 2026 SCHEMA NOTES:
 *  - Kalshi v2 uses fixed-point dollar strings (`_dollars`) and fixed-point contract
 *    quantity strings (`_fp`). Legacy cent integers (`yes_bid` / `100`) are supported
 *    only as graceful fallbacks.
 *  - Passes `mve_filter=exclude` by default on `/markets` so noisy multi-leg sports
 *    parlays (`KXMVE...`) are excluded unless `includeParlays: true` is requested.
 */

import { normalizeKalshiOrderbook, round2, round4 } from './orderbook.js';
import { normalizeCategory } from './polymarket.js';

export const KALSHI_API_BASE = 'https://api.elections.kalshi.com/trade-api/v2';

function toFiniteNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = typeof value === 'number' ? value : Number(String(value).trim());
  return Number.isFinite(num) ? num : null;
}

/**
 * Parse a Kalshi v2 `_dollars` fixed-point string (e.g. `"0.1200"` -> `0.12`),
 * falling back gracefully to legacy cent integers (`12` -> `0.12`) if present.
 *
 * @param {unknown} dollarsVal
 * @param {unknown} [legacyCentsVal]
 * @returns {number|null}
 */
export function parseKalshiDollars(dollarsVal, legacyCentsVal = undefined) {
  const d = toFiniteNumber(dollarsVal);
  if (d !== null) {
    if (d < 0 || d > 1) return null;
    return round4(d);
  }
  const c = toFiniteNumber(legacyCentsVal);
  if (c !== null) {
    const converted = c > 1 ? c / 100 : c;
    if (converted >= 0 && converted <= 1) return round4(converted);
  }
  return null;
}

/**
 * Parse a Kalshi v2 `_fp` fixed-point quantity string (e.g. `"39910.82"` -> `39910.82`),
 * falling back to a legacy numeric field if present.
 *
 * @param {unknown} fpVal
 * @param {unknown} [legacyVal]
 * @returns {number|null}
 */
export function parseKalshiFp(fpVal, legacyVal = undefined) {
  const n = toFiniteNumber(fpVal);
  if (n !== null && n >= 0) return round2(n);
  const legacy = toFiniteNumber(legacyVal);
  if (legacy !== null && legacy >= 0) return round2(legacy);
  return null;
}

/**
 * Detect whether a Kalshi market is a multi-leg multivariate sports parlay (`KXMVE...`).
 *
 * @param {object} rawMarket
 * @returns {boolean}
 */
export function isKalshiParlay(rawMarket) {
  if (!rawMarket || typeof rawMarket !== 'object') return false;
  const ticker = String(rawMarket.ticker || '').toUpperCase();
  const eventTicker = String(rawMarket.event_ticker || '').toUpperCase();
  if (ticker.startsWith('KXMVE') || eventTicker.startsWith('KXMVE')) return true;
  if (rawMarket.mve_collection_ticker) return true;
  if (rawMarket.custom_strike && rawMarket.custom_strike['Multivariate Event Ticker']) return true;
  return false;
}

function mapKalshiCategory(rawCategory, title = '') {
  const clean = String(rawCategory || '').trim().toLowerCase();
  if (clean === 'science and technology') return 'Science & Tech';
  if (clean === 'climate and weather') return 'Climate';
  if (clean === 'economics' || clean === 'financials' || clean === 'companies') return 'Economics';
  if (clean === 'elections' || clean === 'politics' || clean === 'world') return 'Politics';
  if (clean === 'crypto') return 'Crypto';
  if (clean === 'sports') return 'Sports';
  if (clean === 'entertainment' || clean === 'culture' || clean === 'mentions' || clean === 'social') return 'Culture';
  return normalizeCategory({ rawCategory: rawCategory || null, title });
}

function resolveKalshiStatus(rawStatus) {
  const s = String(rawStatus || '').trim().toLowerCase();
  if (s === 'active' || s === 'open' || s === 'initialized') return 'open';
  if (s === 'settled' || s === 'finalized' || s === 'determined') return 'resolved';
  if (s === 'closed' || s === 'inactive') return 'closed';
  return 'unknown';
}

function toIsoOrNull(value) {
  if (!value) return null;
  const ms = Date.parse(String(value));
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function buildKalshiUrl(seriesTicker, eventTicker, ticker) {
  const baseSeries = String(seriesTicker || (eventTicker || ticker || '').split('-')[0] || '')
    .trim()
    .toLowerCase();
  const cleanEvent = String(eventTicker || ticker || '')
    .trim()
    .toLowerCase();
  if (baseSeries && cleanEvent && baseSeries !== cleanEvent) {
    return `https://kalshi.com/markets/${encodeURIComponent(baseSeries)}/${encodeURIComponent(cleanEvent)}`;
  }
  return `https://kalshi.com/markets/${encodeURIComponent(baseSeries || cleanEvent)}`;
}

/**
 * Normalize a raw Kalshi Trade API v2 market into `PredictionMarketSchema`.
 *
 * @param {object} rawMarket
 * @param {{ event?: object|null, now?: Date }} [options]
 */
export function normalizeKalshiMarket(rawMarket, { event = null, now } = {}) {
  if (!rawMarket || typeof rawMarket !== 'object') return null;
  const ticker = String(rawMarket.ticker || '').trim();
  if (!ticker) return null;

  const eventTicker = String(rawMarket.event_ticker || event?.event_ticker || '').trim() || null;
  const seriesTicker = String(event?.series_ticker || rawMarket.series_ticker || ticker.split('-')[0] || '').trim();
  const eventTitle = event?.title ? String(event.title).trim() : null;

  const rawTitle = String(rawMarket.title || '').trim();
  const yesSubTitle = rawMarket.yes_sub_title ? String(rawMarket.yes_sub_title).trim() : null;
  const title = rawTitle || (eventTitle && yesSubTitle ? `${eventTitle} — ${yesSubTitle}` : eventTitle || ticker);

  const yesBid = parseKalshiDollars(rawMarket.yes_bid_dollars, rawMarket.yes_bid);
  const yesAsk = parseKalshiDollars(rawMarket.yes_ask_dollars, rawMarket.yes_ask);
  const noBid = parseKalshiDollars(rawMarket.no_bid_dollars, rawMarket.no_bid);
  const noAsk = parseKalshiDollars(rawMarket.no_ask_dollars, rawMarket.no_ask);
  const lastTradePrice = parseKalshiDollars(rawMarket.last_price_dollars, rawMarket.last_price);
  const previousPrice = parseKalshiDollars(rawMarket.previous_price_dollars, rawMarket.previous_price);

  // Derive clean YES mid/indicative price without fabricating from empty 0/1 quotes
  let yesPrice = null;
  if (yesBid !== null && yesAsk !== null && yesBid > 0 && yesAsk > 0 && yesAsk <= 1 && yesAsk - yesBid <= 0.5) {
    yesPrice = round4((yesBid + yesAsk) / 2);
  } else if (lastTradePrice !== null && lastTradePrice > 0) {
    yesPrice = lastTradePrice;
  } else if (yesBid !== null && yesAsk !== null && (yesBid > 0 || (yesAsk > 0 && yesAsk < 1))) {
    yesPrice = round4((yesBid + yesAsk) / 2);
  } else if (yesAsk !== null && yesAsk > 0 && yesAsk < 1) {
    yesPrice = yesAsk;
  } else if (yesBid !== null && yesBid > 0) {
    yesPrice = yesBid;
  }

  let noPrice = null;
  if (noBid !== null && noAsk !== null && noBid > 0 && noAsk > 0 && noAsk <= 1 && noAsk - noBid <= 0.5) {
    noPrice = round4((noBid + noAsk) / 2);
  } else if (yesPrice !== null) {
    noPrice = round4(Math.max(0, Math.min(1, 1 - yesPrice)));
  }

  const impliedProbPct = yesPrice !== null ? round2(yesPrice * 100) : null;

  let spread = null;
  if (yesBid !== null && yesAsk !== null && yesAsk >= yesBid) {
    spread = round4(yesAsk - yesBid);
  }
  const spreadBps = spread !== null ? round2(spread * 10_000) : null;

  let oneDayPriceChange = null;
  if (yesPrice !== null && previousPrice !== null && previousPrice > 0) {
    const diff = yesPrice - previousPrice;
    if (diff >= -1 && diff <= 1) oneDayPriceChange = round4(diff);
  }

  // Each Kalshi binary contract has $1.00 notional payout
  const volume24hUsd = parseKalshiFp(rawMarket.volume_24h_fp, rawMarket.volume_24h) ?? 0;
  const volumeTotalUsd = parseKalshiFp(rawMarket.volume_fp, rawMarket.volume) ?? volume24hUsd;
  const openInterestUsd = parseKalshiFp(rawMarket.open_interest_fp, rawMarket.open_interest);

  let liquidityUsd = parseKalshiFp(rawMarket.liquidity_dollars, rawMarket.liquidity !== undefined ? rawMarket.liquidity / 100 : undefined);
  if (liquidityUsd === null) {
    const bidSize = parseKalshiFp(rawMarket.yes_bid_size_fp) ?? 0;
    const askSize = parseKalshiFp(rawMarket.yes_ask_size_fp) ?? 0;
    if (bidSize > 0 || askSize > 0) {
      const topUsd = bidSize * (yesBid ?? 0) + askSize * (yesAsk ?? 0);
      liquidityUsd = round2(Math.max(0, topUsd));
    }
  }

  const rawCategory = event?.category || rawMarket.category || null;
  const category = mapKalshiCategory(rawCategory, `${eventTitle || ''} ${title}`);

  const tags = [];
  if (rawCategory) tags.push(String(rawCategory).trim());
  if (seriesTicker) tags.push(seriesTicker);

  const outcomes = [
    { name: 'Yes', price: yesPrice, tokenId: null },
    { name: 'No', price: noPrice, tokenId: null }
  ];

  const scrapedAt = (now instanceof Date ? now : new Date()).toISOString();

  return {
    id: `kalshi:${ticker}`,
    recordType: 'market',
    venue: 'kalshi',
    marketId: ticker,
    ticker,
    conditionId: null,
    eventId: eventTicker,
    eventSlug: eventTicker,
    eventTitle,
    title,
    subtitle: yesSubTitle || (event?.sub_title ? String(event.sub_title).trim() : null),
    description: rawMarket.rules_primary ? String(rawMarket.rules_primary).trim().slice(0, 2000) : null,
    category,
    tags,
    status: resolveKalshiStatus(rawMarket.status),
    outcomes,
    primaryOutcome: 'Yes',
    yesPrice,
    noPrice,
    impliedProbPct,
    bestBid: yesBid,
    bestAsk: yesAsk,
    noBid,
    noAsk,
    spread,
    spreadBps,
    lastTradePrice,
    oneDayPriceChange,
    oneWeekPriceChange: null,
    volume24hUsd,
    volumeTotalUsd,
    liquidityUsd,
    openInterestUsd,
    clobTokenId: null,
    noTokenId: null,
    isParlay: isKalshiParlay(rawMarket),
    endDateIso: toIsoOrNull(rawMarket.close_time || rawMarket.expected_expiration_time || rawMarket.latest_expiration_time),
    updatedAtIso: toIsoOrNull(rawMarket.updated_time || event?.last_updated_ts),
    resolutionSource:
      Array.isArray(event?.settlement_sources) && event.settlement_sources.length > 0
        ? String(event.settlement_sources[0]?.url || event.settlement_sources[0]?.name || '').trim() || null
        : null,
    url: buildKalshiUrl(seriesTicker, eventTicker, ticker),
    orderbook: null,
    previousYesPrice: null,
    probabilityDeltaPct: null,
    scrapedAt
  };
}

/**
 * Normalize a raw Kalshi Trade API v2 event (with nested markets) into `PredictionEventSchema`.
 */
export function normalizeKalshiEvent(rawEvent, { includeParlays = false, now } = {}) {
  if (!rawEvent || typeof rawEvent !== 'object') return null;
  const eventTicker = String(rawEvent.event_ticker || '').trim();
  const title = String(rawEvent.title || '').trim();
  if (!eventTicker || !title) return null;
  if (!includeParlays && eventTicker.toUpperCase().startsWith('KXMVE')) return null;

  const scrapedAt = (now instanceof Date ? now : new Date()).toISOString();
  const rawMarkets = Array.isArray(rawEvent.markets) ? rawEvent.markets : [];

  const markets = [];
  for (const rm of rawMarkets) {
    if (!includeParlays && isKalshiParlay(rm)) continue;
    const m = normalizeKalshiMarket(rm, { event: rawEvent, now });
    if (m) markets.push(m);
  }

  const sortedMarkets = [...markets].sort(
    (a, b) =>
      b.volume24hUsd - a.volume24hUsd ||
      (b.openInterestUsd ?? 0) - (a.openInterestUsd ?? 0) ||
      b.volumeTotalUsd - a.volumeTotalUsd
  );

  const topMarket = sortedMarkets[0] || null;
  const volume24hUsd = round2(markets.reduce((sum, m) => sum + m.volume24hUsd, 0));
  const volumeTotalUsd = round2(markets.reduce((sum, m) => sum + m.volumeTotalUsd, 0));
  const openInterestSum = markets.reduce((sum, m) => sum + (m.openInterestUsd ?? 0), 0);
  const openInterestUsd = markets.some((m) => m.openInterestUsd !== null) ? round2(openInterestSum) : null;
  const liqSum = markets.reduce((sum, m) => sum + (m.liquidityUsd ?? 0), 0);
  const liquidityUsd = markets.some((m) => m.liquidityUsd !== null) ? round2(liqSum) : null;

  const endDates = markets.map((m) => m.endDateIso).filter(Boolean).sort();
  const seriesTicker = String(rawEvent.series_ticker || eventTicker.split('-')[0] || '').trim();
  const category = mapKalshiCategory(rawEvent.category, title);

  const tags = [];
  if (rawEvent.category) tags.push(String(rawEvent.category).trim());
  if (seriesTicker) tags.push(seriesTicker);

  return {
    id: `kalshi:event:${eventTicker}`,
    venue: 'kalshi',
    eventId: eventTicker,
    slug: eventTicker,
    title,
    subtitle: rawEvent.sub_title ? String(rawEvent.sub_title).trim() : null,
    description: topMarket?.description ?? null,
    category,
    tags,
    status: markets.some((m) => m.status === 'open') ? 'open' : topMarket?.status || 'open',
    volume24hUsd,
    volumeTotalUsd,
    liquidityUsd,
    openInterestUsd,
    endDateIso: endDates[0] || null,
    marketCount: markets.length,
    topMarketQuestion: topMarket?.title ?? null,
    topMarketYesPrice: topMarket?.yesPrice ?? null,
    url: buildKalshiUrl(seriesTicker, eventTicker, eventTicker),
    markets: sortedMarkets,
    scrapedAt
  };
}

/**
 * Fetch open Kalshi events with nested markets (cursor-paginated).
 */
export async function fetchKalshiEvents(
  http,
  { limit = 100, maxPages = 2, status = 'open', includeParlays = false, seriesTicker = null, now } = {}
) {
  const pageSize = Math.max(1, Math.min(200, limit));
  const pages = Math.max(1, Math.min(10, maxPages));
  const events = [];
  let cursor = '';

  for (let page = 0; page < pages; page += 1) {
    const params = new URLSearchParams({
      limit: String(pageSize),
      with_nested_markets: 'true'
    });
    if (status) params.set('status', String(status));
    if (seriesTicker) params.set('series_ticker', String(seriesTicker).trim());
    if (cursor) params.set('cursor', cursor);

    const payload = await http.getJson(`${KALSHI_API_BASE}/events?${params.toString()}`);
    const batch = Array.isArray(payload?.events) ? payload.events : [];
    for (const rawEv of batch) {
      const ev = normalizeKalshiEvent(rawEv, { includeParlays, now });
      if (ev) events.push(ev);
    }

    cursor = typeof payload?.cursor === 'string' ? payload.cursor.trim() : '';
    if (!cursor || batch.length === 0) break;
  }

  return events;
}

/**
 * Fetch Kalshi markets directly from `/markets`.
 * Always passes `mve_filter=exclude` unless `includeParlays === true`.
 */
export async function fetchKalshiMarkets(
  http,
  { limit = 100, maxPages = 1, status = 'open', includeParlays = false, eventTicker = null, seriesTicker = null, now } = {}
) {
  const pageSize = Math.max(1, Math.min(1000, limit));
  const pages = Math.max(1, Math.min(10, maxPages));
  const markets = [];
  let cursor = '';

  for (let page = 0; page < pages; page += 1) {
    const params = new URLSearchParams({
      limit: String(pageSize)
    });
    if (status) params.set('status', String(status));
    if (!includeParlays) params.set('mve_filter', 'exclude');
    if (eventTicker) params.set('event_ticker', String(eventTicker).trim());
    if (seriesTicker) params.set('series_ticker', String(seriesTicker).trim());
    if (cursor) params.set('cursor', cursor);

    const payload = await http.getJson(`${KALSHI_API_BASE}/markets?${params.toString()}`);
    const batch = Array.isArray(payload?.markets) ? payload.markets : [];
    for (const rawM of batch) {
      if (!includeParlays && isKalshiParlay(rawM)) continue;
      const m = normalizeKalshiMarket(rawM, { now });
      if (m) markets.push(m);
    }

    cursor = typeof payload?.cursor === 'string' ? payload.cursor.trim() : '';
    if (!cursor || batch.length === 0) break;
  }

  return markets;
}

/**
 * Fetch a single Kalshi market by ticker via `GET /markets/{ticker}`.
 */
export async function fetchKalshiMarketByTicker(http, ticker, { now } = {}) {
  const clean = String(ticker || '').trim().replace(/^kalshi:/i, '').toUpperCase();
  if (!clean) return null;
  const payload = await http.getJson(`${KALSHI_API_BASE}/markets/${encodeURIComponent(clean)}`, {
    allowNotFound: true
  });
  if (!payload) return null;
  const rawMarket = payload.market || payload;
  return normalizeKalshiMarket(rawMarket, { now });
}

/**
 * Fetch live Kalshi L2 orderbook via `GET /markets/{ticker}/orderbook?depth={depth}`
 * and normalize to `UnifiedOrderbookSchema` (including NO-bid -> YES-ask inversion).
 */
export async function fetchKalshiOrderbook(http, ticker, { depth = 10, now } = {}) {
  const clean = String(ticker || '').trim().replace(/^kalshi:/i, '').toUpperCase();
  if (!clean) {
    throw new Error('Kalshi orderbook requires a non-empty ticker');
  }
  const params = new URLSearchParams({
    depth: String(Math.max(1, Math.min(100, Number(depth) || 10)))
  });
  const payload = await http.getJson(
    `${KALSHI_API_BASE}/markets/${encodeURIComponent(clean)}/orderbook?${params.toString()}`
  );
  return normalizeKalshiOrderbook(payload, { marketId: clean, now });
}

/**
 * Fetch recent public trades for a Kalshi market via `GET /markets/trades?ticker=...`.
 */
export async function fetchKalshiTrades(http, ticker, { limit = 20 } = {}) {
  const clean = String(ticker || '').trim().replace(/^kalshi:/i, '').toUpperCase();
  if (!clean) return [];
  const params = new URLSearchParams({
    ticker: clean,
    limit: String(Math.max(1, Math.min(100, Number(limit) || 20)))
  });
  const payload = await http.getJson(`${KALSHI_API_BASE}/markets/trades?${params.toString()}`);
  const rawTrades = Array.isArray(payload?.trades) ? payload.trades : [];
  return rawTrades.map((t) => ({
    tradeId: String(t.trade_id || ''),
    ticker: String(t.ticker || clean),
    count: parseKalshiFp(t.count_fp, t.count) ?? 0,
    yesPrice: parseKalshiDollars(t.yes_price_dollars, t.yes_price),
    noPrice: parseKalshiDollars(t.no_price_dollars, t.no_price),
    takerSide: String(t.taker_side || t.taker_outcome_side || '').toLowerCase() || null,
    isBlockTrade: Boolean(t.is_block_trade),
    createdAtIso: toIsoOrNull(t.created_time)
  }));
}
