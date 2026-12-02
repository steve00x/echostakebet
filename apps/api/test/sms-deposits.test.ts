import { describe, expect, it } from 'vitest';
import { one, run } from '../src/db.ts';
import { config } from '../src/config.ts';
import { balance } from '../src/services/wallet.ts';
import { updateSettings } from '../src/services/settings.ts';
import { maskedPattern, parseMpesaBalance, parseMpesaSms, parseSentSms } from '../src/lib/mpesa-sms.ts';
import { fund, makeApp, registerUser } from './helpers.ts';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const at = (y: number, m: number, d: number, h: number, min: number) => Date.UTC(y, m - 1, d, h, min) - 3 * 3600_000; // Nairobi time

describe('M-PESA SMS parser', () => {
  it('reads the basic "received from" message', () => {
    const r = parseMpesaSms('QGH7AB12CD Confirmed. Ksh100.00 received from 254712345678 JOHN DOE on 2/12/26 at 10:45 AM. New M-PESA balance is Ksh5,000.00. Transaction cost, Ksh0.00.');
    expect(r).toEqual({ ok: true, kind: 'received', data: { code: 'QGH7AB12CD', amount: 10_000, payerPhone: '254712345678', payerName: 'JOHN DOE', account: null, accountExplicit: false, timestamp: at(2026, 12, 2, 10, 45) } });
  });

  it('handles commas, a second phone number and PM times', () => {
    const r = parseMpesaSms('QGH7XY98ZW Confirmed. Ksh1,500.00 received from 254798765432 JANE SMITH 0712345678 on 2/12/26 at 11:02 PM.');
    expect(r.ok && r.data).toEqual({ code: 'QGH7XY98ZW', amount: 150_000, payerPhone: '254798765432', payerName: 'JANE SMITH', account: '254712345678', accountExplicit: false, timestamp: at(2026, 12, 2, 23, 2) });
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
    expect(paybill.ok && paybill.data).toMatchObject({ payerPhone: '254798765432', payerName: 'JANE SMITH', account: '0712345678', accountExplicit: true });
    expect(maskedPattern('254712***678')).toBe('254712%678');
    expect(maskedPattern('254712345678')).toBeNull();
  });

  it('reads money the business sent, and the balance at the end of a message', () => {
    expect(parseSentSms('QXY12AB34C Confirmed. Ksh1,500.00 sent to JOHN DOE 0712345678 on 2/12/26 at 10:45 AM. New M-PESA balance is Ksh4,500.00. Transaction cost, Ksh22.00.')).toEqual({
      code: 'QXY12AB34C', amount: 150_000, phone: '254712345678', name: 'JOHN DOE', cost: 2200, timestamp: at(2026, 12, 2, 10, 45),
    });
    // Paying a Paybill is not a withdrawal.
    expect(parseSentSms('QXY12AB34C Confirmed. Ksh500.00 sent to KPLC PREPAID for account 12345 on 2/12/26 at 10:45 AM.')).toBeNull();
    expect(parseSentSms('QXY12AB34C Confirmed. Ksh100.00 received from 254712345678 JOHN on 2/12/26 at 10:45 AM.')).toBeNull();
    expect(parseMpesaBalance('… New M-PESA balance is Ksh12,345.67. Transaction cost, Ksh0.00.')).toBe(1_234_567);
    expect(parseMpesaBalance('No balance here')).toBeNull();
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
/** M-PESA's "d/m/yy at h:mm AM" for a moment, in Nairobi time. */
function mpesaWhen(ms: number) {
  const d = new Date(ms + 3 * 3600_000);
  const h = d.getUTCHours();
  return `${d.getUTCDate()}/${d.getUTCMonth() + 1}/${String(d.getUTCFullYear()).slice(2)} at ${h % 12 || 12}:${String(d.getUTCMinutes()).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}
const SMS = (code: string, amount: string, who: string, when = Date.now() - 60_000) => `${code} Confirmed. Ksh${amount} received from ${who} on ${mpesaWhen(when)}. New M-PESA balance is Ksh5,000.00.`;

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
    expect((await hook({ from: 'MPESA', text: 'QGH7AB12CD Confirmed. Ksh200.00 paid to KPLC PREPAID. on 2/12/26 at 1:00 PM. New M-PESA balance is Ksh4,800.00.' })).json().status).toBe('not_payment');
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

  it('never credits a partly hidden number by itself, but suggests who fits (raw-text format)', async () => {
    const { t, admin, player, hook } = await setup();
    const till = (code: string, phone: string) => `${code} Confirmed. You have received Ksh300.00 from PETER OTIENO ${phone} on ${mpesaWhen(Date.now())}.`;
    const r = await hook(till('TFG5HI67JK', '254712***678'), '/api/v1/payments/sms/test-sms-secret-0123456789?from=MPESA');
    expect(r.json()).toMatchObject({ status: 'held', message: expect.stringContaining('players that fit: 0712345678') });
    expect(balance(t.db, player.userId)).toBe(0);
    // The admin confirms from the M-PESA statement and assigns it.
    const held = (await t.app.inject({ url: '/api/v1/admin/paybill/unmatched', headers: auth(admin.token) })).json().payments[0];
    await t.app.inject({ method: 'POST', url: `/api/v1/admin/paybill/unmatched/${held.id}/assign`, headers: auth(admin.token), payload: { phone: '0712345678' } });
    expect(balance(t.db, player.userId)).toBe(30_000);
  });

  it('Paybill: the EchoStake number typed as the account decides, even when M-PESA hides the payer', async () => {
    const { t, player, hook } = await setup();
    const now = mpesaWhen(Date.now());
    // Payer hidden, account = the player's number: credited to that player.
    const a = await hook({ from: 'MPESA', text: `QPB0000001 Confirmed. Ksh250.00 received from JANE DOE 254799***321 for account 0712345678 on ${now}. New Utility balance is Ksh10,250.00.` });
    expect(a.json()).toMatchObject({ status: 'credited' });
    expect(balance(t.db, player.userId)).toBe(25_000);
    // "Account Number" written after the date is read too (typed without the leading 0).
    const c = await hook({ from: 'MPESA', text: `QPB0000003 Confirmed. Ksh100.00 received from JANE DOE 254799***321 on ${now}. Account Number 712345678 New Utility balance is Ksh10,450.00.` });
    expect(c.json()).toMatchObject({ status: 'credited' });
    expect(balance(t.db, player.userId)).toBe(35_000);
    // Hidden payer and an account number that isn't a player: held, with the typed number shown.
    const d = await hook({ from: 'MPESA', text: `QPB0000004 Confirmed. Ksh100.00 received from JANE DOE 254799***321 for account 0700999888 on ${now}.` });
    expect(d.json()).toMatchObject({ status: 'held', message: expect.stringContaining('0700999888') });
    expect(parseMpesaBalance('… New Utility balance is Ksh10,450.00.')).toBe(1_045_000);
  });

  it('holds payments that could land on the wrong account', async () => {
    const { t, player, hook } = await setup();
    const other = await registerUser(t, '0798765432');
    const send = async (code: string, text: string) => (await hook({ from: 'MPESA', text: text.replace('CODE', code) })).json();
    // Paid from one player's number for another player's account.
    expect(await send('QAA0000001', `CODE Confirmed. Ksh500.00 received from JANE 254798765432 for account 0712345678 on ${mpesaWhen(Date.now())}.`)).toMatchObject({ status: 'held', message: expect.stringContaining('two different players') });
    // A stray second number in a Send Money SMS never decides who gets the money.
    expect(await send('QAA0000002', SMS('CODE', '100.00', '254799999999 STRANGER 0712345678'))).toMatchObject({ status: 'unmatched' });
    // Old message (could be replayed) and a date in the future.
    expect(await send('QAA0000003', SMS('CODE', '100.00', '254712345678 JOHN', Date.now() - 5 * 86_400_000))).toMatchObject({ status: 'held', message: expect.stringContaining('not recent') });
    expect(await send('QAA0000004', SMS('CODE', '100.00', '254712345678 JOHN', Date.now() + 3600_000))).toMatchObject({ status: 'held' });
    // Suspended, self-excluded and unverified players are held.
    run(t.db, 'UPDATE users SET suspended_at = ? WHERE id = ?', Date.now(), other.userId);
    expect(await send('QAA0000005', SMS('CODE', '100.00', '254798765432 JANE'))).toMatchObject({ status: 'held', message: expect.stringContaining('suspended') });
    run(t.db, 'UPDATE users SET excluded_until = ? WHERE id = ?', Date.now() + 86_400_000, player.userId);
    expect(await send('QAA0000006', SMS('CODE', '100.00', '254712345678 JOHN'))).toMatchObject({ status: 'held', message: expect.stringContaining('on a break') });
    run(t.db, "INSERT INTO users (phone, password_hash, verified, created_at) VALUES ('254733000111', 'x', 0, ?)", Date.now());
    expect(await send('QAA0000007', SMS('CODE', '100.00', '254733000111 NEW'))).toMatchObject({ status: 'held', message: expect.stringContaining('not verified') });
    expect(balance(t.db, player.userId) + balance(t.db, other.userId)).toBe(0);
  });

  it('moves a deposit that landed on the wrong player, only while the money is unused', async () => {
    const { t, admin, player, hook } = await setup();
    const right = await registerUser(t, '0798765432');
    await hook({ from: 'MPESA', text: SMS('QMV1234567', '300.00', '254712345678 JOHN') });
    const pay = one(t.db, "SELECT id FROM payments WHERE receipt = 'QMV1234567'")!;
    const move = (phone: string) => t.app.inject({ method: 'POST', url: `/api/v1/admin/payments/${pay.id}/move`, headers: auth(admin.token), payload: { phone, reason: 'Paid for his brother' } });
    expect((await move('0712345678')).json().error.code).toBe('SAME_PLAYER');
    expect((await move('0798765432')).json()).toMatchObject({ phone: '0798765432' });
    expect(balance(t.db, player.userId)).toBe(0);
    expect(balance(t.db, right.userId)).toBe(30_000);
    expect(one(t.db, 'SELECT status FROM payments WHERE id = ?', pay.id)!.status).toBe('failed');
    // The same SMS can't come back in and credit anyone again.
    expect((await hook({ from: 'MPESA', text: SMS('QMV1234567', '300.00', '254712345678 JOHN') })).json().status).toBe('duplicate');
    // Once the money is spent it can't be moved automatically.
    const again = one(t.db, "SELECT id FROM payments WHERE receipt = 'QMV1234567' AND status = 'completed'")!;
    run(t.db, "INSERT INTO ledger (user_id, amount, kind, ref, description, created_at) VALUES (?, -20000, 'bet_stake', 'x', 'bet', ?)", right.userId, Date.now());
    const r = await t.app.inject({ method: 'POST', url: `/api/v1/admin/payments/${again.id}/move`, headers: auth(admin.token), payload: { phone: '0712345678', reason: 'test' } });
    expect(r.json().error.code).toBe('ALREADY_USED');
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
    expect((await t.app.inject({ method: 'POST', url: '/api/v1/admin/sms-deposits', headers: auth(admin.token), payload: { text: 'QGH7AB12CD Confirmed. Ksh200.00 paid to KPLC PREPAID. on 2/12/26 at 1:00 PM.' } })).json().error.code).toBe('NOT_A_DEPOSIT');
  });
});

describe('Daraja switched off', () => {
  it('stops STK prompts and payouts, and withdrawals wait to be sent by hand', async () => {
    const { t, admin, player } = await setup();
    run(t.db, "UPDATE users SET admin_role = 'ceo' WHERE id = ?", admin.userId);
    updateSettings(t.db, { darajaEnabled: false, manualPayNumber: '0711 222 333', manualPayName: 'ECHOSTAKE LTD' });
    const req = (token: string, method: 'GET' | 'POST', url: string, payload?: object) => t.app.inject({ method, url: `/api/v1${url}`, headers: auth(token), payload });
    const cfg = (await t.app.inject({ url: '/api/v1/config' })).json().payments;
    expect(cfg).toMatchObject({ daraja: false, paybill: null, sendTo: { type: 'paybill', number: '0711 222 333', name: 'ECHOSTAKE LTD' } });
    expect((await req(player.token, 'POST', '/wallet/deposits', { amount: 100, phone: '0712345678' })).json().error.code).toBe('DARAJA_OFF');
    expect((await req(admin.token, 'POST', '/admin/payouts', { phone: '0722000111', amount: 100, reason: 'Refund', password: 'secret-pass-1', idempotencyKey: 'k-daraja-off-1' })).json().error.code).toBe('DARAJA_OFF');

    fund(t.db, player.userId, 1000);
    const hook = (text: string) => t.app.inject({ method: 'POST', url: '/api/v1/payments/sms/test-sms-secret-0123456789', payload: { from: 'MPESA', text } });
    const sentSms = (code: string, amount: string, to: string) => `${code} Confirmed. Ksh${amount} sent to JOHN DOE ${to} on ${mpesaWhen(Date.now())}. New M-PESA balance is Ksh4,500.00. Transaction cost, Ksh7.00.`;

    // 1. The player asks: the money is held and the withdrawal joins the queue.
    const w = (await req(player.token, 'POST', '/wallet/withdrawals', { amount: 200 })).json().payment;
    expect(w).toMatchObject({ inReview: false, status: 'pending' });
    expect(balance(t.db, player.userId)).toBe(80_000);
    expect((await req(player.token, 'GET', '/wallet/withdrawals/pending')).json()).toMatchObject({ items: [{ id: w.id, step: 'queued', canCancel: true }], hours: { start: 8, end: 22 } });

    // 2. An admin starts sending it: locked to them, the player can no longer cancel.
    expect((await req(admin.token, 'POST', `/admin/withdrawals/${w.id}/sending`)).json()).toMatchObject({ phone: '0712345678', amount: 20_000 });
    expect((await req(player.token, 'POST', `/wallet/withdrawals/${w.id}/cancel`)).json().error.code).toBe('ALREADY_SENDING');

    // 3. The M-PESA "sent to" SMS comes back: wrong amount doesn't match; the right one marks it paid.
    expect((await hook(sentSms('QSN0000001', '150.00', '0712345678'))).json().status).toBe('unlinked');
    expect((await hook(sentSms('QSN0000002', '200.00', '0712345678'))).json()).toMatchObject({ status: 'paid' });
    expect(one(t.db, 'SELECT status, receipt FROM payments WHERE id = ?', w.id)).toMatchObject({ status: 'completed', receipt: 'QSN0000002' });
    expect(balance(t.db, player.userId)).toBe(80_000); // a "sent to" SMS never moves wallet money

    // 4. The EchoStake message follows the M-PESA one, and the button can send it again (not twice a minute).
    expect(t.sent.at(-1)).toMatchObject({ phone: '254712345678', message: expect.stringContaining('EchoStake: Your withdrawal of KES 200 has been sent to 0712***678. M-PESA ref QSN0000002.') });
    expect((await req(admin.token, 'POST', `/admin/withdrawals/${w.id}/message`)).json().error.code).toBe('JUST_SENT');
    expect(one(t.db, "SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND title = 'Withdrawal sent'", player.userId)!.n).toBe(1);

    // 5. The float comes from the SMS; the unlinked payment is visible and can be dismissed.
    const q = (await req(admin.token, 'GET', '/admin/withdrawals/queue')).json();
    expect(q).toMatchObject({ items: [], float: { amount: 450_000 }, unlinked: [{ code: 'QSN0000001', amount: 15_000 }], sent: [{ id: w.id, receipt: 'QSN0000002' }] });
    await req(admin.token, 'POST', `/admin/withdrawals/sent-sms/${q.unlinked[0].id}/dismiss`);
    expect((await req(admin.token, 'GET', '/admin/withdrawals/queue')).json().unlinked).toEqual([]);

    // 6. A queued withdrawal can be cancelled by the player; the admin can refund or enter the code by hand.
    const c = (await req(player.token, 'POST', '/wallet/withdrawals', { amount: 100 })).json().payment;
    expect((await req(player.token, 'POST', `/wallet/withdrawals/${c.id}/cancel`)).json()).toMatchObject({ amount: 10_000, balance: 80_000 });
    const m = (await req(player.token, 'POST', '/wallet/withdrawals', { amount: 100 })).json().payment;
    expect((await req(admin.token, 'POST', `/admin/withdrawals/${m.id}/sent`, { receipt: 'QSN0000002' })).json().error.code).toBe('RECEIPT_USED');
    expect((await req(admin.token, 'POST', `/admin/withdrawals/${m.id}/sent`, { receipt: 'qsn0000003' })).json()).toEqual({ receipt: 'QSN0000003' });
    const r = (await req(player.token, 'POST', '/wallet/withdrawals', { amount: 100 })).json().payment;
    await req(admin.token, 'POST', `/admin/withdrawals/${r.id}/refund`, { reason: 'Number not registered for M-PESA' });
    expect(one(t.db, 'SELECT status FROM payments WHERE id = ?', r.id)!.status).toBe('failed');
    expect(balance(t.db, player.userId)).toBe(70_000);

    // 7. Withdrawals flagged by the checks are approved first, then join the queue.
    updateSettings(t.db, { withdrawReviewKes: 100 });
    const big = (await req(player.token, 'POST', '/wallet/withdrawals', { amount: 300 })).json().payment;
    expect(big.inReview).toBe(true);
    expect((await req(admin.token, 'POST', `/admin/withdrawals/${big.id}/approve`)).json().status).toBe('queued');
    expect((await req(admin.token, 'GET', '/admin/withdrawals/queue')).json().items).toMatchObject([{ id: big.id, state: 'queued' }]);
  });
});
