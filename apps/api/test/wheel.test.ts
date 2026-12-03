import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { balance } from '../src/services/wallet.ts';
import { updateSettings } from '../src/services/settings.ts';
import { gameFloats } from '../src/services/casino.ts';
import { WHEEL_BASE, WHEEL_SEGMENTS, wheelIndex, wheelSegments, type WheelRisk } from '../../../packages/shared/casino.ts';
import { fund, makeApp, registerUser } from './helpers.ts';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const RISKS: WheelRisk[] = ['low', 'medium', 'high'];

describe('Spin & Win maths', () => {
  it('every wheel pays back the stake on average before the edge, and about 97% after it', () => {
    for (const r of RISKS) {
      expect(WHEEL_BASE[r]).toHaveLength(WHEEL_SEGMENTS);
      expect(WHEEL_BASE[r].reduce((a, m) => a + m, 0)).toBeCloseTo(WHEEL_SEGMENTS, 9);
      const rtp = wheelSegments(r, 0.03).reduce((a, m) => a + m, 0) / WHEEL_SEGMENTS;
      expect(rtp).toBeGreaterThan(0.96);
      expect(rtp).toBeLessThanOrEqual(0.97);
    }
    expect(wheelSegments('high', 0.03)).toContain(9.7);
  });

  it('lands on every segment about equally often (no hidden weighting)', () => {
    const hits = new Array(WHEEL_SEGMENTS).fill(0);
    const n = 40_000;
    for (let i = 0; i < n; i++) hits[wheelIndex(gameFloats('server-seed', 'client', i, 1)[0]!)]++;
    for (const h of hits) expect(Math.abs(h / n - 1 / WHEEL_SEGMENTS)).toBeLessThan(0.006);
  });
});

describe('Spin & Win game', () => {
  it('takes the stake, pays the segment it lands on, and the revealed seed reproduces every spin', async () => {
    const t = await makeApp();
    const u = await registerUser(t);
    fund(t.db, u.userId, 1000);
    updateSettings(t.db, { casinoEdge: 0.03 });
    const seed = (await t.app.inject({ url: '/api/v1/casino/seed', headers: auth(u.token) })).json();
    const spins: { segment: number; nonce: number; status: string; multiplier: number; payout: number; risk: WheelRisk }[] = [];
    for (let i = 0; i < 9; i++) {
      const risk = RISKS[i % 3]!;
      const res = await t.app.inject({ method: 'POST', url: '/api/v1/casino/wheel', headers: auth(u.token), payload: { stake: 20, risk } });
      expect(res.statusCode).toBe(200);
      const r = res.json().round;
      expect(r.game).toBe('wheel');
      expect(r.wheel.segments).toEqual(wheelSegments(risk, 0.03));
      expect(r.multiplier).toBe(r.wheel.segments[r.wheel.segment]);
      expect(r.status).toBe(r.multiplier > 0 ? 'won' : 'lost');
      spins.push({ segment: r.wheel.segment, nonce: r.fairness.nonce, status: r.status, multiplier: r.multiplier, payout: r.payout, risk });
    }
    const paid = spins.reduce((a, s) => a + s.payout, 0);
    expect(balance(t.db, u.userId)).toBe(1000 * 100 - 9 * 2000 + paid);
    expect((await t.app.inject({ method: 'POST', url: '/api/v1/casino/wheel', headers: auth(u.token), payload: { stake: 20, risk: 'crazy' } })).statusCode).toBe(400);
    expect((await t.app.inject({ method: 'POST', url: '/api/v1/casino/wheel', headers: auth(u.token), payload: { stake: 5, risk: 'low' } })).statusCode).toBe(400);

    const rot = (await t.app.inject({ method: 'POST', url: '/api/v1/casino/seed/rotate', headers: auth(u.token), payload: {} })).json();
    expect(createHash('sha256').update(rot.previous.serverSeed).digest('hex')).toBe(seed.serverHash);
    for (const s of spins) expect(wheelIndex(gameFloats(rot.previous.serverSeed, seed.clientSeed, s.nonce, 1)[0]!)).toBe(s.segment);

    const hist = (await t.app.inject({ url: '/api/v1/casino/history', headers: auth(u.token) })).json().items;
    expect(hist[0].game).toBe('wheel');
    expect(hist[0].fairness.serverSeed).toBe(rot.previous.serverSeed);
  });
});
