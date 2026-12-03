import { one, run, type DB, type Row } from '../db.ts';
import { forbidden, unauthorized } from '../lib/errors.ts';
import { balance } from './wallet.ts';
import { countryOfPhone, localPhone, moneyAllowed } from '../../../../packages/shared/phone.ts';
import { config } from '../config.ts';
import { avatarOf } from '../../../../packages/shared/avatars.ts';
import { nextUsernameChange } from './usernames.ts';
import { ADMIN_ROLES, can, ROLE_NAMES, ROLE_PERMISSIONS, type AdminRole, type Permission } from '../../../../packages/shared/roles.ts';

export function getActiveUser(db: DB, userId: number): Row {
  const u = one(db, 'SELECT * FROM users WHERE id = ? AND deleted_at IS NULL', userId);
  if (!u) throw unauthorized('UNAUTHENTICATED', 'Please log in');
  if (u.suspended_at) throw forbidden('ACCOUNT_SUSPENDED', 'Your account is suspended. Please contact support.');
  return u;
}

export function requireAdminUser(db: DB, userId: number): Row {
  const u = getActiveUser(db, userId);
  if (u.role !== 'admin') throw forbidden('FORBIDDEN', 'Admin access required');
  if (config.admin2faRequired && !u.totp_enabled_at) throw forbidden('ADMIN_2FA_REQUIRED', 'Turn on two-step login to use the admin area.');
  return u;
}

/** The admin's role (admins from before roles existed count as CEO). */
export const adminRoleOf = (u: Row): AdminRole => (ADMIN_ROLES as readonly string[]).includes(u.admin_role) ? (u.admin_role as AdminRole) : 'ceo';

/** Admin who also holds a permission; throws 403 with a plain message otherwise. */
export function requirePermission(db: DB, userId: number, p: Permission): Row {
  const u = requireAdminUser(db, userId);
  if (!can(adminRoleOf(u), p)) throw forbidden('NO_PERMISSION', `Your role (${ROLE_NAMES[adminRoleOf(u)]}) can't do this. Ask the CEO or a Director.`);
  return u;
}

export const OUTSIDE_KENYA_MESSAGE = "Betting and payments are only available in Kenya right now. You can still use live scores, stats and chat.";

/** Betting, games and payments are for accounts in a licensed country (Kenya). */
export function assertMoneyRegion(user: Row): void {
  if (!moneyAllowed(String(user.phone))) throw forbidden('NOT_IN_YOUR_COUNTRY', OUTSIDE_KENYA_MESSAGE);
}

/** Before any stake: the account's country, then any self-exclusion break. */
export function assertNotExcluded(user: Row, now: number): void {
  assertMoneyRegion(user);
  if (user.excluded_until && user.excluded_until > now) {
    throw forbidden('SELF_EXCLUDED', `Your account is on a break until ${new Date(user.excluded_until).toISOString()}`);
  }
}

export function profile(db: DB, userId: number) {
  const u = getActiveUser(db, userId);
  return {
    id: u.id,
    phone: localPhone(u.phone),
    country: countryOfPhone(u.phone),
    /** Betting, games and payments: Kenyan accounts only. */
    canBet: moneyAllowed(u.phone),
    role: u.role as 'user' | 'admin',
    adminRole: u.role === 'admin' ? adminRoleOf(u) : null,
    permissions: u.role === 'admin' ? ROLE_PERMISSIONS[adminRoleOf(u)] : [],
    twoStep: u.totp_enabled_at != null,
    username: (u.username ?? null) as string | null,
    usernameChangeAt: nextUsernameChange(u),
    avatar: avatarOf(u.id, u.avatar),
    photoAt: (one(db, 'SELECT updated_at FROM user_photos WHERE user_id = ?', u.id)?.updated_at ?? null) as number | null,
    balance: balance(db, u.id),
    excludedUntil: u.excluded_until,
    dailyDepositLimit: u.daily_deposit_limit,
    createdAt: u.created_at,
  };
}

export function audit(db: DB, userId: number | null, action: string, detail: unknown, ip: string | null, now = Date.now()) {
  run(db, 'INSERT INTO audit_log (user_id, action, detail, ip, created_at) VALUES (?, ?, ?, ?, ?)', userId, action, detail == null ? null : JSON.stringify(detail), ip, now);
}
