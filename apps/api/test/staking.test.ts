// Stake sizing (fixed, Kelly, caps, fitting to balances) and learning from the backtest.
import { describe, expect, it } from 'vitest';
import { run } from '../src/db.ts';
import { fitToBalances, sizeScan } from '../src/services/multibook/sizing.ts';
import { adviceFor, learn, type LearnProfile } from '../src/services/multibook/learn.ts';
import { DEFAULT_BOT_SETTINGS, type BotSettings, type UserBook } from '../src/services/multibook/service.ts';
import type { Pick, StrategyResult } from '../src/services/multibook/strategy.ts';
import { Agent } from '../../agent/src/agent.ts';
import { mockAdapter } from '../../agent/src/adapters/mock.ts';
import { giveBotTokens, makeApp, registerUser } from './helpers.ts';

const settings = (staking: Partial<BotSettings['staking']>, extra: Partial<BotSettings> = {}): BotSettings =>
  ({ ...DEFAULT_BOT_SETTINGS, defaultStakeKes: 50, ...extra, staking: { ...DEFAULT_BOT_SETTINGS.staking, ...staking } });
const book = (id: string, stakeOverrideKes: number | null = null) => ({ id, name: id[0]!.toUpperCase() + id.slice(1), role: 'betting', enabled: true, stakeOverrideKes } as unknown as UserBook);
const pick = (x: Partial<Pick>): Pick => ({ pickId: x.bookId ?? 'p', fixtureKey: 'f', league: 'Premier League', home: 'Arsenal', away: 'Chelsea', startTime: '2026-12-26T15:00:00Z',
  marketKey: '1x2|fulltime|0', marketType: '1x2', period: 'fulltime', line: 0, outcome: '1', bookId: 'betika', odds: 2.2, impliedProb: 0.45, ...x });
const value = (...picks: Pick[]): StrategyResult => ({ mode: 'value', picks });

