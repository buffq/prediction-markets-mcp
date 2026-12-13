import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  MCP_TOOLS,
  assertAllowedApiUrl,
  createHttpClient,
  detectVenueFromId,
  dispatchJsonRpcMessage,
  findCrossVenueSpreads,
  getMarketDetail,
  getOrderbookDepth,
  handleToolCall,
  interleaveByVenue,
  listTrendingEvents,
  mapWithConcurrency,
  matchesMarketFilters,
  parseCliArgs,
  runCli,
  searchMarkets,
  sortMarkets
} from '../src/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const loadFixture = (name) =>
  JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8'));

function createMockFixtureHttp() {
  const polyEvents = loadFixture('poly_events_top.json');
  const polyMarkets = loadFixture('poly_markets_top.json');
  const polySearch = loadFixture('poly_public_search.json');
  const polyBook = loadFixture('poly_clob_book.json');
  const kalshiEvents = loadFixture('kalshi_events_open.json');
  const kalshiMarkets = loadFixture('kalshi_markets_non_mve.json');
  const kalshiBook = loadFixture('kalshi_orderbook_liquid.json');
  const kalshiTrades = loadFixture('kalshi_trades.json');

  return createHttpClient({
    fetchImpl: async (url) => {
      assert.equal(url.includes('/prices-history'), false, 'MUST NEVER call retired /prices-history endpoint');
      if (url.startsWith('https://gamma-api.polymarket.com/public-search')) {
        return new Response(JSON.stringify(polySearch), { status: 200 });
      }
      if (url.startsWith('https://gamma-api.polymarket.com/events')) {
        return new Response(JSON.stringify(polyEvents), { status: 200 });
      }
      if (url.startsWith('https://gamma-api.polymarket.com/markets/')) {
        return new Response(JSON.stringify(polyMarkets[0]), { status: 200 });
      }
      if (url.startsWith('https://gamma-api.polymarket.com/markets')) {
        return new Response(JSON.stringify(polyMarkets), { status: 200 });
      }
      if (url.startsWith('https://clob.polymarket.com/book')) {
        return new Response(JSON.stringify(polyBook), { status: 200 });
      }
      if (url.startsWith('https://api.elections.kalshi.com/trade-api/v2/events')) {
        return new Response(JSON.stringify({ events: kalshiEvents.events, cursor: '' }), { status: 200 });
      }
      if (url.startsWith('https://api.elections.kalshi.com/trade-api/v2/markets/trades')) {
        return new Response(JSON.stringify(kalshiTrades), { status: 200 });
      }
      if (url.includes('/orderbook')) {
        return new Response(JSON.stringify(kalshiBook), { status: 200 });
      }
      if (url.startsWith('https://api.elections.kalshi.com/trade-api/v2/markets/KXELONMARS-99')) {
        return new Response(JSON.stringify({ market: kalshiEvents.events[0].markets[0] }), { status: 200 });
      }
      if (url.startsWith('https://api.elections.kalshi.com/trade-api/v2/markets')) {
        return new Response(JSON.stringify({ markets: kalshiMarkets.markets, cursor: '' }), { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    }
  });
}

describe('HTTP Guardrails, Client Orchestrator, MCP Server & CLI', () => {
  it('assertAllowedApiUrl permits official Polymarket & Kalshi hosts and blocks SSRF/HTTP', () => {
    assert.ok(assertAllowedApiUrl('https://gamma-api.polymarket.com/events'));
    assert.ok(assertAllowedApiUrl('https://clob.polymarket.com/book?token_id=123'));
    assert.ok(assertAllowedApiUrl('https://api.elections.kalshi.com/trade-api/v2/events'));
    assert.throws(() => assertAllowedApiUrl('http://gamma-api.polymarket.com/events'), /non-HTTPS/i);
    assert.throws(() => assertAllowedApiUrl('https://169.254.169.254/latest/meta-data'), /Disallowed API host/i);
    assert.throws(() => assertAllowedApiUrl('https://evil.example.com/api'), /Disallowed API host/i);
    assert.throws(() => assertAllowedApiUrl('not-a-url'), /Invalid API URL/i);
  });

  it('PredictionHttpClient retries transient 429/503 and returns parsed JSON on recovery', async () => {
    let attempts = 0;
    const http = createHttpClient({
      baseDelayMs: 50,
      maxRetries: 2,
      fetchImpl: async () => {
        attempts += 1;
        if (attempts === 1) return new Response('Rate limited', { status: 429 });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
    });
    const res = await http.getJson('https://gamma-api.polymarket.com/tags');
    assert.deepEqual(res, { ok: true });
    assert.equal(attempts, 2);
    assert.equal(http.stats.retries, 1);
  });

  it('PredictionHttpClient returns null on 404 when allowNotFound=true', async () => {
    const http = createHttpClient({
      fetchImpl: async () => new Response('Missing', { status: 404 })
    });
    const res = await http.getJson('https://api.elections.kalshi.com/trade-api/v2/markets/NOPE', {
      allowNotFound: true
    });
    assert.equal(res, null);
  });

  it('mapWithConcurrency bounds parallel workers and preserves input order', async () => {
    let active = 0;
    let peak = 0;
    const out = await mapWithConcurrency([1, 2, 3, 4, 5, 6], 2, async (n) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 10));
      active -= 1;
      return n * 10;
    });
    assert.deepEqual(out, [10, 20, 30, 40, 50, 60]);
    assert.ok(peak <= 2);
  });

  it('detectVenueFromId classifies Kalshi tickers vs Polymarket slugs/IDs/conditionIds', () => {
    assert.equal(detectVenueFromId('KXELONMARS-99'), 'kalshi');
    assert.equal(detectVenueFromId('kalshi:KXFED-26DEC'), 'kalshi');
    assert.equal(detectVenueFromId('FED-26DEC-T4.25'), 'kalshi');
    assert.equal(detectVenueFromId('0x010cd828114bb77cb434a4c64960b16c'), 'polymarket');
    assert.equal(detectVenueFromId('7735943'), 'polymarket');
    assert.equal(detectVenueFromId('fed-decision-in-january-2026'), 'polymarket');
    assert.equal(detectVenueFromId('anything', 'kalshi'), 'kalshi');
  });

  it('matchesMarketFilters and sortMarkets handle volume, liquidity, category, query, and parlay rules', () => {
    const m1 = { title: 'Fed rate cut', category: 'Economics', tags: ['Fed'], volume24hUsd: 5000, liquidityUsd: 20000, volumeTotalUsd: 50000, oneDayPriceChange: 0.02, endDateIso: '2026-06-01T00:00:00Z', isParlay: false };
    const m2 = { title: 'Sports parlay', category: 'Sports', tags: [], volume24hUsd: 9000, liquidityUsd: 1000, volumeTotalUsd: 9000, oneDayPriceChange: 0.15, endDateIso: '2026-01-01T00:00:00Z', isParlay: true };
    assert.equal(matchesMarketFilters(m1, { query: 'fed cut', minVolume24hUsd: 1000 }), true);
    assert.equal(matchesMarketFilters(m2, { includeParlays: false }), false);
    assert.equal(matchesMarketFilters(m2, { includeParlays: true }), true);
    assert.equal(sortMarkets([m1, m2], 'liquidity')[0], m1);
    assert.equal(sortMarkets([m1, m2], 'priceChange')[0], m2);
    assert.equal(sortMarkets([m1, m2], 'closingSoon')[0], m2);
  });

  it('interleaveByVenue balances Polymarket and Kalshi results round-robin', () => {
    const mixed = interleaveByVenue([{ v: 'p1' }, { v: 'p2' }], [{ v: 'k1' }, { v: 'k2' }], 3);
    assert.deepEqual(mixed.map((x) => x.v), ['p1', 'k1', 'p2']);
  });

  it('searchMarkets runs dual-venue fixture scan and supports orderbook enrichment', async () => {
    const http = createMockFixtureHttp();
    const res = await searchMarkets(
      { platforms: ['polymarket', 'kalshi'], limit: 6, interleaveVenues: true, includeOrderbook: true },
      { http }
    );
    assert.equal(res.markets.length, 6);
    assert.ok(res.markets.some((m) => m.venue === 'polymarket'));
    assert.ok(res.markets.some((m) => m.venue === 'kalshi'));
    assert.ok(res.stats.orderbooksFetched >= 4);
  });

  it('listTrendingEvents returns balanced dual-venue events', async () => {
    const http = createMockFixtureHttp();
    const res = await listTrendingEvents({ limit: 8 }, { http });
    assert.equal(res.events.length, 8);
    assert.ok(res.events.some((e) => e.venue === 'polymarket'));
    assert.ok(res.events.some((e) => e.venue === 'kalshi'));
  });

  it('getMarketDetail fetches Kalshi market + orderbook + trades and Polymarket market + CLOB book', async () => {
    const http = createMockFixtureHttp();
    const kDetail = await getMarketDetail(
      { id: 'KXELONMARS-99', includeOrderbook: true, includeTrades: true },
      { http }
    );
    assert.equal(kDetail.found, true);
    assert.equal(kDetail.venue, 'kalshi');
    assert.ok(kDetail.orderbook && kDetail.orderbook.bestAsk === 0.03);
    assert.ok(kDetail.recentTrades.length >= 2);

    const pDetail = await getMarketDetail({ id: '7735943', includeOrderbook: true }, { http });
    assert.equal(pDetail.found, true);
    assert.equal(pDetail.venue, 'polymarket');
    assert.ok(pDetail.orderbook && pDetail.orderbook.bestBid === 0.999);
  });

  it('getOrderbookDepth resolves both Kalshi ticker and Polymarket slug/tokenId', async () => {
    const http = createMockFixtureHttp();
    const kBook = await getOrderbookDepth({ marketId: 'KXELONMARS-99', venue: 'kalshi' }, { http });
    assert.equal(kBook.venue, 'kalshi');
    assert.equal(kBook.bestAsk, 0.03);

    const pBook = await getOrderbookDepth({ marketId: '7735943', venue: 'polymarket' }, { http });
    assert.equal(pBook.venue, 'polymarket');
    assert.equal(pBook.bestBid, 0.999);
  });

  it('findCrossVenueSpreads executes end-to-end against fixture HTTP client', async () => {
    const http = createMockFixtureHttp();
    const res = await findCrossVenueSpreads({ minConfidence: 0.45 }, { http });
    assert.ok(Array.isArray(res.spreads));
    assert.ok(res.stats.polymarketCandidates > 0);
    assert.ok(res.stats.kalshiCandidates > 0);
  });

  it('MCP JSON-RPC initialize negotiates 2025-03-26 and 2024-11-05 cleanly', async () => {
    const r1 = await dispatchJsonRpcMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-03-26' }
    });
    assert.equal(r1.result.protocolVersion, '2025-03-26');
    assert.equal(r1.result.serverInfo.name, 'prediction-markets-mcp');

    const r2 = await dispatchJsonRpcMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'initialize',
      params: { protocolVersion: '2024-11-05' }
    });
    assert.equal(r2.result.protocolVersion, '2024-11-05');
  });

  it('MCP tools/list exposes all 5 quant tools with readOnlyHint annotations', async () => {
    const res = await dispatchJsonRpcMessage({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
    const names = res.result.tools.map((t) => t.name);
    assert.deepEqual(names, [
      'search_prediction_markets',
      'list_trending_events',
      'get_market_detail',
      'get_orderbook_depth',
      'find_cross_venue_spreads'
    ]);
    for (const tool of MCP_TOOLS) {
      assert.equal(tool.annotations.readOnlyHint, true);
      assert.equal(tool.annotations.destructiveHint, false);
    }
  });

  it('MCP handles notifications (null reply), ping, unknown methods, and invalid requests', async () => {
    const notif = await dispatchJsonRpcMessage({ jsonrpc: '2.0', method: 'notifications/initialized' });
    assert.equal(notif, null);

    const ping = await dispatchJsonRpcMessage({ jsonrpc: '2.0', id: 4, method: 'ping' });
    assert.deepEqual(ping.result, {});

    const missing = await dispatchJsonRpcMessage({ jsonrpc: '2.0', id: 5, method: 'nope/method' });
    assert.equal(missing.error.code, -32601);

    const invalid = await dispatchJsonRpcMessage(null);
    assert.equal(invalid.error.code, -32600);
  });

  it('MCP tools/call dispatches all 5 tools and validates missing arguments', async () => {
    const fakeDeps = {
      searchMarkets: async () => ({ markets: [{ id: 'kalshi:KX1' }], stats: { returned: 1 } }),
      listTrendingEvents: async () => ({ events: [{ id: 'poly:e1' }], stats: { returned: 1 } }),
      getMarketDetail: async (o) => ({ found: true, id: o.id }),
      getOrderbookDepth: async (o) => ({ venue: 'kalshi', marketId: o.marketId }),
      findCrossVenueSpreads: async () => ({ spreads: [], stats: { matchedPairs: 0 } })
    };

    const c1 = await handleToolCall('search_prediction_markets', { query: 'Fed' }, fakeDeps);
    assert.equal(c1.structuredContent.count, 1);

    const c2 = await handleToolCall('list_trending_events', { limit: 5 }, fakeDeps);
    assert.equal(c2.structuredContent.count, 1);

    const c3 = await handleToolCall('get_market_detail', { id: 'KX1' }, fakeDeps);
    assert.equal(c3.structuredContent.found, true);

    const c4 = await handleToolCall('get_orderbook_depth', { marketId: 'KX1' }, fakeDeps);
    assert.equal(c4.structuredContent.marketId, 'KX1');

    const c5 = await handleToolCall('find_cross_venue_spreads', { minConfidence: 0.5 }, fakeDeps);
    assert.equal(c5.structuredContent.count, 0);

    const errMissing = await handleToolCall('get_market_detail', {}, fakeDeps);
    assert.equal(errMissing.isError, true);

    const errUnknown = await dispatchJsonRpcMessage(
      { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'does_not_exist', arguments: {} } },
      fakeDeps
    );
    assert.equal(errUnknown.result.isError, true);
  });

  it('CLI parseCliArgs and runCli handle --version, --help, and json/table/markdown formats', async () => {
    const parsed = parseCliArgs(['search', 'Fed', '--platforms', 'polymarket,kalshi', '--limit=5', '--orderbook']);
    assert.equal(parsed.command, 'search');
    assert.deepEqual(parsed.positionals, ['Fed']);
    assert.equal(parsed.flags.platforms, 'polymarket,kalshi');
    assert.equal(parsed.flags.limit, '5');
    assert.equal(parsed.flags.orderbook, true);

    const capture = () => {
      let out = '';
      let err = '';
      return {
        stdout: { write: (s) => { out += s; } },
        stderr: { write: (s) => { err += s; } },
        get out() { return out; },
        get err() { return err; }
      };
    };

    const cVer = capture();
    assert.equal(await runCli(['--version'], cVer), 0);
    assert.equal(cVer.out.trim(), '1.0.0');

    const cHelp = capture();
    assert.equal(await runCli(['--help'], cHelp), 0);
    assert.ok(cHelp.out.includes('prediction-markets-mcp'));

    const cBad = capture();
    assert.equal(await runCli(['search', '--format', 'xml'], cBad), 1);
    assert.ok(cBad.err.includes('Unsupported --format'));

    const cMd = capture();
    const code = await runCli(['trending', '--format', 'markdown'], {
      ...cMd,
      listTrendingEvents: async () => ({
        events: [
          {
            venue: 'kalshi',
            category: 'Economics',
            volume24hUsd: 25000,
            volumeTotalUsd: 120000,
            marketCount: 3,
            topMarketYesPrice: 0.45,
            title: 'Fed January 2027 Decision'
          }
        ],
        stats: { returned: 1 }
      })
    });
    assert.equal(code, 0);
    assert.ok(cMd.out.includes('| Venue | Category |'));
    assert.ok(cMd.out.includes('Fed January 2027 Decision'));
  });
});
