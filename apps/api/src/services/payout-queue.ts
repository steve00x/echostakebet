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
import { alertAdmins, checkFloatAlert } from './admin-alerts.ts';
import { getSettings } from './settings.ts';
import { darajaOn, notifyWithdrawalPaid, resolveStuckWithdrawal } from './payments.ts';
import { notify } from './notifications.ts';
import { formatKES } from '../../../../packages/shared/money.ts';
import { localPhone, maskPhone, normalizeKenyanPhone } from '../../../../packages/shared/phone.ts';

const RECEIPT = /^[A-Z0-9]{8,12}$/;

// ---------- Business M-PESA balance, read from the SMS ----------

// Several business lines (phones/SIMs) can forward SMS; each SMS says which one ("line").

/** "A:Line 1 0711…,B:Line 2" -> [{ key: 'A', label: 'Line 1 0711…' }, …]; always at least "main". */
export function businessLines(db: DB): { key: string; label: string }[] {
  const raw = getSettings(db).mpesaLines;
  const lines = raw
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const [key, ...rest] = p.split(':');
      return { key: lineKey(key!), label: rest.join(':').trim() || key!.trim() };
    })
    .filter((l) => l.key);
  return lines.length ? lines : [{ key: 'main', label: 'Business line' }];
}
export const lineKey = (s: string | null | undefined) => String(s ?? '').trim().replace(/[^A-Za-z0-9_-]/g, '').slice(0, 20) || 'main';

type FloatMap = Record<string, { amount: number; at: number }>;
function floatMap(db: DB): FloatMap {
  const r = one(db, "SELECT value FROM settings WHERE key = 'mpesa.float'");
  if (!r) return {};
  const v = JSON.parse(r.value);
  return typeof v?.amount === 'number' ? { main: v } : v; // older single-line value
}

export function saveFloat(db: DB, text: string, now = Date.now(), line = 'main') {
  const amount = parseMpesaBalance(text);
  if (amount == null) return;
  const map = floatMap(db);
  map[lineKey(line)] = { amount, at: now };
  run(db, "INSERT INTO settings (key, value) VALUES ('mpesa.float', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", JSON.stringify(map));
  checkFloatAlert(db, lineKey(line), amount, now);
}

const dayStartEAT = (now: number) => Math.floor((now + 3 * 3600_000) / 86_400_000) * 86_400_000 - 3 * 3600_000;

/** Each line's last known balance and what it has sent today (for its daily M-PESA limit). */
export function lineStatus(db: DB, now = Date.now()) {
  const map = floatMap(db);
  const limit = getSettings(db).lineDailyLimitKes * 100;
  const keys = new Set([...businessLines(db).map((l) => l.key), ...Object.keys(map)]);
  const labels = new Map(businessLines(db).map((l) => [l.key, l.label]));
  return [...keys].map((key) => {
    const sentToday = Number(one(db, "SELECT COALESCE(SUM(amount), 0) AS s FROM mpesa_sent WHERE COALESCE(line, 'main') = ? AND created_at >= ?", key, dayStartEAT(now))!.s);
    return {
      key, label: labels.get(key) ?? key,
      balance: map[key]?.amount ?? null, at: map[key]?.at ?? null,
      sentToday, dailyLimit: limit || null, leftToday: limit ? Math.max(0, limit - sentToday) : null,
    };
  });
}

/** All lines together: total balance and the latest reading. */
export function readFloat(db: DB): { amount: number; at: number } | null {
  const vals = Object.values(floatMap(db));
  if (!vals.length) return null;
  return { amount: vals.reduce((t, v) => t + v.amount, 0), at: Math.max(...vals.map((v) => v.at)) };
}

