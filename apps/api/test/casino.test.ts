import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { balance } from '../src/services/wallet.ts';
import { updateSettings } from '../src/services/settings.ts';
import { gameFloats } from '../src/services/casino.ts';
import { diceMultiplier, diceRoll, minePositions, minesMultiplier } from '../../../packages/shared/casino.ts';
import { fund, makeApp, registerUser } from './helpers.ts';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

describe('casino maths', () => {
  it('prices dice and mines with the house edge', () => {
    expect(diceMultiplier(50, false, 0.03)).toBe(1.94);
    expect(diceMultiplier(90, true, 0.03)).toBe(9.7);
    expect(minesMultiplier(1, 1, 0.03)).toBeCloseTo(0.97 * 25 / 24, 3);
    expect(minesMultiplier(2, 3, 0)).toBeCloseTo((25 / 22) * (24 / 21), 3);
    const pos = minePositions(gameFloats('s', 'c', 0, 25), 5);
    expect(new Set(pos).size).toBe(5);
    expect(pos.every((p) => p >= 0 && p < 25)).toBe(true);
  });

  it('dice returns about 97% over many rolls (fair, no hidden bias)', () => {
    let ret = 0;
    const n = 20_000;
    for (let i = 0; i < n; i++) {
      const roll = diceRoll(gameFloats('server-seed', 'client', i, 1)[0]!);
      if (roll < 50) ret += diceMultiplier(50, false, 0.03);
    }
    expect(ret / n).toBeGreaterThan(0.94);
    expect(ret / n).toBeLessThan(1.0);
  });
});

describe('casino games', () => {
  it('plays dice, and the revealed seed reproduces every roll', async () => {
    const t = await makeApp();
    const u = await registerUser(t);
    fund(t.db, u.userId, 1000);
    updateSettings(t.db, { casinoEdge: 0.03 });
    const seed = (await t.app.inject({ url: '/api/v1/casino/seed', headers: auth(u.token) })).json();
    const rolls: { roll: number; nonce: number; status: string; payout: number }[] = [];
    for (let i = 0; i < 5; i++) {
      const r = (await t.app.inject({ method: 'POST', url: '/api/v1/casino/dice', headers: auth(u.token), payload: { stake: 20, target: 50, over: false } })).json().round;
      expect(r.fairness.serverSeed).toBeNull();
      rolls.push({ roll: r.dice.roll, nonce: r.fairness.nonce, status: r.status, payout: r.payout });
    }
    const paid = rolls.reduce((a, r) => a + r.payout, 0);
    expect(balance(t.db, u.userId)).toBe(1000 * 100 - 5 * 2000 + paid);
    expect(rolls.every((r) => (r.roll < 50) === (r.status === 'won'))).toBe(true);
    // Bad target.
    expect((await t.app.inject({ method: 'POST', url: '/api/v1/casino/dice', headers: auth(u.token), payload: { stake: 20, target: 99.5, over: false } })).statusCode).toBe(400);

    const rot = (await t.app.inject({ method: 'POST', url: '/api/v1/casino/seed/rotate', headers: auth(u.token), payload: { clientSeed: 'my-lucky-seed' } })).json();
    expect(createHash('sha256').update(rot.previous.serverSeed).digest('hex')).toBe(seed.serverHash);
    for (const r of rolls) expect(diceRoll(gameFloats(rot.previous.serverSeed, seed.clientSeed, r.nonce, 1)[0]!)).toBe(r.roll);
    expect(rot.current.clientSeed).toBe('my-lucky-seed');
    expect(rot.current.nonce).toBe(0);
  });

  it('plays mines: hides mines while playing, pays on cash-out and loses on a mine', async () => {
    const t = await makeApp();
    const u = await registerUser(t);
    fund(t.db, u.userId, 1000);
    const h = auth(u.token);
    const start = (await t.app.inject({ method: 'POST', url: '/api/v1/casino/mines/start', headers: h, payload: { stake: 100, mines: 3 } })).json().round;
    expect(start.mines.mines).toBeNull();
    expect((await t.app.inject({ method: 'POST', url: '/api/v1/casino/mines/start', headers: h, payload: { stake: 100, mines: 3 } })).json().error.code).toBe('GAME_IN_PROGRESS');
    expect((await t.app.inject({ method: 'POST', url: '/api/v1/casino/seed/rotate', headers: h, payload: {} })).json().error.code).toBe('GAME_IN_PROGRESS');

    // Work out the mines from the server (test only) and open two safe tiles.
    const { one } = await import('../src/db.ts');
    const mines = JSON.parse(one(t.db, 'SELECT state FROM casino_rounds WHERE id = ?', start.id)!.state).mines as number[];
    const safe = Array.from({ length: 25 }, (_, i) => i).filter((i) => !mines.includes(i));
    await t.app.inject({ method: 'POST', url: '/api/v1/casino/mines/reveal', headers: h, payload: { tile: safe[0] } });
    const two = (await t.app.inject({ method: 'POST', url: '/api/v1/casino/mines/reveal', headers: h, payload: { tile: safe[1] } })).json().round;
    expect(two.mines.revealed).toHaveLength(2);
    const cash = (await t.app.inject({ method: 'POST', url: '/api/v1/casino/mines/cashout', headers: h })).json();
    expect(cash.round.status).toBe('won');
    expect(cash.round.multiplier).toBe(minesMultiplier(2, 3, 0.03));
    expect(cash.round.mines.mines).toEqual(mines); // shown once finished

    // A new game; step on a mine.
    const g2 = (await t.app.inject({ method: 'POST', url: '/api/v1/casino/mines/start', headers: h, payload: { stake: 50, mines: 24 } })).json().round;
    const m2 = JSON.parse(one(t.db, 'SELECT state FROM casino_rounds WHERE id = ?', g2.id)!.state).mines as number[];
    const boom = (await t.app.inject({ method: 'POST', url: '/api/v1/casino/mines/reveal', headers: h, payload: { tile: m2[0] } })).json().round;
    expect(boom.status).toBe('lost');
    expect(boom.payout).toBe(0);
    expect(boom.mines.hit).toBe(m2[0]);
    const hist = (await t.app.inject({ url: '/api/v1/casino/history', headers: h })).json().items;
    expect(hist).toHaveLength(2);
  });
});
