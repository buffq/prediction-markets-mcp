/**
 * Strict Zod v3 data contracts for `@buffq/prediction-markets-mcp`.
 *
 * Unifies Polymarket (Gamma + CLOB) and Kalshi (Trade API v2 `_dollars` / `_fp`)
 * into deterministic, institutional-grade market, event, L2 orderbook, and
 * cross-venue arbitrage schemas.
 */

import { z } from 'zod';

export const VENUES = ['polymarket', 'kalshi'];
export const VenueEnum = z.enum(VENUES);

export const MARKET_STATUSES = ['open', 'closed', 'resolved', 'unknown'];
export const MarketStatusEnum = z.enum(MARKET_STATUSES);

export const PRICING_BASES = ['executable_ask', 'mid_indicative'];
export const PricingBasisEnum = z.enum(PRICING_BASES);

export const ARB_SIGNALS = ['EXECUTABLE_ARB', 'PRICE_DIVERGENCE', 'ALIGNED'];
export const ArbSignalEnum = z.enum(ARB_SIGNALS);

export const ARB_DIRECTIONS = ['buy_poly_yes_kalshi_no', 'buy_kalshi_yes_poly_no', 'none'];
export const ArbDirectionEnum = z.enum(ARB_DIRECTIONS);

const PriceUnit = z.number().min(0).max(1);
const NonNegNum = z.number().min(0);

export const OutcomeSchema = z.object({
  name: z.string().min(1),
  price: PriceUnit.nullable(),
  tokenId: z.string().nullable().optional().default(null)
});

export const OrderbookLevelSchema = z.object({
  price: PriceUnit,
  size: z.number().positive(),
  notionalUsd: NonNegNum
});

export const SlippageEstimateSchema = z.object({
  targetUsd: z.number().positive(),
  buyYesAvgPrice: PriceUnit.nullable(),
  buyYesSlippageBps: z.number().nullable(),
  buyYesFilledUsd: NonNegNum,
  buyYesFillPct: z.number().min(0).max(100),
  sellYesAvgPrice: PriceUnit.nullable(),
  sellYesSlippageBps: z.number().nullable(),
  sellYesFilledUsd: NonNegNum,
  sellYesFillPct: z.number().min(0).max(100)
});

export const UnifiedOrderbookSchema = z.object({
  venue: VenueEnum,
  marketId: z.string().min(1),
  tokenId: z.string().nullable().default(null),
  timestampIso: z.string().min(1),
  yesBids: z.array(OrderbookLevelSchema),
  yesAsks: z.array(OrderbookLevelSchema),
  bestBid: PriceUnit.nullable(),
  bestAsk: PriceUnit.nullable(),
  midPrice: PriceUnit.nullable(),
  spreadAbs: z.number().min(0).max(1).nullable(),
  spreadBps: NonNegNum.nullable(),
  top5BidDepthUsd: NonNegNum,
  top5AskDepthUsd: NonNegNum,
  totalBidDepthUsd: NonNegNum,
  totalAskDepthUsd: NonNegNum,
  tickSize: z.number().positive().nullable().optional().default(null),
  minOrderSize: z.number().nonnegative().nullable().optional().default(null),
  lastTradePrice: PriceUnit.nullable().optional().default(null),
  slippage1kUsd: SlippageEstimateSchema
});

