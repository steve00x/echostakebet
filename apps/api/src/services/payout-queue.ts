// Withdrawals paid by hand from the business phone (Daraja off).
//
//   player asks -> money held, withdrawal "queued"
//   admin taps "I'm sending" -> "sending" (locked to that admin)
//   admin sends from the business phone's M-PESA to the player's registered number
//   M-PESA's "sent to" SMS comes back through the forwarder -> matched -> paid
//
// A "sent to" SMS never moves wallet money: it only marks a withdrawal paid.
// It must match the player's registered number and the exact amount; anything
// that doesn't match waits under "Sent but not linked" for a person.
import { all, one, run, tx, type DB } from '../db.ts';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.ts';
import { parseMpesaBalance, type ParsedSentSms } from '../lib/mpesa-sms.ts';
import { audit } from './users.ts';
import { bus } from '../lib/events.ts';
import { getSettings } from './settings.ts';
import { notifyWithdrawalPaid, resolveStuckWithdrawal } from './payments.ts';
import { notify } from './notifications.ts';
import { formatKES } from '../../../../packages/shared/money.ts';
import { localPhone, normalizeKenyanPhone } from '../../../../packages/shared/phone.ts';

const RECEIPT = /^[A-Z0-9]{8,12}$/;

// ---------- Business M-PESA balance, read from the SMS ----------

export function saveFloat(db: DB, text: string, now = Date.now()) {
  const amount = parseMpesaBalance(text);
  if (amount == null) return;
  run(db, "INSERT INTO settings (key, value) VALUES ('mpesa.float', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", JSON.stringify({ amount, at: now }));
}

export function readFloat(db: DB): { amount: number; at: number } | null {
  const r = one(db, "SELECT value FROM settings WHERE key = 'mpesa.float'");
  return r ? JSON.parse(r.value) : null;
}

// ---------- The queue ----------

function getQueued(db: DB, id: number) {
  const p = one(db, "SELECT * FROM payments WHERE id = ? AND direction = 'withdrawal' AND status = 'pending' AND manual_state IS NOT NULL", id);
  if (!p) throw notFound('This withdrawal is not waiting to be sent');
  return p;
}

export function payoutQueue(db: DB, now = Date.now()) {
  const s = getSettings(db);
  const rows = all(
    db,
    `SELECT p.*, a.phone AS admin_phone FROM payments p LEFT JOIN users a ON a.id = p.manual_by
      WHERE p.direction = 'withdrawal' AND p.status = 'pending' AND p.manual_state IS NOT NULL ORDER BY p.id`,
  );
  const waiting = rows.reduce((t, p) => t + Number(p.amount), 0);
  const float = readFloat(db);
  return {
    items: rows.map((p) => ({
      id: p.id as number, userId: p.user_id as number, phone: localPhone(p.phone), amount: p.amount as number, createdAt: p.created_at as number,
      state: p.manual_state as 'queued' | 'sending', by: p.admin_phone ? localPhone(p.admin_phone) : null, byId: p.manual_by as number | null, since: p.manual_at as number | null,
      late: now - (p.reviewed_at ?? p.created_at) > s.payoutLateMinutes * 60_000,
    })),
    waiting,
    float,
    /** True when the last known business balance can't cover what's waiting. */
    short: float ? float.amount < waiting : null,
    hours: { start: s.payoutHoursStart, end: s.payoutHoursEnd },
    unlinked: unlinkedSent(db),
  };
}

/** "I'm sending this one": locks it to the admin so two people don't pay it twice. */
export function claimPayout(db: DB, id: number, adminId: number, now = Date.now()) {
  return tx(db, () => {
    const p = getQueued(db, id);
    if (p.manual_state === 'sending' && p.manual_by !== adminId) {
      const who = one(db, 'SELECT phone FROM users WHERE id = ?', p.manual_by);
      throw conflict('ALREADY_SENDING', `${who ? localPhone(who.phone) : 'Another admin'} is already sending this one`);
    }
    run(db, "UPDATE payments SET manual_state = 'sending', manual_by = ?, manual_at = ? WHERE id = ?", adminId, now, id);
    return { phone: localPhone(p.phone), amount: p.amount as number };
  });
}

