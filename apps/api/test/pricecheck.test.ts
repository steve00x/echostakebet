import { describe, expect, it } from 'vitest';
import { all, one, openDb, run } from '../src/db.ts';
import { seed } from '../src/services/engine.ts';
import { FEED_LEAGUES, applyOddsEvents, ensureFeedCompetitions } from '../src/services/feed.ts';
import { priceCheck, sharpProb } from '../src/services/pricecheck.ts';
import type { OddsApiOddsEvent } from '../src/lib/oddsapi.ts';
import { makeApp, registerUser } from './helpers.ts';

const HOUR = 3600_000;
const EPL = FEED_LEAGUES.find((l) => l.key === 'soccer_epl')!;
const book = (key: string, h: number, d: number, a: number, over = 1.9, under = 1.9) => ({
  key, title: key, last_update: new Date().toISOString(),
  markets: [
    { key: 'h2h', outcomes: [{ name: 'Home FC', price: h }, { name: 'Draw', price: d }, { name: 'Away FC', price: a }] },
    { key: 'totals', outcomes: [{ name: 'Over', price: over, point: 2.5 }, { name: 'Under', price: under, point: 2.5 }] },
  ],
});
const event = (id: string, books: ReturnType<typeof book>[]): OddsApiOddsEvent => ({
  id, sport_key: 'soccer_epl', commence_time: new Date(Date.now() + 3 * HOUR).toISOString(), home_team: 'Home FC', away_team: 'Away FC', bookmakers: books,
});
function world() {
  const db = openDb(':memory:');
  seed(db, Date.now(), Math.random, 'oddsapi');
  const epl = ensureFeedCompetitions(db, [EPL]).get(EPL.key)!;
  return { db, epl };
}
const odd = (db: ReturnType<typeof openDb>, matchId: number, market: string, code: string) =>
  one(db, 'SELECT o.id, o.odds FROM outcomes o JOIN markets mk ON mk.id = o.market_id WHERE o.match_id = ? AND mk.code = ? AND o.code = ?', matchId, market, code)!;

describe('price check', () => {
  it('the sharp fair probability of our outcomes: 1X2, double chance, totals at the same line only', () => {
    const sharp = { h2h: { 1: 0.5, X: 0.25, 2: 0.25 }, totals: { line: 2.5, over: 0.55, under: 0.45 } };
    expect(sharpProb(sharp, '1X2', '1', null)).toBe(0.5);
    expect(sharpProb(sharp, 'DC', '1X', null)).toBe(0.75);
    expect(sharpProb(sharp, 'OU', 'over', 2.5)).toBe(0.55);
    expect(sharpProb(sharp, 'OU', 'over', 3.5)).toBeNull();
  });

  it('flags an EchoStake price above Pinnacle\'s fair price (the books\' average disagreed with the sharp book)', () => {
    const { db, epl } = world();
    // the other books make Home 2.30; Pinnacle has Home much shorter (about 1.85 fair)
    applyOddsEvents(db, epl, [event('e1', [book('pinnacle', 1.9, 3.8, 4.6), book('a', 2.5, 3.3, 2.9), book('b', 2.5, 3.3, 2.9), book('c', 2.5, 3.3, 2.9)])], Date.now());
    const m = one(db, "SELECT id, sharp, priced_at FROM matches WHERE external_id = 'e1'")!;
    expect(JSON.parse(m.sharp as string).h2h['1']).toBeGreaterThan(0.5);
    expect(m.priced_at).toBeGreaterThan(0);
    const r = priceCheck(db);
    const home = r.beatable.find((b) => b.matchId === m.id && b.market === '1X2' && b.outcome === '1');
    expect(home).toBeTruthy();
    expect(home!.edge).toBeGreaterThan(0);
    expect(home!.odds).toBe(odd(db, m.id as number, '1X2', '1').odds);
    // a match with no Pinnacle price is never flagged on this check
    applyOddsEvents(db, epl, [event('e2', [book('a', 2.5, 3.3, 2.9)])], Date.now());
    const m2 = one(db, "SELECT id, sharp FROM matches WHERE external_id = 'e2'")!;
    expect(m2.sharp).toBeNull();
    expect(priceCheck(db).beatable.some((b) => b.matchId === m2.id)).toBe(false);
  });

  it('flags a real match kicking off soon whose odds are hours old, and a market adding up to under 100%', () => {
    const { db, epl } = world();
    applyOddsEvents(db, epl, [event('e1', [book('pinnacle', 2.0, 3.5, 4.0), book('a', 2.0, 3.5, 4.0)])], Date.now());
    const m = one(db, "SELECT id FROM matches WHERE external_id = 'e1'")!;
    expect(priceCheck(db).stale.some((s) => s.matchId === m.id)).toBe(false);
    run(db, 'UPDATE matches SET priced_at = ? WHERE id = ?', Date.now() - 7 * HOUR, m.id);
    expect(priceCheck(db).stale.find((s) => s.matchId === m.id)).toMatchObject({ openBets: 0 });

    // someone set 1X2 prices that add up to under 100%
    for (const [code, o] of [['1', 3.2], ['X', 3.6], ['2', 3.4]] as const) run(db, 'UPDATE outcomes SET odds = ? WHERE id = ?', o, odd(db, m.id as number, '1X2', code).id);
    const u = priceCheck(db).underround.find((x) => x.matchId === m.id && x.market === '1X2');
    expect(u).toBeTruthy();
    expect(u!.sureProfit).toBeGreaterThan(0);
    // ...not once the match is suspended
    run(db, 'UPDATE matches SET suspended_until = ? WHERE id = ?', Date.now() + HOUR, m.id);
    expect(priceCheck(db).underround.some((x) => x.matchId === m.id)).toBe(false);
    expect(all(db, 'SELECT 1 FROM matches').length).toBeGreaterThan(0);
  });

  it('admin only (risk)', async () => {
    const t = await makeApp();
    const u = await registerUser(t);
    const res = await t.app.inject({ method: 'GET', url: '/api/v1/admin/risk/price-check', headers: { authorization: `Bearer ${u.token}` } });
    expect(res.statusCode).toBe(403);
    run(t.db, "UPDATE users SET role = 'admin', admin_role = 'trader' WHERE id = ?", u.userId);
    const ok = await t.app.inject({ method: 'GET', url: '/api/v1/admin/risk/price-check', headers: { authorization: `Bearer ${u.token}` } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ sharpBook: 'pinnacle', beatable: expect.any(Array), stale: expect.any(Array), underround: expect.any(Array) });
  });
});
