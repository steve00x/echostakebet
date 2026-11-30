// "Popular bets": the selections most backed in the last 24 hours on matches
// still open for betting. When there isn't enough betting yet, the list is
// topped up with today's favourites and labelled as such (never as "popular").
import { all, type DB } from '../db.ts';

const DAY = 86_400_000;

export interface PopularPick {
  outcomeId: number;
  matchId: number;
  home: string;
  away: string;
  competition: string;
  market: string;
  pick: string;
  odds: number;
  startTime: number;
  live: boolean;
  /** Number of bets including this pick in the last 24h; null for a favourite. */
  backers: number | null;
}

const PICK_SELECT = `
  SELECT o.id AS outcome_id, o.odds, o.label, o.code AS outcome_code, mk.name AS market_name, mk.code AS market_code,
         m.id AS match_id, m.home, m.away, m.status AS match_status, m.start_time, c.name AS comp
    FROM outcomes o JOIN markets mk ON mk.id = o.market_id JOIN matches m ON m.id = o.match_id JOIN competitions c ON c.id = m.competition_id`;

function pickLabel(r: { market_code: string; outcome_code: string; label: string; home: string; away: string }) {
  const twoWay = ['1X2', 'WIN', 'DNB'].includes(r.market_code);
  if (twoWay && r.outcome_code === '1') return r.home;
  if (twoWay && r.outcome_code === '2') return r.away;
  if (r.outcome_code === 'X') return 'Draw';
  return r.label;
}

function toPick(r: Record<string, any>, backers: number | null): PopularPick { // eslint-disable-line @typescript-eslint/no-explicit-any
  return {
    outcomeId: r.outcome_id, matchId: r.match_id, home: r.home, away: r.away, competition: r.comp,
    market: r.market_name, pick: pickLabel(r as never), odds: r.odds, startTime: r.start_time,
    live: r.match_status === 'live', backers,
  };
}

export function popularPicks(db: DB, now = Date.now(), limit = 6): PopularPick[] {
  const picks: PopularPick[] = [];
  const seen = new Set<number>();

  const backed = all(
    db,
    `SELECT bs.outcome_id, COUNT(DISTINCT b.id) AS n FROM bet_selections bs JOIN bets b ON b.id = bs.bet_id
      WHERE b.kind = 'sports' AND b.created_at >= ? GROUP BY bs.outcome_id ORDER BY n DESC LIMIT 60`,
    now - DAY,
  );
  if (backed.length) {
    const counts = new Map(backed.map((b) => [b.outcome_id as number, b.n as number]));
    const rows = all(
      db,
      `${PICK_SELECT} WHERE o.id IN (${backed.map(() => '?').join(',')}) AND o.status = 'active' AND m.status IN ('upcoming', 'live') AND m.voided = 0`,
      ...backed.map((b) => b.outcome_id),
    ).sort((a, b) => counts.get(b.outcome_id)! - counts.get(a.outcome_id)!);
    for (const r of rows) {
      if (picks.length >= limit || seen.has(r.match_id)) continue;
      seen.add(r.match_id);
      picks.push(toPick(r, counts.get(r.outcome_id)!));
    }
  }

  if (picks.length < limit) {
    // Favourites: the shorter-priced side of upcoming matches in the next 36 hours.
    const favs = all(
      db,
      `${PICK_SELECT}
        WHERE mk.code IN ('1X2', 'WIN') AND o.code IN ('1', '2') AND o.status = 'active'
          AND m.status = 'upcoming' AND m.voided = 0 AND m.start_time BETWEEN ? AND ?
          AND o.odds BETWEEN 1.2 AND 2.3
        ORDER BY o.odds ASC LIMIT 80`,
      now, now + 36 * 3600_000,
    );
    for (const r of favs) {
      if (picks.length >= limit || seen.has(r.match_id)) continue;
      seen.add(r.match_id);
      picks.push(toPick(r, null));
    }
  }
  return picks;
}
