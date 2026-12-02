// Tells the payments team when something needs them: payments to assign,
// "I've paid" claims to check, unlinked payouts, late payouts, low balance,
// a line near its daily limit. In the app (and push) always; by SMS when
// switched on. Each kind is sent at most once per throttle window.
import { all, one, run, type DB } from '../db.ts';
import { bus } from '../lib/events.ts';
import { notify } from './notifications.ts';
import { getSettings } from './settings.ts';
import { adminRoleOf } from './users.ts';
import { can } from '../../../../packages/shared/roles.ts';
import { formatKES } from '../../../../packages/shared/money.ts';
import { reviewStaleClaims } from './deposit-claims.ts';
import { remindUnclaimedDeposits } from './sms-deposits.ts';

export type AlertKind = 'to_assign' | 'claim_review' | 'unlinked_sent' | 'late_payouts' | 'low_float' | 'line_limit';
const THROTTLE: Record<AlertKind, number> = {
  to_assign: 10 * 60_000,
  claim_review: 10 * 60_000,
  unlinked_sent: 10 * 60_000,
  late_payouts: 30 * 60_000,
  low_float: 60 * 60_000,
  line_limit: 60 * 60_000,
};

/** Admins who handle payments (CEO, Director, Finance). */
export function paymentsTeam(db: DB) {
  return all(db, "SELECT id, phone, role, admin_role FROM users WHERE role = 'admin' AND deleted_at IS NULL AND suspended_at IS NULL").filter((u) => can(adminRoleOf(u), 'payments'));
}

export function alertAdmins(db: DB, kind: AlertKind, title: string, body: string, link = '/admin/payments', now = Date.now()): boolean {
  const last = one(db, 'SELECT last_at FROM admin_alerts WHERE kind = ?', kind);
  if (last && now - Number(last.last_at) < THROTTLE[kind]) return false;
  run(db, 'INSERT INTO admin_alerts (kind, last_at) VALUES (?, ?) ON CONFLICT(kind) DO UPDATE SET last_at = excluded.last_at', kind, now);
  const team = paymentsTeam(db);
  for (const a of team) notify(db, a.id, { kind: 'system', title, body, link, event: 'admin_alert' }, now);
  if (getSettings(db).adminAlertsSms && team.length) bus.publish('admin:sms', { db, phones: team.map((a) => a.phone as string), text: `EchoStake admin: ${title}. ${body}` });
  return true;
}

/** Withdrawals waiting longer than the late limit, and a balance that can't cover what's waiting. */
export function checkPayoutAlerts(db: DB, now = Date.now()) {
  const s = getSettings(db);
  const late = one(
    db,
    "SELECT COUNT(*) AS n FROM payments WHERE direction = 'withdrawal' AND status = 'pending' AND manual_state IS NOT NULL AND COALESCE(reviewed_at, created_at) < ?",
    now - s.payoutLateMinutes * 60_000,
  )!;
  if (Number(late.n) > 0) alertAdmins(db, 'late_payouts', `${late.n} late withdrawal${Number(late.n) === 1 ? '' : 's'}`, `Waiting more than ${s.payoutLateMinutes} minutes in Payouts to send.`, '/admin/payments', now);
}

/** Called whenever a new business balance arrives from an SMS. */
export function checkFloatAlert(db: DB, line: string, amount: number, now = Date.now()) {
  const s = getSettings(db);
  if (s.lowFloatKes > 0 && amount < s.lowFloatKes * 100) {
    alertAdmins(db, 'low_float', `Low M-PESA balance${line === 'main' ? '' : ` on line ${line}`}`, `${formatKES(amount)} left. Top up so withdrawals can be paid.`, '/admin/payments', now);
  }
}

/** Sends the admin alert SMS and runs the late-payout check every 5 minutes. */
export function followAdminAlerts(db: DB, sms: { send(phone: string, message: string): void }) {
  const onSms = ({ db: from, phones, text }: { db: object; phones: string[]; text: string }) => {
    if (from !== db) return;
    for (const p of phones) {
      try {
        sms.send(p, text.slice(0, 300));
      } catch (e) {
        console.error('[sms] admin alert failed', e instanceof Error ? e.message : e);
      }
    }
  };
  bus.on('admin:sms', onSms);
  const timer = setInterval(() => {
    try {
      checkPayoutAlerts(db);
      reviewStaleClaims(db);
    } catch (e) {
      console.error('[alerts] payout check failed', e);
    }
  }, 5 * 60_000);
  timer.unref?.();
  // Hidden-number deposits nobody has claimed: ask the player within a few minutes.
  const reminders = setInterval(() => {
    try {
      remindUnclaimedDeposits(db);
    } catch (e) {
      console.error('[alerts] deposit reminder failed', e);
    }
  }, 60_000);
  reminders.unref?.();
  return () => {
    bus.off('admin:sms', onSms);
    clearInterval(timer);
    clearInterval(reminders);
  };
}
