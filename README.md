# prediction-markets-mcp

**Fast, zero-API-key pure-HTTP Polymarket & Kalshi Prediction Markets CLI, ESM SDK, and Local Stdio MCP Server — with Unified L2 Orderbooks, `$1,000` VWAP Slippage, and Deterministic Cross-Venue Arbitrage Radar.**

[![npm version](https://img.shields.io/npm/v/%40buffq%2Fprediction-markets-mcp.svg)](https://www.npmjs.com/package/@buffq/prediction-markets-mcp)
[![CI](https://github.com/buffq/prediction-markets-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/buffq/prediction-markets-mcp/actions/workflows/ci.yml)
[![Node >=20](https://img.shields.io/badge/node-%3E%3D20.0.0-brightgreen.svg)](https://nodejs.org)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![Zero Browser](https://img.shields.io/badge/runtime-pure--HTTP%20%7C%20zero%20API%20key-0ea5e9.svg)](#architecture)
[![Glama MCP Server](https://glama.ai/mcp/servers/buffq/prediction-markets-mcp/badges/score.svg)](https://glama.ai/mcp/servers/buffq/prediction-markets-mcp)

[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-buffq-prediction-markets-mcp-a0146aec/badge.svg)](https://www.tensorblock.co/mcp/servers/github-buffq-prediction-markets-mcp-a0146aec)

[English](./README.md) | [简体中文](./README_CN.md)

Query official public **Polymarket (Gamma + CLOB)** and **Kalshi (Trade API v2)** JSON APIs directly from your terminal, Node.js scripts, or AI agents (Claude, Cursor, Windsurf, Antigravity) with **zero API keys**, **zero headless browsers**, and **only 1 runtime dependency (`zod`)**.

- **2026 Schema Ready:** Native support for Kalshi's fixed-point `_dollars` & `_fp` string fields (with automatic `mve_filter=exclude` sports parlay filtering) and Polymarket's JSON-encoded `outcomes` / `outcomePrices` / `clobTokenIds` arrays.
- **Unified L2 Orderbook & Microstructure Math:** Normalizes Polymarket CLOB bids/asks and Kalshi `orderbook_fp` (inverting Kalshi NO bids `p` into executable YES asks `1 - p`) into one schema with notional spread in basis points, top-5 USD depth, and `$1,000` VWAP slippage simulation.
- **Zero-LLM Cross-Venue Arbitrage Radar:** Deterministically matches Polymarket <-> Kalshi contracts using canonical entities, typed numeric thresholds (`$100k`, `25 bps`, `3.5%`), and date/year anchors with strict anti-false-positive mismatch rejection guards.

---

## Architecture

```mermaid
flowchart LR
    U["AI Agent / Claude / Cursor / Antigravity / CLI / SDK"] --> M["Zero-Dep Stdio MCP Server & CLI"]
    M --> C["Pure-HTTP PredictionHttpClient (Allowlisted Hosts · Retry · Timeout)"]
    C --> PG["Polymarket Gamma API (events / markets / public-search / tags)"]
    C --> PC["Polymarket CLOB API (book / midpoint / spread)"]
    C --> KV["Kalshi Trade API v2 (events / markets mve_filter=exclude / orderbook_fp / trades)"]
    PG --> N["Unified Market & Event Normalizers (Strict Zod v3)"]
    KV --> N
    PC --> OB["Unified L2 Orderbook Engine (NO->YES Ask Inversion · Spread bps · $1k Slippage)"]
    KV --> OB
    N --> ARB["Deterministic Cross-Venue Arbitrage Radar (Entities · Thresholds · Dates · Mismatch Guards)"]
    OB --> ARB
    N --> O["JSON / Table / Markdown / MCP structuredContent"]
    ARB --> O
```

---

## 5-Second Quickstart

Requires **Node.js >= 20**. No API keys, no `.env`, no browser downloads.

```bash
# List top trending events across Polymarket & Kalshi
npx -y @buffq/prediction-markets-mcp trending --limit 10 --format table

# Search live Fed / macro / crypto markets across both venues
npx -y @buffq/prediction-markets-mcp search "Fed interest rate" --platforms polymarket,kalshi --format markdown

# Inspect live Kalshi or Polymarket L2 orderbook depth, spread bps & $1,000 slippage
npx -y @buffq/prediction-markets-mcp orderbook KXELONMARS-99 --venue kalshi --format table

# Run the deterministic Polymarket <-> Kalshi arbitrage & spread radar
npx -y @buffq/prediction-markets-mcp spreads --min-confidence 0.45 --format table
```

Or install globally / inside your project:

```bash
npm install -g @buffq/prediction-markets-mcp
# or
npm install @buffq/prediction-markets-mcp
```

---

## Local MCP Server (Claude Desktop, Cursor, Windsurf, Antigravity)

`prediction-markets-mcp serve` runs a **zero-dependency JSON-RPC 2.0 stdio MCP server** (`2025-03-26` & `2024-11-05`) completely locally — **no API key needed**, stdout strictly valid JSON-RPC.

### Claude Desktop / Cursor / Antigravity Config

```json
{
  "mcpServers": {
    "prediction-markets": {
      "command": "npx",
      "args": ["-y", "@buffq/prediction-markets-mcp", "serve"]
    }
  }
}
```

### Exposed MCP Tools (5)

All 5 tools are strictly read-only with complete JSON Schemas and MCP `annotations`:

| Tool | Description | Key Parameters |
|---|---|---|
| `search_prediction_markets` | Unified live market search across Polymarket & Kalshi with volume/liquidity/category/parlay filters and optional live L2 orderbooks | `query`, `platforms`, `category`, `minVolume24hUsd`, `minLiquidityUsd`, `includeParlays`, `includeOrderbook`, `sortBy`, `limit` |
| `list_trending_events` | Top trending active events across Polymarket & Kalshi ranked by 24h volume & open interest | `platforms`, `category`, `query`, `includeParlays`, `limit` |
| `get_market_detail` | Single-market metadata, probability, spread, rules, optional live L2 orderbook & Kalshi trade tape | `id`, `venue`, `includeOrderbook`, `includeTrades`, `depth` |
| `get_orderbook_depth` | Unified L2 orderbook with sorted YES bids/asks, Kalshi NO-bid->YES-ask inversion, spread bps, top-5 USD depth & `$1,000` VWAP slippage | `marketId`, `venue`, `tokenId`, `depth` |
| `find_cross_venue_spreads` | Deterministic zero-LLM Polymarket <-> Kalshi matcher & two-way cross-venue arb edge calculator (`EXECUTABLE_ARB`, `PRICE_DIVERGENCE`, `ALIGNED`) | `query`, `category`, `minConfidence`, `minSpreadGapPct`, `enrichOrderbooks`, `limit` |

---

## Microstructure & Cross-Venue Arbitrage Math

1. **Kalshi Orderbook Inversion:** Kalshi Trade API v2 returns `orderbook_fp.yes_dollars` (YES bids) and `orderbook_fp.no_dollars` (NO bids). Every NO bid at price `p` is converted to an executable **YES ask** at `round(1 - p, 4)` with identical contract size, then bids are sorted descending and asks ascending to match Polymarket CLOB 1:1.
2. **Notional Basis Points:** Spread (`(bestAsk - bestBid) * 10000`) and cross-venue arbitrage edge (`(1 - (yesCost + noCost)) * 10000`) are both expressed in basis points of `$1.00` binary settlement notional (`1¢ = 100 bps`), making execution costs and cross-venue edges directly comparable.
3. **Two-Way Arb Check:** For every matched Polymarket <-> Kalshi contract pair, the engine evaluates BOTH executable legs (`buy Poly YES + buy Kalshi NO` and `buy Kalshi YES + buy Poly NO`) and tags `pricingBasis: "executable_ask" | "mid_indicative"`.
4. **Anti-False-Positive Guards:** Conflicting explicit years (`2026` vs `2028`), conflicting months (`January` vs `June`), conflicting same-unit numeric thresholds (`$100k` vs `$150k`, `25 bps` vs `50 bps`), and inverted polarity (`rate_cut` vs `rate_hike`, `above` vs `below`) are deterministically rejected with confidence `0`.

---

## ESM SDK Usage

```javascript
import {
  searchMarkets,
  listTrendingEvents,
  getMarketDetail,
  getOrderbookDepth,
  findCrossVenueSpreads
} from '@buffq/prediction-markets-mcp';

// 1. Search live Polymarket + Kalshi markets
const { markets } = await searchMarkets({
  query: 'Fed',
  platforms: ['polymarket', 'kalshi'],
  minVolume24hUsd: 1000,
  limit: 10
});

// 2. Inspect unified L2 orderbook + $1,000 VWAP slippage
const book = await getOrderbookDepth({ venue: 'kalshi', marketId: 'KXELONMARS-99' });
console.log(book.bestBid, book.bestAsk, book.spreadBps, book.slippage1kUsd);

// 3. Run deterministic Polymarket <-> Kalshi arbitrage radar
const { spreads } = await findCrossVenueSpreads({
  query: 'Fed',
  minConfidence: 0.45,
  enrichOrderbooks: true
});
```

---

## Need Scheduled Cloud Monitoring, Probability-Shift Alerts & Bulk Datasets?

Use our managed Apify Store Actor — [**ClearBid Polymarket & Kalshi Prediction Markets Scraper (+ Arbitrage)**](https://apify.com/clearbid-data/polymarket-kalshi-prediction-markets-scraper):

- Runs in **256 MB RAM** via pure HTTP (`$0.80 / 1,000 validated records` — undercutting `$1–$3/1k` browser scrapers by 20%–73%).
- Built-in **Named KV Store Probability-Shift Tracker** (`alertChannel` + `minProbabilityDeltaPct`): only emits and bills markets that are new OR shifted by `>= N` percentage points since the previous scheduled run.
- Ready-to-import **n8n Arbitrage & Odds-Shift Alert Workflow** to Slack, Discord, Telegram, or Google Sheets.

---

## License

MIT © [buffq / ClearBid Data](./LICENSE)
