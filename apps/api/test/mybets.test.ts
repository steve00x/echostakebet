import { describe, expect, it } from 'vitest';
import { firstActiveOutcome, fund, makeApp, registerUser } from './helpers.ts';

describe('my bets list', () => {
  it('open bets carry their legs with scores so the list can show progress', async () => {
    const t = await makeApp();
    const p = await registerUser(t);
    fund(t.db, p.userId, 1000);
    const a = firstActiveOutcome(t.db);
    const b = firstActiveOutcome(t.db, '1X2', [a.match_id]);
    const headers = { authorization: `Bearer ${p.token}` };
    const placed = await t.app.inject({
      method: 'POST', url: '/api/v1/bets', headers,
      payload: { selections: [{ outcomeId: a.id, odds: a.odds }, { outcomeId: b.id, odds: b.odds }], stake: 100, idempotencyKey: 'mybets-1', acceptOddsChanges: true },
    });
    expect(placed.statusCode).toBe(201);

    const open = (await t.app.inject({ method: 'GET', url: '/api/v1/bets?status=open', headers })).json().bets;
    expect(open).toHaveLength(1);
    expect(open[0].selections).toHaveLength(2);
    expect(open[0].selections[0]).toMatchObject({ matchId: a.match_id, status: 'open', homeScore: expect.any(Number), awayScore: expect.any(Number), pick: expect.any(String) });
    expect(open[0].selections[0]).not.toHaveProperty('currentOdds');
  });
});
