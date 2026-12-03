// "I've paid": after paying the Paybill, a player types the M-PESA code.
//  - Already credited to them: they see it at once.
//  - Not received yet: the claim waits and settles when the SMS (or statement) arrives.
//  - Received but waiting for an admin (no match / held): the admin sees who claimed it.
//  - Credited to someone else, or no SMS after a while: an admin checks.
// A claim never credits money by itself; only the M-PESA record does. The claim
// can say WHO the record belongs to: when M-PESA hid digits of the payer's number
// and exactly one player, whose number fits, typed the code, they are credited
// at once (still within the auto-credit and per-player limits).
import { all, one, run, tx, type DB } from '../db.ts';
import { creditHeldByClaim } from './sms-deposits.ts';
import { badRequest, notFound, tooMany } from '../lib/errors.ts';
import { notify } from './notifications.ts';
import { assertMoneyRegion, audit, getActiveUser } from './users.ts';
import { alertAdmins } from './admin-alerts.ts';
import { formatKES } from '../../../../packages/shared/money.ts';
import { localPhone } from '../../../../packages/shared/phone.ts';

export type ClaimStatus = 'waiting' | 'credited' | 'review' | 'rejected';
/** M-PESA codes are exactly 10 letters and numbers. Anything else is a wrong code: no guessing, no fixing. */
const CODE = /^[A-Z0-9]{10}$/;
/** A claim with no M-PESA record after this long goes to an admin. */
export const CLAIM_REVIEW_AFTER_MS = 30 * 60_000;

/** Brings every claim for this M-PESA code up to date with what we know about the payment. */
export function settleClaims(db: DB, code: string, now = Date.now()) {
  const claims = all(db, "SELECT * FROM deposit_claims WHERE code = ? AND status IN ('waiting', 'review')", code);
  if (!claims.length) return;
  const paid = one(db, "SELECT id, user_id, amount FROM payments WHERE direction = 'deposit' AND status = 'completed' AND receipt = ? ORDER BY id DESC LIMIT 1", code);
  const open = one(db, 'SELECT id, amount FROM paybill_unmatched WHERE trans_id = ? AND resolved_at IS NULL', code);
  for (const c of claims) {
    if (paid && paid.user_id === c.user_id) {
      run(db, "UPDATE deposit_claims SET status = 'credited', payment_id = ?, note = NULL, resolved_at = ? WHERE id = ?", paid.id, now, c.id);
    } else if (paid) {
      run(db, "UPDATE deposit_claims SET status = 'review', note = 'This payment was credited to another account' WHERE id = ?", c.id);
      alertAdmins(db, 'claim_review', 'A player says a deposit is theirs', `M-PESA ${code} was credited to another account. Check who paid.`, '/admin/payments', now);
    } else if (open) {
      run(db, "UPDATE deposit_claims SET status = 'review', note = 'Received: our team is checking it' WHERE id = ?", c.id);
      run(db, 'UPDATE paybill_unmatched SET claimed_by = COALESCE(claimed_by, ?) WHERE id = ?', c.user_id, open.id);
    }
  }
}

export function claimDeposit(db: DB, userId: number, raw: string, ip: string | null, now = Date.now()) {
  assertMoneyRegion(getActiveUser(db, userId));
  const code = raw.trim().toUpperCase();
  if (!CODE.test(code)) {
    throw badRequest('INVALID_CODE', 'Wrong code. M-PESA codes are exactly 10 letters and numbers, like QGH7AB12CD. Check the SMS and try again.');
  }
  const open = Number(one(db, "SELECT COUNT(*) AS n FROM deposit_claims WHERE user_id = ? AND status IN ('waiting', 'review')", userId)!.n);
  if (open >= 5 && !one(db, 'SELECT 1 AS x FROM deposit_claims WHERE user_id = ? AND code = ?', userId, code)) {
    throw tooMany('You already have 5 payments being checked. We will get back to you soon.');
  }
  run(db, "INSERT OR IGNORE INTO deposit_claims (user_id, code, status, created_at) VALUES (?, ?, 'waiting', ?)", userId, code, now);
  // Kept only because M-PESA hid digits of the number, and this player's number fits: credit now.
  const auto = tx(db, () => creditHeldByClaim(db, code, now));
  settleClaims(db, code, now);
  if (auto) audit(db, userId, 'deposit_claim_auto_credited', { code }, ip, now);
  const c = one(db, 'SELECT * FROM deposit_claims WHERE user_id = ? AND code = ?', userId, code)!;
  audit(db, userId, 'deposit_claimed', { code, status: c.status }, ip, now);
  return claimDTO(db, c);
}

