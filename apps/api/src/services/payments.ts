// M-Pesa payments. The provider interface mirrors Safaricom Daraja (STK Push for
// deposits, B2C for withdrawals) so a real implementation can replace the simulator
// without touching the wallet logic. Callback payload shapes follow Daraja.
import { randomBytes } from 'node:crypto';
import { all, one, run, tx, type DB, type Row } from '../db.ts';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.ts';
import { balance, post } from './wallet.ts';
import { assertMoneyRegion, assertNotExcluded, audit, getActiveUser, requirePermission } from './users.ts';
import { formatKES, toCents } from '../../../../packages/shared/money.ts';
import { onDepositCompleted } from './bonuses.ts';
import { notify } from './notifications.ts';
import { bus } from '../lib/events.ts';
import { localPhone, maskPhone } from '../../../../packages/shared/phone.ts';
import { DarajaClient, DarajaError } from '../lib/daraja.ts';
import { getSettings } from './settings.ts';
import { config } from '../config.ts';
import { handlePayoutResult } from './payouts.ts';

export const LIMITS = {
  depositMinKes: 10,
  depositMaxKes: 250_000,
  withdrawMinKes: 50,
  withdrawMaxKes: 150_000,
  stkTimeoutMs: 90_000,
};

export interface StkCallback {
  Body: {
    stkCallback: {
      MerchantRequestID: string;
      CheckoutRequestID: string;
      ResultCode: number;
      ResultDesc: string;
      CallbackMetadata?: { Item: { Name: string; Value?: string | number }[] };
    };
  };
}

export interface B2CResult {
  Result: {
    ResultType: number;
    ResultCode: number;
    ResultDesc: string;
    OriginatorConversationID: string;
    ConversationID: string;
    TransactionID: string;
  };
}

export interface PaymentProvider {
  readonly simulated: boolean;
  readonly name: string;
  stkPush(req: { phone: string; amountKes: number; accountRef: string }): Promise<{ checkoutRequestId: string }>;
  b2c(req: { phone: string; amountKes: number; originatorId: string }): Promise<{ conversationId: string }>;
  /** Looks up an STK result when the callback has not arrived (null = still waiting). */
  queryStk?(checkoutRequestId: string): Promise<{ resultCode: number; resultDesc: string } | null>;
  /** Verifies credentials (e.g. obtains an OAuth token). */
  testConnection?(): Promise<void>;
  /** Asks Safaricom for the business balance; the answer comes back by callback for this check id. */
  accountBalance?(checkId: number): Promise<void>;
  /** Asks Safaricom what happened to a sent payment; the answer comes back by callback for this check id. */
  transactionStatus?(originatorId: string, checkId: number): Promise<void>;
}

/** Real M-Pesa via Safaricom Daraja (sandbox or production). */
export class DarajaMpesa implements PaymentProvider {
  readonly simulated = false;
  readonly name: string;
  client: DarajaClient;

  constructor(client = new DarajaClient()) {
    this.client = client;
    this.name = `daraja-${client.cfg.env}`;
  }

  async stkPush(req: { phone: string; amountKes: number; accountRef: string }) {
    return this.client.stkPush({ ...req, description: 'Deposit' });
  }

  async b2c(req: { phone: string; amountKes: number; originatorId: string }) {
    return this.client.b2c({ ...req, remarks: 'EchoStake withdrawal' });
  }

  queryStk(checkoutRequestId: string) {
    return this.client.stkQuery(checkoutRequestId);
  }

  async testConnection() {
    await this.client.accessToken();
  }

  accountBalance(checkId: number) {
    return this.client.accountBalance(checkId);
  }

  transactionStatus(originatorId: string, checkId: number) {
    return this.client.transactionStatus({ originatorId, checkId });
  }
}

const friendly = (e: unknown) =>
  e instanceof DarajaError
    ? badRequest('MPESA_ERROR', `M-Pesa could not process the request: ${e.message}`)
    : e;

const rid = (prefix: string) => `${prefix}_${randomBytes(10).toString('hex')}`;
const receipt = () => 'S' + randomBytes(5).toString('hex').toUpperCase().slice(0, 9);

/**
 * Simulated M-Pesa: STK pushes wait for the user to approve/decline in the
 * on-screen simulator; B2C payouts complete automatically after a short delay.
 */
export class SimulatedMpesa implements PaymentProvider {
  readonly simulated = true;
  readonly name = 'simulated';
  b2cDelayMs: number;
  onB2CResult: ((r: B2CResult) => void) | null = null;

  constructor(b2cDelayMs = 3000) {
    this.b2cDelayMs = b2cDelayMs;
  }

