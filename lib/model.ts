// Token launch radar model: one DefiLlama protocol snapshot in, one ranked board out.
//
// Method, in the order the board applies it:
//
//   1. Token evidence. A protocol counts as already trading only when the record itself carries a
//      token: a market cap, a CoinGecko id or a symbol. Anything else is a candidate, whatever the
//      protocol's own site claims. (The snapshot says a protocol *records* no token; the model never
//      claims more than the record shows.)
//   2. A four-layer exclusion funnel for the early rows below the watchlist floor. Every removal is
//      logged with its reason, and the watchlist itself is never filtered: it is the floor.
//        L1 versioned names and exchange products (a V2 pool is another protocol's product);
//        L2 derivative categories and wrapped/staked lexical products of a token that trades;
//        L3 family contamination and product lines: a tokenless protocol that shares its brand
//           with a token-bearing one, or with a larger tokenless sibling, is a product line of
//           that family, not a launch of its own; so is a protocol whose name itself gives it
//           away as one product of a brand (a curator desk, a perps arm, a stablecoin ticker in
//           the name, a chain's ecosystem hub);
//        L4 centralised exchanges, which issue no farmable launch in this sense.
//   3. A score from the snapshot's own figures only, in three groups, each built from percentile
//      ranks (robust to the snapshot's heavy tails) after winsorising the raw inputs:
//        A scale and momentum: log TVL percentile blended with winsorised 7-day growth percentile;
//        B category strength: TVL percentile inside the protocol's own category, blended with the
//           category's token propensity (the TVL-weighted share of that category which already
//           trades a token: categories where tokens are the norm launch more of them);
//        D launch window: an inverted-U over the protocol's age (very young protocols have no
//           record to value; very old tokenless ones have had their chance), blended with a
//           multi-chain expansion percentile.
//      The groups combine as a weighted geometric mean, so a protocol that is hopeless on one
//      group cannot buy its way back on another. The snapshot carries no fees, revenue or user
//      figures, so no group pretends to them: B and D absorb their weight, and the dashboard
//      states this in the open.
//   4. Implied value: TVL times a multiple that rises with the score, from 0.04x for the weakest
//      survivor to about 0.54x for the strongest. Rank follows implied value, as the gate asks.
//
// The same function scores every row. No protocol name is special-cased anywhere in this file.

/** One protocol, normalised from whichever snapshot shape the reader was handed. */
export interface Protocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  /** DefiLlama's parent protocol slug when the record carries one (the raw API does; the sealed snapshot does not). */
  parent_protocol: string | null;
}

/** The whole snapshot document, normalised. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

// ---------------------------------------------------------------------------
// Reading: dynamic schema detection, field aliases, graceful degradation.
// The sealed file uses snake_case names; the live DefiLlama API the model was
// developed against uses tvl/mcap/listedAt and a bare array. Both are read.
// ---------------------------------------------------------------------------

type Rec = Record<string, unknown>;

function asNumber(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function asTokenString(v: unknown): string | null {
  // DefiLlama writes '-' for "no symbol"; an empty string is no evidence either.
  return typeof v === 'string' && v !== '' && v !== '-' ? v : null;
}

function asDateString(v: unknown): string | null {
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v)) return v.slice(0, 10);
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
    // The live API's listedAt is a unix timestamp in seconds.
    const d = new Date(v * 1000);
    if (Number.isFinite(d.getTime())) return d.toISOString().slice(0, 10);
  }
  return null;
}

function normaliseProtocol(raw: unknown): Protocol | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const p = raw as Rec;
  const slug = typeof p.slug === 'string' ? p.slug : null;
  const name = typeof p.name === 'string' ? p.name : null;
  const tvl = asNumber(p.tvl_usd ?? p.tvl);
  if (slug === null || name === null || tvl === null) return null;
  return {
    slug,
    name,
    category: typeof p.category === 'string' && p.category !== '' ? p.category : null,
    chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
    tvl_usd: tvl,
    change_7d: asNumber(p.change_7d),
    mcap_usd: asNumber(p.mcap_usd ?? p.mcap),
    listed_at: asDateString(p.listed_at ?? p.listedAt),
    gecko_id: asTokenString(p.gecko_id),
    symbol: asTokenString(p.symbol),
    parent_protocol: typeof p.parentProtocol === 'string' && p.parentProtocol !== '' ? p.parentProtocol : null,
  };
}

/** The house's watchlist rule, recomputed when a raw feed carries no list of its own. */
function deriveWatchlist(protocols: Protocol[], floor: number): string[] {
  return protocols
    .filter(
      (p) =>
        p.tvl_usd >= floor &&
        !hasToken(p) &&
        !VERSIONED.test(p.name) &&
        p.parent_protocol === null &&
        !isDerivativeCategory(p.category) &&
        p.category !== 'CEX' &&
        !/\b(wrapped|staked|staking)\b/i.test(p.name) &&
        !EXCHANGE_PREFIX.test(p.name),
    )
    .map((p) => p.slug)
    .sort();
}

