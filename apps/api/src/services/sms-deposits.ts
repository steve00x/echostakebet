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
import { handleSentSms, lineKey, saveFloat } from './payout-queue.ts';
import { alertAdmins } from './admin-alerts.ts';
import { settleClaims } from './deposit-claims.ts';
import { audit } from './users.ts';
import { notify } from './notifications.ts';
import { getSettings } from './settings.ts';
import { confirmC2B, creditUnmatchedTo } from './paybill.ts';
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
  input: { sender: string | null; body: string; source: 'phone' | 'admin'; adminId?: number | null; ip?: string | null; line?: string | null },
  now = Date.now(),
): SmsResult {
  const s = getSettings(db);
  // Any message from the phone (even one we drop) proves the forwarder is alive.
  if (input.source === 'phone') markForwarderHeard(db, now);
  if (input.source === 'phone' && !s.smsDepositsEnabled) return { status: 'off', message: 'SMS deposits are turned off in Settings' };
  // From the phone, only the configured sender is read. Pasted by an admin, the admin vouches for it.
  if (input.source === 'phone' && !senderAllowed(input.sender, s.smsSenderIds)) return { status: 'ignored', message: 'Not from an allowed sender: dropped' };
  const line = lineKey(input.line);

  // Every M-PESA message from the phone ends with that line's business balance: keep the latest.
  if (input.source === 'phone') saveFloat(db, input.body, now, line);
  // Money the business SENT: closes the withdrawal it paid (never moves wallet money).
  const sent = parseSentSms(input.body);
  if (sent) {
    const r = handleSentSms(db, sent, now, line);
    return { status: r.status, message: r.message, code: sent.code, amount: sent.amount };
  }
  const parsed = parseMpesaSms(input.body);
  if (!parsed.ok) {
    if (parsed.kind === 'not_payment') return { status: 'not_payment', message: parsed.reason };
    // From M-PESA but unreadable: keep the text so a person can check it.
    storeSms(db, { source: input.source, sender: input.sender, line, raw: input.body }, 'unreadable', { note: parsed.reason }, now);
    return { status: 'unreadable', message: `${parsed.reason}. Kept for review.` };
  }
  return processDeposit(db, parsed.data, { source: input.source, sender: input.sender, line, adminId: input.adminId ?? null, ip: input.ip ?? null }, now);
}

type DepositSourceInfo = { source: 'phone' | 'admin' | 'statement'; sender: string | null; line: string; adminId: number | null; ip: string | null; raw?: string };

function storeSms(
  db: DB,
  src: Pick<DepositSourceInfo, 'source' | 'sender' | 'line' | 'raw'>,
  status: Exclude<SmsStatus, 'ignored' | 'not_payment' | 'off' | 'paid' | 'unlinked'>,
  extra: { code?: string; amount?: number; payerPhone?: string | null; payerName?: string | null; userId?: number | null; note?: string; smsAt?: number | null },
  now: number,
) {
  run(
    db,
    'INSERT INTO sms_inbox (source, sender, code, amount, payer_phone, payer_name, status, user_id, raw, note, sms_at, created_at, line) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    src.source, src.sender ?? null, extra.code ?? null, extra.amount ?? null, extra.payerPhone ?? null, extra.payerName ?? null, status,
    extra.userId ?? null, status === 'unreadable' && src.raw ? src.raw.slice(0, 1000) : null, extra.note ?? null, extra.smsAt ?? null, now, src.line,
  );
}

/**
 * One "money received" payment, from an SMS or a statement row: duplicate check,
 * who it belongs to (or why a person must decide), credit or keep for an admin,
 * and update any "I've paid" claim for the same M-PESA code.
 */