function claimDTO(db: DB, c: Record<string, any>) {
  const p = c.payment_id ? one(db, 'SELECT amount FROM payments WHERE id = ?', c.payment_id) : null;
  return {
    id: c.id as number, code: c.code as string, status: c.status as ClaimStatus, createdAt: c.created_at as number,
    amount: p ? (p.amount as number) : null,
    message:
      c.status === 'credited' ? `Credited${p ? `: ${formatKES(p.amount)}` : ''}. It's in your wallet.`
        : c.status === 'rejected' ? (c.note ?? 'We could not match this payment. Contact Support.')
          : c.status === 'review' ? 'Our team is checking this payment. We will notify you.'
            : "We haven't received this payment yet. It usually arrives within a minute; we'll credit it as soon as it does.",
  };
}

export function myClaims(db: DB, userId: number) {
  return all(db, 'SELECT * FROM deposit_claims WHERE user_id = ? ORDER BY id DESC LIMIT 10', userId).map((c) => claimDTO(db, c));
}

/** Claims with no M-PESA record after a while go to admins. Runs with the payout checks. */
export function reviewStaleClaims(db: DB, now = Date.now()) {
  const r = run(db, "UPDATE deposit_claims SET status = 'review', note = 'No M-PESA message received for this code' WHERE status = 'waiting' AND created_at < ?", now - CLAIM_REVIEW_AFTER_MS);
  if (r.changes > 0) alertAdmins(db, 'claim_review', `${r.changes} deposit claim${r.changes === 1 ? '' : 's'} to check`, 'Players say they paid, but no M-PESA message has arrived. Check the statement.', '/admin/payments', now);
}

/** For admins: claims to check, with what we know. */
export function claimsToReview(db: DB) {
  return all(
    db,
    `SELECT c.*, u.phone AS user_phone,
            (SELECT id FROM paybill_unmatched pu WHERE pu.trans_id = c.code AND pu.resolved_at IS NULL) AS unmatched_id,
            (SELECT p.user_id FROM payments p WHERE p.receipt = c.code AND p.direction = 'deposit' AND p.status = 'completed' LIMIT 1) AS credited_to
       FROM deposit_claims c JOIN users u ON u.id = c.user_id WHERE c.status = 'review' ORDER BY c.id`,
  ).map((c) => ({
    id: c.id as number, code: c.code as string, userId: c.user_id as number, phone: localPhone(c.user_phone), createdAt: c.created_at as number,
    note: c.note as string | null, unmatchedId: c.unmatched_id as number | null, creditedToOther: c.credited_to != null && c.credited_to !== c.user_id,
  }));
}

/** An admin closes a claim that doesn't hold up; the player is told why. */
export function rejectClaim(db: DB, id: number, adminId: number, reason: string, ip: string | null, now = Date.now()) {
  const c = one(db, "SELECT * FROM deposit_claims WHERE id = ? AND status IN ('waiting', 'review')", id);
  if (!c) throw notFound('Claim not found or already closed');
  run(db, "UPDATE deposit_claims SET status = 'rejected', note = ?, resolved_at = ?, resolved_by = ? WHERE id = ?", reason, now, adminId, id);
  notify(db, c.user_id, { kind: 'wallet', title: 'About your M-PESA payment', body: `${c.code}: ${reason}`, link: '/account/deposit' }, now);
  audit(db, adminId, 'deposit_claim_rejected', { claimId: id, code: c.code, userId: c.user_id, reason }, ip, now);
}
