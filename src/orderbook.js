/**
 * Unified L2 Orderbook Normalizer & Microstructure Analytics Engine.
 *
 * Converts BOTH:
 *  - Polymarket CLOB `/book?token_id=...` (`bids: [{ price, size }]`, `asks: [{ price, size }]`)
 *  - Kalshi Trade API v2 `/markets/{ticker}/orderbook` (`orderbook_fp: { yes_dollars, no_dollars }`)
 * into ONE identical `UnifiedOrderbookSchema` with:
 *  - Strictly sorted YES bids (descending) and YES asks (ascending)
 *  - Exact Kalshi NO-bid -> YES-ask inversion (`yesAsk = round4(1 - noBid)`)
 *  - Notional spread in basis points of $1.00 contract face value (`(bestAsk - bestBid) * 10000`)
 *  - Top-5 and total USD depth on both sides
 *  - Deterministic `$1,000` VWAP slippage & fill-percentage simulation
 */

export function round2(n) {
  return Math.round(n * 100) / 100;
}

export function round4(n) {
  return Math.round(n * 10_000) / 10_000;
}

function parseFinite(val) {
  if (val === null || val === undefined || val === '') return null;
  const num = typeof val === 'number' ? val : Number(String(val).trim());
  return Number.isFinite(num) ? num : null;
}

function toTimestampIso(rawTs, now) {
  if (rawTs !== null && rawTs !== undefined && rawTs !== '') {
    if (typeof rawTs === 'number' && Number.isFinite(rawTs)) {
      const ms = rawTs > 1e12 ? rawTs : rawTs * 1000;
      return new Date(ms).toISOString();
    }
    const str = String(rawTs).trim();
    if (/^\d{10,13}$/.test(str)) {
      const num = Number(str);
      const ms = num > 1e12 ? num : num * 1000;
      return new Date(ms).toISOString();
    }
    const parsed = Date.parse(str);
    if (Number.isFinite(parsed)) {
      return new Date(parsed).toISOString();
    }
  }
  return (now instanceof Date ? now : new Date()).toISOString();
}

/**
 * Simulate executing a `$targetUsd` notional market order against sorted orderbook levels.
 *
 * - For `side === 'buy'` (hitting `yesAsks`, sorted ASC):
 *   Walks asks from lowest price upward until `targetUsd` of USD capital is spent.
 *   `slippageBps = max(0, (vwap - refPrice) * 10000)` where `refPrice = midPrice ?? bestAsk`.
 * - For `side === 'sell'` (hitting `yesBids`, sorted DESC):
 *   Walks bids from highest price downward until `targetUsd` of USD notional is realized.
 *   `slippageBps = max(0, (refPrice - vwap) * 10000)` where `refPrice = midPrice ?? bestBid`.
 *
 * @param {Array<{ price: number, size: number, notionalUsd: number }>} levels
 * @param {number|null} midPrice
 * @param {'buy'|'sell'} side
 * @param {number} [targetUsd=1000]
 */
export function simulateOrderbookSide(levels, midPrice, side, targetUsd = 1000) {
  if (!Array.isArray(levels) || levels.length === 0 || targetUsd <= 0) {
    return {
      avgPrice: null,
      slippageBps: null,
      filledUsd: 0,
      fillPct: 0
    };
  }

  let remainingUsd = targetUsd;
  let totalShares = 0;
  let filledUsd = 0;

  for (const lvl of levels) {
    if (remainingUsd <= 1e-9) break;
    if (lvl.price <= 0 || lvl.size <= 0) continue;
    const levelUsd = lvl.price * lvl.size;
    if (levelUsd >= remainingUsd) {
      const shares = remainingUsd / lvl.price;
      totalShares += shares;
      filledUsd += remainingUsd;
      remainingUsd = 0;
      break;
    } else {
      totalShares += lvl.size;
      filledUsd += levelUsd;
      remainingUsd -= levelUsd;
    }
  }

  if (totalShares <= 0 || filledUsd <= 0) {
    return {
      avgPrice: null,
      slippageBps: null,
      filledUsd: 0,
      fillPct: 0
    };
  }

  const avgPrice = round4(filledUsd / totalShares);
  const fillPct = round2(Math.min(100, (filledUsd / targetUsd) * 100));
  const bestPrice = levels[0].price;
  const refPrice = midPrice !== null && midPrice !== undefined ? midPrice : bestPrice;
  const rawSlip = side === 'buy' ? avgPrice - refPrice : refPrice - avgPrice;
  const slippageBps = round2(Math.max(0, rawSlip * 10_000));

  return {
    avgPrice,
    slippageBps,
    filledUsd: round2(filledUsd),
    fillPct
  };
}

/**
 * Compute `$1,000` (or custom USD size) two-sided execution slippage across YES asks and YES bids.
 *
 * @param {Array<{ price: number, size: number, notionalUsd: number }>} yesBids
 * @param {Array<{ price: number, size: number, notionalUsd: number }>} yesAsks
 * @param {number|null} midPrice
 * @param {number} [targetUsd=1000]
 */