export function releasePayout(db: DB, id: number, adminId: number) {
  const p = getQueued(db, id);
  if (p.manual_state !== 'sending') throw conflict('NOT_SENDING', 'Nobody is sending this one');
  if (p.manual_by !== adminId) throw forbidden('NOT_YOURS', 'Only the admin sending it can put it back');
  run(db, "UPDATE payments SET manual_state = 'queued', manual_by = NULL, manual_at = NULL WHERE id = ?", id);
}

/** Marks a withdrawal paid with its M-PESA code (typed by an admin, or from the "sent to" SMS). */
export function markPayoutSent(db: DB, id: number, receiptInput: string, adminId: number | null, ip: string | null, now = Date.now(), via: 'admin' | 'sms' = 'admin') {
  const receipt = receiptInput.trim().toUpperCase();
  if (!RECEIPT.test(receipt)) throw badRequest('INVALID_RECEIPT', 'Enter the M-PESA code from the confirmation message (e.g. QX12AB34CD)');
  return tx(db, () => {
    const p = getQueued(db, id);
    if (one(db, 'SELECT 1 AS x FROM payments WHERE receipt = ? AND id != ?', receipt, id)) throw conflict('RECEIPT_USED', 'That M-PESA code is already recorded on another payment');
    run(db, "UPDATE payments SET status = 'completed', receipt = ?, completed_at = ?, manual_state = NULL WHERE id = ? AND status = 'pending'", receipt, now, id);
    notifyWithdrawalPaid(db, p.user_id, p.amount, p.phone, receipt, now);
    audit(db, adminId, 'withdrawal_paid_by_hand', { paymentId: id, userId: p.user_id, amount: p.amount, receipt, via }, ip, now);
    return { receipt };
  });
}

/** Admin gives the money back instead of sending it. */
export function refundPayout(db: DB, id: number, adminId: number, reason: string, ip: string | null, now = Date.now()) {
  getQueued(db, id);
  run(db, 'UPDATE payments SET manual_state = NULL WHERE id = ?', id);
  resolveStuckWithdrawal(db, id, adminId, { action: 'refund', reason }, ip, now);
}

/** The player cancels a withdrawal nobody has started sending yet. */
export function cancelWithdrawal(db: DB, userId: number, id: number, ip: string | null, now = Date.now()) {
  if (!getSettings(db).withdrawCancelEnabled) throw forbidden('CANCEL_OFF', 'Withdrawals can’t be cancelled right now. Contact Support.');
  return tx(db, () => {
    const p = one(db, "SELECT * FROM payments WHERE id = ? AND user_id = ? AND direction = 'withdrawal' AND status = 'pending'", id, userId);
    if (!p) throw notFound('Withdrawal not found');
    const waiting = p.manual_state === 'queued' || (p.review_status === 'held' && !p.first_approved_by);
    if (!waiting) throw conflict('ALREADY_SENDING', 'This withdrawal is already being sent and can’t be cancelled');
    run(db, "UPDATE payments SET status = 'failed', failure_reason = 'Cancelled by you', completed_at = ?, manual_state = NULL, review_status = CASE WHEN review_status = 'held' THEN 'rejected' ELSE review_status END WHERE id = ?", now, id);
    run(db, "INSERT INTO ledger (user_id, amount, kind, ref, description, created_at) VALUES (?, ?, 'withdrawal_reversal', ?, 'Withdrawal cancelled', ?)", userId, p.amount, `payment:${id}`, now);
    audit(db, userId, 'withdrawal_cancelled', { paymentId: id, amount: p.amount }, ip, now);
    notify(db, userId, { kind: 'wallet', title: 'Withdrawal cancelled', body: `${formatKES(p.amount)} is back in your wallet.`, link: '/account/transactions' }, now);
    return { amount: p.amount as number };
  });
}