/** The line best placed to send this amount: enough balance and daily room, most balance first. */
export function suggestLine(lines: ReturnType<typeof lineStatus>, amount: number) {
  const ok = lines.filter((l) => (l.balance == null || l.balance >= amount) && (l.leftToday == null || l.leftToday >= amount));
  return (ok.length ? ok : lines).slice().sort((a, b) => (b.balance ?? 0) - (a.balance ?? 0))[0]?.key ?? null;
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
  const lines = lineStatus(db, now);
  return {
    lines,
    items: rows.map((p) => ({
      line: lines.length > 1 ? suggestLine(lines, Number(p.amount)) : null,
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

/**
 * "Send next": the admin's current one if they're already sending, otherwise
 * the oldest waiting withdrawal, locked to them. Null when nothing is waiting.
 */
export function claimNext(db: DB, adminId: number, now = Date.now()) {
  const mine = one(db, "SELECT id FROM payments WHERE direction = 'withdrawal' AND status = 'pending' AND manual_state = 'sending' AND manual_by = ? ORDER BY manual_at LIMIT 1", adminId);
  const next = mine ?? one(db, "SELECT id FROM payments WHERE direction = 'withdrawal' AND status = 'pending' AND manual_state = 'queued' ORDER BY COALESCE(reviewed_at, created_at), id LIMIT 1");
  if (!next) return null;
  if (!mine) claimPayout(db, next.id, adminId, now);
  const p = one(db, 'SELECT * FROM payments WHERE id = ?', next.id)!;
  const lines = lineStatus(db, now);
  const waitingAfter = Number(one(db, "SELECT COUNT(*) AS n FROM payments WHERE direction = 'withdrawal' AND status = 'pending' AND manual_state = 'queued'")!.n);
  return {
    id: p.id as number, userId: p.user_id as number, phone: localPhone(p.phone), amount: p.amount as number, createdAt: p.created_at as number,
    line: lines.length > 1 ? suggestLine(lines, Number(p.amount)) : null, waitingAfter,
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
    // Tell the player once (not again if the same admin re-opens it).
    if (p.manual_state !== 'sending') {
      notify(db, p.user_id, { kind: 'wallet', title: 'Withdrawal being sent', body: `We're sending your ${formatKES(p.amount)} to M-PESA now.`, link: '/account/withdraw' }, now);
    }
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

export type WithdrawalStage = 'checking' | 'queued' | 'sending' | 'sent' | 'failed';

/**
 * The player's withdrawal tracker: everything still on its way plus those
 * finished in the last 30 days, each with where it is now and when each step
 * happened (Requested → Checked → In the queue → Sending → Received).
 */
export function myWithdrawals(db: DB, userId: number, now = Date.now()) {
  const s = getSettings(db);
  const rows = all(
    db,
    `SELECT * FROM payments WHERE user_id = ? AND direction = 'withdrawal' AND (status = 'pending' OR completed_at > ?)
      ORDER BY id DESC LIMIT 15`,
    userId, now - 30 * 24 * 3600_000,
  );
  return {
    items: rows.map((p) => {
      const manual = p.manual_state != null || p.manual_at != null;
      const stage: WithdrawalStage = p.status === 'completed'
        ? 'sent'
        : p.status === 'failed'
          ? 'failed'
          : p.review_status === 'held'
            ? 'checking'
            : p.manual_state === 'queued'
              ? 'queued'
              : 'sending';
      // In the queue: how many are ahead (the same order admins send them in).
      const ahead = stage === 'queued'
        ? Number(one(
          db,
          `SELECT COUNT(*) AS n FROM payments WHERE direction = 'withdrawal' AND status = 'pending' AND manual_state IS NOT NULL AND id != ?
            AND (COALESCE(reviewed_at, created_at) < ? OR (COALESCE(reviewed_at, created_at) = ? AND id < ?))`,
          p.id, p.reviewed_at ?? p.created_at, p.reviewed_at ?? p.created_at, p.id,
        )!.n)
        : null;
      const reason = (p.failure_reason ?? null) as string | null;
      return {
        id: p.id as number,
        amount: p.amount as number,
        to: maskPhone(p.phone),
        stage,
        /** Went through a security check by our team. */
        checked: p.review_status != null,
        /** Sent by hand from the business line (has a queue), or straight to M-PESA. */
        manual,
        requestedAt: p.created_at as number,
        checkedAt: p.review_status === 'approved' ? ((p.reviewed_at ?? null) as number | null) : null,
        sendingAt: (manual ? p.manual_at : p.review_status ? p.reviewed_at : p.created_at) as number | null ?? null,
        doneAt: (p.completed_at ?? null) as number | null,
        receipt: stage === 'sent' ? ((p.receipt ?? null) as string | null) : null,
        outcome: stage !== 'failed' ? null : reason === 'Cancelled by you' ? 'cancelled' : p.review_status === 'rejected' ? 'declined' : 'reversed',
        reason: stage === 'failed' ? reason : null,
        ahead,
        canCancel: stage !== 'failed' && stage !== 'sent' && s.withdrawCancelEnabled && (p.manual_state === 'queued' || (p.review_status === 'held' && !p.first_approved_by)),
      };
    }),
    hours: darajaOn(db) ? null : { start: s.payoutHoursStart, end: s.payoutHoursEnd },
  };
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
    hours: darajaOn(db) ? null : { start: s.payoutHoursStart, end: s.payoutHoursEnd },
  };
}

// ---------- "Sent to" SMS from the business phone ----------

/**
 * Links a "sent to" SMS to the withdrawal it pays: same registered number and
 * exact amount. One being sent wins over one still queued; if two equal ones
 * exist (same player, same amount) the oldest is closed. Otherwise it waits.
 */
export function handleSentSms(db: DB, d: ParsedSentSms, now = Date.now(), line = 'main'): { status: 'paid' | 'unlinked' | 'duplicate'; message: string; paymentId?: number } {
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
    'INSERT INTO mpesa_sent (code, amount, phone, name, cost, payment_id, note, sms_at, created_at, line) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    d.code, d.amount, d.phone, d.name, d.cost, match?.id ?? null, note, d.timestamp, now, lineKey(line),
  );
  const ls = lineStatus(db, now).find((l) => l.key === lineKey(line));
  if (ls?.dailyLimit && ls.leftToday != null && ls.leftToday < ls.dailyLimit * 0.2) {
    alertAdmins(db, 'line_limit', `${ls.label} is near its daily M-PESA limit`, `${formatKES(ls.leftToday)} left today. Send from another line.`, '/admin/payments', now);
  }
  if (!match) {
    alertAdmins(db, 'unlinked_sent', 'M-PESA payment sent but not linked', `${formatKES(d.amount)} to ${d.phone ? localPhone(d.phone) : 'a hidden number'} didn't match a withdrawal being sent.`, '/admin/payments', now);
  }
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

// ---------- Daily payout report ----------

/** One Nairobi day of withdrawals: sent, fees, waiting times, who sent them and from which line. */
export function payoutReport(db: DB, date: string) {
  const from = Date.parse(`${date}T00:00:00Z`) - 3 * 3600_000;
  if (!Number.isFinite(from)) throw badRequest('BAD_DATE', 'Use YYYY-MM-DD');
  const to = from + 86_400_000;
  const sent = all(
    db,
    `SELECT p.*, ms.cost, ms.line, a.phone AS admin_phone FROM payments p
       LEFT JOIN mpesa_sent ms ON ms.payment_id = p.id LEFT JOIN users a ON a.id = p.manual_by
      WHERE p.direction = 'withdrawal' AND p.status = 'completed' AND p.completed_at >= ? AND p.completed_at < ?`,
    from, to,
  );
  const failed = all(db, "SELECT failure_reason FROM payments WHERE direction = 'withdrawal' AND status = 'failed' AND completed_at >= ? AND completed_at < ?", from, to);
  const waits = sent.map((p) => Number(p.completed_at) - Number(p.created_at)).sort((a, b) => a - b);
  const late = getSettings(db).payoutLateMinutes * 60_000;
  const group = (key: (p: (typeof sent)[number]) => string) => {
    const m = new Map<string, { count: number; amount: number }>();
    for (const p of sent) {
      const k = key(p);
      const g = m.get(k) ?? { count: 0, amount: 0 };
      g.count++;
      g.amount += Number(p.amount);
      m.set(k, g);
    }
    return [...m.entries()].map(([name, g]) => ({ name, ...g })).sort((a, b) => b.amount - a.amount);
  };
  const labels = new Map(businessLines(db).map((l) => [l.key, l.label]));
  return {
    date,
    sent: { count: sent.length, amount: sent.reduce((t, p) => t + Number(p.amount), 0) },
    /** What M-PESA charged to send them (from the "sent to" SMS; B2C fees aren't in an SMS). */
    fees: sent.reduce((t, p) => t + Number(p.cost ?? 0), 0),
    wait: waits.length
      ? { averageMinutes: Math.round(waits.reduce((t, w) => t + w, 0) / waits.length / 60_000), medianMinutes: Math.round(waits[Math.floor(waits.length / 2)]! / 60_000), longestMinutes: Math.round(waits.at(-1)! / 60_000), late: waits.filter((w) => w > late).length }
      : null,
    cancelled: failed.filter((f) => f.failure_reason === 'Cancelled by you').length,
    refunded: failed.filter((f) => f.failure_reason !== 'Cancelled by you').length,
    byAdmin: group((p) => (p.admin_phone ? localPhone(p.admin_phone) : 'Automatic (Daraja)')),
    byLine: group((p) => (p.line ? (labels.get(p.line) ?? p.line) : p.admin_phone ? 'Code entered by hand' : 'Daraja B2C')),
  };
}