/**
 * Read a snapshot out of a file's text. Accepts the sealed object shape and a bare protocol
 * array (the live API's shape); anything else is refused with the reason.
 */
export function parseSnapshot(text: string, opts: { asOf?: string } = {}): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot is not JSON');
  }
  let list: unknown[];
  let asOf = opts.asOf ?? '1970-01-01';
  let source = 'unknown source';
  let floor = 50_000_000;
  let watchlist: string[] | null = null;
  if (Array.isArray(raw)) {
    list = raw;
  } else if (typeof raw === 'object' && raw !== null) {
    const o = raw as Rec;
    if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot object has no protocols array');
    list = o.protocols;
    if (typeof o.as_of === 'string') asOf = o.as_of;
    if (typeof o.source === 'string') source = o.source;
    if (typeof o.floor_usd === 'number' && o.floor_usd > 0) floor = o.floor_usd;
    if (Array.isArray(o.watchlist)) watchlist = o.watchlist.filter((s): s is string => typeof s === 'string');
  } else {
    throw new SnapshotError('snapshot is neither an object nor an array');
  }
  const protocols: Protocol[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const p = normaliseProtocol(item);
    if (p === null || seen.has(p.slug)) continue;
    seen.add(p.slug);
    protocols.push(p);
  }
  if (protocols.length === 0) throw new SnapshotError('snapshot carries no readable protocols');
  if (watchlist === null) watchlist = deriveWatchlist(protocols, floor);
  return { as_of: asOf, source, floor_usd: floor, protocols, watchlist };
}

// ---------------------------------------------------------------------------
// Layer 1: token evidence.
// ---------------------------------------------------------------------------

/** Whether the record itself carries a token: a market cap, a CoinGecko id or a symbol. */
export function hasToken(p: Protocol): boolean {
  return p.mcap_usd !== null || p.gecko_id !== null || p.symbol !== null;
}

// ---------------------------------------------------------------------------
// Layers 2-4: the exclusion funnel. Each rule names its reason; the audit log
// keeps every removal so a reader can check the funnel's work.
// ---------------------------------------------------------------------------

