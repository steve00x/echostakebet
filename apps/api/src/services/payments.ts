// M-Pesa payments. The provider interface mirrors Safaricom Daraja (STK Push for
// deposits, B2C for withdrawals) so a real implementation can replace the simulator
// without touching the wallet logic. Callback payload shapes follow Daraja.
import { randomBytes } from 'node:crypto';
import { all, one, run, tx, type DB, type Row } from '../db.ts';
import { badRequest, forbidden, notFound } from '../lib/errors.ts';
import { balance, post } from './wallet.ts';
import { assertNotExcluded, audit, getActiveUser } from './users.ts';
import { formatKES, toCents } from '../../../../packages/shared/money.ts';
import { notify } from './notifications.ts';
import { localPhone } from '../../../../packages/shared/phone.ts';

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
  stkPush(req: { phone: string; amountKes: number; accountRef: string }): Promise<{ checkoutRequestId: string }>;
  b2c(req: { phone: string; amountKes: number; originatorId: string }): Promise<{ conversationId: string }>;
}

const rid = (prefix: string) => `${prefix}_${randomBytes(10).toString('hex')}`;
const receipt = () => 'S' + randomBytes(5).toString('hex').toUpperCase().slice(0, 9);

/**
 * Simulated M-Pesa: STK pushes wait for the user to approve/decline in the
 * on-screen simulator; B2C payouts complete automatically after a short delay.
 */
