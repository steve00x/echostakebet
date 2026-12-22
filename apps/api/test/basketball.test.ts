// Basketball: SportyBet's real basketball odds and results (small slices saved in fixtures/), kept apart from
// football, with overtime and regular-time markets never mixed.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { all, run } from '../src/db.ts';
import { filterFixtures, fromCanonical, mergeFixtures, sameFixture, type CanonicalFixture } from '../src/services/multibook/normalize.ts';
import { betikaToCanonical, namedMarket, READERS, sportybetToCanonical } from '../src/services/multibook/readers.ts';
import { settlePass, sportyScores } from '../src/services/multibook/settle.ts';
import { findSurebets } from '../src/services/multibook/surebets.ts';
import { makeApp, registerUser } from './helpers.ts';

const ODDS = JSON.parse(readFileSync(new URL('./fixtures/sportybet-basketball.json', import.meta.url), 'utf8'));
const RESULTS = JSON.parse(readFileSync(new URL('./fixtures/sportybet-basketball-results.json', import.meta.url), 'utf8'));
const kick = () => new Date(Date.now() + 5 * 3600e3).toISOString();

describe('basketball odds', () => {
  it('reads SportyBet basketball: winner, handicap and totals with overtime, 1X2 and plain totals without', () => {
    const list = sportybetToCanonical(ODDS.data.tournaments[0].events, 'basketball');
    expect(list).toHaveLength(2);
    const [besiktas] = fromCanonical(list, 'sportybet', 'reader:sportybet');
    expect(besiktas).toMatchObject({ sport: 'basketball', home: 'Besiktas JK', away: 'Fenerbahce Istanbul', league: 'International Euroleague' });
    expect(Object.keys(besiktas!.books.sportybet!.markets).sort()).toEqual(['1x2|regular|0', 'ah|fulltime|-8.5', 'ml|fulltime|0', 'totals|fulltime|154.5', 'totals|regular|165.5']);
    const mk = besiktas!.books.sportybet!.markets;
    expect(mk['ml|fulltime|0']!.outcomes).toMatchObject({ 1: { odds: 3.1 }, 2: { odds: 1.41 } });
    expect(mk['ah|fulltime|-8.5']!.outcomes).toMatchObject({ home: { odds: 7.6 }, away: { odds: 1.1 } });
    expect(mk['1x2|regular|0']!.outcomes.x!.odds).toBe(15.5);
    // Football from the same reader keeps its own markets and no sport label.
    expect(sportybetToCanonical(ODDS.data.tournaments[0].events)[0]!.sport).toBeUndefined();
    expect(READERS['sportybet-basketball']!.url!(1)).toContain('sportId=sr%3Asport%3A2&marketId=1%2C18%2C219%2C223%2C225');
    expect(READERS['betika-basketball']!.url!(1)).toContain('sport_id=30');
    expect(READERS['sportpesa-basketball']!.url!(1)).toContain('sportId=2&');
  });

  it('never joins a basketball game with a football match of the same clubs', () => {
    const at = kick();
    const fb: CanonicalFixture = { home: 'Real Madrid', away: 'Barcelona', startTime: at, markets: [{ type: '1x2', outcomes: [{ key: '1', odds: 2 }, { key: 'x', odds: 3.4 }, { key: '2', odds: 3.6 }] }] };
    const bb: CanonicalFixture = { ...fb, sport: 'basketball', markets: [{ type: 'ml', outcomes: [{ key: '1', odds: 1.7 }, { key: '2', odds: 2.2 }] }] };
    const merged = mergeFixtures([fromCanonical([fb], 'betika', 'a'), fromCanonical([bb], 'sportpesa', 'b'), fromCanonical([bb], 'sportybet', 'c')]);
    expect(merged).toHaveLength(2);
    expect(merged.find((f) => f.sport === 'basketball')!.books).toHaveProperty('sportybet');
    expect(sameFixture({ home: 'Real Madrid', away: 'Barcelona', startTime: at, sport: 'basketball' }, { home: 'Real Madrid', away: 'Barcelona', startTime: at })).toBe(false);
    const f = { excludePattern: 'x^', minMinutesToKickoff: 0, maxHoursToKickoff: 24 };
    expect(filterFixtures(merged, { ...f, sports: ['football'] }).map((x) => x.sport ?? 'football')).toEqual(['football']);
    expect(filterFixtures(merged, f)).toHaveLength(2);
  });

  it('finds basketball surebets, and never pairs a regular-time total with an overtime one', () => {
    const at = kick();
    const fx = (odds: { ml: [number, number]; total: [number, number]; period: 'fulltime' | 'regular' }): CanonicalFixture => ({
      home: 'Lakers', away: 'Celtics', startTime: at, sport: 'basketball',
      markets: [{ type: 'ml', outcomes: [{ key: '1', odds: odds.ml[0] }, { key: '2', odds: odds.ml[1] }] },
        { type: 'totals', period: odds.period, line: 220.5, outcomes: [{ key: 'over', odds: odds.total[0] }, { key: 'under', odds: odds.total[1] }] }],
    });
    const merged = mergeFixtures([
      fromCanonical([fx({ ml: [2.1, 1.75], total: [2.15, 1.7], period: 'fulltime' })], 'betika', 'a'),
      fromCanonical([fx({ ml: [1.7, 2.15], total: [1.7, 2.2], period: 'regular' })], 'sportybet', 'b'),
    ]);
    expect(merged).toHaveLength(1);
    const sure = findSurebets(merged);
    // The money line is a real surebet (1/2.1 + 1/2.15 < 1); the totals look like one but are different bets.
    expect(sure.map((s) => s.marketKey)).toEqual(['ml|fulltime|0']);
    expect(sure[0]!.sport).toBe('basketball');
    expect([...sure[0]!.books].sort()).toEqual(['betika', 'sportybet']);
  });

  it('reads basketball markets by name only when there is no doubt about overtime', () => {
    const p = (...x: [string, number, number?][]) => x.map(([key, odds, line]) => ({ key, odds, line }));
    const bb = (name: string, picks: ReturnType<typeof p>, line?: number) => namedMarket(name, picks, line, 'basketball');
    expect(bb('1X2', p(['1', 1.5], ['X', 15], ['2', 2.9]))).toEqual([{ type: '1x2', period: 'regular', outcomes: [{ key: '1', odds: 1.5 }, { key: 'x', odds: 15 }, { key: '2', odds: 2.9 }] }]);
    expect(bb('Winner (incl. overtime)', p(['1', 1.6], ['2', 2.4]))).toEqual([{ type: 'ml', outcomes: [{ key: '1', odds: 1.6 }, { key: '2', odds: 2.4 }] }]);
    expect(bb('Match Result', p(['1', 1.6], ['2', 2.4]))[0]!.type).toBe('ml');
    expect(bb('Total Points (incl. OT)', p(['over 220.5', 1.9], ['under 220.5', 1.9]))).toEqual([{ type: 'totals', line: 220.5, outcomes: [{ key: 'over', odds: 1.9 }, { key: 'under', odds: 1.9 }] }]);
    expect(bb('Total Points regular time', p(['over', 1.9], ['under', 1.9]), 210.5)[0]).toMatchObject({ period: 'regular', line: 210.5 });
    // Unlabelled totals, handicaps, quarters and football-looking lines are left out.
    expect(bb('Total Points', p(['over 220.5', 1.9], ['under 220.5', 1.9]))).toEqual([]);
    expect(bb('Handicap (incl. overtime)', p(['1', 1.9, -4.5], ['2', 1.9, -4.5]))).toEqual([]);
    expect(bb('1st Quarter Winner', p(['1', 1.6], ['2', 2.4]))).toEqual([]);
    expect(bb('Over/Under (incl. overtime)', p(['over 2.5', 1.9], ['under 2.5', 1.9]))).toEqual([]);
    // Football by name is unchanged.
    expect(namedMarket('1X2', p(['1', 2], ['X', 3.3], ['2', 3.6]))[0]).not.toHaveProperty('period');
    // Betika basketball: a top-level price with no draw is the two-way winner.
    const [g] = betikaToCanonical([{ match_id: 1, home_team: 'A', away_team: 'B', start_time: '2027-01-05 20:00:00', home_odd: '1.80', away_odd: '2.00' }], 'basketball');
    expect(g).toMatchObject({ sport: 'basketball', markets: [{ type: 'ml' }] });
  });
});