describe('stake sizing', () => {
  it('keeps fixed stakes by default', () => {
    const r = sizeScan(value(pick({ fairOdds: 2 })), settings({}), [book('betika')], new Map(), null);
    expect(r.bets.map((b) => b.stakeKes)).toEqual([50]);
    expect(r.method).toBe('fixed');
  });

  it('stakes a fraction of Kelly from the edge, capped by the bankroll share and the bookmaker stake', () => {
    // Odds 2.2 against fair 2.0: edge 10%, full Kelly 0.1 / 1.2 = 8.33%; a quarter = 2.08% of 10,000 = 208.
    const s = settings({ method: 'kelly', bankrollKes: 10_000 });
    const r = sizeScan(value(pick({ fairOdds: 2 })), s, [book('betika')], new Map(), null);
    expect(r.bets[0]!.stakeKes).toBe(208);
    expect(r.bets[0]!.why[0]).toMatch(/^Kelly ×0.25: 2.1% of KES 10,000 \(edge 10.0%\)/);
    // A big edge hits the 5% cap; a bookmaker stake is the most for that bookmaker.
    expect(sizeScan(value(pick({ odds: 5, fairOdds: 2 })), s, [book('betika')], new Map(), null).bets[0]!.stakeKes).toBe(500);
    expect(sizeScan(value(pick({ fairOdds: 2 })), s, [book('betika', 100)], new Map(), null).bets[0]!.stakeKes).toBe(100);
    // No edge left, or a stake under the minimum: left out, with the reason.
    const none = sizeScan(value(pick({ odds: 1.9, fairOdds: 2 })), s, [book('betika')], new Map(), null);
    expect(none.bets).toHaveLength(0);
    expect(none.skipped[0]!.why).toBe('no edge left at these odds');
    const small = sizeScan(value(pick({ odds: 2.02, fairOdds: 2 })), settings({ method: 'kelly', bankrollKes: 1000 }), [book('betika')], new Map(), null);
    expect(small.skipped[0]!.why).toMatch(/under your minimum of KES 10/);
  });

  it('uses the bookmaker balances as the bankroll, and keeps fixed stakes without one', () => {
    const s = settings({ method: 'kelly' });
    const wallet = new Map([['betika', 3000], ['sportpesa', 2000]]);
    const r = sizeScan(value(pick({ fairOdds: 2 })), s, [book('betika'), book('sportpesa')], wallet, null);
    expect(r.bankroll).toEqual({ kes: 5000, from: 'balances' });
    expect(r.bets[0]!.stakeKes).toBe(104);
    const none = sizeScan(value(pick({ fairOdds: 2 })), s, [book('betika')], new Map(), null);
    expect(none.bets[0]!.stakeKes).toBe(50);
    expect(none.bets[0]!.why[1]).toMatch(/Kelly needs a bankroll/);
  });

  it('fits bets to the money in each account: singles lowered, surebet legs scaled together, same bookmaker adds up', () => {
    const base = { home: 'A', away: 'B', league: 'L', startTime: '', marketKey: 'btts|fulltime|0', marketType: 'btts', period: 'fulltime', line: 0, minOdds: 2, odds: 2, why: undefined as string[] | undefined };
    const bets = [
      { ...base, pickId: 's1', groupId: 's1', bookId: 'betika', stakeKes: 300, outcome: 'yes' },
      { ...base, pickId: 's2', groupId: 's2', bookId: 'betika', stakeKes: 300, outcome: 'yes' },
      { ...base, pickId: 'a:yes', groupId: 'a', bookId: 'betika', stakeKes: 400, outcome: 'yes' },
      { ...base, pickId: 'a:no', groupId: 'a', bookId: 'sportpesa', stakeKes: 600, outcome: 'no' },
    ];
    const wallet = new Map([['betika', 500], ['sportpesa', 10_000]]);
    const r = fitToBalances(bets, wallet, 10, (id) => id === 'betika' ? 'Betika' : id);
    // 300 fits; the second is lowered to the 200 left; the surebet has nothing left at Betika: left out.
    expect(r.bets.map((b) => [b.pickId, b.stakeKes])).toEqual([['s1', 300], ['s2', 200]]);
    expect(r.bets[1]!.why).toEqual(['lowered to the money left at Betika']);
    expect(r.skipped[0]).toMatchObject({ pick: 'surebet', why: 'not enough money at Betika: KES 0 left' });
    const sure = fitToBalances(bets.slice(2), new Map([['betika', 200]]), 10);
    expect(sure.bets.map((b) => b.stakeKes)).toEqual([200, 300]);
    expect(sure.bets[0]!.why).toEqual(['scaled to 50% to fit your balances']);
  });
});

// Past matches: in one league the Betika price beat the closing odds and won; in the other it didn't.
function seedPast(db: Parameters<typeof learn>[0]) {
  const start = Date.parse('2026-09-01T15:00:00Z');
  let n = 0;
  for (const [league, closeYes, winEvery] of [['Good League', 1.8, [1, 1, 0, 1, 0]], ['Bad League', 2.3, [0, 1, 0, 0, 0]]] as const) {
    for (let i = 0; i < 40; i++) {
      const id = `f${n++}`;
      const at = start + n * 864e5;
      run(db, 'INSERT INTO bt_fixtures (fixture_id, tournament_id, league, home, away, start_time, odds_at, settled_at) VALUES (?, 1, ?, ?, ?, ?, ?, ?)', id, league, `H${n}`, `A${n}`, at, at, at);
      const mk = 'btts|fulltime|0';
      const hist = (open: number, close: number) => JSON.stringify([[600, open, 1], [0, close, 1]]);
      const closeNo = 1 / (1.0263 - 1 / closeYes);
      run(db, 'INSERT INTO bt_odds (fixture_id, book, market, outcome, history) VALUES (?, ?, ?, ?, ?)', id, 'pinnacle', mk, 'yes', hist(2.0, closeYes));
      run(db, 'INSERT INTO bt_odds (fixture_id, book, market, outcome, history) VALUES (?, ?, ?, ?, ?)', id, 'pinnacle', mk, 'no', hist(1.9, closeNo));
      run(db, 'INSERT INTO bt_odds (fixture_id, book, market, outcome, history) VALUES (?, ?, ?, ?, ?)', id, 'betika', mk, 'yes', hist(2.15, 2.15));
      run(db, 'INSERT INTO bt_odds (fixture_id, book, market, outcome, history) VALUES (?, ?, ?, ?, ?)', id, 'betika', mk, 'no', hist(1.7, 1.7));
      const yes = winEvery[i % 5] === 1;
      run(db, 'INSERT INTO bt_results (fixture_id, market, outcome, result) VALUES (?, ?, ?, ?)', id, mk, 'yes', yes ? 'WIN' : 'LOSE');
      run(db, 'INSERT INTO bt_results (fixture_id, market, outcome, result) VALUES (?, ?, ?, ?)', id, mk, 'no', yes ? 'LOSE' : 'WIN');
    }
  }
}

