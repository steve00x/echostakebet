// Paybill deposits (M-Pesa C2B): the player pays our Paybill from the M-Pesa
// menu with their phone number as the account number. Safaricom then calls
// our confirmation URL and we credit the wallet. Payments whose account
// number matches no player are kept for an admin to assign, never lost.
import { all, one, run, tx, type DB } from '../db.ts';
import { config } from '../config.ts';
import { badRequest, conflict, notFound } from '../lib/errors.ts';
import { post } from './wallet.ts';
import { audit } from './users.ts';
import { onDepositCompleted } from './bonuses.ts';
import { notify } from './notifications.ts';
import { settleClaims } from './deposit-claims.ts';
import { formatKES, toCents } from '../../../../packages/shared/money.ts';
import { localPhone, normalizeKenyanPhone } from '../../../../packages/shared/phone.ts';

/** Daraja C2B confirmation / validation payload (the fields we use). */
export interface C2BPayload {
  TransactionType?: string;
  TransID?: string;
  TransTime?: string;
  TransAmount?: string | number;
  BusinessShortCode?: string;
  BillRefNumber?: string;
  MSISDN?: string;
  FirstName?: string;
}

/** The player a payment belongs to: the account number first, then the paying number (if not masked). */
function findUser(db: DB, p: C2BPayload) {
  for (const raw of [p.BillRefNumber, p.MSISDN]) {
    const phone = raw ? normalizeKenyanPhone(String(raw).trim()) : null;
    if (!phone) continue;
    const u = one(db, 'SELECT id, phone FROM users WHERE phone = ? AND deleted_at IS NULL', phone);
    if (u) return u;
  }
  return null;
}

/** How a payment reached us, for the wallet history. */
export type DepositSource = 'paybill' | 'sms';
export interface ConfirmOptions {
  source?: DepositSource;
  /** Cents kept as a fee; the player gets the rest. */
  fee?: number;
  /** When set, never credit automatically: keep for an admin with this note. */
  hold?: string | null;
  /** SMS deposits decide the player themselves (stricter rules); this is who to credit. */
  userId?: number | null;
}

function credit(db: DB, userId: number, phone: string, gross: number, transId: string, now: number, source: DepositSource = 'paybill', fee = 0) {
  const amount = Math.max(0, gross - Math.max(0, fee));
  const label = source === 'sms' ? 'M-Pesa deposit' : 'M-Pesa Paybill deposit';
  const { id } = run(
    db,
    "INSERT INTO payments (user_id, direction, amount, phone, status, provider_ref, receipt, created_at, completed_at) VALUES (?, 'deposit', ?, ?, 'completed', ?, ?, ?, ?)",
    userId, amount, phone, `C2B:${transId}`, transId, now, now,
  );
  post(db, userId, amount, 'deposit', `payment:${id}`, `${label} ${transId}${amount < gross ? ` (fee ${formatKES(gross - amount)})` : ''}`, now);
  onDepositCompleted(db, userId, amount, now);
  notify(db, userId, { kind: 'wallet', title: 'Deposit received', body: `${formatKES(amount)} is now in your wallet (M-Pesa ${transId}).`, link: '/account/transactions' }, now);
  return id;
}

/** Validation: accept only account numbers that belong to a player (if Safaricom asks). */
export function validateC2B(db: DB, p: C2BPayload) {
  const ok = !!findUser(db, p) && Number(p.TransAmount) >= 1;
  return ok ? { ResultCode: 0, ResultDesc: 'Accepted' } : { ResultCode: 'C2B00012', ResultDesc: 'Rejected' };
}

/** Confirmation: the money has arrived. Idempotent on the M-Pesa transaction id. */
export function confirmC2B(db: DB, p: C2BPayload, now = Date.now(), opts: ConfirmOptions = {}): { credited: boolean; unmatched: boolean; duplicate?: boolean; userId?: number } {
  const transId = String(p.TransID ?? '').trim();
  const amount = toCents(Number(p.TransAmount));
  if (!/^[A-Z0-9]{6,20}$/i.test(transId) || !(amount > 0)) throw badRequest('BAD_CALLBACK', 'Malformed C2B confirmation');
  return tx(db, () => {
    if (one(db, 'SELECT 1 FROM payments WHERE provider_ref = ?', `C2B:${transId}`) || one(db, 'SELECT 1 FROM paybill_unmatched WHERE trans_id = ?', transId)) {
      return { credited: false, unmatched: false, duplicate: true }; // already handled
    }
    const u = opts.hold ? null : opts.source === 'sms' ? (opts.userId ? one(db, 'SELECT id, phone FROM users WHERE id = ?', opts.userId) : null) : findUser(db, p);
    if (!u) {
      run(
        db,
        'INSERT INTO paybill_unmatched (trans_id, amount, bill_ref, msisdn, payer_name, created_at, source, fee, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        transId, amount, p.BillRefNumber ?? null, p.MSISDN ?? null, p.FirstName ?? null, now, opts.source ?? 'paybill', opts.fee ?? 0, opts.hold ?? null,
      );
      audit(db, null, 'paybill_unmatched', { transId, amount, billRef: p.BillRefNumber ?? null }, null, now);
      return { credited: false, unmatched: true };
    }
    credit(db, u.id, u.phone, amount, transId, now, opts.source, opts.fee);
    return { credited: true, unmatched: false, userId: u.id as number };
  });
}