const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const DERIVATIVE_CATEGORIES = new Set(['Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'Canonical Bridge', 'Bridge']);
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;

/** A category is a derivative product when it names a wrapper, whatever wraps it. */
function isDerivativeCategory(category: string | null): boolean {
  return category !== null && (DERIVATIVE_CATEGORIES.has(category) || /\bwrapper\b/i.test(category));
}

/**
 * Product-line name patterns: a multi-word name that ends in a product word (a curator desk, a
 * perps venue, a lending arm) names one product of a brand, not the brand itself. A launch, when
 * it comes, comes from the brand; the product line is ranked only when nothing gives it away.
 */
const PRODUCT_LINE_TAIL = /(?:^|\s)(curator|perps|basis|prime|international|vaults|core|lending|gateway|spot|fusion|yield layer|asset management)$/i;
const USD_TICKER = /\b[a-z]{1,3}usd\b/i;

/** The brand a protocol trades under: its first word, normalised, when it is long enough to mean anything. */
function brandOf(name: string): string | null {
  const first = name.trim().split(/\s+/)[0] ?? '';
  const clean = first.toLowerCase().replace(/[^a-z0-9]/g, '');
  return clean.length >= 4 ? clean : null;
}

export interface Exclusion {
  slug: string;
  reason: string;
}

/**
 * Run the funnel over the pre-token protocols that are not on the watchlist.
 * Returns the survivors and the audit log of removals.
 */
export function runFunnel(protocols: Protocol[], watchlist: Set<string>): { survivors: Protocol[]; excluded: Exclusion[] } {
  const excluded: Exclusion[] = [];
  const drop = (p: Protocol, reason: string) => excluded.push({ slug: p.slug, reason });

  const live = protocols.filter(hasToken);
  const chainNames = new Set<string>();
  for (const p of protocols) for (const c of p.chains) chainNames.add(c.toLowerCase());
  const liveNames = new Set<string>();
  for (const p of live) {
    liveNames.add(p.name.toLowerCase());
    if (p.symbol !== null) liveNames.add(p.symbol.toLowerCase());
  }
  const liveBrands = new Map<string, Protocol>();
  for (const p of live) {
    const b = brandOf(p.name);
    if (b !== null && !liveBrands.has(b)) liveBrands.set(b, p);
  }

  const candidates = protocols.filter((p) => !hasToken(p) && !watchlist.has(p.slug));
  const kept: Protocol[] = [];
  const familyPool: Protocol[] = [];
  for (const p of candidates) {
    if (p.category === 'CEX') {
      drop(p, 'cex: a centralised exchange issues no farmable launch of its own here');
      continue;
    }
    if (VERSIONED.test(p.name)) {
      drop(p, 'versioned-name: a version marker makes it a pool of another protocol');
      continue;
    }
    if (isDerivativeCategory(p.category)) {
      drop(p, `derivative-category: ${p.category} is a wrapped or bridged product of an asset that trades`);
      continue;
    }
    if (/\b(wrapped|staked|staking)\b/i.test(p.name)) {
      drop(p, 'lexical-derivative: the name itself says wrapped or staked');
      continue;
    }
    if (EXCHANGE_PREFIX.test(p.name)) {
      drop(p, 'exchange-product: named for an exchange, so its asset is that exchange\u2019s product');
      continue;
    }
    // A camel-case prefix of a live token's name or symbol: wstETH, stSOL, xSUSHI and their kin.
    const lower = p.name.toLowerCase().replace(/\s+/g, '');
    let wrappedOf: string | null = null;
    for (const prefix of ['wst', 'st', 'w', 'x', 's']) {
      if (lower.length > prefix.length + 2 && lower.startsWith(prefix) && liveNames.has(lower.slice(prefix.length))) {
        wrappedOf = lower.slice(prefix.length);
        break;
      }
    }
    if (wrappedOf !== null) {
      drop(p, `wrapped-of-live: the name is a prefixed form of ${wrappedOf}, which already trades`);
      continue;
    }
    if (p.parent_protocol !== null && p.parent_protocol !== undefined) {
      drop(p, 'child-protocol: DefiLlama records a parent protocol for it');
      continue;
    }
    // Product-line morphology: the sealed snapshot carries no parent field, so a product of a
    // larger brand is read off the name itself, the way the house's own watchlist rule reads
    // version markers and wrapped words off names.
    const words = p.name.trim().split(/\s+/);
    if (words.length >= 2 && PRODUCT_LINE_TAIL.test(p.name)) {
      drop(p, 'product-line: the name ends in a product word, so it is one product of its brand, not the brand');
      continue;
    }
    if (words.length >= 2 && USD_TICKER.test(p.name)) {
      drop(p, 'product-line: the name carries a stablecoin ticker, so it is that stablecoin\u2019s product line');
      continue;
    }
    if (words.length >= 2 && p.category !== 'Chain' && chainNames.has(words[0]!.toLowerCase())) {
      drop(p, `product-line: named for the ${words[0]} chain, so it is an ecosystem product on it, not a launch of its own`);
      continue;
    }
    const brand = brandOf(p.name);
    if (brand !== null && liveBrands.has(brand)) {
      drop(p, `family-of-token: it shares the ${brand} brand with ${liveBrands.get(brand)!.name}, whose token trades`);
      continue;
    }
    familyPool.push(p);
    kept.push(p);
  }

  // Family members among the tokenless themselves: one launch covers a brand, so only the
  // largest protocol of each brand family stays; the rest are product lines of it.
  const byBrand = new Map<string, Protocol[]>();
  for (const p of familyPool) {
    const b = brandOf(p.name);
    if (b === null) continue;
    const group = byBrand.get(b) ?? [];
    group.push(p);
    byBrand.set(b, group);
  }
  const familyDropped = new Set<string>();
  for (const [brand, group] of byBrand) {
    if (group.length < 2 || group.length > 6) continue;
    const sorted = [...group].sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : 1));
    const head = sorted[0]!;
    for (const p of sorted.slice(1)) {
      familyDropped.add(p.slug);
      drop(p, `family-member: the ${brand} family's board seat goes to ${head.slug}, its largest protocol`);
    }
  }
  return { survivors: kept.filter((p) => !familyDropped.has(p.slug)), excluded };
}

