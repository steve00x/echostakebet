// Admin payouts: send real M-Pesa (B2C) from the business account to any
// Safaricom number - refunds, prizes, corrections. This moves real money, so
// every send needs the admin's password and authenticator code, is capped by
// a daily limit, and is written to the audit log. It does not touch any
// player's EchoStake wallet.
import { randomBytes } from 'node:crypto';
import { all, one, run, tx, type DB } from '../db.ts';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.ts';
import { verifyPassword } from '../lib/auth.ts';
import { openSecret, verifyTotp } from '../lib/totp.ts';
import { audit } from './users.ts';
import { getSettings } from './settings.ts';
import { formatKES, toCents } from '../../../../packages/shared/money.ts';
import { localPhone, normalizeKenyanPhone } from '../../../../packages/shared/phone.ts';
import { b2cFailureMessage, type B2CResult, type PaymentProvider } from './payments.ts';

export const PAYOUT_LIMITS = { minKes: 10, maxKes: 150_000 };
const EAT = 3 * 3600_000;
const dayStart = (now: number) => Math.floor((now + EAT) / 86_400_000) * 86_400_000 - EAT;

/** KES sent (or still being sent) by all admins today, Nairobi time. */
export function payoutsToday(db: DB, now = Date.now()): number {
  return Number(one(db, "SELECT COALESCE(SUM(amount), 0) AS s FROM admin_payouts WHERE status != 'failed' AND created_at >= ?", dayStart(now))!.s);
}

export async function sendPayout(
  db: DB,
  provider: PaymentProvider,
  adminId: number,
  input: { phone: string; amountKes: number; reason: string; password: string; code?: string; idempotencyKey: string },
  ip: string | null,
  now = Date.now(),
) {
  const s = getSettings(db);
  if (!s.darajaEnabled) throw conflict('DARAJA_OFF', "Daraja is switched off in Settings, so money can't be sent from here. Send it from the business phone instead.");
  if (s.adminPayoutDailyKes <= 0) throw forbidden('PAYOUTS_OFF', 'Admin payouts are turned off in Settings');
  const phone = normalizeKenyanPhone(input.phone);
  if (!phone) throw badRequest('INVALID_PHONE', 'Enter a valid Safaricom number, e.g. 0712345678');
  if (!Number.isInteger(input.amountKes) || input.amountKes < PAYOUT_LIMITS.minKes || input.amountKes > PAYOUT_LIMITS.maxKes) {
    throw badRequest('INVALID_AMOUNT', `Send between KES ${PAYOUT_LIMITS.minKes} and KES ${PAYOUT_LIMITS.maxKes.toLocaleString()} at a time`);
  }
  const existing = one(db, 'SELECT id FROM admin_payouts WHERE idempotency_key = ?', input.idempotencyKey);
  if (existing) return payoutDTO(db, existing.id); // double click: already sent

  await confirmAdmin(db, adminId, input.password, input.code, ip, now);

  const amount = toCents(input.amountKes);
  const originatorId = `AP_${randomBytes(10).toString('hex')}`;
  // Big amounts wait for a second admin (CEO or Director) before any money moves.
  const needsSecond = s.dualApprovalKes > 0 && input.amountKes >= s.dualApprovalKes;
  const id = tx(db, () => {
    const used = payoutsToday(db, now);
    const limit = s.adminPayoutDailyKes * 100;
    if (used + amount > limit) {
      throw conflict('PAYOUT_LIMIT', `This would pass today's payout limit of ${formatKES(limit)} (${formatKES(Math.max(0, limit - used))} left). Raise it in Settings if needed.`);
    }
    const { id } = run(
      db,
      "INSERT INTO admin_payouts (admin_id, phone, amount, reason, originator_id, idempotency_key, status, created_at, approval) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)",
      adminId, phone, amount, input.reason, originatorId, input.idempotencyKey, now, needsSecond ? 'waiting' : null,
    );
    return id;
  });
  if (needsSecond) {
    audit(db, adminId, 'payout_requested', { payoutId: id, phone: localPhone(phone), amount, reason: input.reason }, ip, now);
    return payoutDTO(db, id);
  }
  audit(db, adminId, 'payout_sent', { payoutId: id, phone: localPhone(phone), amount, reason: input.reason }, ip, now);
  await dispatch(db, provider, id, now);
  return payoutDTO(db, id);
}

/** Confirms it's really the admin: password, plus the authenticator code when two-step login is on. */
export async function confirmAdmin(db: DB, adminId: number, password: string, code: string | undefined, ip: string | null, now = Date.now()) {
  const a = one(db, 'SELECT * FROM users WHERE id = ?', adminId)!;
  if (!(await verifyPassword(password, a.password_hash))) {
    audit(db, adminId, 'payout_denied', { reason: 'wrong password' }, ip, now);
    throw forbidden('WRONG_PASSWORD', 'Your password is incorrect');
  }
  if (a.totp_secret) {
    const step = code ? verifyTotp(openSecret(a.totp_secret), code, now, a.totp_last_step ?? null) : null;
    if (step == null) {
      audit(db, adminId, 'payout_denied', { reason: 'wrong code' }, ip, now);
      throw forbidden('MFA_INVALID', 'That authenticator code is not right. Use the newest code from your app.');
    }
    run(db, 'UPDATE users SET totp_last_step = ? WHERE id = ?', step, adminId);
  }
}

