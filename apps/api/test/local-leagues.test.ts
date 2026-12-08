import { describe, expect, it } from 'vitest';
import { all, one, run } from '../src/db.ts';
import { consensusFor, ensureLocalLeague, expectedGoals, kenyaTime, localLeaguesTick, RESULT_AFTER_MS } from '../src/services/local-leagues.ts';
import { KENYA_PREMIER } from '../src/services/local-leagues-data.ts';
import { fund, makeApp, registerUser, seededRng } from './helpers.ts';
import { ensureFixtures } from '../src/services/engine.ts';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const DAY = 86_400_000;

async function setup() {
  const t = await makeApp();
  const now = Date.now();
  // This season's data, but with fixture dates moved to the coming days so the test never goes stale.
  const day = (n: number) => new Date(now + n * DAY + 3 * 3600_000).toISOString().slice(0, 10);
  const comp = ensureLocalLeague(t.db, { ...KENYA_PREMIER, fixtures: [[day(2), 'Gor Mahia', 'AFC Leopards'], [day(3), 'Mara Sugar', 'KCB']] }, now)!;
  const a1 = await registerUser(t, '0700000101');
  const a2 = await registerUser(t, '0700000102');
  for (const a of [a1, a2]) run(t.db, "UPDATE users SET role = 'admin' WHERE id = ?", a.userId);
  const player = await registerUser(t, '0711000101');
  fund(t.db, player.userId, 1000);
  const req = (token: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) =>
    t.app.inject({ method, url: `/api/v1${url}`, headers: auth(token), ...(payload ? { payload } : {}) });
  return { t, comp, a1, a2, player, req, day };
}