/** The player's withdrawals still waiting, for the Withdraw page. */
export function myPendingWithdrawals(db: DB, userId: number) {
  const s = getSettings(db);
  return {
    items: all(db, "SELECT * FROM payments WHERE user_id = ? AND direction = 'withdrawal' AND status = 'pending' ORDER BY id DESC LIMIT 10", userId).map((p) => ({
      id: p.id as number, amount: p.amount as number, createdAt: p.created_at as number,
      step: (p.manual_state === 'sending' ? 'sending' : p.review_status === 'held' ? 'checking' : 'queued') as 'checking' | 'queued' | 'sending',
      canCancel: s.withdrawCancelEnabled && (p.manual_state === 'queued' || (p.review_status === 'held' && !p.first_approved_by)),
    })),
    hours: s.darajaEnabled ? null : { start: s.payoutHoursStart, end: s.payoutHoursEnd },
  };
}

// ---------- "Sent to" SMS from the business phone ----------

/**
 * Links a "sent to" SMS to the withdrawal it pays: same registered number and
 * exact amount. One being sent wins over one still queued; if two equal ones
 * exist (same player, same amount) the oldest is closed. Otherwise it waits.
 */
export function handleSentSms(db: DB, d: ParsedSentSms, now = Date.now()): { status: 'paid' | 'unlinked' | 'duplicate'; message: string; paymentId?: number } {
  if (one(db, 'SELECT 1 AS x FROM mpesa_sent WHERE code = ?', d.code)) return { status: 'duplicate', message: `${d.code} was already received` };
  const phone = d.phone && !d.phone.includes('*') ? normalizeKenyanPhone(d.phone) : null;
  const match = phone
    ? one(
        db,
        `SELECT id FROM payments WHERE direction = 'withdrawal' AND status = 'pending' AND manual_state IS NOT NULL AND phone = ? AND amount = ?
          ORDER BY (manual_state = 'sending') DESC, id LIMIT 1`,
        phone, d.amount,
      )
    : null;
  const note = !phone ? 'Number hidden or missing in the SMS' : match ? null : 'No withdrawal waiting for this number and amount';
  const { id } = run(
    db,
    'INSERT INTO mpesa_sent (code, amount, phone, name, cost, payment_id, note, sms_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    d.code, d.amount, d.phone, d.name, d.cost, match?.id ?? null, note, d.timestamp, now,
  );
  if (!match) return { status: 'unlinked', message: `Sent ${formatKES(d.amount)} but ${note!.toLowerCase()}: link it under Payouts to send` };
  try {
    markPayoutSent(db, match.id, d.code, null, null, now, 'sms');
  } catch (e) {
    run(db, 'UPDATE mpesa_sent SET payment_id = NULL, note = ? WHERE id = ?', e instanceof Error ? e.message : 'Could not link', id);
    return { status: 'unlinked', message: e instanceof Error ? e.message : 'Could not link' };
  }
  return { status: 'paid', message: `Withdrawal #${match.id} marked sent (${d.code})`, paymentId: match.id as number };
}

export function unlinkedSent(db: DB) {
  return all(db, 'SELECT * FROM mpesa_sent WHERE payment_id IS NULL ORDER BY id DESC LIMIT 50').map((r) => ({
    id: r.id as number, code: r.code as string, amount: r.amount as number, phone: r.phone ? localPhone(r.phone) : null, name: r.name as string | null,
    note: r.note as string | null, createdAt: r.created_at as number,
  }));
}

/** An admin links a "sent to" SMS to the withdrawal it paid (e.g. sent to the wrong number, or not marked sending). */
export function linkSent(db: DB, sentId: number, paymentId: number, adminId: number, ip: string | null, now = Date.now()) {
  const s = one(db, 'SELECT * FROM mpesa_sent WHERE id = ? AND payment_id IS NULL', sentId);
  if (!s) throw notFound('This M-PESA payment is already linked');
  const p = getQueued(db, paymentId);
  if (p.amount !== s.amount) throw conflict('AMOUNT_DIFFERS', `The withdrawal is ${formatKES(p.amount)} but ${formatKES(s.amount)} was sent. Check before linking.`);
  markPayoutSent(db, paymentId, s.code, adminId, ip, now);
  run(db, 'UPDATE mpesa_sent SET payment_id = ?, linked_by = ?, note = NULL WHERE id = ?', paymentId, adminId, sentId);
  return { receipt: s.code as string };
}

