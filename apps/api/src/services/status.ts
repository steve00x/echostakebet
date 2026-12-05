// Status: photo or text posts that disappear after 24 hours, seen only by the
// people you chat with privately (blocking either way hides them). Replies go to
// your private chat. Like chats, statuses are moderated: anyone can report one,
// auto-moderation flags threats and scams, and staff can remove any status.
import { all, one, run, tx, type DB, type Row } from '../db.ts';
import { badRequest, forbidden, notFound, tooMany } from '../lib/errors.ts';
import { avatarOf } from '../../../../packages/shared/avatars.ts';
import { getSettings } from './settings.ts';
import { audit } from './users.ts';
import { alertAdmins } from './admin-alerts.ts';
import { blocked, chatUser, openDm, sendMessage, MEDIA_LIMITS, sniffMedia, videoMime } from './chat.ts';
import { flagReasons, isNewAccount, LINK } from './chat-safety.ts';

export const STATUS_LIFE_MS = 24 * 3600_000;
/** Kept a little longer (hidden) so reports can still be reviewed, then removed. */
const KEEP_FOR_REVIEW_MS = 7 * 24 * 3600_000;
export const STATUS_LIMITS = { perDay: 30, text: 300 };
export const STATUS_BACKGROUNDS = ['emerald', 'gold', 'midnight', 'ruby', 'ocean', 'charcoal'] as const;
export type StatusBg = (typeof STATUS_BACKGROUNDS)[number];

/** The people whose statuses this player may see: their private-chat contacts (no blocks either way). */
function contactIds(db: DB, userId: number): number[] {
  return all(
    db,
    `SELECT DISTINCT o.user_id AS id FROM chat_conversations c
       JOIN chat_members me ON me.conversation_id = c.id AND me.user_id = ?
       JOIN chat_members o ON o.conversation_id = c.id AND o.user_id != ?
       JOIN users u ON u.id = o.user_id AND u.deleted_at IS NULL AND u.suspended_at IS NULL
      WHERE c.kind = 'dm'
        AND NOT EXISTS (SELECT 1 FROM chat_blocks b WHERE (b.user_id = ? AND b.blocked_id = o.user_id) OR (b.user_id = o.user_id AND b.blocked_id = ?))`,
    userId, userId, userId, userId,
  ).map((r) => r.id as number);
}

const live = (s: Row, now: number) => !s.deleted_at && !s.removed_at && (s.expires_at as number) > now;

/** May this player see this status? (its author, a contact of the author, or staff) */
function canSee(db: DB, viewerId: number, s: Row, now: number) {
  if (s.user_id === viewerId) return !s.deleted_at;
  if (!live(s, now)) return false;
  if (contactIds(db, viewerId).includes(s.user_id as number)) return true;
  // Public statuses: anyone on EchoStake chat, unless either has blocked the other.
  return s.audience === 'everyone' && !blocked(db, viewerId, s.user_id as number);
}

