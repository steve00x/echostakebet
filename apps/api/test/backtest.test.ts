// Backtest: collecting past matches from OddsPapi (documented response shapes), replaying the value rule,
// surebets, accuracy, and predictions for upcoming matches.
import { describe, expect, it } from 'vitest';
import { all, one } from '../src/db.ts';
import { OddsPapi, clearOddsCache } from '../src/services/multibook/sources.ts';
import { backtestSchema, collectHistory, parseHistorical, predictions, priceAt, runBacktest } from '../src/services/multibook/backtest.ts';
import type { Fixture } from '../src/services/multibook/normalize.ts';
import { makeApp, registerUser } from './helpers.ts';

const H = 3600e3;
const DAY = 24 * H;
const BASE = Date.parse('2026-03-01T15:00:00Z');
const N = 20;
const MARKETS = [
  { marketId: 101, marketType: '1x2', period: 'fulltime', handicap: 0, outcomes: [{ outcomeId: 101, outcomeName: '1' }, { outcomeId: 102, outcomeName: 'X' }, { outcomeId: 103, outcomeName: '2' }] },
  { marketId: 1010, marketType: 'totals', period: 'fulltime', handicap: 2.5, outcomes: [{ outcomeId: 1010, outcomeName: 'Over' }, { outcomeId: 1011, outcomeName: 'Under' }] },
  { marketId: 104, marketType: 'bothteamsscore', period: 'fulltime', handicap: 0, outcomes: [{ outcomeId: 104, outcomeName: 'Yes' }, { outcomeId: 105, outcomeName: 'No' }] },
  { marketId: 1100, marketType: '1x2', period: 'firsthalf', handicap: 0, outcomes: [{ outcomeId: 1100, outcomeName: '1' }] },
];
const iso = (t: number) => new Date(t).toISOString().replace('Z', '+00:00');
/** History newest first, as OddsPapi sends it: [[hours before kick-off, price], ...]. */
const players = (kick: number, h: [number, number][]) => ({ players: { 0: h.map(([hrs, price]) => ({ createdAt: iso(kick - hrs * H), price, limit: 500, active: true, exchangeMeta: null })).reverse() } });