export function processDeposit(db: DB, d: ParsedMpesaSms, src: DepositSourceInfo, now = Date.now()): SmsResult {
  const s = getSettings(db);
  const base = { code: d.code, amount: d.amount, payerPhone: d.payerPhone, payerName: d.payerName, smsAt: d.timestamp };
  if (one(db, "SELECT 1 AS x FROM sms_inbox WHERE code = ? AND status != 'unreadable'", d.code)) {
    return { status: 'duplicate', message: `${d.code} was already received`, code: d.code, amount: d.amount };
  }
  const fee = Math.min(d.amount, s.smsDepositFeeKes * 100);
  // A statement is read later on purpose, so its dates are never "recent".
  const { target, hold } = decide(db, d, s.smsAutoCreditMaxKes * 100, now, { skipStale: src.source === 'statement' });
  const r = confirmC2B(
    db,
    { TransID: d.code, TransAmount: d.amount / 100, BillRefNumber: d.account ?? undefined, MSISDN: d.payerPhone ?? undefined, FirstName: d.payerName ?? undefined },
    now,
    { source: 'sms', fee, hold, userId: target?.id ?? null },
  );
  if (r.duplicate) {
    storeSms(db, src, 'duplicate', { ...base, note: 'Already received (Paybill or SMS)' }, now);
    settleClaims(db, d.code, now);
    return { status: 'duplicate', message: `${d.code} was already received`, code: d.code, amount: d.amount };
  }
  if (r.credited) {
    storeSms(db, src, 'credited', { ...base, userId: r.userId ?? null, note: fee ? `Fee ${formatKES(fee)}` : undefined }, now);
    audit(db, src.adminId, 'sms_deposit_credited', { code: d.code, amount: d.amount, fee, userId: r.userId, source: src.source }, src.ip, now);
    settleClaims(db, d.code, now);
    return { status: 'credited', message: `${formatKES(d.amount - fee)} credited`, code: d.code, amount: d.amount };
  }
  storeSms(db, src, hold ? 'held' : 'unmatched', { ...base, note: hold ?? 'No player with this number' }, now);
  settleClaims(db, d.code, now);
  alertAdmins(db, 'to_assign', hold ? 'A deposit is held for checking' : 'A deposit needs a player', `${formatKES(d.amount)} (M-PESA ${d.code}): ${hold ?? 'no player matched'}.`, '/admin/payments', now);
  return { status: hold ? 'held' : 'unmatched', message: hold ?? 'No player matched: waiting under Payments to be assigned', code: d.code, amount: d.amount };
}

