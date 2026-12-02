import { describe, expect, it } from 'vitest';
import { firstActiveOutcome, fund, makeApp, registerUser } from './helpers.ts';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

describe('share codes for placed bets', () => {
  it('gives a placed bet one code that loads the same selections for anyone, without the stake', async () => {
    const t = await makeApp();
    const me = await registerUser(t, '0712345678');
    const friend = await registerUser(t, '0722222222');
    fund(t.db, me.userId, 500);
    const a = firstActiveOutcome(t.db);
    const b = firstActiveOutcome(t.db, '1X2', [a.match_id]);
    const placed = await t.app.inject({
      method: 'POST', url: '/api/v1/bets', headers: auth(me.token),
      payload: { selections: [{ outcomeId: a.id, odds: a.odds }, { outcomeId: b.id, odds: b.odds }], stake: 200, idempotencyKey: 'share-test-0001' },
    });
    const bet = placed.json().bet;
    expect(bet.shareCode).toBeNull();

    const s1 = await t.app.inject({ method: 'POST', url: `/api/v1/bets/${bet.id}/share`, headers: auth(me.token) });
    const code = s1.json().code as string;
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{7}$/); // no 0/O, 1/I/L look-alikes
    // The same bet always keeps the same code, and the bet shows it.
    expect((await t.app.inject({ method: 'POST', url: `/api/v1/bets/${bet.id}/share`, headers: auth(me.token) })).json().code).toBe(code);
    expect((await t.app.inject({ url: `/api/v1/bets/${bet.id}`, headers: auth(me.token) })).json().bet.shareCode).toBe(code);

    // Anyone (even logged out) loads the selections by code, in any letter case.
    const loaded = (await t.app.inject({ url: `/api/v1/share/${code.toLowerCase()}` })).json().selections;
    expect(loaded.map((s: { outcomeId: number }) => s.outcomeId).sort()).toEqual([a.id, b.id].sort());
    expect(loaded.every((s: { available: boolean }) => s.available)).toBe(true);
    expect(JSON.stringify(loaded)).not.toMatch(/stake|payout|phone|0712345678/);

    // Nobody else can make (or read) a code for my bet.
    expect((await t.app.inject({ method: 'POST', url: `/api/v1/bets/${bet.id}/share`, headers: auth(friend.token) })).statusCode).toBe(404);
    expect((await t.app.inject({ url: '/api/v1/share/NOPE234' })).statusCode).toBe(404);
  });
});
