import { describe, expect, it } from 'vitest';
import { all, one, run } from '../src/db.ts';
import { config } from '../src/config.ts';
import { balance } from '../src/services/wallet.ts';
import { updateSettings } from '../src/services/settings.ts';
import { reviewStaleClaims } from '../src/services/deposit-claims.ts';
import { checkPayoutAlerts, forwarderHealth } from '../src/services/admin-alerts.ts';
import { parseStatementCsv } from '../src/services/statement-import.ts';
import { remindUnclaimedDeposits } from '../src/services/sms-deposits.ts';
import { fund, makeApp, registerUser } from './helpers.ts';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });
function mpesaWhen(ms: number) {
  const d = new Date(ms + 3 * 3600_000);
  const h = d.getUTCHours();
  return `${d.getUTCDate()}/${d.getUTCMonth() + 1}/${String(d.getUTCFullYear()).slice(2)} at ${h % 12 || 12}:${String(d.getUTCMinutes()).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}
const RECEIVED = (code: string, kes: string, who: string) => `${code} Confirmed. Ksh${kes} received from ${who} on ${mpesaWhen(Date.now())}. New M-PESA balance is Ksh5,000.00.`;
const SENT = (code: string, kes: string, to: string, bal = '4,500.00') => `${code} Confirmed. Ksh${kes} sent to JOHN DOE ${to} on ${mpesaWhen(Date.now())}. New M-PESA balance is Ksh${bal}. Transaction cost, Ksh7.00.`;

async function setup() {
  const t = await makeApp();
  (config as { smsWebhookSecret: string }).smsWebhookSecret = 'test-sms-secret-0123456789';
  updateSettings(t.db, { smsDepositsEnabled: true, darajaEnabled: false });
  const admin = await registerUser(t, '0700000001');
  run(t.db, "UPDATE users SET role = 'admin', admin_role = 'finance' WHERE id = ?", admin.userId);
  const player = await registerUser(t, '0712345678');
  const hook = (text: string, line?: string) => t.app.inject({ method: 'POST', url: `/api/v1/payments/sms/test-sms-secret-0123456789${line ? `?line=${line}` : ''}`, payload: { from: 'MPESA', text } });
  const req = (token: string, method: 'GET' | 'POST', url: string, payload?: object) => t.app.inject({ method, url: `/api/v1${url}`, headers: auth(token), payload });
  const adminNotes = () => Number(one(t.db, "SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND kind = 'system'", admin.userId)!.n);
  return { t, admin, player, hook, req, adminNotes };
}

describe('"I\'ve paid" claims', () => {
  it('shows credited at once, waits for a late SMS, and flags codes nobody has received', async () => {
    const { t, player, hook, req } = await setup();
    await hook(RECEIVED('QCL0000001', '100.00', '254712345678 JOHN'));
    expect((await req(player.token, 'POST', '/wallet/deposits/claim', { code: 'qcl0000001' })).json().claim).toMatchObject({ status: 'credited', amount: 10_000 });
    // Claimed before the SMS arrives: waits, then settles by itself.
    expect((await req(player.token, 'POST', '/wallet/deposits/claim', { code: 'QCL0000002' })).json().claim.status).toBe('waiting');
    await hook(RECEIVED('QCL0000002', '50.00', '254712345678 JOHN'));
    const mine = (await req(player.token, 'GET', '/wallet/deposits/claims')).json().claims;
    expect(mine.find((c: { code: string }) => c.code === 'QCL0000002')).toMatchObject({ status: 'credited', amount: 5_000 });
    // No SMS ever: after a while an admin checks it.
    await req(player.token, 'POST', '/wallet/deposits/claim', { code: 'QCL0000003' });
    reviewStaleClaims(t.db, Date.now() + 31 * 60_000);
    expect(one(t.db, "SELECT status, note FROM deposit_claims WHERE code = 'QCL0000003'")).toMatchObject({ status: 'review', note: expect.stringMatching(/No M-PESA message/) });
    expect(balance(t.db, player.userId)).toBe(15_000); // a claim never credits money by itself
  });

  it('a claim on a payment that waits for an admin shows who claimed it; rejecting tells the player', async () => {
    const { admin, player, hook, req } = await setup();
    await hook(RECEIVED('QCL0000010', '200.00', '254799999999 STRANGER'));
    expect((await req(player.token, 'POST', '/wallet/deposits/claim', { code: 'QCL0000010' })).json().claim.status).toBe('review');
    const um = (await req(admin.token, 'GET', '/admin/paybill/unmatched')).json().payments[0];
    expect(um).toMatchObject({ transId: 'QCL0000010', claimedBy: '0712345678' });
    // The admin assigns it to the claimant: the claim settles as credited.
    await req(admin.token, 'POST', `/admin/paybill/unmatched/${um.id}/assign`, { phone: '0712345678' });
    expect((await req(player.token, 'GET', '/wallet/deposits/claims')).json().claims[0].status).toBe('credited');
  });

  it('a hidden number is credited once the player whose number fits enters the code (either order)', async () => {
    const { t, player, hook, req } = await setup();
    // SMS first: kept, then the claim credits it at once.
    await hook(RECEIVED('QCM0000001', '100.00', '254712***678 JOHN'));
    expect(balance(t.db, player.userId)).toBe(0);
    expect((await req(player.token, 'POST', '/wallet/deposits/claim', { code: 'QCM0000001' })).json().claim).toMatchObject({ status: 'credited', amount: 10_000 });
    expect(balance(t.db, player.userId)).toBe(10_000);
    expect(one(t.db, "SELECT status, user_id FROM sms_inbox WHERE code = 'QCM0000001'")).toMatchObject({ status: 'credited', user_id: player.userId });
    expect(one(t.db, "SELECT resolved_user_id, resolved_by FROM paybill_unmatched WHERE trans_id = 'QCM0000001'")).toMatchObject({ resolved_user_id: player.userId, resolved_by: null });
    // Claim first: the SMS is credited as it arrives.
    await req(player.token, 'POST', '/wallet/deposits/claim', { code: 'QCM0000002' });
    expect((await hook(RECEIVED('QCM0000002', '50.00', '254712***678 JOHN'))).json().status).toBe('credited');
    expect(balance(t.db, player.userId)).toBe(15_000);
    // Credited once only: claiming again changes nothing.
    await req(player.token, 'POST', '/wallet/deposits/claim', { code: 'QCM0000001' });
    expect(balance(t.db, player.userId)).toBe(15_000);
  });

  it('wrong codes are never credited: one wrong, missing or extra character is a wrong code', async () => {
    const { t, player, hook, req } = await setup();
    const stranger = await registerUser(t, '0733000111'); // does not fit 254712***678
    const claim = (token: string, code: string) => req(token, 'POST', '/wallet/deposits/claim', { code });
    const total = () => balance(t.db, player.userId) + balance(t.db, stranger.userId);
    const status = (code: string) => (one(t.db, 'SELECT status FROM sms_inbox WHERE code = ?', code) as { status: string }).status;

    await hook(RECEIVED('QWR0000001', '100.00', '254712***678 JOHN'));
    // Extra letter at the end (as when "Confirmed" is copied too), extra at the front, one missing,
    // the word glued on, punctuation: refused straight away as a wrong code.
    for (const bad of ['QWR0000001C', 'XQWR0000001', 'QWR000000', 'QWR0000001CONFIRMED', 'QWR0000001.', 'QWR-0000001']) {
      const r = await claim(player.token, bad);
      expect(r.statusCode).toBe(400);
      expect(r.json().error.message).toMatch(/Wrong code/);
    }
    // One character wrong, or two swapped: a valid-looking code that matches no payment. It waits, never credits.
    for (const typo of ['QWR0000002', 'WQR0000001']) expect((await claim(player.token, typo)).json().claim.status).toBe('waiting');
    expect(total()).toBe(0);
    expect(status('QWR0000001')).toBe('held');
    expect(one(t.db, "SELECT COUNT(*) AS n FROM deposit_claims WHERE status = 'credited'")!.n).toBe(0);

    // The right code from someone whose number doesn't fit: an admin checks, no money moves.
    expect((await claim(stranger.token, 'QWR0000001')).json().claim.status).toBe('review');
    expect(total()).toBe(0);
    // ...and once a second player has claimed it, even the right player isn't credited automatically.
    expect((await claim(player.token, 'QWR0000001')).json().claim.status).toBe('review');
    expect(total()).toBe(0);
    expect(status('QWR0000001')).toBe('held');

    // A payment already credited (number fully shown) can't be credited to anyone else by claiming it.
    await hook(RECEIVED('QWR0000003', '50.00', '254712345678 JOHN'));
    expect(balance(t.db, player.userId)).toBe(5_000);
    expect((await claim(stranger.token, 'QWR0000003')).json().claim.status).toBe('review');
    expect(balance(t.db, stranger.userId)).toBe(0);
    expect(balance(t.db, player.userId)).toBe(5_000);

    // Our own outgoing M-PESA (money we sent) is not a deposit anyone can claim.
    await hook(SENT('QWR0000004', '200.00', '0712345678'));
    expect((await claim(player.token, 'QWR0000004')).json().claim.status).not.toBe('credited');
    expect(balance(t.db, player.userId)).toBe(5_000);

    // Guessing: at most 5 open claims at a time.
    const guesser = await registerUser(t, '0744000222');
    const results = [];
    for (let i = 1; i <= 6; i++) results.push((await claim(guesser.token, `QGS000000${i}`)).statusCode);
    expect(results.slice(0, 5).every((s) => s === 200)).toBe(true);
    expect(results[5]).toBe(429);
    expect(balance(t.db, guesser.userId)).toBe(0);
  });

  it('asks the one player whose number fits to enter the code (once, without giving the code away)', async () => {
    const { t, player, hook, req } = await setup();
    const reminders = () => all(t.db, "SELECT body, link FROM notifications WHERE user_id = ? AND title = 'Did you send us money?'", player.userId);
    await hook(RECEIVED('QCR0000001', '100.00', '254712***678 JOHN'));
    expect(remindUnclaimedDeposits(t.db, Date.now() + 60_000)).toBe(0); // too soon: give them time to enter it
    expect(remindUnclaimedDeposits(t.db, Date.now() + 4 * 60_000)).toBe(1);
    expect(remindUnclaimedDeposits(t.db, Date.now() + 9 * 60_000)).toBe(0); // only once
    const [r] = reminders();
    expect(r).toMatchObject({ link: '/account/deposit#paid' });
    expect(r.body).toMatch(/KES\s?100/);
    expect(r.body).not.toMatch(/QCR0000001/);
    // Already claimed, or two players fit: no reminder.
    await hook(RECEIVED('QCR0000002', '100.00', '254712***678 JOHN'));
    await req(player.token, 'POST', '/wallet/deposits/claim', { code: 'QCR0000002' });
    await registerUser(t, '0712000678');
    await hook(RECEIVED('QCR0000003', '100.00', '254712***678 JOHN'));
    expect(remindUnclaimedDeposits(t.db, Date.now() + 4 * 60_000)).toBe(0);
    expect(reminders()).toHaveLength(1);
  });

  it('a claim does not credit a hidden number that does not fit, two claimants, or a payment over the limit', async () => {
    const { t, player, hook, req } = await setup();
    const other = await registerUser(t, '0712000678');
    // Number doesn't fit the claimant.
    await hook(RECEIVED('QCN0000001', '100.00', '254799***111 STRANGER'));
    expect((await req(player.token, 'POST', '/wallet/deposits/claim', { code: 'QCN0000001' })).json().claim.status).toBe('review');
    // Both numbers fit and both players claim: an admin decides.
    await req(player.token, 'POST', '/wallet/deposits/claim', { code: 'QCN0000002' });
    await req(other.token, 'POST', '/wallet/deposits/claim', { code: 'QCN0000002' });
    expect((await hook(RECEIVED('QCN0000002', '100.00', '254712***678 JOHN'))).json().status).toBe('held');
    // Over the auto-credit limit: still waits for an admin.
    updateSettings(t.db, { smsAutoCreditMaxKes: 50 });
    await hook(RECEIVED('QCN0000003', '100.00', '254712***678 JOHN'));
    expect((await req(player.token, 'POST', '/wallet/deposits/claim', { code: 'QCN0000003' })).json().claim.status).toBe('review');
    expect(balance(t.db, player.userId)).toBe(0);
    expect(balance(t.db, other.userId)).toBe(0);
  });

  it('notices when the forwarder phone goes quiet, and when players say they paid but no SMS came', async () => {
    const { t, admin, player, hook, req } = await setup();
    // Payout hours cover the moment checked below (4 hours from now, Nairobi time).
    const h = new Date(Date.now() + 7 * 3600_000).getUTCHours();
    updateSettings(t.db, { payoutHoursStart: h, payoutHoursEnd: (h + 1) % 24, forwarderQuietHours: 3 });
    expect(forwarderHealth(t.db)).toBeNull(); // never set up: no nagging
    await hook('Your data bundle balance is 1GB'); // dropped, but proves the phone is alive
    expect(forwarderHealth(t.db)).toBeNull();
    expect(forwarderHealth(t.db, Date.now() + 4 * 3600_000)).toMatchObject({ level: 'warn', title: 'Forwarder phone is quiet' });
    // A player says they paid, 10+ minutes pass, nothing arrives: louder.
    await req(player.token, 'POST', '/wallet/deposits/claim', { code: 'QFW0000001' });
    const f = forwarderHealth(t.db, Date.now() + 11 * 60_000)!;
    expect(f).toMatchObject({ level: 'bad', title: 'Deposits may not be arriving' });
    expect(f.text).toMatch(/1 player says they paid/);
    // The banner in Admin shows it to payments admins.
    run(t.db, "UPDATE settings SET value = ? WHERE key = 'sms.lastHeard'", String(Date.now() - 20 * 60_000));
    run(t.db, "UPDATE sms_inbox SET created_at = ? WHERE source = 'phone'", Date.now() - 20 * 60_000);
    run(t.db, "UPDATE deposit_claims SET created_at = ? WHERE code = 'QFW0000001'", Date.now() - 11 * 60_000);
    expect((await req(admin.token, 'GET', '/admin/health')).json().items).toEqual([expect.objectContaining({ kind: 'forwarder', level: 'bad' })]);
    // The SMS turns up: all clear.
    await hook(RECEIVED('QFW0000001', '100.00', '254712345678 JOHN'));
    expect(forwarderHealth(t.db)).toBeNull();
  });

  it('admins reject a claim that never arrived, and the player is told why', async () => {
    const { t, admin, player, req } = await setup();
    await req(player.token, 'POST', '/wallet/deposits/claim', { code: 'QCL0000011' });
    await req(player.token, 'POST', '/wallet/deposits/claim', { code: 'QCL0000011' }); // same code twice is one claim
    expect((await req(admin.token, 'GET', '/admin/payments/claims')).json().claims).toEqual([]); // still waiting
    reviewStaleClaims(t.db, Date.now() + 31 * 60_000);
    const toCheck = (await req(admin.token, 'GET', '/admin/payments/claims')).json().claims;
    expect(toCheck).toEqual([expect.objectContaining({ code: 'QCL0000011', phone: '0712345678', unmatchedId: null, creditedToOther: false })]);
    await req(admin.token, 'POST', `/admin/payments/claims/${toCheck[0].id}/reject`, { reason: 'No payment with this code reached our Paybill' });
    expect((await req(player.token, 'GET', '/wallet/deposits/claims')).json().claims[0]).toMatchObject({ status: 'rejected', message: 'No payment with this code reached our Paybill' });
    expect(one(t.db, "SELECT body FROM notifications WHERE user_id = ? AND title = 'About your M-PESA payment'", player.userId)!.body).toMatch(/QCL0000011/);
  });
});

describe('limits per player on SMS deposits', () => {
  it('holds deposits over the daily total, and too many in an hour', async () => {
    const { t, player, hook } = await setup();
    updateSettings(t.db, { smsDailyPerPlayerKes: 300, smsMaxPerHour: 3 });
    expect((await hook(RECEIVED('QLM0000001', '200.00', '254712345678 JOHN'))).json().status).toBe('credited');
    expect((await hook(RECEIVED('QLM0000002', '200.00', '254712345678 JOHN'))).json()).toMatchObject({ status: 'held', message: expect.stringContaining('daily SMS deposit limit') });
    expect((await hook(RECEIVED('QLM0000003', '50.00', '254712345678 JOHN'))).json().status).toBe('credited');
    expect((await hook(RECEIVED('QLM0000004', '10.00', '254712345678 JOHN'))).json().status).toBe('credited');
    expect((await hook(RECEIVED('QLM0000005', '10.00', '254712345678 JOHN'))).json()).toMatchObject({ status: 'held', message: expect.stringContaining('in the last hour') });
    expect(balance(t.db, player.userId)).toBe(26_000);
  });
});

describe('admin alerts', () => {
  it('tells the payments team in the app (and by SMS when on), once per window', async () => {
    const { t, admin, hook, adminNotes } = await setup();
    const before = t.sent.length;
    await hook(RECEIVED('QAL0000001', '100.00', '254799999999 STRANGER'));
    await hook(RECEIVED('QAL0000002', '100.00', '254799999998 STRANGER'));
    expect(adminNotes()).toBe(1); // throttled
    expect(t.sent.length).toBe(before); // SMS alerts are off by default
    updateSettings(t.db, { adminAlertsSms: true });
    run(t.db, 'DELETE FROM admin_alerts');
    await hook(RECEIVED('QAL0000003', '100.00', '254799999997 STRANGER'));
    expect(t.sent.at(-1)).toMatchObject({ phone: '254700000001', message: expect.stringContaining('EchoStake admin: A deposit needs a player') });
    expect(admin.userId).toBeGreaterThan(0);
  });

  it('warns about late payouts and a low balance', async () => {
    const { t, player, hook, req, adminNotes } = await setup();
    fund(t.db, player.userId, 1000);
    await req(player.token, 'POST', '/wallet/withdrawals', { amount: 100 });
    checkPayoutAlerts(t.db, Date.now() + 3 * 3600_000);
    expect(one(t.db, "SELECT title FROM notifications WHERE kind = 'system' ORDER BY id DESC LIMIT 1")!.title).toMatch(/1 late withdrawal/);
    const n = adminNotes();
    await hook(SENT('QAL0000010', '50.00', '0799111222', '1,000.00')); // balance KES 1,000 < 2,000
    expect(adminNotes()).toBeGreaterThan(n);
    expect(one(t.db, "SELECT title FROM notifications WHERE kind = 'system' AND title LIKE 'Low M-PESA%'")).toBeTruthy();
  });
});

describe('"Send next", lines and the payout report', () => {
  it('works through the queue oldest first, suggests a line, and reports the day', async () => {
    const { t, admin, player, hook, req } = await setup();
    updateSettings(t.db, { mpesaLines: 'A:Line 1,B:Line 2', lineDailyLimitKes: 1000 });
    const p2 = await registerUser(t, '0722222222');
    fund(t.db, player.userId, 1000);
    fund(t.db, p2.userId, 1000);
    await hook(RECEIVED('QLN0000001', '10.00', '254799000001 X').replace('Ksh5,000.00', 'Ksh300.00'), 'A');
    await hook(RECEIVED('QLN0000002', '10.00', '254799000002 X').replace('Ksh5,000.00', 'Ksh9,000.00'), 'B');
    const w1 = (await req(player.token, 'POST', '/wallet/withdrawals', { amount: 400 })).json().payment;
    const w2 = (await req(p2.token, 'POST', '/wallet/withdrawals', { amount: 150 })).json().payment;

    const n1 = (await req(admin.token, 'POST', '/admin/withdrawals/next')).json().next;
    expect(n1).toMatchObject({ id: w1.id, phone: '0712345678', amount: 40_000, line: 'B', waitingAfter: 1 }); // line A has only KES 300
    expect((await req(admin.token, 'POST', '/admin/withdrawals/next')).json().next.id).toBe(w1.id); // same one until it's sent
    await hook(SENT('QLN0000010', '400.00', '0712345678', '8,600.00'), 'B');
    const n2 = (await req(admin.token, 'POST', '/admin/withdrawals/next')).json().next;
    expect(n2).toMatchObject({ id: w2.id, waitingAfter: 0 });
    await hook(SENT('QLN0000011', '150.00', '0722222222', '8,450.00'), 'B');
    expect((await req(admin.token, 'POST', '/admin/withdrawals/next')).json().next).toBeNull();

    const q = (await req(admin.token, 'GET', '/admin/withdrawals/queue')).json();
    expect(q.lines).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'A', label: 'Line 1', balance: 30_000 }),
      expect.objectContaining({ key: 'B', label: 'Line 2', balance: 845_000, sentToday: 55_000, leftToday: 45_000 }),
    ]));
    const report = (await req(admin.token, 'GET', '/admin/withdrawals/report')).json();
    expect(report).toMatchObject({ sent: { count: 2, amount: 55_000 }, fees: 1400, byAdmin: [{ name: '0700000001', count: 2 }], byLine: [{ name: 'Line 2', count: 2 }] });
    expect(report.wait.averageMinutes).toBeGreaterThanOrEqual(0);
  });
});

describe('M-PESA statement import', () => {
  const CSV = (rows: string[]) =>
    ['Receipt No.,Completion Time,Initiation Time,Details,Transaction Status,Paid In,Withdrawn,Balance,Reason Type,Other Party Info,Linked Transaction ID,A/C No.', ...rows].join('\n');

  it('reads the statement, previews what is missing, and applies it once', async () => {
    const { t, admin, player, hook, req } = await setup();
    await hook(RECEIVED('QST0000001', '100.00', '254712345678 JOHN')); // already have this one
    fund(t.db, player.userId, 1000);
    const w = (await req(player.token, 'POST', '/wallet/withdrawals', { amount: 250 })).json().payment;
    const csv = CSV([
      'QST0000001,2026-12-02 09:00:00,,Pay Bill from 254712345678 - JOHN,Completed,100.00,,5000.00,,254712345678 - JOHN,,0712345678',
      'QST0000002,2026-12-02 09:10:00,,Pay Bill from 2547******678 - JOHN,Completed,300.00,,5300.00,,2547******678 - JOHN,,0712345678',
      'QST0000003,2026-12-02 09:20:00,,Pay Bill from 254799000003 - X,Completed,80.00,,5380.00,,254799000003 - X,,0700111222',
      'QST0000004,2026-12-02 09:30:00,,Business Payment to 254712345678 - JOHN,Completed,,-250.00,5130.00,,254712345678 - JOHN,,',
      'QST0000005,2026-12-02 09:40:00,,Pay Bill to KPLC,Completed,,-1000.00,4130.00,,KPLC,,123',
      'QST0000006,2026-12-02 09:50:00,,Pay Bill from 254712345678,Failed,500.00,,4130.00,,254712345678,,0712345678',
    ]);
    expect(parseStatementCsv(csv)).toHaveLength(5); // the failed line is skipped
    const pre = (await req(admin.token, 'POST', '/admin/payments/statement/preview', { csv })).json();
    expect(pre).toMatchObject({ rows: 5, alreadyHave: 1, ignoredOut: 1 });
    expect(pre.missingDeposits.map((d: { code: string }) => d.code)).toEqual(['QST0000002', 'QST0000003']);
    expect(pre.missingPayouts).toEqual([expect.objectContaining({ code: 'QST0000004', amount: 25_000, phone: '0712345678' })]);
    expect(balance(t.db, player.userId)).toBe(10_000 + 100_000 - 25_000); // preview changed nothing

    const applied = (await req(admin.token, 'POST', '/admin/payments/statement/apply', { csv })).json();
    expect(applied).toMatchObject({ credited: 1, toAssign: 1, payoutsClosed: 1 });
    expect(balance(t.db, player.userId)).toBe(10_000 + 100_000 - 25_000 + 30_000); // hidden payer, account = player
    expect(one(t.db, 'SELECT status, receipt FROM payments WHERE id = ?', w.id)).toMatchObject({ status: 'completed', receipt: 'QST0000004' });
    // Applying the same statement again changes nothing.
    expect((await req(admin.token, 'POST', '/admin/payments/statement/apply', { csv })).json()).toMatchObject({ credited: 0, toAssign: 0, payoutsClosed: 0 });
    expect((await req(admin.token, 'POST', '/admin/payments/statement/preview', { csv: 'just some text\nwith no columns' })).json().error.code).toBe('BAD_STATEMENT');
  });
});

describe('withdrawal tracker', () => {
  it('follows a withdrawal step by step: queue position, being sent (with a notification), received with the M-PESA code', async () => {
    const { t, admin, player, hook, req } = await setup();
    const p2 = await registerUser(t, '0722222223');
    fund(t.db, player.userId, 1000);
    fund(t.db, p2.userId, 1000);
    const track = async (token = player.token) => (await req(token, 'GET', '/wallet/withdrawals/track')).json();
    await req(p2.token, 'POST', '/wallet/withdrawals', { amount: 100 }); // ahead in the queue
    const w = (await req(player.token, 'POST', '/wallet/withdrawals', { amount: 300 })).json().payment;

    let item = (await track()).items[0];
    expect(item).toMatchObject({ id: w.id, amount: 30_000, stage: 'queued', manual: true, checked: false, ahead: 1, canCancel: true, receipt: null, outcome: null });
    expect(item.to).toMatch(/^07.*678$/);
    expect(item.to).not.toBe('0712345678');

    // The one ahead goes first; then ours is picked up: "being sent", and the player hears about it once.
    await req(admin.token, 'POST', '/admin/withdrawals/next');
    await hook(SENT('QTRK000001', '100.00', '0722222223'));
    expect((await track()).items[0].ahead).toBe(0);
    await req(admin.token, 'POST', '/admin/withdrawals/next');
    await req(admin.token, 'POST', '/admin/withdrawals/next'); // same admin again: no second notification
    item = (await track()).items[0];
    expect(item).toMatchObject({ stage: 'sending', canCancel: false, ahead: null });
    expect(item.sendingAt).toBeGreaterThan(0);
    expect(all(t.db, "SELECT title FROM notifications WHERE user_id = ? AND title = 'Withdrawal being sent'", player.userId)).toHaveLength(1);

    // Paid: received, with the M-PESA code, and the notification opens the tracker.
    await hook(SENT('QTRK000002', '300.00', '0712345678'));
    item = (await track()).items[0];
    expect(item).toMatchObject({ stage: 'sent', receipt: 'QTRK000002', canCancel: false });
    expect(item.doneAt).toBeGreaterThanOrEqual(item.sendingAt);
    expect(one(t.db, "SELECT link FROM notifications WHERE user_id = ? AND title = 'Withdrawal sent'", player.userId)!.link).toBe('/account/withdraw');
    // Only your own withdrawals.
    expect((await track(p2.token)).items.map((i: { id: number }) => i.id)).not.toContain(w.id);
  });

  it('shows cancelled withdrawals with what happened, and leaves out ones older than 30 days', async () => {
    const { t, player, req } = await setup();
    fund(t.db, player.userId, 1000);
    const w = (await req(player.token, 'POST', '/wallet/withdrawals', { amount: 200 })).json().payment;
    await req(player.token, 'POST', `/wallet/withdrawals/${w.id}/cancel`);
    const items = (await req(player.token, 'GET', '/wallet/withdrawals/track')).json().items;
    expect(items[0]).toMatchObject({ id: w.id, stage: 'failed', outcome: 'cancelled', reason: 'Cancelled by you', canCancel: false });
    run(t.db, 'UPDATE payments SET completed_at = ? WHERE id = ?', Date.now() - 31 * 24 * 3600_000, w.id);
    expect((await req(player.token, 'GET', '/wallet/withdrawals/track')).json().items).toHaveLength(0);
  });
});
