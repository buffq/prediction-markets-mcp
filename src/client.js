/**
 * High-Level Prediction Markets Orchestrator & ESM SDK Client.
 *
 * Exposes 5 core institutional quant workflows over pure HTTP (zero API key):
 *  1. `searchMarkets`          — unified Polymarket + Kalshi market search & filtering
 *  2. `listTrendingEvents`     — top active events across Polymarket & Kalshi
 *  3. `getMarketDetail`        — single-market lookup + optional L2 orderbook & trades
 *  4. `getOrderbookDepth`      — unified L2 orderbook, spread bps, top-5 depth & $1k slippage
 *  5. `findCrossVenueSpreads`  — deterministic Polymarket <-> Kalshi arbitrage & spread radar
 */

import { computeCrossVenueSpread, findCrossVenueArbitrage, scoreCrossVenueMatch } from './arbitrage.js';
import { createHttpClient, mapWithConcurrency } from './http.js';
import {
  fetchKalshiEvents,
  fetchKalshiMarketByTicker,
  fetchKalshiMarkets,
  fetchKalshiOrderbook,
  fetchKalshiTrades
} from './kalshi.js';
import {
  fetchPolymarketMarketById,
  fetchPolymarketMarkets,
  fetchPolymarketOrderbook,
  fetchPolymarketTrendingEvents,
  searchPolymarket
} from './polymarket.js';
import { VENUES } from './schema.js';

export const SORT_MODES = ['volume24h', 'liquidity', 'volumeTotal', 'priceChange', 'closingSoon'];

/**
 * Resolve normalized venue list from user input.
 *
 * @param {string[]|string|undefined} platforms
 * @returns {Array<'polymarket'|'kalshi'>}
 */
export function resolvePlatforms(platforms) {
  if (!platforms) return [...VENUES];
  const arr = Array.isArray(platforms)
    ? platforms
    : String(platforms)
        .split(/[\s,;]+/)
        .filter(Boolean);
  const out = [];
  for (const raw of arr) {
    const clean = String(raw || '').trim().toLowerCase();
    if (clean === 'all') return [...VENUES];
    if (VENUES.includes(clean) && !out.includes(clean)) out.push(clean);
  }
  return out.length > 0 ? out : [...VENUES];
}

/**
 * Auto-detect venue (`polymarket` or `kalshi`) from a market identifier, slug, or ticker.
 *
 * @param {string} identifier
 * @param {string|null} [explicitVenue]
 * @returns {'polymarket'|'kalshi'}
 */
export function detectVenueFromId(identifier, explicitVenue = null) {
  const cleanVenue = String(explicitVenue || '').trim().toLowerCase();
  if (cleanVenue === 'polymarket' || cleanVenue === 'kalshi') return cleanVenue;

  const id = String(identifier || '').trim();
  if (/^kalshi:/i.test(id)) return 'kalshi';
  if (/^polymarket:/i.test(id)) return 'polymarket';
  if (/^0x[a-f0-9]{16,}$/i.test(id) || /^\d+$/.test(id)) return 'polymarket';
  // Kalshi tickers are uppercase with hyphens, usually starting with KX or ALL-CAPS series prefix
  if (/^KX[A-Z0-9-]+$/i.test(id)) return 'kalshi';
  if (/^[A-Z0-9]{2,}(-[A-Z0-9.]+)+$/.test(id)) return 'kalshi';
  return 'polymarket';
}

/**
 * Test whether a normalized market passes keyword, category, liquidity, volume, and parlay filters.
 */