export function postStatus(
  db: DB, userId: number,
  input: { kind: 'text' | 'image' | 'video'; body?: string; bg?: string; data?: string; width?: number; height?: number; durationMs?: number; audience?: 'contacts' | 'everyone' },
  now = Date.now(),
) {
  const me = chatUser(db, userId, now);
  const body = (input.body ?? '').replace(/\s+\n/g, '\n').trim().slice(0, STATUS_LIMITS.text);
  if (input.kind === 'text' && !body) throw badRequest('EMPTY', 'Write something for your status');
  const today = Number(one(db, 'SELECT COUNT(*) AS n FROM chat_statuses WHERE user_id = ? AND created_at > ?', userId, now - 24 * 3600_000)!.n);
  if (today >= STATUS_LIMITS.perDay) throw tooMany(`You can post up to ${STATUS_LIMITS.perDay} statuses a day`);
  const fresh = isNewAccount(me.created_at as number, getSettings(db).chatNewAccountMinutes, now);
  if (fresh && input.kind !== 'text') throw forbidden('NEW_ACCOUNT', 'New accounts can post photo and video statuses after their first hour.');
  if (fresh && LINK.test(body)) throw forbidden('NEW_ACCOUNT', 'New accounts can post links after their first hour.');
  const audience = input.audience === 'everyone' ? 'everyone' : 'contacts';
  if (fresh && audience === 'everyone') throw forbidden('NEW_ACCOUNT', 'New accounts can post public statuses after their first hour.');
  let bytes: Buffer | null = null;
  let mime: string | null = null;
  if (input.kind !== 'text') {
    const b64 = (input.data ?? '').replace(/^data:[a-z]+\/[a-z0-9.+-]+(;[a-z0-9=.+-]+)*;base64,/i, '');
    if (!b64 || !/^[A-Za-z0-9+/=\s]+$/.test(b64)) throw badRequest('INVALID_FILE', 'That file could not be read');
    bytes = Buffer.from(b64, 'base64');
    if (input.kind === 'image') {
      const real = sniffMedia(bytes);
      if (!real || real.kind !== 'image') throw badRequest('INVALID_FILE', 'Post a JPG, PNG or WebP photo');
      if (bytes.length > MEDIA_LIMITS.imageBytes) throw badRequest('TOO_BIG', 'That photo is too big');
      mime = real.mime;
    } else {
      mime = videoMime(bytes);
      if (!mime) throw badRequest('INVALID_FILE', 'Post an MP4 or WebM video');
      if (bytes.length > MEDIA_LIMITS.videoBytes) throw badRequest('TOO_BIG', 'That video is too big. Keep it under 30 seconds.');
    }
  }
  const bg = (STATUS_BACKGROUNDS as readonly string[]).includes(input.bg ?? '') ? input.bg! : 'emerald';
  const dim = (n?: number) => (n && n > 0 && n <= 4096 ? Math.round(n) : null);
  const id = tx(db, () => {
    const { id } = run(
      db,
      'INSERT INTO chat_statuses (user_id, kind, body, bg, mime, data, width, height, created_at, expires_at, audience) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      userId, input.kind, body || null, bg, mime, bytes, dim(input.width), dim(input.height), now, now + STATUS_LIFE_MS, audience,
    );
    return id;
  });
  // Auto-moderation: threats, abuse and scams go straight to the moderators.
  const reasons = body ? flagReasons(body) : [];
  if (reasons.length) {
    run(db, "INSERT INTO chat_status_reports (status_id, reporter_id, reason, created_at) VALUES (?, NULL, ?, ?)", id, `Auto: ${reasons.join(', ')}`, now);
    alertAdmins(db, 'chat_report', 'A status was flagged automatically', reasons.join(', '), '/admin/chat', now, 'chat');
  }
  return statusDTO(db, one(db, 'SELECT * FROM chat_statuses WHERE id = ?', id)!, userId, now);
}

function statusDTO(db: DB, s: Row, viewerId: number, now: number) {
  const mine = s.user_id === viewerId;
  return {
    id: s.id as number,
    kind: s.kind as 'text' | 'image' | 'video',
    body: (s.body ?? null) as string | null,
    bg: s.bg as StatusBg,
    audience: (s.audience ?? 'contacts') as 'contacts' | 'everyone',
    width: (s.width ?? null) as number | null,
    height: (s.height ?? null) as number | null,
    createdAt: s.created_at as number,
    expiresAt: s.expires_at as number,
    seen: mine ? true : !!one(db, 'SELECT 1 AS x FROM chat_status_views WHERE status_id = ? AND viewer_id = ?', s.id, viewerId),
    // Only the author sees how many people viewed it.
    views: mine ? Number(one(db, 'SELECT COUNT(*) AS n FROM chat_status_views WHERE status_id = ?', s.id)!.n) : null,
    expired: (s.expires_at as number) <= now,
  };
}

