import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';

import {
  CrossVenueSpreadSchema,
  PredictionMarketSchema,
  UnifiedOrderbookSchema,
  buildUnifiedOrderbook,
  computeCrossVenueSpread,
  describeSchemaError,
  extractThresholds,
  findCrossVenueArbitrage,
  formatRowsAsMarkdown,
  formatRowsAsTable,
  isKalshiParlay,
  normalizeCategory,
  normalizeKalshiMarket,
  normalizePolymarketMarket,
  parseKalshiDollars,
  parseKalshiFp,
  resolvePlatforms,
  round2,
  round4,
  runCli,
  scoreCrossVenueMatch,
  simulateOrderbookSide,
  startMcpServer
} from '../src/index.js';

describe('Schema Contracts, Edge Cases & Stdio Framing (45+ deterministic checks)', () => {
  const thresholdCases = [
    ['$50k target', '$50k', 'usd', 50_000],
    ['$1.5M volume', '$1.5M', 'usd', 1_500_000],
    ['$2 billion cap', '$2 billion', 'usd', 2_000_000_000],
    ['$4,500 gold', '$4,500', 'usd', 4500],
    ['75 bps cut', '75 bps', 'bps', 75],
    ['100 basis points', '100 basis points', 'bps', 100],
    ['50+ bps cut', '50+ bps', 'bps', 50],
    ['4.25% rate', '4.25%', 'pct', 4.25],
    ['0.5% GDP', '0.5%', 'pct', 0.5],
    ['1.5°C warming', '1.5°C', 'deg', 1.5]
  ];
  for (const [label, text, expectedType, expectedValue] of thresholdCases) {
    it(`extractThresholds parses ${label}`, () => {
      const res = extractThresholds(text);
      assert.equal(res.length, 1);
      assert.equal(res[0].type, expectedType);
      assert.equal(res[0].value, expectedValue);
    });
  }

  const venueCases = [
    ['all -> both', 'all', ['polymarket', 'kalshi']],
    ['polymarket string', 'polymarket', ['polymarket']],
    ['kalshi string', 'kalshi', ['kalshi']],
    ['comma list', 'kalshi,polymarket', ['kalshi', 'polymarket']],
    ['invalid falls back to both', 'unknown_venue', ['polymarket', 'kalshi']],
    ['undefined -> both', undefined, ['polymarket', 'kalshi']],
    ['deduplicates array', ['kalshi', 'KALSHI', 'polymarket'], ['kalshi', 'polymarket']]
  ];
  for (const [label, input, expected] of venueCases) {
    it(`resolvePlatforms handles ${label}`, () => {
      assert.deepEqual(resolvePlatforms(input), expected);
    });
  }

  const parlayCases = [
    ['KXMVE ticker', { ticker: 'KXMVE123-ABC' }, true],
    ['KXMVE event_ticker', { ticker: 'ABC', event_ticker: 'KXMVECROSSCATEGORY-1' }, true],
    ['mve_collection_ticker field', { ticker: 'ABC', mve_collection_ticker: 'COL1' }, true],
    ['custom_strike Multivariate Event Ticker', { ticker: 'ABC', custom_strike: { 'Multivariate Event Ticker': 'X' } }, true],
    ['normal macro ticker', { ticker: 'KXFED-27JAN-T4.25', event_ticker: 'KXFED-27JAN' }, false],
    ['normal sports single', { ticker: 'KXNCAAMBTOTAL-26DEC12-181', event_ticker: 'KXNCAAMBTOTAL-26DEC12' }, false]
  ];
  for (const [label, raw, expected] of parlayCases) {
    it(`isKalshiParlay evaluates ${label}`, () => {
      assert.equal(isKalshiParlay(raw), expected);
    });
  }

  const dollarCases = [
    ['0.0001 -> 0.0001', '0.0001', undefined, 0.0001],
    ['0.5000 -> 0.5', '0.5000', undefined, 0.5],
    ['numeric 0.75 -> 0.75', 0.75, undefined, 0.75],
    ['legacy 99 cents -> 0.99', undefined, 99, 0.99],
    ['legacy 0 cents -> 0', undefined, 0, 0],
    ['legacy 101 invalid -> null', undefined, 101, null],
    ['empty string -> null', '', undefined, null]
  ];
  for (const [label, d, c, expected] of dollarCases) {
    it(`parseKalshiDollars handles ${label}`, () => {
      assert.equal(parseKalshiDollars(d, c), expected);
    });
  }

  it('parseKalshiFp rounds cleanly and rejects negative/NaN', () => {
    assert.equal(parseKalshiFp('123.456'), 123.46);
    assert.equal(parseKalshiFp('NaN', '55.5'), 55.5);
    assert.equal(parseKalshiFp(null, -10), null);
  });

  it('round2 and round4 avoid binary floating-point drift', () => {
    assert.equal(round2(0.1 + 0.2), 0.3);
    assert.equal(round4(1 - 0.97), 0.03);
    assert.equal(round4(1 - 0.92), 0.08);
  });

  it('describeSchemaError returns readable path diagnostics for invalid records', () => {
    const err = describeSchemaError(PredictionMarketSchema, { id: '', venue: 'bogus' });
    assert.ok(err && err.includes('venue'));
    assert.equal(describeSchemaError(UnifiedOrderbookSchema, {
      venue: 'kalshi',
      marketId: 'KX1',
      timestampIso: new Date().toISOString(),
      yesBids: [],
      yesAsks: [],
      bestBid: null,
      bestAsk: null,
      midPrice: null,
      spreadAbs: null,
      spreadBps: null,
      top5BidDepthUsd: 0,
      top5AskDepthUsd: 0,
      totalBidDepthUsd: 0,
      totalAskDepthUsd: 0,
      slippage1kUsd: {
        targetUsd: 1000,
        buyYesAvgPrice: null,
        buyYesSlippageBps: null,
        buyYesFilledUsd: 0,
        buyYesFillPct: 0,
        sellYesAvgPrice: null,
        sellYesSlippageBps: null,
        sellYesFilledUsd: 0,
        sellYesFillPct: 0
      }
    }), null);
  });

  it('Kalshi market with empty 0/1 quotes falls back to last_price_dollars instead of 0.50 mid', () => {
    const m = normalizeKalshiMarket({
      ticker: 'KXEMPTYBOOK-1',
      title: 'Sparse quote market',
      status: 'active',
      yes_bid_dollars: '0.0000',
      yes_ask_dollars: '1.0000',
      last_price_dollars: '0.1800',
      volume_fp: '500.00'
    });
    assert.equal(m.yesPrice, 0.18);
    assert.equal(m.noPrice, 0.82);
  });

  it('Kalshi market handles wide spread (>0.50) by preferring last_price_dollars', () => {
    const m = normalizeKalshiMarket({
      ticker: 'KXWIDE-1',
      title: 'Wide quote market',
      status: 'active',
      yes_bid_dollars: '0.1000',
      yes_ask_dollars: '0.8000',
      last_price_dollars: '0.2500'
    });
    assert.equal(m.yesPrice, 0.25);
    assert.equal(m.spread, 0.7);
    assert.equal(m.spreadBps, 7000);
  });

  it('Kalshi market handles settled/closed status values properly', () => {
    const settled = normalizeKalshiMarket({ ticker: 'KX1', title: 'T', status: 'finalized', last_price_dollars: '1.0000' });
    const closed = normalizeKalshiMarket({ ticker: 'KX2', title: 'T', status: 'closed', last_price_dollars: '0.5000' });
    const unknown = normalizeKalshiMarket({ ticker: 'KX3', title: 'T', status: 'mystery', last_price_dollars: '0.5000' });
    assert.equal(settled.status, 'resolved');
    assert.equal(closed.status, 'closed');
    assert.equal(unknown.status, 'unknown');
  });

  it('Polymarket market handles multi-outcome (>2) gracefully using primary outcome', () => {
    const m = normalizePolymarketMarket({
      id: '333',
      slug: 'multi-way',
      question: 'Three-way election',
      outcomes: '["Candidate A", "Candidate B", "Candidate C"]',
      outcomePrices: '["0.45", "0.35", "0.20"]',
      clobTokenIds: '["101", "102", "103"]',
      active: true,
      closed: false
    });
    assert.equal(m.outcomes.length, 3);
    assert.equal(m.yesPrice, 0.45);
    assert.equal(m.primaryOutcome, 'Candidate A');
    assert.equal(PredictionMarketSchema.safeParse(m).success, true);
  });

  it('Polymarket rejects out-of-range prices > 1 without throwing', () => {
    const m = normalizePolymarketMarket({
      id: '334',
      slug: 'weird-price',
      question: 'Corrupt price feed',
      outcomes: '["Yes","No"]',
      outcomePrices: '["1.5", "-0.2"]',
      active: true,
      closed: false
    });
    assert.equal(m.yesPrice, null);
    assert.equal(m.noPrice, null);
    assert.equal(PredictionMarketSchema.safeParse(m).success, true);
  });

  it('normalizeCategory preserves custom rawCategory when no keyword rule matches', () => {
    assert.equal(normalizeCategory({ rawCategory: 'Real Estate', title: 'Home sales index' }), 'Real Estate');
    assert.equal(normalizeCategory({ title: 'Random uncategorized question' }), 'Other');
  });

  it('simulateOrderbookSide handles partial fill when depth < $1,000', () => {
    const asks = [{ price: 0.25, size: 1000, notionalUsd: 250 }];
    const sim = simulateOrderbookSide(asks, 0.24, 'buy', 1000);
    assert.equal(sim.filledUsd, 250);
    assert.equal(sim.fillPct, 25);
    assert.equal(sim.avgPrice, 0.25);
    assert.equal(sim.slippageBps, 100);
  });

  it('simulateOrderbookSide handles zero-slippage exact single-level fill', () => {
    const asks = [{ price: 0.5, size: 5000, notionalUsd: 2500 }];
    const sim = simulateOrderbookSide(asks, 0.5, 'buy', 1000);
    assert.equal(sim.filledUsd, 1000);
    assert.equal(sim.fillPct, 100);
    assert.equal(sim.avgPrice, 0.5);
    assert.equal(sim.slippageBps, 0);
  });

  it('buildUnifiedOrderbook uses bestAsk as mid when bid side is completely empty', () => {
    const book = buildUnifiedOrderbook({
      venue: 'polymarket',
      marketId: 'ask-only',
      timestampIso: new Date().toISOString(),
      rawYesBids: [],
      rawYesAsks: [{ price: 0.4, size: 500 }]
    });
    assert.equal(book.bestBid, null);
    assert.equal(book.bestAsk, 0.4);
    assert.equal(book.midPrice, 0.4);
    assert.equal(book.spreadAbs, null);
  });

  it('Cross-venue matcher handles soft endDate year divergence penalty (>= 2 years)', () => {
    const p = {
      id: 'polymarket:a',
      venue: 'polymarket',
      marketId: 'a',
      ticker: 'a',
      title: 'Will Trump announce tariffs?',
      category: 'Economics',
      tags: ['Trump'],
      yesPrice: 0.5,
      endDateIso: '2026-06-01T00:00:00Z',
      url: 'https://polymarket.com/event/a'
    };
    const kNear = { ...p, id: 'kalshi:k1', venue: 'kalshi', ticker: 'k1', url: 'https://kalshi.com/markets/k1', endDateIso: '2026-08-01T00:00:00Z' };
    const kFar = { ...p, id: 'kalshi:k2', venue: 'kalshi', ticker: 'k2', url: 'https://kalshi.com/markets/k2', endDateIso: '2030-08-01T00:00:00Z' };
    const sNear = scoreCrossVenueMatch(p, kNear);
    const sFar = scoreCrossVenueMatch(p, kFar);
    assert.ok(sNear.confidence > sFar.confidence);
  });

  it('Cross-venue matcher allows <= 5% tolerance on matching thresholds (e.g., $99,000 vs $100,000)', () => {
    const p = {
      id: 'polymarket:b1',
      venue: 'polymarket',
      marketId: 'b1',
      ticker: 'b1',
      title: 'Bitcoin above $100,000 in 2026',
      category: 'Crypto',
      tags: [],
      yesPrice: 0.55,
      endDateIso: '2026-12-31T00:00:00Z',
      url: 'https://polymarket.com/event/b1'
    };
    const k = {
      ...p,
      id: 'kalshi:b2',
      venue: 'kalshi',
      ticker: 'b2',
      title: 'BTC above $99,000 in 2026',
      url: 'https://kalshi.com/markets/b2'
    };
    const score = scoreCrossVenueMatch(p, k);
    assert.ok(score.confidence >= 0.6);
  });

  it('computeCrossVenueSpread returns null when either leg lacks yesPrice', () => {
    const p = { id: 'polymarket:x', venue: 'polymarket', marketId: 'x', ticker: 'x', title: 'X', category: 'Other', yesPrice: null, url: 'https://polymarket.com/event/x' };
    const k = { id: 'kalshi:y', venue: 'kalshi', marketId: 'y', ticker: 'y', title: 'Y', category: 'Other', yesPrice: 0.5, url: 'https://kalshi.com/markets/y' };
    assert.equal(computeCrossVenueSpread(p, k, { confidence: 0.8, matchReasons: ['test'], sharedEntities: [], sharedDates: [], sharedThresholds: [] }), null);
  });

  it('findCrossVenueArbitrage respects minSpreadGapPct filter strictly', () => {
    const p = {
      id: 'polymarket:m1',
      venue: 'polymarket',
      marketId: 'm1',
      ticker: 'm1',
      title: 'Will Elon Musk visit Mars before 2099?',
      category: 'Science & Tech',
      tags: [],
      yesPrice: 0.12,
      noPrice: 0.88,
      volume24hUsd: 1000,
      liquidityUsd: 5000,
      endDateIso: '2099-01-01T00:00:00Z',
      url: 'https://polymarket.com/event/m1'
    };
    const k = {
      ...p,
      id: 'kalshi:KXELONMARS-99',
      venue: 'kalshi',
      marketId: 'KXELONMARS-99',
      ticker: 'KXELONMARS-99',
      yesPrice: 0.11,
      noPrice: 0.89,
      url: 'https://kalshi.com/markets/kxelonmars'
    };
    const all = findCrossVenueArbitrage([p], [k], { minConfidence: 0.45, minSpreadGapPct: 0 });
    const filtered = findCrossVenueArbitrage([p], [k], { minConfidence: 0.45, minSpreadGapPct: 5 });
    assert.equal(all.length, 1);
    assert.equal(CrossVenueSpreadSchema.safeParse(all[0]).success, true);
    assert.equal(filtered.length, 0);
  });

  it('formatRowsAsTable and formatRowsAsMarkdown escape pipes and align columns', () => {
    const tbl = formatRowsAsTable(['A', 'B'], [['x', '1234']]);
    assert.ok(tbl.includes('----'));
    const md = formatRowsAsMarkdown(['Col'], [['val|with|pipe']]);
    assert.ok(md.includes('val\\|with\\|pipe'));
  });

  it('startMcpServer handles newline-delimited JSON-RPC, skips Content-Length headers, and emits -32700 on invalid JSON', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const lines = [];
    output.setEncoding('utf8');
    output.on('data', (chunk) => {
      for (const line of chunk.split('\n')) {
        if (line.trim()) lines.push(JSON.parse(line));
      }
    });

    startMcpServer({ input, output });
    input.write('Content-Length: 42\n');
    input.write('{"jsonrpc":"2.0","id":1,"method":"ping"}\n');
    input.write('not valid json\n');
    input.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    input.write('{"jsonrpc":"2.0","id":2,"method":"tools/list"}\n');
    input.end();

    await new Promise((resolve) => setTimeout(resolve, 60));

    assert.equal(lines.length, 3);
    assert.equal(lines[0].id, 1);
    assert.deepEqual(lines[0].result, {});
    assert.equal(lines[1].error.code, -32700);
    assert.equal(lines[2].id, 2);
    assert.equal(lines[2].result.tools.length, 5);
  });

  it('CLI handles missing id on market/orderbook and unknown commands with exit code 1', async () => {
    const sink = () => ({ stdout: { write() {} }, stderr: { write() {} } });
    assert.equal(await runCli(['market'], sink()), 1);
    assert.equal(await runCli(['orderbook'], sink()), 1);
    assert.equal(await runCli(['nonexistent-cmd'], sink()), 1);
  });
});