describe('basketball results', () => {
  it('reads the final score with overtime and, when sure, the regular-time score', () => {
    const s = sportyScores(RESULTS, false);
    const by = (h: string) => s.find((x) => x.home === h)!;
    // 81-81 after four quarters, then 15-5 in overtime.
    expect(by('Shinagawa City Club')).toMatchObject({ sport: 'basketball', homeGoals: 96, awayGoals: 86, regular: [81, 81], final: '96-86 after overtime' });
    expect(by('LA Clippers')).toMatchObject({ homeGoals: 88, awayGoals: 126, regular: [88, 126] });
    expect(by('LA Clippers').final).toBeUndefined();
    // US college men's games are two halves.
    expect(by('Arizona Wildcats')).toMatchObject({ homeGoals: 91, awayGoals: 60, regular: [91, 60] });
    // Periods that don't add up, or an extra period that didn't follow a tie: no regular-time score.
    const one = (gameScore: string[], setScore: string, league = 'NBA') => sportyScores({ data: { tournaments: [{ events: [{ estimateStartTime: 1, status: 4, matchStatus: 'Ended',
      homeTeamName: 'A', awayTeamName: 'B', setScore, gameScore, sport: { category: { name: 'USA', tournament: { name: league } } } }] }] } }, false)[0]!;
    expect(one(['20:20', '20:20', '20:20', '20:20'], '81:80').regular).toBeUndefined();
    expect(one(['20:20', '20:20', '20:25', '20:20', '10:5'], '90:90').regular).toBeUndefined();
    expect(one(['40:40', '35:35', '10:5'], '85:80', 'NCAA, Regular Season')).toMatchObject({ regular: [75, 75], final: '85-80 after overtime' });
    expect(one(['40:40', '35:35', '10:5'], '85:80', 'Liga ACB').regular).toBeUndefined();
  });

  it('settles basketball bets on the right score and never from a football result', async () => {
    const t = await makeApp();
    const u = await registerUser(t, '0788000003');
    const shin = RESULTS.data.tournaments[0].events[0];
    const at = shin.estimateStartTime;
    const bet = (market: string, pick: string, sport = 'basketball') => Number(run(t.db,
      `INSERT INTO mb_journal (user_id, source, book_id, match, kickoff, market, pick, odds, stake, placed_at, sport) VALUES (?, 'bot', 'sportybet', ?, ?, ?, ?, 2, 100, ?, ?)`,
      u.userId, `${shin.homeTeamName} v ${shin.awayTeamName}`, at, market, pick, at, sport).id);
    const ml = bet('ml|fulltime|0', '1');
    const draw = bet('1x2|regular|0', 'x');
    const regOver = bet('totals|regular|160.5', 'over');
    const otUnder = bet('totals|fulltime|180.5', 'under');
    const spread = bet('ah|fulltime|-12.5', 'home');
    const football = bet('1x2|fulltime|0', '1', 'football');
    const fetchImpl = (async (input: string | URL) => {
      const url = String(input);
      const body = url.includes('sr%3Asport%3A2') && url.includes('pageNum=1') ? RESULTS : { data: { totalNum: 0, tournaments: [] } };
      return new Response(JSON.stringify(body), { status: 200 });
    }) as typeof fetch;
    const n = await settlePass(t.db, { theOddsApiKey: null, sports: [], creditsPerDay: 0, fetchImpl, sleep: async () => {} }, at + 4 * 3600e3);
    expect(n).toBe(5);
    const rows = new Map(all(t.db, 'SELECT id, result, score, final_score FROM mb_journal').map((r) => [Number(r.id), r]));
    expect(rows.get(ml)).toMatchObject({ result: 'won', score: '96-86', final_score: '96-86 after overtime' });
    // Tied after four quarters: the draw wins and the regular total is 162.
    expect(rows.get(draw)).toMatchObject({ result: 'won', score: '81-81' });
    expect(rows.get(regOver)).toMatchObject({ result: 'won', score: '81-81' });
    expect(rows.get(otUnder)).toMatchObject({ result: 'lost', score: '96-86' });
    expect(rows.get(spread)).toMatchObject({ result: 'lost' });
    expect(rows.get(football)).toMatchObject({ result: null });
  });

  it('lets users choose their sports', async () => {
    const t = await makeApp();
    const u = await registerUser(t, '0788000004');
    const api = (method: string, url: string, payload?: unknown) => t.app.inject({ method: method as 'GET', url: `/api/v1${url}`, headers: { authorization: `Bearer ${u.token}` }, payload: payload as object });
    expect((await api('GET', '/bot')).json().settings.filters).toMatchObject({ sports: ['football', 'basketball', 'tennis'], excludePattern: expect.stringContaining('ebasketball') });
    expect((await api('PUT', '/bot/settings', { filters: { sports: ['basketball'] } })).json().settings.filters.sports).toEqual(['basketball']);
    expect((await api('PUT', '/bot/settings', { filters: { sports: [] } })).statusCode).toBe(400);
    expect((await api('PUT', '/bot/settings', { filters: { sports: ['cricket'] } })).statusCode).toBe(400);
    // Settings saved before basketball keep working and get the new defaults.
    run(t.db, 'UPDATE mb_settings SET settings = json_remove(json_set(settings, \'$.filters.excludePattern\', ?), \'$.filters.sports\') WHERE user_id = ?', '\\b(srl|simulated|virtual|cyber|esports)\\b', u.userId);
    expect((await api('GET', '/bot')).json().settings.filters).toMatchObject({ sports: ['football', 'basketball', 'tennis'], excludePattern: expect.stringContaining('ebasketball') });
  });
});

