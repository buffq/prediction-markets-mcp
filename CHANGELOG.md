# Changelog

All notable changes to `@buffq/prediction-markets-mcp` are documented in this file.

## [1.0.0] - 2026-12-12

### Added
- Pure-HTTP Polymarket Gamma + CLOB API adapter (`src/polymarket.js`) with safe JSON-string & native-array parsing for `outcomes`, `outcomePrices`, and `clobTokenIds` (without calling retired `/prices-history`).
- Pure-HTTP Kalshi Public Trade API v2 adapter (`src/kalshi.js`) supporting 2026 fixed-point `_dollars` and `_fp` string schemas, automatic `mve_filter=exclude` parlay filtering, and legacy cent fallbacks.
- Unified L2 orderbook engine (`src/orderbook.js`) converting Polymarket CLOB and Kalshi `orderbook_fp` (including exact NO-bid -> YES-ask `1 - p` inversion) into one normalized structure with notional spread bps, top-5 USD depth, and `$1,000` VWAP slippage simulation.
- Deterministic zero-LLM cross-venue Polymarket <-> Kalshi arbitrage & probability spread radar (`src/arbitrage.js`) with canonical entity, typed threshold, and date anchor matching plus hard mismatch rejection guards.
- Zero-dependency JSON-RPC 2.0 stdio MCP server (`2025-03-26` & `2024-11-05`) exposing 5 quant tools (`search_prediction_markets`, `list_trending_events`, `get_market_detail`, `get_orderbook_depth`, `find_cross_venue_spreads`).
- CLI (`prediction-markets-mcp`) supporting `search`, `trending`, `market`, `orderbook`, `spreads`, and `serve` with `json`, `table`, and `markdown` output formats.
- 100+ offline deterministic unit tests using captured 2026 live API fixtures plus live smoke verification.