const dayStartEAT = (now: number) => Math.floor((now + 3 * 3600_000) / 86_400_000) * 86_400_000 - 3 * 3600_000;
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
function decide(db: DB, d: ParsedMpesaSms, autoMax: number, now: number, opts: { skipStale?: boolean } = {}): { target: Row | null; hold: string | null } {
  if (d.amount > autoMax) return { target: null, hold: `Over the SMS auto-credit limit of ${formatKES(autoMax)}: check your M-PESA statement first` };
  if (!opts.skipStale && d.timestamp != null && (now - d.timestamp > STALE_MS || d.timestamp - now > FUTURE_MS)) {
    return { target: null, hold: 'The message date is not recent: check it is a new payment before crediting' };
  }
  // Paybill: the account number the payer typed (their EchoStake number) decides who is credited.
  const byAccount = d.accountExplicit && d.account ? userByPhone(db, normalizeKenyanPhone(d.account)) : null;
  // Hidden number + an "I've paid" code from exactly one player whose number fits:
  // the player proved the payment is theirs, so they are the payer.
  const byClaim = d.payerPhone?.includes('*') && !byAccount ? claimantFitting(db, d.code, d.payerPhone) : null;
  if (d.payerPhone?.includes('*') && !byAccount && !byClaim) {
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
  const target = byAccount ?? byClaim ?? byPhone;
  if (!target) return { target: null, hold: null }; // unknown payer: waits to be assigned
  if (!target.verified) return { target: null, hold: `${localPhone(target.phone)} has not verified their account` };
  if (target.suspended_at) return { target: null, hold: `${localPhone(target.phone)} is suspended` };
  if (target.excluded_until && target.excluded_until > now) return { target: null, hold: `${localPhone(target.phone)} is on a break (self-excluded): consider refunding` };
  // Limits per player: a forged SMS (or a flood of them) can't move much money unnoticed.
  const s = getSettings(db);
  if (s.smsDailyPerPlayerKes > 0) {
    const today = Number(one(db, "SELECT COALESCE(SUM(amount), 0) AS s FROM sms_inbox WHERE user_id = ? AND status = 'credited' AND created_at >= ?", target.id, dayStartEAT(now))!.s);
    if (today + d.amount > s.smsDailyPerPlayerKes * 100) {
      return { target: null, hold: `${localPhone(target.phone)} would pass the daily SMS deposit limit of ${formatKES(s.smsDailyPerPlayerKes * 100)} (${formatKES(today)} already today): check the M-PESA statement` };
    }
  }
  if (s.smsMaxPerHour > 0) {
    const lastHour = Number(one(db, "SELECT COUNT(*) AS n FROM sms_inbox WHERE user_id = ? AND status = 'credited' AND created_at >= ?", target.id, now - 3600_000)!.n);
    if (lastHour >= s.smsMaxPerHour) return { target: null, hold: `${localPhone(target.phone)} has had ${lastHour} SMS deposits in the last hour: check they are real` };
  }
  return { target, hold: null };
}

/**
 * The one player who claimed this M-PESA code, if their number fits the digits
 * M-PESA showed. Two different players claiming the same code: nobody (an admin decides).
 */
function claimantFitting(db: DB, code: string, masked: string): Row | null {
  const pattern = maskedPattern(masked);
  if (!pattern) return null;
  const who = all(db, "SELECT DISTINCT user_id FROM deposit_claims WHERE code = ? AND status IN ('waiting', 'review')", code);
  if (who.length !== 1) return null;
  return one(db, 'SELECT * FROM users WHERE id = ? AND phone LIKE ? AND length(phone) = 12 AND deleted_at IS NULL', who[0].user_id, pattern) ?? null;
}

/**
 * A player typed the code of a payment we kept only because M-PESA hid part of
 * the number. Re-check it with their claim; if everything else holds (limits,
 * account active, recent), credit them now. Otherwise it stays for an admin.
 */
export function creditHeldByClaim(db: DB, code: string, now = Date.now()): boolean {
  const kept = one(db, "SELECT * FROM paybill_unmatched WHERE trans_id = ? AND resolved_at IS NULL AND source = 'sms'", code);
  const sms = one(db, "SELECT * FROM sms_inbox WHERE code = ? AND status IN ('held', 'unmatched') ORDER BY id DESC LIMIT 1", code);
  if (!kept || !sms || !String(sms.payer_phone ?? '').includes('*')) return false;
  const d: ParsedMpesaSms = {
    code, amount: kept.amount, payerPhone: sms.payer_phone, payerName: sms.payer_name ?? null,
    account: kept.bill_ref ?? null, accountExplicit: !!kept.bill_ref, timestamp: sms.sms_at ?? null,
  } as ParsedMpesaSms;
  const s = getSettings(db);
  const { target, hold } = decide(db, d, s.smsAutoCreditMaxKes * 100, now, { skipStale: sms.source === 'statement' });
  if (!target || hold) return false;
  if (!creditUnmatchedTo(db, kept.id, target.id, now)) return false;
  run(db, "UPDATE sms_inbox SET status = 'credited', user_id = ?, note = ? WHERE id = ?", target.id, 'Credited: the player entered this M-PESA code', sms.id);
  return true;
}

const HEARD_KEY = 'sms.lastHeard';
function markForwarderHeard(db: DB, now: number) {
  run(db, 'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', HEARD_KEY, String(now));
}
/** When the forwarder phone last sent us anything (null: never). */
export function forwarderLastHeard(db: DB): number | null {
  const a = one(db, 'SELECT value FROM settings WHERE key = ?', HEARD_KEY);
  const b = one(db, "SELECT MAX(created_at) AS t FROM sms_inbox WHERE source = 'phone'");
  const t = Math.max(a ? Number(a.value) || 0 : 0, b?.t ? Number(b.t) : 0);
  return t || null;
}

/** How long a hidden-number deposit waits for a claim before we ask the player. */
export const CLAIM_REMINDER_AFTER_MS = 3 * 60_000;

/**
 * A deposit kept only because M-PESA hid digits of the number, and nobody has
 * entered its code: if exactly one verified player's number fits, ask them
 * (once) to enter the code. The code itself is never sent: only the payer has
 * it, so a player whose number merely fits can't take someone else's money.
 */
export function remindUnclaimedDeposits(db: DB, now = Date.now()) {
  const kept = all(
    db,
    `SELECT i.id, i.code, i.amount, i.payer_phone FROM sms_inbox i
       JOIN paybill_unmatched pu ON pu.trans_id = i.code AND pu.resolved_at IS NULL
      WHERE i.status = 'held' AND i.payer_phone LIKE '%*%' AND i.reminded_at IS NULL AND i.created_at < ? AND i.created_at > ?
        AND NOT EXISTS (SELECT 1 FROM deposit_claims c WHERE c.code = i.code)`,
    now - CLAIM_REMINDER_AFTER_MS, now - STALE_MS,
  );
  let sent = 0;
  for (const k of kept) {
    run(db, 'UPDATE sms_inbox SET reminded_at = ? WHERE id = ?', now, k.id);
    const pattern = maskedPattern(k.payer_phone);
    const fits = pattern ? all(db, 'SELECT id FROM users WHERE phone LIKE ? AND length(phone) = 12 AND verified = 1 AND deleted_at IS NULL AND suspended_at IS NULL LIMIT 2', pattern) : [];
    if (fits.length !== 1) continue;
    notify(db, fits[0].id, {
      kind: 'wallet',
      title: 'Did you send us money?',
      body: `We received ${formatKES(k.amount)} by M-PESA from a number like yours. If it was you, enter the M-PESA code from your confirmation SMS on the Deposit page and it goes straight into your wallet.`,
      link: '/account/deposit#paid',
    }, now);
    sent++;
  }
  return sent;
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
