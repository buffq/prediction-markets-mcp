# Contributing to `@buffq/prediction-markets-mcp`

Thank you for contributing! This project follows a strict pure-HTTP, minimal-dependency, deterministic-analytics architecture.

## Development Setup

```bash
git clone https://github.com/buffq/prediction-markets-mcp.git
cd prediction-markets-mcp
npm install
npm test
```

## Guidelines

1. **Keep runtime dependencies minimal**: Only `zod` is allowed in `dependencies`. Never add headless browsers, Playwright/Puppeteer, or heavy frameworks.
2. **Official public APIs only**: All network calls must pass through `src/http.js` and remain within `ALLOWED_API_HOSTS` (`gamma-api.polymarket.com`, `clob.polymarket.com`, `api.elections.kalshi.com`).
3. **Never touch retired endpoints**: Do not call `clob.polymarket.com/prices-history` (HTTP 410).
4. **Offline determinism**: Every parser, orderbook calculation, and arbitrage guard change must include offline unit tests in `tests/*.test.js` that run with zero network access (`npm test`).
5. **Live smoke test**: Before opening a PR touching venue adapters, run `npm run test:live` to verify live Polymarket and Kalshi schema compatibility.