  async stkPush() {
    return { checkoutRequestId: rid('ws_CO') };
  }

  async b2c(req: { phone: string; amountKes: number; originatorId: string }) {
    const conversationId = rid('AG');
    setTimeout(() => {
      this.onB2CResult?.({
        Result: {
          ResultType: 0, ResultCode: 0, ResultDesc: 'The service request is processed successfully.',
          OriginatorConversationID: req.originatorId, ConversationID: conversationId, TransactionID: receipt(),
        },
      });
    }, this.b2cDelayMs).unref?.();
    return { conversationId };
  }
}

function paymentDTO(p: Row) {
  return {
    id: p.id, direction: p.direction, amount: p.amount, phone: localPhone(p.phone), status: p.status,
    receipt: p.receipt, failureReason: p.failure_reason, createdAt: p.created_at, completedAt: p.completed_at,
    checkoutRequestId: p.direction === 'deposit' ? p.provider_ref : undefined,
    inReview: p.review_status === 'held',
  };
}

export function getPayment(db: DB, userId: number, id: number) {
  const p = one(db, 'SELECT * FROM payments WHERE id = ? AND user_id = ?', id, userId);
  if (!p) throw notFound('Payment not found');
  return paymentDTO(p);
}

export function listPayments(db: DB, userId: number) {
  return all(db, 'SELECT * FROM payments WHERE user_id = ? ORDER BY id DESC LIMIT 20', userId).map(paymentDTO);
}

/** How long an unanswered M-Pesa prompt blocks a new one (Safaricom times prompts out after about a minute). */
const PROMPT_WAIT_MS = 75_000;

const dayStart = (now: number) => {
  const offset = 3 * 3600_000; // EAT
  return Math.floor((now + offset) / 86_400_000) * 86_400_000 - offset;
};

/** Daraja can be switched off in Settings: then nothing is sent to Safaricom. */
/**
 * On a live server (NODE_ENV=production) the simulator never makes money: with MPESA_MODE=simulated, Daraja
 * counts as off, so players send money to the business number (credited from the M-PESA SMS) and
 * withdrawals are sent by hand. ALLOW_SIMULATED_PAYMENTS=true keeps the simulator for a demo server.
 */
export const simulatorLocked = () => config.isProd && config.mpesaMode === 'simulated' && !config.allowSimulatedPayments;
export const darajaOn = (db: DB) => getSettings(db).darajaEnabled && !simulatorLocked();
export function assertDarajaOn(db: DB, what = 'M-Pesa prompts') {
  if (!darajaOn(db)) throw conflict('DARAJA_OFF', `${what} are switched off right now.`);
}

export async function initiateDeposit(db: DB, provider: PaymentProvider, userId: number, amountKes: number, phone: string, ip: string | null, now = Date.now()) {
  const user = getActiveUser(db, userId);
  assertNotExcluded(user, now);
  if (!darajaOn(db)) throw conflict('DARAJA_OFF', 'The M-Pesa prompt is switched off. Send the money from your registered number using the details on this page.');
  if (!Number.isInteger(amountKes) || amountKes < LIMITS.depositMinKes || amountKes > LIMITS.depositMaxKes) {
    throw badRequest('INVALID_AMOUNT', `Deposit between KES ${LIMITS.depositMinKes} and KES ${LIMITS.depositMaxKes.toLocaleString()}`);
  }
  const amount = toCents(amountKes);
  if (user.daily_deposit_limit != null) {
    const today = Number(one(db, "SELECT COALESCE(SUM(amount),0) AS s FROM payments WHERE user_id = ? AND direction = 'deposit' AND status != 'failed' AND created_at >= ?", userId, dayStart(now))?.s ?? 0);
    if (today + amount > user.daily_deposit_limit) throw forbidden('DEPOSIT_LIMIT', 'This deposit would exceed your daily deposit limit');
  }
  // M-Pesa allows one prompt per phone at a time: a second request makes the first one
  // fail or hang. While a recent prompt is still waiting for the PIN, don't send another.
  if (!provider.simulated) {
    const waiting = one(db, "SELECT id FROM payments WHERE user_id = ? AND direction = 'deposit' AND status = 'pending' AND created_at > ?", userId, now - PROMPT_WAIT_MS);
    if (waiting) throw conflict('DEPOSIT_WAITING', 'An M-Pesa prompt is already waiting on your phone. Enter your PIN there, or wait a minute and try again.');
  }
  let checkoutRequestId: string;
  try {
    ({ checkoutRequestId } = await provider.stkPush({ phone, amountKes, accountRef: `ECHO${userId}` }));
  } catch (e) {
    audit(db, userId, 'deposit_request_failed', { amount, error: e instanceof Error ? e.message : String(e) }, ip, now);
    throw friendly(e);
  }
  const { id } = run(
    db,
    "INSERT INTO payments (user_id, direction, amount, phone, provider_ref, created_at) VALUES (?, 'deposit', ?, ?, ?, ?)",
    userId, amount, phone, checkoutRequestId, now,
  );
  audit(db, userId, 'deposit_initiated', { paymentId: id, amount }, ip, now);
  return getPayment(db, userId, id);
}

