// Tells the payments team when something needs them: payments to assign,
// "I've paid" claims to check, unlinked payouts, late payouts, low balance,
// a line near its daily limit. In the app (and push) always; by SMS when
// switched on. Each kind is sent at most once per throttle window.
import { all, one, run, type DB } from '../db.ts';
import { bus } from '../lib/events.ts';
import { notify } from './notifications.ts';
import { getSettings } from './settings.ts';
import { adminRoleOf } from './users.ts';
import { can, type Permission } from '../../../../packages/shared/roles.ts';
import { formatKES } from '../../../../packages/shared/money.ts';
import { reviewStaleClaims } from './deposit-claims.ts';
import { forwarderLastHeard, remindUnclaimedDeposits } from './sms-deposits.ts';

export type AlertKind = 'to_assign' | 'claim_review' | 'unlinked_sent' | 'late_payouts' | 'low_float' | 'line_limit' | 'forwarder_quiet' | 'odds_credits' | 'chat_report' | 'local_results' | 'ev_bot' | 'local_feed';
const THROTTLE: Record<AlertKind, number> = {
  local_results: 3 * 3600_000,
  ev_bot: 60_000,
  local_feed: 3 * 3600_000,
  to_assign: 10 * 60_000,
  claim_review: 10 * 60_000,
  unlinked_sent: 10 * 60_000,
  late_payouts: 30 * 60_000,
  low_float: 60 * 60_000,
  line_limit: 60 * 60_000,
  forwarder_quiet: 60 * 60_000,
  odds_credits: 12 * 60 * 60_000,
  chat_report: 5 * 60_000,
};

/** Admins with a permission (payments: CEO, Director, Finance; trading: CEO, Director, Trader). */
export function teamWith(db: DB, need: Permission) {
  return all(db, "SELECT id, phone, role, admin_role FROM users WHERE role = 'admin' AND deleted_at IS NULL AND suspended_at IS NULL").filter((u) => can(adminRoleOf(u), need));
}
export const paymentsTeam = (db: DB) => teamWith(db, 'payments');

export function alertAdmins(db: DB, kind: AlertKind, title: string, body: string, link = '/admin/payments', now = Date.now(), need: Permission = 'payments'): boolean {
  const last = one(db, 'SELECT last_at FROM admin_alerts WHERE kind = ?', kind);
  if (last && now - Number(last.last_at) < THROTTLE[kind]) return false;
  run(db, 'INSERT INTO admin_alerts (kind, last_at) VALUES (?, ?) ON CONFLICT(kind) DO UPDATE SET last_at = excluded.last_at', kind, now);
  const team = teamWith(db, need);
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

// ---- Things quietly broken: shown as banners in Admin and sent as alerts ----
export interface HealthItem { kind: 'forwarder' | 'odds_credits'; level: 'warn' | 'bad'; title: string; text: string; link: string; need: Permission }

const EAT = 3 * 3600_000;
const hourEAT = (now: number) => new Date(now + EAT).getUTCHours();
const agoText = (ms: number) => (ms < 3600_000 ? `${Math.max(1, Math.round(ms / 60_000))} min` : `${Math.round(ms / 360_000) / 10} h`);

/**
 * Is the forwarder phone still sending us M-PESA messages? Two signs it isn't:
 * players say they paid (claims) after the last message we heard, or nothing at
 * all for a long time during the day. Silent until the phone has sent once.
 */
export function forwarderHealth(db: DB, now = Date.now()): HealthItem | null {
  const s = getSettings(db);
  if (!s.smsDepositsEnabled) return null;
  const last = forwarderLastHeard(db);
  if (!last) return null;
  const since = now - last;
  const claims = Number(one(db, "SELECT COUNT(*) AS n FROM deposit_claims WHERE status IN ('waiting', 'review') AND created_at > ? AND created_at < ?", last, now - 10 * 60_000)!.n);
  if (claims > 0) {
    return {
      kind: 'forwarder', level: 'bad', need: 'payments', link: '/admin/payments',
      title: 'Deposits may not be arriving',
      text: `${claims} player${claims === 1 ? ' says they' : 's say they'} paid, but the forwarder phone has sent nothing for ${agoText(since)}. Check the phone: on, mobile data, forwarder app running.`,
    };
  }
  const h = hourEAT(now);
  const daytime = s.payoutHoursStart <= s.payoutHoursEnd ? h >= s.payoutHoursStart && h < s.payoutHoursEnd : h >= s.payoutHoursStart || h < s.payoutHoursEnd;
  if (s.forwarderQuietHours > 0 && daytime && since > s.forwarderQuietHours * 3600_000) {
    return {
      kind: 'forwarder', level: 'warn', need: 'payments', link: '/admin/payments',
      title: 'Forwarder phone is quiet',
      text: `No M-PESA message from the forwarder phone for ${agoText(since)}. If players have paid, check the phone: on, mobile data, forwarder app running.`,
    };
  }
  return null;
}

export function checkForwarderAlert(db: DB, now = Date.now()) {
  const f = forwarderHealth(db, now);
  if (f) alertAdmins(db, 'forwarder_quiet', f.title, f.text, f.link, now, f.need);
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
      checkForwarderAlert(db);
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
