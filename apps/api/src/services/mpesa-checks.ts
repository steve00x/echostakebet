// Questions we ask Safaricom, and the daily money check.
// - Balance: how much is in the business M-Pesa account (asked on demand and every few hours).
// - Status: what happened to a withdrawal whose result never came back. A definite
//   "Completed" marks it paid; a definite failure refunds the player; anything else
//   is left for an admin under Stuck withdrawals.
// - Reconciliation: one day's money in and out, and anything that doesn't add up.
import { all, one, run, type DB, type Param } from '../db.ts';
import { badRequest, conflict } from '../lib/errors.ts';
import { audit } from './users.ts';
import { assertDarajaOn, darajaOn, resolveStuckWithdrawal, STUCK_AFTER_MS, stuckWithdrawals, type PaymentProvider } from './payments.ts';
import { payoutsToday } from './payouts.ts';
import { toCents } from '../../../../packages/shared/money.ts';
import { localPhone } from '../../../../packages/shared/phone.ts';

const EAT = 3 * 3600_000;
/** Ask again about the same withdrawal at most this often, and this many times in all. */
const RECHECK_MS = 30 * 60_000;
const MAX_CHECKS = 4;

export interface CheckResult {
  Result?: {
    ResultCode?: number | string;
    ResultDesc?: string;
    TransactionID?: string;
    ResultParameters?: { ResultParameter?: { Key: string; Value?: unknown }[] | { Key: string; Value?: unknown } };
  };
}

const params = (r: CheckResult['Result']): Record<string, string> => {
  const raw = r?.ResultParameters?.ResultParameter;
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return Object.fromEntries(list.map((p) => [p.Key, p.Value == null ? '' : String(p.Value)]));
};

/** "Working Account|KES|46713.00|46713.00|0.00|0.00&Utility Account|KES|..." -> accounts in cents. */
export function parseBalances(text: string): { name: string; amount: number }[] {
  return text
    .split('&')
    .map((part) => part.split('|'))
    .filter((f) => f.length >= 3 && f[0])
    .map((f) => ({ name: f[0]!.trim(), amount: toCents(Number(f[2]) || 0) }));
}

// ---------- Balance ----------

export async function requestBalance(db: DB, provider: PaymentProvider, adminId: number | null, now = Date.now()) {
  assertDarajaOn(db, 'Daraja checks');
  if (!provider.accountBalance) throw badRequest('NOT_AVAILABLE', 'M-Pesa is simulated: there is no real business account to check.');
  const recent = one(db, "SELECT id FROM mpesa_checks WHERE kind = 'balance' AND status = 'pending' AND created_at > ?", now - 60_000);
  if (recent) throw conflict('ALREADY_ASKED', 'Already asked Safaricom a moment ago. The answer usually arrives within a minute.');
  const { id } = run(db, "INSERT INTO mpesa_checks (kind, requested_by, status, created_at) VALUES ('balance', ?, 'pending', ?)", adminId, now);
  try {
    await provider.accountBalance(id);
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Safaricom did not accept the balance check';
    run(db, "UPDATE mpesa_checks SET status = 'failed', message = ?, completed_at = ? WHERE id = ?", msg, now, id);
    throw badRequest('MPESA_ERROR', msg);
  }
  return { id };
}

export function latestBalance(db: DB) {
  const done = one(db, "SELECT * FROM mpesa_checks WHERE kind = 'balance' AND status = 'done' ORDER BY id DESC LIMIT 1");
  const last = one(db, "SELECT * FROM mpesa_checks WHERE kind = 'balance' ORDER BY id DESC LIMIT 1");
  const playerMoney = Number(one(db, 'SELECT COALESCE(SUM(amount), 0) AS s FROM ledger')!.s);
  const accounts = done ? (JSON.parse(done.result) as { name: string; amount: number }[]) : [];
  const working = accounts.find((a) => /working|utility|disbursement/i.test(a.name)) ?? accounts[0] ?? null;
  return {
    accounts,
    at: done ? (done.completed_at as number) : null,
    pending: last?.status === 'pending',
    lastError: last?.status === 'failed' ? (last.message as string) : null,
    /** All money players hold in their wallets: the business account should cover it. */
    playerMoney,
    covered: working ? working.amount >= playerMoney : null,
  };
}

// ---------- Status of stuck withdrawals ----------

