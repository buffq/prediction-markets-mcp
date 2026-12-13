/**
 * Deterministic Cross-Venue Polymarket <-> Kalshi Matcher & Arbitrage Spread Radar.
 *
 * ZERO LLM, ZERO hallucination, O(N + M) inverted-index pre-filtered:
 *  - Extracts canonical macro/crypto/politics/tech/sports entities
 *  - Extracts typed numeric thresholds (`$100k`, `25 bps`, `3.5%`, `2°C`) & direction polarity
 *  - Extracts date/year/month/quarter anchors & country/jurisdiction tags
 *  - Enforces 7 strict anti-false-positive hard guards:
 *      1. Conflicting explicit years (`2026` vs `2028`)
 *      2. Conflicting explicit months (`January` vs `June`)
 *      3. Conflicting quarters (`Q1` vs `Q3`)
 *      4. Opposite directional polarity (`rate_cut` vs `rate_hike`, `above` vs `below`)
 *      5. Conflicting same-unit numeric thresholds (`$100k` vs `$150k`, `25 bps` vs `50 bps`)
 *      6. Conflicting countries/jurisdictions (`US` vs `South Korea`, `UK`, `France`, etc.)
 *      7. Conflicting candidate subjects in `"Will <Subject> win/be..."` markets + Polymarket placeholders
 *  - Computes executable cross-venue arbitrage edge (in bps of $1.00 payout) across BOTH
 *    directions (`buy Poly YES + Kalshi NO` and `buy Kalshi YES + Poly NO`), tagging
 *    `pricingBasis: "executable_ask" | "mid_indicative"` and `arbitrageSignal`.
 */

import { round2, round4 } from './orderbook.js';

const STOP_WORDS = new Set([
  'will', 'the', 'be', 'in', 'of', 'to', 'a', 'an', 'on', 'at', 'by', 'for', 'or', 'and',
  'is', 'are', 'was', 'were', 'has', 'have', 'had', 'do', 'does', 'did', 'this', 'that',
  'these', 'those', 'from', 'with', 'as', 'if', 'into', 'than', 'then', 'about', 'after',
  'before', 'during', 'between', 'under', 'over', 'above', 'below', 'more', 'less', 'least',
  'most', 'next', 'any', 'all', 'its', 'their', 'his', 'her', 'who', 'what', 'which', 'when',
  'where', 'how', 'many', 'much', 'end', 'year', 'market', 'resolves', 'yes', 'no', 'price',
  'reach', 'hit', 'exceed', 'close', 'open', 'win', 'winner', 'vs', 'versus', 'game', 'match',
  'become', 'party'
]);

