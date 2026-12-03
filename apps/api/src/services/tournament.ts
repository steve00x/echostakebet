// Crash weekly tournament. Each week (Monday 00:00 to Monday 00:00, Nairobi
// time) players are ranked by their single best cash-out multiplier on a bet
// of at least the minimum stake; ties go to whoever got there first. When the
// week ends the top places win free bets, awarded once.
import { all, one, run, tx, type DB, type Row } from '../db.ts';
import { getSettings } from './settings.ts';
import { awardFreeBet } from './bonuses.ts';
import { avatarOf } from '../../../../packages/shared/avatars.ts';
import { displayName } from './usernames.ts';

const DAY = 86_400_000;
const WEEK = 7 * DAY;
const EAT = 3 * 3600_000;

/** Monday 00:00 Nairobi time for the week containing `now`, as a UTC timestamp. */
export function weekStart(now: number): number {
  const localDays = Math.floor((now + EAT) / DAY);
  const mondayBased = (localDays + 3) % 7; // 1970-01-01 was a Thursday
  return (localDays - mondayBased) * DAY - EAT;
}

function ranking(db: DB, from: number, to: number, minStake: number, limit: number): Row[] {
  return all(
    db,
    `SELECT user_id, cashout_at, stake, created_at, phone, username, avatar FROM (
       SELECT cb.user_id, cb.cashout_at, cb.stake, cb.created_at, u.phone, u.username, u.avatar,
              ROW_NUMBER() OVER (PARTITION BY cb.user_id ORDER BY cb.cashout_at DESC, cb.created_at ASC, cb.id ASC) AS rn
         FROM crash_bets cb JOIN users u ON u.id = cb.user_id
        WHERE cb.status = 'cashed_out' AND cb.cashout_at > 1 AND cb.stake >= ? AND cb.created_at >= ? AND cb.created_at < ?
     ) WHERE rn = 1 ORDER BY cashout_at DESC, created_at ASC, user_id ASC LIMIT ?`,
    minStake, from, to, limit,
  );
}

export function tournament(db: DB, userId: number | null, now = Date.now()) {
  const s = getSettings(db);
  const start = weekStart(now);
  const minStake = s.crashTournamentMinStakeKes * 100;
  const prizes = s.crashTournamentPrizesKes.map((k) => k * 100);
  const rows = ranking(db, start, start + WEEK, minStake, Math.max(20, prizes.length));
  const leaderboard = rows.map((r, i) => ({
    rank: i + 1, player: displayName(r), avatar: avatarOf(r.user_id, r.avatar), best: r.cashout_at as number, at: r.created_at as number,
    prize: prizes[i] ?? 0, me: r.user_id === userId,
  }));
  let me: { rank: number | null; best: number | null } | null = null;
  if (userId) {
    const mine = leaderboard.find((l) => l.me);
    if (mine) me = { rank: mine.rank, best: mine.best };
    else {
      // Outside the top places: rank them against everyone who has played this week.
      const everyone = ranking(db, start, start + WEEK, minStake, 1_000_000);
      const idx = everyone.findIndex((r) => r.user_id === userId);
      me = idx >= 0 ? { rank: idx + 1, best: everyone[idx]!.cashout_at as number } : { rank: null, best: null };
    }
  }
  const prev = start - WEEK;
  const lastWeek = ranking(db, prev, start, minStake, prizes.length).map((r, i) => ({
    rank: i + 1, player: displayName(r), avatar: avatarOf(r.user_id, r.avatar), best: r.cashout_at as number, prize: prizes[i] ?? 0,
  }));
  return {
    enabled: s.crashTournamentEnabled,
    weekStart: start,
    endsAt: start + WEEK,
    minStake,
    prizes,
    leaderboard,
    me,
    lastWeek,
    serverNow: now,
  };
}

/** Pays last week's prizes once. Safe to call often. */
export function awardTournamentIfDue(db: DB, now = Date.now()): number {
  const s = getSettings(db);
  if (!s.crashTournamentEnabled) return 0;
  const prev = weekStart(now) - WEEK;
  const key = `crash.tournament.paid.${prev}`;
  if (one(db, 'SELECT 1 FROM settings WHERE key = ?', key)) return 0;
  const prizes = s.crashTournamentPrizesKes.map((k) => k * 100);
  const winners = ranking(db, prev, prev + WEEK, s.crashTournamentMinStakeKes * 100, prizes.length);
  let paid = 0;
  tx(db, () => {
    winners.forEach((w, i) => {
      const prize = prizes[i] ?? 0;
      if (prize <= 0) return;
      const place = i + 1;
      const ord = place === 1 ? '1st' : place === 2 ? '2nd' : place === 3 ? '3rd' : `${place}th`;
      if (awardFreeBet(db, w.user_id, prize, `Crash weekly tournament: ${ord} place with ${Number(w.cashout_at).toFixed(2)}x`, `crashtour:${prev}:${place}`, now)) paid++;
    });
    run(db, 'INSERT INTO settings (key, value) VALUES (?, ?)', key, JSON.stringify({ at: now, winners: paid }));
  });
  return paid;
}