/** Your statuses, and your contacts' (unseen first, then the newest). */
export function statusFeed(db: DB, userId: number, now = Date.now()) {
  chatUser(db, userId, now);
  const mine = all(db, 'SELECT * FROM chat_statuses WHERE user_id = ? AND deleted_at IS NULL AND removed_at IS NULL AND expires_at > ? ORDER BY created_at', userId, now)
    .map((s) => statusDTO(db, s, userId, now));
  const ids = contactIds(db, userId);
  const people = ids.length
    ? all(
      db,
      `SELECT * FROM chat_statuses WHERE user_id IN (${ids.map(() => '?').join(',')}) AND deleted_at IS NULL AND removed_at IS NULL AND expires_at > ? ORDER BY created_at`,
      ...ids, now,
    )
    : [];
  const contacts = groupByPerson(db, people, userId, now);
  // Public statuses from people who aren't contacts (not blocked either way), the newest 40 people.
  const publicRows = all(
    db,
    `SELECT s.* FROM chat_statuses s JOIN users u ON u.id = s.user_id AND u.deleted_at IS NULL AND u.suspended_at IS NULL
      WHERE s.audience = 'everyone' AND s.user_id != ? AND s.deleted_at IS NULL AND s.removed_at IS NULL AND s.expires_at > ?
        AND NOT EXISTS (SELECT 1 FROM chat_blocks b WHERE (b.user_id = ? AND b.blocked_id = s.user_id) OR (b.user_id = s.user_id AND b.blocked_id = ?))
      ORDER BY s.created_at`,
    userId, now, userId, userId,
  ).filter((s) => !ids.includes(s.user_id as number));
  const everyone = groupByPerson(db, publicRows, userId, now).slice(0, 40);
  return { mine, contacts, everyone };
}

function groupByPerson(db: DB, rows: Row[], userId: number, now: number) {
  const byUser = new Map<number, Row[]>();
  for (const s of rows) byUser.set(s.user_id as number, [...(byUser.get(s.user_id as number) ?? []), s]);
  const groups = [...byUser.entries()].map(([uid, list]) => {
    const u = one(db, 'SELECT id, username, avatar FROM users WHERE id = ?', uid)!;
    const statuses = list.map((s) => statusDTO(db, s, userId, now));
    return {
      user: { id: uid, username: (u.username ?? 'Player') as string, avatar: avatarOf(u.id, u.avatar) },
      statuses,
      allSeen: statuses.every((s) => s.seen),
      latestAt: statuses[statuses.length - 1]!.createdAt,
    };
  });
  groups.sort((a, b) => Number(a.allSeen) - Number(b.allSeen) || b.latestAt - a.latestAt);
  return groups;
}

/** The photo of a status (to its author, a contact who may see it, or staff). */
export function statusImage(db: DB, viewerId: number, statusId: number, staff = false, now = Date.now()) {
  const s = one(db, 'SELECT * FROM chat_statuses WHERE id = ?', statusId);
  if (!s || s.kind === 'text' || !s.data || (!staff && !canSee(db, viewerId, s, now))) throw notFound('Not found');
  return { mime: s.mime as string, data: s.data as Uint8Array };
}

export function viewStatus(db: DB, viewerId: number, statusId: number, now = Date.now()) {
  const s = one(db, 'SELECT * FROM chat_statuses WHERE id = ?', statusId);
  if (!s || !canSee(db, viewerId, s, now)) throw notFound('Status not found');
  if (s.user_id !== viewerId) run(db, 'INSERT OR IGNORE INTO chat_status_views (status_id, viewer_id, viewed_at) VALUES (?, ?, ?)', statusId, viewerId, now);
}

/** Who viewed your status (only for its author). */
export function statusViewers(db: DB, userId: number, statusId: number) {
  const s = one(db, 'SELECT * FROM chat_statuses WHERE id = ? AND user_id = ?', statusId, userId);
  if (!s) throw notFound('Status not found');
  return all(db, 'SELECT v.viewed_at, u.id, u.username, u.avatar FROM chat_status_views v JOIN users u ON u.id = v.viewer_id WHERE v.status_id = ? ORDER BY v.viewed_at DESC', statusId)
    .map((v) => ({ id: v.id as number, username: (v.username ?? 'Player') as string, avatar: avatarOf(v.id, v.avatar), viewedAt: v.viewed_at as number }));
}

