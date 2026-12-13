#!/usr/bin/env node
/**
 * `prediction-markets-mcp` — Zero-Dependency Stdio MCP Server (JSON-RPC 2.0)
 *
 * Implements Model Context Protocol over stdio (protocol `2025-03-26` & `2024-11-05`).
 * Runs 100% locally via pure HTTP against official public Polymarket Gamma/CLOB
 * and Kalshi Trade API v2 endpoints — ZERO API key, ZERO headless browser, < 100 MB RSS.
 */

import {
  findCrossVenueSpreads,
  getMarketDetail,
  getOrderbookDepth,
  listTrendingEvents,
  searchMarkets,
  SORT_MODES
} from '../client.js';
import { VENUES } from '../schema.js';

export const SERVER_INFO = {
  name: 'prediction-markets-mcp',
  version: '1.0.0'
};

export const SUPPORTED_PROTOCOL_VERSIONS = ['2025-03-26', '2024-11-05'];

export const MCP_TOOLS = [
  {
    name: 'search_prediction_markets',
    description:
      'Search and filter live active prediction markets across Polymarket (Gamma API) and Kalshi (Trade API v2) via pure HTTP with zero API keys. Automatically parses Polymarket JSON-encoded outcome arrays and Kalshi 2026 `_dollars`/`_fp` fixed-point fields, excludes noisy Kalshi KXMVE sports parlays by default, and supports optional live L2 orderbook enrichment.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Optional keyword search query (e.g. "Fed interest rates", "Bitcoin", "recession", "election").'
        },
        platforms: {
          type: 'array',
          items: { type: 'string', enum: VENUES },
          default: ['polymarket', 'kalshi'],
          description: 'Venues to query: "polymarket", "kalshi", or both.'
        },
        category: {
          type: 'string',
          description: 'Optional category or tag filter (e.g. "Economics", "Crypto", "Politics", "Sports", "Science & Tech", "Climate", "Culture").'
        },
        minVolume24hUsd: {
          type: 'number',
          minimum: 0,
          default: 0,
          description: 'Minimum 24-hour trading volume in USD.'
        },
        minLiquidityUsd: {
          type: 'number',
          minimum: 0,
          default: 0,
          description: 'Minimum quoted liquidity in USD.'
        },
        includeParlays: {
          type: 'boolean',
          default: false,
          description: 'Include Kalshi multi-leg multivariate sports parlays (KXMVE...). Defaults to false.'
        },
        includeOrderbook: {
          type: 'boolean',
          default: false,
          description: 'Fetch live L2 orderbook depth, spread bps, and $1,000 slippage for each returned market.'
        },
        sortBy: {
          type: 'string',
          enum: SORT_MODES,
          default: 'volume24h',
          description: 'Sort order: "volume24h", "liquidity", "volumeTotal", "priceChange", or "closingSoon".'
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 200,
          default: 20,
          description: 'Maximum number of markets to return (default 20).'
        }
      }
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true
    }
  },
  {
    name: 'list_trending_events',
    description:
      'List top trending active prediction market events across Polymarket and Kalshi ranked by 24h volume and open interest, including nested market counts and leading contract implied probabilities.',
    inputSchema: {
      type: 'object',
      properties: {
        platforms: {
          type: 'array',
          items: { type: 'string', enum: VENUES },
          default: ['polymarket', 'kalshi'],
          description: 'Venues to include: "polymarket", "kalshi", or both.'
        },
        category: {
          type: 'string',
          description: 'Optional category filter (e.g. "Economics", "Crypto", "Politics", "Sports", "Science & Tech").'
        },
        query: {
          type: 'string',
          description: 'Optional keyword filter matching event title, slug, or tags.'
        },
        includeParlays: {
          type: 'boolean',
          default: false,
          description: 'Include multi-leg Kalshi sports parlay events (default false).'
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 100,
          default: 15,
          description: 'Maximum number of events to return (default 15).'
        }
      }
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true
    }
  },
  {
    name: 'get_market_detail',
    description:
      'Fetch complete normalized metadata, implied probability, bid/ask spread, volume, open interest, resolution rules, optional live L2 orderbook depth, and optional recent Kalshi trades for one Polymarket market (slug, numeric ID, or 0x conditionId) or Kalshi market (ticker).',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: {
        id: {
          type: 'string',
          description: 'Market identifier: Polymarket slug/id/conditionId (e.g. "fed-decision-in-january-...") or Kalshi ticker (e.g. "KXELONMARS-99").'
        },
        venue: {
          type: 'string',
          enum: VENUES,
          description: 'Optional explicit venue ("polymarket" or "kalshi"). Auto-detected from id format if omitted.'
        },
        includeOrderbook: {
          type: 'boolean',
          default: true,
          description: 'Fetch live L2 orderbook with spread bps, top-5 USD depth, and $1,000 slippage (default true).'
        },
        includeTrades: {
          type: 'boolean',
          default: false,
          description: 'For Kalshi markets, also fetch recent public trade tape.'
        },
        depth: {
          type: 'integer',
          minimum: 1,
          maximum: 100,
          default: 10,
          description: 'Orderbook depth levels to request on Kalshi (default 10).'
        }
      }
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true
    }
  },
  {
    name: 'get_orderbook_depth',
    description:
      'Fetch unified L2 orderbook depth for any Polymarket CLOB token/market or Kalshi ticker. Properly sorts bids descending and asks ascending, converts Kalshi NO bids into executable YES asks (`1 - p`), and computes spread in basis points, top-5 USD depth, total depth, and $1,000 VWAP slippage & fill percentage.',
    inputSchema: {
      type: 'object',
      required: ['marketId'],
      properties: {
        marketId: {
          type: 'string',
          description: 'Kalshi market ticker (e.g. "KXELONMARS-99") OR Polymarket CLOB token_id / market slug / numeric id.'
        },
        venue: {
          type: 'string',
          enum: VENUES,
          description: 'Optional explicit venue ("polymarket" or "kalshi"). Auto-detected if omitted.'
        },
        tokenId: {
          type: 'string',
          description: 'Optional explicit Polymarket CLOB token_id to bypass Gamma lookup.'
        },
        depth: {
          type: 'integer',
          minimum: 1,
          maximum: 100,
          default: 10,
          description: 'Orderbook depth levels to request on Kalshi (default 10).'
        }
      }
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true
    }
  },
  {
    name: 'find_cross_venue_spreads',
    description:
      'Deterministic, zero-LLM cross-venue Polymarket <-> Kalshi arbitrage and probability divergence radar. Matches equivalent contracts by canonical entities, numeric thresholds ($100k, 25 bps, 3.5%), and date/year anchors with strict mismatch rejection guards, then computes two-way cross-venue arb edge in basis points (`EXECUTABLE_ARB`, `PRICE_DIVERGENCE`, or `ALIGNED`).',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Optional topic scope (e.g. "Fed", "Bitcoin", "recession", "Mars", "election").'
        },
        category: {
          type: 'string',
          description: 'Optional category filter ("Economics", "Crypto", "Politics", "Science & Tech", "Climate").'
        },
        minConfidence: {
          type: 'number',
          minimum: 0.1,
          maximum: 1,
          default: 0.45,
          description: 'Minimum deterministic match confidence (0.1 to 1.0, default 0.45).'
        },
        minSpreadGapPct: {
          type: 'number',
          minimum: 0,
          maximum: 100,
          default: 0,
          description: 'Minimum probability gap percentage points (e.g. 2 for >= 2% gap).'
        },
        enrichOrderbooks: {
          type: 'boolean',
          default: false,
          description: 'Fetch live L2 orderbooks for top matched pairs to confirm executable_ask arbitrage edge.'
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 100,
          default: 20,
          description: 'Maximum cross-venue pairs to return (default 20).'
        }
      }
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true
    }
  }
];

