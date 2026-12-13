/**
 * CLI runner for `@buffq/prediction-markets-mcp`.
 *
 * Commands:
 *   search [query]       Search markets across Polymarket & Kalshi
 *   trending             List top trending events across Polymarket & Kalshi
 *   market <id>          Fetch single market detail (+ optional orderbook & trades)
 *   orderbook <id>       Fetch unified L2 orderbook, spread bps, top-5 depth & $1k slippage
 *   spreads              Scan deterministic Polymarket <-> Kalshi arbitrage & spread radar
 *   serve                Start local zero-dep stdio MCP server (JSON-RPC 2.0)
 */

import {
  findCrossVenueSpreads,
  getMarketDetail,
  getOrderbookDepth,
  listTrendingEvents,
  searchMarkets
} from './client.js';
import { SERVER_INFO, startMcpServer } from './mcp/server.js';

export const CLI_VERSION = SERVER_INFO.version;

export const HELP_TEXT = `prediction-markets-mcp v${CLI_VERSION}
Zero-API-key pure-HTTP Polymarket & Kalshi prediction markets CLI, SDK, and stdio MCP server.

USAGE:
  prediction-markets-mcp <command> [options]

COMMANDS:
  search [query]      Search live markets across Polymarket & Kalshi
  trending            List top trending events ranked by 24h volume & open interest
  market <id>         Fetch single market details (Polymarket slug/id/0x... or Kalshi ticker)
  orderbook <id>      Fetch unified L2 orderbook depth, spread bps & $1,000 VWAP slippage
  spreads             Scan cross-venue Polymarket <-> Kalshi arbitrage & probability spreads
  serve               Start zero-dep JSON-RPC 2.0 stdio MCP server

COMMON OPTIONS:
  --platforms <list>  Comma-separated venues: polymarket,kalshi (default: polymarket,kalshi)
  --query <text>      Keyword query filter
  --category <name>   Category filter (Economics, Crypto, Politics, Sports, Science & Tech, Climate)
  --limit <n>         Maximum items to return (default: 20)
  --format <fmt>      Output format: json | table | markdown (default: table)
  --orderbook         Enrich results with live L2 orderbook depth & $1k slippage
  --include-parlays   Include Kalshi multi-leg sports parlays (KXMVE...)
  --min-vol <usd>     Minimum 24h volume in USD
  --min-liq <usd>     Minimum liquidity in USD
  --sort <mode>       volume24h | liquidity | volumeTotal | priceChange | closingSoon
  --venue <v>         Explicit venue for market/orderbook: polymarket | kalshi
  --depth <n>         Kalshi orderbook depth levels (default: 10)
  --trades            Include recent Kalshi public trades on 'market' command
  --min-confidence    Minimum match confidence 0..1 for 'spreads' (default: 0.45)
  --min-gap <pct>     Minimum probability gap % for 'spreads' (default: 0)
  -v, --version       Print version
  -h, --help          Show this help text

EXAMPLES:
  prediction-markets-mcp trending --limit 10 --format table
  prediction-markets-mcp search "Fed interest rate" --platforms polymarket,kalshi --format markdown
  prediction-markets-mcp orderbook KXELONMARS-99 --venue kalshi --format json
  prediction-markets-mcp spreads --query "Fed" --min-confidence 0.45 --format table
  prediction-markets-mcp serve
`;

/**
 * Parse CLI argv into command, positionals, and typed flags.
 */
export function parseCliArgs(argv) {
  const args = Array.isArray(argv) ? argv : [];
  const positionals = [];
  const flags = {};

  const booleanFlags = new Set([
    'help', 'h', 'version', 'v', 'orderbook', 'include-parlays', 'trades', 'no-orderbook'
  ]);

  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token === '-h' || token === '--help') {
      flags.help = true;
    } else if (token === '-v' || token === '--version') {
      flags.version = true;
    } else if (token.startsWith('--')) {
      const eqIdx = token.indexOf('=');
      if (eqIdx !== -1) {
        const key = token.slice(2, eqIdx);
        flags[key] = token.slice(eqIdx + 1);
      } else {
        const key = token.slice(2);
        if (booleanFlags.has(key)) {
          flags[key] = true;
        } else if (i + 1 < args.length && !args[i + 1].startsWith('--')) {
          flags[key] = args[i + 1];
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positionals.push(token);
    }
  }

  return {
    command: positionals[0] || '',
    positionals: positionals.slice(1),
    flags
  };
}

function fmtUsd(val) {
  if (val === null || val === undefined) return '—';
  if (val >= 1_000_000) return `$${(val / 1_000_000).toFixed(2)}M`;
  if (val >= 1_000) return `$${(val / 1_000).toFixed(1)}k`;
  return `$${Number(val).toFixed(0)}`;
}

function fmtPct(val) {
  if (val === null || val === undefined) return '—';
  return `${Number(val).toFixed(1)}%`;
}