/** Failure reasons we set ourselves while waiting; a later success must still be credited. */
/**
 * Plain-language reason for a failed STK push. Safaricom's own wording is
 * confusing to players (a wrong PIN comes back as "The initiator information
 * is invalid"), so known result codes are translated; unknown ones keep
 * Safaricom's text.
 */
/** Plain-language reasons for failed M-Pesa sends (B2C: withdrawals and admin payouts). */
export function b2cFailureMessage(code: number, desc: string): string {
  const d = (desc ?? '').toLowerCase();
  if (d.includes('credit party customer type') || code === 2040) {
    return config.daraja.env === 'sandbox'
      ? "The Daraja sandbox can only send to its test number (254708374149), not real phones. In production this number would receive the money."
      : "This number can't receive M-Pesa payments (it may not be registered for M-Pesa).";
  }
  if (d.includes('initiator is not allowed')) {
    return "Safaricom won't let this initiator send from this shortcode. Use the shortcode, initiator name and security credential from the same Daraja app (MPESA_B2C_SHORTCODE, MPESA_INITIATOR_NAME, MPESA_SECURITY_CREDENTIAL).";
  }
  if (code === 1 || d.includes('insufficient')) return 'The business M-Pesa account does not have enough money for this payment. Top it up and try again.';
  if (code === 2001 || d.includes('initiator information is invalid') || d.includes('security credential')) return 'Safaricom rejected the B2C login details. Check MPESA_INITIATOR_NAME and MPESA_SECURITY_CREDENTIAL in .env.';
  if (code === 8 || d.includes('maximum') || d.includes('limit')) return 'This amount is above the allowed M-Pesa limit. Try a smaller amount.';
  return desc || 'M-Pesa could not send the money.';
}

export function stkFailureMessage(code: number, desc: string): string {
  const d = desc.toLowerCase();
  if (code === 1 || d.includes('insufficient')) return 'Your M-Pesa balance is too low for this amount. Top up M-Pesa or try a smaller amount.';
  if (code === 1032 || d.includes('cancel')) return 'You cancelled the M-Pesa prompt. Try again when you are ready.';
  if (code === 2001 || d.includes('initiator information is invalid')) return 'The M-Pesa PIN was incorrect. Try again and enter your PIN carefully.';
  if (code === 1037 || d.includes('cannot be reached') || d.includes('ds timeout')) return 'We could not reach your phone, or the PIN was not entered in time. Make sure your phone is on and unlocked, then try again.';
  if (code === 1019 || d.includes('expired')) return 'The M-Pesa prompt expired before it was completed. Please try again.';
  if (code === 1001 || d.includes('busy') || d.includes('in process')) return 'Another M-Pesa transaction is in progress on your phone. Wait a minute and try again.';
  if (code === 17 || d.includes('limit')) return 'This amount is above your M-Pesa transaction limit. Try a smaller amount.';
  return desc || 'The M-Pesa payment was not completed.';
}

const TIMEOUT_REASONS = new Set(['Request timed out', 'No response from M-Pesa']);

/**
 * Processes a Daraja STK callback. Idempotent: repeated callbacks are ignored.
 * A success that arrives after we gave up waiting is still credited - the
 * customer has paid.
 */
