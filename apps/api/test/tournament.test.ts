import { describe, expect, it } from 'vitest';
import { all, run } from '../src/db.ts';
import { awardTournamentIfDue, tournament, weekStart } from '../src/services/tournament.ts';
import { makeApp, registerUser } from './helpers.ts';

const DAY = 86_400_000;

function cashout(db: Parameters<typeof run>[0], userId: number, stakeKes: number, at: number, mult: number, status = 'cashed_out') {
  const { id: roundId } = run(db, 'INSERT INTO crash_rounds (server_seed, seed_hash, crash_point, betting_ends_at, started_at, crashed_at) VALUES (?, ?, 100, ?, ?, ?)', `s${Math.random()}`, 'h', at, at, at + 1000);
  run(db, 'INSERT INTO crash_bets (round_id, user_id, stake, cashout_at, payout, status, created_at, slot) VALUES (?, ?, ?, ?, 0, ?, ?, 0)', roundId, userId, stakeKes * 100, mult, status, at);
}

describe('crash weekly tournament', () => {
  it('weeks start on Monday 00:00 Nairobi time', () => {
    // Wed 2 Dec 2026 15:00 EAT -> Mon 30 Nov 2026 00:00 EAT = 29 Nov 21:00 UTC
    expect(new Date(weekStart(Date.UTC(2026, 11, 2, 12))).toISOString()).toBe('2026-11-29T21:00:00.000Z');
    // Sunday 23:59 EAT still belongs to that week; Monday 00:00 EAT starts the next.
    expect(weekStart(Date.UTC(2026, 11, 6, 20, 59))).toBe(Date.UTC(2026, 10, 29, 21));
    expect(weekStart(Date.UTC(2026, 11, 6, 21))).toBe(Date.UTC(2026, 11, 6, 21));
  });

  it('ranks by best multiplier on qualifying stakes and pays last week once', async () => {
    const t = await makeApp();
    const a = await registerUser(t, '0711000001');
    const b = await registerUser(t, '0711000002');
    const c = await registerUser(t, '0711000003');
    const now = Date.UTC(2026, 11, 2, 12);
    const ws = weekStart(now);
    cashout(t.db, a.userId, 50, ws + DAY, 5.2);
    cashout(t.db, a.userId, 50, ws + 2 * DAY, 3.1);
    cashout(t.db, b.userId, 20, ws + 1000, 8.4);
    cashout(t.db, c.userId, 10, ws + 1000, 50); // below the KES 20 minimum: doesn't count
    cashout(t.db, c.userId, 20, ws - 1000, 90); // last week
    cashout(t.db, c.userId, 20, ws + 5000, 1, 'cashed_out'); // refunded round (1x) doesn't count

    const tour = tournament(t.db, a.userId, now);
    expect(tour.leaderboard.map((l) => [l.rank, l.best])).toEqual([[1, 8.4], [2, 5.2]]);
    expect(tour.leaderboard[0]!.prize).toBe(100_000);
    expect(tour.me).toEqual({ rank: 2, best: 5.2 });
    expect(tour.lastWeek[0]).toMatchObject({ rank: 1, best: 90 });

    // Next Monday: this week's prizes are paid, once.
    const nextWeek = ws + 7 * DAY + 60_000;
    expect(awardTournamentIfDue(t.db, nextWeek)).toBe(2);
    expect(awardTournamentIfDue(t.db, nextWeek + 60_000)).toBe(0);
    const fbs = all(t.db, 'SELECT user_id, amount FROM free_bets ORDER BY amount DESC');
    expect(fbs).toEqual([{ user_id: b.userId, amount: 100_000 }, { user_id: a.userId, amount: 50_000 }]);
  });
});
