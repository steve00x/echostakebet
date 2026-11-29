import { describe, expect, it } from 'vitest';
import { all, one, run } from '../src/db.ts';
import { tick } from '../src/services/engine.ts';
import { advance, emptyStats } from '../src/services/sim.ts';
import { sportBySlug } from '../src/lib/model.ts';
import { firstActiveOutcome, fund, makeApp, registerUser, seededRng, finishMatch } from './helpers.ts';
import { settleMatch } from '../src/services/bets.ts';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

describe('world & simulation', () => {
  it('creates teams, squads and a season of history', async () => {
    const t = await makeApp();
    expect(Number(one(t.db, 'SELECT COUNT(*) AS n FROM teams')!.n)).toBeGreaterThan(60);
    expect(Number(one(t.db, "SELECT COUNT(*) AS n FROM players")!.n)).toBe(16 * Number(one(t.db, "SELECT COUNT(*) AS n FROM teams t JOIN sports s ON s.id = t.sport_id WHERE s.slug = 'soccer'")!.n));
    const history = Number(one(t.db, "SELECT COUNT(*) AS n FROM matches WHERE status = 'finished' AND finished_at < ?", Date.now() - 86_400_000)!.n);
    expect(history).toBeGreaterThan(150);
    // Goals in the timeline match the final scores.
    const m = one(t.db, "SELECT m.* FROM matches m JOIN sports s ON s.id = m.sport_id WHERE s.slug = 'soccer' AND m.status = 'finished' AND m.home_score + m.away_score > 0 LIMIT 1")!;
    const goals = all(t.db, "SELECT side FROM match_events WHERE match_id = ? AND type = 'goal'", m.id);
    expect(goals.filter((g) => g.side === 'home').length).toBe(m.home_score);
    expect(goals.filter((g) => g.side === 'away').length).toBe(m.away_score);
  });

  it('advances football play with events and coherent stats', () => {
    const soccer = sportBySlug('soccer')!;
    const state = { homeScore: 0, awayScore: 0, stats: emptyStats() };
    const rng = seededRng(11);
    const events = [0, 15, 30, 45, 60, 75].flatMap((from) => advance(soccer, 0.4, state, from, from + 15, rng, null));
    expect(events[0]).toMatchObject({ type: 'period', detail: 'Kick-off' });
    expect(events.some((e) => e.detail === 'Half-time')).toBe(true);
    expect(state.stats.onTarget[0]).toBeLessThanOrEqual(state.stats.shots[0]);
    expect(state.stats.onTarget[0]).toBeGreaterThanOrEqual(state.homeScore);
    expect(state.stats.possession).toBeGreaterThan(25);
    expect(state.stats.possession).toBeLessThan(75);
  });

  it('records live timelines and stats through the engine', async () => {
    const t = await makeApp();
    const m = one(t.db, "SELECT m.* FROM matches m JOIN sports s ON s.id = m.sport_id WHERE s.slug = 'soccer' AND m.status = 'upcoming' ORDER BY start_time LIMIT 1")!;
    const rng = seededRng(5);
    tick(t.db, m.start_time + 1000, rng);
    tick(t.db, m.start_time + 24 * 3600_000, rng);
    const after = one(t.db, 'SELECT * FROM matches WHERE id = ?', m.id)!;
    expect(after.status).toBe('finished');
    const stats = JSON.parse(after.stats);
    expect(stats.shots[0] + stats.shots[1]).toBeGreaterThan(0);
    const types = all(t.db, 'SELECT type, detail FROM match_events WHERE match_id = ?', m.id);
    expect(types.some((e) => e.detail === 'Kick-off')).toBe(true);
    expect(types.some((e) => e.detail === 'Full-time')).toBe(true);
  });
});

