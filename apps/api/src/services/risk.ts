// Risk: how much we stand to pay out on each outcome if it wins, big bets to
// look at, and a hard limit per outcome that refuses bets beyond it.
import { all, one, run, placeholders, type DB } from '../db.ts';
import { conflict } from '../lib/errors.ts';
import { getSettings } from './settings.ts';
import { localPhone } from '../../../../packages/shared/phone.ts';
import { formatKES } from '../../../../packages/shared/money.ts';

/**
 * Liability on an outcome = what open bets containing it would pay if every leg
 * of those bets won (the worst case for that outcome), Stakes are
 * already ours. Accumulators count fully on each of their outcomes.
 */
export function outcomeLiability(db: DB, outcomeIds: number[]): Map<number, number> {
  const out = new Map<number, number>();
  if (!outcomeIds.length) return out;
  for (const r of all(
    db,
    `SELECT s.outcome_id, COALESCE(SUM(b.potential_win), 0) AS l
       FROM bet_selections s JOIN bets b ON b.id = s.bet_id
      WHERE s.outcome_id IN (${placeholders(outcomeIds.length)}) AND b.status = 'open' AND s.status = 'open'
      GROUP BY s.outcome_id`,
    ...outcomeIds,
  )) out.set(r.outcome_id as number, Number(r.l));
  return out;
}

/** Called inside placeBet: refuses a bet that would push any outcome past the limit. */
export function assertExposure(db: DB, outcomeIds: number[], potentialWin: number) {
  const { maxOutcomeLiabilityKes } = getSettings(db);
  if (maxOutcomeLiabilityKes <= 0) return;
  const limit = maxOutcomeLiabilityKes * 100;
  const now = outcomeLiability(db, outcomeIds);
  for (const id of outcomeIds) {
    if ((now.get(id) ?? 0) + potentialWin > limit) {
      const left = Math.max(0, limit - (now.get(id) ?? 0));
      throw conflict(
        'EXPOSURE_LIMIT',
        left > 0
          ? `This selection is close to its betting limit. The most you can win on it right now is ${formatKES(left)}: lower your stake.`
          : 'This selection has reached its betting limit. Please choose another.',
        { outcomeId: id, maxWin: left },
      );
    }
  }
}

/** The outcomes with the most at stake, for the Risk page. */
export function topLiabilities(db: DB, limit = 30) {
  const s = getSettings(db);
  const cap = s.maxOutcomeLiabilityKes * 100;
  return all(
    db,
    `SELECT s.outcome_id, o.label, o.odds, o.status AS o_status, mk.name AS market, m.id AS match_id, m.home, m.away, m.status AS m_status, m.start_time,
            COUNT(DISTINCT b.id) AS bets, COALESCE(SUM(b.stake), 0) AS staked, COALESCE(SUM(b.potential_win), 0) AS liability
       FROM bet_selections s JOIN bets b ON b.id = s.bet_id
       JOIN outcomes o ON o.id = s.outcome_id JOIN markets mk ON mk.id = o.market_id JOIN matches m ON m.id = s.match_id
      WHERE b.status = 'open' AND s.status = 'open'
      GROUP BY s.outcome_id ORDER BY liability DESC LIMIT ?`,
    limit,
  ).map((r) => ({
    outcomeId: r.outcome_id as number, outcome: r.label as string, odds: r.odds as number, suspended: r.o_status !== 'active', market: r.market as string,
    matchId: r.match_id as number, match: `${r.home} v ${r.away}`, live: r.m_status === 'live', startTime: r.start_time as number,
    bets: Number(r.bets), staked: Number(r.staked), liability: Number(r.liability), share: cap > 0 ? Number(r.liability) / cap : null,
  }));
}

/** Liability summed per match (the worst single outcome counts), for a quick overview. */
export function matchLiabilities(db: DB, limit = 15) {
  const per = new Map<number, { match: string; worst: number; open: number }>();
  for (const o of topLiabilities(db, 200)) {
    const m = per.get(o.matchId) ?? { match: o.match, worst: 0, open: 0 };
    m.worst = Math.max(m.worst, o.liability);
    m.open += o.bets;
    per.set(o.matchId, m);
  }
  return [...per.entries()].map(([matchId, m]) => ({ matchId, ...m })).sort((a, b) => b.worst - a.worst).slice(0, limit);
}

/** Bets with a stake at or above the alert level in the last few days. */
export function bigBets(db: DB, now = Date.now()) {
  const { bigBetKes } = getSettings(db);
  const rows = all(
    db,
    `SELECT b.*, u.phone, s.phone AS seen_phone FROM bets b JOIN users u ON u.id = b.user_id LEFT JOIN users s ON s.id = b.risk_seen_by
      WHERE b.stake >= ? AND b.created_at >= ? ORDER BY b.id DESC LIMIT 50`,
    bigBetKes * 100, now - 3 * 86_400_000,
  );
  return {
    threshold: bigBetKes * 100,
    unseen: rows.filter((r) => !r.risk_seen_by).length,
    bets: rows.map((b) => ({
      id: b.id as number, userId: b.user_id as number, phone: localPhone(b.phone), stake: b.stake as number, totalOdds: b.total_odds as number,
      potentialWin: b.potential_win as number, status: b.status as string, createdAt: b.created_at as number,
      seenBy: b.seen_phone ? localPhone(b.seen_phone) : null,
      legs: all(db, 'SELECT o.label, m.home, m.away FROM bet_selections s JOIN outcomes o ON o.id = s.outcome_id JOIN matches m ON m.id = s.match_id WHERE s.bet_id = ?', b.id).map(
        (l) => `${l.home} v ${l.away}: ${l.label}`,
      ),
    })),
  };
}

export function markBigBetSeen(db: DB, adminId: number, betId: number) {
  run(db, 'UPDATE bets SET risk_seen_by = ? WHERE id = ? AND risk_seen_by IS NULL', adminId, betId);
}

export function riskSummary(db: DB, now = Date.now()) {
  const s = getSettings(db);
  const open = one(db, "SELECT COUNT(*) AS n, COALESCE(SUM(stake), 0) AS staked, COALESCE(SUM(potential_win), 0) AS l FROM bets WHERE status = 'open'")!;
  return {
    openBets: Number(open.n),
    openStakes: Number(open.staked),
    /** Worst case if every open bet won. */
    totalLiability: Number(open.l),
    limitPerOutcome: s.maxOutcomeLiabilityKes * 100,
    bigBetThreshold: s.bigBetKes * 100,
    outcomes: topLiabilities(db),
    matches: matchLiabilities(db),
    big: bigBets(db, now),
  };
}