/** Dismisses a "sent to" SMS that wasn't a withdrawal (e.g. rent, a supplier). */
export function dismissSent(db: DB, sentId: number, adminId: number, ip: string | null) {
  const r = run(db, "UPDATE mpesa_sent SET payment_id = 0, linked_by = ?, note = 'Not a withdrawal' WHERE id = ? AND payment_id IS NULL", adminId, sentId);
  if (r.changes !== 1) throw notFound('Already handled');
  audit(db, adminId, 'mpesa_sent_dismissed', { sentId }, ip);
}

// ---------- The EchoStake message that follows the M-PESA one ----------

export const withdrawalSmsText = (amount: number, phone: string, receipt: string) =>
  `EchoStake: Your withdrawal of ${formatKES(amount)} has been sent to ${localPhone(phone).slice(0, 4)}***${phone.slice(-3)}. M-PESA ref ${receipt}. Thank you for playing with EchoStake.`;

/**
 * The admin's "Send EchoStake message" button: texts the player that their
 * withdrawal was sent (again, if needed). At most once a minute per withdrawal.
 */
export function sendWithdrawalMessage(db: DB, sms: { send(phone: string, message: string): void }, paymentId: number, adminId: number | null, ip: string | null, now = Date.now()) {
  const p = one(db, "SELECT * FROM payments WHERE id = ? AND direction = 'withdrawal'", paymentId);
  if (!p) throw notFound('Withdrawal not found');
  if (p.status !== 'completed' || !p.receipt) throw conflict('NOT_SENT', 'Only a withdrawal that has been sent (with its M-PESA code) can be confirmed to the player');
  const recent = one(db, "SELECT 1 AS x FROM audit_log WHERE action = 'withdrawal_sms_sent' AND json_extract(detail, '$.paymentId') = ? AND created_at > ?", paymentId, now - 60_000);
  if (recent) throw conflict('JUST_SENT', 'The message was sent less than a minute ago');
  const text = withdrawalSmsText(p.amount, p.phone, p.receipt);
  sms.send(p.phone, text);
  audit(db, adminId, 'withdrawal_sms_sent', { paymentId, userId: p.user_id }, ip, now);
  return { to: localPhone(p.phone), text };
}

/** Recently sent withdrawals, so the admin can (re)send the EchoStake message. */
export function recentlySent(db: DB, limit = 15) {
  return all(
    db,
    `SELECT p.*, (SELECT MAX(created_at) FROM audit_log a WHERE a.action = 'withdrawal_sms_sent' AND json_extract(a.detail, '$.paymentId') = p.id) AS sms_at
       FROM payments p WHERE p.direction = 'withdrawal' AND p.status = 'completed' ORDER BY p.completed_at DESC LIMIT ?`,
    limit,
  ).map((p) => ({
    id: p.id as number, userId: p.user_id as number, phone: localPhone(p.phone), amount: p.amount as number, receipt: p.receipt as string | null,
    sentAt: p.completed_at as number, messagedAt: (p.sms_at ?? null) as number | null,
  }));
}

/** Sends the EchoStake message automatically right after each paid withdrawal (when switched on). */
export function followMpesaWithEchoStakeSms(db: DB, sms: { send(phone: string, message: string): void }) {
  const handler = ({ db: from, paymentId }: { db: object; paymentId: number }) => {
    if (from !== db || !getSettings(db).smsWithdrawalAlerts) return;
    try {
      sendWithdrawalMessage(db, sms, paymentId, null, null);
    } catch (e) {
      console.error('[sms] withdrawal message failed', e instanceof Error ? e.message : e);
    }
  };
  bus.on('withdrawal:paid', handler);
  return () => bus.off('withdrawal:paid', handler);
}