describe('sports centre API', () => {
  it('serves standings, competition centre and leaders', async () => {
    const t = await makeApp();
    const c = (await t.app.inject('/api/v1/competitions/savannah-premier-league')).json();
    expect(c.table).toHaveLength(12);
    const top = c.table[0];
    expect(top.pts).toBe(top.won * 3 + top.drawn);
    expect(c.table.every((r: { played: number; won: number; drawn: number; lost: number }) => r.played === r.won + r.drawn + r.lost)).toBe(true);
    expect(c.summary.matches).toBeGreaterThan(0);
    expect(c.scorers.length).toBeGreaterThan(0);
    const leaders = (await t.app.inject('/api/v1/stats/leaders')).json();
    expect(leaders.scorers[0].goals).toBeGreaterThanOrEqual(leaders.scorers.at(-1).goals);
    expect(leaders.teams.length).toBeGreaterThan(20);
    expect((await t.app.inject('/api/v1/competitions/nope')).statusCode).toBe(404);
  });

  it('serves team, player, compare and match centre data', async () => {
    const t = await makeApp();
    const team = (await t.app.inject('/api/v1/teams/kilima-united')).json();
    expect(team.team.name).toBe('Kilima United');
    expect(team.squad).toHaveLength(16);
    expect(team.form.length).toBeGreaterThan(0);
    expect(team.season.played).toBe(team.season.won + team.season.drawn + team.season.lost);

    const player = (await t.app.inject(`/api/v1/players/${team.squad[9].id}`)).json();
    expect(player.player.team).toBe('Kilima United');

    const cmp = (await t.app.inject('/api/v1/teams/compare?a=kilima-united&b=mara-lions')).json();
    expect(cmp.a.team.name).toBe('Kilima United');
    expect(cmp.h2h.meetings.length).toBeGreaterThanOrEqual(0);
    expect((await t.app.inject('/api/v1/teams/compare?a=kilima-united&b=metro-comets')).json().error.code).toBe('DIFFERENT_SPORTS');

    const m = one(t.db, "SELECT m.id FROM matches m JOIN sports s ON s.id = m.sport_id WHERE s.slug = 'soccer' AND m.status = 'finished' LIMIT 1")!;
    const centre = (await t.app.inject(`/api/v1/matches/${m.id}/centre`)).json();
    expect(centre.events.length).toBeGreaterThan(1);
    expect(centre.stats.shots).toHaveLength(2);
    expect(centre.lineups.home.starters).toHaveLength(11);
    expect(centre.table.length).toBeGreaterThan(0);
  });

  it('lists fixtures for a day and searches entities', async () => {
    const t = await makeApp();
    const today = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
    const day = (await t.app.inject(`/api/v1/centre/day?date=${today}`)).json();
    expect(day.matches.length).toBeGreaterThan(0);
    expect((await t.app.inject('/api/v1/centre/day?date=bad')).statusCode).toBe(400);
    const s = (await t.app.inject('/api/v1/search?q=Kilima')).json();
    expect(s.teams[0].slug).toBe('kilima-united');
  });
});

describe('favourites, feed & notifications', () => {
  it('follows teams, builds a feed and notifies on kick-off', async () => {
    const t = await makeApp();
    const { token, userId } = await registerUser(t);
    const m = one(t.db, "SELECT m.*, t.id AS team_id FROM matches m JOIN teams t ON t.name = m.home AND t.sport_id = m.sport_id WHERE m.status = 'upcoming' ORDER BY m.start_time LIMIT 1")!;
    const r = await t.app.inject({ method: 'POST', url: '/api/v1/me/favorites', headers: auth(token), payload: { kind: 'team', id: m.team_id } });
    expect(r.json().teams[0].name).toBe(m.home);
    const feed = (await t.app.inject({ url: '/api/v1/me/feed', headers: auth(token) })).json();
    expect(feed.upcoming.some((x: { id: number }) => x.id === m.id)).toBe(true);

    tick(t.db, m.start_time + 1000, seededRng(2));
    const n = (await t.app.inject({ url: '/api/v1/notifications', headers: auth(token) })).json();
    expect(n.unread).toBeGreaterThan(0);
    expect(n.items.some((i: { title: string }) => i.title === 'Kick-off')).toBe(true);
    const read = (await t.app.inject({ method: 'POST', url: '/api/v1/notifications/read', headers: auth(token), payload: {} })).json();
    expect(read.unread).toBe(0);

    const del = await t.app.inject({ method: 'DELETE', url: `/api/v1/me/favorites/team/${m.team_id}`, headers: auth(token) });
    expect(del.json().teams).toHaveLength(0);
    expect(userId).toBeGreaterThan(0);
  });

  it('notifies on bet settlement', async () => {
    const t = await makeApp();
    const { token, userId } = await registerUser(t);
    fund(t.db, userId, 100);
    const o = firstActiveOutcome(t.db);
    await t.app.inject({ method: 'POST', url: '/api/v1/bets', headers: auth(token), payload: { selections: [{ outcomeId: o.id, odds: o.odds }], stake: 50, idempotencyKey: 'notif-key-01' } });
    finishMatch(t.db, o.match_id, 3, 0);
    settleMatch(t.db, o.match_id);
    const n = (await t.app.inject({ url: '/api/v1/notifications', headers: auth(token) })).json();
    expect(n.items[0].title).toMatch(/won/);
  });
});

