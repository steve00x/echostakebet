// Tennis: SportyBet's odds list and results (samples made in the shape of its football and basketball lists,
// which use the same Sportradar market numbers), kept apart from other sports, and settled only when the match
// was played to the end.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { all, run } from '../src/db.ts';
import { fromCanonical, mergeFixtures, sameFixture } from '../src/services/multibook/normalize.ts';
import { READERS, sportybetToCanonical } from '../src/services/multibook/readers.ts';
import { settlePass, sportyScores, tennisScore, toaScores } from '../src/services/multibook/settle.ts';
import { findSurebets } from '../src/services/multibook/surebets.ts';
import { toaToCanonical } from '../src/services/multibook/theoddsapi.ts';
import { makeApp, registerUser } from './helpers.ts';

const at = Date.parse('2026-12-20T10:00:00Z');
const o = (id: string, desc: string, odds: string, isActive = 1) => ({ id, desc, odds, isActive });
const ODDS = [{
  eventId: 'sr:match:1', estimateStartTime: at, homeTeamName: 'Sinner, Jannik', awayTeamName: 'Alcaraz, Carlos',
  sport: { category: { name: 'ATP', tournament: { name: 'Doha, Qatar Men Singles' } } },
  markets: [
    { id: '186', specifier: null, outcomes: [o('4', 'Home', '1.95'), o('5', 'Away', '1.85')] },
    { id: '187', specifier: 'hcp=-1.5', outcomes: [o('1714', 'Home (-1.5)', '2.05'), o('1715', 'Away (+1.5)', '1.72')] },
    { id: '188', specifier: 'hcp=1.5', outcomes: [o('1714', 'Home (+1.5)', '1.30'), o('1715', 'Away (-1.5)', '3.30')] },
    { id: '189', specifier: 'total=22.5', outcomes: [o('12', 'Over 22.5', '1.90'), o('13', 'Under 22.5', '1.85', 0)] },
    // Odd lines: a list read by mistake.
    { id: '189', specifier: 'total=160.5', outcomes: [o('12', 'Over 160.5', '1.90'), o('13', 'Under 160.5', '1.90')] },
    { id: '188', specifier: 'hcp=-8.5', outcomes: [o('1714', 'Home (-8.5)', '1.90'), o('1715', 'Away (+8.5)', '1.90')] },
  ],
}];

