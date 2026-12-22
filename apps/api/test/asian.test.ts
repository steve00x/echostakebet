// The Asian handicap engine: a goal model fitted to the reference's prices, exact prices for every handicap
// and goal line (pushes and quarter lines included), value bets from them, and equivalent markets in surebets.
import { describe, expect, it } from 'vitest';
import { Agent } from '../../agent/src/agent.ts';
import { mockAdapter } from '../../agent/src/adapters/mock.ts';
import { all } from '../src/db.ts';
import {
  asianValue, DEFAULT_ASIAN, fairOddsOf, fitGoalModel, handicapCoefs, modelFor, modelGap, totalCoefs, withEquivalents,
} from '../src/services/multibook/asian.ts';
import { fromCanonical, mergeFixtures, type CanonicalFixture } from '../src/services/multibook/normalize.ts';
import { arb, toBets } from '../src/services/multibook/strategy.ts';
import { findSurebets } from '../src/services/multibook/surebets.ts';
import { giveBotTokens, makeApp, registerUser } from './helpers.ts';

const NO_TAX = { whtRate: 0, exciseRate: 0 };
const kick = () => new Date(Date.now() + 5 * 3600e3).toISOString();
const two = (type: string, line: number, a: [string, number], b: [string, number]) =>
  ({ type, line, outcomes: [{ key: a[0], odds: a[1] }, { key: b[0], odds: b[1] }] });
const x12 = (h: number, d: number, a: number) => ({ type: '1x2', outcomes: [{ key: '1', odds: h }, { key: 'x', odds: d }, { key: '2', odds: a }] });
const fixture = (markets: CanonicalFixture['markets'], extra: Partial<CanonicalFixture> = {}): CanonicalFixture =>
  ({ home: 'Arsenal', away: 'Chelsea', league: 'England Premier League', startTime: kick(), markets, ...extra });
// Prices with a margin: what the model sees must take it out first.
const margin = (fair: number, m = 0.025) => Math.round((fair / (1 + m)) * 1000) / 1000;

describe('the goal model', () => {
  const m = fitGoalModel({ home: 0.48, draw: 0.26, away: 0.26 }, { line: 2.5, over: 0.52 })!;

  it('reproduces what the handicap lines are equal to, and prices both sides with no margin', () => {
    const f = (l: number, s: 'home' | 'away') => fairOddsOf(handicapCoefs(m, l, s));
    expect(f(-0.5, 'home')).toBeCloseTo(1 / 0.48, 3); // home win
    expect(f(0.5, 'away')).toBeCloseTo(1 / 0.26, 3); // the away side gives half a goal: an away win
    expect(f(-0.5, 'away')).toBeCloseTo(1 / 0.52, 3); // draw or away win
    expect(f(0, 'home')).toBeCloseTo((1 - 0.26) / 0.48, 3); // draw no bet
    expect(fairOddsOf(totalCoefs(m, 2.5, 'over'))).toBeCloseTo(1 / 0.52, 3);
    for (const l of [-1.5, -1, -0.75, -0.25, 0, 0.25, 0.75, 1]) {
      expect(1 / f(l, 'home') + 1 / f(l, 'away')).toBeCloseTo(1, 3);
    }
    // A quarter line is half the stake on each neighbour.
    const q = handicapCoefs(m, -0.75, 'home'); const a = handicapCoefs(m, -0.5, 'home'); const b = handicapCoefs(m, -1, 'home');
    expect(q.A).toBeCloseTo((a.A + b.A) / 2, 9);
    expect(q.B).toBeCloseTo((a.B + b.B) / 2, 9);
    // Lines get dearer the more goals they give.
    expect(f(-1.5, 'home')).toBeGreaterThan(f(-1, 'home'));
    expect(f(-1, 'home')).toBeGreaterThan(f(-0.75, 'home'));
    expect(fitGoalModel({ home: 0.48, draw: 0.26, away: 0.26 }, { line: 2.25, over: 0.5 })).toBeNull();
  });

  it('is fitted to the reference\'s prices with the margin taken out, and checked against its own lines', () => {
    const pin = (ah: [number, number, number][]) => fromCanonical([fixture([
      x12(margin(1 / 0.48), margin(1 / 0.26), margin(1 / 0.26)), two('totals', 2.5, ['over', margin(1 / 0.52)], ['under', margin(1 / 0.48)]),
      ...ah.map(([l, h, a]) => two('ah', l, ['home', h], ['away', a])),
    ])], 'pinnacle', 'p')[0]!;
    const model = modelFor(pin([]), 'pinnacle')!;
    expect(model.lambdaHome).toBeGreaterThan(model.lambdaAway);
    // Lines priced as the model prices them (with margin): no gap. A line priced far off: a big gap.
    const f = (l: number, s: 'home' | 'away') => fairOddsOf(handicapCoefs(model, l, s));
    const good = pin([[-1, margin(f(-1, 'home')), margin(f(-1, 'away'))], [-0.25, margin(f(-0.25, 'home')), margin(f(-0.25, 'away'))]]);
    expect(modelGap(model, good, 'pinnacle')).toBeLessThan(0.005);
    const off = pin([[-1, 1.6, 2.4]]);
    expect(modelGap(model, off, 'pinnacle')).toBeGreaterThan(0.1);
    expect(modelFor(fromCanonical([fixture([x12(2, 3.4, 3.6)])], 'pinnacle', 'p')[0]!, 'pinnacle')).toBeNull();
    expect(modelFor(fromCanonical([fixture([x12(2, 3.4, 3.6), two('totals', 2.5, ['over', 1.9], ['under', 1.9])], { sport: 'basketball' })], 'pinnacle', 'p')[0]!, 'pinnacle')).toBeNull();
  });
});

