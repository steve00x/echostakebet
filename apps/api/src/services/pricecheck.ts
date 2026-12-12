// Price check: where EchoStake's own odds could be beaten - the gaps sharp bettors and betting bots look for.
//  1. Better than the sharp price: an EchoStake price above Pinnacle's fair (margin-free) price from the same
//     feed fetch - a bettor taking it has an edge over the house.
//  2. Stale: a real match kicking off soon whose odds haven't been refreshed for hours (the market may have moved).
//  3. Under 100%: any market whose prices add up to less than 100% - backing every outcome is a sure profit
//     against the house (hand-set Kenyan league odds, model markets, anything).
// Read-only: it never changes a price. Traders act on it (suspend the match, fix the odds).
import { all, one, run, type DB, type Row } from '../db.ts';
import type { OddsApiOddsEvent } from '../lib/oddsapi.ts';
import { consensus, type Consensus } from './feed.ts';

export const SHARP_BOOK = 'pinnacle';
export const PRICE_CHECK = {
  staleHours: 6, // a real match's odds older than this...
  staleWindowHours: 24, // ...when it kicks off within this
  minEdge: 0, // flag any price above the sharp fair price
};

/** The sharp book's fair prices for one event (null if it doesn't quote it), saved with the match on each fetch. */
export function sharpOf(ev: OddsApiOddsEvent, threeWay: boolean): Consensus | null {
  const book = ev.bookmakers.filter((b) => b.key === SHARP_BOOK);
  if (!book.length) return null;
  const c = consensus({ ...ev, bookmakers: book }, threeWay);
  return c.h2h || c.totals ? c : null;
}

export function saveSharp(db: DB, matchId: number, sharp: Consensus | null, now: number) {
  run(db, 'UPDATE matches SET sharp = ?, priced_at = ? WHERE id = ?', sharp ? JSON.stringify({ h2h: sharp.h2h, totals: sharp.totals }) : null, now, matchId);
}

/** The sharp fair probability of one of our outcomes, or null when it can't be told. */
export function sharpProb(sharp: Pick<Consensus, 'h2h' | 'totals'>, market: string, code: string, line: number | null): number | null {
  const h = sharp.h2h;
  if ((market === '1X2' || market === 'WIN') && h) return h[code] ?? null;
  if (market === 'DC' && h && h.X != null) {
    const p = { '1X': (h['1'] ?? 0) + h.X, X2: h.X + (h['2'] ?? 0), '12': (h['1'] ?? 0) + (h['2'] ?? 0) }[code];
    return p ?? null;
  }
  if ((market === 'OU' || market === 'TOTAL') && sharp.totals && line != null && Math.abs(sharp.totals.line - line) < 1e-9) {
    return code === 'over' ? sharp.totals.over : code === 'under' ? sharp.totals.under : null;
  }
  return null;
}

const openStakes = (db: DB, outcomeIds: number[]) => {
  if (!outcomeIds.length) return new Map<number, { bets: number; stake: number }>();
  const rows = all(db, `SELECT s.outcome_id, COUNT(*) AS n, SUM(b.stake) AS stake FROM bet_selections s JOIN bets b ON b.id = s.bet_id
    WHERE b.status = 'open' AND s.outcome_id IN (${outcomeIds.map(() => '?').join(',')}) GROUP BY s.outcome_id`, ...outcomeIds);
  return new Map(rows.map((r) => [r.outcome_id as number, { bets: Number(r.n), stake: Number(r.stake) }]));
};