export const PredictionMarketSchema = z.object({
  id: z.string().min(1),
  recordType: z.literal('market').default('market'),
  venue: VenueEnum,
  marketId: z.string().min(1),
  ticker: z.string().min(1),
  conditionId: z.string().nullable().default(null),
  eventId: z.string().nullable().default(null),
  eventSlug: z.string().nullable().default(null),
  eventTitle: z.string().nullable().default(null),
  title: z.string().min(1),
  subtitle: z.string().nullable().default(null),
  description: z.string().nullable().default(null),
  category: z.string().min(1),
  tags: z.array(z.string()).default([]),
  status: MarketStatusEnum,
  outcomes: z.array(OutcomeSchema).default([]),
  primaryOutcome: z.string().min(1).default('Yes'),
  yesPrice: PriceUnit.nullable(),
  noPrice: PriceUnit.nullable(),
  impliedProbPct: z.number().min(0).max(100).nullable(),
  bestBid: PriceUnit.nullable().default(null),
  bestAsk: PriceUnit.nullable().default(null),
  noBid: PriceUnit.nullable().default(null),
  noAsk: PriceUnit.nullable().default(null),
  spread: z.number().min(0).max(1).nullable().default(null),
  spreadBps: NonNegNum.nullable().default(null),
  lastTradePrice: PriceUnit.nullable().default(null),
  oneDayPriceChange: z.number().min(-1).max(1).nullable().default(null),
  oneWeekPriceChange: z.number().min(-1).max(1).nullable().default(null),
  volume24hUsd: NonNegNum,
  volumeTotalUsd: NonNegNum,
  liquidityUsd: NonNegNum.nullable().default(null),
  openInterestUsd: NonNegNum.nullable().default(null),
  clobTokenId: z.string().nullable().default(null),
  noTokenId: z.string().nullable().default(null),
  isParlay: z.boolean().default(false),
  endDateIso: z.string().nullable().default(null),
  updatedAtIso: z.string().nullable().default(null),
  resolutionSource: z.string().nullable().default(null),
  url: z.string().url(),
  orderbook: UnifiedOrderbookSchema.nullable().optional().default(null),
  previousYesPrice: PriceUnit.nullable().optional().default(null),
  probabilityDeltaPct: z.number().min(-100).max(100).nullable().optional().default(null),
  scrapedAt: z.string().min(1)
});

export const PredictionEventSchema = z.object({
  id: z.string().min(1),
  venue: VenueEnum,
  eventId: z.string().min(1),
  slug: z.string().min(1),
  title: z.string().min(1),
  subtitle: z.string().nullable().default(null),
  description: z.string().nullable().default(null),
  category: z.string().min(1),
  tags: z.array(z.string()).default([]),
  status: MarketStatusEnum,
  volume24hUsd: NonNegNum,
  volumeTotalUsd: NonNegNum,
  liquidityUsd: NonNegNum.nullable().default(null),
  openInterestUsd: NonNegNum.nullable().default(null),
  endDateIso: z.string().nullable().default(null),
  marketCount: z.number().int().nonnegative(),
  topMarketQuestion: z.string().nullable().default(null),
  topMarketYesPrice: PriceUnit.nullable().default(null),
  url: z.string().url(),
  markets: z.array(PredictionMarketSchema).default([]),
  scrapedAt: z.string().min(1)
});

export const VenueLegSummarySchema = z.object({
  id: z.string().min(1),
  venue: VenueEnum,
  marketId: z.string().min(1),
  ticker: z.string().min(1),
  title: z.string().min(1),
  category: z.string().min(1),
  yesPrice: PriceUnit,
  noPrice: PriceUnit,
  bestBid: PriceUnit.nullable(),
  bestAsk: PriceUnit.nullable(),
  noBid: PriceUnit.nullable(),
  noAsk: PriceUnit.nullable(),
  volume24hUsd: NonNegNum,
  liquidityUsd: NonNegNum.nullable(),
  endDateIso: z.string().nullable(),
  url: z.string().url()
});

export const CrossVenueSpreadSchema = z.object({
  id: z.string().min(1),
  recordType: z.literal('spread').default('spread'),
  matchConfidence: z.number().min(0).max(1),
  matchReasons: z.array(z.string()).min(1),
  sharedEntities: z.array(z.string()).default([]),
  sharedDates: z.array(z.string()).default([]),
  sharedThresholds: z.array(z.string()).default([]),
  polymarket: VenueLegSummarySchema,
  kalshi: VenueLegSummarySchema,
  polymarketYesPrice: PriceUnit,
  kalshiYesPrice: PriceUnit,
  priceGapAbs: z.number().min(0).max(1),
  priceGapPct: z.number().min(0).max(100),
  pricingBasis: PricingBasisEnum,
  arbDirection: ArbDirectionEnum,
  combinedCost: z.number().min(0).max(2),
  crossVenueArbEdgeBps: z.number(),
  crossVenueArbEdgePct: z.number(),
  arbitrageSignal: ArbSignalEnum,
  scrapedAt: z.string().min(1)
});

/**
 * Format Zod validation errors cleanly for logs and diagnostics.
 *
 * @param {import('zod').ZodTypeAny} schema
 * @param {unknown} payload
 * @returns {string|null}
 */
export function describeSchemaError(schema, payload) {
  const res = schema.safeParse(payload);
  if (res.success) return null;
  return res.error.issues.map((i) => `${i.path.join('.') || '<root>'}: ${i.message}`).join('; ');
}