export async function requestStatus(db: DB, provider: PaymentProvider, paymentId: number, adminId: number | null, now = Date.now()) {
  assertDarajaOn(db, 'Daraja checks');
  if (!provider.transactionStatus) throw badRequest('NOT_AVAILABLE', 'M-Pesa is simulated: there is nothing to ask Safaricom.');
  const p = one(db, "SELECT * FROM payments WHERE id = ? AND direction = 'withdrawal' AND status = 'pending'", paymentId);
  if (!p) throw badRequest('NOT_PENDING', 'This withdrawal is no longer pending');
  const { id } = run(db, "INSERT INTO mpesa_checks (kind, payment_id, requested_by, status, created_at) VALUES ('status', ?, ?, 'pending', ?)", paymentId, adminId, now);
  try {
    await provider.transactionStatus(p.provider_ref, id);
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Safaricom did not accept the status check';
    run(db, "UPDATE mpesa_checks SET status = 'failed', message = ?, completed_at = ? WHERE id = ?", msg, now, id);
    if (adminId) throw badRequest('MPESA_ERROR', msg);
  }
  return { id };
}

/** Runs every few minutes: asks about withdrawals that have been stuck a while. */
export async function checkStuckWithdrawals(db: DB, provider: PaymentProvider, now = Date.now()) {
  if (!provider.transactionStatus || !darajaOn(db)) return 0;
  let asked = 0;
  for (const w of stuckWithdrawals(db, now)) {
    const prev = one(db, "SELECT COUNT(*) AS n, MAX(created_at) AS last FROM mpesa_checks WHERE kind = 'status' AND payment_id = ?", w.id)!;
    if (Number(prev.n) >= MAX_CHECKS || (prev.last && now - Number(prev.last) < RECHECK_MS)) continue;
    await requestStatus(db, provider, w.id, null, now);
    asked++;
  }
  return asked;
}

/** The last answer Safaricom gave about each withdrawal, for the Stuck withdrawals card. */
export function lastStatusChecks(db: DB, paymentIds: number[]) {
  const out: Record<number, { at: number; status: string; message: string | null }> = {};
  for (const id of paymentIds) {
    const c = one(db, "SELECT * FROM mpesa_checks WHERE kind = 'status' AND payment_id = ? ORDER BY id DESC LIMIT 1", id);
    if (c) out[id] = { at: c.created_at, status: c.status, message: c.message };
  }
  return out;
}

// ---------- Safaricom's answers ----------

/** Handles Safaricom's answer to a balance or status question. Idempotent. */
export function handleCheckResult(db: DB, checkId: number, body: CheckResult, timedOut: boolean, now = Date.now()) {
  const c = one(db, "SELECT * FROM mpesa_checks WHERE id = ? AND status = 'pending'", checkId);
  if (!c) return;
  const r = body?.Result;
  const code = Number(r?.ResultCode ?? (timedOut ? -1 : 0));
  const desc = timedOut ? 'Safaricom did not answer in time' : (r?.ResultDesc ?? '');
  if (timedOut || code !== 0) {
    run(db, "UPDATE mpesa_checks SET status = 'failed', message = ?, completed_at = ? WHERE id = ?", desc || `Error ${code}`, now, checkId);
    return;
  }
  const p = params(r);
  if (c.kind === 'balance') {
    const accounts = parseBalances(p.AccountBalance ?? '');
    run(db, "UPDATE mpesa_checks SET status = 'done', result = ?, message = ?, completed_at = ? WHERE id = ?", JSON.stringify(accounts), desc, now, checkId);
    return;
  }
  // Transaction status: only act on a definite answer.
  const state = (p.TransactionStatus ?? '').trim();
  const receipt = (p.ReceiptNo || r?.TransactionID || '').trim().toUpperCase();
  let message = `Safaricom says: ${state || desc || 'no status'}`;
  const w = one(db, "SELECT * FROM payments WHERE id = ? AND status = 'pending'", c.payment_id);
  if (w && w.review_status !== 'held') {
    if (/^completed$/i.test(state) && /^[A-Z0-9]{8,12}$/.test(receipt)) {
      resolveStuckWithdrawal(db, w.id, c.requested_by ?? null, { action: 'paid', receipt, reason: 'Confirmed by Safaricom status check' }, null, now);
      message = `Paid (${receipt}): confirmed by Safaricom`;
    } else if (/^(failed|cancelled|canceled|expired|declined|reversed)$/i.test(state)) {
      resolveStuckWithdrawal(db, w.id, c.requested_by ?? null, { action: 'refund', reason: `Safaricom says the payment ${state.toLowerCase()}` }, null, now);
      message = `Refunded: Safaricom says ${state.toLowerCase()}`;
    }
  }
  run(db, "UPDATE mpesa_checks SET status = 'done', result = ?, message = ?, completed_at = ? WHERE id = ?", JSON.stringify(p), message, now, checkId);
  audit(db, null, 'withdrawal_status_checked', { paymentId: c.payment_id, state, receipt: receipt || null }, null, now);
}

// ---------- Daily reconciliation ----------

const dayRange = (date: string) => {
  const start = Date.parse(`${date}T00:00:00Z`) - EAT;
  return [start, start + 86_400_000] as const;
};