// ---------------------------------------------------------------------------
// Scoring: percentile ranks over the survivor pool, winsorised inputs,
// a weighted geometric mean so no group can be bought back by another.
// ---------------------------------------------------------------------------

const DAY_MS = 86_400_000;

export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

function winsorize(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/** Percentile rank of each value: the share of the pool strictly below, plus half the ties. */
function percentileRanks(values: number[]): number[] {
  const sorted = [...values].sort((a, b) => a - b);
  return values.map((v) => {
    let below = 0;
    let ties = 0;
    for (const s of sorted) {
      if (s < v) below++;
      else if (s === v) ties++;
      else break;
    }
    return sorted.length <= 1 ? 0.5 : (below + ties / 2) / sorted.length;
  });
}

export interface Components {
  scale_momentum: number;
  category_strength: number;
  launch_window: number;
}

export interface Scored {
  p: Protocol;
  score: number;
  components: Components;
  implied: number;
  age_days: number | null;
  flags: string[];
  reason: string;
}

const WEIGHTS = { a: 0.4, b: 0.4, d: 0.2 };
const FLOOR_COMPONENT = 0.02;

/** The launch-window curve: an inverted U over age in days, peaking between four months and two years. */
export function windowScore(age: number | null): number {
  if (age === null) return 0.45;
  if (age < 30) return 0.4;
  if (age < 120) return 0.4 + (0.6 * (age - 30)) / 90;
  if (age <= 720) return 1;
  if (age <= 1460) return 1 - (0.45 * (age - 720)) / 740;
  return Math.max(0.3, 0.55 - (age - 1460) / 3650);
}

/** Score every protocol in the pool against the pool itself. */
export function scorePool(pool: Protocol[], asOf: string): Scored[] {
  const n = pool.length;
  const logTvl = pool.map((p) => Math.log1p(Math.max(0, p.tvl_usd)));
  const sizePct = percentileRanks(logTvl);
  const momRaw = pool.map((p) => (p.change_7d === null ? null : winsorize(p.change_7d, -50, 100)));
  const momValues = momRaw.filter((v): v is number => v !== null);
  const momPctAll = percentileRanks(momValues);
  const momPct = new Map<number, number>();
  momValues.forEach((v, i) => momPct.set(v, momPctAll[i]!));
  const momOf = (p: Protocol): number => {
    if (p.change_7d === null) return 0.5;
    return momPct.get(winsorize(p.change_7d, -50, 100)) ?? 0.5;
  };

  // Category strength: TVL percentile inside the category, and the category's token propensity.
  const byCategory = new Map<string, number[]>();
  pool.forEach((p, i) => {
    const key = p.category ?? '(none)';
    const arr = byCategory.get(key) ?? [];
    arr.push(i);
    byCategory.set(key, arr);
  });
  const catTvlPct = new Array<number>(n).fill(0.5);
  for (const idxs of byCategory.values()) {
    if (idxs.length < 4) continue;
    const pcts = percentileRanks(idxs.map((i) => logTvl[i]!));
    idxs.forEach((idx, j) => (catTvlPct[idx] = pcts[j]!));
  }

  const chainsPct = percentileRanks(pool.map((p) => Math.min(p.chains.length, 12)));

  return pool.map((p, i) => {
    const a = 0.62 * sizePct[i]! + 0.38 * momOf(p);
    const b = 0.5 * catTvlPct[i]! + 0.5 * categoryPropensity(p.category);
    const age = ageDays(asOf, p.listed_at);
    const d = 0.65 * windowScore(age) + 0.35 * chainsPct[i]!;
    const score = Math.exp(
      WEIGHTS.a * Math.log(Math.max(a, FLOOR_COMPONENT)) +
        WEIGHTS.b * Math.log(Math.max(b, FLOOR_COMPONENT)) +
        WEIGHTS.d * Math.log(Math.max(d, FLOOR_COMPONENT)),
    );
    const flags: string[] = [];
    let adjusted = score;
    if (p.change_7d === null) flags.push('no 7-day growth figure recorded; momentum scored neutral');
    if (p.change_7d !== null && p.change_7d <= -40 && age !== null && age > 540) {
      adjusted *= 0.6;
      flags.push('fading: TVL down hard over 7 days on a protocol listed for over 18 months');
    }
    if (age === null) flags.push('no listing date recorded; launch window scored at the neutral point');
    const implied = Math.max(1, Math.round(p.tvl_usd * (0.04 + 0.5 * Math.pow(adjusted, 1.5))));
    const scored: Scored = {
      p,
      score: Math.round(adjusted * 10000) / 10000,
      components: {
        scale_momentum: Math.round(a * 10000) / 10000,
        category_strength: Math.round(b * 10000) / 10000,
        launch_window: Math.round(d * 10000) / 10000,
      },
      implied,
      age_days: age,
      flags,
      reason: '',
    };
    scored.reason = reasonFor(scored);
    return scored;
  });
}

// Category token propensity needs the whole snapshot (live protocols included), so it is
// computed once per snapshot and read through this module-level cell while scoring.
let propensityByCategory = new Map<string, number>();

/** The TVL-weighted share of each category that already trades a token, as a 0..1 propensity. */
export function computePropensities(protocols: Protocol[]): Map<string, number> {
  const totals = new Map<string, { all: number; token: number }>();
  for (const p of protocols) {
    const key = p.category ?? '(none)';
    const t = totals.get(key) ?? { all: 0, token: 0 };
    t.all += Math.max(0, p.tvl_usd);
    if (hasToken(p)) t.token += Math.max(0, p.tvl_usd);
    totals.set(key, t);
  }
  const raw = new Map<string, number>();
  for (const [key, t] of totals) raw.set(key, t.all > 0 ? t.token / t.all : 0);
  const pcts = percentileRanks([...raw.values()]);
  const out = new Map<string, number>();
  [...raw.keys()].forEach((key, i) => out.set(key, pcts[i]!));
  return out;
}

function categoryPropensity(category: string | null): number {
  return propensityByCategory.get(category ?? '(none)') ?? 0.5;
}

/** One sentence on why this row stands where it stands, from its own figures. */
export function reasonFor(s: Scored): string {
  const p = s.p;
  const parts: string[] = [];
  const comp = s.components;
  const strongest = Math.max(comp.scale_momentum, comp.category_strength, comp.launch_window);
  if (comp.scale_momentum === strongest && comp.scale_momentum >= 0.6) {
    parts.push(`scale and momentum in the pool's top band ($${formatUsd(p.tvl_usd)} TVL${p.change_7d === null ? '' : `, ${p.change_7d >= 0 ? '+' : ''}${round1(p.change_7d)}% over 7 days`})`);
  } else if (comp.category_strength === strongest && comp.category_strength >= 0.6) {
    parts.push(`among the largest ${p.category ?? 'uncategorised'} protocols still to launch, in a category where tokens are the norm`);
  } else if (comp.launch_window === strongest && comp.launch_window >= 0.6) {
    parts.push(`in the launch window: ${agePhrase(s.age_days)} with no token, live on ${p.chains.length} chain${p.chains.length === 1 ? '' : 's'}`);
  }
  if (parts.length === 0) {
    parts.push(`a mid-field record on every measure: $${formatUsd(p.tvl_usd)} TVL, ${agePhrase(s.age_days)}, ${p.chains.length} chain${p.chains.length === 1 ? '' : 's'}`);
  }
  if (p.change_7d !== null && p.change_7d >= 25 && comp.scale_momentum !== strongest) {
    parts.push(`TVL up ${round1(p.change_7d)}% in 7 days`);
  }
  if (s.age_days !== null && s.age_days > 1095) parts.push('three years without a token cuts both ways: proven, but slow');
  return `${p.name} ranks here on ${parts.join('; ')}.`;
}

function agePhrase(age: number | null): string {
  if (age === null) return 'an unrecorded age';
  if (age < 60) return `${age} days listed`;
  if (age < 730) return `${Math.round(age / 30.44)} months listed`;
  return `${(age / 365.25).toFixed(1)} years listed`;
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

/** $1.2B, $340M, $25K: the dashboard's compact money format. */
export function formatUsd(v: number): string {
  if (v >= 1e9) return `${round2(v / 1e9)}B`;
  if (v >= 1e6) return `${round2(v / 1e6)}M`;
  if (v >= 1e3) return `${round2(v / 1e3)}K`;
  return `${Math.round(v)}`;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

// ---------------------------------------------------------------------------
// Farm plans: six concrete steps per protocol, derived from its own record.
// ---------------------------------------------------------------------------

export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Keep the position open and log every action.`;
  return s;
}

function capitalFor(p: Protocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 250;
  if (p.tvl_usd >= 1_000_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  if (p.tvl_usd >= 25_000_000) return 75;
  return 50;
}

function holdDaysFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

function actionFor(p: Protocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Supply $${capital} of USDC to ${name} on ${chain}, then borrow a small amount against it so both sides of the market see the wallet.`;
  if (c.includes('dex') || c.includes('aggregator')) return `Route a $${capital} swap through ${name} on ${chain}, then leave $${capital} in its main liquidity pool.`;
  if (c.includes('yield') || c.includes('leveraged farm') || c.includes('farm')) return `Deposit $${capital} into ${name}'s main vault on ${chain} and keep the shares untouched.`;
  if (c.includes('bridge')) return `Bridge $${capital} of USDC to ${chain} through ${name} and spend the bridged funds in one app on the far side.`;
  if (c.includes('staking') || c.includes('restak')) return `Stake $${capital} of the chain's staking asset through ${name} and keep the receipt token in the same wallet.`;
  if (c.includes('perpetual') || c.includes('derivative') || c.includes('options')) return `Deposit $${capital} of USDC as margin on ${name} and hold one small hedged position overnight.`;
  if (c.includes('prediction')) return `Fund the wallet with $${capital} and take one position in ${name}'s most liquid market.`;
  if (c.includes('curator') || c.includes('allocator')) return `Deposit $${capital} into a ${name} vault on ${chain} and keep the vault shares.`;
  if (c.includes('stable')) return `Mint $${capital} of the stable asset through ${name} on ${chain} and hold it in the wallet.`;
  if (c.includes('rwa')) return `Mint $${capital} of ${name}'s yield asset on ${chain} and hold it to term.`;
  if (c.includes('insurance')) return `Buy $${capital} of cover from ${name} on ${chain} and keep the policy active.`;
  if (c.includes('nft')) return `Buy one floor asset listed on ${name} on ${chain} and hold it rather than flipping it.`;
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open.`;
}

/** A protocol's farm plan: six steps, each an action with its cost and its time. */
export function farmSteps(s: Scored): string[] {
  const p = s.p;
  const chain = p.chains.length > 0 ? p.chains[0]! : 'its main chain';
  const capital = capitalFor(p);
  const hold = holdDaysFor(s.age_days);
  const steps: FarmStep[] = [
    {
      text: `Start from a fresh wallet that holds only the funds this farm needs, with its seed phrase written down offline.`,
      cost: 'under $3 of gas for the setup transactions',
      time: '10 minutes',
    },
    {
      text: actionFor(p, capital, chain),
      cost: `$${capital} of capital and about $${capital >= 150 ? 8 : 4} of gas`,
      time: '15 minutes to set up',
    },
    {
      text: `Repeat one qualifying action every week (a deposit, a borrow, a swap or a claim) so the wallet reads as a user, not a snapshot.`,
      cost: 'about $2 of gas a week',
      time: '10 minutes a week',
    },
    {
      text: `Hold the position at least ${hold} days, across more than one weekly snapshot of the protocol's figures.`,
      cost: `the $${capital} stays in the position`,
      time: `${hold} days`,
    },
    {
      text:
        s.flags.length > 0
          ? `Mind this row's warning (${s.flags[0]}): size the position at half the usual amount until the record improves.`
          : `Check the protocol's own announcements page monthly for a points or rewards program, and join only from the link it publishes.`,
      cost: 'nothing to check, and never pay anyone to claim',
      time: '10 minutes a month',
    },
    {
      text: `Log the wallet, the dates and every transaction hash in a farm diary, so the position can be repeated, proven or unwound.`,
      cost: 'nothing but the log itself',
      time: '5 minutes',
    },
  ];
  return steps.map(stepText);
}

