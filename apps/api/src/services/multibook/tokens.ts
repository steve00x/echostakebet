// Bet Bot tokens: users pay for the bot with tokens bought from their wallet in packs (default KES 50 = 150,
// KES 150 = 500, KES 200 = 1,000). Each real bet the bot places costs botTokensPerBet (default 10).
// Viewing surebets and EV picks, scans and dry runs are free. Admins' own accounts don't pay.
//
// When a live batch starts, the tokens for all its bets are held. When it finishes, the bets that weren't
// placed (failed, skipped, cancelled) are refunded, so a user only pays for bets that went through.
// Every change is in mb_token_log, with the admin who made it for grants.
import { all, one, run, tx, type DB } from '../../db.ts';
import { badRequest, forbidden, notFound } from '../../lib/errors.ts';
import { getSettings } from '../settings.ts';
import { audit } from '../users.ts';
import { balance as walletBalance, post } from '../wallet.ts';
import { notify } from '../notifications.ts';

export type TokenKind = 'purchase' | 'hold' | 'refund' | 'grant' | 'remove';

export const tokenBalance = (db: DB, userId: number): number =>
  Number(one(db, 'SELECT balance FROM mb_tokens WHERE user_id = ?', userId)?.balance ?? 0);

function change(db: DB, userId: number, delta: number, kind: TokenKind, ref: string | null, note: string, adminId: number | null, now: number, bets: number | null = null): number {
  run(db, `INSERT INTO mb_tokens (user_id, balance, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET balance = balance + excluded.balance, updated_at = excluded.updated_at`, userId, delta, now);
  run(db, 'INSERT INTO mb_token_log (user_id, delta, kind, ref, note, admin_id, bets, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', userId, delta, kind, ref, note.slice(0, 200), adminId, bets, now);
  return tokenBalance(db, userId);
}

const isAdmin = (db: DB, userId: number) => one(db, 'SELECT role FROM users WHERE id = ?', userId)?.role === 'admin';

/** Whether this user pays tokens for real bets. */
export function pays(db: DB, userId: number): boolean {
  const s = getSettings(db);
  return s.botBillingEnabled && s.botTokensPerBet > 0 && !isAdmin(db, userId);
}

export function tokenInfo(db: DB, userId: number) {
  const s = getSettings(db);
  const history = all(db, 'SELECT delta, kind, note, created_at FROM mb_token_log WHERE user_id = ? ORDER BY id DESC LIMIT 20', userId)
    .map((r) => ({ delta: Number(r.delta), kind: String(r.kind), note: String(r.note ?? ''), at: Number(r.created_at) }));
  return { enabled: pays(db, userId), balance: tokenBalance(db, userId), perBet: s.botTokensPerBet, packs: s.botTokenPacks, history };
}

/** Buys pack `index` with the wallet. */
export function buyTokens(db: DB, userId: number, index: number, ip: string | null, now = Date.now()) {
  const s = getSettings(db);
  const pack = s.botTokenPacks[index];
  if (!pack) throw notFound('No such token pack');
  return tx(db, () => {
    if (walletBalance(db, userId) < pack.kes * 100) {
      throw badRequest('INSUFFICIENT_FUNDS', `You need KES ${pack.kes} in your wallet. Deposit with M-Pesa, then try again.`);
    }
    post(db, userId, -pack.kes * 100, 'bot_tokens', `bot-tokens:${userId}:${now}`, `Bet Bot tokens: ${pack.tokens.toLocaleString('en-KE')}`, now);
    const bal = change(db, userId, pack.tokens, 'purchase', null, `Bought ${pack.tokens} tokens for KES ${pack.kes}`, null, now);
    audit(db, userId, 'bot_tokens_bought', { kes: pack.kes, tokens: pack.tokens }, ip, now);
    return { balance: bal, wallet: walletBalance(db, userId) };
  });
}