describe('admin-run real leagues', () => {
  it('prices from ratings: stronger and home sides are favourites; level teams score about 2 a game', () => {
    const level = expectedGoals(60, 60);
    expect(level.lh + level.la).toBeGreaterThan(1.9);
    expect(level.lh + level.la).toBeLessThan(2.2);
    expect(level.lh).toBeGreaterThan(level.la);
    const c = consensusFor(78, 46);
    expect(c.h2h!['1']!).toBeGreaterThan(0.55);
    expect(c.h2h!['1']! + c.h2h!.X! + c.h2h!['2']!).toBeCloseTo(1, 6);
    expect(consensusFor(46, 78).h2h!['2']!).toBeGreaterThan(consensusFor(46, 78).h2h!['1']!);
    // Kenya time to a timestamp: 15:00 EAT is 12:00 UTC.
    expect(new Date(kenyaTime('2026-12-12', '15:00')).toISOString()).toBe('2026-12-12T12:00:00.000Z');
  });

  it('loads the league once: clubs, ratings and fixtures waiting for a kick-off time (players see nothing yet)', async () => {
    const { t, comp, a1, req } = await setup();
    expect(ensureLocalLeague(t.db, KENYA_PREMIER)).toBe(comp); // second run changes nothing
    const o = (await req(a1.token, 'GET', '/admin/local-leagues')).json();
    const kpl = o.leagues[0];
    expect(kpl.name).toBe('Kenya Premier League');
    expect(kpl.teams).toHaveLength(18);
    expect(kpl.teams[0].rating).toBe(78);
    expect(kpl.drafts).toHaveLength(2);
    expect(kpl.matches).toHaveLength(0);
    // Real clubs get no made-up players.
    expect(Number(one(t.db, "SELECT COUNT(*) AS n FROM players p JOIN teams tm ON tm.id = p.team_id WHERE tm.name = 'Gor Mahia'")!.n)).toBe(0);
    expect(Number(one(t.db, "SELECT COUNT(*) AS n FROM matches WHERE source = 'local'")!.n)).toBe(0);
  });

  it('a kick-off time opens betting; betting closes at kick-off; two admins settle it', async () => {
    const { t, a1, a2, player, req, day } = await setup();
    const kpl = (await req(a1.token, 'GET', '/admin/local-leagues')).json().leagues[0];
    const draft = kpl.drafts[0];
    const pub = await req(a1.token, 'POST', `/admin/local-leagues/fixtures/${draft.id}/publish`, { time: '15:00' });
    expect(pub.statusCode).toBe(200);
    const matchId = pub.json().matchId as number;
    expect(pub.json().startTime).toBe(kenyaTime(day(2), '15:00'));
    // Priced: 1X2 plus the deep markets, and players see it as a real match without a live score.
    const markets = all(t.db, 'SELECT code FROM markets WHERE match_id = ?', matchId).map((m) => m.code);
    expect(markets).toEqual(expect.arrayContaining(['1X2', 'DC', 'OU', 'BTTS', 'CS']));
    const m = (await req(player.token, 'GET', `/matches/${matchId}`)).json().match;
    expect(m).toMatchObject({ home: 'Gor Mahia', away: 'AFC Leopards', real: true, noLiveScore: true });
    // A rating change re-prices it.
    const home1 = () => one(t.db, "SELECT o.odds FROM outcomes o JOIN markets mk ON mk.id = o.market_id WHERE o.match_id = ? AND mk.code = '1X2' AND o.code = '1'", matchId)!.odds as number;
    const before = home1();
    await req(a1.token, 'PUT', `/admin/local-leagues/${kpl.id}/ratings`, { team: 'AFC Leopards', rating: 90 });
    expect(home1()).toBeGreaterThan(before);
    // The player bets on the home win.
    const o = one(t.db, "SELECT o.id, o.odds FROM outcomes o JOIN markets mk ON mk.id = o.market_id WHERE o.match_id = ? AND mk.code = '1X2' AND o.code = '1'", matchId)!;
    const bet = await req(player.token, 'POST', '/bets', { selections: [{ outcomeId: o.id, odds: o.odds }], stake: 100, idempotencyKey: 'kpl-bet-0001' });
    expect(bet.statusCode).toBe(201);
    // Kick-off: betting closes and the match is in play.
    const start = pub.json().startTime as number;
    localLeaguesTick(t.db, start + 1000);
    expect(one(t.db, 'SELECT status FROM matches WHERE id = ?', matchId)!.status).toBe('live');
    const late = await req(player.token, 'POST', '/bets', { selections: [{ outcomeId: o.id, odds: o.odds }], stake: 100, idempotencyKey: 'kpl-bet-0002' });
    expect(late.statusCode).toBe(409);
    // Results: not before the match can be over (real clock here, so move the kick-off back).
    expect((await req(a1.token, 'POST', `/admin/local-leagues/matches/${matchId}/result`, { home: 2, away: 1 })).json().error.code).toBe('TOO_EARLY');
    run(t.db, 'UPDATE matches SET start_time = ? WHERE id = ?', Date.now() - RESULT_AFTER_MS - 1000, matchId);
    expect((await req(a1.token, 'POST', `/admin/local-leagues/matches/${matchId}/result`, { home: 2, away: 1 })).json().state).toBe('waiting');
    // The same admin can't confirm their own entry; a different score is refused.
    expect((await req(a1.token, 'POST', `/admin/local-leagues/matches/${matchId}/result`, { home: 2, away: 1 })).json().error.code).toBe('SAME_ADMIN');
    expect((await req(a2.token, 'POST', `/admin/local-leagues/matches/${matchId}/result`, { home: 1, away: 1 })).json().error.code).toBe('MISMATCH');
    expect((await req(a2.token, 'POST', `/admin/local-leagues/matches/${matchId}/result`, { home: 2, away: 1 })).json().state).toBe('settled');
    expect(one(t.db, 'SELECT status FROM bets WHERE id = ?', bet.json().bet.id)!.status).toBe('won');
    expect(one(t.db, 'SELECT status, home_score, away_score FROM matches WHERE id = ?', matchId)).toMatchObject({ status: 'finished', home_score: 2, away_score: 1 });
  });

  it('a solo admin confirms by entering the score twice; a wrong entry can be cleared', async () => {
    const { t, a1, a2, req } = await setup();
    run(t.db, "UPDATE users SET role = 'user' WHERE id = ?", a2.userId);
    const kpl = (await req(a1.token, 'GET', '/admin/local-leagues')).json().leagues[0];
    expect((await req(a1.token, 'GET', '/admin/local-leagues')).json().solo).toBe(true);
    const matchId = (await req(a1.token, 'POST', `/admin/local-leagues/fixtures/${kpl.drafts[1].id}/publish`, { time: '16:00' })).json().matchId;
    run(t.db, 'UPDATE matches SET start_time = ? WHERE id = ?', Date.now() - RESULT_AFTER_MS - 1000, matchId);
    await req(a1.token, 'POST', `/admin/local-leagues/matches/${matchId}/result`, { home: 0, away: 3 });
    expect((await req(a1.token, 'DELETE', `/admin/local-leagues/matches/${matchId}/result`)).statusCode).toBe(200);
    await req(a1.token, 'POST', `/admin/local-leagues/matches/${matchId}/result`, { home: 0, away: 2 });
    expect((await req(a1.token, 'POST', `/admin/local-leagues/matches/${matchId}/result`, { home: 0, away: 2 })).json().state).toBe('settled');
  });

  it("a trader sets one match's 1X2 by hand; other markets follow; back to ratings on request", async () => {
    const { t, a1, player, req } = await setup();
    const kpl = (await req(a1.token, 'GET', '/admin/local-leagues')).json().leagues[0];
    const matchId = (await req(a1.token, 'POST', `/admin/local-leagues/fixtures/${kpl.drafts[0].id}/publish`, { time: '15:00' })).json().matchId;
    const price = (market: string, code: string) =>
      one(t.db, 'SELECT o.odds FROM outcomes o JOIN markets mk ON mk.id = o.market_id WHERE o.match_id = ? AND mk.code = ? AND o.code = ?', matchId, market, code)!.odds as number;
    const fromRatings = price('1X2', '1');
    const dnbBefore = price('DNB', '1');
    // Gor Mahia (78) at home to AFC Leopards (68): the trader makes Leopards the favourites.
    expect((await req(a1.token, 'PUT', `/admin/local-leagues/matches/${matchId}/odds`, { home: 3.4, draw: 3.2, away: 2.1 })).statusCode).toBe(200);
    expect(price('1X2', '1')).toBeGreaterThan(fromRatings);
    expect(price('1X2', '2')).toBeLessThan(price('1X2', '1'));
    expect(price('DNB', '1')).toBeGreaterThan(dnbBefore); // other markets follow the new 1X2
    const lm = (await req(a1.token, 'GET', '/admin/local-leagues')).json().leagues[0].matches.find((m: { id: number }) => m.id === matchId);
    expect(lm.manualOdds).toBe(true);
    expect(lm.odds.away).toBeLessThan(lm.odds.home);
    // Rating changes don't undo a hand-set price.
    await req(a1.token, 'PUT', `/admin/local-leagues/${kpl.id}/ratings`, { team: 'Gor Mahia', rating: 99 });
    expect(price('1X2', '2')).toBeLessThan(price('1X2', '1'));
    // Odds adding up to under 100% would lose money on every result: refused.
    expect((await req(a1.token, 'PUT', `/admin/local-leagues/matches/${matchId}/odds`, { home: 4, draw: 4, away: 4 })).json().error.code).toBe('UNDER_BOOK');
    expect((await req(player.token, 'PUT', `/admin/local-leagues/matches/${matchId}/odds`, { home: 2, draw: 3, away: 3 })).statusCode).toBe(403);
    // Back to the ratings (Gor Mahia now 99, so clear favourites).
    await req(a1.token, 'DELETE', `/admin/local-leagues/matches/${matchId}/odds`);
    expect(price('1X2', '1')).toBeLessThan(price('1X2', '2'));
    expect(Number(one(t.db, "SELECT COUNT(*) AS n FROM audit_log WHERE action IN ('local_odds_set', 'local_odds_cleared')")!.n)).toBe(2);
  });

  it('real clubs are never simulated: no made-up fixtures, squads or past seasons', async () => {
    const { t, comp } = await setup();
    // Finish the simulated fixtures so the simulator schedules a fresh batch across every league.
    run(t.db, "UPDATE matches SET status = 'finished' WHERE source = 'sim' AND status = 'upcoming'");
    for (let i = 0; i < 5; i++) ensureFixtures(t.db, Date.now() + i * 3600_000, seededRng(i + 1));
    expect(Number(one(t.db, "SELECT COUNT(*) AS n FROM matches WHERE source = 'sim' AND status = 'upcoming'")!.n)).toBeGreaterThan(0);
    expect(Number(one(t.db, 'SELECT COUNT(*) AS n FROM matches WHERE competition_id = ? AND source != ?', comp, 'local')!.n)).toBe(0);
  });

  it('checks fixtures: clubs in the league, times in the future, no double-booking; players cannot use these routes', async () => {
    const { t, a1, player, req, day } = await setup();
    const kpl = (await req(a1.token, 'GET', '/admin/local-leagues')).json().leagues[0];
    expect((await req(a1.token, 'POST', `/admin/local-leagues/${kpl.id}/fixtures`, { home: 'Gor Mahia', away: 'Arsenal', date: day(5) })).json().error.code).toBe('UNKNOWN_TEAM');
    const f = (await req(a1.token, 'POST', `/admin/local-leagues/${kpl.id}/fixtures`, { home: 'Gor Mahia', away: 'Tusker', date: day(2) })).json();
    expect((await req(a1.token, 'POST', `/admin/local-leagues/fixtures/${kpl.drafts[0].id}/publish`, { time: '15:00' })).statusCode).toBe(200);
    // Gor Mahia already plays at 15:00 that day.
    expect((await req(a1.token, 'POST', `/admin/local-leagues/fixtures/${f.id}/publish`, { time: '16:00' })).json().error.code).toBe('CLASH');
    expect((await req(a1.token, 'POST', `/admin/local-leagues/fixtures/${f.id}/publish`, { time: '15:00', date: '2020-01-01' })).json().error.code).toBe('TOO_LATE');
    expect((await req(a1.token, 'DELETE', `/admin/local-leagues/fixtures/${f.id}`)).statusCode).toBe(200);
    expect((await req(player.token, 'GET', '/admin/local-leagues')).statusCode).toBe(403);
    // A club added through Sports & leagues (e.g. promoted next season) gets no made-up players, and starts at rating 55.
    expect((await req(a1.token, 'POST', `/admin/competitions/${kpl.id}/teams`, { name: 'Kariobangi Sharks' })).statusCode).toBe(201);
    expect(Number(one(t.db, "SELECT COUNT(*) AS n FROM players p JOIN teams tm ON tm.id = p.team_id WHERE tm.name = 'Kariobangi Sharks'")!.n)).toBe(0);
    expect((await req(a1.token, 'GET', '/admin/local-leagues')).json().leagues[0].teams.find((x: { name: string }) => x.name === 'Kariobangi Sharks').rating).toBe(55);
  });

  it('the league table starts from the real table on a date; only later results are added', async () => {
    const { t, comp, a1, player, req } = await setup();
    const now = Date.now();
    const asOf = now - 2 * DAY;
    const rows = [
      { team: 'Gor Mahia', won: 5, drawn: 2, lost: 1, gf: 12, ga: 5 },
      { team: 'AFC Leopards', won: 1, drawn: 2, lost: 5, gf: 5, ga: 12 },
      { team: 'KCB', won: 2, drawn: 0, lost: 2, gf: 6, ga: 6 },
    ];
    // Typos are caught: every win is someone's loss, every goal scored is one conceded.
    const typo = await req(a1.token, 'PUT', `/admin/local-leagues/${comp}/table`, { asOf, rows: [{ ...rows[0], won: 6 }, ...rows.slice(1)] });
    expect(typo.statusCode).toBe(400);
    expect(typo.json().error.message).toMatch(/Wins \(9\) and losses \(8\)/);
    expect((await req(a1.token, 'PUT', `/admin/local-leagues/${comp}/table`, { asOf, rows: [...rows, { team: 'Arsenal', won: 0, drawn: 0, lost: 0, gf: 0, ga: 0 }] })).statusCode).toBe(400);
    expect((await req(a1.token, 'PUT', `/admin/local-leagues/${comp}/table`, { asOf: now + DAY, rows })).statusCode).toBe(400);
    expect((await req(player.token, 'PUT', `/admin/local-leagues/${comp}/table`, { asOf, rows })).statusCode).toBe(403);
    expect((await req(a1.token, 'PUT', `/admin/local-leagues/${comp}/table`, { asOf, rows })).statusCode).toBe(200);
    expect((await req(a1.token, 'GET', '/admin/local-leagues')).json().leagues[0].tableBase).toMatchObject({ asOf, rows: expect.arrayContaining([expect.objectContaining({ team: 'KCB', won: 2 })]) });

    // One result from before the table's date (already counted in it) and one after.
    const c = one(t.db, 'SELECT * FROM competitions WHERE id = ?', comp)!;
    const finished = (home: string, away: string, hs: number, as: number, at: number) =>
      run(t.db, "INSERT INTO matches (sport_id, competition_id, home, away, start_time, status, home_score, away_score, source, finished_at) VALUES (?, ?, ?, ?, ?, 'finished', ?, ?, 'local', ?)", c.sport_id, comp, home, away, at, hs, as, at + 2 * 3600_000);
    finished('Gor Mahia', 'KCB', 3, 0, asOf - DAY);
    finished('AFC Leopards', 'Gor Mahia', 2, 1, now - DAY);

    const page = (await t.app.inject({ url: `/api/v1/competitions/${c.slug}` })).json();
    expect(page.competition.tableAsOf).toBe(asOf);
    const by = new Map(page.table.map((r: { team: string }) => [r.team, r]));
    expect(by.get('Gor Mahia')).toMatchObject({ played: 9, won: 5, drawn: 2, lost: 2, gf: 13, ga: 7, pts: 17, pos: 1 });
    expect(by.get('AFC Leopards')).toMatchObject({ played: 9, won: 2, drawn: 2, lost: 5, gf: 7, ga: 13, pts: 8 });
    expect(by.get('KCB')).toMatchObject({ played: 4, won: 2, lost: 2, pts: 6 }); // the earlier 3-0 isn't counted twice
    expect(by.get('Tusker')).toMatchObject({ played: 0, pts: 0 });

    // Cleared: back to EchoStake's own results only.
    expect((await req(a1.token, 'DELETE', `/admin/local-leagues/${comp}/table`)).statusCode).toBe(200);
    const after = (await t.app.inject({ url: `/api/v1/competitions/${c.slug}` })).json();
    expect(after.competition.tableAsOf).toBeNull();
    expect(after.table.find((r: { team: string }) => r.team === 'Gor Mahia')).toMatchObject({ played: 2, won: 1, lost: 1 });
    expect(all(t.db, "SELECT action FROM audit_log WHERE action LIKE 'league_table_%' ORDER BY id").map((r) => r.action)).toEqual(['league_table_set', 'league_table_cleared']);
  });
});
