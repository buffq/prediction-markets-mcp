/**
 * Pure-HTTP Polymarket Gamma API + CLOB API Adapter (Zero API Key, Zero Browser).
 *
 * Endpoints:
 *  - `https://gamma-api.polymarket.com/events`
 *  - `https://gamma-api.polymarket.com/markets`
 *  - `https://gamma-api.polymarket.com/public-search`
 *  - `https://gamma-api.polymarket.com/tags`
 *  - `https://clob.polymarket.com/book`
 *  - `https://clob.polymarket.com/midpoint`
 *  - `https://clob.polymarket.com/spread`
 *
 * Note: `clob.polymarket.com/prices-history` is retired (HTTP 410) and intentionally NOT used.
 */

import { normalizePolymarketOrderbook, round2, round4 } from './orderbook.js';

export const POLYMARKET_GAMMA_BASE = 'https://gamma-api.polymarket.com';
export const POLYMARKET_CLOB_BASE = 'https://clob.polymarket.com';

/**
 * Safely parse Polymarket fields that may be JSON-encoded strings (`'["Yes","No"]'`)
 * OR native JavaScript arrays (`["Yes","No"]`).
 *
 * @param {unknown} value
 * @returns {any[]}
 */
export function safeJsonArray(value) {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return [];
    try {
      const parsed = JSON.parse(trimmed);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function toFiniteNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = typeof value === 'number' ? value : Number(String(value).trim());
  return Number.isFinite(num) ? num : null;
}

function toClampedUnitPrice(value) {
  const n = toFiniteNumber(value);
  if (n === null) return null;
  if (n < 0 || n > 1) return null;
  return round4(n);
}

function toIsoOrNull(value) {
  if (!value) return null;
  const ms = Date.parse(String(value));
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/**
 * Extract clean tag strings from Gamma tag objects or string arrays.
 *
 * @param {unknown} rawTags
 * @returns {string[]}
 */
export function extractPolymarketTags(rawTags) {
  if (!Array.isArray(rawTags)) return [];
  const seen = new Set();
  const out = [];
  for (const tag of rawTags) {
    const label =
      typeof tag === 'string'
        ? tag.trim()
        : typeof tag?.label === 'string'
          ? tag.label.trim()
          : typeof tag?.slug === 'string'
            ? tag.slug.trim()
            : '';
    if (!label) continue;
    const key = label.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(label);
    }
  }
  return out;
}

/**
 * Map raw tags, category labels, and titles to unified cross-venue categories.
 *
 * @param {{ rawCategory?: string|null, tags?: string[], title?: string }} input
 * @returns {string}
 */
export function normalizeCategory({ rawCategory = null, tags = [], title = '' } = {}) {
  const corpus = [rawCategory || '', ...tags, title].join(' ').toLowerCase();

  if (/\b(fed|fomc|interest rate|rate cut|rate hike|cpi|inflation|gdp|recession|payroll|unemployment|treasury|s&p|nasdaq|stock|tariff|economy|economic|macro|financials|finance)\b/.test(corpus)) {
    return 'Economics';
  }
  if (/\b(bitcoin|btc|ethereum|eth|solana|sol|crypto|dogecoin|xrp|defi|stablecoin|memecoin|blockchain)\b/.test(corpus)) {
    return 'Crypto';
  }
  if (/\b(election|president|presidential|trump|biden|vance|newsom|senate|congress|midterm|parliament|prime minister|nato|geopolitics|politics|political|governor|mayor|pope|ukraine|russia|china|taiwan|ceasefire|white house|war)\b/.test(corpus)) {
    return 'Politics';
  }
  if (/\b(oscar|grammy|emmy|box office|movie|album|spotify|youtube|tiktok|celebrity|entertainment|culture|awards|mentions|tv|netflix)\b/.test(corpus)) {
    return 'Culture';
  }
  if (/\b(nba|nfl|mlb|nhl|ncaa|soccer|football|basketball|baseball|hockey|tennis|golf|ufc|mma|f1|formula 1|la liga|premier league|champions league|world cup|super bowl|esports|dota|cs2|lol|valorant|sports|playoffs|game \d|bundesliga|serie a)\b/.test(corpus)) {
    return 'Sports';
  }
  if (/\b(ai|openai|anthropic|claude|gpt|gemini|spacex|mars|rocket|science|tech|technology|apple|nvidia|tesla|microsoft|google|meta|fusion|fda|vaccine|nobel|millennium)\b/.test(corpus)) {
    return 'Science & Tech';
  }
  if (/\b(climate|weather|temperature|celsius|hurricane|earthquake|volcano|supervolcano|warming|emissions|snow|rain)\b/.test(corpus)) {
    return 'Climate';
  }
  if (rawCategory && String(rawCategory).trim()) {
    return String(rawCategory).trim();
  }
  return 'Other';
}

function resolveMarketStatus(raw) {
  if (raw?.closed === true) {
    if (raw?.umaResolutionStatus === 'resolved' || raw?.resolutionStatus === 'resolved') {
      return 'resolved';
    }
    return 'closed';
  }
  if (raw?.active === true && raw?.closed === false) return 'open';
  if (raw?.active === false) return 'closed';
  return 'unknown';
}

/**
 * Normalize a raw Polymarket Gamma market object into `PredictionMarketSchema`.
 *
 * @param {object} rawMarket
 * @param {{ event?: object|null, now?: Date }} [options]
 */
export function normalizePolymarketMarket(rawMarket, { event = null, now } = {}) {
  if (!rawMarket || typeof rawMarket !== 'object') return null;

  const marketId = String(rawMarket.id ?? rawMarket.conditionId ?? rawMarket.slug ?? '').trim();
  const slug = String(rawMarket.slug ?? marketId).trim();
  const title = String(rawMarket.question ?? rawMarket.title ?? event?.title ?? '').trim();
  if (!marketId || !title) return null;

  const parentEvent =
    event || (Array.isArray(rawMarket.events) && rawMarket.events.length > 0 ? rawMarket.events[0] : null);
  const eventSlug = String(parentEvent?.slug ?? rawMarket.eventSlug ?? slug).trim() || null;
  const eventId = parentEvent?.id !== undefined && parentEvent?.id !== null ? String(parentEvent.id) : null;
  const eventTitle = parentEvent?.title ? String(parentEvent.title).trim() : null;

  const outcomeNames = safeJsonArray(rawMarket.outcomes).map((v) => String(v).trim()).filter(Boolean);
  const outcomePricesRaw = safeJsonArray(rawMarket.outcomePrices).map(toClampedUnitPrice);
  const tokenIdsRaw = safeJsonArray(rawMarket.clobTokenIds).map((v) => (v !== null && v !== undefined ? String(v).trim() : null));

  const outcomes = outcomeNames.map((name, idx) => ({
    name,
    price: outcomePricesRaw[idx] ?? null,
    tokenId: tokenIdsRaw[idx] ?? null
  }));

  // Locate primary YES outcome if binary Yes/No, else outcome[0]
  const yesIdx = outcomes.findIndex((o) => o.name.toLowerCase() === 'yes');
  const noIdx = outcomes.findIndex((o) => o.name.toLowerCase() === 'no');
  const primaryIdx = yesIdx !== -1 ? yesIdx : 0;
  const secondaryIdx = noIdx !== -1 ? noIdx : primaryIdx === 0 ? 1 : 0;

  const primaryOutcome = outcomes[primaryIdx]?.name || 'Yes';
  const clobTokenId = outcomes[primaryIdx]?.tokenId ?? tokenIdsRaw[0] ?? null;
  const noTokenId = outcomes[secondaryIdx]?.tokenId ?? tokenIdsRaw[1] ?? null;

  const bestBid = toClampedUnitPrice(rawMarket.bestBid);
  const bestAsk = toClampedUnitPrice(rawMarket.bestAsk);
  const lastTradePrice = toClampedUnitPrice(rawMarket.lastTradePrice);

  let yesPrice = outcomes[primaryIdx]?.price ?? null;
  if (yesPrice === null) {
    if (bestBid !== null && bestAsk !== null) {
      yesPrice = round4((bestBid + bestAsk) / 2);
    } else if (lastTradePrice !== null) {
      yesPrice = lastTradePrice;
    }
  }

  let noPrice = outcomes[secondaryIdx]?.price ?? null;
  if (noPrice === null && yesPrice !== null) {
    noPrice = round4(Math.max(0, Math.min(1, 1 - yesPrice)));
  }

  const impliedProbPct = yesPrice !== null ? round2(yesPrice * 100) : null;

  // In Polymarket's binary complement CLOB, YES bid `b` == NO ask `1 - b`, YES ask `a` == NO bid `1 - a`
  const noBid = bestAsk !== null ? round4(Math.max(0, Math.min(1, 1 - bestAsk))) : null;
  const noAsk = bestBid !== null ? round4(Math.max(0, Math.min(1, 1 - bestBid))) : null;

  let spread = toClampedUnitPrice(rawMarket.spread);
  if (spread === null && bestBid !== null && bestAsk !== null && bestAsk >= bestBid) {
    spread = round4(bestAsk - bestBid);
  }
  const spreadBps = spread !== null ? round2(spread * 10_000) : null;

  const oneDayRaw = toFiniteNumber(rawMarket.oneDayPriceChange);
  const oneDayPriceChange =
    oneDayRaw !== null && oneDayRaw >= -1 && oneDayRaw <= 1 ? round4(oneDayRaw) : null;
  const oneWeekRaw = toFiniteNumber(rawMarket.oneWeekPriceChange);
  const oneWeekPriceChange =
    oneWeekRaw !== null && oneWeekRaw >= -1 && oneWeekRaw <= 1 ? round4(oneWeekRaw) : null;

  const volume24hUsd = round2(Math.max(0, toFiniteNumber(rawMarket.volume24hr) ?? toFiniteNumber(rawMarket.volume24hrClob) ?? 0));
  const volumeTotalUsd = round2(
    Math.max(0, toFiniteNumber(rawMarket.volumeNum) ?? toFiniteNumber(rawMarket.volume) ?? volume24hUsd)
  );
  const liquidityVal = toFiniteNumber(rawMarket.liquidityNum) ?? toFiniteNumber(rawMarket.liquidity) ?? toFiniteNumber(rawMarket.liquidityClob);
  const liquidityUsd = liquidityVal !== null && liquidityVal >= 0 ? round2(liquidityVal) : null;
  const oiVal = toFiniteNumber(rawMarket.openInterest) ?? toFiniteNumber(parentEvent?.openInterest);
  const openInterestUsd = oiVal !== null && oiVal >= 0 ? round2(oiVal) : null;

  const tags = extractPolymarketTags([...(parentEvent?.tags || []), ...(rawMarket.tags || [])]);
  const category = normalizeCategory({
    rawCategory: rawMarket.category || parentEvent?.category || null,
    tags,
    title: `${eventTitle || ''} ${title}`
  });

  const scrapedAt = (now instanceof Date ? now : new Date()).toISOString();
  const canonicalSlug = eventSlug || slug;

  return {
    id: `polymarket:${slug}`,
    recordType: 'market',
    venue: 'polymarket',
    marketId,
    ticker: slug,
    conditionId: rawMarket.conditionId ? String(rawMarket.conditionId).trim() : null,
    eventId,
    eventSlug,
    eventTitle,
    title,
    subtitle: rawMarket.groupItemTitle ? String(rawMarket.groupItemTitle).trim() : null,
    description: rawMarket.description ? String(rawMarket.description).trim().slice(0, 2000) : null,
    category,
    tags,
    status: resolveMarketStatus(rawMarket),
    outcomes,
    primaryOutcome,
    yesPrice,
    noPrice,
    impliedProbPct,
    bestBid,
    bestAsk,
    noBid,
    noAsk,
    spread,
    spreadBps,
    lastTradePrice,
    oneDayPriceChange,
    oneWeekPriceChange,
    volume24hUsd,
    volumeTotalUsd,
    liquidityUsd,
    openInterestUsd,
    clobTokenId,
    noTokenId,
    isParlay: Boolean(rawMarket.isCombo === true || String(rawMarket.sportsMarketType || '').toLowerCase() === 'parlay'),
    endDateIso: toIsoOrNull(rawMarket.endDate || rawMarket.endDateIso || parentEvent?.endDate),
    updatedAtIso: toIsoOrNull(rawMarket.updatedAt || parentEvent?.updatedAt),
    resolutionSource: rawMarket.resolutionSource
      ? String(rawMarket.resolutionSource).trim()
      : parentEvent?.resolutionSource
        ? String(parentEvent.resolutionSource).trim()
        : null,
    url: `https://polymarket.com/event/${encodeURIComponent(canonicalSlug)}`,
    orderbook: null,
    previousYesPrice: null,
    probabilityDeltaPct: null,
    scrapedAt
  };
}

/**
 * Normalize a raw Polymarket Gamma event (including nested markets) into `PredictionEventSchema`.
 *
 * @param {object} rawEvent
 * @param {{ now?: Date }} [options]
 */
export function normalizePolymarketEvent(rawEvent, { now } = {}) {
  if (!rawEvent || typeof rawEvent !== 'object') return null;
  const eventId = String(rawEvent.id ?? rawEvent.slug ?? '').trim();
  const slug = String(rawEvent.slug ?? eventId).trim();
  const title = String(rawEvent.title ?? '').trim();
  if (!eventId || !title) return null;

  const scrapedAt = (now instanceof Date ? now : new Date()).toISOString();
  const tags = extractPolymarketTags(rawEvent.tags);
  const category = normalizeCategory({
    rawCategory: rawEvent.category || null,
    tags,
    title
  });

  const rawMarkets = Array.isArray(rawEvent.markets) ? rawEvent.markets : [];
  const markets = [];
  for (const rm of rawMarkets) {
    const m = normalizePolymarketMarket(rm, { event: rawEvent, now });
    if (m) markets.push(m);
  }

  // Pick leading active market by 24h volume (then liquidity)
  const sortedMarkets = [...markets].sort(
    (a, b) => (b.volume24hUsd - a.volume24hUsd) || ((b.liquidityUsd ?? 0) - (a.liquidityUsd ?? 0))
  );
  const topMarket = sortedMarkets[0] || null;

  const volume24hUsd = round2(
    Math.max(
      0,
      toFiniteNumber(rawEvent.volume24hr) ??
        markets.reduce((sum, m) => sum + m.volume24hUsd, 0)
    )
  );
  const volumeTotalUsd = round2(
    Math.max(
      0,
      toFiniteNumber(rawEvent.volume) ??
        markets.reduce((sum, m) => sum + m.volumeTotalUsd, 0)
    )
  );
  const liqRaw = toFiniteNumber(rawEvent.liquidity) ?? toFiniteNumber(rawEvent.liquidityClob);
  const liquidityUsd = liqRaw !== null && liqRaw >= 0 ? round2(liqRaw) : null;
  const oiRaw = toFiniteNumber(rawEvent.openInterest);
  const openInterestUsd = oiRaw !== null && oiRaw >= 0 ? round2(oiRaw) : null;

  return {
    id: `polymarket:event:${slug}`,
    venue: 'polymarket',
    eventId,
    slug,
    title,
    subtitle: rawEvent.subtitle ? String(rawEvent.subtitle).trim() : null,
    description: rawEvent.description ? String(rawEvent.description).trim().slice(0, 2000) : null,
    category,
    tags,
    status: resolveMarketStatus(rawEvent),
    volume24hUsd,
    volumeTotalUsd,
    liquidityUsd,
    openInterestUsd,
    endDateIso: toIsoOrNull(rawEvent.endDate),
    marketCount: markets.length,
    topMarketQuestion: topMarket?.title ?? null,
    topMarketYesPrice: topMarket?.yesPrice ?? null,
    url: `https://polymarket.com/event/${encodeURIComponent(slug)}`,
    markets: sortedMarkets,
    scrapedAt
  };
}

/**
 * Fetch trending Polymarket events from Gamma API.
 */
export async function fetchPolymarketTrendingEvents(
  http,
  { limit = 25, offset = 0, active = true, closed = false, order = 'volume24hr', ascending = false, tagSlug = null, now } = {}
) {
  const params = new URLSearchParams({
    limit: String(Math.max(1, Math.min(200, limit))),
    offset: String(Math.max(0, offset)),
    active: String(Boolean(active)),
    closed: String(Boolean(closed)),
    order: String(order),
    ascending: String(Boolean(ascending))
  });
  if (tagSlug) params.set('tag_slug', String(tagSlug).trim());

  const url = `${POLYMARKET_GAMMA_BASE}/events?${params.toString()}`;
  const data = await http.getJson(url);
  if (!Array.isArray(data)) return [];
  return data.map((ev) => normalizePolymarketEvent(ev, { now })).filter(Boolean);
}

/**
 * Fetch Polymarket markets directly from Gamma `/markets`.
 */
export async function fetchPolymarketMarkets(
  http,
  { limit = 50, offset = 0, active = true, closed = false, order = 'volume24hr', ascending = false, slug = null, conditionId = null, now } = {}
) {
  const params = new URLSearchParams({
    limit: String(Math.max(1, Math.min(500, limit))),
    offset: String(Math.max(0, offset))
  });
  if (slug) {
    params.set('slug', String(slug).trim());
  } else if (conditionId) {
    params.set('condition_ids', String(conditionId).trim());
  } else {
    params.set('active', String(Boolean(active)));
    params.set('closed', String(Boolean(closed)));
    params.set('order', String(order));
    params.set('ascending', String(Boolean(ascending)));
  }

  const url = `${POLYMARKET_GAMMA_BASE}/markets?${params.toString()}`;
  const data = await http.getJson(url);
  if (!Array.isArray(data)) return [];
  return data.map((m) => normalizePolymarketMarket(m, { now })).filter(Boolean);
}

/**
 * Fetch a single Polymarket market by numeric ID, slug, or conditionId.
 */
export async function fetchPolymarketMarketById(http, identifier, { now } = {}) {
  const clean = String(identifier || '').trim().replace(/^polymarket:/i, '');
  if (!clean) return null;

  // Hex conditionId lookup
  if (/^0x[a-f0-9]{16,}$/i.test(clean)) {
    const list = await fetchPolymarketMarkets(http, { conditionId: clean, limit: 5, now });
    if (list.length > 0) return list[0];
  }

  // Numeric market ID lookup
  if (/^\d+$/.test(clean)) {
    const raw = await http.getJson(`${POLYMARKET_GAMMA_BASE}/markets/${encodeURIComponent(clean)}`, {
      allowNotFound: true
    });
    if (raw) return normalizePolymarketMarket(raw, { now });
  }

  // Market slug lookup
  const bySlug = await fetchPolymarketMarkets(http, { slug: clean, limit: 5, now });
  if (bySlug.length > 0) return bySlug[0];

  // Fallback: event slug lookup -> top active market in event
  const evParams = new URLSearchParams({ slug: clean, limit: '1' });
  const events = await http.getJson(`${POLYMARKET_GAMMA_BASE}/events?${evParams.toString()}`);
  if (Array.isArray(events) && events.length > 0) {
    const normalizedEvent = normalizePolymarketEvent(events[0], { now });
    if (normalizedEvent && normalizedEvent.markets.length > 0) {
      return normalizedEvent.markets[0];
    }
  }

  return null;
}

/**
 * Search Polymarket via official `/public-search?q=...`, returning normalized events and flattened markets.
 */
export async function searchPolymarket(http, { query, limit = 50, activeOnly = true, now } = {}) {
  const q = String(query || '').trim();
  if (!q) {
    const markets = await fetchPolymarketMarkets(http, { limit, now });
    return { events: [], markets, pagination: null };
  }

  const params = new URLSearchParams({ q });
  const url = `${POLYMARKET_GAMMA_BASE}/public-search?${params.toString()}`;
  const payload = await http.getJson(url);
  const rawEvents = Array.isArray(payload?.events) ? payload.events : [];

  const events = [];
  const markets = [];
  const seenMarketIds = new Set();

  for (const rawEv of rawEvents) {
    const ev = normalizePolymarketEvent(rawEv, { now });
    if (!ev) continue;
    events.push(ev);
    for (const m of ev.markets) {
      if (activeOnly && m.status !== 'open') continue;
      if (seenMarketIds.has(m.id)) continue;
      seenMarketIds.add(m.id);
      markets.push(m);
    }
  }

  return {
    events,
    markets: markets.slice(0, Math.max(1, limit)),
    pagination: payload?.pagination ?? null
  };
}

/**
 * Fetch available Polymarket Gamma tags.
 */
export async function fetchPolymarketTags(http, { limit = 100 } = {}) {
  const params = new URLSearchParams({ limit: String(Math.max(1, Math.min(500, limit))) });
  const data = await http.getJson(`${POLYMARKET_GAMMA_BASE}/tags?${params.toString()}`);
  if (!Array.isArray(data)) return [];
  return data
    .map((t) => ({
      id: String(t.id ?? ''),
      label: String(t.label ?? '').trim(),
      slug: String(t.slug ?? '').trim()
    }))
    .filter((t) => t.label || t.slug);
}

/**
 * Fetch live L2 orderbook from Polymarket CLOB `/book?token_id=...`.
 */
export async function fetchPolymarketOrderbook(http, tokenId, { marketId = null, now } = {}) {
  const cleanToken = String(tokenId || '').trim();
  if (!cleanToken) {
    throw new Error('Polymarket CLOB orderbook requires a non-empty tokenId');
  }
  const params = new URLSearchParams({ token_id: cleanToken });
  const raw = await http.getJson(`${POLYMARKET_CLOB_BASE}/book?${params.toString()}`);
  return normalizePolymarketOrderbook(raw, {
    marketId: marketId || raw?.market || cleanToken,
    tokenId: cleanToken,
    now
  });
}

/**
 * Fetch live midpoint price from Polymarket CLOB `/midpoint?token_id=...`.
 */
export async function fetchPolymarketMidpoint(http, tokenId) {
  const params = new URLSearchParams({ token_id: String(tokenId).trim() });
  const raw = await http.getJson(`${POLYMARKET_CLOB_BASE}/midpoint?${params.toString()}`);
  return toClampedUnitPrice(raw?.mid);
}

/**
 * Fetch live bid-ask spread from Polymarket CLOB `/spread?token_id=...`.
 */
export async function fetchPolymarketSpread(http, tokenId) {
  const params = new URLSearchParams({ token_id: String(tokenId).trim() });
  const raw = await http.getJson(`${POLYMARKET_CLOB_BASE}/spread?${params.toString()}`);
  return toClampedUnitPrice(raw?.spread);
}
