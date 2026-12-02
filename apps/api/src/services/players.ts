// What staff see about one player: notes, tags, accounts that share an IP
// address, and one timeline of everything that happened on the account.
import { all, one, run, type DB } from '../db.ts';
import { badRequest, notFound } from '../lib/errors.ts';
import { audit } from './users.ts';
import { localPhone } from '../../../../packages/shared/phone.ts';

const MAX_TAGS = 12;

export const tagsOf = (raw: string | null | undefined): string[] => {
  try {
    const t = JSON.parse(raw ?? '[]');
    return Array.isArray(t) ? t.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
};

/** Tags are short labels like "vip", "watch", "bonus-abuse". */
export function setTags(db: DB, adminId: number, userId: number, tags: string[], ip: string | null) {
  const clean = [...new Set(tags.map((t) => t.trim().toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '')).filter((t) => t.length >= 2 && t.length <= 24))];
  if (clean.length > MAX_TAGS) throw badRequest('TOO_MANY_TAGS', `Up to ${MAX_TAGS} tags`);
  const u = one(db, 'SELECT tags FROM users WHERE id = ?', userId);
  if (!u) throw notFound('Player not found');
  run(db, 'UPDATE users SET tags = ? WHERE id = ?', JSON.stringify(clean), userId);
  audit(db, adminId, 'player_tags', { userId, from: tagsOf(u.tags), to: clean }, ip);
  return clean;
}