export function unmatchedPayments(db: DB) {
  return all(db, 'SELECT pu.*, cu.phone AS claimed_phone FROM paybill_unmatched pu LEFT JOIN users cu ON cu.id = pu.claimed_by WHERE pu.resolved_at IS NULL ORDER BY pu.id DESC LIMIT 100').map((r) => ({
    claimedBy: r.claimed_phone ? localPhone(r.claimed_phone) : null,
    id: r.id as number, transId: r.trans_id as string, amount: r.amount as number, billRef: r.bill_ref as string | null,
    msisdn: r.msisdn as string | null, payerName: r.payer_name as string | null, createdAt: r.created_at as number,
    source: (r.source ?? 'paybill') as DepositSource, note: r.note as string | null,
  }));
}

/** Admin credits an unmatched Paybill payment to the right player. */
export function assignUnmatched(db: DB, id: number, phoneInput: string, adminId: number, ip: string | null, now = Date.now()) {
  const phone = normalizeKenyanPhone(phoneInput);
  if (!phone) throw badRequest('INVALID_PHONE', 'Enter a valid Kenyan mobile number');
  return tx(db, () => {
    const r = one(db, 'SELECT * FROM paybill_unmatched WHERE id = ?', id);
    if (!r) throw notFound('Payment not found');
    if (r.resolved_at) throw conflict('ALREADY_ASSIGNED', 'This payment has already been credited');
    const u = one(db, 'SELECT id, phone, verified FROM users WHERE phone = ? AND deleted_at IS NULL', phone);
    if (!u) throw notFound('No player with that phone number');
    if (!u.verified) throw conflict('NOT_VERIFIED', 'That player has not verified their phone number yet');
    credit(db, u.id, u.phone, r.amount, r.trans_id, now, r.source ?? 'paybill', r.fee ?? 0);
    run(db, 'UPDATE paybill_unmatched SET resolved_user_id = ?, resolved_by = ?, resolved_at = ? WHERE id = ?', u.id, adminId, now, id);
    settleClaims(db, r.trans_id, now);
    audit(db, adminId, 'paybill_assigned', { transId: r.trans_id, amount: r.amount, userId: u.id }, ip, now);
    return { userId: u.id as number, phone: localPhone(u.phone) };
  });
}

/**
 * The system credits a kept payment once it is sure who paid (a player's
 * "I've paid" code matched it). No admin: resolved_by stays empty.
 * Returns false if it was already credited meanwhile.
 */
export function creditUnmatchedTo(db: DB, id: number, userId: number, now = Date.now()) {
  return tx(db, () => {
    const r = one(db, 'SELECT * FROM paybill_unmatched WHERE id = ? AND resolved_at IS NULL', id);
    const u = one(db, 'SELECT id, phone FROM users WHERE id = ?', userId);
    if (!r || !u) return false;
    credit(db, u.id, u.phone, r.amount, r.trans_id, now, r.source ?? 'paybill', r.fee ?? 0);
    run(db, 'UPDATE paybill_unmatched SET resolved_user_id = ?, resolved_at = ? WHERE id = ?', u.id, now, id);
    audit(db, null, 'paybill_auto_assigned', { transId: r.trans_id, amount: r.amount, userId: u.id, by: 'claim' }, null, now);
    return true;
  });
}

// ---- Registering the Paybill URLs with Safaricom ----
export interface PaybillRegistration { key: string; at: number; ok: boolean; message: string; shortcode: string }

export function paybillRegistration(db: DB): PaybillRegistration | null {
  const r = one(db, "SELECT value FROM settings WHERE key = 'paybill.registration'");
  return r ? (JSON.parse(r.value) as PaybillRegistration) : null;
}

function saveRegistration(db: DB, reg: PaybillRegistration) {
  run(db, "INSERT INTO settings (key, value) VALUES ('paybill.registration', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", JSON.stringify(reg));
}

/** The registration call, remembered so the admin page can show whether it worked. */
export async function registerPaybill(db: DB, client: { registerC2BUrls(): Promise<{ ResponseDescription?: string }>; c2bUrl(kind: 'confirm'): string; cfg: { c2bShortcode: string } }, now = Date.now()) {
  const key = `${client.cfg.c2bShortcode}|${client.c2bUrl('confirm')}`;
  try {
    const r = await client.registerC2BUrls();
    const reg = { key, at: now, ok: true, message: r.ResponseDescription ?? 'Registered', shortcode: client.cfg.c2bShortcode };
    saveRegistration(db, reg);
    return reg;
  } catch (e) {
    const reg = { key, at: now, ok: false, message: e instanceof Error ? e.message : 'Registration failed', shortcode: client.cfg.c2bShortcode };
    saveRegistration(db, reg);
    return reg;
  }
}