export class SimulatedMpesa implements PaymentProvider {
  readonly simulated = true;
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

const dayStart = (now: number) => {
  const offset = 3 * 3600_000; // EAT
  return Math.floor((now + offset) / 86_400_000) * 86_400_000 - offset;
};

export async function initiateDeposit(db: DB, provider: PaymentProvider, userId: number, amountKes: number, phone: string, ip: string | null, now = Date.now()) {
  const user = getActiveUser(db, userId);
  assertNotExcluded(user, now);
  if (!Number.isInteger(amountKes) || amountKes < LIMITS.depositMinKes || amountKes > LIMITS.depositMaxKes) {
    throw badRequest('INVALID_AMOUNT', `Deposit between KES ${LIMITS.depositMinKes} and KES ${LIMITS.depositMaxKes.toLocaleString()}`);
  }
  const amount = toCents(amountKes);
  if (user.daily_deposit_limit != null) {
    const today = Number(one(db, "SELECT COALESCE(SUM(amount),0) AS s FROM payments WHERE user_id = ? AND direction = 'deposit' AND status != 'failed' AND created_at >= ?", userId, dayStart(now))?.s ?? 0);
    if (today + amount > user.daily_deposit_limit) throw forbidden('DEPOSIT_LIMIT', 'This deposit would exceed your daily deposit limit');
  }
  const { checkoutRequestId } = await provider.stkPush({ phone, amountKes, accountRef: `ECHO${userId}` });
  const { id } = run(
    db,
    "INSERT INTO payments (user_id, direction, amount, phone, provider_ref, created_at) VALUES (?, 'deposit', ?, ?, ?, ?)",
    userId, amount, phone, checkoutRequestId, now,
  );
  audit(db, userId, 'deposit_initiated', { paymentId: id, amount }, ip, now);
  return getPayment(db, userId, id);
}

/** Processes a Daraja STK callback. Idempotent: repeated callbacks are ignored. */
export function handleStkCallback(db: DB, payload: StkCallback, now = Date.now()): { ok: boolean } {
  const cb = payload?.Body?.stkCallback;
  if (!cb?.CheckoutRequestID) throw badRequest('BAD_CALLBACK', 'Malformed callback');
  return tx(db, () => {
    const p = one(db, "SELECT * FROM payments WHERE provider_ref = ? AND direction = 'deposit'", cb.CheckoutRequestID);
    if (!p || p.status !== 'pending') return { ok: true };
    if (cb.ResultCode === 0) {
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
    } else {
      run(db, "UPDATE payments SET status = 'failed', failure_reason = ?, completed_at = ? WHERE id = ?", cb.ResultDesc, now, p.id);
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

export function expireStalePayments(db: DB, now = Date.now()): void {
  run(
    db,
    "UPDATE payments SET status = 'failed', failure_reason = 'Request timed out', completed_at = ? WHERE direction = 'deposit' AND status = 'pending' AND created_at < ?",
    now, now - LIMITS.stkTimeoutMs,
  );
}

export async function initiateWithdrawal(db: DB, provider: PaymentProvider, userId: number, amountKes: number, ip: string | null, now = Date.now()) {
  const user = getActiveUser(db, userId);
  if (!Number.isInteger(amountKes) || amountKes < LIMITS.withdrawMinKes || amountKes > LIMITS.withdrawMaxKes) {
    throw badRequest('INVALID_AMOUNT', `Withdraw between KES ${LIMITS.withdrawMinKes} and KES ${LIMITS.withdrawMaxKes.toLocaleString()}`);
  }
  const amount = toCents(amountKes);
  const originatorId = rid('OC');
  // Hold the funds first, then call the provider; reversal happens if B2C fails.
  const paymentId = tx(db, () => {
    if (balance(db, userId) < amount) throw badRequest('INSUFFICIENT_FUNDS', 'Insufficient balance');
    const { id } = run(
      db,
      "INSERT INTO payments (user_id, direction, amount, phone, provider_ref, created_at) VALUES (?, 'withdrawal', ?, ?, ?, ?)",
      userId, amount, user.phone, originatorId, now,
    );
    post(db, userId, -amount, 'withdrawal', `payment:${id}`, 'M-Pesa withdrawal', now);
    return id;
  });
  audit(db, userId, 'withdrawal_initiated', { paymentId, amount }, ip, now);
  try {
    await provider.b2c({ phone: user.phone, amountKes, originatorId });
  } catch (e) {
    failWithdrawal(db, paymentId, 'Provider unavailable', now);
    throw e;
  }
  return getPayment(db, userId, paymentId);
}

function failWithdrawal(db: DB, paymentId: number, reason: string, now: number) {
  tx(db, () => {
    const p = one(db, "SELECT * FROM payments WHERE id = ? AND status = 'pending'", paymentId);
    if (!p) return;
    run(db, "UPDATE payments SET status = 'failed', failure_reason = ?, completed_at = ? WHERE id = ?", reason, now, p.id);
    post(db, p.user_id, p.amount, 'withdrawal_reversal', `payment:${p.id}`, `Withdrawal reversed: ${reason}`, now);
    notify(db, p.user_id, { kind: 'wallet', title: 'Withdrawal reversed', body: `${formatKES(p.amount)} was returned to your wallet.`, link: '/account/transactions' }, now);
  });
}

/** Processes a Daraja B2C result. Idempotent. */
export function handleB2CResult(db: DB, payload: B2CResult, now = Date.now()): { ok: boolean } {
  const r = payload?.Result;
  if (!r?.OriginatorConversationID) throw badRequest('BAD_CALLBACK', 'Malformed callback');
  const p = one(db, "SELECT * FROM payments WHERE provider_ref = ? AND direction = 'withdrawal'", r.OriginatorConversationID);
  if (!p || p.status !== 'pending') return { ok: true };
  if (r.ResultCode === 0) {
    run(db, "UPDATE payments SET status = 'completed', receipt = ?, completed_at = ? WHERE id = ?", r.TransactionID, now, p.id);
    notify(db, p.user_id, { kind: 'wallet', title: 'Withdrawal sent', body: `${formatKES(p.amount)} sent to M-Pesa (${r.TransactionID}).`, link: '/account/transactions' }, now);
  } else {
    failWithdrawal(db, p.id, r.ResultDesc, now);
  }
  return { ok: true };
}
