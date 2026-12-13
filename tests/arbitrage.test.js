import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  CrossVenueSpreadSchema,
  computeCrossVenueSpread,
  extractDirectionPolarity,
  extractMarketFeatures,
  extractThresholds,
  findCrossVenueArbitrage,
  scoreCrossVenueMatch
} from '../src/index.js';

function makeMarket(overrides) {
  return {
    id: `${overrides.venue}:${overrides.ticker}`,
    recordType: 'market',
    venue: overrides.venue,
    marketId: overrides.ticker,
    ticker: overrides.ticker,
    title: overrides.title,
    subtitle: overrides.subtitle ?? null,
    eventTitle: overrides.eventTitle ?? null,
    category: overrides.category ?? 'Economics',
    tags: overrides.tags ?? [],
    yesPrice: overrides.yesPrice ?? 0.5,
    noPrice: overrides.noPrice ?? Number((1 - (overrides.yesPrice ?? 0.5)).toFixed(4)),
    bestBid: overrides.bestBid ?? null,
    bestAsk: overrides.bestAsk ?? null,
    noBid: overrides.noBid ?? null,
    noAsk: overrides.noAsk ?? null,
    volume24hUsd: overrides.volume24hUsd ?? 10_000,
    liquidityUsd: overrides.liquidityUsd ?? 50_000,
    endDateIso: overrides.endDateIso ?? '2026-12-31T23:59:59Z',
    url: overrides.venue === 'polymarket'
      ? `https://polymarket.com/event/${overrides.ticker}`
      : `https://kalshi.com/markets/${overrides.ticker.toLowerCase()}`
  };
}

