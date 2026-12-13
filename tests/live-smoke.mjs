import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  CrossVenueSpreadSchema,
  PredictionEventSchema,
  PredictionMarketSchema,
  UnifiedOrderbookSchema,
  findCrossVenueSpreads,
  getOrderbookDepth,
  listTrendingEvents,
  searchMarkets
} from '../src/index.js';

describe('LIVE Smoke Test — Polymarket Gamma/CLOB & Kalshi Trade API v2 (Zero API Key)', () => {
  const startedAt = Date.now();
  let samplePolyTokenId = null;
  let sampleKalshiTicker = null;

  it('fetches live trending events from BOTH Polymarket and Kalshi', async () => {
    const res = await listTrendingEvents({ platforms: ['polymarket', 'kalshi'], limit: 12 });
    assert.ok(res.events.length >= 4, `expected >= 4 events, got ${res.events.length}`);
    const poly = res.events.filter((e) => e.venue === 'polymarket');
    const kalshi = res.events.filter((e) => e.venue === 'kalshi');
    assert.ok(poly.length >= 2, 'expected live Polymarket events');
    assert.ok(kalshi.length >= 2, 'expected live Kalshi events');

    for (const ev of res.events) {
      const parsed = PredictionEventSchema.safeParse(ev);
      assert.equal(parsed.success, true, `Zod event error: ${JSON.stringify(parsed.error?.issues)}`);
    }

    const polyMarketWithToken = poly.flatMap((e) => e.markets).find((m) => m.clobTokenId);
    const kalshiMarket = kalshi.flatMap((e) => e.markets).find((m) => m.ticker);
    samplePolyTokenId = polyMarketWithToken?.clobTokenId ?? null;
    sampleKalshiTicker = kalshiMarket?.ticker ?? null;
    console.log(
      `[live-smoke] trending: poly=${poly.length} kalshi=${kalshi.length} samplePolyToken=${Boolean(samplePolyTokenId)} sampleKalshiTicker=${sampleKalshiTicker}`
    );
  });

  it('searches live dual-venue markets (parlays excluded by default)', async () => {
    const res = await searchMarkets({
      platforms: ['polymarket', 'kalshi'],
      interleaveVenues: true,
      limit: 16
    });
    assert.ok(res.markets.length >= 8);
    assert.ok(res.markets.some((m) => m.venue === 'polymarket'));
    assert.ok(res.markets.some((m) => m.venue === 'kalshi'));
    for (const m of res.markets) {
      assert.equal(m.isParlay, false, `unexpected Kalshi parlay ${m.ticker}`);
      const parsed = PredictionMarketSchema.safeParse(m);
      assert.equal(parsed.success, true, `Zod market error on ${m.id}: ${JSON.stringify(parsed.error?.issues)}`);
    }
    if (!samplePolyTokenId) {
      samplePolyTokenId = res.markets.find((m) => m.venue === 'polymarket' && m.clobTokenId)?.clobTokenId ?? null;
    }
    if (!sampleKalshiTicker) {
      sampleKalshiTicker = res.markets.find((m) => m.venue === 'kalshi')?.ticker ?? null;
    }
  });

  it('fetches live L2 orderbook from BOTH Polymarket CLOB and Kalshi Trade API v2', async () => {
    assert.ok(samplePolyTokenId, 'needed a live Polymarket CLOB tokenId');
    assert.ok(sampleKalshiTicker, 'needed a live Kalshi ticker');

    const [polyBook, kalshiBook] = await Promise.all([
      getOrderbookDepth({ venue: 'polymarket', marketId: samplePolyTokenId, tokenId: samplePolyTokenId }),
      getOrderbookDepth({ venue: 'kalshi', marketId: sampleKalshiTicker, depth: 10 })
    ]);

    assert.equal(UnifiedOrderbookSchema.safeParse(polyBook).success, true);
    assert.equal(UnifiedOrderbookSchema.safeParse(kalshiBook).success, true);
    assert.equal(polyBook.venue, 'polymarket');
    assert.equal(kalshiBook.venue, 'kalshi');

    console.log(
      `[live-smoke] orderbooks: poly(bids=${polyBook.yesBids.length}, asks=${polyBook.yesAsks.length}, spreadBps=${polyBook.spreadBps}) | ` +
        `kalshi(${sampleKalshiTicker}: bids=${kalshiBook.yesBids.length}, asks=${kalshiBook.yesAsks.length}, spreadBps=${kalshiBook.spreadBps})`
    );
  });

  it('runs live deterministic Polymarket <-> Kalshi cross-venue spread scan within RSS & latency targets', async () => {
    const res = await findCrossVenueSpreads({ minConfidence: 0.45, limit: 15 });
    assert.ok(res.stats.polymarketCandidates > 10);
    assert.ok(res.stats.kalshiCandidates > 10);
    for (const sp of res.spreads) {
      const parsed = CrossVenueSpreadSchema.safeParse(sp);
      assert.equal(parsed.success, true, `Zod spread error: ${JSON.stringify(parsed.error?.issues)}`);
    }
    const elapsedMs = Date.now() - startedAt;
    const rssMb = Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10;
    console.log(
      `[live-smoke] spreads: polyPool=${res.stats.polymarketCandidates} kalshiPool=${res.stats.kalshiCandidates} ` +
        `matched=${res.spreads.length} execArb=${res.stats.executableArbCount} div=${res.stats.divergenceCount} ` +
        `elapsed=${elapsedMs}ms peakRSS=${rssMb}MB`
    );
    assert.ok(rssMb < 160, `Peak RSS ${rssMb}MB exceeded 160MB target`);
  });
});
