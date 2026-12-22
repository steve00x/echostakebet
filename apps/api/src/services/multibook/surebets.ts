// Surebets: in one market, the best price of each outcome across bookmakers adds up to under 100%
// implied probability, so stakes split by 1/odds return the same whatever the result.
// Only markets whose outcomes cover every result are used: a partial set would be a false surebet.
import { sportOf, type Fixture } from './normalize.ts';
import { withEquivalents, type Via } from './asian.ts';
import { effectiveOdds, type Arb, type Tax } from './strategy.ts';

/** Market types whose listed outcomes cover every result, and the outcome keys of that full set. */
export const COMPLETE_SETS: Record<string, string[]> = {
  '1x2': ['1', 'x', '2'],
  totals: ['over', 'under'],
  ah: ['home', 'away'],
  btts: ['yes', 'no'],
  dnb: ['1', '2'],
  // Money line: two-way match result with overtime included and no draw (basketball).
  ml: ['1', '2'],
  // Set handicap (tennis).
  sh: ['home', 'away'],
};
export const SUREBET_TYPES = Object.keys(COMPLETE_SETS);

export interface SurebetLeg {
  outcome: string; bookId: string; odds: number; at: number | null;
  /** The leg is bet on this equivalent market instead (e.g. 1X2 home win for handicap −0.5 home). */
  via?: Via;
}
export interface SurebetCandidate {
  /** One surebet per match and market: `${fixtureKey}#${marketKey}`. */
  key: string; fixtureKey: string; league: string; home: string; away: string; startTime: string; sport: string;
  marketKey: string; marketType: string; period: string; line: number; ways: number;
  /** Before tax. */
  edgePct: number; books: string[]; legs: SurebetLeg[];
}
export interface FindOptions {
  /** Only these bookmakers (default: every bookmaker in the data). */
  books?: string[];
  /** Never these (reference bookmakers such as Pinnacle and bet365, which can't be bet on). */
  exclude?: Set<string>;
  minEdgePct?: number;
  maxEdgePct?: number;
  /** Prices read longer ago than this are ignored. */
  maxAgeMs?: number;
  /** Also pair equivalent markets (football: 1X2 / draw no bet with handicaps). Default on. */
  equivalents?: boolean;
  now?: number;
}

const r2 = (x: number) => Math.round(x * 100) / 100;

export function findSurebets(fixtures: Fixture[], o: FindOptions = {}): SurebetCandidate[] {
  const out: SurebetCandidate[] = [];
  const minEdge = o.minEdgePct ?? 0;
  const maxEdge = o.maxEdgePct ?? 100;
  const now = o.now ?? Date.now();
  for (const fx of o.equivalents === false ? fixtures : withEquivalents(fixtures)) {
    const books = (o.books ?? Object.keys(fx.books)).filter((b) => {
      const bo = fx.books[b];
      return bo && !o.exclude?.has(b) && (o.maxAgeMs === undefined || bo.at === undefined || now - bo.at <= o.maxAgeMs);
    });
    if (books.length < 2) continue;
    const seen = new Set<string>();
    for (const b of books) {
      for (const [mk, m] of Object.entries(fx.books[b]!.markets)) {
        if (seen.has(mk)) continue;
        seen.add(mk);
        const set = COMPLETE_SETS[m.type];
        if (!set) continue;
        const legs: SurebetLeg[] = [];
        for (const outcome of set) {
          let top: SurebetLeg | null = null;
          for (const bk of books) {
            const p = fx.books[bk]!.markets[mk]?.outcomes[outcome];
            if (p?.active && p.odds >= 1.01 && (!top || p.odds > top.odds)) top = { outcome, bookId: bk, odds: p.odds, at: fx.books[bk]!.at ?? null, ...(p.via ? { via: p.via } : {}) };
          }
          if (!top) break;
          legs.push(top);
        }
        if (legs.length !== set.length) continue;
        const usedBooks = [...new Set(legs.map((l) => l.bookId))];
        if (usedBooks.length < 2) continue; // one bookmaker's own prices: a mistake it will void, not a surebet
        const edge = (1 - legs.reduce((s, l) => s + 1 / l.odds, 0)) * 100;
        if (edge < minEdge || edge > maxEdge) continue;
        out.push({ key: `${fx.key}#${mk}`, fixtureKey: fx.key, league: fx.league, home: fx.home, away: fx.away, startTime: fx.startTime, sport: sportOf(fx),
          marketKey: mk, marketType: m.type, period: m.period, line: m.line, ways: set.length, edgePct: r2(edge), books: usedBooks, legs });
      }
    }
  }
  return out.sort((a, b) => b.edgePct - a.edgePct);
}

export interface PricedLeg extends SurebetLeg { effectiveOdds: number; stakeKes: number; ageS: number | null }
export interface PricedSurebet extends Omit<SurebetCandidate, 'legs'> {
  /** After Kenyan tax on every leg. */
  taxedEdgePct: number; totalStakeKes: number; guaranteedReturnKes: number; profitKes: number; legs: PricedLeg[];
}

/** Stakes for a total stake, split so every result returns the same (after tax when countTax). */
export function priceSurebet(c: SurebetCandidate, o: { totalStakeKes: number; tax: Tax; countTax: boolean; now: number }): PricedSurebet {
  const eff = c.legs.map((l) => effectiveOdds(l.odds, o.tax));
  const use = o.countTax ? eff : c.legs.map((l) => l.odds);
  const inv = use.reduce((s, x) => s + 1 / x, 0);
  const stakes = use.map((x) => Math.max(1, Math.round(o.totalStakeKes / x / inv)));
  const total = stakes.reduce((a, b) => a + b, 0);
  const ret = Math.floor(Math.min(...stakes.map((st, i) => st * use[i]!)));
  return {
    ...c, taxedEdgePct: r2((1 - eff.reduce((s, x) => s + 1 / x, 0)) * 100), totalStakeKes: total, guaranteedReturnKes: ret, profitKes: ret - total,
    legs: c.legs.map((l, i) => ({ ...l, effectiveOdds: r2(eff[i]!), stakeKes: stakes[i]!, ageS: l.at === null ? null : Math.max(0, Math.round((o.now - l.at) / 1000)) })),
  };
}

/** A priced surebet in the shape the batch code already takes (all legs share one group: never split). */
export function surebetToArb(p: PricedSurebet, countTax: boolean): Arb {
  return {
    arbId: p.key, fixtureKey: p.fixtureKey, league: p.league, home: p.home, away: p.away, startTime: p.startTime, sport: p.sport,
    marketKey: p.marketKey, marketType: p.marketType, period: p.period, line: p.line,
    edgePct: countTax ? p.taxedEdgePct : p.edgePct, totalStakeKes: p.totalStakeKes, guaranteedReturnKes: p.guaranteedReturnKes,
    legs: p.legs.map((l) => ({ outcome: l.outcome, bookId: l.bookId, odds: l.odds, effectiveOdds: l.effectiveOdds, stakeKes: l.stakeKes, ...(l.via ? { via: l.via } : {}) })),
  };
}
