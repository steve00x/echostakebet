import { describe, expect, it } from 'vitest';
import { one, run } from '../src/db.ts';
import { balance } from '../src/services/wallet.ts';
import { updateSettings } from '../src/services/settings.ts';
import { fund, makeApp, registerUser } from './helpers.ts';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

async function setup() {
  const t = await makeApp();
  const admin = await registerUser(t, '0700000001');
  run(t.db, "UPDATE users SET role = 'admin' WHERE id = ?", admin.userId);
  const player = await registerUser(t, '0711111111');
  const withdraw = (amount: number) => t.app.inject({ method: 'POST', url: '/api/v1/wallet/withdrawals', headers: auth(player.token), payload: { amount } });
  return { t, admin, player, withdraw };
}

describe('withdrawal safety checks', () => {
  it('sends small withdrawals straight away and holds large ones for an admin', async () => {
    const { t, admin, player, withdraw } = await setup();
    updateSettings(t.db, { withdrawReviewKes: 1000 });
    fund(t.db, player.userId, 5000);
    const small = (await withdraw(200)).json().payment;
    expect(small.inReview).toBe(false);
    const big = (await withdraw(1500)).json().payment;
    expect(big).toMatchObject({ inReview: true, status: 'pending' });
    expect(balance(t.db, player.userId)).toBe((5000 - 200 - 1500) * 100); // held, not lost

    const q = (await t.app.inject({ url: '/api/v1/admin/withdrawals/review', headers: auth(admin.token) })).json();
    expect(q.withdrawals).toHaveLength(1);
    expect(q.withdrawals[0].reasons[0]).toMatch(/Large withdrawal/);
    expect((await t.app.inject({ url: '/api/v1/admin/withdrawals/review', headers: auth(player.token) })).statusCode).toBe(403);

    const ok = await t.app.inject({ method: 'POST', url: `/api/v1/admin/withdrawals/${big.id}/approve`, headers: auth(admin.token) });
    expect(ok.statusCode).toBe(200);
    await new Promise((r) => setTimeout(r, 20)); // simulator answers B2C asynchronously
    expect(one(t.db, 'SELECT status, review_status FROM payments WHERE id = ?', big.id)).toMatchObject({ status: 'completed', review_status: 'approved' });
    // Can't approve twice.
    expect((await t.app.inject({ method: 'POST', url: `/api/v1/admin/withdrawals/${big.id}/approve`, headers: auth(admin.token) })).statusCode).toBe(404);
  });

  it('rejecting a held withdrawal returns the money to the wallet', async () => {
    const { t, admin, player, withdraw } = await setup();
    updateSettings(t.db, { withdrawReviewKes: 1000 });
    fund(t.db, player.userId, 3000);
    const big = (await withdraw(2000)).json().payment;
    const r = await t.app.inject({ method: 'POST', url: `/api/v1/admin/withdrawals/${big.id}/reject`, headers: auth(admin.token), payload: { reason: 'Please verify your identity first' } });
    expect(r.statusCode).toBe(200);
    expect(balance(t.db, player.userId)).toBe(3000 * 100);
    expect(one(t.db, 'SELECT status, failure_reason FROM payments WHERE id = ?', big.id)).toMatchObject({ status: 'failed', failure_reason: 'Please verify your identity first' });
  });

  it('flags new accounts, unplayed deposits and shared IP addresses, and limits daily withdrawals', async () => {
    const { t, player, withdraw } = await setup();
    updateSettings(t.db, { withdrawReviewNewAccountHours: 24, withdrawReviewPlaythrough: true, withdrawReviewSharedIp: 1, withdrawDailyCount: 2 });
    run(t.db, "INSERT INTO payments (user_id, direction, amount, phone, status, provider_ref, created_at) VALUES (?, 'deposit', 100000, '254711111111', 'completed', 'ws_t1', ?)", player.userId, Date.now());
    fund(t.db, player.userId, 1000);
    // Another account logged in from the same IP.
    run(t.db, "INSERT INTO audit_log (user_id, action, ip, created_at) VALUES (?, 'login', '10.0.0.9', ?)", player.userId, Date.now());
    const other = await registerUser(t, '0722222222');
    run(t.db, "INSERT INTO audit_log (user_id, action, ip, created_at) VALUES (?, 'login', '10.0.0.9', ?)", other.userId, Date.now());

    const p = (await withdraw(100)).json().payment;
    expect(p.inReview).toBe(true);
    const reasons = JSON.parse(one(t.db, 'SELECT review_reasons FROM payments WHERE id = ?', p.id)!.review_reasons);
    expect(reasons.join(' | ')).toMatch(/New account.*Deposits not played through.*Same IP address as [0-9]+ other accounts?/);

    await withdraw(100);
    const third = await withdraw(100);
    expect(third.statusCode).toBe(403);
    expect(third.json().error.code).toBe('WITHDRAW_LIMIT');
  });
});

describe('stuck withdrawals (M-Pesa never answered)', () => {
  it('lists them after a few minutes and lets an admin refund or mark them paid', async () => {
    const { t, admin, player } = await setup();
    fund(t.db, player.userId, 1000);
    const old = Date.now() - 10 * 60_000;
    const mk = (ref: string) => {
      const { id } = run(t.db, "INSERT INTO payments (user_id, direction, amount, phone, provider_ref, created_at) VALUES (?, 'withdrawal', 20000, '254711111111', ?, ?)", player.userId, ref, old);
      run(t.db, "INSERT INTO ledger (user_id, amount, kind, ref, description, created_at) VALUES (?, -20000, 'withdrawal', ?, 'M-Pesa withdrawal', ?)", player.userId, `payment:${id}`, old);
      return id;
    };
    const a = mk('OC_stuck_a');
    const b = mk('OC_stuck_b');
    const h = { authorization: `Bearer ${admin.token}` };
    const list = (await t.app.inject({ url: '/api/v1/admin/withdrawals/stuck', headers: h })).json().withdrawals;
    expect(list.map((w: { id: number }) => w.id)).toEqual([a, b]);
    expect(balance(t.db, player.userId)).toBe(600 * 100);

    const refund = await t.app.inject({ method: 'POST', url: `/api/v1/admin/withdrawals/${a}/resolve`, headers: h, payload: { action: 'refund', reason: 'No answer from M-Pesa' } });
    expect(refund.statusCode).toBe(200);
    expect(balance(t.db, player.userId)).toBe(800 * 100);
    expect(one(t.db, 'SELECT status FROM payments WHERE id = ?', a)!.status).toBe('failed');

    expect((await t.app.inject({ method: 'POST', url: `/api/v1/admin/withdrawals/${b}/resolve`, headers: h, payload: { action: 'paid', receipt: 'x', reason: 'Checked statement' } })).statusCode).toBe(400);
    await t.app.inject({ method: 'POST', url: `/api/v1/admin/withdrawals/${b}/resolve`, headers: h, payload: { action: 'paid', receipt: 'qx12ab34cd', reason: 'Checked statement' } });
    expect(one(t.db, 'SELECT status, receipt FROM payments WHERE id = ?', b)).toMatchObject({ status: 'completed', receipt: 'QX12AB34CD' });
    expect(balance(t.db, player.userId)).toBe(800 * 100); // paid: no refund
    expect((await t.app.inject({ method: 'POST', url: `/api/v1/admin/withdrawals/${b}/resolve`, headers: h, payload: { action: 'refund', reason: 'again' } })).statusCode).toBe(404);
  });
});
