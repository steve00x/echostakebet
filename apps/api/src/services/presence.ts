// Who is online: a player is "online" while at least one of their app tabs is
// connected AND in the foreground. When the last one goes away we store the time,
// so others see "Active 5 min ago".
//
// Privacy:
//  - You only see the status of people you know: members of a chat you're in, or
//    someone you played pool with in the last 30 days. Never strangers.
//  - Either side can turn it off (Chat → privacy). Like read receipts it works both
//    ways: turn it off and you no longer see anyone else's either.
//  - Blocking (either way) hides it too.
import { all, one, run, type DB } from '../db.ts';

const OPPONENT_WINDOW_MS = 30 * 24 * 3600_000;
const LAST_SEEN_WINDOW_MS = 30 * 24 * 3600_000;

/** userId → (socket id → in the foreground). In memory: everyone reconnects after a restart. */
const live = new Map<number, Map<string, boolean>>();

export const isOnline = (userId: number) => {
  const s = live.get(userId);
  if (!s) return false;
  for (const active of s.values()) if (active) return true;
  return false;
};

function changed(db: DB, userId: number, wasOnline: boolean, now: number) {
  if (wasOnline && !isOnline(userId)) run(db, 'UPDATE users SET last_seen_at = ? WHERE id = ?', now, userId);
}

/** A signed-in tab connected (it starts in the foreground). */
export function presenceJoin(userId: number, socketId: string) {
  let s = live.get(userId);
  if (!s) live.set(userId, (s = new Map()));
  s.set(socketId, true);
}

/** The tab went to the background (or came back). */
export function presenceActive(db: DB, userId: number, socketId: string, active: boolean, now = Date.now()) {
  const s = live.get(userId);
  if (!s || !s.has(socketId)) return;
  const was = isOnline(userId);
  s.set(socketId, active);
  changed(db, userId, was, now);
}

/** The tab closed or lost its connection. */
export function presenceLeave(db: DB, userId: number, socketId: string, now = Date.now()) {
  const s = live.get(userId);
  if (!s) return;
  const was = isOnline(userId);
  s.delete(socketId);
  if (!s.size) live.delete(userId);
  changed(db, userId, was, now);
}

/** How many players have the app open in the foreground right now. */
export function onlineCount() {
  let n = 0;
  for (const id of live.keys()) if (isOnline(id)) n++;
  return n;
}

/** For tests. */
export function resetPresence() {
  live.clear();
}

export interface Presence { online: boolean; lastSeen: number | null }

const showsOnline = (db: DB, userId: number) => (one(db, 'SELECT chat_show_online AS s FROM users WHERE id = ?', userId)?.s ?? 1) === 1;

/**
 * Status of these players as `viewer` may see it. Players the viewer may not see
 * (strangers, privacy off, blocked) are simply left out.
 */
export function presenceFor(db: DB, viewer: number, ids: number[], now = Date.now()): Record<number, Presence> {
  const out: Record<number, Presence> = {};
  const want = [...new Set(ids.filter((id) => Number.isInteger(id) && id > 0 && id !== viewer))].slice(0, 100);
  if (!want.length || !showsOnline(db, viewer)) return out;
  const q = want.map(() => '?').join(',');
  const known = new Set<number>([
    ...all(
      db,
      `SELECT DISTINCT o.user_id AS id FROM chat_members me JOIN chat_members o ON o.conversation_id = me.conversation_id
        WHERE me.user_id = ? AND o.user_id IN (${q})`,
      viewer, ...want,
    ).map((r) => r.id as number),
    ...all(
      db,
      `SELECT CASE WHEN p1 = ? THEN p2 ELSE p1 END AS id FROM pool_matches
        WHERE (p1 = ? OR p2 = ?) AND created_at > ? AND (p1 IN (${q}) OR p2 IN (${q}))`,
      viewer, viewer, viewer, now - OPPONENT_WINDOW_MS, ...want, ...want,
    ).map((r) => r.id as number),
  ].filter((id) => !!id));
  if (!known.size) return out;
  const rows = all(
    db,
    `SELECT u.id, u.last_seen_at, u.chat_show_online FROM users u
      WHERE u.id IN (${[...known].map(() => '?').join(',')}) AND u.deleted_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM chat_blocks b WHERE (b.user_id = ? AND b.blocked_id = u.id) OR (b.user_id = u.id AND b.blocked_id = ?))`,
    ...known, viewer, viewer,
  );
  for (const r of rows) {
    if ((r.chat_show_online ?? 1) !== 1) continue;
    const id = r.id as number;
    const seen = (r.last_seen_at ?? null) as number | null;
    out[id] = { online: isOnline(id), lastSeen: seen && now - seen < LAST_SEEN_WINDOW_MS ? seen : null };
  }
  return out;
}