function fakeOddsPapi() {
  const calls: string[] = [];
  const fetchImpl = (async (input: string | URL) => {
    const u = new URL(String(input));
    const path = u.pathname.replace('/v4', '');
    calls.push(path);
    const json = (x: unknown) => new Response(JSON.stringify(x), { status: 200, headers: { 'content-type': 'application/json' } });
    if (path === '/markets') return json(MARKETS);
    if (path === '/participants') return json({});
    if (path === '/tournaments') return json([{ tournamentId: 17, tournamentName: 'Premier League', categoryName: 'England' }]);
    if (path === '/fixtures') {
      return json(Array.from({ length: N }, (_, i) => ({ fixtureId: `f${i}`, statusId: 2, tournamentId: 17, startTime: new Date(BASE + i * DAY).toISOString(), participant1Name: `Home ${i}`, participant2Name: `Away ${i}` })));
    }
    const id = u.searchParams.get('fixtureId')!;
    const i = Number(id.slice(1));
    const kick = BASE + i * DAY;
    if (path === '/historical-odds') {
      const slugs = u.searchParams.get('bookmakers')!.split(',');
      const books: Record<string, unknown> = {
        'pinnacle+30': { markets: {
          101: { outcomes: { 101: players(kick, [[6, 2.0]]), 102: players(kick, [[6, 3.5]]), 103: players(kick, [[6, 4.0]]) } },
          1010: { outcomes: { 1010: players(kick, [[6, 1.9]]), 1011: players(kick, [[6, 1.9]]) } },
        } },
        // Betika is slow: its home price is too high until 1 hour before kick-off.
        betika: { markets: {
          101: { outcomes: { 101: players(kick, [[6, 2.3], [1, 2.0], [-1, 1.5]]), 102: players(kick, [[6, 3.2]]), 103: players(kick, [[6, 3.6]]) } },
          1010: { outcomes: { 1010: players(kick, [[6, 1.85]]), 1011: players(kick, [[6, 1.85]]) } },
          1100: { outcomes: { 1100: players(kick, [[6, 3]]) } },
        } },
        mozzartbet: { markets: {
          101: { outcomes: { 101: players(kick, [[6, 2.1]]), 102: players(kick, [[6, 3.3]]), 103: players(kick, [[6, 3.6]]) } },
          1010: { outcomes: i === 0 ? { 1010: players(kick, [[6, 2.2]]), 1011: players(kick, [[6, 2.2]]) } : { 1010: players(kick, [[6, 1.8]]), 1011: players(kick, [[6, 1.8]]) } },
        } },
      };
      return json({ fixtureId: id, bookmakers: Object.fromEntries(slugs.filter((s) => books[s]).map((s) => [s, books[s]])) });
    }
    if (path === '/settlements') {
      const home = i % 2 === 0;
      const r = (win: boolean) => ({ players: { 0: { result: win ? 'WIN' : 'LOSE' } } });
      return json({ fixtureId: id, markets: { 101: { outcomes: { 101: r(home), 102: r(false), 103: r(!home) } }, 1010: { outcomes: { 1010: r(home), 1011: r(!home) } } } });
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
  return { api: new OddsPapi('test-key', fetchImpl, 'https://api.test/v4', 0), calls };
}

const params = (x: Partial<ReturnType<typeof backtestSchema.parse>> = {}) => backtestSchema.parse({ books: ['betika', 'mozzart'], markets: ['1x2'], ...x });

describe('backtest', () => {
  it('reads OddsPapi price history: only full-time markets, before kick-off, earliest first', () => {
    const ref = { markets: new Map(MARKETS.map((m) => [m.marketId, m])), names: {}, leagues: {} };
    const kick = BASE;
    const h = parseHistorical({ bookmakers: { betika: { markets: {
      101: { outcomes: { 101: players(kick, [[6, 2.3], [1, 2.0], [-1, 1.5]]) } },
      1100: { outcomes: { 1100: players(kick, [[6, 3]]) } },
    } }, unknown: { markets: {} } } }, ref, { betika: 'betika' }, kick);
    expect(h).toEqual({ betika: { '1x2|fulltime|0': { 1: [[360, 2.3, 1], [60, 2, 1]] } } });
    const hist = h.betika!['1x2|fulltime|0']!['1'];
    expect([priceAt(hist, 400), priceAt(hist, 120), priceAt(hist, 30), priceAt(hist, 0)]).toEqual([null, 2.3, 2, 2]);
  });

  it('collects matches, free past odds and results, and stops at the request limit', async () => {
    const t = await makeApp();
    clearOddsCache();
    const { api, calls } = fakeOddsPapi();
    const o = { tournamentIds: [17], from: '2026-03-01', to: '2026-03-31', books: ['betika', 'mozzart'], maxQuota: 12 };
    const first = await collectHistory(t.db, api, o);
    expect(first.step).toMatch(/request limit/);
    expect(first).toMatchObject({ matches: N, oddsDone: N, quotaUsed: 12 });
    // Pinnacle is always collected; the 3 bookmakers fit one free call per match.
    expect(calls.filter((c) => c === '/historical-odds')).toHaveLength(N);
    expect(Number(one(t.db, 'SELECT COUNT(*) AS n FROM bt_fixtures WHERE settled_at IS NOT NULL')!.n)).toBe(11);
    expect(all(t.db, "SELECT DISTINCT book FROM bt_odds ORDER BY book").map((r) => r.book)).toEqual(['betika', 'mozzart', 'pinnacle']);

    // The next run carries on without fetching the past odds again.
    const second = await collectHistory(t.db, api, { ...o, maxQuota: 100 });
    expect(second.step).toBe('Done');
    expect(calls.filter((c) => c === '/historical-odds')).toHaveLength(N);
    expect(Number(one(t.db, 'SELECT COUNT(*) AS n FROM bt_fixtures WHERE settled_at IS NOT NULL')!.n)).toBe(N);
  });

  it('replays the value rule: bets where a bookmaker beats the fair price, settled with the results', async () => {
    const t = await makeApp();
    clearOddsCache();
    await collectHistory(t.db, fakeOddsPapi().api, { tournamentIds: [17], from: '2026-03-01', to: '2026-03-31', books: ['betika', 'mozzart'], maxQuota: 100 });

    // 2 hours before: Betika's 2.30 on the home team against a fair 2.07 = +11% EV, every match. Home won half.
    const r = runBacktest(t.db, params());
    expect(r.matches).toBe(N);
    expect(r.summary).toMatchObject({ bets: N, staked: 2000, profit: 300, roiPct: 15, wins: 10, avgEvPct: 11.03, avgClvPct: 11.03, beatClosingPct: 100, longestLosingRun: 1 });
    expect(r.bets[0]).toMatchObject({ book: 'betika', outcome: '1', odds: 2.3, fair: 2.07 });
    expect(r.byBook).toEqual([expect.objectContaining({ name: 'betika', bets: N })]);
    expect(r.halves.map((h) => h.bets)).toEqual([10, 10]);
    // 30 minutes before, Betika had caught up: no bets.
    expect(runBacktest(t.db, params({ hoursBefore: 0.5 })).summary.bets).toBe(0);
    // A higher minimum EV: none either.
    expect(runBacktest(t.db, params({ minEvPct: 12 })).summary.bets).toBe(0);
    // How the bookmakers compare: Betika is the best home price, both pay less than fair on average.
    expect(r.books.each.map((b) => b.id).sort()).toEqual(['betika', 'mozzart']);
    expect(r.accuracy.outcomes).toBe(N * 3);
    expect(r.accuracy.buckets.find((b) => b.from === 0.4)).toMatchObject({ n: N, actualPct: 50 });

    // Totals: Mozzart's 2.20 both ways on match 0 was a surebet (+10%).
    const tot = runBacktest(t.db, params({ markets: ['totals'] }));
    expect(tot.surebets).toMatchObject({ count: 1, avgEdgePct: 10 });
    expect(tot.surebets.examples[0]!.legs.map((l) => `${l.outcome}@${l.book} ${l.odds}`)).toEqual(['over@mozzart 2.2', 'under@mozzart 2.2']);
  });

  it('gives upcoming matches their chances, the best price and the value', async () => {
    const t = await makeApp();
    const mk = (odds: [number, number, number]) => ({ markets: { '1x2|fulltime|0': { key: '1x2|fulltime|0', type: '1x2', period: 'fulltime', line: 0,
      outcomes: Object.fromEntries(['1', 'x', '2'].map((k, i) => [k, { key: k, odds: odds[i]!, active: true }])) } } });
    const fx: Fixture = { key: 'k', ids: [], league: 'EPL', home: 'A', away: 'B', startTime: new Date(Date.now() + 5 * H).toISOString(), statusId: 0,
      books: { pinnacle: mk([2.0, 3.5, 4.0]), betika: mk([2.3, 3.2, 3.6]), sportpesa: mk([2.05, 3.3, 3.9]) } };
    const p = predictions(t.db, [fx], { books: ['betika', 'sportpesa'] });
    const m = p.predictions[0]!.markets[0]!;
    expect(m.likely).toBe('1');
    expect(m.picks[0]).toMatchObject({ outcome: '1', chancePct: 48.28, best: { book: 'betika', odds: 2.3 }, evPct: 11.03 });
    expect(m.value).toEqual(['1']);
    // Started matches are left out.
    expect(predictions(t.db, [{ ...fx, startTime: new Date(Date.now() - H).toISOString() }], { books: ['betika'] }).predictions).toEqual([]);
  });

  it('serves the backtest to users and the collector to admins', async () => {
    const t = await makeApp();
    const u = await registerUser(t, '0755000001');
    const api = (method: string, url: string, payload?: unknown) => t.app.inject({ method: method as 'GET', url: `/api/v1${url}`, headers: { authorization: `Bearer ${u.token}` }, payload: payload as object });
    expect((await api('GET', '/bot/backtest')).json().data).toMatchObject({ matches: 0, ready: 0 });
    expect((await api('POST', '/bot/backtest/run', { books: ['betika'] })).json().result.summary.bets).toBe(0);
    expect((await api('GET', '/bot/predictions')).statusCode).toBe(200);
    expect((await api('POST', '/admin/bot/backtest/collect', { tournamentIds: [17], from: '2026-03-01', to: '2026-03-02', books: ['betika'] })).statusCode).toBe(403);
  });
});
