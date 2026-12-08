import { describe, expect, it } from 'vitest';
import { all, one, run } from '../src/db.ts';
import { syncLeague, type FeedEvent, type FeedFetch, type FeedStanding } from '../src/services/league-feed.ts';
import { ensureLocalLeague, kenyaTime } from '../src/services/local-leagues.ts';
import { KENYA_PREMIER } from '../src/services/local-leagues-data.ts';
import { makeApp, registerUser } from './helpers.ts';

const DAY = 86_400_000;
const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const kenyaDay = (t: number) => new Date(t + 3 * 3600_000).toISOString().slice(0, 10);

const ev = (id: string, date: string, time: string, home: string, away: string, status = '', hs = '', as = ''): FeedEvent => ({
  match_id: id, match_date: date, match_time: time, match_status: status,
  match_hometeam_name: home, match_awayteam_name: away, match_hometeam_score: hs, match_awayteam_score: as,
});
const st = (team: string, w: number, d: number, l: number, gf: number, ga: number): FeedStanding => ({
  team_name: team, overall_league_W: String(w), overall_league_D: String(d), overall_league_L: String(l), overall_league_GF: String(gf), overall_league_GA: String(ga),
});
/** A stand-in for apifootball.com: whatever events and table the test sets. */
function fakeFeed(state: { events: FeedEvent[]; table: FeedStanding[] }): FeedFetch {
  return async (p) => (p.action === 'get_events' ? state.events : p.action === 'get_standings' ? state.table : []);
}

async function setup() {
  const t = await makeApp();
  const comp = ensureLocalLeague(t.db, { ...KENYA_PREMIER, fixtures: [] })!;
  const admin = await registerUser(t, '0700000201');
  const other = await registerUser(t, '0700000202');
  for (const a of [admin, other]) run(t.db, "UPDATE users SET role = 'admin' WHERE id = ?", a.userId);
  return { t, comp, admin };
}