/** Canonical entity regex dictionary (synonyms -> canonical ID). */
const ENTITY_PATTERNS = [
  ['fed', /\b(federal reserve|fomc|fed\b|federal funds|jerome powell|powell|kevin warsh|warsh|interest rates?)\b/i],
  ['cpi', /\b(cpi|consumer price index|inflation)\b/i],
  ['gdp', /\b(gdp|gross domestic product)\b/i],
  ['recession', /\b(recession)\b/i],
  ['unemployment', /\b(unemployment|nonfarm|payrolls|jobs report)\b/i],
  ['tariff', /\b(tariff|tariffs)\b/i],
  ['shutdown', /\b(government shutdown|federal shutdown)\b/i],
  ['bitcoin', /\b(bitcoin|btc)\b/i],
  ['ethereum', /\b(ethereum|eth\b|ether\b)\b/i],
  ['solana', /\b(solana|sol\b)\b/i],
  ['xrp', /\b(xrp|ripple)\b/i],
  ['dogecoin', /\b(dogecoin|doge)\b/i],
  ['sp500', /\b(s&p\s*500|sp500|spx|spy)\b/i],
  ['nasdaq', /\b(nasdaq|ndx|qqq)\b/i],
  ['gold', /\b(gold|xau)\b/i],
  ['oil', /\b(crude oil|wti|brent|oil price)\b/i],
  ['nvidia', /\b(nvidia|nvda)\b/i],
  ['tesla', /\b(tesla|tsla)\b/i],
  ['apple', /\b(apple|aapl)\b/i],
  ['openai', /\b(openai|chatgpt|gpt-?5|gpt-?6)\b/i],
  ['anthropic', /\b(anthropic|claude)\b/i],
  ['google', /\b(google|gemini|deepmind|alphabet)\b/i],
  ['elon_musk', /\b(elon musk|musk|spacex)\b/i],
  ['mars', /\b(mars)\b/i],
  ['trump', /\b(donald trump|trump)\b/i],
  ['vance', /\b(jd vance|j\.d\. vance|vance)\b/i],
  ['newsom', /\b(gavin newsom|newsom)\b/i],
  ['democrat', /\b(democrat|democratic|democrats)\b/i],
  ['republican', /\b(republican|republicans|gop)\b/i],
  ['president', /\b(president|presidential|white house)\b/i],
  ['senate', /\b(senate)\b/i],
  ['house', /\b(house of representatives|u\.?s\.?\s*house|congress|speaker of the house)\b/i],
  ['midterms', /\b(midterm|midterms)\b/i],
  ['nato', /\b(nato)\b/i],
  ['pope', /\b(pope|papacy|vatican)\b/i],
  ['ukraine', /\b(ukraine|ukrainian|zelensky)\b/i],
  ['russia', /\b(russia|russian|putin)\b/i],
  ['ceasefire', /\b(ceasefire|peace deal|truce)\b/i],
  ['china', /\b(china|chinese|xi jinping)\b/i],
  ['taiwan', /\b(taiwan)\b/i],
  ['climate_2c', /\b(pre-industrial|global warming|degrees?\s*celsius)\b/i],
  ['super_bowl', /\b(super bowl|nfl championship)\b/i],
  ['nba_finals', /\b(nba finals|nba championship)\b/i],
  ['world_cup', /\b(world cup|fifa)\b/i],
  ['champions_league', /\b(champions league|ucl)\b/i],
  ['stanley_cup', /\b(stanley cup|nhl championship)\b/i],
  ['world_series', /\b(world series|mlb championship)\b/i],
  ['oscar', /\b(oscar|oscars|academy awards?)\b/i],
  ['grammy', /\b(grammy|grammys)\b/i]
];

/** Country / jurisdiction anchors to prevent cross-country election/policy false positives. */
const COUNTRY_PATTERNS = [
  ['us', /\b(u\.s\.a?\.?|united states|american|america|white house|u\.s\.\s+presidential)\b/i],
  ['south_korea', /\b(south korea|south korean|korea|korean)\b/i],
  ['uk', /\b(united kingdom|britain|british|u\.k\.|england)\b/i],
  ['canada', /\b(canada|canadian)\b/i],
  ['france', /\b(france|french)\b/i],
  ['germany', /\b(germany|german)\b/i],
  ['brazil', /\b(brazil|brazilian)\b/i],
  ['japan', /\b(japan|japanese)\b/i],
  ['india', /\b(india|indian)\b/i],
  ['australia', /\b(australia|australian)\b/i],
  ['mexico', /\b(mexico|mexican)\b/i],
  ['israel', /\b(israel|israeli)\b/i],
  ['poland', /\b(poland|polish)\b/i],
  ['italy', /\b(italy|italian)\b/i],
  ['spain', /\b(spain|spanish)\b/i],
  ['turkey', /\b(turkey|turkish)\b/i],
  ['argentina', /\b(argentina|argentine)\b/i],
  ['romania', /\b(romania|romanian)\b/i],
  ['hungary', /\b(hungary|hungarian)\b/i],
  ['colombia', /\b(colombia|colombian)\b/i],
  ['peru', /\b(peru|peruvian)\b/i],
  ['chile', /\b(chile|chilean)\b/i],
  ['ireland', /\b(ireland|irish)\b/i],
  ['netherlands', /\b(netherlands|dutch)\b/i],
  ['sweden', /\b(sweden|swedish)\b/i]
];

