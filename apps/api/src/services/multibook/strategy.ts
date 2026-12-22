// Strategies: banker (high implied probability), arb (two-way arbitrage across bookmakers) and
// value (a bookmaker's price against devigged reference prices: Pinnacle, bet365).
import type { Fixture, Market } from './normalize.ts';
import { asianValue, withEquivalents, type AsianCfg, type Via } from './asian.ts';

export const MODES = ['banker', 'arb', 'value', 'asian'] as const;
export type Mode = (typeof MODES)[number];
export interface Tax { whtRate: number; exciseRate: number }

export interface BankerCfg { minImpliedProb: number; minOdds: number; maxOdds: number; marketTypes: string[]; periods: string[]; minBooksAgreeing: number }
export interface ArbCfg { minEdgePct: number; totalStakeKes: number; applyTax: boolean; maxLegOdds: number }
export interface ValueCfg {
  references: string[]; referenceMode: 'primary' | 'consensus' | 'fallback';
  minEvPct: number; fallbackExtraEvPct: number; maxEvPct: number; applyTax: boolean;
}

export interface Pick {
  pickId: string; fixtureKey: string; league: string; home: string; away: string; startTime: string; sport?: string;
  marketKey: string; marketType: string; period: string; line: number; outcome: string;
  bookId: string; odds: number; impliedProb: number;
  booksAgreeing?: number; evPct?: number; fairOdds?: number; references?: string[];
  /** Bet on this equivalent market instead (e.g. double chance 1X for handicap +0.5 home). */
  via?: Via;
  /** Asian handicap: why this line, in plain words. */
  note?: string;
}
export interface Arb {
  arbId: string; fixtureKey: string; league: string; home: string; away: string; startTime: string; sport?: string;
  marketKey: string; marketType: string; period: string; line: number;
  edgePct: number; totalStakeKes: number; guaranteedReturnKes: number;
  legs: { outcome: string; bookId: string; odds: number; effectiveOdds: number; stakeKes: number; via?: Via }[];
}
export type StrategyResult = { mode: 'banker' | 'value' | 'asian'; picks: Pick[] } | { mode: 'arb'; arbs: Arb[] };

const r2 = (x: number) => Math.round(x * 100) / 100;

/** Odds after Kenyan tax: excise on the stake, withholding tax on net winnings. */
export function effectiveOdds(odds: number, tax: Tax): number {
  return (1 + (odds - 1) * (1 - tax.whtRate)) / (1 + tax.exciseRate);
}

/** Multiplicative devig: fair probabilities from a full set of prices. */
export function devig(prices: number[]): number[] {
  const inv = prices.map((p) => 1 / p);
  const sum = inv.reduce((a, b) => a + b, 0);
  return inv.map((x) => x / sum);
}

function marketKeys(fx: Fixture, books: string[]): Set<string> {
  const keys = new Set<string>();
  for (const b of books) for (const k of Object.keys(fx.books[b]?.markets ?? {})) keys.add(k);
  return keys;
}

function marketOf(fx: Fixture, books: string[], key: string): Market | undefined {
  for (const b of books) { const m = fx.books[b]?.markets[key]; if (m) return m; }
  return undefined;
}

/** Best active price for one outcome among the given bookmakers. */
function best(fx: Fixture, books: string[], mk: string, outcome: string, tax?: Tax) {
  let top: { bookId: string; odds: number; eff: number; via?: Via } | null = null;
  let count = 0;
  for (const b of books) {
    const o = fx.books[b]?.markets[mk]?.outcomes[outcome];
    if (!o?.active) continue;
    count += 1;
    const eff = tax ? effectiveOdds(o.odds, tax) : o.odds;
    if (!top || eff > top.eff) top = { bookId: b, odds: o.odds, eff, ...(o.via ? { via: o.via } : {}) };
  }
  return top && { ...top, count };
}

const base = (fx: Fixture, m: Market) => ({
  fixtureKey: fx.key, league: fx.league, home: fx.home, away: fx.away, startTime: fx.startTime,
  marketKey: m.key, marketType: m.type, period: m.period, line: m.line, ...(fx.sport ? { sport: fx.sport } : {}),
});