describe('learning from the backtest', () => {
  it('boosts the league whose bets beat the closing odds and won, and leaves out the one that did neither', async () => {
    const t = await makeApp();
    seedPast(t.db);
    const p = learn(t.db, { books: ['betika'] }, 1);
    expect(p).toMatchObject({ matches: 80, bets: 80, books: ['betika'] });
    const league = (name: string) => p.segments.find((s) => s.kind === 'league' && s.name === name)!;
    expect(league('Good League')).toMatchObject({ bets: 40, verdict: 'boost' });
    expect(league('Good League').avgClvPct).toBeGreaterThan(2);
    expect(league('Bad League')).toMatchObject({ bets: 40, verdict: 'avoid' });
    expect(league('Bad League').roiPct).toBeLessThan(0);
    // Overall these bets beat the closing odds but lost money: no minimum edge is suggested.
    expect(p.overall.roiPct).toBeLessThan(0);
    expect(p.suggestedMinEvPct).toBeNull();
    // Advice for live bets, with league names matched loosely.
    expect(adviceFor(p, { league: 'good-league', marketType: '1x2', odds: 2.1, bookId: 'betika' })).toMatchObject({ multiplier: 1.5 });
    expect(adviceFor(p, { league: 'Bad League', marketType: '1x2', odds: 2.1, bookId: 'betika' }).why).toMatch(/^left out: Bad League lost \d+(\.\d)?% over 40 past bets/);
    expect(adviceFor(p, { league: 'Serie A', marketType: '1x2', odds: 2.1, bookId: 'mozzart' })).toEqual({ multiplier: 1, why: null });
  });

  it('applies the advice to stakes when turned on, and needs enough bets to judge', () => {
    const profile = { segments: [
      { kind: 'league', name: 'Good League', verdict: 'boost', bets: 40, avgClvPct: 3.1, roiPct: 9 },
      { kind: 'league', name: 'Bad League', verdict: 'avoid', bets: 40, avgClvPct: -4, roiPct: -20 },
    ] } as unknown as LearnProfile;
    const s = settings({ useLearning: true });
    const r = sizeScan(value(pick({ league: 'Good League', bookId: 'betika' }), pick({ league: 'Bad League', bookId: 'sportpesa' })), s, [book('betika'), book('sportpesa')], new Map(), profile);
    expect(r.bets.map((b) => b.stakeKes)).toEqual([75]);
    expect(r.skipped[0]!.why).toMatch(/^left out: Bad League/);
    // Off: the profile is ignored.
    expect(sizeScan(value(pick({ league: 'Bad League' })), settings({}), [book('betika')], new Map(), profile).bets).toHaveLength(1);
  });

  it('learns from the site, for the user\'s own bookmakers', async () => {
    const t = await makeApp();
    const u = await registerUser(t, '0788100001');
    const api = (method: string, url: string, payload?: unknown) => t.app.inject({ method: method as 'GET', url: `/api/v1${url}`, headers: { authorization: `Bearer ${u.token}` }, payload: payload as object });
    expect((await api('POST', '/bot/learn')).json().error.code).toBe('NO_DATA');
    seedPast(t.db);
    await api('PUT', '/bot/books/betika', { enabled: true });
    const { profile } = (await api('POST', '/bot/learn')).json();
    expect(profile.books).toEqual(['betika']);
    expect((await api('GET', '/bot/learn')).json().profile.bets).toBe(80);
  });
});

