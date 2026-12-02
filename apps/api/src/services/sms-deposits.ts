// Deposits read from the business phone's M-PESA SMS.
//
// The phone that owns the Till / Paybill / M-PESA number runs an SMS
// forwarder that posts each incoming M-PESA message to
// /api/v1/payments/sms/<SMS_WEBHOOK_SECRET>. We read it, match the payer to a
// player and credit their wallet through the same path as Paybill deposits, so
// duplicates (same M-PESA code) are ignored and unmatched payments wait under
// Payments for an admin to assign.
//
// Least privilege: messages from any other sender are dropped without being
// stored, and M-PESA messages that are not "money received" (the business's
// own payments, airtime...) are not stored either.
import { all, one, run, type DB, type Row } from '../db.ts';
import { forbidden } from '../lib/errors.ts';
import { maskedPattern, parseMpesaSms, parseSentSms, type ParsedMpesaSms } from '../lib/mpesa-sms.ts';
import { handleSentSms, saveFloat } from './payout-queue.ts';
import { audit } from './users.ts';
import { getSettings } from './settings.ts';
import { confirmC2B } from './paybill.ts';
import { formatKES } from '../../../../packages/shared/money.ts';
import { localPhone, normalizeKenyanPhone } from '../../../../packages/shared/phone.ts';

/** SMS older than this, or dated in the future, wait for a person (could be a replayed message). */
const STALE_MS = 3 * 86_400_000;
const FUTURE_MS = 15 * 60_000;

export type SmsStatus = 'credited' | 'unmatched' | 'held' | 'duplicate' | 'unreadable' | 'ignored' | 'not_payment' | 'off' | 'paid' | 'unlinked';

export interface SmsResult {
  status: SmsStatus;
  message: string;
  code?: string;
  amount?: number;
}

/** "MPESA, M-PESA" -> ["MPESA", "M-PESA"], compared without spaces, dashes or case. */
const squash = (s: string) => s.replace(/[\s_-]/g, '').toUpperCase();
export const senderAllowed = (sender: string | null | undefined, allowed: string) =>
  !!sender && allowed.split(',').map(squash).filter(Boolean).includes(squash(sender));

export function ingestSms(
  db: DB,
  input: { sender: string | null; body: string; source: 'phone' | 'admin'; adminId?: number | null; ip?: string | null },
  now = Date.now(),
): SmsResult {
  const s = getSettings(db);
  if (input.source === 'phone' && !s.smsDepositsEnabled) return { status: 'off', message: 'SMS deposits are turned off in Settings' };
  // From the phone, only the configured sender is read. Pasted by an admin, the admin vouches for it.
  if (input.source === 'phone' && !senderAllowed(input.sender, s.smsSenderIds)) return { status: 'ignored', message: 'Not from an allowed sender: dropped' };

  // Every M-PESA message from the phone ends with the business balance: keep the latest.
  if (input.source === 'phone') saveFloat(db, input.body, now);
  // Money the business SENT: closes the withdrawal it paid (never moves wallet money).
  const sent = parseSentSms(input.body);
  if (sent) {
    const r = handleSentSms(db, sent, now);
    return { status: r.status, message: r.message, code: sent.code, amount: sent.amount };
  }
  const parsed = parseMpesaSms(input.body);
  const store = (status: Exclude<SmsStatus, 'ignored' | 'not_payment' | 'off'>, extra: { code?: string; amount?: number; payerPhone?: string | null; payerName?: string | null; userId?: number | null; note?: string; smsAt?: number | null; raw?: boolean }) =>
    run(
      db,
      'INSERT INTO sms_inbox (source, sender, code, amount, payer_phone, payer_name, status, user_id, raw, note, sms_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      input.source, input.sender ?? null, extra.code ?? null, extra.amount ?? null, extra.payerPhone ?? null, extra.payerName ?? null, status,
      extra.userId ?? null, extra.raw ? input.body.slice(0, 1000) : null, extra.note ?? null, extra.smsAt ?? null, now,
    );

  if (!parsed.ok) {
    if (parsed.kind === 'not_payment') return { status: 'not_payment', message: parsed.reason };
    // From M-PESA but unreadable: keep the text so a person can check it.
    store('unreadable', { raw: true, note: parsed.reason });
    return { status: 'unreadable', message: `${parsed.reason}. Kept for review.` };
  }

  const d = parsed.data;
  const base = { code: d.code, amount: d.amount, payerPhone: d.payerPhone, payerName: d.payerName, smsAt: d.timestamp };
  if (one(db, "SELECT 1 AS x FROM sms_inbox WHERE code = ? AND status != 'unreadable'", d.code)) {
    return { status: 'duplicate', message: `${d.code} was already received`, code: d.code, amount: d.amount };
  }
  const fee = Math.min(d.amount, s.smsDepositFeeKes * 100);
  const { target, hold } = decide(db, d, s.smsAutoCreditMaxKes * 100, now);
  const r = confirmC2B(
    db,
    { TransID: d.code, TransAmount: d.amount / 100, BillRefNumber: d.account ?? undefined, MSISDN: d.payerPhone ?? undefined, FirstName: d.payerName ?? undefined },
    now,
    { source: 'sms', fee, hold, userId: target?.id ?? null },
  );
  if (r.duplicate) {
    store('duplicate', { ...base, note: 'Already received (Paybill or SMS)' });
    return { status: 'duplicate', message: `${d.code} was already received`, code: d.code, amount: d.amount };
  }
  if (r.credited) {
    store('credited', { ...base, userId: r.userId ?? null, note: fee ? `Fee ${formatKES(fee)}` : undefined });
    audit(db, input.adminId ?? null, 'sms_deposit_credited', { code: d.code, amount: d.amount, fee, userId: r.userId, source: input.source }, input.ip ?? null, now);
    return { status: 'credited', message: `${formatKES(d.amount - fee)} credited`, code: d.code, amount: d.amount };
  }
  store(hold ? 'held' : 'unmatched', { ...base, note: hold ?? 'No player with this number' });
  return { status: hold ? 'held' : 'unmatched', message: hold ?? 'No player matched: waiting under Payments to be assigned', code: d.code, amount: d.amount };
}