export function handleStkCallback(db: DB, payload: StkCallback, now = Date.now()): { ok: boolean } {
  const cb = payload?.Body?.stkCallback;
  if (!cb?.CheckoutRequestID) throw badRequest('BAD_CALLBACK', 'Malformed callback');
  return tx(db, () => {
    const p = one(db, "SELECT * FROM payments WHERE provider_ref = ? AND direction = 'deposit'", cb.CheckoutRequestID);
    if (!p) return { ok: true };
    const lateSuccess = p.status === 'failed' && TIMEOUT_REASONS.has(p.failure_reason) && Number(cb.ResultCode) === 0;
    if (p.status !== 'pending' && !lateSuccess) return { ok: true };
    if (lateSuccess) audit(db, p.user_id, 'deposit_late_success', { paymentId: p.id }, null, now);
    if (Number(cb.ResultCode) === 0) {
      const items = Object.fromEntries((cb.CallbackMetadata?.Item ?? []).map((i) => [i.Name, i.Value]));
      const paid = toCents(Number(items.Amount));
      if (paid !== p.amount) {
        run(db, "UPDATE payments SET status = 'failed', failure_reason = ?, completed_at = ? WHERE id = ?", 'Amount mismatch', now, p.id);
        audit(db, p.user_id, 'deposit_amount_mismatch', { paymentId: p.id, paid }, null, now);
        return { ok: true };
      }
      run(db, "UPDATE payments SET status = 'completed', receipt = ?, completed_at = ? WHERE id = ?", String(items.MpesaReceiptNumber ?? ''), now, p.id);
      post(db, p.user_id, p.amount, 'deposit', `payment:${p.id}`, `M-Pesa deposit ${items.MpesaReceiptNumber ?? ''}`.trim(), now);
      notify(db, p.user_id, { kind: 'wallet', title: 'Deposit received', body: `${formatKES(p.amount)} is now in your wallet.`, link: '/account/transactions' }, now);
      onDepositCompleted(db, p.user_id, p.amount, now);
    } else {
      run(db, "UPDATE payments SET status = 'failed', failure_reason = ?, completed_at = ? WHERE id = ?", stkFailureMessage(Number(cb.ResultCode), cb.ResultDesc), now, p.id);
    }
    return { ok: true };
  });
}

/** Builds the callback the simulator "receives" from M-Pesa when the user responds to the STK prompt. */
export function simulateStkResponse(db: DB, userId: number, checkoutRequestId: string, approve: boolean, now = Date.now()) {
  const p = one(db, "SELECT * FROM payments WHERE provider_ref = ? AND user_id = ? AND direction = 'deposit'", checkoutRequestId, userId);
  if (!p) throw notFound('Payment not found');
  const payload: StkCallback = {
    Body: {
      stkCallback: {
        MerchantRequestID: rid('MR'),
        CheckoutRequestID: checkoutRequestId,
        ResultCode: approve ? 0 : 1032,
        ResultDesc: approve ? 'The service request is processed successfully.' : 'Request cancelled by user',
        CallbackMetadata: approve
          ? { Item: [
              { Name: 'Amount', Value: p.amount / 100 },
              { Name: 'MpesaReceiptNumber', Value: receipt() },
              { Name: 'TransactionDate', Value: Number(new Date(now).toISOString().replace(/\D/g, '').slice(0, 14)) },
              { Name: 'PhoneNumber', Value: Number(p.phone) },
            ] }
          : undefined,
      },
    },
  };
  handleStkCallback(db, payload, now);
  return getPayment(db, userId, p.id);
}

/** Simulator only: unanswered prompts fail after the timeout. */
export function expireStalePayments(db: DB, now = Date.now()): void {
  run(
    db,
    "UPDATE payments SET status = 'failed', failure_reason = 'Request timed out', completed_at = ? WHERE direction = 'deposit' AND status = 'pending' AND created_at < ?",
    now, now - LIMITS.stkTimeoutMs,
  );
}

const lastQueried = new Map<number, number>();
const RECONCILE_AFTER_MS = 20_000; // give the callback a moment first, then ask Safaricom directly
const RECONCILE_EVERY_MS = 15_000;
const GIVE_UP_AFTER_MS = 10 * 60_000;

/**
 * Real M-Pesa: deposits whose callback has not arrived are checked with an STK
 * query. Customer cancellations, wrong PINs, insufficient funds etc. fail the
 * payment; a success is credited exactly as a callback would.
 */
export async function reconcilePending(db: DB, provider: PaymentProvider, now = Date.now()): Promise<void> {
  if (!provider.queryStk) return;
  const pending = all(db, "SELECT * FROM payments WHERE direction = 'deposit' AND status = 'pending' AND created_at < ? ORDER BY id LIMIT 20", now - RECONCILE_AFTER_MS);
  for (const p of pending) {
    if (now - (lastQueried.get(p.id) ?? 0) < RECONCILE_EVERY_MS) continue;
    lastQueried.set(p.id, now);
    let r: { resultCode: number; resultDesc: string } | null = null;
    try {
      r = await provider.queryStk(p.provider_ref);
    } catch (e) {
      console.error(`[mpesa] STK query failed for payment ${p.id}:`, e instanceof Error ? e.message : e);
    }
    if (r) {
      // Reuse the callback path so crediting logic lives in one place.
      handleStkCallback(db, {
        Body: {
          stkCallback: {
            MerchantRequestID: '', CheckoutRequestID: p.provider_ref, ResultCode: r.resultCode, ResultDesc: r.resultDesc,
            CallbackMetadata: r.resultCode === 0 ? { Item: [{ Name: 'Amount', Value: p.amount / 100 }, { Name: 'MpesaReceiptNumber', Value: '' }] } : undefined,
          },
        },
      }, now);
      lastQueried.delete(p.id);
    } else if (now - p.created_at > GIVE_UP_AFTER_MS) {
      run(db, "UPDATE payments SET status = 'failed', failure_reason = 'No response from M-Pesa', completed_at = ? WHERE id = ? AND status = 'pending'", now, p.id);
      lastQueried.delete(p.id);
    }
  }
}