const MONTHS = [
  ['january', /\b(january|jan\.?)\b/i],
  ['february', /\b(february|feb\.?)\b/i],
  ['march', /\b(march|mar\.?)\b/i],
  ['april', /\b(april|apr\.?)\b/i],
  ['may', /\b(may)\b/i],
  ['june', /\b(june|jun\.?)\b/i],
  ['july', /\b(july|jul\.?)\b/i],
  ['august', /\b(august|aug\.?)\b/i],
  ['september', /\b(september|sept?\.?)\b/i],
  ['october', /\b(october|oct\.?)\b/i],
  ['november', /\b(november|nov\.?)\b/i],
  ['december', /\b(december|dec\.?)\b/i]
];

/** Detect Polymarket dummy placeholder slots like "Will Person AP win the 2028..." */
export function isPlaceholderMarketTitle(title) {
  return /\bperson\s+[a-z]{1,2}\b/i.test(String(title || ''));
}

/**
 * Extract the candidate / named subject from `"Will <Subject> win / be the next / become..."`
 * binary outcome questions so two different candidates in multi-way races never cross-match.
 *
 * @param {string} title
 * @returns {string[]|null}
 */
export function extractCandidateSubject(title) {
  const clean = String(title || '').trim();
  const match = clean.match(/^will\s+(.+?)\s+(?:win|be\s+the\s+(?:next|democratic|republican|new)|become|be\s+elected|be\s+nominated|receive\s+the)\b/i);
  if (!match) return null;
  const rawSubject = match[1].trim();
  // Exclude generic macro/institution subjects (e.g., "the Fed", "the US", "Bitcoin", "the world")
  if (/^(the\s+)?(fed|federal reserve|fomc|u\.?s\.?|united states|world|bitcoin|btc|ethereum|eth|s&p|nasdaq|global|us economy|a\s+human|humans)\b/i.test(rawSubject)) {
    return null;
  }
  const tokens = rawSubject
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2 && t !== 'the' && t !== 'of' && t !== 'party');
  return tokens.length > 0 ? tokens : null;
}

/**
 * Extract typed numeric thresholds (USD, bps, pct, degrees) from market text.
 */