const userByPhone = (db: DB, phone: string | null) => (phone ? (one(db, 'SELECT * FROM users WHERE phone = ? AND deleted_at IS NULL', phone) ?? null) : null);

/**
 * Who an SMS deposit belongs to, or why a person must decide. Money only goes
 * to a player automatically when there is exactly one clear answer:
 *  - the payer's full number (or an explicit Paybill account number) is a verified player's number;
 *  - the number isn't partly hidden by M-PESA (a stranger's number can fit the same pattern);
 *  - the payer's number and the account number don't point to two different players;
 *  - the message is recent (old messages could be replayed);
 *  - the amount is under the auto-credit limit, and the account is active.
 */
function decide(db: DB, d: ParsedMpesaSms, autoMax: number, now: number): { target: Row | null; hold: string | null } {
  if (d.amount > autoMax) return { target: null, hold: `Over the SMS auto-credit limit of ${formatKES(autoMax)}: check your M-PESA statement first` };
  if (d.timestamp != null && (now - d.timestamp > STALE_MS || d.timestamp - now > FUTURE_MS)) {
    return { target: null, hold: 'The message date is not recent: check it is a new payment before crediting' };
  }
  // Paybill: the account number the payer typed (their EchoStake number) decides who is credited.
  const byAccount = d.accountExplicit && d.account ? userByPhone(db, normalizeKenyanPhone(d.account)) : null;
  if (d.payerPhone?.includes('*') && !byAccount) {
    const pattern = maskedPattern(d.payerPhone);
    const fits = pattern ? all(db, 'SELECT phone FROM users WHERE phone LIKE ? AND length(phone) = 12 AND deleted_at IS NULL LIMIT 4', pattern).map((r) => localPhone(r.phone)) : [];
    const hint = fits.length === 0 ? 'no player fits' : fits.length <= 3 ? `players that fit: ${fits.join(', ')}` : 'several players fit';
    const typed = d.accountExplicit && d.account ? ` The account number typed (${d.account}) is not a player's number.` : '';
    return { target: null, hold: `M-PESA hid part of the number (${localPhone(d.payerPhone)}); ${hint}.${typed} Confirm who paid before crediting` };
  }
  // A hidden payer number can't be compared, so the account number alone decides.
  const byPhone = d.payerPhone?.includes('*') ? null : userByPhone(db, d.payerPhone);
  if (byPhone && byAccount && byPhone.id !== byAccount.id) {
    return { target: null, hold: `Paid from ${localPhone(byPhone.phone)} for account ${localPhone(byAccount.phone)}: two different players. Confirm which one` };
  }
  const target = byAccount ?? byPhone;
  if (!target) return { target: null, hold: null }; // unknown payer: waits to be assigned
  if (!target.verified) return { target: null, hold: `${localPhone(target.phone)} has not verified their account` };
  if (target.suspended_at) return { target: null, hold: `${localPhone(target.phone)} is suspended` };
  if (target.excluded_until && target.excluded_until > now) return { target: null, hold: `${localPhone(target.phone)} is on a break (self-excluded): consider refunding` };
  return { target, hold: null };
}

/** An admin pastes an M-PESA SMS by hand (e.g. the forwarder was off). */
export function ingestPastedSms(db: DB, adminId: number, body: string, ip: string | null, now = Date.now()) {
  const r = ingestSms(db, { sender: null, body, source: 'admin', adminId, ip }, now);
  if (r.status === 'not_payment') throw forbidden('NOT_A_DEPOSIT', `${r.message}. Only "money received" messages can be credited.`);
  return r;
}

export function recentSms(db: DB) {
  const s = getSettings(db);
  const last = one(db, "SELECT created_at FROM sms_inbox WHERE source = 'phone' ORDER BY id DESC LIMIT 1");
  return {
    enabled: s.smsDepositsEnabled,
    senders: s.smsSenderIds,
    feeKes: s.smsDepositFeeKes,
    autoCreditMaxKes: s.smsAutoCreditMaxKes,
    lastFromPhone: last ? (last.created_at as number) : null,
    items: all(db, 'SELECT i.*, u.phone AS user_phone FROM sms_inbox i LEFT JOIN users u ON u.id = i.user_id ORDER BY i.id DESC LIMIT 40').map((r) => ({
      id: r.id as number, source: r.source as 'phone' | 'admin', status: r.status as SmsStatus, code: r.code as string | null, amount: r.amount as number | null,
      payerPhone: r.payer_phone ? localPhone(r.payer_phone) : null, payerName: r.payer_name as string | null,
      player: r.user_phone ? localPhone(r.user_phone) : null, userId: r.user_id as number | null,
      note: r.note as string | null, raw: r.raw as string | null, createdAt: r.created_at as number,
    })),
  };
}