/** B2C queue timeout: the request may or may not have been paid - flag for manual review, never auto-refund. */
export function handleB2CTimeout(db: DB, payload: { Result?: { OriginatorConversationID?: string } }, now = Date.now()) {
  const id = payload?.Result?.OriginatorConversationID;
  if (!id) throw badRequest('BAD_CALLBACK', 'Malformed callback');
  const p = one(db, "SELECT id, user_id FROM payments WHERE provider_ref = ? AND direction = 'withdrawal'", id);
  if (p) audit(db, p.user_id, 'withdrawal_timeout_review', { paymentId: p.id }, null, now);
  return { ok: true };
}

/**
 * Reasons a withdrawal should wait for an admin. Empty = send straight away.
 * Thresholds are admin settings; none of them block the player outright.
 */
export function withdrawalRisk(db: DB, user: Row, amount: number, now = Date.now()): string[] {
  const s = getSettings(db);
  const reasons: string[] = [];
  if (amount >= s.withdrawReviewKes * 100) reasons.push(`Large withdrawal (${formatKES(s.withdrawReviewKes * 100)} or more)`);
  if (s.withdrawReviewNewAccountHours > 0 && now - user.created_at < s.withdrawReviewNewAccountHours * 3600_000) {
    reasons.push(`New account (under ${s.withdrawReviewNewAccountHours} hours old)`);
  }
  if (s.withdrawReviewPlaythrough) {
    const dep = Number(one(db, "SELECT COALESCE(SUM(amount), 0) AS s FROM payments WHERE user_id = ? AND direction = 'deposit' AND status = 'completed'", user.id)!.s);
    const staked = Math.max(0, -Number(one(db, "SELECT COALESCE(SUM(amount), 0) AS s FROM ledger WHERE user_id = ? AND kind IN ('bet_stake','crash_stake','virtual_stake','casino_stake')", user.id)!.s));
    if (dep > 0 && staked < dep) reasons.push(`Deposits not played through (staked ${formatKES(staked)} of ${formatKES(dep)} deposited)`);
  }
  if (s.withdrawReviewSharedIp > 0) {
    const since = now - 7 * 86_400_000;
    const others = Number(one(
      db,
      `SELECT COUNT(DISTINCT a.user_id) AS n FROM audit_log a
        WHERE a.ip IS NOT NULL AND a.user_id IS NOT NULL AND a.user_id != ? AND a.created_at >= ?
          AND a.ip IN (SELECT ip FROM audit_log WHERE user_id = ? AND ip IS NOT NULL AND created_at >= ?)`,
      user.id, since, user.id, since,
    )!.n);
    if (others >= s.withdrawReviewSharedIp) reasons.push(`Same IP address as ${others} other account${others === 1 ? '' : 's'} this week`);
  }
  return reasons;
}

