// Bonuses. Every reward is a free bet: a stake token the player uses on a
// sports bet. If it wins, the player keeps the winnings (not the stake).
// Awards are idempotent through `source_key`, so a retried callback or a
// re-settled bet can never pay twice.
import { randomBytes } from 'node:crypto';
import { all, one, run, type DB, type Row } from '../db.ts';
import { conflict, notFound } from '../lib/errors.ts';
import { notify } from './notifications.ts';
import { getSettings } from './settings.ts';
import { formatKES } from '../../../../packages/shared/money.ts';
import { maskPhone } from '../../../../packages/shared/phone.ts';

const DAY = 86_400_000;

export interface FreeBetDTO {
  id: number; amount: number; minOdds: number; reason: string; status: string; expiresAt: number; createdAt: number; usedBetId: number | null;
}

const dto = (r: Row): FreeBetDTO => ({
  id: r.id, amount: r.amount, minOdds: r.min_odds, reason: r.reason, status: r.status, expiresAt: r.expires_at, createdAt: r.created_at, usedBetId: r.used_bet_id,
});

export function expireFreeBets(db: DB, now = Date.now()) {
  run(db, "UPDATE free_bets SET status = 'expired' WHERE status = 'active' AND expires_at <= ?", now);
}

/** Awards a free bet once per `sourceKey`. Returns the new id, or null if it was already awarded. */
export function awardFreeBet(db: DB, userId: number, amount: number, reason: string, sourceKey: string | null, now = Date.now(), opts: { days?: number; minOdds?: number } = {}) {
  if (amount < 100) return null; // below KES 1 is not worth a token
  const s = getSettings(db);
  const r = db
    .prepare('INSERT OR IGNORE INTO free_bets (user_id, amount, min_odds, reason, expires_at, source_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(userId, amount, opts.minOdds ?? s.freeBetMinOdds, reason, now + (opts.days ?? s.freeBetDays) * DAY, sourceKey, now);
  if (Number(r.changes) !== 1) return null;
  notify(db, userId, {
    kind: 'promo',
    title: `You have a ${formatKES(amount)} free bet`,
    body: `${reason}. Use it on any bet at odds of ${(opts.minOdds ?? s.freeBetMinOdds).toFixed(2)} or more within ${opts.days ?? s.freeBetDays} days.`,
    link: '/account/bonuses',
    event: 'free_bet',
  }, now);
  return Number(r.lastInsertRowid);
}

export function listFreeBets(db: DB, userId: number, now = Date.now()) {
  expireFreeBets(db, now);
  const rows = all(db, 'SELECT * FROM free_bets WHERE user_id = ? ORDER BY (status = \'active\') DESC, id DESC LIMIT 50', userId).map(dto);
  return { active: rows.filter((r) => r.status === 'active'), history: rows.filter((r) => r.status !== 'active') };
}

/** Loads a usable free bet or explains why it can't be used. */
export function usableFreeBet(db: DB, userId: number, id: number, now = Date.now()): Row {
  expireFreeBets(db, now);
  const fb = one(db, 'SELECT * FROM free_bets WHERE id = ? AND user_id = ?', id, userId);
  if (!fb) throw notFound('Free bet not found');
  if (fb.status !== 'active') throw conflict('FREE_BET_USED', 'This free bet has already been used or has expired');
  return fb;
}

/** Free bets return winnings only: the stake was ours, not the player's. */
export function freeBetPayout(stake: number, odds: number, whtRate: number, maxPayoutCents: number) {
  const gross = Math.min(Math.round(stake * odds), maxPayoutCents);
  const winnings = Math.max(0, gross - stake);
  const wht = Math.round(winnings * whtRate);
  return { gross, winnings, wht, payout: winnings - wht };
}

/** Called once a deposit is credited: welcome bonus and referral reward. */
export function onDepositCompleted(db: DB, userId: number, amount: number, now = Date.now()) {
  const s = getSettings(db);
  const completed = Number(one(db, "SELECT COUNT(*) AS n FROM payments WHERE user_id = ? AND direction = 'deposit' AND status = 'completed'", userId)!.n);
  if (completed !== 1) return; // first deposit only
  if (s.welcomeBonusEnabled && amount >= s.welcomeMinDepositKes * 100) {
    const value = Math.min(Math.round(amount * s.welcomeBonusPct), s.welcomeBonusMaxKes * 100);
    awardFreeBet(db, userId, value, 'Welcome bonus on your first deposit', `welcome:${userId}`, now);
  }
  const u = one(db, 'SELECT referred_by FROM users WHERE id = ?', userId);
  if (s.referralEnabled && u?.referred_by && amount >= s.referralMinDepositKes * 100) {
    awardFreeBet(db, u.referred_by, s.referralRewardKes * 100, 'A friend you invited made their first deposit', `referral:${userId}`, now);
  }
}

/** Called when a sports bet loses: first-bet refund as a free bet. */
export function onBetLost(db: DB, bet: Row, now = Date.now()) {
  const s = getSettings(db);
  if (!s.firstBetRefundEnabled || bet.free_bet_id) return;
  const earlier = one(db, "SELECT 1 FROM bets WHERE user_id = ? AND kind = 'sports' AND id < ? AND free_bet_id IS NULL", bet.user_id, bet.id);
  if (earlier) return;
  const value = Math.min(bet.stake, s.firstBetRefundMaxKes * 100);
  awardFreeBet(db, bet.user_id, value, 'Your first bet lost, so here is your stake back', `refund:${bet.user_id}`, now);
}

// ---- Referrals ----
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function referralCode(db: DB, userId: number): string {
  const u = one(db, 'SELECT referral_code FROM users WHERE id = ?', userId);
  if (u?.referral_code) return u.referral_code;
  for (let i = 0; i < 8; i++) {
    const code = Array.from(randomBytes(6), (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
    const r = db.prepare('UPDATE users SET referral_code = ? WHERE id = ? AND referral_code IS NULL AND NOT EXISTS (SELECT 1 FROM users WHERE referral_code = ?)').run(code, userId, code);
    if (Number(r.changes) === 1) return code;
  }
  throw new Error('Could not allocate a referral code');
}

/** Links a new account to its referrer (only once, never to itself). */
export function applyReferral(db: DB, userId: number, code: string | undefined | null) {
  if (!code) return;
  const ref = one(db, 'SELECT id FROM users WHERE referral_code = ? AND deleted_at IS NULL', code.toUpperCase());
  if (!ref || ref.id === userId) return;
  run(db, 'UPDATE users SET referred_by = ? WHERE id = ? AND referred_by IS NULL', ref.id, userId);
}

export function referralSummary(db: DB, userId: number) {
  const s = getSettings(db);
  const friends = all(
    db,
    `SELECT u.id, u.phone, u.created_at,
            EXISTS (SELECT 1 FROM payments p WHERE p.user_id = u.id AND p.direction = 'deposit' AND p.status = 'completed') AS deposited
       FROM users u WHERE u.referred_by = ? AND u.deleted_at IS NULL ORDER BY u.id DESC LIMIT 100`,
    userId,
  );
  const earned = Number(one(db, "SELECT COALESCE(SUM(amount), 0) AS v FROM free_bets WHERE user_id = ? AND source_key LIKE 'referral:%'", userId)!.v);
  return {
    code: referralCode(db, userId),
    enabled: s.referralEnabled,
    rewardKes: s.referralRewardKes,
    minDepositKes: s.referralMinDepositKes,
    invited: friends.length,
    qualified: friends.filter((f) => f.deposited).length,
    earned,
    friends: friends.map((f) => ({ phone: maskPhone(f.phone), joinedAt: f.created_at, deposited: !!f.deposited })),
  };
}