describe('value on handicap lines', () => {
  const pinMarkets = (extra: CanonicalFixture['markets'] = []) => [
    x12(margin(1 / 0.48), margin(1 / 0.26), margin(1 / 0.26)), two('totals', 2.5, ['over', margin(1 / 0.52)], ['under', margin(1 / 0.48)]), ...extra,
  ];
  const model = fitGoalModel({ home: 0.48, draw: 0.26, away: 0.26 }, { line: 2.5, over: 0.52 })!;
  const fair = (l: number, s: 'home' | 'away') => fairOddsOf(handicapCoefs(model, l, s));

  it('judges lines the reference doesn\'t price from the model, with a safety margin, and its own lines directly', () => {
    const fh1 = fair(-1, 'home');
    const fixtures = mergeFixtures([
      fromCanonical([fixture(pinMarkets([two('ah', -0.5, ['home', margin(1 / 0.48)], ['away', margin(1 / 0.52)])]))], 'pinnacle', 'p'),
      fromCanonical([fixture([
        // −1: 9% over the model's fair price (needs 3% + 2% for the model). −0.75: only 4% over: not enough.
        two('ah', -1, ['home', Math.round(fh1 * 1.09 * 100) / 100], ['away', 1.3]),
        two('ah', -0.75, ['home', Math.round(fair(-0.75, 'home') * 1.04 * 100) / 100], ['away', 1.4]),
        // −0.5: Pinnacle's own line, 3.5% over its fair price: enough with no model margin.
        two('ah', -0.5, ['home', Math.round((1 / 0.48) * 1.035 * 100) / 100], ['away', 1.5]),
        two('ah', 3, ['home', 1.01], ['away', 30]),
      ])], 'betika', 'b'),
    ]);
    const picks = asianValue(fixtures, { ...DEFAULT_ASIAN, references: ['pinnacle'], applyTax: false }, ['betika', 'pinnacle'], NO_TAX);
    expect(picks.map((p) => [p.marketKey, p.outcome, p.references![0]])).toEqual(expect.arrayContaining([
      ['ah|fulltime|-1', 'home', 'pinnacle (model)'], ['ah|fulltime|-0.5', 'home', 'pinnacle'],
    ]));
    expect(picks.some((p) => p.marketKey === 'ah|fulltime|-0.75')).toBe(false);
    expect(picks.some((p) => p.marketKey === 'ah|fulltime|3')).toBe(false); // beyond the line limit
    const m1 = picks.find((p) => p.marketKey === 'ah|fulltime|-1')!;
    expect(m1.fairOdds).toBeCloseTo(fh1, 2);
    // A whole line returns the stake on a one-goal win, so 9% over the fair price is less than 9% profit:
    // only the part of the stake that isn't returned earns the edge.
    const { B } = handicapCoefs(model, -1, 'home');
    expect(B).toBeGreaterThan(0.1);
    expect(m1.evPct).toBeCloseTo(((Math.round(fh1 * 1.09 * 100) / 100) / fh1 - 1) * (1 - B) * 100, 1);
  });

  it('drops the model for a match whose reference lines it doesn\'t fit, and works with tax', () => {
    const fixtures = mergeFixtures([
      fromCanonical([fixture(pinMarkets([two('ah', -0.25, ['home', 1.4], ['away', 2.9])]))], 'pinnacle', 'p'),
      fromCanonical([fixture([two('ah', -1, ['home', Math.round(fair(-1, 'home') * 1.2 * 100) / 100], ['away', 1.3])])], 'betika', 'b'),
    ]);
    expect(asianValue(fixtures, { ...DEFAULT_ASIAN, references: ['pinnacle'], applyTax: false }, ['betika', 'pinnacle'], NO_TAX)).toEqual([]);
    const ok = mergeFixtures([
      fromCanonical([fixture(pinMarkets())], 'pinnacle', 'p'),
      fromCanonical([fixture([two('ah', -1, ['home', Math.round(fair(-1, 'home') * 1.2 * 100) / 100], ['away', 1.3])])], 'betika', 'b'),
    ]);
    const plain = asianValue(ok, { ...DEFAULT_ASIAN, references: ['pinnacle'], applyTax: false }, ['betika', 'pinnacle'], NO_TAX)[0]!;
    const taxed = asianValue(ok, { ...DEFAULT_ASIAN, references: ['pinnacle'], applyTax: true }, ['betika', 'pinnacle'], { whtRate: 0.1, exciseRate: 0 })[0]!;
    expect(taxed.evPct!).toBeLessThan(plain.evPct!);
  });
});

