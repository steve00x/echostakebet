import { describe, expect, it } from 'vitest';
import { one, run } from '../src/db.ts';
import { balance } from '../src/services/wallet.ts';
import { updateSettings } from '../src/services/settings.ts';
import { parseBalances } from '../src/services/mpesa-checks.ts';
import type { PaymentProvider } from '../src/services/payments.ts';
import { config } from '../src/config.ts';
import { firstActiveOutcome, fund, makeApp, registerUser } from './helpers.ts';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });
let k = 0;
const key = () => `ops-key-${++k}-${Date.now()}`;
const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));

async function setup() {
  const t = await makeApp();
  const ceo = await registerUser(t, '0700000001');
  run(t.db, "UPDATE users SET role = 'admin', admin_role = 'ceo' WHERE id = ?", ceo.userId);
  const mk = async (phone: string, role: string) => {
    const u = await registerUser(t, phone);
    run(t.db, "UPDATE users SET role = 'admin', admin_role = ? WHERE id = ?", role, u.userId);
    return u;
  };
  const player = await registerUser(t, '0711111111');
  const req = (token: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) => t.app.inject({ method, url: `/api/v1${url}`, headers: auth(token), payload });
  return { t, ceo, mk, player, req };
}

describe('two-person approval', () => {
  it('big payouts wait for a different CEO or Director; small ones go straight out', async () => {
    const { t, ceo, mk, req } = await setup();
    updateSettings(t.db, { dualApprovalKes: 1000 });
    const fin = await mk('0711000001', 'finance');
    const dir = await mk('0711000002', 'director');
    const small = (await req(fin.token, 'POST', '/admin/payouts', { phone: '0722000111', amount: 500, reason: 'Refund ok', password: 'secret-pass-1', idempotencyKey: key() })).json().payout;
    expect(small.approval).toBeNull();
    const big = (await req(fin.token, 'POST', '/admin/payouts', { phone: '0722000111', amount: 5000, reason: 'Prize big', password: 'secret-pass-1', idempotencyKey: key() })).json().payout;
    expect(big).toMatchObject({ approval: 'waiting', status: 'pending' });
    await wait();
    expect(one(t.db, 'SELECT status FROM admin_payouts WHERE id = ?', big.id)!.status).toBe('pending'); // nothing sent
    // Finance can't approve at all; the CEO who did not ask can, with their password.
    expect((await req(fin.token, 'POST', `/admin/payouts/${big.id}/approve`, { password: 'secret-pass-1' })).statusCode).toBe(403);
    expect((await req(dir.token, 'POST', `/admin/payouts/${big.id}/approve`, { password: 'wrong' })).json().error.code).toBe('WRONG_PASSWORD');
    const ok = await req(ceo.token, 'POST', `/admin/payouts/${big.id}/approve`, { password: 'secret-pass-1' });
    expect(ok.json().payout).toMatchObject({ approval: 'approved', approver: '0700000001' });
    await wait();
    expect(one(t.db, 'SELECT status FROM admin_payouts WHERE id = ?', big.id)!.status).toBe('completed');

    // A Director can't approve their own request, but can be turned down by the CEO.
    const own = (await req(dir.token, 'POST', '/admin/payouts', { phone: '0722000111', amount: 2000, reason: 'Prize two', password: 'secret-pass-1', idempotencyKey: key() })).json().payout;
    expect((await req(dir.token, 'POST', `/admin/payouts/${own.id}/approve`, { password: 'secret-pass-1' })).json().error.code).toBe('SAME_ADMIN');
    const no = await req(ceo.token, 'POST', `/admin/payouts/${own.id}/reject`, { reason: 'Not agreed' });
    expect(no.json().payout).toMatchObject({ status: 'failed', approval: 'rejected', failureReason: 'Not approved: Not agreed' });
  });

  it('big held withdrawals need a first approval and then a CEO or Director', async () => {
    const { t, ceo, mk, player, req } = await setup();
    updateSettings(t.db, { withdrawReviewKes: 1000, dualApprovalKes: 2000 });
    const fin = await mk('0711000001', 'finance');
    fund(t.db, player.userId, 5000);
    const w = (await req(player.token, 'POST', '/wallet/withdrawals', { amount: 3000 })).json().payment;
    expect((await req(fin.token, 'POST', `/admin/withdrawals/${w.id}/approve`)).json().status).toBe('waiting_second');
    const q = (await req(ceo.token, 'GET', '/admin/withdrawals/review')).json().withdrawals[0];
    expect(q).toMatchObject({ needsSecond: true, firstApproval: { admin: '0711000001' } });
    expect((await req(fin.token, 'POST', `/admin/withdrawals/${w.id}/approve`)).json().error.code).toBe('SAME_ADMIN');
    expect((await req(ceo.token, 'POST', `/admin/withdrawals/${w.id}/approve`)).statusCode).toBe(200);
    await wait();
    expect(one(t.db, 'SELECT status FROM payments WHERE id = ?', w.id)!.status).toBe('completed');
  });
});