/** Holds the tokens for a live batch's bets. Throws NO_TOKENS (and changes nothing) if there aren't enough. */
export function holdForBatch(db: DB, userId: number, batchId: number, bets: number, now = Date.now()): void {
  if (!bets || !pays(db, userId)) return;
  const cost = bets * getSettings(db).botTokensPerBet;
  const have = tokenBalance(db, userId);
  if (have < cost) {
    throw forbidden('NO_TOKENS', `These ${bets} bets need ${cost} tokens and you have ${have}. Buy tokens on Bet Bot → Tokens.`);
  }
  change(db, userId, -cost, 'hold', `batch:${batchId}`, `Batch #${batchId}: ${bets} bets held`, null, now, bets);
}

/** When a batch finishes: refunds the tokens of its bets that weren't placed. Runs once per batch. */
export function settleBatch(db: DB, userId: number, batchId: number, now = Date.now()): void {
  const ref = `batch:${batchId}`;
  const held = one(db, "SELECT -delta AS tokens, bets FROM mb_token_log WHERE ref = ? AND kind = 'hold'", ref);
  if (!held || one(db, "SELECT 1 AS x FROM mb_token_log WHERE ref = ? AND kind = 'refund'", ref)) return;
  const tokens = Number(held.tokens);
  const bets = Math.max(1, Number(held.bets));
  const placed = Math.min(bets, Number(one(db, "SELECT COUNT(*) AS n FROM mb_bets WHERE batch_id = ? AND status = 'placed'", batchId)!.n));
  const refund = Math.round(tokens - (placed * tokens) / bets);
  change(db, userId, refund, 'refund', ref, refund ? `Batch #${batchId}: ${bets - placed} of ${bets} bets not placed` : `Batch #${batchId}: all ${placed} bets placed`, null, now);
}

/** An admin gives (bonus, free) or takes tokens. */
export function adminAdjustTokens(db: DB, adminId: number, userId: number, delta: number, note: string, ip: string | null, now = Date.now()) {
  if (!one(db, 'SELECT 1 AS x FROM users WHERE id = ? AND deleted_at IS NULL', userId)) throw notFound('User not found');
  if (!Number.isInteger(delta) || delta === 0) throw badRequest('BAD_AMOUNT', 'Give a whole number of tokens, not 0.');
  return tx(db, () => {
    if (delta < 0 && tokenBalance(db, userId) + delta < 0) throw badRequest('TOO_MANY', `They only have ${tokenBalance(db, userId)} tokens.`);
    const bal = change(db, userId, delta, delta > 0 ? 'grant' : 'remove', null, note || (delta > 0 ? 'Bonus from EchoStake' : 'Removed by EchoStake'), adminId, now);
    audit(db, adminId, 'bot_tokens_adjusted', { userId, delta, note }, ip, now);
    if (delta > 0) notify(db, userId, { kind: 'system', title: `🎁 ${delta} Bet Bot tokens`, body: note || 'A bonus from EchoStake.', link: '/bot?tab=tokens', event: 'bot_tokens' }, now);
    return { balance: bal };
  });
}

/** Admin list: users with tokens or token activity, newest first; q matches phone or username. */
export function tokenAccounts(db: DB, q: string, limit = 50) {
  // Phones are stored as 2547…: "0712…" finds them too.
  const like = `%${q.trim().replace(/^0(?=\d{9}$)/, '254')}%`;
  return all(db, `SELECT u.id, u.phone, u.username, COALESCE(t.balance, 0) AS balance, t.updated_at FROM users u LEFT JOIN mb_tokens t ON t.user_id = u.id
    WHERE u.deleted_at IS NULL AND (? = '' OR u.phone LIKE ? OR u.username LIKE ?) AND (? != '' OR t.user_id IS NOT NULL)
    ORDER BY t.updated_at DESC NULLS LAST, u.id DESC LIMIT ?`, q.trim(), like, like, q.trim(), limit)
    .map((r) => ({ userId: Number(r.id), phone: String(r.phone ?? ''), username: r.username ? String(r.username) : null, balance: Number(r.balance), updatedAt: r.updated_at ? Number(r.updated_at) : null }));
}