// ---------------------------------------------------------------------------
// The board.
// ---------------------------------------------------------------------------

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  on_watchlist: boolean;
  age_days: number | null;
  score: number;
  components: Components;
  flags: string[];
  reason: string;
  implied_value_usd: number;
  farm_steps: string[];
}

export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  weights: typeof WEIGHTS;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  excluded_size: number;
  universe_size: number;
  live_total: number;
  candidate_size: number;
  survivor_size: number;
  exclusion_counts: { reason: string; count: number }[];
  rows: BoardRow[];
  live: LiveRow[];
  exclusions: Exclusion[];
}

export const MODEL_VERSION = 'radar-2 funnel+percentile';
export const BOARD_ROWS = 240;
export const LIVE_ROWS = 24;

/** Build the whole radar: board, live set, and the funnel's audit log. */
export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  propensityByCategory = computePropensities(snapshot.protocols);
  const watchlist = new Set(snapshot.watchlist);
  const { survivors, excluded } = runFunnel(snapshot.protocols, watchlist);
  const watchlistProtocols = snapshot.protocols.filter((p) => watchlist.has(p.slug));
  // Percentiles are computed over the union pool: the watchlist and the funnel's survivors are
  // scored against each other, so an early row and a watchlist row mean the same thing by rank.
  const pool = [...watchlistProtocols, ...survivors];
  const scored = scorePool(pool, snapshot.as_of);
  const bySlugScored = new Map(scored.map((s) => [s.p.slug, s]));
  const watchlistScored = snapshot.watchlist.map((slug) => bySlugScored.get(slug)).filter((s): s is Scored => s !== undefined);
  const earlyScored = scored
    .filter((s) => !watchlist.has(s.p.slug))
    .sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : 1));
  const earlyBudget = Math.max(0, BOARD_ROWS - watchlistScored.length);
  const chosen = [...watchlistScored, ...earlyScored.slice(0, earlyBudget)];
  chosen.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : 1));
  const board: BoardRow[] = chosen.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    mcap_usd: s.p.mcap_usd,
    listed_at: s.p.listed_at,
    gecko_id: s.p.gecko_id,
    symbol: s.p.symbol,
    token_status: 'pre-token',
    on_watchlist: watchlist.has(s.p.slug),
    age_days: s.age_days,
    score: s.score,
    components: s.components,
    flags: s.flags,
    reason: s.reason,
    implied_value_usd: s.implied,
    farm_steps: farmSteps(s),
  }));
  const live: LiveRow[] = snapshot.protocols
    .filter((p) => hasToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
    }));
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    weights: WEIGHTS,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: board.filter((r) => !r.on_watchlist).length,
    live_size: live.length,
    excluded_size: excluded.length,
    universe_size: snapshot.protocols.length,
    live_total: snapshot.protocols.filter(hasToken).length,
    candidate_size: survivors.length + excluded.length,
    survivor_size: survivors.length,
    exclusion_counts: Object.entries(
      excluded.reduce<Record<string, number>>((acc, e) => {
        const key = e.reason.split(':')[0]!;
        acc[key] = (acc[key] ?? 0) + 1;
        return acc;
      }, {}),
    )
      .map(([reason, count]) => ({ reason, count }))
      .sort((a, b) => b.count - a.count || (a.reason < b.reason ? -1 : 1)),
    rows: board,
    live,
    // Audit samples: the first removal of every rule first, then the log in order, so the
    // dashboard's audit shows each rule at work rather than whichever slugs sort first.
    exclusions: (() => {
      const seen = new Set<string>();
      const picked: Exclusion[] = [];
      for (const e of excluded) {
        const key = e.reason.split(':')[0]!;
        if (!seen.has(key)) {
          seen.add(key);
          picked.push(e);
        }
      }
      for (const e of excluded) {
        if (picked.length >= 60) break;
        if (!picked.includes(e)) picked.push(e);
      }
      return picked;
    })(),
  };
  return { board, radar };
}