describe('equivalent markets in surebets', () => {
  const books = () => mergeFixtures([
    // Betika: home win 2.30 (1X2). SportPesa: handicap −0.5 away (draw or Chelsea) 1.90. 1/2.3 + 1/1.9 < 1.
    fromCanonical([fixture([x12(2.3, 3.3, 3.2)])], 'betika', 'b'),
    fromCanonical([fixture([two('ah', -0.5, ['home', 2.0], ['away', 1.9])])], 'sportpesa', 's'),
  ]);

  it('pairs a 1X2 home win with handicap −0.5, and bets each leg on the market it came from', () => {
    const sure = findSurebets(books());
    const s = sure.find((x) => x.marketKey === 'ah|fulltime|-0.5')!;
    expect(s.legs).toEqual([
      expect.objectContaining({ outcome: 'home', bookId: 'betika', odds: 2.3, via: { marketKey: '1x2|fulltime|0', marketType: '1x2', line: 0, outcome: '1' } }),
      expect.objectContaining({ outcome: 'away', bookId: 'sportpesa', odds: 1.9 }),
    ]);
    expect(s.legs[1]!.via).toBeUndefined();
    expect(findSurebets(books(), { equivalents: false }).some((x) => x.marketKey === 'ah|fulltime|-0.5')).toBe(false);
    // The arb scan too, and its orders carry the real market.
    const arbs = arb(books(), { minEdgePct: 1, totalStakeKes: 1000, applyTax: false, maxLegOdds: 10 }, ['betika', 'sportpesa'], NO_TAX);
    const a = arbs.find((x) => x.marketKey === 'ah|fulltime|-0.5')!;
    const orders = toBets({ mode: 'arb', arbs: [a] }, () => 0);
    expect(orders.map((o) => [o.bookId, o.marketKey, o.marketType, o.outcome])).toEqual([
      ['betika', '1x2|fulltime|0', '1x2', '1'], ['sportpesa', 'ah|fulltime|-0.5', 'ah', 'away']]);
  });

  it('keeps a bookmaker\'s own better handicap price, and leaves other sports alone', () => {
    const [fx] = withEquivalents(mergeFixtures([fromCanonical([fixture([x12(2.3, 3.3, 3.2), two('ah', -0.5, ['home', 2.35], ['away', 1.6]),
      { type: 'dnb', outcomes: [{ key: '1', odds: 1.7 }, { key: '2', odds: 2.4 }] }])], 'betika', 'b')]));
    const mk = fx!.books.betika!.markets;
    expect(mk['ah|fulltime|-0.5']!.outcomes.home).toMatchObject({ odds: 2.35 });
    expect(mk['ah|fulltime|-0.5']!.outcomes.home!.via).toBeUndefined();
    expect(mk['ah|fulltime|0.5']!.outcomes.away).toMatchObject({ odds: 3.2, via: { marketKey: '1x2|fulltime|0', outcome: '2' } });
    expect(mk['ah|fulltime|0']!.outcomes).toMatchObject({ home: { odds: 1.7, via: { marketType: 'dnb' } }, away: { odds: 2.4 } });
    const bb = mergeFixtures([fromCanonical([fixture([x12(1.5, 15, 2.9)], { sport: 'basketball' })], 'betika', 'b')]);
    expect(withEquivalents(bb)[0]).toBe(bb[0]);
  });

  it('places the 1X2 leg of a mixed surebet on the 1X2 market, end to end', async () => {
    const t = await makeApp();
    const u = await registerUser(t, '0788200001');
    giveBotTokens(t.db, u.userId);
    const api = (method: string, url: string, payload?: unknown) => t.app.inject({ method: method as 'GET', url: `/api/v1${url}`, headers: { authorization: `Bearer ${u.token}` }, payload: payload as object });
    const { token } = (await api('POST', '/bot/agents', { name: 'pc' })).json();
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      const r = await t.app.inject({ method: init?.method as 'POST', url: new URL(String(url)).pathname, headers: init?.headers as Record<string, string>, payload: init?.body as string });
      return new Response(r.body, { status: r.statusCode, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    const at = kick();
    const placed: { bookId: string; marketType: string; outcome: string; line: number }[] = [];
    const book = (id: string, markets: CanonicalFixture['markets']) => ({
      ...mockAdapter(id),
      readOdds: async () => [{ home: 'Arsenal', away: 'Chelsea', league: 'EPL', startTime: at, markets }],
      placeBet: async (b: { betId: number; bookId: string; marketType: string; outcome: string; line: number }) => { placed.push({ bookId: b.bookId, marketType: b.marketType, outcome: b.outcome, line: b.line }); return { reference: `R${b.betId}` }; },
    });
    const agent = new Agent({ url: 'http://site.test', token, adapters: [book('betika', [x12(2.3, 3.3, 3.2)]), book('sportpesa', [two('ah', -0.5, ['home', 2.0], ['away', 1.9])])],
      maxStakeKes: 1000, fetchImpl, log: () => {} });
    await agent.hello();
    await agent.pushOdds();
    for (const b of ['betika', 'sportpesa']) await api('PUT', `/bot/books/${b}`, { enabled: true });
    await api('PUT', '/bot/settings', { mode: 'arb', dryRun: false, strategies: { arb: { applyTax: false, totalStakeKes: 1000 } }, staking: { fitBalances: false } });
    const scan = (await api('POST', '/bot/scan')).json();
    expect(scan.result.arbs.map((a: { marketKey: string }) => a.marketKey)).toContain('ah|fulltime|-0.5');
    await api('POST', `/bot/scans/${scan.scanId}/golive`, { confirm: true });
    while (await agent.step()) { /* place */ }
    expect(placed).toEqual(expect.arrayContaining([{ bookId: 'betika', marketType: '1x2', outcome: '1', line: 0 }, { bookId: 'sportpesa', marketType: 'ah', outcome: 'away', line: -0.5 }]));
    // The journal records what was really bet, so it settles on the right market.
    expect(all(t.db, "SELECT book_id, market, pick FROM mb_journal ORDER BY book_id")).toEqual([
      { book_id: 'betika', market: '1x2|fulltime|0', pick: '1' }, { book_id: 'sportpesa', market: 'ah|fulltime|-0.5', pick: 'away' }]);
  });

  it('takes the new mode and its settings', async () => {
    const t = await makeApp();
    const u = await registerUser(t, '0788200002');
    const api = (method: string, url: string, payload?: unknown) => t.app.inject({ method: method as 'GET', url: `/api/v1${url}`, headers: { authorization: `Bearer ${u.token}` }, payload: payload as object });
    expect((await api('GET', '/bot')).json().settings.strategies.asian).toMatchObject({ references: ['pinnacle', 'bet365'], minEvPct: 3, modelExtraEvPct: 2, maxLine: 2.5 });
    expect((await api('PUT', '/bot/settings', { mode: 'asian', strategies: { asian: { minEvPct: 4, totals: false } } })).json().settings).toMatchObject({ mode: 'asian', strategies: { asian: { minEvPct: 4, totals: false } } });
    expect((await api('PUT', '/bot/settings', { strategies: { asian: { references: ['betika'] } } })).statusCode).toBe(400);
  });
});
