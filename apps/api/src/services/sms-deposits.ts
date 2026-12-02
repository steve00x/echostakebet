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
import { all, one, run, type DB } from '../db.ts';
import { forbidden } from '../lib/errors.ts';
import { parseMpesaSms } from '../lib/mpesa-sms.ts';
import { audit } from './users.ts';
import { getSettings } from './settings.ts';
import { confirmC2B } from './paybill.ts';
import { formatKES } from '../../../../packages/shared/money.ts';
import { localPhone } from '../../../../packages/shared/phone.ts';

export type SmsStatus = 'credited' | 'unmatched' | 'held' | 'duplicate' | 'unreadable' | 'ignored' | 'not_payment' | 'off';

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
  const hold = d.amount > s.smsAutoCreditMaxKes * 100 ? `Over the SMS auto-credit limit of ${formatKES(s.smsAutoCreditMaxKes * 100)}: check your M-PESA statement first` : null;
  const r = confirmC2B(
    db,
    { TransID: d.code, TransAmount: d.amount / 100, BillRefNumber: d.account ?? undefined, MSISDN: d.payerPhone ?? undefined, FirstName: d.payerName ?? undefined },
    now,
    { source: 'sms', fee, hold },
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