export function banker(fixtures: Fixture[], cfg: BankerCfg, books: string[]): Pick[] {
  const picks: Pick[] = [];
  for (const fx of fixtures) {
    for (const mk of marketKeys(fx, books)) {
      const m = marketOf(fx, books, mk)!;
      if (!cfg.marketTypes.includes(m.type) || !cfg.periods.includes(m.period)) continue;
      for (const outcome of Object.keys(m.outcomes)) {
        const top = best(fx, books, mk, outcome);
        if (!top || top.odds < cfg.minOdds || top.odds > cfg.maxOdds) continue;
        if (1 / top.odds < cfg.minImpliedProb || top.count < cfg.minBooksAgreeing) continue;
        picks.push({ pickId: `${fx.key}:${mk}:${outcome}:${top.bookId}`, ...base(fx, m), outcome, bookId: top.bookId,
          odds: top.odds, impliedProb: r2(1 / top.odds), booksAgreeing: top.count });
      }
    }
  }
  return picks.sort((a, b) => b.impliedProb - a.impliedProb);
}

export function arb(fixtures: Fixture[], cfg: ArbCfg, books: string[], tax: Tax): Arb[] {
  const arbs: Arb[] = [];
  // Equivalent markets too: a 1X2 home win can cover handicap −0.5 (bet on the 1X2 market).
  for (const fx of withEquivalents(fixtures)) {
    for (const mk of marketKeys(fx, books)) {
      const m = marketOf(fx, books, mk)!;
      // Two-way markets by type, so one side priced at one bookmaker and the other elsewhere still pair.
      const sides = m.type === 'ah' ? ['home', 'away'] : m.type === 'totals' ? ['over', 'under'] : Object.keys(m.outcomes);
      if (sides.length !== 2) continue;
      const legs = sides.map((s) => ({ outcome: s, top: best(fx, books, mk, s, cfg.applyTax ? tax : undefined) }));
      if (legs.some((l) => !l.top || l.top.odds > cfg.maxLegOdds)) continue;
      const inv = legs.reduce((s, l) => s + 1 / l.top!.eff, 0);
      const edge = 1 - inv;
      if (edge * 100 < cfg.minEdgePct) continue;
      const stakes = legs.map((l) => Math.round((cfg.totalStakeKes * (1 / l.top!.eff)) / inv));
      const guaranteed = Math.min(...legs.map((l, i) => stakes[i]! * l.top!.eff));
      arbs.push({
        arbId: `${fx.key}:${mk}:arb`, ...base(fx, m), edgePct: r2(edge * 100), totalStakeKes: stakes.reduce((a, b) => a + b, 0),
        guaranteedReturnKes: Math.floor(guaranteed),
        legs: legs.map((l, i) => ({ outcome: l.outcome, bookId: l.top!.bookId, odds: l.top!.odds, effectiveOdds: r2(l.top!.eff), stakeKes: stakes[i]!, ...(l.top!.via ? { via: l.top!.via } : {}) })),
      });
    }
  }
  return arbs.sort((a, b) => b.edgePct - a.edgePct);
}

/** Fair probabilities from one reference bookmaker, or null if it lacks the full market. */
function fairFrom(fx: Fixture, ref: string, mk: string, outcomes: string[]): Record<string, number> | null {
  const m = fx.books[ref]?.markets[mk];
  if (!m) return null;
  const prices = outcomes.map((o) => (m.outcomes[o]?.active ? m.outcomes[o]!.odds : NaN));
  if (prices.some((p) => !Number.isFinite(p))) return null;
  const p = devig(prices);
  return Object.fromEntries(outcomes.map((o, i) => [o, p[i]!]));
}

