import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  PredictionEventSchema,
  PredictionMarketSchema,
  createHttpClient,
  fetchKalshiEvents,
  fetchKalshiMarketByTicker,
  fetchKalshiMarkets,
  fetchKalshiTrades,
  isKalshiParlay,
  normalizeKalshiEvent,
  normalizeKalshiMarket,
  parseKalshiDollars,
  parseKalshiFp
} from '../src/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const loadFixture = (name) =>
  JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8'));

describe('Kalshi Public Trade API v2 Parser & Adapter (2026 _dollars / _fp fixtures)', () => {
  it('parseKalshiDollars parses 2026 fixed-point dollar strings accurately', () => {
    assert.equal(parseKalshiDollars('0.1200'), 0.12);
    assert.equal(parseKalshiDollars('0.0000'), 0);
    assert.equal(parseKalshiDollars('0.9950'), 0.995);
    assert.equal(parseKalshiDollars('1.0000'), 1);
  });

  it('parseKalshiDollars falls back gracefully to legacy cent integers', () => {
    assert.equal(parseKalshiDollars(undefined, 62), 0.62);
    assert.equal(parseKalshiDollars(null, 5), 0.05);
    assert.equal(parseKalshiDollars('', 0.45), 0.45);
  });

  it('parseKalshiDollars rejects out-of-range or NaN values', () => {
    assert.equal(parseKalshiDollars('1.5000'), null);
    assert.equal(parseKalshiDollars('-0.10'), null);
    assert.equal(parseKalshiDollars('abc'), null);
    assert.equal(parseKalshiDollars(undefined, undefined), null);
  });

  it('parseKalshiFp parses fixed-point contract quantities with legacy fallback', () => {
    assert.equal(parseKalshiFp('39910.82'), 39910.82);
    assert.equal(parseKalshiFp('0.00'), 0);
    assert.equal(parseKalshiFp(undefined, 1250), 1250);
    assert.equal(parseKalshiFp('-5'), null);
  });

  it('isKalshiParlay accurately detects KXMVE parlays in kalshi_markets_open.json', () => {
    const rawOpen = loadFixture('kalshi_markets_open.json').markets;
    const rawNonMve = loadFixture('kalshi_markets_non_mve.json').markets;
    assert.ok(rawOpen.some((m) => isKalshiParlay(m)), 'expected KXMVE parlays in raw open markets');
    assert.equal(
      rawNonMve.some((m) => isKalshiParlay(m)),
      false,
      'expected zero KXMVE parlays in mve_filter=exclude fixture'
    );
  });

  it('normalizes every event and nested market in 2026 kalshi_events_open.json and passes Zod', () => {
    const rawEvents = loadFixture('kalshi_events_open.json').events;
    assert.ok(rawEvents.length >= 10);
    for (const rawEv of rawEvents) {
      const ev = normalizeKalshiEvent(rawEv);
      assert.ok(ev);
      const parsed = PredictionEventSchema.safeParse(ev);
      assert.equal(parsed.success, true, `Zod failed for Kalshi event ${rawEv.event_ticker}: ${JSON.stringify(parsed.error?.issues)}`);
      assert.equal(ev.venue, 'kalshi');
      for (const m of ev.markets) {
        assert.equal(PredictionMarketSchema.safeParse(m).success, true);
      }
    }
  });

  it('extracts exact 2026 _dollars/_fp fields for KXELONMARS-99', () => {
    const ev0 = loadFixture('kalshi_events_open.json').events[0];
    const ev = normalizeKalshiEvent(ev0);
    assert.equal(ev.eventId, 'KXELONMARS-99');
    assert.equal(ev.category, 'Science & Tech');
    assert.equal(ev.markets.length, 1);
    const m = ev.markets[0];
    assert.equal(m.id, 'kalshi:KXELONMARS-99');
    assert.equal(m.bestBid, 0.1);
    assert.equal(m.bestAsk, 0.12);
    assert.equal(m.yesPrice, 0.11);
    assert.equal(m.noBid, 0.88);
    assert.equal(m.noAsk, 0.9);
    assert.equal(m.noPrice, 0.89);
    assert.equal(m.impliedProbPct, 11);
    assert.equal(m.spread, 0.02);
    assert.equal(m.spreadBps, 200);
    assert.equal(m.volume24hUsd, 90.15);
    assert.equal(m.volumeTotalUsd, 128748.36);
    assert.equal(m.openInterestUsd, 39910.82);
    assert.equal(m.oneDayPriceChange, 0);
    assert.ok(m.liquidityUsd > 100);
    assert.equal(m.url, 'https://kalshi.com/markets/kxelonmars/kxelonmars-99');
  });

  it('normalizes every market in 2026 kalshi_markets_non_mve.json and passes Zod', () => {
    const rawMarkets = loadFixture('kalshi_markets_non_mve.json').markets;
    assert.ok(rawMarkets.length >= 10);
    for (const raw of rawMarkets) {
      const m = normalizeKalshiMarket(raw);
      assert.ok(m);
      const parsed = PredictionMarketSchema.safeParse(m);
      assert.equal(parsed.success, true, `Zod failed for ${raw.ticker}: ${JSON.stringify(parsed.error?.issues)}`);
      assert.equal(m.isParlay, false);
    }
  });

  it('uses liquidity_dollars directly when present and falls back to legacy cent pricing', () => {
    const m = normalizeKalshiMarket({
      ticker: 'KXFED-26DEC-T4.25',
      event_ticker: 'KXFED-26DEC',
      title: 'Will the Fed cut rates by 25 bps in December 2026?',
      status: 'active',
      yes_bid: 61,
      yes_ask: 65,
      no_bid: 35,
      no_ask: 39,
      last_price: 63,
      previous_price: 58,
      volume: 15000,
      volume_24h: 3200,
      open_interest: 9800,
      liquidity_dollars: '25400.50'
    });
    assert.equal(m.yesPrice, 0.63);
    assert.equal(m.noPrice, 0.37);
    assert.equal(m.oneDayPriceChange, 0.05);
    assert.equal(m.liquidityUsd, 25400.5);
    assert.equal(m.volume24hUsd, 3200);
    assert.equal(m.category, 'Economics');
    assert.equal(PredictionMarketSchema.safeParse(m).success, true);
  });

  it('fetchKalshiMarkets ALWAYS passes mve_filter=exclude by default', async () => {
    const nonMve = loadFixture('kalshi_markets_non_mve.json');
    let requestedUrl = '';
    const http = createHttpClient({
      fetchImpl: async (url) => {
        requestedUrl = url;
        return new Response(JSON.stringify({ markets: nonMve.markets.slice(0, 5), cursor: '' }), { status: 200 });
      }
    });
    const markets = await fetchKalshiMarkets(http, { limit: 5 });
    assert.ok(requestedUrl.includes('mve_filter=exclude'));
    assert.ok(requestedUrl.includes('status=open'));
    assert.equal(markets.length, 5);
  });

  it('fetchKalshiMarkets omits mve_filter when includeParlays is true', async () => {
    const open = loadFixture('kalshi_markets_open.json');
    let requestedUrl = '';
    const http = createHttpClient({
      fetchImpl: async (url) => {
        requestedUrl = url;
        return new Response(JSON.stringify({ markets: open.markets.slice(0, 3), cursor: '' }), { status: 200 });
      }
    });
    const markets = await fetchKalshiMarkets(http, { limit: 3, includeParlays: true });
    assert.equal(requestedUrl.includes('mve_filter=exclude'), false);
    assert.equal(markets.length, 3);
    assert.ok(markets.some((m) => m.isParlay));
  });

  it('fetchKalshiEvents paginates via cursor up to maxPages', async () => {
    const allEvents = loadFixture('kalshi_events_open.json').events;
    let calls = 0;
    const http = createHttpClient({
      fetchImpl: async (url) => {
        calls += 1;
        if (calls === 1) {
          assert.ok(url.includes('with_nested_markets=true'));
          return new Response(
            JSON.stringify({ events: allEvents.slice(0, 2), cursor: 'NEXT_PAGE_1' }),
            { status: 200 }
          );
        }
        assert.ok(url.includes('cursor=NEXT_PAGE_1'));
        return new Response(
          JSON.stringify({ events: allEvents.slice(2, 4), cursor: 'NEXT_PAGE_2' }),
          { status: 200 }
        );
      }
    });
    const events = await fetchKalshiEvents(http, { limit: 2, maxPages: 2 });
    assert.equal(calls, 2);
    assert.equal(events.length, 4);
  });

  it('fetchKalshiMarketByTicker fetches single ticker and handles 404 gracefully', async () => {
    const sample = loadFixture('kalshi_events_open.json').events[0].markets[0];
    const http = createHttpClient({
      fetchImpl: async (url) => {
        if (url.endsWith('/markets/KXELONMARS-99')) {
          return new Response(JSON.stringify({ market: sample }), { status: 200 });
        }
        return new Response('Not Found', { status: 404 });
      }
    });
    const found = await fetchKalshiMarketByTicker(http, 'kalshi:kxelonmars-99');
    assert.equal(found.ticker, 'KXELONMARS-99');
    const missing = await fetchKalshiMarketByTicker(http, 'KXNOPE-99');
    assert.equal(missing, null);
  });

  it('fetchKalshiTrades parses 2026 kalshi_trades.json _dollars and _fp fields', async () => {
    const tradesFixture = loadFixture('kalshi_trades.json');
    const http = createHttpClient({
      fetchImpl: async (url) => {
        assert.ok(url.includes('/markets/trades?ticker=KXBTC15M-26DEC121345-45'));
        return new Response(JSON.stringify(tradesFixture), { status: 200 });
      }
    });
    const trades = await fetchKalshiTrades(http, 'KXBTC15M-26DEC121345-45', { limit: 10 });
    assert.ok(trades.length >= 2);
    assert.equal(trades[0].count, 1.62);
    assert.equal(trades[0].yesPrice, 0.6);
    assert.equal(trades[0].noPrice, 0.4);
    assert.equal(trades[0].takerSide, 'yes');
  });

  it('returns null gracefully on malformed Kalshi objects', () => {
    assert.equal(normalizeKalshiMarket(null), null);
    assert.equal(normalizeKalshiMarket({}), null);
    assert.equal(normalizeKalshiEvent(null), null);
    assert.equal(normalizeKalshiEvent({ event_ticker: 'KXMVE-123', title: 'Parlay' }), null);
  });
});
