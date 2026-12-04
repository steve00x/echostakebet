import { all, one, run, type DB } from '../db.ts';

export type LedgerKind =
  | 'deposit'
  | 'withdrawal'
  | 'withdrawal_reversal'
  | 'deposit_reversal'
  | 'bet_stake'
  | 'bet_payout'
  | 'bet_refund'
  | 'cashout'
  | 'crash_stake'
  | 'crash_payout'
  | 'virtual_stake'
  | 'virtual_payout'
  | 'casino_stake'
  | 'casino_payout'
  | 'adjustment'
  | 'vip_subscription'
  | 'racing_stake'
  | 'racing_payout';

export function balance(db: DB, userId: number): number {
  return Number(one(db, 'SELECT COALESCE(SUM(amount), 0) AS b FROM ledger WHERE user_id = ?', userId)?.b ?? 0);
}

/** Appends a ledger entry. Callers must wrap balance checks + post in tx(). */
export function post(db: DB, userId: number, amount: number, kind: LedgerKind, ref: string | null, description: string, now = Date.now()) {
  if (!Number.isInteger(amount)) throw new Error('Ledger amounts must be integer cents');
  return run(db, 'INSERT INTO ledger (user_id, amount, kind, ref, description, created_at) VALUES (?, ?, ?, ?, ?, ?)', userId, amount, kind, ref, description, now);
}

export function transactions(db: DB, userId: number, page: number, limit: number) {
  const rows = all(db, 'SELECT id, amount, kind, ref, description, created_at FROM ledger WHERE user_id = ? ORDER BY id DESC LIMIT ? OFFSET ?', userId, limit, (page - 1) * limit);
  const total = Number(one(db, 'SELECT COUNT(*) AS n FROM ledger WHERE user_id = ?', userId)?.n ?? 0);
  return {
    total,
    items: rows.map((r) => ({ id: r.id, amount: r.amount, kind: r.kind, ref: r.ref, description: r.description, createdAt: r.created_at })),
  };
}