export function value(fixtures: Fixture[], cfg: ValueCfg, books: string[], tax: Tax): Pick[] {
  const picks: Pick[] = [];
  const soft = books.filter((b) => !cfg.references.includes(b));
  for (const fx of fixtures) {
    for (const mk of marketKeys(fx, soft)) {
      const m = marketOf(fx, soft, mk)!;
      const outcomes = Object.keys(m.outcomes);
      const avail = cfg.references.map((ref, i) => ({ ref, i, fair: fairFrom(fx, ref, mk, outcomes) })).filter((r) => r.fair);
      let used: typeof avail;
      if (cfg.referenceMode === 'primary') used = avail.filter((r) => r.i === 0);
      else if (cfg.referenceMode === 'consensus') used = avail.length === cfg.references.length ? avail : [];
      else used = avail.slice(0, 1); // fallback: the first reference that prices it
      if (!used.length) continue;
      for (const outcome of outcomes) {
        const top = best(fx, soft, mk, outcome);
        if (!top) continue;
        const eff = cfg.applyTax ? effectiveOdds(top.odds, tax) : top.odds;
        const evs = used.map((r) => ({ r, ev: (eff * r.fair![outcome]! - 1) * 100,
          need: cfg.minEvPct + (cfg.referenceMode === 'fallback' && r.i > 0 ? cfg.fallbackExtraEvPct : 0) }));
        if (evs.some((e) => e.ev < e.need)) continue;
        const ev = Math.min(...evs.map((e) => e.ev));
        if (ev > cfg.maxEvPct) continue; // too good to be true: likely a bad price the bookmaker will void
        picks.push({ pickId: `${fx.key}:${mk}:${outcome}:${top.bookId}`, ...base(fx, m), outcome, bookId: top.bookId, odds: top.odds,
          impliedProb: r2(1 / top.odds), evPct: r2(ev), fairOdds: r2(1 / used[0]!.fair![outcome]!), references: used.map((u) => u.ref) });
      }
    }
  }
  return picks.sort((a, b) => (b.evPct ?? 0) - (a.evPct ?? 0));
}

export interface StrategySettings { tax: Tax; strategies: { banker: BankerCfg; arb: ArbCfg; value: ValueCfg; asian: AsianCfg } }

export function runStrategy(mode: Mode, fixtures: Fixture[], s: StrategySettings, books: string[]): StrategyResult {
  if (mode === 'banker') return { mode, picks: banker(fixtures, s.strategies.banker, books) };
  if (mode === 'arb') return { mode, arbs: arb(fixtures, s.strategies.arb, books, s.tax) };
  if (mode === 'asian') return { mode, picks: asianValue(fixtures, s.strategies.asian, [...books, ...s.strategies.asian.references], s.tax) };
  return { mode, picks: value(fixtures, s.strategies.value, [...books, ...s.strategies.value.references], s.tax) };
}

export interface BetOrder {
  pickId: string; groupId: string; bookId: string; stakeKes: number; minOdds: number;
  home: string; away: string; league: string; startTime: string; marketKey: string; marketType: string; period: string; line: number; outcome: string; odds: number;
  sport?: string;
}

/** A bet priced from an equivalent market is placed on that market, where the price really is. */
export const viaFields = (v?: Via) => (v ? { marketKey: v.marketKey, marketType: v.marketType, line: v.line, outcome: v.outcome } : {});

/** Turns a scan result into bets. Arb legs share a groupId so they are never split. */
export function toBets(result: StrategyResult, stakeFor: (bookId: string) => number): BetOrder[] {
  const common = (x: Pick | Arb) => ({ home: x.home, away: x.away, league: x.league, startTime: x.startTime,
    marketKey: x.marketKey, marketType: x.marketType, period: x.period, line: x.line, ...(x.sport ? { sport: x.sport } : {}) });
  if (result.mode === 'arb') {
    // A leg priced from an equivalent market is bet on that market (where the price really is).
    return result.arbs.flatMap((a) => a.legs.map((l) => ({ pickId: `${a.arbId}:${l.outcome}`, groupId: a.arbId, bookId: l.bookId,
      stakeKes: l.stakeKes, minOdds: l.odds, outcome: l.outcome, odds: l.odds, ...common(a),
      ...viaFields(l.via) })));
  }
  return result.picks.map((p) => ({ pickId: p.pickId, groupId: p.pickId, bookId: p.bookId, stakeKes: stakeFor(p.bookId),
    minOdds: p.odds, outcome: p.outcome, odds: p.odds, ...common(p), ...viaFields(p.via) }));
}

/** Takes at most `max` bets without splitting a group (arb legs). */
export function capBets<T extends { groupId: string }>(bets: T[], max: number): { taken: T[]; deferred: T[] } {
  const taken: T[] = [];
  const deferred: T[] = [];
  const groups = new Map<string, T[]>();
  for (const b of bets) (groups.get(b.groupId) ?? groups.set(b.groupId, []).get(b.groupId)!).push(b);
  for (const g of groups.values()) (taken.length + g.length <= max ? taken : deferred).push(...g);
  return { taken, deferred };
}