describe('admin management', () => {
  async function admin() {
    const t = await makeApp();
    const a = await registerUser(t, '0700000009');
    run(t.db, "UPDATE users SET role = 'admin' WHERE id = ?", a.userId);
    return { t, h: auth(a.token) };
  }

  it('creates and toggles competitions, adds teams and fixtures', async () => {
    const { t, h } = await admin();
    const c = await t.app.inject({
      method: 'POST', url: '/api/v1/admin/competitions', headers: h,
      payload: { sport: 'soccer', category: 'Highlands', name: 'Highland Cup', teams: ['Peak United', 'Valley FC', 'Ridge Rovers', 'Summit Town'] },
    });
    expect(c.statusCode).toBe(201);
    const id = c.json().id;
    expect(Number(one(t.db, 'SELECT COUNT(*) AS n FROM players p JOIN teams t ON t.id = p.team_id WHERE t.competition_id = ?', id)!.n)).toBe(64);
    expect((await t.app.inject({ method: 'POST', url: `/api/v1/admin/competitions/${id}/teams`, headers: h, payload: { name: 'Glen Athletic' } })).statusCode).toBe(201);

    const start = Date.now() + 2 * 3600_000;
    const f = await t.app.inject({ method: 'POST', url: '/api/v1/admin/fixtures', headers: h, payload: { competitionId: id, home: 'Peak United', away: 'Glen Athletic', startTime: start } });
    expect(f.statusCode).toBe(201);
    const clash = await t.app.inject({ method: 'POST', url: '/api/v1/admin/fixtures', headers: h, payload: { competitionId: id, home: 'Peak United', away: 'Valley FC', startTime: start + 3600_000 } });
    expect(clash.json().error.code).toBe('CLASH');
    const re = await t.app.inject({ method: 'PATCH', url: `/api/v1/admin/fixtures/${f.json().id}`, headers: h, payload: { startTime: start + 86_400_000 } });
    expect(re.statusCode).toBe(200);

    await t.app.inject({ method: 'PATCH', url: `/api/v1/admin/competitions/${id}`, headers: h, payload: { active: false } });
    const tree = (await t.app.inject('/api/v1/sports')).json().sports;
    const comps = tree.find((s: { slug: string }) => s.slug === 'soccer').categories.flatMap((c2: { competitions: { slug: string }[] }) => c2.competitions);
    expect(comps.some((x: { slug: string }) => x.slug === 'highland-cup')).toBe(false);
  });

  it('broadcasts notifications to an audience', async () => {
    const { t, h } = await admin();
    await registerUser(t, '0711000001');
    const r = await t.app.inject({ method: 'POST', url: '/api/v1/admin/broadcasts', headers: h, payload: { title: 'Weekend boost', body: 'Fresh jackpot is open.', link: '/jackpots', audience: 'all' } });
    expect(r.json().sent).toBe(2);
    const bad = await t.app.inject({ method: 'POST', url: '/api/v1/admin/broadcasts', headers: h, payload: { title: 'Bad', body: 'Bad link', link: 'https://evil.example', audience: 'all' } });
    expect(bad.statusCode).toBe(400);
    const list = (await t.app.inject({ url: '/api/v1/admin/broadcasts', headers: h })).json();
    expect(list.broadcasts[0]).toMatchObject({ title: 'Weekend boost', sent: 2 });
  });

  it('applies platform settings at runtime', async () => {
    const { t, h } = await admin();
    const p = await registerUser(t, '0711000002');
    fund(t.db, p.userId, 1000);
    const o = firstActiveOutcome(t.db);
    const bad = await t.app.inject({ method: 'PUT', url: '/api/v1/admin/settings', headers: h, payload: { minStakeKes: 500, maxStakeKes: 100 } });
    expect(bad.statusCode).toBe(400);
    await t.app.inject({ method: 'PUT', url: '/api/v1/admin/settings', headers: h, payload: { bettingEnabled: false, announcement: 'Maintenance at 22:00' } });
    const cfg = (await t.app.inject('/api/v1/config')).json();
    expect(cfg.features.betting).toBe(false);
    expect(cfg.announcement.text).toBe('Maintenance at 22:00');
    const blocked = await t.app.inject({ method: 'POST', url: '/api/v1/bets', headers: auth(p.token), payload: { selections: [{ outcomeId: o.id, odds: o.odds }], stake: 50, idempotencyKey: 'paused-key-1' } });
    expect(blocked.json().error.code).toBe('BETTING_PAUSED');
    await t.app.inject({ method: 'PUT', url: '/api/v1/admin/settings', headers: h, payload: { bettingEnabled: true, minStakeKes: 100 } });
    const low = await t.app.inject({ method: 'POST', url: '/api/v1/bets', headers: auth(p.token), payload: { selections: [{ outcomeId: o.id, odds: o.odds }], stake: 50, idempotencyKey: 'low-key-001' } });
    expect(low.json().error.code).toBe('INVALID_STAKE');
  });
});
