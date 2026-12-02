import { describe, expect, it } from 'vitest';
import { createHmac, randomBytes } from 'node:crypto';
import { all, one, run } from '../src/db.ts';
import { balance } from '../src/services/wallet.ts';
import { updateSettings } from '../src/services/settings.ts';
import { crashPointFromSeed } from '../src/services/crash.ts';
import { CRASH_HMAC_MESSAGE, crashPointFromHmacHex, msForMultiplier } from '../../../packages/shared/crash.ts';
import { fund, makeApp, registerUser } from './helpers.ts';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

/** Starts a round with a fixed crash point (for tests) and returns its start time. */
async function round(t: Awaited<ReturnType<typeof makeApp>>, crashPoint: number) {
  t.crash.newRound(Date.now());
  run(t.db, 'UPDATE crash_rounds SET crash_point = ? WHERE id = ?', crashPoint, t.crash.round!.id);
  t.crash.round!.crash_point = crashPoint;
  return t.crash.round!;
}
const fly = (t: Awaited<ReturnType<typeof makeApp>>, start: number, toMultiplier: number) => {
  // Step through the flight like the 100 ms server loop does.
  const end = start + Math.ceil(msForMultiplier(toMultiplier));
  for (let at = start; at <= end; at += 100) t.crash.tick(at);
  t.crash.tick(end);
};

describe('crash house edge', () => {
  it('new rounds use the edge from Settings (6%), saved with the round, and verify the same way in the browser', async () => {
    const t = await makeApp();
    t.crash.newRound(Date.now());
    const r = one(t.db, 'SELECT * FROM crash_rounds WHERE id = ?', t.crash.round!.id)!;
    expect(r.edge).toBe(0.06);
    const hmac = createHmac('sha256', r.server_seed).update(CRASH_HMAC_MESSAGE).digest('hex');
    expect(crashPointFromHmacHex(hmac, 0.06)).toBe(r.crash_point);
    expect(t.crash.state().houseEdge).toBe(0.06);
    // The crash point is hidden until the round crashes.
    expect(t.crash.state()).toMatchObject({ crashPoint: null, serverSeed: null });
    expect(t.crash.roundInfo(r.id)).toMatchObject({ crashPoint: null, serverSeed: null, houseEdge: 0.06 });
  });

  it('over many rounds a 6% edge returns about 94% and crashes instantly about 6% of the time', () => {
    const N = 40_000;
    let instant = 0;
    let atTwo = 0;
    for (let i = 0; i < N; i++) {
      const cp = crashPointFromSeed(randomBytes(32).toString('hex'), 0.06);
      if (cp < 1.01) instant++;
      if (cp >= 2) atTwo++;
    }
    // A player always cashing out at 2x wins with probability ~0.47 -> returns ~94%.
    expect(atTwo / N).toBeGreaterThan(0.455);
    expect(atTwo / N).toBeLessThan(0.485);
    expect(instant / N).toBeGreaterThan(0.05);
    expect(instant / N).toBeLessThan(0.075);
  });
});

describe('crash payout limits', () => {
  it('a bet cashes out by itself when it reaches the max win (KES 50,000)', async () => {
    const t = await makeApp();
    const p = await registerUser(t);
    fund(t.db, p.userId, 20_000);
    const r = await round(t, 900);
    await t.app.inject({ method: 'POST', url: '/api/v1/crash/bets', headers: auth(p.token), payload: { stake: 20_000, autoCashout: null } });
    t.crash.tick(r.betting_ends_at);
    fly(t, r.started_at, 5);
    const b = one(t.db, 'SELECT * FROM crash_bets WHERE user_id = ?', p.userId)!;
    expect(b.status).toBe('cashed_out');
    expect(b.payout).toBeLessThanOrEqual(5_000_000);
    expect(b.payout).toBeGreaterThan(4_990_000); // cashed out right where it reached KES 50,000
    expect(b.cashout_at).toBeLessThan(5);
    expect(balance(t.db, p.userId)).toBe(b.payout);
  });

  it('the whole round pays at most KES 200,000: everyone still flying cashes out when it is reached', async () => {
    const t = await makeApp();
    updateSettings(t.db, { crashMaxWinKes: 0 }); // only the round limit in this test
    const players = [];
    for (let i = 0; i < 6; i++) {
      const p = await registerUser(t, `07120000${10 + i}`);
      fund(t.db, p.userId, 20_000);
      players.push(p);
    }
    const r = await round(t, 900);
    for (const p of players) await t.app.inject({ method: 'POST', url: '/api/v1/crash/bets', headers: auth(p.token), payload: { stake: 20_000, autoCashout: null } });
    t.crash.tick(r.betting_ends_at);
    fly(t, r.started_at, 4);
    const bets = all(t.db, 'SELECT * FROM crash_bets WHERE round_id = ?', r.id);
    const total = bets.reduce((s, b) => s + Number(b.payout), 0);
    expect(bets.every((b) => b.status === 'cashed_out')).toBe(true);
    expect(total).toBeLessThanOrEqual(20_000_000);
    expect(total).toBeGreaterThan(19_500_000);
    const cappedAt = one(t.db, 'SELECT capped_at FROM crash_rounds WHERE id = ?', r.id)!.capped_at;
    expect(new Set(bets.map((b) => b.cashout_at))).toEqual(new Set([cappedAt]));
    expect(t.crash.roundInfo(r.id)!.cappedAt).toBe(cappedAt);
  });

  it('a manual cash-out between two checks can never pass the limits', async () => {
    const t = await makeApp();
    const p = await registerUser(t);
    fund(t.db, p.userId, 20_000);
    const r = await round(t, 900);
    await t.app.inject({ method: 'POST', url: '/api/v1/crash/bets', headers: auth(p.token), payload: { stake: 20_000, autoCashout: null } });
    t.crash.tick(r.betting_ends_at);
    // Jump straight to 10x without the loop running, then cash out by hand.
    t.crash.cashout(p.userId, 0, r.started_at + Math.ceil(msForMultiplier(10)));
    expect(one(t.db, 'SELECT payout FROM crash_bets WHERE user_id = ?', p.userId)!.payout).toBe(5_000_000);
  });

  it('small bets are unaffected and the crash still decides', async () => {
    const t = await makeApp();
    const p = await registerUser(t);
    fund(t.db, p.userId, 100);
    const r = await round(t, 2.5);
    await t.app.inject({ method: 'POST', url: '/api/v1/crash/bets', headers: auth(p.token), payload: { stake: 100, autoCashout: 2 } });
    t.crash.tick(r.betting_ends_at);
    fly(t, r.started_at, 3);
    const b = one(t.db, 'SELECT * FROM crash_bets WHERE user_id = ?', p.userId)!;
    expect(b).toMatchObject({ status: 'cashed_out', cashout_at: 2 });
    expect(t.crash.phase).toBe('crashed');
  });
});