export function reconciliation(db: DB, date: string, now = Date.now()) {
  const [from, to] = dayRange(date);
  const sum = (sql: string, ...args: Param[]) => {
    const r = one(db, sql, ...args)!;
    return { count: Number(r.n), amount: Number(r.s) };
  };
  const deposits = sum("SELECT COUNT(*) AS n, COALESCE(SUM(amount), 0) AS s FROM payments WHERE direction = 'deposit' AND status = 'completed' AND completed_at >= ? AND completed_at < ?", from, to);
  const withdrawals = sum("SELECT COUNT(*) AS n, COALESCE(SUM(amount), 0) AS s FROM payments WHERE direction = 'withdrawal' AND status = 'completed' AND completed_at >= ? AND completed_at < ?", from, to);
  const failedWithdrawals = sum("SELECT COUNT(*) AS n, COALESCE(SUM(amount), 0) AS s FROM payments WHERE direction = 'withdrawal' AND status = 'failed' AND completed_at >= ? AND completed_at < ?", from, to);
  const payouts = sum("SELECT COUNT(*) AS n, COALESCE(SUM(amount), 0) AS s FROM admin_payouts WHERE status = 'completed' AND completed_at >= ? AND completed_at < ?", from, to);

  const issues: { kind: string; text: string; ref: string }[] = [];
  // Every completed deposit must have credited the wallet exactly once, with the same amount.
  for (const p of all(
    db,
    `SELECT p.id, p.amount, p.phone, p.receipt,
            (SELECT COALESCE(SUM(l.amount), 0) FROM ledger l WHERE l.ref = 'payment:' || p.id AND l.kind = 'deposit') AS credited
       FROM payments p WHERE p.direction = 'deposit' AND p.status = 'completed' AND p.completed_at >= ? AND p.completed_at < ?`,
    from, to,
  )) {
    if (Number(p.credited) !== Number(p.amount)) issues.push({ kind: 'ledger', text: `Deposit #${p.id} from ${localPhone(p.phone)}: M-Pesa says ${p.amount / 100} KES but the wallet got ${Number(p.credited) / 100} KES`, ref: `payment:${p.id}` });
    if (!p.receipt) issues.push({ kind: 'receipt', text: `Deposit #${p.id} has no M-Pesa code`, ref: `payment:${p.id}` });
  }
  // Every failed withdrawal must have given the money back exactly once.
  for (const p of all(
    db,
    `SELECT p.id, p.amount, p.phone,
            (SELECT COALESCE(SUM(l.amount), 0) FROM ledger l WHERE l.ref = 'payment:' || p.id AND l.kind = 'withdrawal_reversal') AS back
       FROM payments p WHERE p.direction = 'withdrawal' AND p.status = 'failed' AND p.completed_at >= ? AND p.completed_at < ?`,
    from, to,
  )) {
    if (Number(p.back) !== Number(p.amount)) issues.push({ kind: 'ledger', text: `Failed withdrawal #${p.id} (${localPhone(p.phone)}) was refunded ${Number(p.back) / 100} KES of ${p.amount / 100} KES`, ref: `payment:${p.id}` });
  }
  for (const p of all(db, "SELECT id, phone FROM payments WHERE direction = 'withdrawal' AND status = 'completed' AND receipt IS NULL AND completed_at >= ? AND completed_at < ?", from, to)) {
    issues.push({ kind: 'receipt', text: `Withdrawal #${p.id} (${localPhone(p.phone)}) is marked paid without an M-Pesa code`, ref: `payment:${p.id}` });
  }
  for (const w of stuckWithdrawals(db, now)) {
    issues.push({ kind: 'stuck', text: `Withdrawal #${w.id} (${w.phone}, ${w.amount / 100} KES) has had no answer from Safaricom`, ref: `payment:${w.id}` });
  }
  const unmatched = Number(one(db, 'SELECT COUNT(*) AS n FROM paybill_unmatched WHERE resolved_at IS NULL')!.n);
  if (unmatched) issues.push({ kind: 'paybill', text: `${unmatched} Paybill payment${unmatched === 1 ? '' : 's'} could not be matched to a player`, ref: 'paybill' });
  const waiting = Number(one(db, "SELECT COUNT(*) AS n FROM admin_payouts WHERE approval = 'waiting' AND status = 'pending'")!.n);
  if (waiting) issues.push({ kind: 'approval', text: `${waiting} payout${waiting === 1 ? ' is' : 's are'} waiting for a second approval`, ref: 'payouts' });

  return {
    date,
    deposits,
    withdrawals,
    failedWithdrawals,
    payouts,
    /** Money in minus money out through M-Pesa that day. */
    net: deposits.amount - withdrawals.amount - payouts.amount,
    payoutsToday: payoutsToday(db, now),
    balance: latestBalance(db),
    stuckAfterMinutes: STUCK_AFTER_MS / 60_000,
    issues,
  };
}
