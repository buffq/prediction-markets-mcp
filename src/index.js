/**
 * `@buffq/prediction-markets-mcp` — Pure-HTTP Polymarket & Kalshi ESM SDK, CLI & Stdio MCP Server.
 */

export {
  VENUES,
  MARKET_STATUSES,
  PRICING_BASES,
  ARB_SIGNALS,
  ARB_DIRECTIONS,
  VenueEnum,
  MarketStatusEnum,
  PricingBasisEnum,
  ArbSignalEnum,
  ArbDirectionEnum,
  OutcomeSchema,
  OrderbookLevelSchema,
  SlippageEstimateSchema,
  UnifiedOrderbookSchema,
  PredictionMarketSchema,
  PredictionEventSchema,
  VenueLegSummarySchema,
  CrossVenueSpreadSchema,
  describeSchemaError
} from './schema.js';

export {
  ALLOWED_API_HOSTS,
  DEFAULT_USER_AGENT,
  HttpError,
  PredictionHttpClient,
  assertAllowedApiUrl,
  createHttpClient,
  mapWithConcurrency
} from './http.js';

export {
  buildUnifiedOrderbook,
  computeSlippageEstimate,
  normalizeKalshiOrderbook,
  normalizePolymarketOrderbook,
  round2,
  round4,
  simulateOrderbookSide
} from './orderbook.js';

export {
  POLYMARKET_CLOB_BASE,
  POLYMARKET_GAMMA_BASE,
  extractPolymarketTags,
  fetchPolymarketMarketById,
  fetchPolymarketMarkets,
  fetchPolymarketMidpoint,
  fetchPolymarketOrderbook,
  fetchPolymarketSpread,
  fetchPolymarketTags,
  fetchPolymarketTrendingEvents,
  normalizeCategory,
  normalizePolymarketEvent,
  normalizePolymarketMarket,
  safeJsonArray,
  searchPolymarket
} from './polymarket.js';

export {
  KALSHI_API_BASE,
  fetchKalshiEvents,
  fetchKalshiMarketByTicker,
  fetchKalshiMarkets,
  fetchKalshiOrderbook,
  fetchKalshiTrades,
  isKalshiParlay,
  normalizeKalshiEvent,
  normalizeKalshiMarket,
  parseKalshiDollars,
  parseKalshiFp
} from './kalshi.js';

export {
  computeCrossVenueSpread,
  extractCandidateSubject,
  extractDirectionPolarity,
  extractMarketFeatures,
  extractThresholds,
  findCrossVenueArbitrage,
  isPlaceholderMarketTitle,
  scoreCrossVenueMatch
} from './arbitrage.js';

export {
  SORT_MODES,
  detectVenueFromId,
  enrichMarketsWithOrderbooks,
  findCrossVenueSpreads,
  getMarketDetail,
  getOrderbookDepth,
  interleaveByVenue,
  listTrendingEvents,
  matchesMarketFilters,
  resolvePlatforms,
  searchMarkets,
  sortMarkets
} from './client.js';

export {
  MCP_TOOLS,
  SERVER_INFO,
  SUPPORTED_PROTOCOL_VERSIONS,
  dispatchJsonRpcMessage,
  handleToolCall,
  startMcpServer
} from './mcp/server.js';

export {
  CLI_VERSION,
  HELP_TEXT,
  formatRowsAsMarkdown,
  formatRowsAsTable,
  parseCliArgs,
  runCli
} from './cli.js';
