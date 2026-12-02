import { describe, expect, it } from 'vitest';
import { one, run } from '../src/db.ts';
import { config } from '../src/config.ts';
import { balance } from '../src/services/wallet.ts';
import { updateSettings } from '../src/services/settings.ts';
import { maskedPattern, parseMpesaSms } from '../src/lib/mpesa-sms.ts';
import { makeApp, registerUser } from './helpers.ts';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const at = (y: number, m: number, d: number, h: number, min: number) => Date.UTC(y, m - 1, d, h, min) - 3 * 3600_000; // Nairobi time

describe('M-PESA SMS parser', () => {
  it('reads the basic "received from" message', () => {
    const r = parseMpesaSms('QGH7AB12CD Confirmed. Ksh100.00 received from 254712345678 JOHN DOE on 2/12/26 at 10:45 AM. New M-PESA balance is Ksh5,000.00. Transaction cost, Ksh0.00.');
    expect(r).toEqual({ ok: true, kind: 'received', data: { code: 'QGH7AB12CD', amount: 10_000, payerPhone: '254712345678', payerName: 'JOHN DOE', account: null, timestamp: at(2026, 12, 2, 10, 45) } });
  });

  it('handles commas, a second phone number and PM times', () => {
    const r = parseMpesaSms('QGH7XY98ZW Confirmed. Ksh1,500.00 received from 254798765432 JANE SMITH 0712345678 on 2/12/26 at 11:02 PM.');
    expect(r.ok && r.data).toEqual({ code: 'QGH7XY98ZW', amount: 150_000, payerPhone: '254798765432', payerName: 'JANE SMITH', account: '254712345678', timestamp: at(2026, 12, 2, 23, 2) });
  });

  it('handles KES, name before the number, no name, and 12 AM', () => {
    const a = parseMpesaSms('RKL1MN23OP Confirmed. KES 2,250.50 received from MARY W. NJERI 0722000111 on 15/1/2027 at 12:05 AM.');
    expect(a.ok && a.data).toMatchObject({ amount: 225_050, payerPhone: '254722000111', payerName: 'MARY W. NJERI', timestamp: at(2027, 1, 15, 0, 5) });
    const b = parseMpesaSms('SAB2CD34EF Confirmed. Ksh50.00 received from 254700111222 on 3/3/26 at 9:00 AM.');
    expect(b.ok && b.data).toMatchObject({ payerPhone: '254700111222', payerName: null, amount: 5000 });
  });

  it('reads Till wording ("You have received") with a masked number, and Paybill account numbers', () => {
    const till = parseMpesaSms('TFG5HI67JK Confirmed. You have received Ksh300.00 from PETER OTIENO 254712***678 on 4/5/26 at 7:30 PM New Account balance is Ksh10,300.00.');
    expect(till.ok && till.data).toMatchObject({ code: 'TFG5HI67JK', amount: 30_000, payerPhone: '254712***678', payerName: 'PETER OTIENO' });
    const paybill = parseMpesaSms('UVW8XY90ZA Confirmed. Ksh500.00 received from JANE SMITH 254798765432 for account 0712345678 on 2/12/26 at 9:05 PM.');
    expect(paybill.ok && paybill.data).toMatchObject({ payerPhone: '254798765432', payerName: 'JANE SMITH', account: '0712345678' });
    expect(maskedPattern('254712***678')).toBe('254712%678');
    expect(maskedPattern('254712345678')).toBeNull();
  });

  it('never throws, and tells payments apart from other messages', () => {
    expect(parseMpesaSms('QGH7AB12CD Confirmed. Ksh200.00 sent to JOHN DOE 0712345678 on 2/12/26 at 1:00 PM.')).toMatchObject({ ok: false, kind: 'not_payment' });
    expect(parseMpesaSms('QGH7AB12CD Confirmed. Transaction QGH7ZZZZZZ has been reversed. Ksh100.00 received from ...')).toMatchObject({ ok: false, kind: 'not_payment' });
    expect(parseMpesaSms('Your data bundle is about to expire')).toMatchObject({ ok: false, kind: 'unreadable' });
    expect(parseMpesaSms('QGH7AB12CD Confirmed. Ksh received from someone on Tuesday')).toMatchObject({ ok: false, kind: 'unreadable' });
    for (const junk of ['', '   ', null as unknown as string, 'x'.repeat(5000), 'QGH7AB12CD Confirmed. Ksh1,,,.00 received from on 99/99/99 at 99:99 PM']) {
      expect(() => parseMpesaSms(junk)).not.toThrow();
    }
  });
});

async function setup() {
  const t = await makeApp();
  (config as { smsWebhookSecret: string }).smsWebhookSecret = 'test-sms-secret-0123456789';
  updateSettings(t.db, { smsDepositsEnabled: true });
  const admin = await registerUser(t, '0700000001');
  run(t.db, "UPDATE users SET role = 'admin', admin_role = 'finance' WHERE id = ?", admin.userId);
  const player = await registerUser(t, '0712345678');
  const hook = (payload: object | string, url = '/api/v1/payments/sms/test-sms-secret-0123456789') =>
    t.app.inject({ method: 'POST', url, payload: payload as object, headers: typeof payload === 'string' ? { 'content-type': 'text/plain' } : {} });
  return { t, admin, player, hook };
}
const SMS = (code: string, amount: string, who: string) => `${code} Confirmed. Ksh${amount} received from ${who} on 2/12/26 at 10:45 AM. New M-PESA balance is Ksh5,000.00.`;