function okToolResult(payload) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload
  };
}

/**
 * Execute one MCP tool call. Accepts optional dependency overrides for deterministic offline tests.
 */
export async function handleToolCall(name, args = {}, deps = {}) {
  const safeArgs = args && typeof args === 'object' ? args : {};
  const searchFn = deps.searchMarkets ?? searchMarkets;
  const trendingFn = deps.listTrendingEvents ?? listTrendingEvents;
  const detailFn = deps.getMarketDetail ?? getMarketDetail;
  const bookFn = deps.getOrderbookDepth ?? getOrderbookDepth;
  const spreadsFn = deps.findCrossVenueSpreads ?? findCrossVenueSpreads;

  if (name === 'search_prediction_markets') {
    const result = await searchFn({
      query: safeArgs.query,
      platforms: safeArgs.platforms,
      category: safeArgs.category,
      minVolume24hUsd: safeArgs.minVolume24hUsd ?? 0,
      minLiquidityUsd: safeArgs.minLiquidityUsd ?? 0,
      includeParlays: safeArgs.includeParlays === true,
      includeOrderbook: safeArgs.includeOrderbook === true,
      sortBy: safeArgs.sortBy ?? 'volume24h',
      limit: Math.min(200, Math.max(1, Number(safeArgs.limit ?? 20)))
    });
    return okToolResult({
      count: result.markets.length,
      stats: result.stats,
      markets: result.markets
    });
  }

  if (name === 'list_trending_events') {
    const result = await trendingFn({
      platforms: safeArgs.platforms,
      category: safeArgs.category,
      query: safeArgs.query,
      includeParlays: safeArgs.includeParlays === true,
      limit: Math.min(100, Math.max(1, Number(safeArgs.limit ?? 15)))
    });
    return okToolResult({
      count: result.events.length,
      stats: result.stats,
      events: result.events
    });
  }

  if (name === 'get_market_detail') {
    if (!safeArgs.id || typeof safeArgs.id !== 'string') {
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: 'Missing required argument: id (Polymarket slug/id/conditionId or Kalshi ticker)'
          }
        ]
      };
    }
    const result = await detailFn({
      id: safeArgs.id,
      venue: safeArgs.venue,
      includeOrderbook: safeArgs.includeOrderbook !== false,
      includeTrades: safeArgs.includeTrades === true,
      depth: safeArgs.depth ?? 10
    });
    return okToolResult(result);
  }

  if (name === 'get_orderbook_depth') {
    const marketId = safeArgs.marketId ?? safeArgs.tokenId ?? safeArgs.id;
    if (!marketId || typeof marketId !== 'string') {
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: 'Missing required argument: marketId (Kalshi ticker or Polymarket tokenId/slug)'
          }
        ]
      };
    }
    const result = await bookFn({
      marketId,
      venue: safeArgs.venue,
      tokenId: safeArgs.tokenId,
      depth: safeArgs.depth ?? 10
    });
    return okToolResult(result);
  }

  if (name === 'find_cross_venue_spreads') {
    const result = await spreadsFn({
      query: safeArgs.query,
      category: safeArgs.category,
      minConfidence: safeArgs.minConfidence ?? 0.45,
      minSpreadGapPct: safeArgs.minSpreadGapPct ?? 0,
      enrichOrderbooks: safeArgs.enrichOrderbooks === true,
      limit: Math.min(100, Math.max(1, Number(safeArgs.limit ?? 20)))
    });
    return okToolResult({
      count: result.spreads.length,
      stats: result.stats,
      spreads: result.spreads
    });
  }

  throw new Error(`Unknown tool: ${name}`);
}