/** All tags in use, most used first (for suggestions and campaign targeting). */
export function allTags(db: DB) {
  const counts = new Map<string, number>();
  for (const r of all(db, "SELECT tags FROM users WHERE tags IS NOT NULL AND tags != '[]'")) for (const t of tagsOf(r.tags)) counts.set(t, (counts.get(t) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([tag, count]) => ({ tag, count }));
}

export function addNote(db: DB, adminId: number, userId: number, body: string, now = Date.now()) {
  if (!one(db, 'SELECT id FROM users WHERE id = ?', userId)) throw notFound('Player not found');
  const { id } = run(db, 'INSERT INTO player_notes (user_id, admin_id, body, created_at) VALUES (?, ?, ?, ?)', userId, adminId, body, now);
  return { id };
}

export function listNotes(db: DB, userId: number) {
  return all(db, 'SELECT n.*, u.phone AS admin_phone FROM player_notes n JOIN users u ON u.id = n.admin_id WHERE n.user_id = ? ORDER BY n.id DESC LIMIT 100', userId).map((n) => ({
    id: n.id as number, body: n.body as string, admin: localPhone(n.admin_phone), createdAt: n.created_at as number,
  }));
}

/** Other accounts seen on the same IP address in the last 90 days (possible duplicates). */
export function linkedAccounts(db: DB, userId: number, now = Date.now()) {
  const since = now - 90 * 86_400_000;
  return all(
    db,
    `SELECT a.user_id, u.phone, u.suspended_at, COUNT(DISTINCT a.ip) AS ips, MAX(a.created_at) AS last_seen
       FROM audit_log a JOIN users u ON u.id = a.user_id
      WHERE a.ip IS NOT NULL AND a.user_id IS NOT NULL AND a.user_id != ? AND a.created_at >= ?
        AND a.ip IN (SELECT DISTINCT ip FROM audit_log WHERE user_id = ? AND ip IS NOT NULL AND created_at >= ?)
      GROUP BY a.user_id ORDER BY ips DESC, last_seen DESC LIMIT 20`,
    userId, since, userId, since,
  ).map((r) => ({ userId: r.user_id as number, phone: localPhone(r.phone), suspended: !!r.suspended_at, sharedIps: Number(r.ips), lastSeen: r.last_seen as number }));
}

export interface TimelineItem {
  at: number;
  kind: 'money' | 'payment' | 'login' | 'note' | 'support' | 'staff';
  text: string;
  amount?: number;
}

/** Logged under the player's id, with adminId in the detail. */
const ON_PLAYER: Record<string, string> = {
  balance_adjusted: 'Balance adjusted by staff',
  suspended_by_admin: 'Suspended by staff',
  unsuspended_by_admin: 'Suspension lifted by staff',
  free_bet_granted: 'Free bet given by staff',
};
/** Logged under the admin's id, with userId in the detail. */
const STAFF_ACTIONS: Record<string, string> = {
  player_tags: 'Tags changed',
  withdrawal_approved: 'Withdrawal approved',
  withdrawal_rejected: 'Withdrawal rejected',
  withdrawal_refunded_by_admin: 'Stuck withdrawal refunded',
  withdrawal_marked_paid: 'Stuck withdrawal marked paid',
};

/** Everything on the account, newest first. */
export function timeline(db: DB, userId: number, limit = 120): TimelineItem[] {
  const items: TimelineItem[] = [];
  for (const l of all(db, 'SELECT amount, kind, description, created_at FROM ledger WHERE user_id = ? ORDER BY id DESC LIMIT ?', userId, limit)) {
    items.push({ at: l.created_at, kind: 'money', text: l.description, amount: l.amount });
  }
  for (const p of all(db, "SELECT * FROM payments WHERE user_id = ? AND status != 'completed' ORDER BY id DESC LIMIT 40", userId)) {
    items.push({ at: p.created_at, kind: 'payment', text: `${p.direction === 'deposit' ? 'Deposit' : 'Withdrawal'} of KES ${(p.amount / 100).toLocaleString()} ${p.status}${p.failure_reason ? `: ${p.failure_reason}` : ''}` });
  }
  for (const a of all(db, "SELECT action, ip, detail, created_at FROM audit_log WHERE user_id = ? AND action IN ('session_started', 'login_failed', 'self_exclusion', 'limits_changed') ORDER BY id DESC LIMIT 40", userId)) {
    const what = a.action === 'session_started' ? 'Logged in' : a.action === 'login_failed' ? 'Wrong password' : a.action === 'self_exclusion' ? 'Took a break (self-exclusion)' : 'Changed deposit limits';
    items.push({ at: a.created_at, kind: 'login', text: `${what}${a.ip ? ` from ${a.ip}` : ''}` });
  }
  // Staff actions about this player (logged under the admin's id, with userId in the detail).
  for (const a of all(db, `SELECT a.action, a.created_at, u.phone FROM audit_log a LEFT JOIN users u ON u.id = a.user_id WHERE a.action IN (${Object.keys(STAFF_ACTIONS).map(() => '?').join(',')}) AND json_extract(a.detail, '$.userId') = ? ORDER BY a.id DESC LIMIT 40`, ...Object.keys(STAFF_ACTIONS), userId)) {
    items.push({ at: a.created_at, kind: 'staff', text: `${STAFF_ACTIONS[a.action]}${a.phone ? ` (${localPhone(a.phone)})` : ''}` });
  }
  for (const a of all(db, `SELECT a.action, a.created_at, u.phone FROM audit_log a LEFT JOIN users u ON u.id = json_extract(a.detail, '$.adminId') WHERE a.user_id = ? AND a.action IN (${Object.keys(ON_PLAYER).map(() => '?').join(',')}) ORDER BY a.id DESC LIMIT 40`, userId, ...Object.keys(ON_PLAYER))) {
    items.push({ at: a.created_at, kind: 'staff', text: `${ON_PLAYER[a.action]}${a.phone ? ` (${localPhone(a.phone)})` : ''}` });
  }
  for (const n of listNotes(db, userId)) items.push({ at: n.createdAt, kind: 'note', text: `Note by ${n.admin}: ${n.body}` });
  for (const t of all(db, 'SELECT id, subject, created_at FROM support_tickets WHERE user_id = ? ORDER BY id DESC LIMIT 20', userId)) {
    items.push({ at: t.created_at, kind: 'support', text: `Wrote to support: ${t.subject} (#${t.id})` });
  }
  return items.sort((a, b) => b.at - a.at).slice(0, limit);
}
