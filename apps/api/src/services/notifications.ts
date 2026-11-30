// In-app notifications. Persisted per user and pushed live over the socket
// (room `user:<id>`) via the event bus.
import { all, one, placeholders, run, tx, type DB, type Row } from '../db.ts';
import { bus } from '../lib/events.ts';

export type NotificationKind = 'bet' | 'wallet' | 'match' | 'promo' | 'system';

export interface NewNotification {
  kind: NotificationKind;
  title: string;
  body: string;
  link?: string | null;
  /** Machine-readable reason, used to route push / SMS (e.g. 'bet_won', 'kickoff_soon'). */
  event?: string;
}

const dto = (n: Row) => ({
  id: n.id, kind: n.kind, title: n.title, body: n.body, link: n.link, read: !!n.read_at, createdAt: n.created_at,
});

export function notify(db: DB, userId: number, n: NewNotification, now = Date.now(), broadcastId: number | null = null) {
  const { id } = run(
    db,
    'INSERT INTO notifications (user_id, kind, title, body, link, broadcast_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    userId, n.kind, n.title, n.body, n.link ?? null, broadcastId, now,
  );
  bus.publish('notify', { userId, event: n.event ?? null, notification: { id, kind: n.kind, title: n.title, body: n.body, link: n.link ?? null, read: false, createdAt: now } });
  return id;
}

export function listNotifications(db: DB, userId: number, page: number, limit = 20) {
  const items = all(db, 'SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT ? OFFSET ?', userId, limit, (page - 1) * limit).map(dto);
  return { items, unread: unreadCount(db, userId), total: Number(one(db, 'SELECT COUNT(*) AS n FROM notifications WHERE user_id = ?', userId)!.n) };
}

export const unreadCount = (db: DB, userId: number) =>
  Number(one(db, 'SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL', userId)!.n);

export function markRead(db: DB, userId: number, ids: number[] | null, now = Date.now()): number {
  if (ids && !ids.length) return unreadCount(db, userId);
  if (ids) run(db, `UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL AND id IN (${placeholders(ids.length)})`, now, userId, ...ids);
  else run(db, 'UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL', now, userId);
  return unreadCount(db, userId);
}

/** Notifies every user who follows any of the given teams (deduplicated). */
export function notifyTeamFollowers(db: DB, sportId: number, teams: string[], n: NewNotification, now = Date.now()) {
  const rows = all(
    db,
    `SELECT DISTINCT f.user_id FROM favorites f JOIN teams t ON t.id = f.ref_id
     JOIN users u ON u.id = f.user_id AND u.deleted_at IS NULL AND u.suspended_at IS NULL
     WHERE f.kind = 'team' AND t.sport_id = ? AND t.name IN (${placeholders(teams.length)})`,
    sportId, ...teams,
  );
  for (const r of rows) notify(db, r.user_id, n, now);
}

export type Audience = 'all' | 'depositors' | 'bettors' | 'team_followers';

export function broadcast(
  db: DB, adminId: number, msg: { title: string; body: string; link?: string | null }, audience: Audience, teamId: number | null, now = Date.now(),
) {
  return tx(db, () => {
    const base = 'SELECT id FROM users u WHERE u.deleted_at IS NULL AND u.suspended_at IS NULL AND u.verified = 1';
    const users =
      audience === 'depositors'
        ? all(db, `${base} AND EXISTS (SELECT 1 FROM payments p WHERE p.user_id = u.id AND p.direction = 'deposit' AND p.status = 'completed')`)
        : audience === 'bettors'
          ? all(db, `${base} AND EXISTS (SELECT 1 FROM bets b WHERE b.user_id = u.id)`)
          : audience === 'team_followers'
            ? all(db, `${base} AND EXISTS (SELECT 1 FROM favorites f WHERE f.user_id = u.id AND f.kind = 'team' AND f.ref_id = ?)`, teamId ?? -1)
            : all(db, base);
    const label = audience === 'team_followers' ? `team_followers:${teamId}` : audience;
    const { id } = run(
      db,
      'INSERT INTO broadcasts (title, body, link, audience, sent_count, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      msg.title, msg.body, msg.link ?? null, label, users.length, adminId, now,
    );
    for (const u of users) notify(db, u.id, { kind: 'promo', title: msg.title, body: msg.body, link: msg.link }, now, id);
    return { id, sent: users.length };
  });
}

export function listBroadcasts(db: DB) {
  return all(
    db,
    `SELECT b.*, (SELECT COUNT(*) FROM notifications n WHERE n.broadcast_id = b.id AND n.read_at IS NOT NULL) AS read_count
     FROM broadcasts b ORDER BY b.id DESC LIMIT 50`,
  ).map((b) => ({
    id: b.id, title: b.title, body: b.body, link: b.link, audience: b.audience, sent: b.sent_count, read: b.read_count, createdAt: b.created_at,
  }));
}
