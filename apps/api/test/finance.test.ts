import { describe, expect, it } from 'vitest';
import { run } from '../src/db.ts';
import { post } from '../src/services/wallet.ts';
import { financeReport } from '../src/services/finance.ts';
import { makeApp, registerUser } from './helpers.ts';

describe('admin money dashboard', () => {
  it('splits income by product and reports cash, taxes and players', async () => {
    const t = await makeApp();
    const a = await registerUser(t, '0700000001');
    run(t.db, "UPDATE users SET role = 'admin' WHERE id = ?", a.userId);
    const p = await registerUser(t, '0711111111');
    const now = Date.now();
    run(t.db, "INSERT INTO payments (user_id, direction, amount, phone, status, provider_ref, created_at) VALUES (?, 'deposit', 200000, 'x', 'completed', 'd1', ?)", p.userId, now);
    run(t.db, "INSERT INTO payments (user_id, direction, amount, phone, status, provider_ref, created_at) VALUES (?, 'withdrawal', 50000, 'x', 'completed', 'w1', ?)", p.userId, now);
    post(t.db, p.userId, -10_000, 'bet_stake', 'bet:1', 'Bet', now);
    post(t.db, p.userId, 4_000, 'bet_refund', 'bet:1', 'Void', now);
    post(t.db, p.userId, -5_000, 'crash_stake', 'crash:9', 'Crash', now);
    post(t.db, p.userId, 9_000, 'crash_payout', 'crash:9', 'Crash win', now);
    post(t.db, p.userId, 2_000, 'bet_refund', 'crash:10', 'Crash refund', now);
    post(t.db, p.userId, -3_000, 'casino_stake', 'casino:1', 'Dice', now);
    post(t.db, p.userId, -2_000, 'virtual_stake', 'virtual:1', 'Virtual', now);

    const f = financeReport(t.db, 7, now);
    const prod = Object.fromEntries(f.byProduct.map((x) => [x.product, x]));
    expect(prod.sports).toMatchObject({ stakes: 10_000, returns: 4_000, ggr: 6_000 });
    expect(prod.crash).toMatchObject({ stakes: 5_000, returns: 11_000, ggr: -6_000 });
    expect(prod.casino!.ggr).toBe(3_000);
    expect(prod.virtuals!.ggr).toBe(2_000);
    expect(f.totals.ggr).toBe(5_000);
    expect(f.cash).toMatchObject({ deposits: 200_000, withdrawals: 50_000, net: 150_000 });
    expect(f.players.active).toBe(1);
    expect(f.players.firstDeposits).toBe(1);
    expect(f.daily).toHaveLength(7);
    expect(f.daily.at(-1)!.ggr).toBe(5_000);
    expect(f.totals.excise).toBeGreaterThan(0); // crash + casino stakes carry excise

    const r = await t.app.inject({ url: '/api/v1/admin/finance?days=30', headers: { authorization: `Bearer ${a.token}` } });
    expect(r.statusCode).toBe(200);
    expect(r.json().daily).toHaveLength(30);
    expect((await t.app.inject({ url: '/api/v1/admin/finance?days=12', headers: { authorization: `Bearer ${a.token}` } })).statusCode).toBe(400);
    expect((await t.app.inject({ url: '/api/v1/admin/finance', headers: { authorization: `Bearer ${p.token}` } })).statusCode).toBe(403);
  });
});
