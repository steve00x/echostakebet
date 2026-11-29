import { describe, expect, it } from 'vitest';
import { one, run } from '../src/db.ts';
import { balance } from '../src/services/wallet.ts';
import { firstActiveOutcome, fund, makeApp, registerUser } from './helpers.ts';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

async function setup() {
  const t = await makeApp();
  const admin = await registerUser(t, '0700000001');
  run(t.db, "UPDATE users SET role = 'admin' WHERE id = ?", admin.userId);
  const player = await registerUser(t, '0711111111');
  return { t, admin, player };
}

describe('admin API', () => {
  it('rejects non-admins and anonymous callers', async () => {
    const { t, player } = await setup();
    expect((await t.app.inject('/api/v1/admin/overview')).statusCode).toBe(401);
    const r = await t.app.inject({ url: '/api/v1/admin/overview', headers: auth(player.token) });
    expect(r.statusCode).toBe(403);
    expect((await t.app.inject({ method: 'POST', url: `/api/v1/admin/users/${player.userId}/adjust`, headers: auth(player.token), payload: { amount: 100, reason: 'nope' } })).statusCode).toBe(403);
  });

  it('reports an overview with daily series and per-sport stake', async () => {
    const { t, admin, player } = await setup();
    fund(t.db, player.userId, 500);
    const o = firstActiveOutcome(t.db);
    await t.app.inject({ method: 'POST', url: '/api/v1/bets', headers: auth(player.token), payload: { selections: [{ outcomeId: o.id, odds: o.odds }], stake: 100, idempotencyKey: 'adm-key-0001' } });
    const r = (await t.app.inject({ url: '/api/v1/admin/overview', headers: auth(admin.token) })).json();
    expect(r.users.total).toBe(2);
    expect(r.betting.staked).toBe(10_000);
    expect(r.betting.openBets).toBe(1);
    expect(r.daily).toHaveLength(14);
    expect(r.daily.at(-1).staked).toBe(10_000);
    expect(r.bySport[0]).toEqual({ sport: 'Soccer', staked: 10_000 });
  });

  it('lists and searches users, adjusts balances and suspends accounts', async () => {
    const { t, admin, player } = await setup();
    const list = (await t.app.inject({ url: '/api/v1/admin/users?q=0711', headers: auth(admin.token) })).json();
    expect(list.users.map((u: { phone: string }) => u.phone)).toEqual(['0711111111']);

    const adj = await t.app.inject({ method: 'POST', url: `/api/v1/admin/users/${player.userId}/adjust`, headers: auth(admin.token), payload: { amount: 250, reason: 'Goodwill credit' } });
    expect(adj.json().balance).toBe(25_000);
    const neg = await t.app.inject({ method: 'POST', url: `/api/v1/admin/users/${player.userId}/adjust`, headers: auth(admin.token), payload: { amount: -1000, reason: 'Too much' } });
    expect(neg.json().error.code).toBe('NEGATIVE_BALANCE');
    expect(balance(t.db, player.userId)).toBe(25_000);

    const sus = await t.app.inject({ method: 'POST', url: `/api/v1/admin/users/${player.userId}/suspend`, headers: auth(admin.token), payload: { suspended: true, reason: 'Fraud review' } });
    expect(sus.statusCode).toBe(200);
    expect((await t.app.inject({ url: '/api/v1/me', headers: auth(player.token) })).json().error.code).toBe('ACCOUNT_SUSPENDED');
    const login = await t.app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { phone: '0711111111', password: 'secret-pass-1' } });
    expect(login.json().error.code).toBe('ACCOUNT_SUSPENDED');

    const self = await t.app.inject({ method: 'POST', url: `/api/v1/admin/users/${admin.userId}/suspend`, headers: auth(admin.token), payload: { suspended: true, reason: 'oops' } });
    expect(self.statusCode).toBe(400);

    const detail = (await t.app.inject({ url: `/api/v1/admin/users/${player.userId}`, headers: auth(admin.token) })).json();
    expect(detail.user.suspended).toBe(true);
    expect(detail.audit.map((a: { action: string }) => a.action)).toContain('balance_adjusted');
  });

  it('suspends and voids a match, refunding single bets', async () => {
    const { t, admin, player } = await setup();
    fund(t.db, player.userId, 100);
    const o = firstActiveOutcome(t.db);
    // Pick a match outside the active jackpot so it can be voided.
    const free = one(
      t.db,
      `SELECT o.* FROM outcomes o JOIN matches m ON m.id = o.match_id WHERE o.status = 'active' AND m.status = 'upcoming'
       AND m.id NOT IN (SELECT match_id FROM jackpot_matches) AND m.id != ? LIMIT 1`,
      o.match_id,
    )!;
    await t.app.inject({ method: 'POST', url: '/api/v1/bets', headers: auth(player.token), payload: { selections: [{ outcomeId: free.id, odds: free.odds }], stake: 100, idempotencyKey: 'void-key-0001' } });
    expect(balance(t.db, player.userId)).toBe(0);

    await t.app.inject({ method: 'POST', url: `/api/v1/admin/matches/${free.match_id}/suspend`, headers: auth(admin.token), payload: { suspended: true } });
    expect(one(t.db, 'SELECT status FROM outcomes WHERE id = ?', free.id)!.status).toBe('suspended');

    const v = await t.app.inject({ method: 'POST', url: `/api/v1/admin/matches/${free.match_id}/void`, headers: auth(admin.token), payload: { reason: 'Fixture cancelled' } });
    expect(v.statusCode).toBe(200);
    expect(balance(t.db, player.userId)).toBe(10_000);
    expect(one(t.db, 'SELECT status FROM bets WHERE user_id = ?', player.userId)!.status).toBe('void');

    const again = await t.app.inject({ method: 'POST', url: `/api/v1/admin/matches/${free.match_id}/void`, headers: auth(admin.token), payload: { reason: 'Twice' } });
    expect(again.json().error.code).toBe('MATCH_FINISHED');
  });

  it('exposes personal stats to the player', async () => {
    const { t, player } = await setup();
    fund(t.db, player.userId, 300);
    const o = firstActiveOutcome(t.db);
    await t.app.inject({ method: 'POST', url: '/api/v1/bets', headers: auth(player.token), payload: { selections: [{ outcomeId: o.id, odds: o.odds }], stake: 50, idempotencyKey: 'stat-key-0001' } });
    const s = (await t.app.inject({ url: '/api/v1/me/stats', headers: auth(player.token) })).json();
    expect(s.totals).toMatchObject({ bets: 1, openBets: 1, staked: 5_000 });
    expect(s.daily).toHaveLength(14);
    expect(s.daily.at(-1)).toMatchObject({ staked: 5_000, returned: 0 });
  });
});