describe('M-Pesa balance, status checks and reconciliation', () => {
  it('reads the business balance from Safaricom\'s answer', async () => {
    expect(parseBalances('Working Account|KES|46713.00|46713.00|0.00|0.00&Utility Account|KES|1200.50|1200.50|0.00|0.00')).toEqual([
      { name: 'Working Account', amount: 4_671_300 },
      { name: 'Utility Account', amount: 120_050 },
    ]);
    const { t, ceo, player, req } = await setup();
    expect((await req(ceo.token, 'POST', '/admin/mpesa/balance')).json().error.code).toBe('NOT_AVAILABLE'); // simulated
    let asked = 0;
    (t.payments as PaymentProvider).accountBalance = async () => void asked++;
    expect((await req(ceo.token, 'POST', '/admin/mpesa/balance')).statusCode).toBe(200);
    expect(asked).toBe(1);
    const check = one(t.db, "SELECT id FROM mpesa_checks WHERE kind = 'balance'")!;
    fund(t.db, player.userId, 100);
    const cb = await t.app.inject({
      method: 'POST', url: `/api/v1/payments/mpesa/check-result/${config.mpesaCallbackSecret}/${check.id}`,
      payload: { Result: { ResultCode: 0, ResultDesc: 'ok', ResultParameters: { ResultParameter: [{ Key: 'AccountBalance', Value: 'Utility Account|KES|500.00|500.00|0.00|0.00' }] } } },
    });
    expect(cb.statusCode).toBe(200);
    const b = (await req(ceo.token, 'GET', '/admin/mpesa/balance')).json();
    expect(b).toMatchObject({ accounts: [{ name: 'Utility Account', amount: 50_000 }], playerMoney: 10_000, covered: true });
    // Wrong secret is ignored.
    expect((await t.app.inject({ method: 'POST', url: `/api/v1/payments/mpesa/check-result/nope/${check.id}`, payload: {} })).statusCode).toBe(404);
  });

  it('asks about a stuck withdrawal and settles it only on a definite answer', async () => {
    const { t, ceo, player, req } = await setup();
    const sent: string[] = [];
    (t.payments as PaymentProvider).transactionStatus = async (orig) => void sent.push(orig);
    const old = Date.now() - 3600_000;
    const mkStuck = (ref: string) => {
      const { id } = run(t.db, "INSERT INTO payments (user_id, direction, amount, phone, provider_ref, created_at) VALUES (?, 'withdrawal', 50000, '254711111111', ?, ?)", player.userId, ref, old);
      run(t.db, "INSERT INTO ledger (user_id, amount, kind, ref, description, created_at) VALUES (?, -50000, 'withdrawal', ?, 'w', ?)", player.userId, `payment:${id}`, old);
      return id;
    };
    fund(t.db, player.userId, 1000);
    const a = mkStuck('OC_a');
    const b = mkStuck('OC_b');
    const c = mkStuck('OC_c');
    const answer = async (paymentId: number, params: object[], code = 0) => {
      await req(ceo.token, 'POST', `/admin/withdrawals/${paymentId}/check`);
      const chk = one(t.db, "SELECT id FROM mpesa_checks WHERE payment_id = ? ORDER BY id DESC LIMIT 1", paymentId)!;
      await t.app.inject({ method: 'POST', url: `/api/v1/payments/mpesa/check-result/${config.mpesaCallbackSecret}/${chk.id}`, payload: { Result: { ResultCode: code, ResultDesc: code ? 'The transaction is not found' : 'ok', ResultParameters: { ResultParameter: params } } } });
    };
    await answer(a, [{ Key: 'TransactionStatus', Value: 'Completed' }, { Key: 'ReceiptNo', Value: 'QX12AB34CD' }]);
    await answer(b, [{ Key: 'TransactionStatus', Value: 'Failed' }]);
    await answer(c, [], 2001);
    expect(sent).toEqual(['OC_a', 'OC_b', 'OC_c']);
    expect(one(t.db, 'SELECT status, receipt FROM payments WHERE id = ?', a)).toMatchObject({ status: 'completed', receipt: 'QX12AB34CD' });
    expect(one(t.db, 'SELECT status FROM payments WHERE id = ?', b)!.status).toBe('failed');
    expect(one(t.db, 'SELECT status FROM payments WHERE id = ?', c)!.status).toBe('pending'); // not sure: left for an admin
    expect(balance(t.db, player.userId)).toBe(100_000 - 3 * 50_000 + 50_000); // b refunded
    const stuck = (await req(ceo.token, 'GET', '/admin/withdrawals/stuck')).json();
    expect(stuck.withdrawals.map((w: { id: number }) => w.id)).toEqual([c]);
    expect(stuck.withdrawals[0].lastCheck.status).toBe('failed');

    const rec = (await req(ceo.token, 'GET', '/admin/reconciliation')).json();
    expect(rec.withdrawals.count).toBe(1);
    expect(rec.failedWithdrawals.count).toBe(1);
    expect(rec.issues.map((i: { kind: string }) => i.kind)).toContain('stuck');
  });

  it('reconciliation spots a deposit that never reached the wallet', async () => {
    const { t, ceo, player, req } = await setup();
    run(t.db, "INSERT INTO payments (user_id, direction, amount, phone, provider_ref, status, receipt, created_at, completed_at) VALUES (?, 'deposit', 20000, '254711111111', 'ws_x', 'completed', 'QZ11', ?, ?)", player.userId, Date.now(), Date.now());
    const rec = (await req(ceo.token, 'GET', '/admin/reconciliation')).json();
    expect(rec.deposits).toEqual({ count: 1, amount: 20_000 });
    expect(rec.issues.find((i: { kind: string }) => i.kind === 'ledger').text).toMatch(/wallet got 0 KES/);
  });
});

