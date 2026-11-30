import { describe, expect, it } from 'vitest';
import { one } from '../src/db.ts';
import { fund, makeApp, registerUser } from './helpers.ts';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

describe('popular bets', () => {
  it('shows labelled favourites before anyone has bet, then the most backed picks', async () => {
    const t = await makeApp();
    const before = (await t.app.inject({ url: '/api/v1/popular' })).json().picks;
    expect(before.length).toBeGreaterThan(0);
    expect(before.every((p: { backers: number | null }) => p.backers === null)).toBe(true);
    expect(new Set(before.map((p: { matchId: number }) => p.matchId)).size).toBe(before.length); // one pick per match

    // Back the draw in an upcoming match: it should lead the list with one backer.
    const o = one(
      t.db,
      `SELECT o.id, o.odds, m.id AS match_id FROM outcomes o JOIN markets mk ON mk.id = o.market_id JOIN matches m ON m.id = o.match_id
        WHERE mk.code = '1X2' AND o.code = 'X' AND o.status = 'active' AND m.status = 'upcoming' LIMIT 1`,
    )!;
    const { token, userId } = await registerUser(t);
    fund(t.db, userId, 500);
    const r = await t.app.inject({
      method: 'POST', url: '/api/v1/bets', headers: auth(token),
      payload: { selections: [{ outcomeId: o.id, odds: o.odds }], stake: 100, idempotencyKey: 'popular-test-1' },
    });
    expect(r.statusCode).toBe(201);

    const after = (await t.app.inject({ url: '/api/v1/popular' })).json().picks;
    expect(after[0]).toMatchObject({ outcomeId: o.id, matchId: o.match_id, pick: 'Draw', backers: 1 });
  });
});