async function dispatch(db: DB, provider: PaymentProvider, id: number, now: number) {
  const p = one(db, 'SELECT * FROM admin_payouts WHERE id = ?', id)!;
  try {
    await provider.b2c({ phone: p.phone, amountKes: p.amount / 100, originatorId: p.originator_id });
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'M-Pesa could not send the money';
    run(db, "UPDATE admin_payouts SET status = 'failed', failure_reason = ?, completed_at = ? WHERE id = ?", msg, now, id);
    throw badRequest('PAYOUT_FAILED', msg);
  }
}

function takeWaiting(db: DB, id: number, adminId: number) {
  const p = one(db, "SELECT * FROM admin_payouts WHERE id = ? AND approval = 'waiting' AND status = 'pending'", id);
  if (!p) throw notFound('This payout is not waiting for approval');
  if (p.admin_id === adminId) throw conflict('SAME_ADMIN', 'A different CEO or Director must approve this. You asked for it.');
  return p;
}

/** A second admin (CEO or Director) approves a big payout: it is sent now. */
export async function approvePayout(db: DB, provider: PaymentProvider, id: number, adminId: number, input: { password: string; code?: string }, ip: string | null, now = Date.now()) {
  takeWaiting(db, id, adminId);
  if (!getSettings(db).darajaEnabled) throw conflict('DARAJA_OFF', 'Daraja is switched off in Settings. Turn it on to send this payout, or turn it down.');
  await confirmAdmin(db, adminId, input.password, input.code, ip, now);
  const changed = run(db, "UPDATE admin_payouts SET approval = 'approved', approved_by = ?, approved_at = ? WHERE id = ? AND approval = 'waiting'", adminId, now, id);
  if (changed.changes !== 1) throw conflict('ALREADY_DECIDED', 'Someone else just decided this payout');
  audit(db, adminId, 'payout_approved', { payoutId: id }, ip, now);
  await dispatch(db, provider, id, now);
  return payoutDTO(db, id);
}

/** A second admin turns a big payout down: nothing is sent. */
export function rejectPayout(db: DB, id: number, adminId: number, reason: string, ip: string | null, now = Date.now()) {
  takeWaiting(db, id, adminId);
  run(db, "UPDATE admin_payouts SET approval = 'rejected', approved_by = ?, approved_at = ?, status = 'failed', failure_reason = ?, completed_at = ? WHERE id = ?", adminId, now, `Not approved: ${reason}`, now, id);
  audit(db, adminId, 'payout_rejected', { payoutId: id, reason }, ip, now);
  return payoutDTO(db, id);
}

/** Safaricom's B2C result for an admin payout. Returns false if it wasn't one. */
export function handlePayoutResult(db: DB, payload: B2CResult, now = Date.now()): boolean {
  const r = payload.Result;
  const p = one(db, 'SELECT * FROM admin_payouts WHERE originator_id = ?', r.OriginatorConversationID);
  if (!p) return false;
  if (p.status !== 'pending') return true;
  if (r.ResultCode === 0) run(db, "UPDATE admin_payouts SET status = 'completed', receipt = ?, completed_at = ? WHERE id = ?", r.TransactionID, now, p.id);
  else run(db, "UPDATE admin_payouts SET status = 'failed', failure_reason = ?, completed_at = ? WHERE id = ?", b2cFailureMessage(Number(r.ResultCode), r.ResultDesc), now, p.id);
  audit(db, p.admin_id, r.ResultCode === 0 ? 'payout_completed' : 'payout_failed', { payoutId: p.id, receipt: r.TransactionID ?? null, desc: r.ResultDesc }, null, now);
  return true;
}

function payoutDTO(db: DB, id: number) {
  const p = one(
    db,
    'SELECT p.*, u.phone AS admin_phone, a.phone AS approver_phone FROM admin_payouts p JOIN users u ON u.id = p.admin_id LEFT JOIN users a ON a.id = p.approved_by WHERE p.id = ?',
    id,
  )!;
  return {
    id: p.id as number, phone: localPhone(p.phone), amount: p.amount as number, reason: p.reason as string, status: p.status as string,
    receipt: p.receipt as string | null, failureReason: p.failure_reason as string | null, createdAt: p.created_at as number,
    admin: localPhone(p.admin_phone), adminId: p.admin_id as number,
    approval: (p.approval ?? null) as 'waiting' | 'approved' | 'rejected' | null,
    approver: p.approver_phone ? localPhone(p.approver_phone) : null,
  };
}

export function listPayouts(db: DB, now = Date.now()) {
  const s = getSettings(db);
  return {
    items: all(db, 'SELECT id FROM admin_payouts ORDER BY id DESC LIMIT 30').map((r) => payoutDTO(db, r.id)),
    today: payoutsToday(db, now),
    dailyLimit: s.adminPayoutDailyKes * 100,
    limits: PAYOUT_LIMITS,
    dualApproval: s.dualApprovalKes * 100,
  };
}
