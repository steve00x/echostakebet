// Settling bot bets by themselves from final scores.
import { describe, expect, it } from 'vitest';
import { all, one, run } from '../src/db.ts';
import { grade, settlePass, toaScores } from '../src/services/multibook/settle.ts';
import { makeApp, registerUser } from './helpers.ts';

describe('grading from the final score', () => {
  it('grades full-time markets, quarter lines included', () => {
    const g = (mk: string, o: string, h: number, a: number) => grade(mk, o, h, a);
    expect([g('1x2|fulltime|0', '1', 2, 1), g('1x2|fulltime|0', 'x', 2, 1), g('1x2|fulltime|0', 'x', 1, 1), g('1x2|fulltime|0', '2', 0, 3)]).toEqual(['won', 'lost', 'won', 'won']);
    expect([g('dnb|fulltime|0', '1', 1, 1), g('ml|fulltime|0', '2', 98, 104)]).toEqual(['void', 'won']);
    // Totals: whole lines push, quarter lines are two half bets.
    expect([g('totals|fulltime|2.5', 'over', 2, 1), g('totals|fulltime|2', 'over', 1, 1), g('totals|fulltime|2.25', 'over', 1, 1), g('totals|fulltime|2.75', 'over', 2, 1), g('totals|fulltime|2.5', 'under', 2, 1)])
      .toEqual(['won', 'void', 'half_lost', 'half_won', 'lost']);
    // Asian handicap: the line is the home side's.
    expect([g('ah|fulltime|-0.5', 'home', 1, 0), g('ah|fulltime|-1', 'home', 1, 0), g('ah|fulltime|-0.75', 'home', 1, 0), g('ah|fulltime|-0.25', 'away', 0, 0), g('ah|fulltime|-1.5', 'away', 1, 0)])
      .toEqual(['won', 'void', 'half_won', 'half_won', 'won']);
    expect([g('btts|fulltime|0', 'yes', 1, 1), g('btts|fulltime|0', 'no', 2, 0)]).toEqual(['won', 'won']);
    // Not graded automatically: half-time markets and unknown ones.
    expect([g('1x2|firsthalf|0', '1', 1, 0), g('corners|fulltime|9.5', 'over', 1, 0)]).toEqual([null, null]);
  });

  it('reads The Odds API scores (real format), skipping unfinished matches', () => {
    expect(toaScores([
      { commence_time: '2026-12-19T15:00:00Z', home_team: 'Leeds United', away_team: 'Fulham', completed: true, scores: [{ name: 'Leeds United', score: '3' }, { name: 'Fulham', score: '0' }] },
      { commence_time: '2026-12-22T20:00:00Z', home_team: 'Arsenal', away_team: 'Chelsea', completed: false, scores: null },
    ])).toEqual([{ home: 'Leeds United', away: 'Fulham', startTime: '2026-12-19T15:00:00Z', homeGoals: 3, awayGoals: 0, source: 'the-odds-api' }]);
  });
});