export async function initiateWithdrawal(db: DB, provider: PaymentProvider, userId: number, amountKes: number, ip: string | null, now = Date.now()) {
  const user = getActiveUser(db, userId);
  assertMoneyRegion(user);
  if (!Number.isInteger(amountKes) || amountKes < LIMITS.withdrawMinKes || amountKes > LIMITS.withdrawMaxKes) {
    throw badRequest('INVALID_AMOUNT', `Withdraw between KES ${LIMITS.withdrawMinKes} and KES ${LIMITS.withdrawMaxKes.toLocaleString()}`);
  }
  const { withdrawDailyCount } = getSettings(db);
  const today = Number(one(db, "SELECT COUNT(*) AS n FROM payments WHERE user_id = ? AND direction = 'withdrawal' AND status != 'failed' AND created_at >= ?", userId, dayStart(now))!.n);
  if (today >= withdrawDailyCount) {
    throw forbidden('WITHDRAW_LIMIT', `You can make up to ${withdrawDailyCount} withdrawal${withdrawDailyCount === 1 ? '' : 's'} a day. Please try again tomorrow.`);
  }
  const amount = toCents(amountKes);
  const originatorId = rid('OC');
  // Hold the funds first, then call the provider; reversal happens if B2C fails.
  const { paymentId, reasons, byHand } = tx(db, () => {
    if (balance(db, userId) < amount) throw badRequest('INSUFFICIENT_FUNDS', 'Insufficient balance');
    const reasons = withdrawalRisk(db, user, amount, now);
    const byHand = !darajaOn(db);
    const { id } = run(
      db,
      "INSERT INTO payments (user_id, direction, amount, phone, provider_ref, created_at, review_status, review_reasons, manual_state) VALUES (?, 'withdrawal', ?, ?, ?, ?, ?, ?, ?)",
      userId, amount, user.phone, originatorId, now, reasons.length ? 'held' : null, reasons.length ? JSON.stringify(reasons) : null, byHand && !reasons.length ? 'queued' : null,
    );
    post(db, userId, -amount, 'withdrawal', `payment:${id}`, 'M-Pesa withdrawal', now);
    return { paymentId: id, reasons, byHand };
  });
  audit(db, userId, reasons.length ? 'withdrawal_held' : 'withdrawal_initiated', { paymentId, amount, reasons: reasons.length ? reasons : undefined }, ip, now);
  if (reasons.length) {
    notify(db, userId, { kind: 'wallet', title: 'Withdrawal being checked', body: `Your withdrawal of ${formatKES(amount)} is being checked by our team and will be sent soon.`, link: '/account/withdraw' }, now);
    return getPayment(db, userId, paymentId);
  }
  if (byHand) {
    notify(db, userId, { kind: 'wallet', title: 'Withdrawal requested', body: `Your withdrawal of ${formatKES(amount)} is in the queue. We'll let you know as soon as it's sent.`, link: '/account/withdraw' }, now);
    return getPayment(db, userId, paymentId);
  }
  await sendWithdrawal(db, provider, paymentId, now);
  return getPayment(db, userId, paymentId);
}

async function sendWithdrawal(db: DB, provider: PaymentProvider, paymentId: number, now: number) {
  const p = one(db, 'SELECT * FROM payments WHERE id = ?', paymentId)!;
  try {
    await provider.b2c({ phone: p.phone, amountKes: p.amount / 100, originatorId: p.provider_ref });
  } catch (e) {
    failWithdrawal(db, paymentId, e instanceof Error ? e.message : 'Provider unavailable', now);
    throw friendly(e);
  }
}

/** Withdrawals waiting for an admin, oldest first, with what the reviewer needs. */
export function heldWithdrawals(db: DB) {
  const dual = getSettings(db).dualApprovalKes * 100;
  return all(
    db,
    `SELECT p.*, u.created_at AS user_created,
            (SELECT COALESCE(SUM(amount), 0) FROM ledger l WHERE l.user_id = p.user_id) AS balance,
            (SELECT COALESCE(SUM(amount), 0) FROM payments d WHERE d.user_id = p.user_id AND d.direction = 'deposit' AND d.status = 'completed') AS deposited,
            (SELECT COALESCE(SUM(amount), 0) FROM payments w WHERE w.user_id = p.user_id AND w.direction = 'withdrawal' AND w.status = 'completed') AS withdrawn,
            (SELECT -COALESCE(SUM(amount), 0) FROM ledger l WHERE l.user_id = p.user_id AND l.kind IN ('bet_stake','crash_stake','virtual_stake','casino_stake')) AS staked
       , (SELECT phone FROM users f WHERE f.id = p.first_approved_by) AS first_phone
       FROM payments p JOIN users u ON u.id = p.user_id
      WHERE p.review_status = 'held' AND p.status = 'pending' ORDER BY p.id`,
  ).map((p) => ({
    id: p.id, userId: p.user_id, phone: localPhone(p.phone), amount: p.amount, createdAt: p.created_at,
    reasons: JSON.parse(p.review_reasons ?? '[]') as string[],
    firstApproval: p.first_approved_by ? { adminId: p.first_approved_by as number, admin: localPhone(p.first_phone), at: p.first_approved_at as number } : null,
    needsSecond: dual > 0 && p.amount >= dual,
    player: { joinedAt: p.user_created, balance: p.balance, deposited: p.deposited, withdrawn: p.withdrawn, staked: p.staked },
  }));
}