describe('basketball bets placed by the bot', () => {
  it('keep their sport all the way to the journal, so they settle on a basketball score', async () => {
    const { Agent } = await import('../../agent/src/agent.ts');
    const { mockAdapter } = await import('../../agent/src/adapters/mock.ts');
    const { giveBotTokens } = await import('./helpers.ts');
    const t = await makeApp();
    const u = await registerUser(t, '0788300001');
    giveBotTokens(t.db, u.userId);
    const api = (method: string, url: string, payload?: unknown) => t.app.inject({ method: method as 'GET', url: `/api/v1${url}`, headers: { authorization: `Bearer ${u.token}` }, payload: payload as object });
    const { token } = (await api('POST', '/bot/agents', { name: 'pc' })).json();
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      const r = await t.app.inject({ method: init?.method as 'POST', url: new URL(String(url)).pathname, headers: init?.headers as Record<string, string>, payload: init?.body as string });
      return new Response(r.body, { status: r.statusCode, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    const at = kick();
    const book = (id: string, h: number, a: number) => ({
      ...mockAdapter(id),
      readOdds: async () => [{ home: 'Lakers', away: 'Celtics', league: 'NBA', startTime: at, sport: 'basketball', markets: [{ type: 'ml', outcomes: [{ key: 'home', odds: h }, { key: 'away', odds: a }] }] }],
      placeBet: async (b: { betId: number }) => ({ reference: `R${b.betId}` }),
    });
    const agent = new Agent({ url: 'http://site.test', token, adapters: [book('betika', 2.2, 1.6), book('sportpesa', 1.7, 2.1)], maxStakeKes: 1000, fetchImpl, log: () => {} });
    await agent.hello();
    await agent.pushOdds();
    for (const b of ['betika', 'sportpesa']) await api('PUT', `/bot/books/${b}`, { enabled: true });
    await api('PUT', '/bot/settings', { mode: 'arb', dryRun: false, strategies: { arb: { applyTax: false, totalStakeKes: 1000 } }, staking: { fitBalances: false } });
    const scan = (await api('POST', '/bot/scan')).json();
    expect(scan.result.arbs.length).toBe(1);
    await api('POST', `/bot/scans/${scan.scanId}/golive`, { confirm: true });
    while (await agent.step()) { /* place */ }
    expect(all(t.db, 'SELECT book_id, sport FROM mb_journal ORDER BY book_id')).toEqual([{ book_id: 'betika', sport: 'basketball' }, { book_id: 'sportpesa', sport: 'basketball' }]);
  });
});