describe('settling pass', () => {
  it('settles bot bets from the site and The Odds API, within its credit limit, and tells the user', async () => {
    const t = await makeApp();
    const u = await registerUser(t, '0788000001');
    const now = Date.parse('2026-12-20T12:00:00Z');
    const kick = Date.parse('2026-12-19T15:00:00Z');
    const bet = (match: string, market: string, pick: string, odds: number, stake: number, k = kick) =>
      Number(run(t.db, `INSERT INTO mb_journal (user_id, source, book_id, match, kickoff, market, pick, odds, stake, placed_at) VALUES (?, 'bot', 'betika', ?, ?, ?, ?, ?, ?, ?)`,
        u.userId, match, k, market, pick, odds, stake, k - 3600e3).id);
    const leeds = bet('Leeds v Fulham', '1x2|fulltime|0', '1', 2.1, 100);
    const over = bet('Leeds Utd v Fulham FC', 'totals|fulltime|2.5', 'over', 1.9, 200);
    const local = bet('Gor Mahia v AFC Leopards', '1x2|fulltime|0', 'x', 3.2, 100);
    const halftime = bet('Leeds v Fulham', '1x2|firsthalf|0', '1', 3, 50);
    const marked = bet('Leeds v Fulham', '1x2|fulltime|0', '2', 4, 50);
    run(t.db, "UPDATE mb_journal SET result = 'won', returned = 200, settled_by = 'user' WHERE id = ?", marked);
    const tooSoon = bet('Spurs v Wolves', '1x2|fulltime|0', '1', 1.8, 100, now - 3600e3);
    // The site's own real match (has an outside id), and a simulated one with the same teams (ignored).
    const ids = one(t.db, 'SELECT sport_id, competition_id FROM matches LIMIT 1')!;
    run(t.db, "INSERT INTO matches (sport_id, competition_id, home, away, start_time, status, home_score, away_score, external_id) VALUES (?, ?, 'Gor Mahia', 'AFC Leopards', ?, 'finished', 1, 1, 'ext1')", ids.sport_id, ids.competition_id, kick);
    run(t.db, "INSERT INTO matches (sport_id, competition_id, home, away, start_time, status, home_score, away_score) VALUES (?, ?, 'Gor Mahia', 'AFC Leopards', ?, 'finished', 2, 0)", ids.sport_id, ids.competition_id, kick + 60e3);

    const calls: string[] = [];
    const fetchImpl = (async (input: string | URL) => {
      const u2 = new URL(String(input));
      calls.push(u2.pathname);
      const body = u2.pathname.includes('soccer_epl')
        ? [{ commence_time: '2026-12-19T15:00:00Z', home_team: 'Leeds United', away_team: 'Fulham', completed: true, scores: [{ name: 'Leeds United', score: '3' }, { name: 'Fulham', score: '0' }] }]
        : [];
      return new Response(JSON.stringify(body), { status: 200 });
    }) as typeof fetch;
    const cfg = { theOddsApiKey: 'k', sports: ['soccer_spain_la_liga', 'soccer_epl', 'soccer_italy_serie_a'], creditsPerDay: 40, fetchImpl };

    expect(await settlePass(t.db, cfg, now)).toBe(3);
    // Stops asking once nothing is waiting: La Liga, then the Premier League, not Serie A.
    expect(calls).toEqual(['/v4/sports/soccer_spain_la_liga/scores', '/v4/sports/soccer_epl/scores']);
    const rows = new Map(all(t.db, 'SELECT id, result, returned, settled_by, score FROM mb_journal').map((r) => [Number(r.id), r]));
    expect(rows.get(leeds)).toMatchObject({ result: 'won', returned: 210, settled_by: 'auto', score: '3-0' });
    expect(rows.get(over)).toMatchObject({ result: 'won', returned: 380 });
    expect(rows.get(local)).toMatchObject({ result: 'won', returned: 320, score: '1-1' });
    expect(rows.get(halftime)!.result).toBeNull();
    expect(rows.get(marked)).toMatchObject({ result: 'won', settled_by: 'user' });
    expect(rows.get(tooSoon)!.result).toBeNull();
    const note = one(t.db, "SELECT title, body FROM notifications WHERE user_id = ? AND title LIKE '%settled%'", u.userId)!;
    expect(note.title).toBe('3 Bet Bot bets settled');
    expect(note.body).toMatch(/^\+KES 510 /);

    // Nothing more to fetch for the half-time bet (not graded) and Spurs (too soon): no new calls.
    expect(await settlePass(t.db, cfg, now + 60e3)).toBe(0);
    expect(calls).toHaveLength(2);
    // A low credit limit stops asking.
    run(t.db, 'DELETE FROM mb_journal');
    bet('Real Madrid v Getafe', '1x2|fulltime|0', '1', 1.5, 100);
    expect(await settlePass(t.db, { ...cfg, creditsPerDay: 4 }, now + 3 * 3600e3)).toBe(0);
    expect(calls.length).toBeLessThanOrEqual(4);
  });
});