describe('surebets fitted to balances, end to end', () => {
  it('scales a surebet down to the money at Betika instead of skipping it, and previews the stakes', async () => {
    const t = await makeApp();
    const u = await registerUser(t, '0788100002');
    giveBotTokens(t.db, u.userId);
    const api = (method: string, url: string, payload?: unknown, token = u.token) => t.app.inject({ method: method as 'GET', url: `/api/v1${url}`, headers: { authorization: `Bearer ${token}` }, payload: payload as object });
    const { token } = (await api('POST', '/bot/agents', { name: 'pc' })).json();
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      const r = await t.app.inject({ method: init?.method as 'POST', url: new URL(String(url)).pathname, headers: init?.headers as Record<string, string>, payload: init?.body as string });
      return new Response(r.body, { status: r.statusCode, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    const balances: Record<string, number> = { betika: 300, sportpesa: 5000 };
    const kickoff = new Date(Date.now() + 5 * 3600e3).toISOString();
    const mk = (id: string, yes: number, no: number) => ({
      ...mockAdapter(id, undefined, { balance: () => balances[id] ?? null }),
      readOdds: async () => [{ home: 'Gor Mahia', away: 'AFC Leopards', league: 'KPL', startTime: kickoff, markets: [{ type: 'btts', outcomes: [{ key: 'yes', odds: yes }, { key: 'no', odds: no }] }] }],
      placeBet: async (b: { betId: number }) => ({ reference: `R${b.betId}` }),
    });
    const agent = new Agent({ url: 'http://site.test', token, adapters: [mk('betika', 2.2, 1.7), mk('sportpesa', 1.8, 2.15)], maxStakeKes: 600, fetchImpl, log: () => {} });
    await agent.hello();
    await agent.pushOdds();
    for (const b of ['betika', 'sportpesa']) await api('PUT', `/bot/books/${b}`, { enabled: true });
    await api('PUT', '/bot/settings', { mode: 'arb', dryRun: false, strategies: { arb: { applyTax: false, totalStakeKes: 1000 } } });
    await agent.checkLogins(true);
    const scan = (await api('POST', '/bot/scan')).json();
    const preview = (await api('GET', `/bot/scans/${scan.scanId}/preview`)).json();
    const p = preview.preview ?? preview;
    expect(p.stakes.map((x: { bookId: string; stakeKes: number }) => [x.bookId, x.stakeKes])).toEqual([['betika', 300], ['sportpesa', 307]]);
    expect(p.stakes[0].why).toContain('scaled to 61% to fit your balances');
    const { batch } = (await api('POST', `/bot/scans/${scan.scanId}/golive`, { confirm: true })).json();
    while (await agent.step()) { /* place */ }
    const detail = (await api('GET', `/bot/batches/${batch.batchId}`)).json().batch;
    expect(detail.bets.map((b: { bookId: string; stake: number; status: string }) => [b.bookId, b.stake, b.status])).toEqual([['betika', 300, 'placed'], ['sportpesa', 307, 'placed']]);
  });
});

describe('daily relearning', () => {
  it('refreshes the profile once a day, only for users who turned learning on', async () => {
    const { relearnDue, loadProfile } = await import('../src/services/multibook/learn.ts');
    const t = await makeApp();
    const on = await registerUser(t, '0788100003');
    const off = await registerUser(t, '0788100004');
    const api = (tok: string, method: string, url: string, payload?: unknown) => t.app.inject({ method: method as 'GET', url: `/api/v1${url}`, headers: { authorization: `Bearer ${tok}` }, payload: payload as object });
    await api(on.token, 'PUT', '/bot/settings', { staking: { useLearning: true } });
    await api(off.token, 'PUT', '/bot/settings', { staking: { method: 'kelly' } });
    expect(relearnDue(t.db, 1000)).toBe(0); // no past matches yet
    seedPast(t.db);
    expect(relearnDue(t.db, 1000)).toBe(1);
    expect(loadProfile(t.db, on.userId)!.bets).toBe(80);
    expect(loadProfile(t.db, off.userId)).toBeNull();
    expect(relearnDue(t.db, 1000 + 3600e3)).toBe(0);
    expect(relearnDue(t.db, 1000 + 864e5)).toBe(1);
  });
});