function takeHeld(db: DB, paymentId: number, adminId: number, decision: 'approved' | 'rejected', now: number): Row {
  return tx(db, () => {
    const p = one(db, "SELECT * FROM payments WHERE id = ? AND direction = 'withdrawal' AND review_status = 'held' AND status = 'pending'", paymentId);
    if (!p) throw notFound('This withdrawal is not waiting for review');
    run(db, 'UPDATE payments SET review_status = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ?', decision, adminId, now, paymentId);
    return p;
  });
}

/** Admin approves a held withdrawal: it is sent to M-Pesa now. */
export async function approveWithdrawal(db: DB, provider: PaymentProvider, paymentId: number, adminId: number, ip: string | null, now = Date.now(), receiptInput?: string) {
  // Big withdrawals need two different admins; the second must be a CEO or Director.
  const held = one(db, "SELECT * FROM payments WHERE id = ? AND direction = 'withdrawal' AND review_status = 'held' AND status = 'pending'", paymentId);
  if (!held) throw notFound('This withdrawal is not waiting for review');
  const { dualApprovalKes } = getSettings(db);
  if (dualApprovalKes > 0 && held.amount >= dualApprovalKes * 100) {
    if (!held.first_approved_by) {
      run(db, 'UPDATE payments SET first_approved_by = ?, first_approved_at = ? WHERE id = ? AND first_approved_by IS NULL', adminId, now, paymentId);
      audit(db, adminId, 'withdrawal_first_approval', { paymentId, userId: held.user_id, amount: held.amount }, ip, now);
      return 'waiting_second';
    }
    if (held.first_approved_by === adminId) throw conflict('SAME_ADMIN', 'A different CEO or Director must give the second approval.');
    requirePermission(db, adminId, 'approve');
  }
  if (!darajaOn(db)) {
    // Daraja off: the admin sends the money from the business phone, then records the M-Pesa code here.
    const receipt = (receiptInput ?? '').trim().toUpperCase();
    if (!receipt) {
      const held = takeHeld(db, paymentId, adminId, 'approved', now);
      run(db, "UPDATE payments SET manual_state = 'queued' WHERE id = ?", paymentId);
      audit(db, adminId, 'withdrawal_approved', { paymentId, userId: held.user_id, amount: held.amount, queued: true }, ip, now);
      return 'queued';
    }
    if (!/^[A-Z0-9]{8,12}$/.test(receipt)) throw badRequest('INVALID_RECEIPT', 'Enter the M-Pesa code from the confirmation message (e.g. QX12AB34CD)');
    if (one(db, 'SELECT 1 AS x FROM payments WHERE receipt = ? AND id != ?', receipt, paymentId)) throw conflict('RECEIPT_USED', 'That M-Pesa code is already recorded on another payment');
    const held = takeHeld(db, paymentId, adminId, 'approved', now);
    run(db, "UPDATE payments SET status = 'completed', receipt = ?, completed_at = ? WHERE id = ? AND status = 'pending'", receipt, now, paymentId);
    notifyWithdrawalPaid(db, held.user_id, held.amount, held.phone, receipt, now);
    audit(db, adminId, 'withdrawal_paid_by_hand', { paymentId, userId: held.user_id, amount: held.amount, receipt }, ip, now);
    return 'completed';
  }
  const p = takeHeld(db, paymentId, adminId, 'approved', now);
  audit(db, adminId, 'withdrawal_approved', { paymentId, userId: p.user_id, amount: p.amount }, ip, now);
  await sendWithdrawal(db, provider, paymentId, now);
  return one(db, 'SELECT status FROM payments WHERE id = ?', paymentId)!.status as string;
}

/**
 * Tells the player their withdrawal was sent: in the app, by push and (event
 * 'withdrawal_paid') by SMS from EchoStake when that's switched on.
 */
export function notifyWithdrawalPaid(db: DB, userId: number, amount: number, phone: string, receipt: string, now = Date.now()) {
  notify(db, userId, {
    kind: 'wallet', title: 'Withdrawal sent',
    body: `Your withdrawal of ${formatKES(amount)} has been sent to ${maskPhone(phone)}. M-PESA ref ${receipt}.`,
    link: '/account/withdraw', event: 'withdrawal_paid',
  }, now);
  const p = one(db, "SELECT id FROM payments WHERE receipt = ? AND direction = 'withdrawal' AND user_id = ?", receipt, userId);
  if (p) bus.publish('withdrawal:paid', { db, paymentId: p.id as number });
}