describe('tennis odds', () => {
  it('reads SportyBet tennis: winner, game and set handicaps, total games', () => {
    const [fx] = sportybetToCanonical(ODDS as never, 'tennis');
    expect(fx).toMatchObject({ sport: 'tennis', home: 'Sinner, Jannik', league: 'ATP Doha, Qatar Men Singles' });
    expect(fx!.markets).toEqual([
      { type: 'ml', outcomes: [{ key: '1', odds: 1.95, active: true }, { key: '2', odds: 1.85, active: true }] },
      { type: 'ah', line: -1.5, outcomes: [{ key: 'home', odds: 2.05, active: true }, { key: 'away', odds: 1.72, active: true }] },
      { type: 'sh', line: 1.5, outcomes: [{ key: 'home', odds: 1.3, active: true }, { key: 'away', odds: 3.3, active: true }] },
      { type: 'totals', line: 22.5, outcomes: [{ key: 'over', odds: 1.9, active: true }, { key: 'under', odds: 1.85, active: false }] },
    ]);
    expect(READERS['sportybet-tennis']!.url!(1)).toContain('sportId=sr%3Asport%3A5&marketId=186%2C187%2C188%2C189');
    expect(READERS['sportybet-tennis']!.verified).toBe(true);
  });

  it('reads a slice of SportyBet\'s real tennis list (Dec 2026)', () => {
    const raw = JSON.parse(readFileSync(new URL('./fixtures/sportybet-tennis.json', import.meta.url), 'utf8'));
    const { fixtures } = READERS['sportybet-tennis']!.parse!(raw);
    expect(fixtures.length).toBe(raw.data.tournaments[0].events.length);
    for (const f of fixtures) {
      expect(f.sport).toBe('tennis');
      expect(f.league).not.toMatch(/^(.+) \1$/);
      for (const m of f.markets) {
        expect(['ml', 'ah', 'sh', 'totals']).toContain(m.type);
        if (m.type === 'sh') expect(Math.abs(m.line!)).toBeLessThanOrEqual(2.5);
        if (m.type === 'totals') expect(m.line!).toBeGreaterThan(12);
      }
    }
    const rich = fixtures.find((f) => f.markets.some((m) => m.type === 'ah'))!;
    // Each handicap's line is the home player's, as in "Home (-3.5)".
    const raw0 = raw.data.tournaments[0].events.find((e: { eventId: string }) => e.eventId === rich.fixtureId);
    const gh = raw0.markets.find((m: { id: string }) => m.id === '187');
    expect(rich.markets.find((m) => m.type === 'ah')!.line).toBe(Number(/\(([+-]?[\d.]+)\)/.exec(gh.outcomes[0].desc)![1]));
  });

  it('pairs SportyBet with The Odds API on the same match, never with another sport, and finds surebets', () => {
    const toa = toaToCanonical([{ id: 'e1', sport_key: 'tennis_atp_qatar_open', sport_title: 'ATP Qatar Open', commence_time: new Date(at).toISOString(),
      home_team: 'Jannik Sinner', away_team: 'Carlos Alcaraz',
      bookmakers: [{ key: 'pinnacle', title: 'Pinnacle', markets: [{ key: 'h2h', outcomes: [{ name: 'Jannik Sinner', price: 1.9 }, { name: 'Carlos Alcaraz', price: 2.2 }] }] }] }]);
    const pin = toa.get('pinnacle')!.fixtures;
    expect(pin[0]).toMatchObject({ sport: 'tennis', markets: [{ type: 'ml' }] });
    const sporty = fromCanonical(sportybetToCanonical(ODDS as never, 'tennis'), 'sportybet', 's');
    const merged = mergeFixtures([sporty, fromCanonical(pin, 'pinnacle', 'p')]);
    expect(merged).toHaveLength(1);
    // Sinner 1.95 at SportyBet, Alcaraz 2.20 at Pinnacle: 1/1.95 + 1/2.2 < 1.
    const sure = findSurebets(merged);
    expect(sure.map((s) => [s.marketKey, s.sport, s.legs.map((l) => `${l.outcome}@${l.bookId}`)])).toEqual([['ml|fulltime|0', 'tennis', ['1@sportybet', '2@pinnacle']]]);
    expect(sameFixture({ home: 'Sinner', away: 'Alcaraz', startTime: new Date(at).toISOString(), sport: 'football' }, { ...merged[0]!, sport: 'tennis' })).toBe(false);
  });
});

const ev = (gameScore: string[], setScore: string, extra: Record<string, unknown> = {}) => ({
  estimateStartTime: at, status: 4, matchStatus: 'Ended', homeTeamName: 'Sinner, Jannik', awayTeamName: 'Alcaraz, Carlos', setScore, gameScore,
  sport: { category: { name: 'ATP', tournament: { name: 'Doha, Qatar Men Singles' } } }, ...extra,
});