describe('Deterministic Cross-Venue Polymarket <-> Kalshi Arbitrage Radar', () => {
  it('extractThresholds normalizes USD ($100k / $100,000), bps, percentages, and degrees', () => {
    assert.deepEqual(
      extractThresholds('Will Bitcoin exceed $100k before Dec 2026?'),
      [{ type: 'usd', value: 100_000, label: '$100k' }]
    );
    assert.deepEqual(
      extractThresholds('Will Bitcoin exceed $100,000 by end of 2026?'),
      [{ type: 'usd', value: 100_000, label: '$100k' }]
    );
    assert.deepEqual(
      extractThresholds('Fed cuts interest rates by 25 bps or CPI under 2.5%'),
      [
        { type: 'bps', value: 25, label: '25bps' },
        { type: 'pct', value: 2.5, label: '2.5%' }
      ]
    );
    assert.deepEqual(
      extractThresholds('Pass 2 degrees Celsius over pre-industrial levels'),
      [{ type: 'deg', value: 2, label: '2deg' }]
    );
  });

  it('extractDirectionPolarity detects rate cut/hike/hold and above/below cleanly', () => {
    assert.equal(extractDirectionPolarity('Will the Fed decrease interest rates by 25 bps?'), 'rate_cut');
    assert.equal(extractDirectionPolarity('Will the FOMC hike rates in June?'), 'rate_hike');
    assert.equal(extractDirectionPolarity('Will the Fed keep rates unchanged in March?'), 'rate_hold');
    assert.equal(extractDirectionPolarity('Bitcoin above $100k in 2026'), 'above');
    assert.equal(extractDirectionPolarity('Bitcoin below $100k in 2026'), 'below');
  });

  it('matches equivalent Fed rate cut contracts across Polymarket and Kalshi with high confidence', () => {
    const poly = makeMarket({
      venue: 'polymarket',
      ticker: 'fed-cut-25bps-jan-2027',
      title: 'Will the Fed decrease interest rates by 25 bps after the January 2027 FOMC meeting?',
      tags: ['Fed', 'Economy'],
      yesPrice: 0.42
    });
    const kalshi = makeMarket({
      venue: 'kalshi',
      ticker: 'KXFED-27JAN-CUT25',
      title: 'Federal Reserve cuts interest rates by 25 bps in January 2027',
      tags: ['Economics'],
      yesPrice: 0.48
    });
    const score = scoreCrossVenueMatch(poly, kalshi);
    assert.ok(score.confidence >= 0.75, `expected >= 0.75, got ${score.confidence}`);
    assert.ok(score.sharedEntities.includes('fed'));
    assert.ok(score.sharedThresholds.includes('25bps'));
    assert.ok(score.sharedDates.includes('2027'));
    assert.ok(score.sharedDates.includes('january'));
  });

  it('matches Bitcoin $100k ($100,000 vs $100k) across venues', () => {
    const poly = makeMarket({
      venue: 'polymarket',
      ticker: 'btc-100k-2026',
      title: 'Will Bitcoin reach $100,000 in 2026?',
      category: 'Crypto',
      yesPrice: 0.65
    });
    const kalshi = makeMarket({
      venue: 'kalshi',
      ticker: 'KXBTC-26DEC-100K',
      title: 'BTC above $100k before end of 2026',
      category: 'Crypto',
      yesPrice: 0.61
    });
    const score = scoreCrossVenueMatch(poly, kalshi);
    assert.ok(score.confidence >= 0.65, `expected >= 0.65, got ${score.confidence}`);
    assert.ok(score.sharedEntities.includes('bitcoin'));
    assert.ok(score.sharedThresholds.includes('$100k'));
  });

  it('HARD GUARD: rejects conflicting explicit years (2026 vs 2028)', () => {
    const poly = makeMarket({
      venue: 'polymarket',
      ticker: 'us-recession-2026',
      title: 'Will the US enter a recession in 2026?'
    });
    const kalshi = makeMarket({
      venue: 'kalshi',
      ticker: 'KXRECESSION-28',
      title: 'Will the US enter a recession in 2028?'
    });
    const score = scoreCrossVenueMatch(poly, kalshi);
    assert.equal(score.confidence, 0);
  });

  it('HARD GUARD: rejects conflicting explicit months (January vs June)', () => {
    const poly = makeMarket({
      venue: 'polymarket',
      ticker: 'fed-jan-2027',
      title: 'Will the Fed cut rates by 25 bps in January 2027?'
    });
    const kalshi = makeMarket({
      venue: 'kalshi',
      ticker: 'KXFED-JUN27',
      title: 'Will the Fed cut rates by 25 bps in June 2027?'
    });
    assert.equal(scoreCrossVenueMatch(poly, kalshi).confidence, 0);
  });

  it('HARD GUARD: rejects conflicting quarters (Q1 vs Q3)', () => {
    const poly = makeMarket({
      venue: 'polymarket',
      ticker: 'gdp-q1-2026',
      title: 'Will US GDP growth exceed 3% in Q1 2026?'
    });
    const kalshi = makeMarket({
      venue: 'kalshi',
      ticker: 'KXGDP-Q3-26',
      title: 'Will US GDP growth exceed 3% in Q3 2026?'
    });
    assert.equal(scoreCrossVenueMatch(poly, kalshi).confidence, 0);
  });

  it('HARD GUARD: rejects conflicting price thresholds ($100k vs $150k)', () => {
    const poly = makeMarket({
      venue: 'polymarket',
      ticker: 'btc-100k',
      title: 'Will Bitcoin hit $100,000 in 2026?',
      category: 'Crypto'
    });
    const kalshi = makeMarket({
      venue: 'kalshi',
      ticker: 'KXBTC-150K',
      title: 'Will Bitcoin hit $150,000 in 2026?',
      category: 'Crypto'
    });
    assert.equal(scoreCrossVenueMatch(poly, kalshi).confidence, 0);
  });

  it('HARD GUARD: rejects conflicting bps thresholds (25 bps vs 50 bps)', () => {
    const poly = makeMarket({
      venue: 'polymarket',
      ticker: 'fed-25',
      title: 'Will the Fed cut interest rates by 25 bps in January 2027?'
    });
    const kalshi = makeMarket({
      venue: 'kalshi',
      ticker: 'KXFED-50',
      title: 'Will the Fed cut interest rates by 50 bps in January 2027?'
    });
    assert.equal(scoreCrossVenueMatch(poly, kalshi).confidence, 0);
  });

  it('HARD GUARD: rejects opposite rate directions (rate_cut vs rate_hike)', () => {
    const poly = makeMarket({
      venue: 'polymarket',
      ticker: 'fed-cut',
      title: 'Will the Fed cut interest rates in January 2027?'
    });
    const kalshi = makeMarket({
      venue: 'kalshi',
      ticker: 'KXFED-HIKE',
      title: 'Will the Fed hike interest rates in January 2027?'
    });
    assert.equal(scoreCrossVenueMatch(poly, kalshi).confidence, 0);
  });

  it('HARD GUARD: rejects opposite price directions (above vs below)', () => {
    const poly = makeMarket({
      venue: 'polymarket',
      ticker: 'btc-above-100k',
      title: 'Will Bitcoin finish above $100k in 2026?',
      category: 'Crypto'
    });
    const kalshi = makeMarket({
      venue: 'kalshi',
      ticker: 'KXBTC-BELOW-100K',
      title: 'Will Bitcoin finish below $100k in 2026?',
      category: 'Crypto'
    });
    assert.equal(scoreCrossVenueMatch(poly, kalshi).confidence, 0);
  });

  it('rejects completely unrelated markets cleanly', () => {
    const poly = makeMarket({
      venue: 'polymarket',
      ticker: 'dota2-game1',
      title: 'Dota 2: Team Yandex vs Team Liquid Game 1 Winner',
      category: 'Sports'
    });
    const kalshi = makeMarket({
      venue: 'kalshi',
      ticker: 'KXWARMING-50',
      title: 'Will the world pass 2 degrees Celsius before 2050?',
      category: 'Climate'
    });
    assert.equal(scoreCrossVenueMatch(poly, kalshi).confidence, 0);
  });

  it('computes positive EXECUTABLE_ARB for buy_poly_yes_kalshi_no using executable asks', () => {
    // Poly YES ask = 0.60, NO ask = 1 - 0.58 = 0.42
    // Kalshi YES ask = 0.66, NO ask = 0.36 (from YES bid 0.64)
    // buy Poly YES (0.60) + buy Kalshi NO (0.36) = 0.96 -> +400 bps executable arb!
    const poly = makeMarket({
      venue: 'polymarket',
      ticker: 'btc-100k-2026',
      title: 'Will Bitcoin reach $100k in 2026?',
      category: 'Crypto',
      yesPrice: 0.59,
      bestBid: 0.58,
      bestAsk: 0.6,
      noAsk: 0.42
    });
    const kalshi = makeMarket({
      venue: 'kalshi',
      ticker: 'KXBTC-100K-26',
      title: 'Bitcoin above $100,000 in 2026',
      category: 'Crypto',
      yesPrice: 0.65,
      bestBid: 0.64,
      bestAsk: 0.66,
      noAsk: 0.36
    });
    const match = scoreCrossVenueMatch(poly, kalshi);
    const spread = computeCrossVenueSpread(poly, kalshi, match);
    assert.equal(CrossVenueSpreadSchema.safeParse(spread).success, true);
    assert.equal(spread.pricingBasis, 'executable_ask');
    assert.equal(spread.arbDirection, 'buy_poly_yes_kalshi_no');
    assert.equal(spread.combinedCost, 0.96);
    assert.equal(spread.crossVenueArbEdgeBps, 400);
    assert.equal(spread.crossVenueArbEdgePct, 4);
    assert.equal(spread.arbitrageSignal, 'EXECUTABLE_ARB');
    assert.equal(spread.priceGapPct, 6);
  });

  it('computes positive EXECUTABLE_ARB for reverse direction buy_kalshi_yes_poly_no', () => {
    // Kalshi YES ask = 0.30, Poly YES bid = 0.38 -> Poly NO ask = 0.62 -> combined = 0.92 -> +800 bps
    const poly = makeMarket({
      venue: 'polymarket',
      ticker: 'recession-2026',
      title: 'US recession in 2026?',
      yesPrice: 0.39,
      bestBid: 0.38,
      bestAsk: 0.4,
      noAsk: 0.62
    });
    const kalshi = makeMarket({
      venue: 'kalshi',
      ticker: 'KXRECESSION-26',
      title: 'Will there be a US recession in 2026?',
      yesPrice: 0.29,
      bestBid: 0.28,
      bestAsk: 0.3,
      noAsk: 0.72
    });
    const spread = computeCrossVenueSpread(poly, kalshi, scoreCrossVenueMatch(poly, kalshi));
    assert.equal(spread.pricingBasis, 'executable_ask');
    assert.equal(spread.arbDirection, 'buy_kalshi_yes_poly_no');
    assert.equal(spread.combinedCost, 0.92);
    assert.equal(spread.crossVenueArbEdgeBps, 800);
    assert.equal(spread.arbitrageSignal, 'EXECUTABLE_ARB');
  });

  it('marks aligned executable markets with negative arb edge as ALIGNED', () => {
    const poly = makeMarket({
      venue: 'polymarket',
      ticker: 'elon-mars',
      title: 'Will Elon Musk visit Mars in his lifetime?',
      category: 'Science & Tech',
      yesPrice: 0.11,
      bestBid: 0.1,
      bestAsk: 0.12
    });
    const kalshi = makeMarket({
      venue: 'kalshi',
      ticker: 'KXELONMARS-99',
      title: 'Will Elon Musk visit Mars before 2099?',
      category: 'Science & Tech',
      yesPrice: 0.11,
      bestBid: 0.1,
      bestAsk: 0.12,
      noAsk: 0.9
    });
    const spread = computeCrossVenueSpread(poly, kalshi, scoreCrossVenueMatch(poly, kalshi));
    assert.equal(spread.pricingBasis, 'executable_ask');
    assert.equal(spread.combinedCost, 1.02);
    assert.equal(spread.crossVenueArbEdgeBps, -200);
    assert.equal(spread.arbitrageSignal, 'ALIGNED');
  });

  it('falls back to mid_indicative and PRICE_DIVERGENCE when ask quotes are absent', () => {
    const poly = makeMarket({
      venue: 'polymarket',
      ticker: 'mars-poly',
      title: 'Will humans colonize Mars before 2050?',
      category: 'Science & Tech',
      yesPrice: 0.35
    });
    const kalshi = makeMarket({
      venue: 'kalshi',
      ticker: 'KXCOLONIZEMARS-50',
      title: 'Will humans colonize Mars before 2050?',
      category: 'Science & Tech',
      yesPrice: 0.27
    });
    const spread = computeCrossVenueSpread(poly, kalshi, scoreCrossVenueMatch(poly, kalshi));
    assert.equal(spread.pricingBasis, 'mid_indicative');
    assert.equal(spread.priceGapPct, 8);
    assert.equal(spread.arbitrageSignal, 'PRICE_DIVERGENCE');
  });

  it('findCrossVenueArbitrage deduplicates 1-to-1 and ranks EXECUTABLE_ARB first', () => {
    const polyList = [
      makeMarket({
        venue: 'polymarket',
        ticker: 'btc-100k',
        title: 'Will Bitcoin reach $100k in 2026?',
        category: 'Crypto',
        yesPrice: 0.59,
        bestBid: 0.58,
        bestAsk: 0.6
      }),
      makeMarket({
        venue: 'polymarket',
        ticker: 'mars-2050',
        title: 'Will humans colonize Mars before 2050?',
        category: 'Science & Tech',
        yesPrice: 0.3
      })
    ];
    const kalshiList = [
      makeMarket({
        venue: 'kalshi',
        ticker: 'KXBTC-100K-A',
        title: 'Bitcoin above $100,000 in 2026',
        category: 'Crypto',
        yesPrice: 0.66,
        bestBid: 0.65,
        bestAsk: 0.67,
        noAsk: 0.35
      }),
      makeMarket({
        venue: 'kalshi',
        ticker: 'KXBTC-100K-B',
        title: 'BTC reach $100,000 in 2026',
        category: 'Crypto',
        yesPrice: 0.61
      }),
      makeMarket({
        venue: 'kalshi',
        ticker: 'KXCOLONIZEMARS-50',
        title: 'Will humans colonize Mars before 2050?',
        category: 'Science & Tech',
        yesPrice: 0.26
      })
    ];
    const spreads = findCrossVenueArbitrage(polyList, kalshiList, { minConfidence: 0.45 });
    assert.equal(spreads.length, 2);
    assert.equal(spreads[0].arbitrageSignal, 'EXECUTABLE_ARB');
    assert.equal(spreads[0].polymarket.ticker, 'btc-100k');
    assert.equal(spreads[1].arbitrageSignal, 'PRICE_DIVERGENCE');
    for (const sp of spreads) {
      assert.equal(CrossVenueSpreadSchema.safeParse(sp).success, true);
    }
  });

  it('HARD GUARD: rejects conflicting countries (US vs South Korea presidential election)', () => {
    const poly = makeMarket({
      venue: 'polymarket',
      ticker: 'us-pres-2028',
      title: 'Will Ro Khanna win the 2028 US Presidential Election?',
      category: 'Politics'
    });
    const kalshi = makeMarket({
      venue: 'kalshi',
      ticker: 'KXSKPRES-NEXT',
      title: 'Will Oh Se-hoon win the next South Korean presidential election?',
      category: 'Politics'
    });
    assert.equal(scoreCrossVenueMatch(poly, kalshi).confidence, 0);
  });

  it('HARD GUARD: rejects conflicting candidate subjects even sharing first name (Kim Kardashian vs Kim Min-seok)', () => {
    const poly = makeMarket({
      venue: 'polymarket',
      ticker: 'kim-k-pres',
      title: 'Will Kim Kardashian win the next presidential election?',
      category: 'Politics'
    });
    const kalshi = makeMarket({
      venue: 'kalshi',
      ticker: 'KXPRES-KIM',
      title: 'Will Kim Min-seok win the next presidential election?',
      category: 'Politics'
    });
    assert.equal(scoreCrossVenueMatch(poly, kalshi).confidence, 0);
  });

  it('HARD GUARD: rejects Polymarket dummy placeholder slots (Will Person AP win...)', () => {
    const poly = makeMarket({
      venue: 'polymarket',
      ticker: 'person-ap',
      title: 'Will Person AP win the 2028 US Presidential Election?',
      category: 'Politics'
    });
    const kalshi = makeMarket({
      venue: 'kalshi',
      ticker: 'KXPRES-28',
      title: 'Will JD Vance win the 2028 US Presidential Election?',
      category: 'Politics'
    });
    assert.equal(scoreCrossVenueMatch(poly, kalshi).confidence, 0);
  });

  it('extractMarketFeatures captures endDateYear when no explicit year is in title', () => {
    const f = extractMarketFeatures(
      makeMarket({
        venue: 'polymarket',
        ticker: 'trump-tariff',
        title: 'Will Trump announce new tariffs?',
        endDateIso: '2026-06-30T00:00:00Z'
      })
    );
    assert.equal(f.endDateYear, '2026');
    assert.ok(f.entities.has('trump'));
    assert.ok(f.entities.has('tariff'));
  });
});
