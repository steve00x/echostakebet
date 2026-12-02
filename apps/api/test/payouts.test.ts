import { describe, expect, it } from 'vitest';
import { one, run } from '../src/db.ts';
import { updateSettings } from '../src/services/settings.ts';
import { base32Encode, stepAt, totpCode } from '../src/lib/totp.ts';
import { makeApp, registerUser } from './helpers.ts';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });
let k = 0;
const key = () => `payout-key-${++k}-${Date.now()}`;

async function setup() {
  const t = await makeApp();
  const a = await registerUser(t, '0700000001');
  run(t.db, "UPDATE users SET role = 'admin' WHERE id = ?", a.userId);
  const send = (payload: object) => t.app.inject({ method: 'POST', url: '/api/v1/admin/payouts', headers: auth(a.token), payload: { idempotencyKey: key(), ...payload } });
  return { t, a, send };
}

describe('admin payouts (real M-Pesa to any number)', () => {
  it('sends with the right password, completes when M-Pesa confirms, and is logged', async () => {
    const { t, a, send } = await setup();
    const bad = await send({ phone: '0722000111', amount: 500, reason: 'Prize: weekly winner', password: 'wrong' });
    expect(bad.statusCode).toBe(403);
    expect(bad.json().error.code).toBe('WRONG_PASSWORD');
    const r = await send({ phone: '0722 000 111', amount: 500, reason: 'Prize: weekly winner', password: 'secret-pass-1' });
    expect(r.statusCode).toBe(200);
    expect(r.json().payout).toMatchObject({ phone: '0722000111', amount: 50_000, status: 'pending' });
    await new Promise((res) => setTimeout(res, 20)); // the simulator answers B2C asynchronously
    const row = one(t.db, 'SELECT status, receipt FROM admin_payouts WHERE id = ?', r.json().payout.id)!;
    expect(row.status).toBe('completed');
    expect(row.receipt).toMatch(/^S/);
    // No player wallet is touched, and no player withdrawal is created.
    expect(one(t.db, "SELECT COUNT(*) AS n FROM payments WHERE direction = 'withdrawal'")!.n).toBe(0);
    expect(one(t.db, "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'payout_sent' AND user_id = ?", a.userId)!.n).toBe(1);
    const list = (await t.app.inject({ url: '/api/v1/admin/payouts', headers: auth(a.token) })).json();
    expect(list.today).toBe(50_000);
    expect(list.items[0].status).toBe('completed');
  });

  it('needs the authenticator code when two-step login is on, and enforces the daily limit', async () => {
    const { t, a, send } = await setup();
    const { sealSecret } = await import('../src/lib/totp.ts');
    const secret = base32Encode(Buffer.from('payout-test-secret-1'));
    run(t.db, 'UPDATE users SET totp_secret = ?, totp_enabled_at = ? WHERE id = ?', sealSecret(secret), Date.now(), a.userId);
    const base = { phone: '0722000111', reason: 'Refund', password: 'secret-pass-1' };
    expect((await send({ ...base, amount: 100 })).json().error.code).toBe('MFA_INVALID');
    expect((await send({ ...base, amount: 100, code: totpCode(secret, stepAt(Date.now())) })).statusCode).toBe(200);
    updateSettings(t.db, { adminPayoutDailyKes: 300 });
    const over = await send({ ...base, amount: 250, code: totpCode(secret, stepAt(Date.now()) + 1) });
    expect(over.json().error.code).toBe('PAYOUT_LIMIT');
    updateSettings(t.db, { adminPayoutDailyKes: 0 });
    expect((await send({ ...base, amount: 50 })).json().error.code).toBe('PAYOUTS_OFF');
  });

  it('only admins can send, and a double click sends once', async () => {
    const { t, send } = await setup();
    const p = await registerUser(t, '0711111111');
    const nope = await t.app.inject({ method: 'POST', url: '/api/v1/admin/payouts', headers: auth(p.token), payload: { phone: '0722000111', amount: 100, reason: 'x y z', password: 'secret-pass-1', idempotencyKey: key() } });
    expect(nope.statusCode).toBe(403);
    const same = key();
    await send({ phone: '0722000111', amount: 100, reason: 'Refund', password: 'secret-pass-1', idempotencyKey: same });
    await send({ phone: '0722000111', amount: 100, reason: 'Refund', password: 'secret-pass-1', idempotencyKey: same });
    expect(one(t.db, 'SELECT COUNT(*) AS n FROM admin_payouts')!.n).toBe(1);
  });
});

describe('B2C failure messages', () => {
  it('explains the sandbox "credit party" error and other common ones', async () => {
    const { b2cFailureMessage } = await import('../src/services/payments.ts');
    expect(b2cFailureMessage(2040, 'Credit Party customer type (Unregistered or Registered Customer) can\'t be supported by the service.')).toMatch(/sandbox can only send to its test number|can't receive M-Pesa/);
    expect(b2cFailureMessage(1, 'The balance is insufficient for the transaction.')).toMatch(/does not have enough money/);
    expect(b2cFailureMessage(2001, 'The initiator information is invalid.')).toMatch(/MPESA_SECURITY_CREDENTIAL/);
    expect(b2cFailureMessage(99, 'Something new')).toBe('Something new');
  });
});