describe('SMS deposits (Plan B)', () => {
  it('credits the matching player once, minus the fee, and ignores the same code again', async () => {
    const { t, player, hook } = await setup();
    updateSettings(t.db, { smsDepositFeeKes: 5 });
    const r = await hook({ from: 'MPESA', text: SMS('QGH7AB12CD', '100.00', '254712345678 JOHN DOE') });
    expect(r.json()).toMatchObject({ ok: true, status: 'credited', message: 'KES 95 credited' });
    expect(balance(t.db, player.userId)).toBe(9_500);
    expect(one(t.db, "SELECT amount, receipt, status FROM payments WHERE user_id = ? AND direction = 'deposit'", player.userId)).toMatchObject({ amount: 9_500, receipt: 'QGH7AB12CD', status: 'completed' });
    expect((await hook({ sender: 'M-PESA', message: SMS('QGH7AB12CD', '100.00', '254712345678 JOHN DOE') })).json().status).toBe('duplicate');
    expect(balance(t.db, player.userId)).toBe(9_500);
  });

  it('drops other senders and non-deposit messages without storing them', async () => {
    const { t, hook } = await setup();
    expect((await hook({ from: 'SAFARICOM', text: SMS('QGH7AB12CD', '100.00', '254712345678 JOHN DOE') })).json().status).toBe('ignored');
    expect((await hook({ from: '0711111111', text: 'Hi, call me' })).json().status).toBe('ignored');
    expect((await hook({ from: 'MPESA', text: 'QGH7AB12CD Confirmed. Ksh200.00 sent to JOHN DOE 0712345678 on 2/12/26 at 1:00 PM.' })).json().status).toBe('not_payment');
    expect(one(t.db, 'SELECT COUNT(*) AS n FROM sms_inbox')!.n).toBe(0);
    // Unreadable M-PESA text is kept for a person to check.
    expect((await hook({ from: 'MPESA', text: 'QGH7AB12CD Confirmed. Ksh received from someone on Tuesday' })).json().status).toBe('unreadable');
    expect(one(t.db, 'SELECT status, raw FROM sms_inbox')).toMatchObject({ status: 'unreadable', raw: expect.stringContaining('Tuesday') });
  });

  it('keeps unknown payers and big amounts for an admin, who can assign them', async () => {
    const { t, admin, player, hook } = await setup();
    expect((await hook({ from: 'MPESA', text: SMS('QAA1BB2CC3', '250.00', '254799999999 STRANGER') })).json().status).toBe('unmatched');
    expect((await hook({ from: 'MPESA', text: SMS('QDD4EE5FF6', '9,000.00', '254712345678 JOHN DOE') })).json().status).toBe('held');
    expect(balance(t.db, player.userId)).toBe(0);
    const list = (await t.app.inject({ url: '/api/v1/admin/paybill/unmatched', headers: auth(admin.token) })).json();
    const items = list.payments ?? list.items ?? list.unmatched;
    expect(items.map((i: { source: string }) => i.source)).toEqual(['sms', 'sms']);
    const held = items.find((i: { transId: string }) => i.transId === 'QDD4EE5FF6');
    expect(held.note).toMatch(/auto-credit limit/);
    const a = await t.app.inject({ method: 'POST', url: `/api/v1/admin/paybill/unmatched/${held.id}/assign`, headers: auth(admin.token), payload: { phone: '0712345678' } });
    expect(a.statusCode).toBe(200);
    expect(balance(t.db, player.userId)).toBe(900_000);
  });

  it('matches a masked number only when exactly one player fits, and reads the raw-text format', async () => {
    const { t, player, hook } = await setup();
    const till = (code: string, phone: string) => `${code} Confirmed. You have received Ksh300.00 from PETER OTIENO ${phone} on 4/5/26 at 7:30 PM.`;
    expect((await hook(till('TFG5HI67JK', '254712***678'), '/api/v1/payments/sms/test-sms-secret-0123456789?from=MPESA')).json().status).toBe('credited');
    expect(balance(t.db, player.userId)).toBe(30_000);
    await registerUser(t, '0712000678'); // now two players fit 254712***678
    expect((await hook({ from: 'MPESA', text: till('TFG5HI67JL', '254712***678') })).json().status).toBe('unmatched');
  });

  it('needs the secret, is off unless enabled, and lets Finance paste a message by hand', async () => {
    const { t, admin, player, hook } = await setup();
    expect((await hook({ from: 'MPESA', text: 'x' }, '/api/v1/payments/sms/wrong-secret-000000000')).statusCode).toBe(404);
    updateSettings(t.db, { smsDepositsEnabled: false });
    expect((await hook({ from: 'MPESA', text: SMS('QGH7AB12CD', '100.00', '254712345678 JOHN DOE') })).json().status).toBe('off');
    const pasted = await t.app.inject({ method: 'POST', url: '/api/v1/admin/sms-deposits', headers: auth(admin.token), payload: { text: SMS('QZZ9YY8XX7', '40.00', '0712345678 JOHN') } });
    expect(pasted.json()).toMatchObject({ status: 'credited', code: 'QZZ9YY8XX7' });
    expect(balance(t.db, player.userId)).toBe(4_000);
    const list = (await t.app.inject({ url: '/api/v1/admin/sms-deposits', headers: auth(admin.token) })).json();
    expect(list).toMatchObject({ enabled: false, configured: true, items: [{ source: 'admin', status: 'credited', player: '0712345678' }] });
    expect((await t.app.inject({ method: 'POST', url: '/api/v1/admin/sms-deposits', headers: auth(admin.token), payload: { text: 'QGH7AB12CD Confirmed. Ksh200.00 sent to JOHN DOE 0712345678 on 2/12/26 at 1:00 PM.' } })).json().error.code).toBe('NOT_A_DEPOSIT');
  });
});