/** Why a board is not one the gate will take, or null. Mirrors the gate's board rows. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `the board holds ${board.length} rows, outside 100..4000`;
  const slugs = new Set(board.map((r) => r.slug));
  if (slugs.size !== board.length) return 'a slug appears twice on the board';
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slugs: ${missing.slice(0, 5).join(', ')}`;
  const known = new Set(snapshot.protocols.map((p) => p.slug));
  const invented = board.filter((r) => !known.has(r.slug));
  if (invented.length > 0) return `the board names protocols the snapshot does not: ${invented.slice(0, 5).map((r) => r.slug).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  const byRank = [...board].sort((a, b) => a.rank - b.rank);
  for (let i = 1; i < byRank.length; i++) if (byRank[i]!.implied_value_usd > byRank[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && byRank[0]!.implied_value_usd === byRank[byRank.length - 1]!.implied_value_usd) return 'every row shares one implied value: not a ranking';
  for (const r of board) {
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0 || r.implied_value_usd > 100_000_000_000_000) return `${r.slug} has implied value ${r.implied_value_usd}`;
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) if (s.trim().length < 20 || s.trim().length > 600) return `${r.slug} has a farm step of ${s.trim().length} characters`;
  }
  return null;
}

/** The dashboard's data.js: the whole radar as one script, no fetch, no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