function truncate(str, max) {
  const text = String(str ?? '').replace(/\s+/g, ' ').trim();
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1)}…`;
}

export function formatRowsAsTable(headers, rows) {
  const widths = headers.map((h, i) =>
    Math.max(h.length, ...rows.map((r) => String(r[i] ?? '').length))
  );
  const sep = widths.map((w) => '-'.repeat(w)).join('  ');
  const formatLine = (cols) => cols.map((c, i) => String(c ?? '').padEnd(widths[i])).join('  ');
  return [formatLine(headers), sep, ...rows.map(formatLine)].join('\n');
}

export function formatRowsAsMarkdown(headers, rows) {
  const esc = (v) => String(v ?? '').replace(/\|/g, '\\|');
  const head = `| ${headers.map(esc).join(' | ')} |`;
  const divider = `| ${headers.map(() => '---').join(' | ')} |`;
  const body = rows.map((r) => `| ${r.map(esc).join(' | ')} |`);
  return [head, divider, ...body].join('\n');
}

function renderRecords(format, headers, rows, rawPayload) {
  const fmt = String(format || 'table').toLowerCase();
  if (fmt === 'json') return JSON.stringify(rawPayload, null, 2);
  if (fmt === 'markdown' || fmt === 'md') return formatRowsAsMarkdown(headers, rows);
  return formatRowsAsTable(headers, rows);
}

/**
 * Execute the CLI and return exit code (0 = ok, 1 = error).
 */
export async function runCli(argv, deps = {}) {
  const stdout = deps.stdout ?? process.stdout;
  const stderr = deps.stderr ?? process.stderr;
  const writeOut = (text) => stdout.write(`${text}\n`);
  const writeErr = (text) => stderr.write(`${text}\n`);

  const { command, positionals, flags } = parseCliArgs(argv);

  if (flags.version) {
    writeOut(CLI_VERSION);
    return 0;
  }

  if (flags.help || !command || command === 'help') {
    writeOut(HELP_TEXT);
    return 0;
  }

  if (command === 'serve') {
    const startFn = deps.startMcpServer ?? startMcpServer;
    startFn({ input: deps.stdin ?? process.stdin, output: stdout, deps: deps.mcpDeps ?? {} });
    return 0;
  }

  const format = String(flags.format || 'table').toLowerCase();
  const validFormats = ['json', 'table', 'markdown', 'md'];
  if (!validFormats.includes(format)) {
    writeErr(`Unsupported --format "${format}". Expected one of: json, table, markdown`);
    return 1;
  }

  try {
    if (command === 'search') {
      const searchFn = deps.searchMarkets ?? searchMarkets;
      const query = flags.query ?? positionals.join(' ');
      const res = await searchFn({
        query: query || undefined,
        platforms: flags.platforms,
        category: flags.category,
        minVolume24hUsd: flags['min-vol'] ? Number(flags['min-vol']) : 0,
        minLiquidityUsd: flags['min-liq'] ? Number(flags['min-liq']) : 0,
        includeParlays: flags['include-parlays'] === true,
        includeOrderbook: flags.orderbook === true,
        sortBy: flags.sort || 'volume24h',
        limit: flags.limit ? Number(flags.limit) : 20
      });
      const headers = ['Venue', 'Ticker', 'Yes%', 'Spread(bps)', '24h Vol', 'Liquidity', 'Question'];
      const rows = res.markets.map((m) => [
        m.venue,
        truncate(m.ticker, 26),
        fmtPct(m.impliedProbPct),
        m.spreadBps !== null ? String(m.spreadBps) : '—',
        fmtUsd(m.volume24hUsd),
        fmtUsd(m.liquidityUsd),
        truncate(m.title, 58)
      ]);
      writeOut(renderRecords(format, headers, rows, res));
      return 0;
    }

    if (command === 'trending') {
      const trendingFn = deps.listTrendingEvents ?? listTrendingEvents;
      const res = await trendingFn({
        platforms: flags.platforms,
        category: flags.category,
        query: flags.query ?? (positionals.join(' ') || undefined),
        includeParlays: flags['include-parlays'] === true,
        limit: flags.limit ? Number(flags.limit) : 15
      });
      const headers = ['Venue', 'Category', '24h Vol', 'Total Vol', 'Markets', 'Top Yes%', 'Event'];
      const rows = res.events.map((e) => [
        e.venue,
        truncate(e.category, 14),
        fmtUsd(e.volume24hUsd),
        fmtUsd(e.volumeTotalUsd),
        String(e.marketCount),
        e.topMarketYesPrice !== null ? fmtPct(e.topMarketYesPrice * 100) : '—',
        truncate(e.title, 54)
      ]);
      writeOut(renderRecords(format, headers, rows, res));
      return 0;
    }

    if (command === 'market') {
      const id = positionals[0] || flags.id;
      if (!id) {
        writeErr('Usage: prediction-markets-mcp market <id> [--venue polymarket|kalshi] [--trades] [--format json|table|markdown]');
        return 1;
      }
      const detailFn = deps.getMarketDetail ?? getMarketDetail;
      const res = await detailFn({
        id,
        venue: flags.venue,
        includeOrderbook: flags['no-orderbook'] !== true,
        includeTrades: flags.trades === true,
        depth: flags.depth ? Number(flags.depth) : 10
      });
      if (!res.found) {
        writeErr(`Market not found (${res.venue}): ${id}`);
        return 1;
      }
      const m = res.market;
      const headers = ['Field', 'Value'];
      const rows = [
        ['ID', m.id],
        ['Venue', m.venue],
        ['Title', m.title],
        ['Category', m.category],
        ['Status', m.status],
        ['Yes Price / Implied Prob', m.yesPrice !== null ? `$${m.yesPrice} (${fmtPct(m.impliedProbPct)})` : '—'],
        ['Best Bid / Best Ask', `${m.bestBid ?? '—'} / ${m.bestAsk ?? '—'} (spread ${m.spreadBps ?? '—'} bps)`],
        ['24h Volume / Total Vol', `${fmtUsd(m.volume24hUsd)} / ${fmtUsd(m.volumeTotalUsd)}`],
        ['Liquidity / Open Interest', `${fmtUsd(m.liquidityUsd)} / ${fmtUsd(m.openInterestUsd)}`],
        ['$1k Buy Slippage', res.orderbook?.slippage1kUsd?.buyYesSlippageBps !== null && res.orderbook?.slippage1kUsd?.buyYesSlippageBps !== undefined ? `${res.orderbook.slippage1kUsd.buyYesSlippageBps} bps (${res.orderbook.slippage1kUsd.buyYesFillPct}% fill)` : '—'],
        ['URL', m.url]
      ];
      writeOut(renderRecords(format, headers, rows, res));
      return 0;
    }

    if (command === 'orderbook') {
      const marketId = positionals[0] || flags.id || flags.token;
      if (!marketId) {
        writeErr('Usage: prediction-markets-mcp orderbook <ticker-or-tokenId> [--venue polymarket|kalshi] [--depth 10]');
        return 1;
      }
      const bookFn = deps.getOrderbookDepth ?? getOrderbookDepth;
      const book = await bookFn({
        marketId,
        venue: flags.venue,
        tokenId: flags.token,
        depth: flags.depth ? Number(flags.depth) : 10
      });
      const headers = ['Metric', 'Value'];
      const rows = [
        ['Venue / Market', `${book.venue} · ${book.marketId}`],
        ['Best Bid / Best Ask', `${book.bestBid ?? '—'} / ${book.bestAsk ?? '—'}`],
        ['Mid Price', book.midPrice !== null ? String(book.midPrice) : '—'],
        ['Spread', book.spreadBps !== null ? `${book.spreadAbs} (${book.spreadBps} bps)` : '—'],
        ['Top-5 Depth (Bid / Ask)', `${fmtUsd(book.top5BidDepthUsd)} / ${fmtUsd(book.top5AskDepthUsd)}`],
        ['Total Depth (Bid / Ask)', `${fmtUsd(book.totalBidDepthUsd)} / ${fmtUsd(book.totalAskDepthUsd)}`],
        ['$1k Buy YES Slippage', book.slippage1kUsd.buyYesSlippageBps !== null ? `${book.slippage1kUsd.buyYesSlippageBps} bps @ ${book.slippage1kUsd.buyYesAvgPrice} (${book.slippage1kUsd.buyYesFillPct}% fill)` : '—'],
        ['$1k Sell YES Slippage', book.slippage1kUsd.sellYesSlippageBps !== null ? `${book.slippage1kUsd.sellYesSlippageBps} bps @ ${book.slippage1kUsd.sellYesAvgPrice} (${book.slippage1kUsd.sellYesFillPct}% fill)` : '—'],
        ['Levels (Bids / Asks)', `${book.yesBids.length} / ${book.yesAsks.length}`]
      ];
      writeOut(renderRecords(format, headers, rows, book));
      return 0;
    }

    if (command === 'spreads') {
      const spreadsFn = deps.findCrossVenueSpreads ?? findCrossVenueSpreads;
      const res = await spreadsFn({
        query: flags.query ?? (positionals.join(' ') || undefined),
        category: flags.category,
        minConfidence: flags['min-confidence'] ? Number(flags['min-confidence']) : 0.45,
        minSpreadGapPct: flags['min-gap'] ? Number(flags['min-gap']) : 0,
        enrichOrderbooks: flags.orderbook === true,
        limit: flags.limit ? Number(flags.limit) : 20
      });
      const headers = ['Signal', 'Conf', 'Poly Yes', 'Kalshi Yes', 'Gap%', 'Edge(bps)', 'Basis', 'Pair'];
      const rows = res.spreads.map((s) => [
        s.arbitrageSignal,
        s.matchConfidence.toFixed(2),
        fmtPct(s.polymarketYesPrice * 100),
        fmtPct(s.kalshiYesPrice * 100),
        `${s.priceGapPct.toFixed(2)}%`,
        String(s.crossVenueArbEdgeBps),
        s.pricingBasis,
        truncate(`${s.polymarket.title} <-> ${s.kalshi.title}`, 54)
      ]);
      writeOut(renderRecords(format, headers, rows, res));
      return 0;
    }

    writeErr(`Unknown command: "${command}". Run "prediction-markets-mcp --help" for usage.`);
    return 1;
  } catch (err) {
    writeErr(`Error: ${err?.message || err}`);
    return 1;
  }
}