/** Reply to a status: a message in your private chat with its author. */
export function replyToStatus(db: DB, userId: number, statusId: number, text: string, now = Date.now()) {
  const s = one(db, 'SELECT * FROM chat_statuses WHERE id = ?', statusId);
  if (!s || s.user_id === userId || !canSee(db, userId, s, now)) throw notFound('Status not found');
  const key = [userId, s.user_id as number].sort((a, b) => a - b).join(':');
  const existing = one(db, 'SELECT id FROM chat_conversations WHERE dm_key = ?', key);
  // Replying to a public status from someone new opens a private chat with them.
  const author = one(db, 'SELECT username FROM users WHERE id = ?', s.user_id);
  const conv = existing ?? { id: openDm(db, userId, { username: String(author?.username ?? '') }, now) };
  const about = s.kind === 'image' ? '📷 Photo' : s.kind === 'video' ? '🎬 Video' : `"${String(s.body ?? '').slice(0, 60)}"`;
  return { conversationId: conv.id as number, message: sendMessage(db, userId, conv.id as number, `↪️ Status ${about}\n${text}`, now) };
}

export function deleteStatus(db: DB, userId: number, statusId: number, now = Date.now()) {
  const changed = run(db, 'UPDATE chat_statuses SET deleted_at = ? WHERE id = ? AND user_id = ? AND deleted_at IS NULL', now, statusId, userId);
  if (!Number(changed.changes)) throw notFound('Status not found');
}

export function reportStatus(db: DB, userId: number, statusId: number, reason: string, ip: string | null, now = Date.now()) {
  const s = one(db, 'SELECT * FROM chat_statuses WHERE id = ?', statusId);
  if (!s || s.user_id === userId || !canSee(db, userId, s, now)) throw notFound('Status not found');
  const text = reason.trim();
  if (text.length < 3) throw badRequest('REASON', 'Say briefly what is wrong');
  run(db, 'INSERT INTO chat_status_reports (status_id, reporter_id, reason, created_at) VALUES (?, ?, ?, ?)', statusId, userId, text.slice(0, 300), now);
  audit(db, userId, 'status_reported', { statusId }, ip, now);
  alertAdmins(db, 'chat_report', 'A status was reported', text.slice(0, 120), '/admin/chat', now, 'chat');
}

// ---------- staff ----------

export function staffStatusReports(db: DB, open = true) {
  return all(
    db,
    `SELECT r.id, r.status_id, r.reason, r.created_at, r.status AS rstatus, s.kind, s.body, s.user_id, s.created_at AS posted_at, s.removed_at, u.username
       FROM chat_status_reports r JOIN chat_statuses s ON s.id = r.status_id JOIN users u ON u.id = s.user_id
      WHERE r.status = ? ORDER BY r.id DESC LIMIT 100`,
    open ? 'open' : 'closed',
  ).map((r) => ({
    id: r.id as number, statusId: r.status_id as number, reason: r.reason as string, reportedAt: r.created_at as number,
    kind: r.kind as string, body: (r.body ?? null) as string | null, author: { id: r.user_id as number, username: r.username as string | null },
    postedAt: r.posted_at as number, removed: !!r.removed_at,
  }));
}

/** Staff remove a status (it disappears for everyone) and close its reports. */
export function staffRemoveStatus(db: DB, adminId: number, statusId: number, ip: string | null, now = Date.now()) {
  const changed = run(db, 'UPDATE chat_statuses SET removed_at = ?, removed_by = ? WHERE id = ? AND removed_at IS NULL', now, adminId, statusId);
  if (!Number(changed.changes)) throw notFound('Status not found');
  run(db, "UPDATE chat_status_reports SET status = 'closed' WHERE status_id = ?", statusId);
  audit(db, adminId, 'status_removed', { statusId }, ip, now);
}

export function staffDismissStatusReport(db: DB, adminId: number, reportId: number, ip: string | null, now = Date.now()) {
  run(db, "UPDATE chat_status_reports SET status = 'closed' WHERE id = ?", reportId);
  audit(db, adminId, 'status_report_dismissed', { reportId }, ip, now);
}

/** Old statuses: photos are deleted a week after they expire (reports are kept). */
export function pruneStatuses(db: DB, now = Date.now()) {
  run(db, 'DELETE FROM chat_status_views WHERE status_id IN (SELECT id FROM chat_statuses WHERE expires_at < ?)', now - KEEP_FOR_REVIEW_MS);
  run(db, "DELETE FROM chat_statuses WHERE expires_at < ? AND id NOT IN (SELECT status_id FROM chat_status_reports WHERE status = 'open')", now - KEEP_FOR_REVIEW_MS);
}