export function priceCheck(db: DB, now = Date.now()) {
  // matches still taking bets
  const open = "m.status IN ('upcoming', 'live') AND m.suspended_until <= ?";
  const label = (r: Row) => `${r.home} vs ${r.away}`;

  // 1. better than the sharp price
  const rows = all(db, `SELECT o.id, o.code, o.label, o.odds, mk.code AS market, mk.name AS market_name, mk.line, m.id AS match_id, m.home, m.away,
      m.start_time, m.status, m.sharp, m.priced_at, c.name AS league
    FROM outcomes o JOIN markets mk ON mk.id = o.market_id JOIN matches m ON m.id = o.match_id JOIN competitions c ON c.id = m.competition_id
    WHERE ${open} AND o.status = 'active' AND m.sharp IS NOT NULL AND mk.code IN ('1X2', 'WIN', 'DC', 'OU', 'TOTAL')`, now);
  const beatable = [];
  for (const r of rows) {
    const p = sharpProb(JSON.parse(r.sharp as string), r.market as string, r.code as string, r.line as number | null);
    if (p == null || !(p > 0)) continue;
    const edge = (r.odds as number) * p - 1; // what a bettor expects per shilling
    if (edge <= PRICE_CHECK.minEdge) continue;
    beatable.push({ outcomeId: r.id as number, matchId: r.match_id as number, match: label(r), league: r.league, startTime: r.start_time, live: r.status === 'live',
      market: r.market_name, outcome: r.label, odds: r.odds as number, fair: Math.round((1 / p) * 100) / 100, edge, pricedAt: r.priced_at as number | null });
  }

  // 2. stale real matches kicking off soon
  const stale = all(db, `SELECT m.id, m.home, m.away, m.start_time, m.priced_at, c.name AS league,
      (SELECT COUNT(*) FROM bet_selections s JOIN bets b ON b.id = s.bet_id WHERE s.match_id = m.id AND b.status = 'open') AS open_bets,
      (SELECT COALESCE(SUM(b.stake), 0) FROM bet_selections s JOIN bets b ON b.id = s.bet_id WHERE s.match_id = m.id AND b.status = 'open') AS open_stake
    FROM matches m JOIN competitions c ON c.id = m.competition_id
    WHERE m.source = 'oddsapi' AND m.status = 'upcoming' AND m.suspended_until <= ? AND m.start_time <= ?
      AND m.priced_at IS NOT NULL AND m.priced_at < ? -- unknown (before the first fetch since this check came in) is not flagged
    ORDER BY m.start_time LIMIT 100`, now, now + PRICE_CHECK.staleWindowHours * 3600_000, now - PRICE_CHECK.staleHours * 3600_000)
    .map((r) => ({ matchId: r.id as number, match: label(r), league: r.league, startTime: r.start_time, pricedAt: r.priced_at as number | null,
      openBets: Number(r.open_bets), openStake: Number(r.open_stake) }));

  // 3. markets adding up to under 100% (every outcome on offer)
  const mk = all(db, `SELECT mk.id, mk.name, m.id AS match_id, m.home, m.away, m.start_time, m.status, m.source, c.name AS league,
      COUNT(o.id) AS n_out, SUM(CASE WHEN o.status = 'active' THEN 1 ELSE 0 END) AS n_active, SUM(1.0 / o.odds) AS book_sum
    FROM markets mk JOIN outcomes o ON o.market_id = mk.id JOIN matches m ON m.id = mk.match_id JOIN competitions c ON c.id = m.competition_id
    WHERE ${open} GROUP BY mk.id HAVING n_out >= 2 AND n_active = n_out AND book_sum < 1 ORDER BY book_sum LIMIT 100`, now);
  const underround = mk.map((r) => ({ marketId: r.id as number, matchId: r.match_id as number, match: label(r), league: r.league, startTime: r.start_time,
    live: r.status === 'live', source: r.source, market: r.name, book: Number(r.book_sum), sureProfit: 1 / Number(r.book_sum) - 1 }));

  // money already on the flagged prices
  const stakes = openStakes(db, beatable.map((b) => b.outcomeId));
  const withMoney = beatable.map((b) => ({ ...b, openBets: stakes.get(b.outcomeId)?.bets ?? 0, openStake: stakes.get(b.outcomeId)?.stake ?? 0 }))
    .sort((a, b) => b.edge - a.edge).slice(0, 100);
  const checked = Number(one(db, `SELECT COUNT(*) AS n FROM matches m WHERE ${open} AND m.sharp IS NOT NULL`, now)!.n);
  return { at: now, checked, sharpBook: SHARP_BOOK, settings: PRICE_CHECK, beatable: withMoney, stale, underround };
}