describe('player profile', () => {
  it('keeps notes and tags, shows accounts on the same IP and one timeline', async () => {
    const { t, ceo, mk, player, req } = await setup();
    const other = await registerUser(t, '0722222222');
    for (const u of [player.userId, other.userId]) run(t.db, "INSERT INTO audit_log (user_id, action, ip, created_at) VALUES (?, 'session_started', '10.1.1.1', ?)", u, Date.now());
    fund(t.db, player.userId, 300);
    expect((await req(ceo.token, 'POST', `/admin/users/${player.userId}/notes`, { body: 'Called about a late deposit' })).statusCode).toBe(200);
    expect((await req(ceo.token, 'PUT', `/admin/users/${player.userId}/tags`, { tags: ['VIP', 'watch list', 'x'] })).json().tags).toEqual(['vip', 'watch-list']);
    const p = (await req(ceo.token, 'GET', `/admin/users/${player.userId}/profile`)).json();
    expect(p.tags).toEqual(['vip', 'watch-list']);
    expect(p.notes[0]).toMatchObject({ body: 'Called about a late deposit', admin: '0700000001' });
    expect(p.linked).toEqual(expect.arrayContaining([expect.objectContaining({ phone: '0722222222' })])); // test accounts also share 127.0.0.1
    const kinds = p.timeline.map((i: { kind: string }) => i.kind);
    expect(kinds).toEqual(expect.arrayContaining(['note', 'money', 'login', 'staff']));
    // A Trader can't see players; Finance can look but not tag.
    const tra = await mk('0711000003', 'trader');
    expect((await req(tra.token, 'GET', `/admin/users/${player.userId}/profile`)).statusCode).toBe(403);
    const fin = await mk('0711000004', 'finance');
    expect((await req(fin.token, 'GET', `/admin/users/${player.userId}/profile`)).statusCode).toBe(200);
    expect((await req(fin.token, 'PUT', `/admin/users/${player.userId}/tags`, { tags: [] })).statusCode).toBe(403);
  });
});

describe('support inbox', () => {
  it('player writes, staff answer, player is notified and can reply again', async () => {
    const { t, mk, player, req } = await setup();
    const sup = await mk('0711000005', 'support');
    const created = await req(player.token, 'POST', '/support/tickets', { subject: 'Deposit not showing', topic: 'deposit', body: 'I paid KES 200 at 10am, code QX1' });
    expect(created.statusCode).toBe(200);
    const id = created.json().ticket.id;
    const box = (await req(sup.token, 'GET', '/admin/support')).json();
    expect(box.counts.open).toBe(1);
    expect(box.tickets[0]).toMatchObject({ id, phone: '0711111111', preview: 'I paid KES 200 at 10am, code QX1' });
    await req(sup.token, 'POST', `/admin/support/${id}/reply`, { body: 'Found it, credited now.' });
    const mine = (await req(player.token, 'GET', '/support/tickets')).json();
    expect(mine).toMatchObject({ unread: 1, tickets: [{ status: 'answered', unread: true }] });
    const thread = (await req(player.token, 'GET', `/support/tickets/${id}`)).json().ticket;
    expect(thread.messages.map((m: { author: string }) => m.author)).toEqual(['You', 'EchoStake team']);
    expect(one(t.db, "SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND title LIKE 'Reply from%'", player.userId)!.n).toBe(1);
    expect((await req(player.token, 'GET', '/support/tickets')).json().unread).toBe(0);
    // Other players can't read it; Finance can't open the inbox.
    const stranger = await registerUser(t, '0733333333');
    expect((await req(stranger.token, 'GET', `/support/tickets/${id}`)).statusCode).toBe(404);
    const fin = await mk('0711000006', 'finance');
    expect((await req(fin.token, 'GET', '/admin/support')).statusCode).toBe(403);
  });
});