export function extractThresholds(text) {
  const source = String(text || '');
  const out = [];
  const seen = new Set();

  const add = (type, value, label) => {
    if (!Number.isFinite(value)) return;
    const key = `${type}:${value}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push({ type, value, label });
    }
  };

  const usdRegex = /\$\s*(\d+(?:,\d{3})*(?:\.\d+)?)\s*(k|m|b|million|billion|thousand)?\b/gi;
  for (const m of source.matchAll(usdRegex)) {
    const base = Number(m[1].replace(/,/g, ''));
    const unit = (m[2] || '').toLowerCase();
    let mult = 1;
    if (unit === 'k' || unit === 'thousand') mult = 1_000;
    else if (unit === 'm' || unit === 'million') mult = 1_000_000;
    else if (unit === 'b' || unit === 'billion') mult = 1_000_000_000;
    const val = base * mult;
    add('usd', val, `$${val >= 1000 && val % 1000 === 0 ? `${val / 1000}k` : val}`);
  }

  const bpsRegex = /(\d+(?:\.\d+)?)\s*\+?\s*(?:bps|basis points?)\b/gi;
  for (const m of source.matchAll(bpsRegex)) {
    const val = Number(m[1]);
    add('bps', val, `${val}bps`);
  }

  const pctRegex = /(\d+(?:\.\d+)?)\s*%/g;
  for (const m of source.matchAll(pctRegex)) {
    const val = Number(m[1]);
    add('pct', val, `${val}%`);
  }

  const degRegex = /(\d+(?:\.\d+)?)\s*(?:°\s*[cf]|degrees?\s*(?:celsius|fahrenheit)?)/gi;
  for (const m of source.matchAll(degRegex)) {
    const val = Number(m[1]);
    add('deg', val, `${val}deg`);
  }

  return out;
}

/**
 * Detect directional polarity (rate cut/hike/hold, above/below) to block inverted false positives.
 */
export function extractDirectionPolarity(text) {
  const lower = String(text || '').toLowerCase();

  if (/\b(cut|cuts|decrease|decreases|lower|lowering)\b/.test(lower) && /\b(rate|rates|bps|basis|fed|fomc)\b/.test(lower)) {
    return 'rate_cut';
  }
  if (/\b(hike|hikes|increase|increases|raise|raising)\b/.test(lower) && /\b(rate|rates|bps|basis|fed|fomc)\b/.test(lower)) {
    return 'rate_hike';
  }
  if (/\b(no change|unchanged|hold|pause|keep rates? steady)\b/.test(lower) && /\b(rate|rates|fed|fomc)\b/.test(lower)) {
    return 'rate_hold';
  }

  const hasAbove = /\b(above|over|exceed|exceeds|greater than|higher than|at least|or more|reach|hit|pass)\b/.test(lower);
  const hasBelow = /\b(below|under|less than|lower than|fewer than|drop below|fall below)\b/.test(lower);
  if (hasAbove && !hasBelow) return 'above';
  if (hasBelow && !hasAbove) return 'below';
  return null;
}

/**
 * Extract canonical features (entities, countries, candidate subject, cleaned tokens,
 * years, months, quarters, thresholds, polarity) from a normalized `PredictionMarket`.
 */
export function extractMarketFeatures(market) {
  const titleText = String(market.title || '').trim();
  const combinedTitle = [titleText, market.subtitle, market.eventTitle].filter(Boolean).join(' ');
  const fullText = [combinedTitle, ...(market.tags || [])].join(' ');

  const entities = new Set();
  for (const [id, regex] of ENTITY_PATTERNS) {
    if (regex.test(fullText)) entities.add(id);
  }

  const countries = new Set();
  for (const [code, regex] of COUNTRY_PATTERNS) {
    if (regex.test(combinedTitle)) countries.add(code);
  }

  const years = new Set();
  for (const m of combinedTitle.matchAll(/\b(20[2-9]\d)\b/g)) {
    years.add(m[1]);
  }
  const endDateYear =
    market.endDateIso && /^\d{4}/.test(market.endDateIso) ? market.endDateIso.slice(0, 4) : null;

  const months = new Set();
  for (const [monthName, regex] of MONTHS) {
    if (regex.test(combinedTitle)) months.add(monthName);
  }

  const quarters = new Set();
  for (const m of combinedTitle.matchAll(/\b(q[1-4])\b/gi)) {
    quarters.add(m[1].toUpperCase());
  }

  const thresholds = extractThresholds(combinedTitle);
  const polarity = extractDirectionPolarity(combinedTitle);
  const candidateSubject = extractCandidateSubject(titleText);
  const isPlaceholder = isPlaceholderMarketTitle(titleText);

  const tokens = new Set(
    combinedTitle
      .toLowerCase()
      .replace(/['’]s\b/g, '')
      .replace(/[^a-z0-9]+/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 3 && !STOP_WORDS.has(t) && !/^\d+$/.test(t))
  );

  return {
    entities,
    countries,
    candidateSubject,
    isPlaceholder,
    tokens,
    years,
    endDateYear,
    months,
    quarters,
    thresholds,
    polarity,
    category: market.category || 'Other'
  };
}

function setIntersection(a, b) {
  const out = [];
  for (const item of a) {
    if (b.has(item)) out.push(item);
  }
  return out;
}

function jaccard(a, b) {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const item of a) {
    if (b.has(item)) inter += 1;
  }
  const union = a.size + b.size - inter;
  return union > 0 ? inter / union : 0;
}

/**
 * Score deterministic match confidence (`0..1`) between one Polymarket market and one Kalshi market.
 */
export function scoreCrossVenueMatch(polyMarket, kalshiMarket, polyFeatures = null, kalshiFeatures = null) {
  const pf = polyFeatures || extractMarketFeatures(polyMarket);
  const kf = kalshiFeatures || extractMarketFeatures(kalshiMarket);

  const empty = {
    confidence: 0,
    matchReasons: [],
    sharedEntities: [],
    sharedDates: [],
    sharedThresholds: []
  };

  if (pf.isPlaceholder || kf.isPlaceholder) return empty;

  const sharedEntities = setIntersection(pf.entities, kf.entities);
  const sharedTokens = setIntersection(pf.tokens, kf.tokens);

  // Fast reject: must share at least 1 canonical entity OR >= 2 meaningful content tokens
  if (sharedEntities.length === 0 && sharedTokens.length < 2) return empty;

  // HARD GUARD 1: Conflicting explicit years (e.g. 2026 vs 2028)
  const sharedYears = setIntersection(pf.years, kf.years);
  if (pf.years.size > 0 && kf.years.size > 0 && sharedYears.length === 0) return empty;

  // HARD GUARD 2: Conflicting explicit months (e.g. January vs June Fed meeting)
  const sharedMonths = setIntersection(pf.months, kf.months);
  if (pf.months.size > 0 && kf.months.size > 0 && sharedMonths.length === 0) return empty;

  // HARD GUARD 3: Conflicting quarters (Q1 vs Q3)
  const sharedQuarters = setIntersection(pf.quarters, kf.quarters);
  if (pf.quarters.size > 0 && kf.quarters.size > 0 && sharedQuarters.length === 0) return empty;

  // HARD GUARD 4: Opposite directional polarity (rate_cut vs rate_hike, above vs below)
  if (pf.polarity && kf.polarity && pf.polarity !== kf.polarity) return empty;

  // HARD GUARD 5: Conflicting same-unit numeric thresholds (e.g. $100k vs $150k, 25bps vs 50bps)
  const sharedThresholds = [];
  const typesPresentInBoth = new Set(
    pf.thresholds.map((t) => t.type).filter((type) => kf.thresholds.some((kt) => kt.type === type))
  );
  for (const type of typesPresentInBoth) {
    const pVals = pf.thresholds.filter((t) => t.type === type);
    const kVals = kf.thresholds.filter((t) => t.type === type);
    let matchedUnit = false;
    for (const pv of pVals) {
      for (const kv of kVals) {
        const denom = Math.max(Math.abs(pv.value), Math.abs(kv.value), 1e-9);
        if (Math.abs(pv.value - kv.value) / denom <= 0.05) {
          matchedUnit = true;
          sharedThresholds.push(pv.label);
        }
      }
    }
    if (!matchedUnit) return empty;
  }

  // HARD GUARD 6: Conflicting countries / jurisdictions (e.g. US vs South Korea elections)
  if (pf.countries.size > 0 && kf.countries.size > 0) {
    const sharedCountries = setIntersection(pf.countries, kf.countries);
    if (sharedCountries.length === 0) return empty;
  }

  // HARD GUARD 7: Conflicting candidate subjects in `"Will <Subject> win/be..."` markets
  if (pf.candidateSubject && kf.candidateSubject) {
    const pSub = new Set(pf.candidateSubject);
    const kSub = new Set(kf.candidateSubject);
    const subOverlap = setIntersection(pSub, kSub);
    const minLen = Math.min(pSub.size, kSub.size);
    // Require exact full-name alignment for multi-word names (blocks "Kim Kardashian" vs "Kim Min-seok")
    if (minLen >= 2 && subOverlap.length < 2) return empty;
    if (minLen === 1 && subOverlap.length < 1) return empty;
  }

  // Soft category compatibility penalty when both are classified into disjoint verticals
  let penalty = 0;
  if (pf.category !== 'Other' && kf.category !== 'Other' && pf.category !== kf.category) {
    const compatiblePairs = new Set([
      'Economics|Politics',
      'Politics|Economics',
      'Economics|Crypto',
      'Crypto|Economics',
      'Science & Tech|Climate',
      'Climate|Science & Tech'
    ]);
    if (!compatiblePairs.has(`${pf.category}|${kf.category}`)) {
      penalty += 0.35;
    }
  }

  // Soft endDate divergence check when explicit title years aren't present
  if (
    pf.years.size === 0 &&
    kf.years.size === 0 &&
    pf.endDateYear &&
    kf.endDateYear &&
    Math.abs(Number(pf.endDateYear) - Number(kf.endDateYear)) >= 2
  ) {
    penalty += 0.25;
  }

  const entityJaccard = jaccard(pf.entities, kf.entities);
  const tokenJaccard = jaccard(pf.tokens, kf.tokens);
  const sharedDates = [...sharedYears, ...sharedMonths, ...sharedQuarters];

  // Calibrated weighted deterministic confidence score
  let score = 0;
  if (sharedEntities.length > 0) {
    score += 0.16 + 0.24 * entityJaccard + Math.min(0.12, (sharedEntities.length - 1) * 0.06);
  }
  score += 0.42 * tokenJaccard + Math.min(0.08, sharedTokens.length * 0.015);
  if (sharedThresholds.length > 0) score += 0.16;
  if (sharedDates.length > 0) score += Math.min(0.14, sharedDates.length * 0.07);
  if (pf.polarity && kf.polarity && pf.polarity === kf.polarity) score += 0.05;

  const confidence = round4(Math.max(0, Math.min(1, score - penalty)));

  const matchReasons = [];
  if (sharedEntities.length > 0) matchReasons.push(`entities: ${sharedEntities.join(', ')}`);
  if (sharedThresholds.length > 0) matchReasons.push(`thresholds: ${sharedThresholds.join(', ')}`);
  if (sharedDates.length > 0) matchReasons.push(`dates: ${sharedDates.join(', ')}`);
  if (sharedTokens.length > 0) matchReasons.push(`keywords: ${sharedTokens.slice(0, 5).join(', ')}`);

  return {
    confidence,
    matchReasons,
    sharedEntities,
    sharedDates,
    sharedThresholds
  };
}

function toLegSummary(m) {
  const yesPrice = m.yesPrice;
  const noPrice = m.noPrice ?? round4(Math.max(0, Math.min(1, 1 - yesPrice)));
  return {
    id: m.id,
    venue: m.venue,
    marketId: m.marketId,
    ticker: m.ticker,
    title: m.title,
    category: m.category,
    yesPrice,
    noPrice,
    bestBid: m.bestBid ?? null,
    bestAsk: m.bestAsk ?? null,
    noBid: m.noBid ?? null,
    noAsk: m.noAsk ?? null,
    volume24hUsd: m.volume24hUsd ?? 0,
    liquidityUsd: m.liquidityUsd ?? null,
    endDateIso: m.endDateIso ?? null,
    url: m.url
  };
}

function validExecPrice(p) {
  return typeof p === 'number' && Number.isFinite(p) && p > 0 && p < 1;
}

/**
 * Compute executable/indicative cross-venue spread & arbitrage metrics for one matched pair.
 */
export function computeCrossVenueSpread(polyMarket, kalshiMarket, matchMeta, { now } = {}) {
  if (polyMarket.yesPrice === null || kalshiMarket.yesPrice === null) return null;

  const polyYesMid = polyMarket.yesPrice;
  const polyNoMid = polyMarket.noPrice ?? round4(1 - polyYesMid);
  const kalshiYesMid = kalshiMarket.yesPrice;
  const kalshiNoMid = kalshiMarket.noPrice ?? round4(1 - kalshiYesMid);

  const priceGapAbs = round4(Math.abs(polyYesMid - kalshiYesMid));
  const priceGapPct = round2(priceGapAbs * 100);

  const polyYesAsk = polyMarket.orderbook?.bestAsk ?? polyMarket.bestAsk ?? null;
  const polyBid = polyMarket.orderbook?.bestBid ?? polyMarket.bestBid ?? null;
  const polyNoAsk = polyMarket.noAsk ?? (validExecPrice(polyBid) ? round4(1 - polyBid) : null);

  const kalshiYesAsk = kalshiMarket.orderbook?.bestAsk ?? kalshiMarket.bestAsk ?? null;
  const kalshiBid = kalshiMarket.orderbook?.bestBid ?? kalshiMarket.bestBid ?? null;
  const kalshiNoAsk = kalshiMarket.noAsk ?? (validExecPrice(kalshiBid) ? round4(1 - kalshiBid) : null);

  const hasExecutableAsks =
    validExecPrice(polyYesAsk) &&
    validExecPrice(polyNoAsk) &&
    validExecPrice(kalshiYesAsk) &&
    validExecPrice(kalshiNoAsk);

  let pricingBasis = 'mid_indicative';
  let costPolyYesKalshiNo;
  let costKalshiYesPolyNo;

  if (hasExecutableAsks) {
    pricingBasis = 'executable_ask';
    costPolyYesKalshiNo = round4(polyYesAsk + kalshiNoAsk);
    costKalshiYesPolyNo = round4(kalshiYesAsk + polyNoAsk);
  } else {
    costPolyYesKalshiNo = round4(polyYesMid + kalshiNoMid);
    costKalshiYesPolyNo = round4(kalshiYesMid + polyNoMid);
  }

  let arbDirection = 'none';
  const combinedCost = Math.min(costPolyYesKalshiNo, costKalshiYesPolyNo);
  if (costPolyYesKalshiNo < costKalshiYesPolyNo) {
    arbDirection = 'buy_poly_yes_kalshi_no';
  } else if (costKalshiYesPolyNo < costPolyYesKalshiNo) {
    arbDirection = 'buy_kalshi_yes_poly_no';
  }

  const crossVenueArbEdgeBps = round2((1 - combinedCost) * 10_000);
  const crossVenueArbEdgePct = round2((1 - combinedCost) * 100);

  let arbitrageSignal = 'ALIGNED';
  if (pricingBasis === 'executable_ask' && crossVenueArbEdgeBps > 0) {
    arbitrageSignal = 'EXECUTABLE_ARB';
  } else if (priceGapPct >= 3 || crossVenueArbEdgeBps >= 300) {
    arbitrageSignal = 'PRICE_DIVERGENCE';
  }

  const scrapedAt = (now instanceof Date ? now : new Date()).toISOString();

  return {
    id: `spread:${polyMarket.ticker}<->${kalshiMarket.ticker}`,
    recordType: 'spread',
    matchConfidence: matchMeta.confidence,
    matchReasons: matchMeta.matchReasons.length > 0 ? matchMeta.matchReasons : ['title_similarity'],
    sharedEntities: matchMeta.sharedEntities,
    sharedDates: matchMeta.sharedDates,
    sharedThresholds: matchMeta.sharedThresholds,
    polymarket: toLegSummary(polyMarket),
    kalshi: toLegSummary(kalshiMarket),
    polymarketYesPrice: polyYesMid,
    kalshiYesPrice: kalshiYesMid,
    priceGapAbs,
    priceGapPct,
    pricingBasis,
    arbDirection,
    combinedCost: round4(combinedCost),
    crossVenueArbEdgeBps,
    crossVenueArbEdgePct,
    arbitrageSignal,
    scrapedAt
  };
}

/**
 * Deterministically match Polymarket markets against Kalshi markets using an inverted index
 * (entities + content tokens) so matching runs in milliseconds with flat memory.
 */
export function findCrossVenueArbitrage(
  polymarketMarkets,
  kalshiMarkets,
  { minConfidence = 0.45, minSpreadGapPct = 0, limit = 50, now } = {}
) {
  const polyList = (Array.isArray(polymarketMarkets) ? polymarketMarkets : []).filter(
    (m) => m && m.yesPrice !== null && m.yesPrice !== undefined
  );
  const kalshiList = (Array.isArray(kalshiMarkets) ? kalshiMarkets : []).filter(
    (m) => m && m.yesPrice !== null && m.yesPrice !== undefined
  );

  if (polyList.length === 0 || kalshiList.length === 0) return [];

  const kalshiFeatures = kalshiList.map((m) => extractMarketFeatures(m));

  // Build compact inverted indexes over Kalshi markets to avoid O(N*M) object churn
  const entityToKalshi = new Map();
  const tokenToKalshi = new Map();

  for (let j = 0; j < kalshiFeatures.length; j += 1) {
    const kf = kalshiFeatures[j];
    if (kf.isPlaceholder) continue;
    for (const ent of kf.entities) {
      let arr = entityToKalshi.get(ent);
      if (!arr) {
        arr = [];
        entityToKalshi.set(ent, arr);
      }
      arr.push(j);
    }
    for (const tok of kf.tokens) {
      let arr = tokenToKalshi.get(tok);
      if (!arr) {
        arr = [];
        tokenToKalshi.set(tok, arr);
      }
      arr.push(j);
    }
  }

  const candidates = [];

  for (let i = 0; i < polyList.length; i += 1) {
    const pf = extractMarketFeatures(polyList[i]);
    if (pf.isPlaceholder) continue;

    // Collect only Kalshi indices that share >= 1 entity OR >= 2 content tokens
    const candidateIdxSet = new Set();
    for (const ent of pf.entities) {
      const list = entityToKalshi.get(ent);
      if (list) {
        for (let k = 0; k < list.length; k += 1) candidateIdxSet.add(list[k]);
      }
    }
    const tokenHits = new Map();
    for (const tok of pf.tokens) {
      const list = tokenToKalshi.get(tok);
      if (!list || list.length > 80) continue; // skip overly common tokens
      for (let k = 0; k < list.length; k += 1) {
        const idx = list[k];
        const nextCount = (tokenHits.get(idx) || 0) + 1;
        tokenHits.set(idx, nextCount);
        if (nextCount >= 2) candidateIdxSet.add(idx);
      }
    }

    for (const j of candidateIdxSet) {
      const match = scoreCrossVenueMatch(polyList[i], kalshiList[j], pf, kalshiFeatures[j]);
      if (match.confidence < minConfidence) continue;
      const spread = computeCrossVenueSpread(polyList[i], kalshiList[j], match, { now });
      if (!spread) continue;
      if (spread.priceGapPct < minSpreadGapPct) continue;
      candidates.push(spread);
    }
  }

  candidates.sort(
    (a, b) =>
      b.matchConfidence - a.matchConfidence ||
      b.crossVenueArbEdgeBps - a.crossVenueArbEdgeBps ||
      b.priceGapPct - a.priceGapPct
  );

  const usedPoly = new Set();
  const usedKalshi = new Set();
  const deduped = [];

  for (const item of candidates) {
    if (usedPoly.has(item.polymarket.id) || usedKalshi.has(item.kalshi.id)) continue;
    usedPoly.add(item.polymarket.id);
    usedKalshi.add(item.kalshi.id);
    deduped.push(item);
    if (deduped.length >= limit) break;
  }

  const signalRank = { EXECUTABLE_ARB: 2, PRICE_DIVERGENCE: 1, ALIGNED: 0 };
  deduped.sort(
    (a, b) =>
      signalRank[b.arbitrageSignal] - signalRank[a.arbitrageSignal] ||
      b.crossVenueArbEdgeBps - a.crossVenueArbEdgeBps ||
      b.priceGapPct - a.priceGapPct ||
      b.matchConfidence - a.matchConfidence
  );

  return deduped;
}
