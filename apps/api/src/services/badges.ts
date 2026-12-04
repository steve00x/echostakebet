// Badges next to players' names:
//  - Gold crown (VIP): players subscribe monthly from their wallet. No automatic
//    renewal: nobody is charged without choosing to. The CEO can also give VIP.
//  - Blue tick (verified): every staff member (admin) has it; the CEO can give it
//    to others (e.g. a known personality) or take it away.
// Only the CEO can give or remove badges by hand. Every change is audited.
import { all, one, run, tx, type DB } from '../db.ts';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.ts';
import { getSettings } from './settings.ts';
import { adminRoleOf, audit, getActiveUser, requireAdminUser } from './users.ts';
import { balance, post } from './wallet.ts';
import { notify } from './notifications.ts';
import { formatKES } from '../../../../packages/shared/money.ts';

export const VIP_DAYS = 30;
const DAY = 24 * 3600_000;

export interface Badges { vip: boolean; verified: boolean }

/** Badges for these players (public: anyone can see them). */
export function badgesFor(db: DB, ids: number[], now = Date.now()): Record<number, Badges> {
  const want = [...new Set(ids.filter((id) => Number.isInteger(id) && id > 0))].slice(0, 200);
  const out: Record<number, Badges> = {};
  if (!want.length) return out;
  const rows = all(db, `SELECT id, role, vip_until, blue_tick FROM users WHERE id IN (${want.map(() => '?').join(',')}) AND deleted_at IS NULL`, ...want);
  for (const r of rows) {
    const vip = !!r.vip_until && (r.vip_until as number) > now;
    const verified = r.role === 'admin' || r.blue_tick === 1;
    if (vip || verified) out[r.id as number] = { vip, verified };
  }
  return out;
}

/** The player's own VIP status and the price. */
export function vipStatus(db: DB, userId: number, now = Date.now()) {
  const u = getActiveUser(db, userId);
  const s = getSettings(db);
  const until = u.vip_until && (u.vip_until as number) > now ? (u.vip_until as number) : null;
  return { enabled: s.vipEnabled, price: s.vipPriceKes * 100, days: VIP_DAYS, until, verified: u.role === 'admin' || u.blue_tick === 1 };
}

/** Pay for (or extend) a month of VIP from the wallet. */
export function buyVip(db: DB, userId: number, ip: string | null, now = Date.now()) {
  const s = getSettings(db);
  if (!s.vipEnabled) throw forbidden('VIP_OFF', 'VIP membership is not available right now.');
  const price = s.vipPriceKes * 100;
  return tx(db, () => {
    const u = getActiveUser(db, userId);
    if (balance(db, userId) < price) throw badRequest('INSUFFICIENT_FUNDS', `You need ${formatKES(price)} in your wallet. Deposit with M-Pesa, then try again.`);
    const from = u.vip_until && (u.vip_until as number) > now ? (u.vip_until as number) : now;
    const until = from + VIP_DAYS * DAY;
    post(db, userId, -price, 'vip_subscription', `vip:${userId}:${now}`, `VIP membership (${VIP_DAYS} days)`, now);
    run(db, 'UPDATE users SET vip_until = ? WHERE id = ?', until, userId);
    audit(db, userId, 'vip_bought', { price, until }, ip, now);
    notify(db, userId, { kind: 'system', title: 'Welcome to VIP 👑', body: `Your gold crown is on until ${new Date(until).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Africa/Nairobi' })}.`, link: '/vip' }, now);
    return { until, balance: balance(db, userId) };
  });
}

function requireCeo(db: DB, adminId: number) {
  const me = requireAdminUser(db, adminId);
  if (adminRoleOf(me) !== 'ceo') throw forbidden('CEO_ONLY', 'Only the CEO can give or remove badges.');
}

/** CEO: give VIP for some days (0 removes it) and/or the blue tick. */
export function setBadges(db: DB, adminId: number, targetId: number, p: { vipDays?: number; verified?: boolean }, ip: string | null, now = Date.now()) {
  requireCeo(db, adminId);
  const t = one(db, 'SELECT id, role, vip_until FROM users WHERE id = ? AND deleted_at IS NULL', targetId);
  if (!t) throw notFound('Player not found');
  if (p.verified === false && t.role === 'admin') throw conflict('STAFF_TICK', 'Staff always have the blue tick.');
  if (p.vipDays !== undefined) {
    const until = p.vipDays > 0 ? Math.max(now, (t.vip_until as number | null) ?? 0) + p.vipDays * DAY : null;
    run(db, 'UPDATE users SET vip_until = ? WHERE id = ?', until, targetId);
    if (until) notify(db, targetId, { kind: 'system', title: 'You are now VIP 👑', body: 'EchoStake gave you the gold VIP crown.', link: '/vip' }, now);
  }
  if (p.verified !== undefined) {
    run(db, 'UPDATE users SET blue_tick = ? WHERE id = ?', p.verified ? 1 : 0, targetId);
    if (p.verified) notify(db, targetId, { kind: 'system', title: 'You are verified ✔', body: 'EchoStake gave your account the blue tick.', link: '/vip' }, now);
  }
  audit(db, adminId, 'badges_set', { targetId, ...p }, ip, now);
  return badgesFor(db, [targetId], now)[targetId] ?? { vip: false, verified: false };
}

/** CEO: everyone with a badge right now. */
export function badgeHolders(db: DB, adminId: number, now = Date.now()) {
  requireCeo(db, adminId);
  return all(
    db,
    `SELECT id, username, phone, role, vip_until, blue_tick FROM users
      WHERE deleted_at IS NULL AND (role = 'admin' OR blue_tick = 1 OR vip_until > ?) ORDER BY username`,
    now,
  ).map((u) => ({
    id: u.id as number, username: (u.username ?? null) as string | null, phone: u.phone as string, staff: u.role === 'admin',
    vipUntil: u.vip_until && (u.vip_until as number) > now ? (u.vip_until as number) : null, verified: u.role === 'admin' || u.blue_tick === 1,
  }));
}

/** CEO: find a player by username (start of it) or phone number, to give a badge. */
export function findForBadges(db: DB, adminId: number, q: string, now = Date.now()) {
  requireCeo(db, adminId);
  const s = q.trim();
  if (s.length < 3) return [];
  const digits = s.replace(/\D/g, '');
  const rows = all(
    db,
    `SELECT id, username, phone, role, vip_until, blue_tick FROM users
      WHERE deleted_at IS NULL AND (username LIKE ? COLLATE NOCASE OR (? != '' AND phone LIKE ?)) ORDER BY username LIMIT 10`,
    `${s.replace(/[%_]/g, '')}%`, digits, `%${digits.slice(-9)}`,
  );
  return rows.map((u) => ({
    id: u.id as number, username: (u.username ?? null) as string | null, phone: u.phone as string, staff: u.role === 'admin',
    vipUntil: u.vip_until && (u.vip_until as number) > now ? (u.vip_until as number) : null, verified: u.role === 'admin' || u.blue_tick === 1,
  }));
}