/**
 * At startup: registers the Paybill URLs when a Paybill is configured and the
 * shortcode or site address has changed since the last successful registration.
 */
export async function ensurePaybillRegistered(db: DB, client: Parameters<typeof registerPaybill>[1] | null, opts: { publicBaseUrl: string; enabled: boolean }, now = Date.now()) {
  if (!client || !opts.enabled || !client.cfg.c2bShortcode || !opts.publicBaseUrl.startsWith('https://')) return null;
  const last = paybillRegistration(db);
  const key = `${client.cfg.c2bShortcode}|${client.c2bUrl('confirm')}`;
  if (last?.ok && last.key === key) return last;
  return registerPaybill(db, client, now);
}

/** Why a real (Daraja) Paybill payment can't reach us yet, or null when it can. */
export function paybillTestProblem(db: DB): string | null {
  const shortcode = config.daraja.c2bShortcode;
  if (!shortcode) return 'Set MPESA_C2B_SHORTCODE in apps/api/.env to your sandbox Paybill (the "Shortcode" in the Daraja portal test credentials, e.g. 600xxx) and restart.';
  let host = '';
  try {
    host = new URL(config.publicBaseUrl).hostname;
  } catch {
    /* empty or invalid */
  }
  if (!config.publicBaseUrl.startsWith('https://') || !host || host.endsWith('.invalid') || host === 'localhost' || /^(127\.|10\.|192\.168\.)/.test(host)) {
    return `Safaricom must be able to reach this server to report the payment, but PUBLIC_BASE_URL is "${config.publicBaseUrl || '(empty)'}". Put the site on a public https address (for testing, a tunnel such as Cloudflare Tunnel or ngrok), set PUBLIC_BASE_URL to it and restart.`;
  }
  const reg = paybillRegistration(db);
  if (!reg?.ok || reg.shortcode !== shortcode) return `The Paybill address isn't registered with Safaricom yet${reg && !reg.ok ? ` (last try: ${reg.message})` : ''}. Press "Register Paybill URLs" first.`;
  return null;
}

/**
 * A Paybill / SMS deposit landed on the wrong player: take it back from them and
 * credit the right one. Only while the money is still unused in their wallet.
 */
export function moveDeposit(db: DB, paymentId: number, phoneInput: string, reason: string, adminId: number, ip: string | null, now = Date.now()) {
  const phone = normalizeKenyanPhone(phoneInput);
  if (!phone) throw badRequest('INVALID_PHONE', 'Enter a valid Kenyan mobile number');
  return tx(db, () => {
    const p = one(db, "SELECT * FROM payments WHERE id = ? AND direction = 'deposit' AND status = 'completed' AND provider_ref LIKE 'C2B:%'", paymentId);
    if (!p) throw notFound('Only completed Paybill or SMS deposits can be moved');
    const to = one(db, 'SELECT id, phone, verified FROM users WHERE phone = ? AND deleted_at IS NULL', phone);
    if (!to) throw notFound('No player with that phone number');
    if (!to.verified) throw conflict('NOT_VERIFIED', 'That player has not verified their phone number yet');
    if (to.id === p.user_id) throw conflict('SAME_PLAYER', 'The deposit is already on that player');
    const left = Number(one(db, 'SELECT COALESCE(SUM(amount), 0) AS s FROM ledger WHERE user_id = ?', p.user_id)!.s);
    if (left < p.amount) {
      throw conflict('ALREADY_USED', `The player has already used some of this money (balance ${formatKES(left)}). Credit the right player with a balance adjustment and follow up with the other one.`);
    }
    post(db, p.user_id, -p.amount, 'deposit_reversal', `payment:${p.id}`, `Deposit ${p.receipt} moved to the right account`, now);
    run(db, "UPDATE payments SET status = 'failed', failure_reason = ?, provider_ref = provider_ref || ':moved:' || id WHERE id = ?", `Moved to another player: ${reason}`, p.id);
    const { id } = run(
      db,
      "INSERT INTO payments (user_id, direction, amount, phone, status, provider_ref, receipt, created_at, completed_at) VALUES (?, 'deposit', ?, ?, 'completed', ?, ?, ?, ?)",
      to.id, p.amount, to.phone, p.provider_ref, p.receipt, now, now,
    );
    post(db, to.id, p.amount, 'deposit', `payment:${id}`, `M-Pesa deposit ${p.receipt}`, now);
    notify(db, p.user_id, { kind: 'wallet', title: 'Deposit corrected', body: `${formatKES(p.amount)} (M-Pesa ${p.receipt}) was credited to you by mistake and has been moved to the right account.`, link: '/account/transactions' }, now);
    notify(db, to.id, { kind: 'wallet', title: 'Deposit received', body: `${formatKES(p.amount)} is now in your wallet (M-Pesa ${p.receipt}).`, link: '/account/transactions' }, now);
    audit(db, adminId, 'deposit_moved', { paymentId: p.id, newPaymentId: id, receipt: p.receipt, amount: p.amount, from: p.user_id, to: to.id, reason }, ip, now);
    return { paymentId: id, phone: localPhone(to.phone) };
  });
}
