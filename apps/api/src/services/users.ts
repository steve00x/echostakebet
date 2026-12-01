import { one, run, type DB, type Row } from '../db.ts';
import { forbidden, unauthorized } from '../lib/errors.ts';
import { balance } from './wallet.ts';
import { localPhone } from '../../../../packages/shared/phone.ts';
import { config } from '../config.ts';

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

export function assertNotExcluded(user: Row, now: number): void {
  if (user.excluded_until && user.excluded_until > now) {
    throw forbidden('SELF_EXCLUDED', `Your account is on a break until ${new Date(user.excluded_until).toISOString()}`);
  }
}

export function profile(db: DB, userId: number) {
  const u = getActiveUser(db, userId);
  return {
    id: u.id,
    phone: localPhone(u.phone),
    role: u.role as 'user' | 'admin',
    twoStep: u.totp_enabled_at != null,
    balance: balance(db, u.id),
    excludedUntil: u.excluded_until,
    dailyDepositLimit: u.daily_deposit_limit,
    createdAt: u.created_at,
  };
}

export function audit(db: DB, userId: number | null, action: string, detail: unknown, ip: string | null, now = Date.now()) {
  run(db, 'INSERT INTO audit_log (user_id, action, detail, ip, created_at) VALUES (?, ?, ?, ?, ?)', userId, action, detail == null ? null : JSON.stringify(detail), ip, now);
}