describe('Kenyan league data feed', () => {
  it('opens fixtures at the Kenya kick-off time under our club names, and follows a moved kick-off', async () => {
    const { t, comp } = await setup();
    const now = Date.now();
    const d3 = kenyaDay(now + 3 * DAY);
    const state = { events: [ev('901', d3, '16:00', 'Police FC', 'Leopards'), ev('902', d3, '13:00', 'Kariobangi Sharks', 'KCB')], table: [] };
    const r = await syncLeague(t.db, KENYA_PREMIER, fakeFeed(state), now);
    expect(r).toMatchObject({ ok: true, opened: 1 });
    const m = one(t.db, "SELECT * FROM matches WHERE competition_id = ? AND source = 'local'", comp)!;
    expect(m).toMatchObject({ home: 'Kenya Police', away: 'AFC Leopards', status: 'upcoming', start_time: kenyaTime(d3, '16:00') });
    // Priced and open for betting.
    expect(Number(one(t.db, "SELECT COUNT(*) AS n FROM outcomes WHERE match_id = ? AND status = 'active'", m.id)!.n)).toBeGreaterThan(0);
    // A club we don't have is reported, not guessed.
    expect(r.problems.join('\n')).toMatch(/Unknown club name from the feed: "Kariobangi Sharks"/);

    // Same sync again: nothing new. Then the kick-off moves to 18:00.
    expect((await syncLeague(t.db, KENYA_PREMIER, fakeFeed(state), now + 60_000)).opened).toBe(0);
    state.events[0] = ev('901', d3, '18:00', 'Police FC', 'Leopards');
    expect((await syncLeague(t.db, KENYA_PREMIER, fakeFeed(state), now + 120_000)).moved).toBe(1);
    expect(one(t.db, 'SELECT start_time FROM matches WHERE id = ?', m.id)!.start_time).toBe(kenyaTime(d3, '18:00'));
    expect(Number(one(t.db, "SELECT COUNT(*) AS n FROM matches WHERE source = 'local'")!.n)).toBe(1);
  });

  it("a feed result waits for one admin to confirm it; then bets settle", async () => {
    const { t, comp, admin } = await setup();
    const now = Date.now();
    const d1 = kenyaDay(now + DAY);
    const state = { events: [ev('911', d1, '15:00', 'Gor Mahia', 'Tusker')], table: [] as FeedStanding[] };
    await syncLeague(t.db, KENYA_PREMIER, fakeFeed(state), now);
    const m = one(t.db, "SELECT * FROM matches WHERE competition_id = ? AND source = 'local'", comp)!;
    // Two hours after kick-off the feed has the result.
    const later = (m.start_time as number) + 2 * 3600_000;
    run(t.db, "UPDATE matches SET status = 'live' WHERE id = ?", m.id);
    state.events = [ev('911', d1, '15:00', 'Gor Mahia', 'Tusker', 'Finished', '2', '1')];
    const r = await syncLeague(t.db, KENYA_PREMIER, fakeFeed(state), later);
    expect(r.results).toBe(1);
    expect(one(t.db, 'SELECT * FROM matches WHERE id = ?', m.id)!.status).toBe('live'); // not settled by the feed alone
    expect(one(t.db, 'SELECT * FROM local_results WHERE match_id = ?', m.id)).toMatchObject({ home_score: 2, away_score: 1, entered_by: 0, confirmed_at: null });
    // The admin page says who entered it; an admin entering the same score settles it.
    const o = (await t.app.inject({ url: '/api/v1/admin/local-leagues', headers: auth(admin.token) })).json();
    expect(o.leagues[0].matches.find((x: { id: number }) => x.id === m.id).pending).toMatchObject({ home: 2, away: 1, by: 'the data feed' });
    const { enterResult } = await import('../src/services/local-leagues.ts');
    expect(enterResult(t.db, admin.userId, m.id as number, 2, 1, null, later).state).toBe('settled');
    expect(one(t.db, 'SELECT * FROM matches WHERE id = ?', m.id)).toMatchObject({ status: 'finished', home_score: 2, away_score: 1 });
  });

  it('postponed: betting paused and admins told; the table comes from the feed', async () => {
    const { t, comp } = await setup();
    const now = Date.now();
    const d2 = kenyaDay(now + 2 * DAY);
    const state = { events: [ev('921', d2, '13:00', 'Shabana', 'Bandari')], table: [] as FeedStanding[] };
    await syncLeague(t.db, KENYA_PREMIER, fakeFeed(state), now);
    const m = one(t.db, "SELECT * FROM matches WHERE competition_id = ? AND source = 'local'", comp)!;
    state.events = [ev('921', d2, '13:00', 'Shabana', 'Bandari', 'Postponed'), ev('922', d2, '13:00', 'Ulinzi Stars', 'KCB', 'Postponed')];
    state.table = [st('KCB', 8, 2, 1, 19, 5), st('Gor Mahia', 8, 1, 1, 18, 7), st('Police FC', 5, 4, 2, 12, 8)];
    const r = await syncLeague(t.db, KENYA_PREMIER, fakeFeed(state), now + 60_000);
    expect(r.postponed).toBe(1); // the stray postponed entry we never opened is ignored
    expect(Number(one(t.db, "SELECT COUNT(*) AS n FROM outcomes WHERE match_id = ? AND status = 'active'", m.id)!.n)).toBe(0);
    expect(r.problems.join('\n')).toMatch(/Shabana v Bandari: the feed says postponed/);
    expect(all(t.db, "SELECT title FROM notifications WHERE title LIKE '%postponed%'").length).toBeGreaterThan(0);
    // The table is the feed's, under our names.
    expect(r.table).toBe(true);
    const c = one(t.db, 'SELECT slug FROM competitions WHERE id = ?', comp)!;
    const page = (await t.app.inject({ url: `/api/v1/competitions/${c.slug}` })).json();
    expect(page.table.slice(0, 3).map((x: { team: string; pts: number }) => [x.team, x.pts])).toEqual([['KCB', 26], ['Gor Mahia', 25], ['Kenya Police', 19]]);
  });

  it('a feed that is down is reported without breaking anything', async () => {
    const { t, comp, admin } = await setup();
    const r = await syncLeague(t.db, KENYA_PREMIER, async () => { throw new Error('apifootball.com answered 503'); }, Date.now());
    expect(r).toMatchObject({ ok: false, error: 'apifootball.com answered 503' });
    const o = (await t.app.inject({ url: '/api/v1/admin/local-leagues', headers: auth(admin.token) })).json();
    expect(o.leagues.find((l: { id: number }) => l.id === comp).feed.report.error).toBe('apifootball.com answered 503');
  });
});