/** Admin rejects a held withdrawal: the money goes back to the player's wallet. */
export function rejectWithdrawal(db: DB, paymentId: number, adminId: number, reason: string, ip: string | null, now = Date.now()) {
  const p = takeHeld(db, paymentId, adminId, 'rejected', now);
  failWithdrawal(db, paymentId, reason, now);
  audit(db, adminId, 'withdrawal_rejected', { paymentId, userId: p.user_id, amount: p.amount, reason }, ip, now);
}

/** A sent withdrawal counts as stuck when Safaricom hasn't answered within this time. */
export const STUCK_AFTER_MS = 5 * 60_000;

/** Withdrawals sent to M-Pesa whose result never came back (not ones held for review). */
export function stuckWithdrawals(db: DB, now = Date.now()) {
  return all(
    db,
    `SELECT p.* FROM payments p
      WHERE p.direction = 'withdrawal' AND p.status = 'pending' AND (p.review_status IS NULL OR p.review_status = 'approved')
        AND p.manual_state IS NULL AND COALESCE(p.reviewed_at, p.created_at) < ? ORDER BY p.id`,
    now - STUCK_AFTER_MS,
  ).map((p) => ({ id: p.id as number, userId: p.user_id as number, phone: localPhone(p.phone), amount: p.amount as number, createdAt: p.created_at as number }));
}

/**
 * Admin settles a stuck withdrawal by hand: refund it to the player's wallet, or
 * mark it paid with the M-Pesa code (after checking it really arrived).
 */
export function resolveStuckWithdrawal(db: DB, paymentId: number, adminId: number | null, input: { action: 'refund' | 'paid'; receipt?: string; reason: string }, ip: string | null, now = Date.now()) {
  const p = one(db, "SELECT * FROM payments WHERE id = ? AND direction = 'withdrawal' AND status = 'pending'", paymentId);
  if (!p) throw notFound('This withdrawal is no longer pending');
  if (p.review_status === 'held') throw conflict('HELD', 'This withdrawal is waiting for review: approve or reject it under Needs review');
  if (input.action === 'refund') {
    failWithdrawal(db, paymentId, input.reason, now);
  } else {
    const receipt = (input.receipt ?? '').trim().toUpperCase();
    if (!/^[A-Z0-9]{8,12}$/.test(receipt)) throw badRequest('INVALID_RECEIPT', 'Enter the M-Pesa code from the confirmation message (e.g. QX12AB34CD)');
    run(db, "UPDATE payments SET status = 'completed', receipt = ?, completed_at = ? WHERE id = ? AND status = 'pending'", receipt, now, paymentId);
    notifyWithdrawalPaid(db, p.user_id, p.amount, p.phone, receipt, now);
  }
  audit(db, adminId, input.action === 'refund' ? 'withdrawal_refunded_by_admin' : 'withdrawal_marked_paid', { paymentId, userId: p.user_id, amount: p.amount, receipt: input.receipt ?? null, reason: input.reason }, ip, now);
}

function failWithdrawal(db: DB, paymentId: number, reason: string, now: number) {
  tx(db, () => {
    const p = one(db, "SELECT * FROM payments WHERE id = ? AND status = 'pending'", paymentId);
    if (!p) return;
    run(db, "UPDATE payments SET status = 'failed', failure_reason = ?, completed_at = ? WHERE id = ?", reason, now, p.id);
    post(db, p.user_id, p.amount, 'withdrawal_reversal', `payment:${p.id}`, `Withdrawal reversed: ${reason}`, now);
    notify(db, p.user_id, { kind: 'wallet', title: 'Withdrawal reversed', body: `${formatKES(p.amount)} was returned to your wallet.`, link: '/account/withdraw' }, now);
  });
}

/** Processes a Daraja B2C result. Idempotent. */
export function handleB2CResult(db: DB, payload: B2CResult, now = Date.now()): { ok: boolean } {
  const r = payload?.Result;
  if (!r?.OriginatorConversationID) throw badRequest('BAD_CALLBACK', 'Malformed callback');
  if (handlePayoutResult(db, payload, now)) return { ok: true }; // an admin payout, not a player withdrawal
  const p = one(db, "SELECT * FROM payments WHERE provider_ref = ? AND direction = 'withdrawal'", r.OriginatorConversationID);
  if (!p || p.status !== 'pending') return { ok: true };
  if (r.ResultCode === 0) {
    run(db, "UPDATE payments SET status = 'completed', receipt = ?, completed_at = ? WHERE id = ?", r.TransactionID, now, p.id);
    notifyWithdrawalPaid(db, p.user_id, p.amount, p.phone, r.TransactionID, now);
  } else {
    failWithdrawal(db, p.id, b2cFailureMessage(Number(r.ResultCode), r.ResultDesc), now);
  }
  return { ok: true };
}