describe('campaigns and promo codes', () => {
  it('gives free bets to a group (skipping self-excluded players) and redeems codes once each', async () => {
    const { t, ceo, player, req } = await setup();
    const quiet = await registerUser(t, '0722222222');
    const onBreak = await registerUser(t, '0733333333');
    run(t.db, 'UPDATE users SET excluded_until = ? WHERE id = ?', Date.now() + 86_400_000, onBreak.userId);
    run(t.db, "INSERT INTO payments (user_id, direction, amount, phone, provider_ref, status, created_at, completed_at) VALUES (?, 'deposit', 10000, '254711111111', 'ws_d', 'completed', ?, ?)", player.userId, Date.now(), Date.now());
    const prev = (await req(ceo.token, 'POST', '/admin/campaigns/preview', { segment: { type: 'never_deposited' } })).json();
    expect(prev.count).toBe(1); // quiet only: player deposited, onBreak is excluded, staff never count
    const run1 = (await req(ceo.token, 'POST', '/admin/campaigns', { name: 'Welcome back', segment: { type: 'never_deposited' }, amountKes: 50, minOdds: 1.5, daysValid: 7 })).json();
    expect(run1.recipients).toBe(1);
    expect(one(t.db, 'SELECT amount, min_odds FROM free_bets WHERE user_id = ?', quiet.userId)).toMatchObject({ amount: 5000, min_odds: 1.5 });

    expect((await req(ceo.token, 'POST', '/admin/promo-codes', { code: 'derby50', amountKes: 50, minOdds: 2, daysValid: 3, maxUses: 1, expiresInDays: 5 })).json().code).toBe('DERBY50');
    const r = await req(player.token, 'POST', '/me/promo-code', { code: ' Derby50 ' });
    expect(r.json().amount).toBe(5000);
    expect((await req(player.token, 'POST', '/me/promo-code', { code: 'DERBY50' })).json().error.code).toBe('CODE_USED');
    expect((await req(quiet.token, 'POST', '/me/promo-code', { code: 'DERBY50' })).json().error.code).toBe('CODE_USED_UP');
    expect((await req(onBreak.token, 'POST', '/me/promo-code', { code: 'NOPE1' })).json().error.code).toBe('SELF_EXCLUDED');
  });
});

describe('risk', () => {
  it('shows liability per outcome, flags big bets and refuses bets past the exposure limit', async () => {
    const { t, ceo, player, req } = await setup();
    updateSettings(t.db, { bigBetKes: 100, maxOutcomeLiabilityKes: 1000 });
    fund(t.db, player.userId, 5000);
    const o = firstActiveOutcome(t.db);
    const bet = (stake: number) => req(player.token, 'POST', '/bets', { selections: [{ outcomeId: o.id, odds: o.odds }], stake, idempotencyKey: key(), acceptOddsChanges: true });
    const first = await bet(200);
    expect(first.statusCode).toBe(201);
    const pw = first.json().bet.potentialWin as number;
    const risk = (await req(ceo.token, 'GET', '/admin/risk')).json();
    expect(risk.outcomes[0]).toMatchObject({ outcomeId: o.id, liability: pw, bets: 1 });
    expect(risk.big.unseen).toBe(1);
    await req(ceo.token, 'POST', `/admin/risk/bets/${first.json().bet.id}/seen`);
    expect((await req(ceo.token, 'GET', '/admin/risk')).json().big.bets[0].seenBy).toBe('0700000001');
    // KES 1,000 limit: a second large bet on the same outcome is refused with how much is left.
    const over = await bet(2000);
    expect(over.statusCode).toBe(409);
    expect(over.json().error.code).toBe('EXPOSURE_LIMIT');
    expect(over.json().error.details.maxWin).toBe(100_000 - pw);
  });
});
