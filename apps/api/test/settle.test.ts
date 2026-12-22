// Settling bot bets by themselves from final scores.
import { describe, expect, it } from 'vitest';
import { all, one, run } from '../src/db.ts';
import { readFileSync } from 'node:fs';
import { fetchSportyScores, grade, settlePass, sportyScores, toaScores } from '../src/services/multibook/settle.ts';

const SPORTY = JSON.parse(readFileSync(new URL('./fixtures/sportybet-results.json', import.meta.url), 'utf8'));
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
    const cfg = { theOddsApiKey: 'k', sports: ['soccer_spain_la_liga', 'soccer_epl', 'soccer_italy_serie_a'], creditsPerDay: 40, sportybet: false, fetchImpl };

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

describe('SportyBet results', () => {
  it('reads full time from the halves (not extra time or penalties) and skips cancelled matches', () => {
    const list = sportyScores(SPORTY);
    const by = (h: string) => list.find((x) => x.home === h);
    expect(list).toHaveLength(7);
    expect(by('Leopards SC')).toMatchObject({ away: 'Mathare United FC', homeGoals: 1, awayGoals: 0, source: 'sportybet' });
    expect(by('Gucha Stars FC')).toMatchObject({ homeGoals: 1, awayGoals: 1 });
    // Lyon: 2:2 after 90 minutes; the 6:3 includes the shoot-out.
    expect(by('Lyon')).toMatchObject({ homeGoals: 2, awayGoals: 2, final: '6-3 (penalties 4-1)' });
    expect(by('Leopards SC')!.final).toBeUndefined();
    // Extra time, and extra time then penalties (period lists as SportyBet sends them).
    const one = (gameScore: string[], setScore: string) => sportyScores({ data: { tournaments: [{ events: [{ estimateStartTime: 1, status: 4, matchStatus: 'Ended', homeTeamName: 'A', awayTeamName: 'B', setScore, gameScore }] }] } })[0];
    expect(one(['0:1', '0:1', '0:0', '1:0'], '1:2')).toMatchObject({ homeGoals: 0, awayGoals: 2, final: '1-2 after extra time' });
    expect(one(['1:0', '0:1', '0:0', '0:0', '4:3'], '5:4')).toMatchObject({ homeGoals: 1, awayGoals: 1, final: '5-4 (after extra time 1-1, penalties 4-3)' });
  });

  it('settles Kenyan league bets from SportyBet before spending Odds API credits', async () => {
    const t = await makeApp();
    const u = await registerUser(t, '0788000002');
    const ev = (h: string) => SPORTY.data.tournaments[0].events.find((e: { homeTeamName: string }) => e.homeTeamName === h);
    const now = ev('Leopards SC').estimateStartTime + 4 * 3600e3;
    const bet = (match: string, kick: number, market: string, pick: string) => Number(run(t.db,
      `INSERT INTO mb_journal (user_id, source, book_id, match, kickoff, market, pick, odds, stake, placed_at) VALUES (?, 'bot', 'betika', ?, ?, ?, ?, 2, 100, ?)`,
      u.userId, match, kick, market, pick, kick).id);
    const leopards = bet('AFC Leopards v Mathare United', ev('Leopards SC').estimateStartTime, '1x2|fulltime|0', '1');
    const talanta = bet('FC Talanta v BB FC', ev('FC Talanta').estimateStartTime, 'btts|fulltime|0', 'yes');
    const lyon = bet('Lyon v Nancy', ev('Lyon').estimateStartTime, '1x2|fulltime|0', 'x');
    const urls: string[] = [];
    const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      urls.push(url);
      expect((init?.headers as Record<string, string>)['user-agent']).toMatch(/^EchoStakeOddsReader/);
      const football = url.includes('sr%3Asport%3A1') && url.includes('pageNum=1');
      return new Response(JSON.stringify(football ? SPORTY : { data: { totalNum: 0, tournaments: [] } }), { status: 200 });
    }) as typeof fetch;
    const sleeps: number[] = [];
    const cfg = { theOddsApiKey: 'k', sports: ['soccer_epl'], creditsPerDay: 40, fetchImpl, sleep: async (ms: number) => { sleeps.push(ms); } };
    expect(await settlePass(t.db, cfg, now)).toBe(3);
    expect(urls.every((x) => x.startsWith('https://www.sportybet.com/api/ke/factsCenter/eventResultList?'))).toBe(true);
    expect(sleeps.every((ms) => ms === 3000)).toBe(true);
    const rows = new Map(all(t.db, 'SELECT id, result, score, final_score FROM mb_journal').map((r) => [Number(r.id), r]));
    // A draw after 90 minutes wins the draw bet, whatever the shoot-out did; both scores are kept.
    expect(rows.get(lyon)).toMatchObject({ result: 'won', score: '2-2', final_score: '6-3 (penalties 4-1)' });
    expect(rows.get(leopards)).toMatchObject({ result: 'won', score: '1-0', final_score: null });
    expect(rows.get(talanta)).toMatchObject({ result: 'won', score: '1-2' });
    // Not asked again within the hour.
    const n = urls.length;
    bet('Shabana v Tusker', now - 3 * 3600e3, '1x2|fulltime|0', '1');
    await settlePass(t.db, { ...cfg, theOddsApiKey: null }, now + 30 * 60e3);
    expect(urls).toHaveLength(n);
  });

  it("uses the site's own Kenyan league results once the admins confirmed them", async () => {
    const t = await makeApp();
    const u = await registerUser(t, '0788000003');
    const kick = Date.parse('2026-12-20T13:00:00Z');
    const ids = one(t.db, 'SELECT sport_id, competition_id FROM matches LIMIT 1')!;
    run(t.db, "INSERT INTO matches (sport_id, competition_id, home, away, start_time, status, home_score, away_score, source) VALUES (?, ?, 'Shabana', 'Tusker', ?, 'finished', 0, 2, 'local')", ids.sport_id, ids.competition_id, kick);
    run(t.db, "INSERT INTO matches (sport_id, competition_id, home, away, start_time, status, home_score, away_score, source) VALUES (?, ?, 'Gor Mahia', 'KCB', ?, 'upcoming', 0, 0, 'local')", ids.sport_id, ids.competition_id, kick);
    for (const m of ['Shabana FC v Tusker FC', 'Gor Mahia v KCB']) {
      run(t.db, `INSERT INTO mb_journal (user_id, source, book_id, match, kickoff, market, pick, odds, stake, placed_at) VALUES (?, 'bot', 'betika', ?, ?, '1x2|fulltime|0', '2', 2.5, 100, ?)`, u.userId, m, kick, kick);
    }
    expect(await settlePass(t.db, { theOddsApiKey: null, sports: [], creditsPerDay: 0, sportybet: false }, kick + 4 * 3600e3)).toBe(1);
    expect(all(t.db, 'SELECT match, result FROM mb_journal ORDER BY id').map((r) => `${r.match}: ${r.result}`)).toEqual(['Shabana FC v Tusker FC: won', 'Gor Mahia v KCB: null']);
  });
});