describe('tennis results', () => {
  it('reads sets and games of a finished match, tie-breaks included', () => {
    expect(tennisScore(ev(['6:4', '3:6', '7:6'], '2:1'))).toEqual({ sets: [2, 1], games: [16, 16] });
    expect(tennisScore(ev(['7:5', '6:0'], '2:0'))).toEqual({ sets: [2, 0], games: [13, 5] });
    // A match tie-break as the third set counts as one game, shown as points or as 1-0.
    expect(tennisScore(ev(['6:4', '4:6', '10:8'], '2:1'))).toEqual({ sets: [2, 1], games: [11, 10] });
    expect(tennisScore(ev(['6:4', '4:6', '0:1'], '1:2'))).toEqual({ sets: [1, 2], games: [10, 11] });
    // Best of five at men's Grand Slams.
    const slam = { sport: { category: { name: 'Grand Slam', tournament: { name: 'Australian Open Men Singles' } } } };
    expect(tennisScore(ev(['6:4', '3:6', '6:3', '7:6'], '3:1', slam))).toEqual({ sets: [3, 1], games: [22, 19] });
    expect(tennisScore(ev(['6:4', '6:3'], '2:0', slam))).toBeNull(); // stopped after two sets: a retirement
    expect(tennisScore(ev(['6:4', '6:3'], '2:0', { sport: { category: { name: 'Grand Slam', tournament: { name: 'Australian Open Women Singles' } } } }))).not.toBeNull();
  });

  it('leaves retirements, walkovers and scores that don\'t add up for manual settling', () => {
    expect(tennisScore(ev(['6:4', '3:2'], '1:0'))).toBeNull(); // retired in the second set
    expect(tennisScore(ev(['6:4', '3:2'], '2:0'))).toBeNull(); // given as won, but the set wasn't finished
    expect(tennisScore(ev([], '2:0'))).toBeNull(); // walkover
    expect(tennisScore(ev(['6:4', '6:3'], '2:0', { matchStatus: 'Retired' }))).toBeNull();
    expect(tennisScore(ev(['6:4', '6:3'], '2:1'))).toBeNull();
    expect(tennisScore(ev(['6:5', '6:3'], '2:0'))).toBeNull();
    // A team tie is scored in matches won; its singles are settled as usual.
    const cup = { sport: { category: { name: 'United Cup', tournament: { name: 'United Cup' } } } };
    expect(tennisScore(ev(['6:4', '6:4'], '2:0', { ...cup, homeTeamName: 'Croatia', awayTeamName: 'Kazakhstan' }))).toBeNull();
    expect(tennisScore(ev(['6:4', '6:4'], '2:0', cup))).not.toBeNull();
    expect(sportyScores({ data: { tournaments: [{ events: [ev(['6:4', '3:2'], '1:0'), ev(['6:4', '6:4'], '2:0')] }] } }, 'tennis'))
      .toEqual([expect.objectContaining({ sport: 'tennis', homeGoals: 2, awayGoals: 0, games: [12, 8], final: '2-0 (6:4, 6:4)' })]);
    // The Odds API's tennis scores don't say how a match ended: not used.
    expect(toaScores([{ sport_key: 'tennis_atp_qatar_open', home_team: 'A', away_team: 'B', commence_time: new Date(at).toISOString(), completed: true, scores: [{ name: 'A', score: '2' }, { name: 'B', score: '0' }] }])).toEqual([]);
  });

  it('settles winner and set handicaps on sets, game handicaps and totals on games', async () => {
    const t = await makeApp();
    const u = await registerUser(t, '0788400001');
    const bet = (market: string, pick: string, sport = 'tennis') => Number(run(t.db,
      `INSERT INTO mb_journal (user_id, source, book_id, match, kickoff, market, pick, odds, stake, placed_at, sport) VALUES (?, 'bot', 'sportybet', ?, ?, ?, ?, 2, 100, ?, ?)`,
      u.userId, 'Sinner, Jannik v Alcaraz, Carlos', at, market, pick, at, sport).id);
    const win = bet('ml|fulltime|0', '1');
    const sets = bet('sh|fulltime|-1.5', 'home');
    const games = bet('ah|fulltime|-1.5', 'away');
    const over = bet('totals|fulltime|31.5', 'over');
    const football = bet('1x2|fulltime|0', '1', 'football');
    const fetchImpl = (async (input: string | URL) => {
      const url = String(input);
      const body = url.includes('sr%3Asport%3A5') && url.includes('pageNum=1')
        ? { data: { totalNum: 1, tournaments: [{ events: [ev(['6:4', '3:6', '7:6'], '2:1')] }] } } : { data: { totalNum: 0, tournaments: [] } };
      return new Response(JSON.stringify(body), { status: 200 });
    }) as typeof fetch;
    const n = await settlePass(t.db, { theOddsApiKey: null, sports: [], creditsPerDay: 0, fetchImpl, sleep: async () => {} }, at + 4 * 3600e3);
    expect(n).toBe(4);
    const rows = new Map(all(t.db, 'SELECT id, result, score FROM mb_journal').map((r) => [Number(r.id), r]));
    expect(rows.get(win)).toMatchObject({ result: 'won', score: '2-1' });
    expect(rows.get(sets)).toMatchObject({ result: 'lost', score: '2-1' }); // won by one set only
    expect(rows.get(games)).toMatchObject({ result: 'won', score: '16-16' }); // games level: +1.5 wins
    expect(rows.get(over)).toMatchObject({ result: 'won', score: '16-16' }); // 32 games
    expect(rows.get(football)).toMatchObject({ result: null });
  });

  it('asks The Odds API for the leagues a pattern covers, only for sports with bets waiting', async () => {
    const t = await makeApp();
    const u = await registerUser(t, '0788400002');
    run(t.db, `INSERT INTO mb_journal (user_id, source, book_id, match, kickoff, market, pick, odds, stake, placed_at, sport) VALUES (?, 'bot', 'betika', 'Lakers v Celtics', ?, 'ml|fulltime|0', '1', 2, 100, ?, 'basketball')`, u.userId, at, at);
    const asked: string[] = [];
    const fetchImpl = (async (input: string | URL) => {
      const url = new URL(String(input));
      asked.push(url.pathname);
      if (url.pathname.endsWith('/sports')) return new Response(JSON.stringify([{ key: 'basketball_nba', active: true }, { key: 'basketball_euroleague', active: true }, { key: 'tennis_atp_qatar_open', active: true }, { key: 'soccer_epl', active: true }]), { status: 200 });
      if (url.pathname.endsWith('/basketball_nba/scores')) return new Response(JSON.stringify([{ sport_key: 'basketball_nba', home_team: 'Lakers', away_team: 'Celtics', commence_time: new Date(at).toISOString(), completed: true, scores: [{ name: 'Lakers', score: '110' }, { name: 'Celtics', score: '101' }] }]), { status: 200 });
      return new Response('[]', { status: 200 });
    }) as typeof fetch;
    const n = await settlePass(t.db, { theOddsApiKey: 'k', sports: ['soccer_epl', 'basketball_*', 'tennis_*'], creditsPerDay: 40, sportybet: false, fetchImpl, sleep: async () => {} }, at + 4 * 3600e3);
    expect(n).toBe(1);
    expect(asked).toEqual(['/v4/sports', '/v4/sports/basketball_nba/scores']);
  });
});

describe('tennis settings', () => {
  it('adds the set handicap to surebet market lists saved before tennis, and tennis to new users\' sports', async () => {
    const t = await makeApp();
    const u = await registerUser(t, '0788400003');
    const get = async () => (await t.app.inject({ method: 'GET', url: '/api/v1/bot', headers: { authorization: `Bearer ${u.token}` } })).json().settings;
    expect((await get()).filters.sports).toEqual(['football', 'basketball', 'tennis']);
    expect((await get()).surebets.marketTypes).toContain('sh');
    run(t.db, 'INSERT INTO mb_settings (user_id, settings, updated_at) VALUES (?, ?, ?)', u.userId,
      JSON.stringify({ surebets: { marketTypes: ['1x2', 'totals', 'ah', 'btts', 'dnb', 'ml'] }, filters: { sports: ['football', 'basketball'] } }), Date.now());
    const s = await get();
    expect(s.surebets.marketTypes).toEqual(['1x2', 'totals', 'ah', 'btts', 'dnb', 'ml', 'sh']);
    // A user's own choice of sports is kept.
    expect(s.filters.sports).toEqual(['football', 'basketball']);
  });
});