export function matchesMarketFilters(market, filters = {}) {
  if (!market) return false;
  if (!filters.includeParlays && market.isParlay) return false;

  if (filters.minVolume24hUsd > 0 && (market.volume24hUsd ?? 0) < filters.minVolume24hUsd) {
    return false;
  }
  if (filters.minLiquidityUsd > 0 && (market.liquidityUsd ?? 0) < filters.minLiquidityUsd) {
    return false;
  }

  if (filters.category) {
    const targetCat = String(filters.category).trim().toLowerCase();
    const catMatch =
      market.category.toLowerCase().includes(targetCat) ||
      (market.tags || []).some((t) => t.toLowerCase().includes(targetCat));
    if (!catMatch) return false;
  }

  if (filters.query) {
    const terms = String(filters.query)
      .toLowerCase()
      .split(/\s+/)
      .map((t) => t.trim())
      .filter((t) => t.length >= 2);
    if (terms.length > 0) {
      const haystack = [
        market.title,
        market.subtitle,
        market.eventTitle,
        market.ticker,
        market.category,
        ...(market.tags || []),
        market.description
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      const allMatched = terms.every((term) => haystack.includes(term));
      if (!allMatched) return false;
    }
  }

  return true;
}

/**
 * Sort normalized markets by the requested metric.
 */
export function sortMarkets(markets, sortBy = 'volume24h') {
  const list = [...markets];
  switch (sortBy) {
    case 'liquidity':
      return list.sort((a, b) => (b.liquidityUsd ?? -1) - (a.liquidityUsd ?? -1) || b.volume24hUsd - a.volume24hUsd);
    case 'volumeTotal':
      return list.sort((a, b) => b.volumeTotalUsd - a.volumeTotalUsd || b.volume24hUsd - a.volume24hUsd);
    case 'priceChange':
      return list.sort(
        (a, b) =>
          Math.abs(b.oneDayPriceChange ?? 0) - Math.abs(a.oneDayPriceChange ?? 0) ||
          b.volume24hUsd - a.volume24hUsd
      );
    case 'closingSoon': {
      const farFuture = Number.MAX_SAFE_INTEGER;
      return list.sort((a, b) => {
        const ta = a.endDateIso ? Date.parse(a.endDateIso) : farFuture;
        const tb = b.endDateIso ? Date.parse(b.endDateIso) : farFuture;
        return ta - tb || b.volume24hUsd - a.volume24hUsd;
      });
    }
    case 'volume24h':
    default:
      return list.sort(
        (a, b) =>
          b.volume24hUsd - a.volume24hUsd ||
          (b.openInterestUsd ?? 0) - (a.openInterestUsd ?? 0) ||
          b.volumeTotalUsd - a.volumeTotalUsd
      );
  }
}

/**
 * Interleave markets round-robin across venues so capped dual-platform results stay balanced.
 */
export function interleaveByVenue(polyMarkets, kalshiMarkets, limit) {
  const out = [];
  const maxLen = Math.max(polyMarkets.length, kalshiMarkets.length);
  for (let i = 0; i < maxLen && out.length < limit; i += 1) {
    if (i < polyMarkets.length && out.length < limit) out.push(polyMarkets[i]);
    if (i < kalshiMarkets.length && out.length < limit) out.push(kalshiMarkets[i]);
  }
  return out;
}

function dedupeById(items) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    if (!item || seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

/**
 * Enrich normalized markets with live L2 orderbooks under bounded concurrency.
 */
export async function enrichMarketsWithOrderbooks(http, markets, { concurrency = 4, depth = 10, now } = {}) {
  return mapWithConcurrency(markets, concurrency, async (market) => {
    try {
      if (market.venue === 'polymarket' && market.clobTokenId) {
        const book = await fetchPolymarketOrderbook(http, market.clobTokenId, {
          marketId: market.marketId,
          now
        });
        return {
          ...market,
          bestBid: book.bestBid ?? market.bestBid,
          bestAsk: book.bestAsk ?? market.bestAsk,
          spread: book.spreadAbs ?? market.spread,
          spreadBps: book.spreadBps ?? market.spreadBps,
          orderbook: book
        };
      }
      if (market.venue === 'kalshi' && market.ticker) {
        const book = await fetchKalshiOrderbook(http, market.ticker, { depth, now });
        return {
          ...market,
          bestBid: book.bestBid ?? market.bestBid,
          bestAsk: book.bestAsk ?? market.bestAsk,
          spread: book.spreadAbs ?? market.spread,
          spreadBps: book.spreadBps ?? market.spreadBps,
          orderbook: book
        };
      }
      return market;
    } catch {
      // Never fail the entire market batch if one illiquid token has no CLOB book
      return market;
    }
  });
}

/**
 * 1. Search and filter live prediction markets across Polymarket and/or Kalshi.
 */
export async function searchMarkets(options = {}, deps = {}) {
  const http = deps.http ?? createHttpClient(deps.httpOptions);
  const platforms = resolvePlatforms(options.platforms);
  const query = options.query ? String(options.query).trim() : '';
  const category = options.category ? String(options.category).trim() : '';
  const minVolume24hUsd = Math.max(0, Number(options.minVolume24hUsd ?? 0));
  const minLiquidityUsd = Math.max(0, Number(options.minLiquidityUsd ?? 0));
  const includeParlays = options.includeParlays === true;
  const includeOrderbook = options.includeOrderbook === true;
  const sortBy = SORT_MODES.includes(options.sortBy) ? options.sortBy : 'volume24h';
  const limit = Math.max(1, Math.min(500, Number(options.limit ?? 25)));
  const kalshiPages = Math.max(1, Math.min(5, Number(options.kalshiPages ?? (query ? 2 : 1))));
  const interleave = options.interleaveVenues === true;
  const now = deps.now ? new Date(deps.now()) : new Date();

  const filters = { query, category, minVolume24hUsd, minLiquidityUsd, includeParlays };
  const warnings = [];
  let polyRaw = [];
  let kalshiRaw = [];

  await Promise.all([
    platforms.includes('polymarket')
      ? (async () => {
          try {
            if (query) {
              const res = await searchPolymarket(http, { query, limit: Math.max(limit * 2, 60), now });
              polyRaw = res.markets;
            } else {
              // Fetch top trending events (carries tags & event titles) + top markets with tight memory caps
              const [events, directMarkets] = await Promise.all([
                fetchPolymarketTrendingEvents(http, { limit: Math.min(20, Math.max(10, limit)), now }),
                fetchPolymarketMarkets(http, { limit: Math.min(120, Math.max(40, limit * 2)), now })
              ]);
              const fromEvents = events.flatMap((e) => e.markets.slice(0, 8));
              polyRaw = dedupeById([...fromEvents, ...directMarkets]);
            }
          } catch (err) {
            warnings.push(`polymarket: ${err?.message || err}`);
          }
        })()
      : Promise.resolve(),
    platforms.includes('kalshi')
      ? (async () => {
          try {
            // Kalshi `/events?with_nested_markets=true` yields categorized non-parlay markets;
            // also merge `/markets?mve_filter=exclude` when needed.
            const events = await fetchKalshiEvents(http, {
              limit: 100,
              maxPages: kalshiPages,
              status: 'open',
              includeParlays,
              now
            });
            const nested = events.flatMap((e) => e.markets.slice(0, 10));
            if (includeParlays || nested.length < limit) {
              const direct = await fetchKalshiMarkets(http, {
                limit: 100,
                maxPages: 1,
                status: 'open',
                includeParlays,
                now
              });
              kalshiRaw = dedupeById([...nested, ...direct]);
            } else {
              kalshiRaw = dedupeById(nested);
            }
          } catch (err) {
            warnings.push(`kalshi: ${err?.message || err}`);
          }
        })()
      : Promise.resolve()
  ]);

  const polyFiltered = sortMarkets(
    polyRaw.filter((m) => matchesMarketFilters(m, filters)),
    sortBy
  );
  const kalshiFiltered = sortMarkets(
    kalshiRaw.filter((m) => matchesMarketFilters(m, filters)),
    sortBy
  );

  let combined;
  if (interleave && platforms.length > 1) {
    combined = interleaveByVenue(polyFiltered, kalshiFiltered, limit);
  } else {
    combined = sortMarkets([...polyFiltered, ...kalshiFiltered], sortBy).slice(0, limit);
  }

  if (includeOrderbook && combined.length > 0) {
    combined = await enrichMarketsWithOrderbooks(http, combined, {
      concurrency: options.concurrency ?? 4,
      depth: options.depth ?? 10,
      now
    });
  }

  return {
    markets: combined,
    stats: {
      platforms,
      polymarketFetched: polyRaw.length,
      kalshiFetched: kalshiRaw.length,
      polymarketMatched: polyFiltered.length,
      kalshiMatched: kalshiFiltered.length,
      returned: combined.length,
      orderbooksFetched: includeOrderbook ? combined.filter((m) => Boolean(m.orderbook)).length : 0,
      httpRequests: http.stats.requests,
      warnings
    }
  };
}

/**
 * 2. List trending active events across Polymarket and/or Kalshi.
 */
export async function listTrendingEvents(options = {}, deps = {}) {
  const http = deps.http ?? createHttpClient(deps.httpOptions);
  const platforms = resolvePlatforms(options.platforms);
  const query = options.query ? String(options.query).trim().toLowerCase() : '';
  const category = options.category ? String(options.category).trim().toLowerCase() : '';
  const includeParlays = options.includeParlays === true;
  const limit = Math.max(1, Math.min(200, Number(options.limit ?? 20)));
  const kalshiPages = Math.max(1, Math.min(4, Number(options.kalshiPages ?? 1)));
  const now = deps.now ? new Date(deps.now()) : new Date();

  const warnings = [];
  let polyEvents = [];
  let kalshiEvents = [];

  await Promise.all([
    platforms.includes('polymarket')
      ? (async () => {
          try {
            if (query) {
              const res = await searchPolymarket(http, { query, limit: limit * 2, now });
              polyEvents = res.events;
            } else {
              polyEvents = await fetchPolymarketTrendingEvents(http, {
                limit: Math.min(40, Math.max(15, limit)),
                now
              });
            }
          } catch (err) {
            warnings.push(`polymarket: ${err?.message || err}`);
          }
        })()
      : Promise.resolve(),
    platforms.includes('kalshi')
      ? (async () => {
          try {
            kalshiEvents = await fetchKalshiEvents(http, {
              limit: 100,
              maxPages: kalshiPages,
              status: 'open',
              includeParlays,
              now
            });
          } catch (err) {
            warnings.push(`kalshi: ${err?.message || err}`);
          }
        })()
      : Promise.resolve()
  ]);

  const filterEvent = (ev) => {
    if (category) {
      const catHit =
        ev.category.toLowerCase().includes(category) ||
        (ev.tags || []).some((t) => t.toLowerCase().includes(category));
      if (!catHit) return false;
    }
    if (query) {
      const hay = [ev.title, ev.subtitle, ev.slug, ev.category, ...(ev.tags || []), ev.description]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      const terms = query.split(/\s+/).filter((t) => t.length >= 2);
      if (!terms.every((t) => hay.includes(t))) return false;
    }
    return true;
  };

  const sortEv = (arr) =>
    [...arr].sort(
      (a, b) =>
        b.volume24hUsd - a.volume24hUsd ||
        (b.openInterestUsd ?? 0) - (a.openInterestUsd ?? 0) ||
        b.volumeTotalUsd - a.volumeTotalUsd
    );

  const pFiltered = sortEv(polyEvents.filter(filterEvent));
  const kFiltered = sortEv(kalshiEvents.filter(filterEvent));

  const combined =
    options.interleaveVenues !== false && platforms.length > 1
      ? interleaveByVenue(pFiltered, kFiltered, limit)
      : sortEv([...pFiltered, ...kFiltered]).slice(0, limit);

  return {
    events: combined,
    stats: {
      platforms,
      polymarketEvents: pFiltered.length,
      kalshiEvents: kFiltered.length,
      returned: combined.length,
      httpRequests: http.stats.requests,
      warnings
    }
  };
}

/**
 * 3. Fetch full detail for one Polymarket or Kalshi market (+ optional live L2 orderbook & Kalshi trades).
 */
export async function getMarketDetail(options = {}, deps = {}) {
  const http = deps.http ?? createHttpClient(deps.httpOptions);
  const rawId = String(options.id ?? options.ticker ?? options.slug ?? '').trim();
  if (!rawId) {
    throw new Error('getMarketDetail requires an id (Polymarket slug/id/conditionId or Kalshi ticker)');
  }
  const venue = detectVenueFromId(rawId, options.venue);
  const includeOrderbook = options.includeOrderbook !== false;
  const includeTrades = options.includeTrades === true;
  const depth = Math.max(1, Math.min(100, Number(options.depth ?? 10)));
  const now = deps.now ? new Date(deps.now()) : new Date();

  let market = null;
  if (venue === 'kalshi') {
    market = await fetchKalshiMarketByTicker(http, rawId, { now });
  } else {
    market = await fetchPolymarketMarketById(http, rawId, { now });
  }

  if (!market) {
    return { found: false, venue, id: rawId, market: null, orderbook: null, recentTrades: [] };
  }

  let orderbook = null;
  if (includeOrderbook) {
    try {
      if (venue === 'polymarket' && market.clobTokenId) {
        orderbook = await fetchPolymarketOrderbook(http, market.clobTokenId, {
          marketId: market.marketId,
          now
        });
      } else if (venue === 'kalshi') {
        orderbook = await fetchKalshiOrderbook(http, market.ticker, { depth, now });
      }
      if (orderbook) {
        market = {
          ...market,
          bestBid: orderbook.bestBid ?? market.bestBid,
          bestAsk: orderbook.bestAsk ?? market.bestAsk,
          spread: orderbook.spreadAbs ?? market.spread,
          spreadBps: orderbook.spreadBps ?? market.spreadBps,
          orderbook
        };
      }
    } catch {
      // Keep market detail even if orderbook is empty/unavailable
    }
  }

  let recentTrades = [];
  if (includeTrades && venue === 'kalshi') {
    try {
      recentTrades = await fetchKalshiTrades(http, market.ticker, {
        limit: Number(options.tradesLimit ?? 20)
      });
    } catch {
      recentTrades = [];
    }
  }

  return {
    found: true,
    venue,
    id: market.id,
    market,
    orderbook,
    recentTrades
  };
}

/**
 * 4. Fetch live L2 orderbook depth, spread bps, top-5 USD depth, and $1,000 slippage
 * from Polymarket CLOB or Kalshi Trade API v2.
 */
export async function getOrderbookDepth(options = {}, deps = {}) {
  const http = deps.http ?? createHttpClient(deps.httpOptions);
  const rawId = String(options.marketId ?? options.ticker ?? options.id ?? options.tokenId ?? '').trim();
  if (!rawId) {
    throw new Error('getOrderbookDepth requires marketId/ticker (Kalshi) or tokenId/slug (Polymarket)');
  }
  const venue = detectVenueFromId(rawId, options.venue);
  const depth = Math.max(1, Math.min(100, Number(options.depth ?? 10)));
  const now = deps.now ? new Date(deps.now()) : new Date();

  if (venue === 'kalshi') {
    return fetchKalshiOrderbook(http, rawId, { depth, now });
  }

  // For Polymarket: if caller passed a long numeric CLOB token_id directly (20+ digits), query CLOB directly;
  // otherwise resolve the market via Gamma first to obtain `clobTokenId`.
  let tokenId = options.tokenId ? String(options.tokenId).trim() : null;
  let marketId = rawId;
  if (!tokenId) {
    if (/^\d{20,}$/.test(rawId)) {
      tokenId = rawId;
    } else {
      const market = await fetchPolymarketMarketById(http, rawId, { now });
      if (!market) {
        throw new Error(`Polymarket market not found: ${rawId}`);
      }
      if (!market.clobTokenId) {
        throw new Error(`Polymarket market "${market.ticker}" has no active CLOB tokenId`);
      }
      tokenId = market.clobTokenId;
      marketId = market.marketId;
    }
  }

  return fetchPolymarketOrderbook(http, tokenId, { marketId, now });
}

/**
 * 5. Deterministic cross-venue Polymarket <-> Kalshi arbitrage & spread radar.
 */
export async function findCrossVenueSpreads(options = {}, deps = {}) {
  const http = deps.http ?? createHttpClient(deps.httpOptions);
  const query = options.query ? String(options.query).trim() : '';
  const category = options.category ? String(options.category).trim() : '';
  const minConfidence = Math.max(0.1, Math.min(1, Number(options.minConfidence ?? 0.45)));
  const minSpreadGapPct = Math.max(0, Number(options.minSpreadGapPct ?? 0));
  const limit = Math.max(1, Math.min(200, Number(options.limit ?? 25)));
  const includeParlays = options.includeParlays === true;
  const enrichOrderbooks = options.enrichOrderbooks === true;
  const kalshiPages = Math.max(1, Math.min(4, Number(options.kalshiPages ?? 1)));
  const now = deps.now ? new Date(deps.now()) : new Date();

  const warnings = [];
  let polyPool = [];
  let kalshiPool = [];

  await Promise.all([
    (async () => {
      try {
        if (query) {
          const res = await searchPolymarket(http, { query, limit: 120, now });
          polyPool = res.markets;
        } else {
          // Bounded high-liquidity pool keeps peak RSS well under 160 MB even in 256 MB containers
          const [events, markets] = await Promise.all([
            fetchPolymarketTrendingEvents(http, { limit: 15, now }),
            fetchPolymarketMarkets(http, { limit: 100, now })
          ]);
          polyPool = dedupeById([...events.flatMap((e) => e.markets.slice(0, 8)), ...markets]);
        }
      } catch (err) {
        warnings.push(`polymarket: ${err?.message || err}`);
      }
    })(),
    (async () => {
      try {
        const events = await fetchKalshiEvents(http, {
          limit: 100,
          maxPages: kalshiPages,
          status: 'open',
          includeParlays,
          now
        });
        kalshiPool = dedupeById(events.flatMap((e) => e.markets.slice(0, 8)));
      } catch (err) {
        warnings.push(`kalshi: ${err?.message || err}`);
      }
    })()
  ]);

  const filters = { query, category, minVolume24hUsd: 0, minLiquidityUsd: 0, includeParlays };
  const filteredPoly = polyPool.filter((m) => matchesMarketFilters(m, { ...filters, query: '' }));
  const filteredKalshi = kalshiPool.filter((m) => matchesMarketFilters(m, filters));

  // If query is set, also keep Polymarket markets matching query (or all from /public-search)
  const polyForMatch = query
    ? polyPool.filter((m) => matchesMarketFilters(m, { ...filters, query: '' }))
    : filteredPoly;

  let spreads = findCrossVenueArbitrage(polyForMatch, filteredKalshi, {
    minConfidence,
    minSpreadGapPct,
    limit,
    now
  });

  // Optional live L2 orderbook enrichment for top matched pairs -> upgrades mid_indicative to executable_ask
  if (enrichOrderbooks && spreads.length > 0) {
    const polyMap = new Map(polyForMatch.map((m) => [m.id, m]));
    const kalshiMap = new Map(filteredKalshi.map((m) => [m.id, m]));
    const topSlice = spreads.slice(0, Math.min(10, spreads.length));

    const enrichedTop = await mapWithConcurrency(topSlice, 3, async (sp) => {
      const pMarket = polyMap.get(sp.polymarket.id);
      const kMarket = kalshiMap.get(sp.kalshi.id);
      if (!pMarket || !kMarket) return sp;

      const [pBook, kBook] = await Promise.all([
        pMarket.clobTokenId
          ? fetchPolymarketOrderbook(http, pMarket.clobTokenId, { marketId: pMarket.marketId, now }).catch(() => null)
          : Promise.resolve(null),
        fetchKalshiOrderbook(http, kMarket.ticker, { depth: 5, now }).catch(() => null)
      ]);

      const updatedPoly = pBook
        ? { ...pMarket, bestBid: pBook.bestBid ?? pMarket.bestBid, bestAsk: pBook.bestAsk ?? pMarket.bestAsk, orderbook: pBook }
        : pMarket;
      const updatedKalshi = kBook
        ? { ...kMarket, bestBid: kBook.bestBid ?? kMarket.bestBid, bestAsk: kBook.bestAsk ?? kMarket.bestAsk, orderbook: kBook }
        : kMarket;

      const matchMeta = scoreCrossVenueMatch(updatedPoly, updatedKalshi);
      return computeCrossVenueSpread(updatedPoly, updatedKalshi, matchMeta, { now }) || sp;
    });

    spreads = [...enrichedTop, ...spreads.slice(topSlice.length)];
  }

  return {
    spreads,
    stats: {
      polymarketCandidates: polyForMatch.length,
      kalshiCandidates: filteredKalshi.length,
      matchedPairs: spreads.length,
      executableArbCount: spreads.filter((s) => s.arbitrageSignal === 'EXECUTABLE_ARB').length,
      divergenceCount: spreads.filter((s) => s.arbitrageSignal === 'PRICE_DIVERGENCE').length,
      minConfidence,
      minSpreadGapPct,
      httpRequests: http.stats.requests,
      warnings
    }
  };
}
