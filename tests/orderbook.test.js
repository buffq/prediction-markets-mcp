import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  UnifiedOrderbookSchema,
  buildUnifiedOrderbook,
  computeSlippageEstimate,
  createHttpClient,
  fetchKalshiOrderbook,
  fetchPolymarketOrderbook,
  normalizeKalshiOrderbook,
  normalizePolymarketOrderbook,
  simulateOrderbookSide
} from '../src/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const loadFixture = (name) =>
  JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8'));

describe('Unified L2 Orderbook Engine & $1,000 Slippage Math', () => {
  it('sorts Polymarket CLOB bids DESCENDING (0.999 best bid, NOT 0.001!) on poly_clob_book.json', () => {
    const raw = loadFixture('poly_clob_book.json');
    const book = normalizePolymarketOrderbook(raw, { marketId: raw.market });
    assert.equal(UnifiedOrderbookSchema.safeParse(book).success, true);
    assert.equal(book.venue, 'polymarket');
    assert.equal(book.bestBid, 0.999);
    assert.equal(book.bestAsk, null);
    assert.equal(book.yesBids[0].price, 0.999);
    assert.equal(book.yesBids[1].price, 0.995);
    assert.equal(book.yesBids[book.yesBids.length - 1].price, 0.001);
    assert.ok(book.top5BidDepthUsd > 600_000);
    assert.equal(book.tickSize, 0.001);
    assert.equal(book.minOrderSize, 5);
    assert.equal(book.lastTradePrice, 0.999);
    assert.equal(book.slippage1kUsd.sellYesFillPct, 100);
    assert.equal(book.slippage1kUsd.sellYesSlippageBps, 0);
    assert.equal(book.slippage1kUsd.buyYesFillPct, 0);
  });

  it('inverts Kalshi NO bids -> YES asks (1 - p) accurately on kalshi_orderbook_liquid.json', () => {
    const raw = loadFixture('kalshi_orderbook_liquid.json');
    const book = normalizeKalshiOrderbook(raw, { marketId: 'KXLIQUID-TEST' });
    assert.equal(UnifiedOrderbookSchema.safeParse(book).success, true);
    assert.equal(book.venue, 'kalshi');
    assert.equal(book.marketId, 'KXLIQUID-TEST');

    // YES bids sorted DESC: 0.02 (3965), 0.01 (2841)
    assert.deepEqual(
      book.yesBids.map((l) => [l.price, l.size]),
      [
        [0.02, 3965],
        [0.01, 2841]
      ]
    );

    // NO bids [0.92..0.97] -> YES asks sorted ASC: 0.03 (5951), 0.04 (589.1), 0.05 (5697), 0.06 (100), 0.08 (5)
    assert.deepEqual(
      book.yesAsks.map((l) => [l.price, l.size]),
      [
        [0.03, 5951],
        [0.04, 589.1],
        [0.05, 5697],
        [0.06, 100],
        [0.08, 5]
      ]
    );

    assert.equal(book.bestBid, 0.02);
    assert.equal(book.bestAsk, 0.03);
    assert.equal(book.midPrice, 0.025);
    assert.equal(book.spreadAbs, 0.01);
    assert.equal(book.spreadBps, 100);

    // Depth check: bids = 0.02*3965 + 0.01*2841 = 79.30 + 28.41 = 107.71
    assert.equal(book.top5BidDepthUsd, 107.71);
    assert.equal(book.totalBidDepthUsd, 107.71);

    // Asks = 0.03*5951 + 0.04*589.1 + 0.05*5697 + 0.06*100 + 0.08*5 = 178.53 + 23.564 + 284.85 + 6 + 0.4 = 493.344 -> 493.34
    assert.equal(book.top5AskDepthUsd, 493.34);
    assert.equal(book.totalAskDepthUsd, 493.34);

    // $1,000 market buy only fills $493.34 (49.33% fill!)
    assert.equal(book.slippage1kUsd.buyYesFilledUsd, 493.34);
    assert.equal(book.slippage1kUsd.buyYesFillPct, 49.33);
    assert.ok(book.slippage1kUsd.buyYesSlippageBps > 0);
  });

  it('handles empty Kalshi orderbook kalshi_orderbook.json without NaN or errors', () => {
    const raw = loadFixture('kalshi_orderbook.json');
    const book = normalizeKalshiOrderbook(raw, { marketId: 'KXEMPTY-1' });
    assert.equal(UnifiedOrderbookSchema.safeParse(book).success, true);
    assert.equal(book.bestBid, null);
    assert.equal(book.bestAsk, null);
    assert.equal(book.midPrice, null);
    assert.equal(book.spreadAbs, null);
    assert.equal(book.spreadBps, null);
    assert.equal(book.top5BidDepthUsd, 0);
    assert.equal(book.top5AskDepthUsd, 0);
    assert.equal(book.slippage1kUsd.buyYesFillPct, 0);
    assert.equal(book.slippage1kUsd.sellYesFillPct, 0);
  });

  it('supports legacy Kalshi cent orderbook arrays as fallback', () => {
    const book = normalizeKalshiOrderbook(
      {
        orderbook: {
          yes: [
            [45, 1000],
            [48, 2000]
          ],
          no: [
            [49, 1500],
            [46, 2500]
          ]
        }
      },
      { marketId: 'KXLEGACY-1' }
    );
    assert.equal(book.bestBid, 0.48);
    assert.equal(book.bestAsk, 0.51); // 1 - 0.49
    assert.equal(book.midPrice, 0.495);
    assert.equal(book.spreadBps, 300);
    assert.equal(UnifiedOrderbookSchema.safeParse(book).success, true);
  });

  it('computes exact multi-level $1,000 VWAP buy slippage across two ask levels', () => {
    // Level 1: price 0.50, size 1000 -> $500 notional (1000 shares)
    // Level 2: price 0.55, size 2000 -> $1100 notional -> need remaining $500 -> 500/0.55 = 909.0909 shares
    // Total shares = 1909.0909, total spent = $1000 -> VWAP = 1000 / 1909.0909 = 0.5238
    // Mid = 0.49 -> slippage = (0.5238 - 0.49) * 10000 = 338 bps
    const asks = [
      { price: 0.5, size: 1000, notionalUsd: 500 },
      { price: 0.55, size: 2000, notionalUsd: 1100 }
    ];
    const sim = simulateOrderbookSide(asks, 0.49, 'buy', 1000);
    assert.equal(sim.filledUsd, 1000);
    assert.equal(sim.fillPct, 100);
    assert.equal(sim.avgPrice, 0.5238);
    assert.equal(sim.slippageBps, 338);
  });

  it('computes exact multi-level $1,000 VWAP sell slippage across two bid levels', () => {
    // Level 1: price 0.50, size 1000 -> $500 notional (1000 shares)
    // Level 2: price 0.45, size 2000 -> need $500 -> 500/0.45 = 1111.1111 shares
    // Total shares = 2111.1111 -> VWAP = 1000 / 2111.1111 = 0.4737
    // Mid = 0.51 -> slippage = (0.51 - 0.4737) * 10000 = 363 bps
    const bids = [
      { price: 0.5, size: 1000, notionalUsd: 500 },
      { price: 0.45, size: 2000, notionalUsd: 900 }
    ];
    const sim = simulateOrderbookSide(bids, 0.51, 'sell', 1000);
    assert.equal(sim.filledUsd, 1000);
    assert.equal(sim.fillPct, 100);
    assert.equal(sim.avgPrice, 0.4737);
    assert.equal(sim.slippageBps, 363);
  });

  it('collapses duplicate price levels and filters invalid negative/zero entries', () => {
    const book = buildUnifiedOrderbook({
      venue: 'polymarket',
      marketId: 'dup-test',
      timestampIso: new Date().toISOString(),
      rawYesBids: [
        { price: 0.6, size: 100 },
        { price: 0.6, size: 250 },
        { price: -0.1, size: 50 },
        { price: 0.5, size: 0 }
      ],
      rawYesAsks: [
        { price: 0.62, size: 500 },
        { price: 1.2, size: 100 }
      ]
    });
    assert.equal(book.yesBids.length, 1);
    assert.equal(book.yesBids[0].size, 350);
    assert.equal(book.yesAsks.length, 1);
    assert.equal(book.spreadBps, 200);
  });

  it('separates top5 depth from total depth when book has >5 levels', () => {
    const bids = Array.from({ length: 8 }, (_, i) => ({
      price: Number((0.5 - i * 0.01).toFixed(2)),
      size: 100
    }));
    const book = buildUnifiedOrderbook({
      venue: 'polymarket',
      marketId: 'depth-8',
      timestampIso: new Date().toISOString(),
      rawYesBids: bids,
      rawYesAsks: [{ price: 0.52, size: 1000 }]
    });
    assert.ok(book.totalBidDepthUsd > book.top5BidDepthUsd);
    assert.equal(book.yesBids.length, 8);
  });

  it('fetchPolymarketOrderbook calls CLOB /book?token_id= and normalizes response', async () => {
    const raw = loadFixture('poly_clob_book.json');
    let requested = '';
    const http = createHttpClient({
      fetchImpl: async (url) => {
        requested = url;
        return new Response(JSON.stringify(raw), { status: 200 });
      }
    });
    const book = await fetchPolymarketOrderbook(http, raw.asset_id, { marketId: '7735943' });
    assert.ok(requested.includes('clob.polymarket.com/book?token_id='));
    assert.equal(book.bestBid, 0.999);
    assert.equal(book.marketId, '7735943');
  });

  it('fetchKalshiOrderbook calls /markets/{ticker}/orderbook?depth= and normalizes response', async () => {
    const raw = loadFixture('kalshi_orderbook_liquid.json');
    let requested = '';
    const http = createHttpClient({
      fetchImpl: async (url) => {
        requested = url;
        return new Response(JSON.stringify(raw), { status: 200 });
      }
    });
    const book = await fetchKalshiOrderbook(http, 'KXELONMARS-99', { depth: 15 });
    assert.ok(requested.includes('/markets/KXELONMARS-99/orderbook?depth=15'));
    assert.equal(book.bestBid, 0.02);
    assert.equal(book.bestAsk, 0.03);
  });

  it('computeSlippageEstimate returns zeroed fields cleanly for empty levels', () => {
    const est = computeSlippageEstimate([], [], null, 1000);
    assert.equal(est.buyYesAvgPrice, null);
    assert.equal(est.buyYesSlippageBps, null);
    assert.equal(est.sellYesAvgPrice, null);
    assert.equal(est.sellYesFillPct, 0);
  });
});
