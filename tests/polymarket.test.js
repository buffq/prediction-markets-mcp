import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  PredictionEventSchema,
  PredictionMarketSchema,
  createHttpClient,
  extractPolymarketTags,
  fetchPolymarketMarketById,
  fetchPolymarketMarkets,
  fetchPolymarketTags,
  fetchPolymarketTrendingEvents,
  normalizeCategory,
  normalizePolymarketEvent,
  normalizePolymarketMarket,
  safeJsonArray,
  searchPolymarket
} from '../src/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const loadFixture = (name) =>
  JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8'));

describe('Polymarket Gamma Parser & Adapter (2026 live fixtures)', () => {
  it('safeJsonArray handles JSON-encoded string arrays', () => {
    assert.deepEqual(safeJsonArray('["Yes", "No"]'), ['Yes', 'No']);
    assert.deepEqual(safeJsonArray('["0.62", "0.38"]'), ['0.62', '0.38']);
  });

  it('safeJsonArray handles native arrays and invalid inputs safely', () => {
    assert.deepEqual(safeJsonArray(['Yes', 'No']), ['Yes', 'No']);
    assert.deepEqual(safeJsonArray(null), []);
    assert.deepEqual(safeJsonArray(undefined), []);
    assert.deepEqual(safeJsonArray('not-json'), []);
    assert.deepEqual(safeJsonArray('{"a":1}'), []);
    assert.deepEqual(safeJsonArray(''), []);
  });

  it('extractPolymarketTags deduplicates tag objects and strings', () => {
    const tags = extractPolymarketTags([
      { label: 'Fed', slug: 'fed' },
      { label: 'fed', slug: 'fed' },
      { slug: 'fomc' },
      'Economy',
      ''
    ]);
    assert.deepEqual(tags, ['Fed', 'fomc', 'Economy']);
  });

  it('normalizeCategory maps macro, crypto, politics, sports, tech, climate, culture', () => {
    assert.equal(normalizeCategory({ title: 'Will the Fed cut interest rates by 25 bps?' }), 'Economics');
    assert.equal(normalizeCategory({ title: 'Will Bitcoin reach $150,000 in 2026?' }), 'Crypto');
    assert.equal(normalizeCategory({ title: 'Who will win the 2028 Presidential Election?' }), 'Politics');
    assert.equal(normalizeCategory({ title: 'Dota 2: Team Yandex vs Team Liquid Game 1 Winner' }), 'Sports');
    assert.equal(normalizeCategory({ title: 'Will OpenAI release GPT-6 in 2026?' }), 'Science & Tech');
    assert.equal(normalizeCategory({ title: 'Will global warming pass 2 degrees Celsius?' }), 'Climate');
    assert.equal(normalizeCategory({ title: 'Best Picture Oscar winner 2027' }), 'Culture');
  });

  it('normalizes every market in real 2026 poly_markets_top.json and passes strict Zod schema', () => {
    const rawMarkets = loadFixture('poly_markets_top.json');
    assert.ok(rawMarkets.length >= 10);
    for (const raw of rawMarkets) {
      const m = normalizePolymarketMarket(raw);
      assert.ok(m, `expected normalized market for ${raw.id}`);
      const parsed = PredictionMarketSchema.safeParse(m);
      assert.equal(parsed.success, true, `Zod failed for ${raw.slug}: ${JSON.stringify(parsed.error?.issues)}`);
      assert.equal(m.venue, 'polymarket');
      assert.ok(m.url.startsWith('https://polymarket.com/event/'));
    }
  });

  it('correctly parses sports non-Yes/No outcomes and CLOB token IDs from poly_markets_top[0]', () => {
    const raw = loadFixture('poly_markets_top.json')[0];
    const m = normalizePolymarketMarket(raw);
    assert.equal(m.primaryOutcome, 'Team Yandex');
    assert.equal(m.outcomes.length, 2);
    assert.equal(m.yesPrice, 0.9995);
    assert.equal(m.noPrice, 0.0005);
    assert.equal(m.impliedProbPct, 99.95);
    assert.ok(m.clobTokenId && m.clobTokenId.length > 20);
    assert.ok(m.noTokenId && m.noTokenId.length > 20);
    assert.equal(m.url, 'https://polymarket.com/event/dota2-ty-liquid-2026-12-12');
    assert.ok(m.volume24hUsd > 1_000_000);
    assert.ok(m.liquidityUsd > 500_000);
    assert.equal(m.oneDayPriceChange, 0.4045);
    assert.equal(m.spread, 0.001);
    assert.equal(m.spreadBps, 10);
  });

  it('handles native array outcomes/outcomePrices identically to JSON-encoded strings', () => {
    const m = normalizePolymarketMarket({
      id: '999',
      slug: 'btc-100k',
      question: 'Will Bitcoin hit $100k?',
      outcomes: ['Yes', 'No'],
      outcomePrices: [0.62, 0.38],
      clobTokenIds: ['111111111111111111111', '222222222222222222222'],
      volume24hr: 50000,
      liquidity: 120000,
      bestBid: 0.61,
      bestAsk: 0.63,
      active: true,
      closed: false
    });
    assert.equal(m.yesPrice, 0.62);
    assert.equal(m.noPrice, 0.38);
    assert.equal(m.impliedProbPct, 62);
    assert.equal(m.noBid, 0.37);
    assert.equal(m.noAsk, 0.39);
    assert.equal(m.spread, 0.02);
    assert.equal(m.spreadBps, 200);
    assert.equal(PredictionMarketSchema.safeParse(m).success, true);
  });

  it('derives yesPrice from mid of bestBid/bestAsk when outcomePrices missing', () => {
    const m = normalizePolymarketMarket({
      id: '1000',
      slug: 'fallback-mid',
      question: 'Fallback mid test?',
      outcomes: '["Yes", "No"]',
      outcomePrices: '[]',
      bestBid: 0.4,
      bestAsk: 0.44,
      active: true,
      closed: false
    });
    assert.equal(m.yesPrice, 0.42);
    assert.equal(m.noPrice, 0.58);
    assert.equal(m.impliedProbPct, 42);
  });

  it('normalizes every event in real 2026 poly_events_top.json and passes PredictionEventSchema', () => {
    const rawEvents = loadFixture('poly_events_top.json');
    assert.ok(rawEvents.length >= 10);
    for (const rawEv of rawEvents) {
      const ev = normalizePolymarketEvent(rawEv);
      assert.ok(ev);
      const parsed = PredictionEventSchema.safeParse(ev);
      assert.equal(parsed.success, true, `Zod failed for event ${rawEv.slug}: ${JSON.stringify(parsed.error?.issues)}`);
      assert.equal(ev.venue, 'polymarket');
      assert.ok(ev.marketCount >= 0);
    }
  });

  it('normalizes poly_public_search.json Fed events with tags and nested Yes/No markets', async () => {
    const searchFixture = loadFixture('poly_public_search.json');
    const http = createHttpClient({
      fetchImpl: async (url) => {
        assert.ok(url.includes('/public-search?q=Fed'));
        return new Response(JSON.stringify(searchFixture), { status: 200 });
      }
    });
    const res = await searchPolymarket(http, { query: 'Fed', limit: 30 });
    assert.ok(res.events.length >= 3);
    assert.ok(res.markets.length >= 3);
    assert.equal(res.markets[0].category, 'Economics');
    assert.ok(res.markets[0].tags.includes('Fed'));
    for (const m of res.markets) {
      assert.equal(PredictionMarketSchema.safeParse(m).success, true);
    }
  });

  it('fetchPolymarketTrendingEvents sends expected Gamma query params', async () => {
    const eventsFixture = loadFixture('poly_events_top.json').slice(0, 3);
    let capturedUrl = '';
    const http = createHttpClient({
      fetchImpl: async (url) => {
        capturedUrl = url;
        return new Response(JSON.stringify(eventsFixture), { status: 200 });
      }
    });
    const events = await fetchPolymarketTrendingEvents(http, { limit: 3, tagSlug: 'sports' });
    assert.equal(events.length, 3);
    assert.ok(capturedUrl.includes('active=true'));
    assert.ok(capturedUrl.includes('closed=false'));
    assert.ok(capturedUrl.includes('order=volume24hr'));
    assert.ok(capturedUrl.includes('ascending=false'));
    assert.ok(capturedUrl.includes('tag_slug=sports'));
  });

  it('fetchPolymarketMarkets supports conditionId and slug lookup', async () => {
    const sample = loadFixture('poly_markets_top.json')[0];
    const seenUrls = [];
    const http = createHttpClient({
      fetchImpl: async (url) => {
        seenUrls.push(url);
        return new Response(JSON.stringify([sample]), { status: 200 });
      }
    });
    const bySlug = await fetchPolymarketMarkets(http, { slug: sample.slug });
    const byCond = await fetchPolymarketMarkets(http, { conditionId: sample.conditionId });
    assert.equal(bySlug.length, 1);
    assert.equal(byCond.length, 1);
    assert.ok(seenUrls[0].includes('slug='));
    assert.ok(seenUrls[1].includes('condition_ids='));
  });

  it('fetchPolymarketMarketById resolves numeric ID, conditionId, slug, and event slug fallback', async () => {
    const sample = loadFixture('poly_markets_top.json')[0];
    const http = createHttpClient({
      fetchImpl: async (url) => {
        if (url.includes('/markets/7735943')) {
          return new Response(JSON.stringify(sample), { status: 200 });
        }
        return new Response(JSON.stringify([]), { status: 200 });
      }
    });
    const m = await fetchPolymarketMarketById(http, '7735943');
    assert.equal(m.marketId, '7735943');
    const missing = await fetchPolymarketMarketById(http, 'nonexistent-slug');
    assert.equal(missing, null);
  });

  it('fetchPolymarketTags parses real poly_tags.json fixture', async () => {
    const tagsFixture = loadFixture('poly_tags.json');
    const http = createHttpClient({
      fetchImpl: async () => new Response(JSON.stringify(tagsFixture), { status: 200 })
    });
    const tags = await fetchPolymarketTags(http, { limit: 50 });
    assert.equal(tags.length, tagsFixture.length);
    assert.ok(tags[0].slug.length > 0);
  });

  it('returns null gracefully on null/malformed raw Polymarket market', () => {
    assert.equal(normalizePolymarketMarket(null), null);
    assert.equal(normalizePolymarketMarket({}), null);
    assert.equal(normalizePolymarketEvent(null), null);
    assert.equal(normalizePolymarketEvent({}), null);
  });

  it('marks closed/resolved Polymarket markets properly', () => {
    const m = normalizePolymarketMarket({
      id: '555',
      slug: 'resolved-market',
      question: 'Was CPI under 3%?',
      outcomes: '["Yes","No"]',
      outcomePrices: '["1","0"]',
      active: false,
      closed: true,
      resolutionStatus: 'resolved'
    });
    assert.equal(m.status, 'resolved');
    assert.equal(m.yesPrice, 1);
    assert.equal(m.noPrice, 0);
  });
});