export function computeSlippageEstimate(yesBids, yesAsks, midPrice, targetUsd = 1000) {
  const buy = simulateOrderbookSide(yesAsks, midPrice, 'buy', targetUsd);
  const sell = simulateOrderbookSide(yesBids, midPrice, 'sell', targetUsd);
  return {
    targetUsd,
    buyYesAvgPrice: buy.avgPrice,
    buyYesSlippageBps: buy.slippageBps,
    buyYesFilledUsd: buy.filledUsd,
    buyYesFillPct: buy.fillPct,
    sellYesAvgPrice: sell.avgPrice,
    sellYesSlippageBps: sell.slippageBps,
    sellYesFilledUsd: sell.filledUsd,
    sellYesFillPct: sell.fillPct
  };
}

/**
 * Aggregate normalized bid/ask levels into a complete `UnifiedOrderbookSchema` object.
 */
export function buildUnifiedOrderbook({
  venue,
  marketId,
  tokenId = null,
  timestampIso,
  rawYesBids = [],
  rawYesAsks = [],
  tickSize = null,
  minOrderSize = null,
  lastTradePrice = null,
  slippageTargetUsd = 1000
}) {
  // Collapse duplicate price levels cleanly before sorting
  const collapseLevels = (entries, sortDesc) => {
    const byPrice = new Map();
    for (const entry of entries) {
      const price = round4(entry.price);
      const size = entry.size;
      if (!Number.isFinite(price) || !Number.isFinite(size) || price < 0 || price > 1 || size <= 0) {
        continue;
      }
      byPrice.set(price, (byPrice.get(price) || 0) + size);
    }
    const levels = [];
    for (const [price, size] of byPrice.entries()) {
      const cleanSize = round4(size);
      levels.push({
        price,
        size: cleanSize,
        notionalUsd: round2(price * cleanSize)
      });
    }
    levels.sort((a, b) => (sortDesc ? b.price - a.price : a.price - b.price));
    return levels;
  };

  const yesBids = collapseLevels(rawYesBids, true);
  const yesAsks = collapseLevels(rawYesAsks, false);

  const bestBid = yesBids.length > 0 ? yesBids[0].price : null;
  const bestAsk = yesAsks.length > 0 ? yesAsks[0].price : null;

  let midPrice = null;
  let spreadAbs = null;
  let spreadBps = null;

  if (bestBid !== null && bestAsk !== null) {
    midPrice = round4((bestBid + bestAsk) / 2);
    const diff = Math.max(0, bestAsk - bestBid);
    spreadAbs = round4(diff);
    spreadBps = round2(diff * 10_000);
  } else if (bestBid !== null) {
    midPrice = bestBid;
  } else if (bestAsk !== null) {
    midPrice = bestAsk;
  }

  const sumUsd = (levels, n = levels.length) =>
    round2(levels.slice(0, n).reduce((acc, lvl) => acc + lvl.price * lvl.size, 0));

  const top5BidDepthUsd = sumUsd(yesBids, 5);
  const top5AskDepthUsd = sumUsd(yesAsks, 5);
  const totalBidDepthUsd = sumUsd(yesBids);
  const totalAskDepthUsd = sumUsd(yesAsks);

  const slippage1kUsd = computeSlippageEstimate(yesBids, yesAsks, midPrice, slippageTargetUsd);

  return {
    venue,
    marketId: String(marketId),
    tokenId: tokenId ? String(tokenId) : null,
    timestampIso,
    yesBids,
    yesAsks,
    bestBid,
    bestAsk,
    midPrice,
    spreadAbs,
    spreadBps,
    top5BidDepthUsd,
    top5AskDepthUsd,
    totalBidDepthUsd,
    totalAskDepthUsd,
    tickSize: tickSize !== null && tickSize > 0 ? tickSize : null,
    minOrderSize: minOrderSize !== null && minOrderSize >= 0 ? minOrderSize : null,
    lastTradePrice: lastTradePrice !== null && lastTradePrice >= 0 && lastTradePrice <= 1 ? round4(lastTradePrice) : null,
    slippage1kUsd
  };
}

/**
 * Normalize a Polymarket CLOB `/book?token_id=...` JSON payload.
 * Note: Polymarket CLOB frequently returns bids sorted ascending (0.001 first, best bid last);
 * `buildUnifiedOrderbook` strictly sorts `yesBids` DESC and `yesAsks` ASC.
 *
 * @param {object} rawBook
 * @param {{ marketId?: string, tokenId?: string, now?: Date }} [options]
 */