/**
 * Pure JSON-RPC 2.0 dispatcher returning a response object or `null` for notifications.
 */
export async function dispatchJsonRpcMessage(msg, deps = {}) {
  if (!msg || typeof msg !== 'object') {
    return {
      jsonrpc: '2.0',
      id: null,
      error: { code: -32600, message: 'Invalid Request' }
    };
  }
  const { id, method, params } = msg;

  // Notifications carry no id and expect no response.
  if (id === undefined || id === null) return null;

  try {
    if (method === 'initialize') {
      const requested =
        typeof params?.protocolVersion === 'string' ? params.protocolVersion : SUPPORTED_PROTOCOL_VERSIONS[0];
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
        ? requested
        : SUPPORTED_PROTOCOL_VERSIONS[0];
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO
        }
      };
    }

    if (method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} };
    }

    if (method === 'tools/list') {
      return { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } };
    }

    if (method === 'resources/list') {
      return { jsonrpc: '2.0', id, result: { resources: [] } };
    }

    if (method === 'prompts/list') {
      return { jsonrpc: '2.0', id, result: { prompts: [] } };
    }

    if (method === 'tools/call') {
      try {
        const res = await handleToolCall(params?.name, params?.arguments || {}, deps);
        return { jsonrpc: '2.0', id, result: res };
      } catch (err) {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            isError: true,
            content: [{ type: 'text', text: `Tool execution error: ${err?.message || err}` }]
          }
        };
      }
    }

    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` }
    };
  } catch (err) {
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32603, message: err?.message || String(err) }
    };
  }
}

/**
 * Start the stdio JSON-RPC 2.0 MCP server loop.
 * Redirects `console.log` -> `console.error` so stdout remains strictly valid JSON-RPC.
 */
export function startMcpServer({ input = process.stdin, output = process.stdout, deps = {} } = {}) {
  console.log = (...args) => console.error('[prediction-markets-mcp]', ...args);

  const sendResponse = (msg) => {
    if (msg) output.write(`${JSON.stringify(msg)}\n`);
  };

  let buffer = '';
  const processLine = async (rawLine) => {
    const line = rawLine.trim();
    if (!line || line.startsWith('Content-Length:') || line.startsWith('Content-Type:')) return;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      sendResponse({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error: invalid JSON' }
      });
      return;
    }
    const response = await dispatchJsonRpcMessage(parsed, deps);
    sendResponse(response);
  };

  let chain = Promise.resolve();
  input.setEncoding('utf8');
  input.on('data', (chunk) => {
    buffer += chunk;
    let newlineIdx;
    while ((newlineIdx = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, newlineIdx);
      buffer = buffer.slice(newlineIdx + 1);
      chain = chain.then(() => processLine(line));
    }
  });
  input.on('end', () => {
    if (buffer.trim()) {
      const remainder = buffer;
      buffer = '';
      chain = chain.then(() => processLine(remainder));
    }
  });
}

const isDirectRun =
  process.argv[1] && process.argv[1].replace(/\\/g, '/').endsWith('src/mcp/server.js');
if (isDirectRun) {
  startMcpServer();
}