export function normalizePolymarketOrderbook(rawBook, { marketId, tokenId, now } = {}) {
  const book = rawBook && typeof rawBook === 'object' ? rawBook : {};
  const rawBids = Array.isArray(book.bids) ? book.bids : [];
  const rawAsks = Array.isArray(book.asks) ? book.asks : [];

  const yesBids = [];
  for (const row of rawBids) {
    const price = parseFinite(row?.price);
    const size = parseFinite(row?.size);
    if (price !== null && size !== null && size > 0) {
      yesBids.push({ price, size });
    }
  }

  const yesAsks = [];
  for (const row of rawAsks) {
    const price = parseFinite(row?.price);
    const size = parseFinite(row?.size);
    if (price !== null && size !== null && size > 0) {
      yesAsks.push({ price, size });
    }
  }

  return buildUnifiedOrderbook({
    venue: 'polymarket',
    marketId: String(marketId || book.market || book.asset_id || tokenId || 'unknown'),
    tokenId: tokenId || book.asset_id || null,
    timestampIso: toTimestampIso(book.timestamp, now),
    rawYesBids: yesBids,
    rawYesAsks: yesAsks,
    tickSize: parseFinite(book.tick_size),
    minOrderSize: parseFinite(book.min_order_size),
    lastTradePrice: parseFinite(book.last_trade_price)
  });
}

/**
 * Normalize a Kalshi Trade API v2 `/markets/{ticker}/orderbook` JSON payload.
 *
 * CRITICAL KALSHI ORDERBOOK MATH:
 *  - `orderbook_fp.yes_dollars`: `[[priceStr, qtyStr], ...]` -> YES bids (sorted DESC).
 *  - `orderbook_fp.no_dollars`:  `[[priceStr, qtyStr], ...]` -> NO bids.
 *    A NO bid at price `p` is an executable YES ask at price `round4(1 - p)` with the same contract quantity!
 *  - Gracefully falls back to legacy cent arrays (`orderbook.yes` / `orderbook.no`) if encountered.
 *
 * @param {object} rawResponse
 * @param {{ marketId: string, now?: Date }} options
 */
export function normalizeKalshiOrderbook(rawResponse, { marketId, now } = {}) {
  const root = rawResponse && typeof rawResponse === 'object' ? rawResponse : {};
  const fpBook = root.orderbook_fp && typeof root.orderbook_fp === 'object' ? root.orderbook_fp : null;
  const legacyBook = root.orderbook && typeof root.orderbook === 'object' ? root.orderbook : null;

  const yesBids = [];
  const yesAsks = [];

  if (fpBook) {
    const rawYes = Array.isArray(fpBook.yes_dollars) ? fpBook.yes_dollars : [];
    const rawNo = Array.isArray(fpBook.no_dollars) ? fpBook.no_dollars : [];

    for (const pair of rawYes) {
      if (!Array.isArray(pair) || pair.length < 2) continue;
      const price = parseFinite(pair[0]);
      const size = parseFinite(pair[1]);
      if (price !== null && size !== null && size > 0 && price >= 0 && price <= 1) {
        yesBids.push({ price, size });
      }
    }

    for (const pair of rawNo) {
      if (!Array.isArray(pair) || pair.length < 2) continue;
      const noBidPrice = parseFinite(pair[0]);
      const size = parseFinite(pair[1]);
      if (noBidPrice !== null && size !== null && size > 0 && noBidPrice >= 0 && noBidPrice <= 1) {
        const yesAskPrice = round4(1 - noBidPrice);
        if (yesAskPrice >= 0 && yesAskPrice <= 1) {
          yesAsks.push({ price: yesAskPrice, size });
        }
      }
    }
  } else if (legacyBook) {
    const rawYes = Array.isArray(legacyBook.yes) ? legacyBook.yes : [];
    const rawNo = Array.isArray(legacyBook.no) ? legacyBook.no : [];

    for (const pair of rawYes) {
      if (!Array.isArray(pair) || pair.length < 2) continue;
      const cents = parseFinite(pair[0]);
      const size = parseFinite(pair[1]);
      if (cents !== null && size !== null && size > 0) {
        const price = round4(cents / 100);
        if (price >= 0 && price <= 1) yesBids.push({ price, size });
      }
    }

    for (const pair of rawNo) {
      if (!Array.isArray(pair) || pair.length < 2) continue;
      const noCents = parseFinite(pair[0]);
      const size = parseFinite(pair[1]);
      if (noCents !== null && size !== null && size > 0) {
        const yesAskPrice = round4(1 - noCents / 100);
        if (yesAskPrice >= 0 && yesAskPrice <= 1) yesAsks.push({ price: yesAskPrice, size });
      }
    }
  }

  return buildUnifiedOrderbook({
    venue: 'kalshi',
    marketId: String(marketId || 'unknown'),
    tokenId: null,
    timestampIso: toTimestampIso(null, now),
    rawYesBids: yesBids,
    rawYesAsks: yesAsks,
    tickSize: 0.01,
    minOrderSize: 1,
    lastTradePrice: null
  });
}
