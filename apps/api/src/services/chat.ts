// Player chat: private one-to-one chats and groups.
//
// Safety first:
//  - Players chat by username only, so phone numbers stay private.
//  - Anyone can block someone (no more private messages from them) and report
//    a message. Group owners and group admins can remove members and delete messages.
//  - Chats are moderated: before their first chat players accept that our
//    moderators (CEO and Directors) can read groups and private chats to stop
//    bullying, threats and scams. Players are not told of each check; staff
//    reads go to the internal audit log only, so the access stays accountable.
//  - Staff can ban a player from chat for a while; the reason is shown to them.
import { randomBytes } from 'node:crypto';
import { all, one, run, tx, type DB, type Row } from '../db.ts';
import { badRequest, conflict, forbidden, notFound, tooMany } from '../lib/errors.ts';
import { bus } from '../lib/events.ts';
import { avatarOf } from '../../../../packages/shared/avatars.ts';
import { maskPhone, normalizePhone } from '../../../../packages/shared/phone.ts';
import { getSettings } from './settings.ts';
import { audit, getActiveUser } from './users.ts';
import { notify } from './notifications.ts';
import { alertAdmins } from './admin-alerts.ts';
import { flagReasons, isNewAccount, LINK } from './chat-safety.ts';
import { getPrefs, sendPush } from './push.ts';
import { DEFAULT_WALLPAPER, wallpaperByKey } from '../../../../packages/shared/wallpapers.ts';
import { isOnline } from './presence.ts';

export const CHAT_LIMITS = { body: 1000, groupName: 40, groupMembers: 100, groupsOwned: 10, perMinute: 20, page: 50 };
const DAY = 24 * 3600_000;

// ---------- who may chat ----------

export function chatUser(db: DB, userId: number, now = Date.now()): Row {
  if (!getSettings(db).chatEnabled) throw forbidden('CHAT_PAUSED', 'Chat is paused right now. Please check back soon.');
  const u = getActiveUser(db, userId);
  if (!u.username) throw forbidden('USERNAME_REQUIRED', 'Choose a username first: other players see it instead of your number.');
  if (!u.chat_accepted_at) throw forbidden('CHAT_TERMS', 'Read and accept how chat works first.');
  if (u.chat_banned_until && u.chat_banned_until > now) {
    const until = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Nairobi' }).format(u.chat_banned_until);
    throw forbidden('CHAT_BANNED', `You can't chat until ${until}${u.chat_ban_reason ? `: ${u.chat_ban_reason}` : ''}.`);
  }
  return u;
}

/** Chat status for the app: can this player chat, and if not, why. */
export function chatStatus(db: DB, userId: number, now = Date.now()) {
  const u = getActiveUser(db, userId);
  return {
    enabled: getSettings(db).chatEnabled,
    hasUsername: !!u.username,
    accepted: !!u.chat_accepted_at,
    bannedUntil: u.chat_banned_until && u.chat_banned_until > now ? (u.chat_banned_until as number) : null,
    banReason: u.chat_banned_until && u.chat_banned_until > now ? ((u.chat_ban_reason ?? null) as string | null) : null,
    findByPhone: (u.chat_findable_by_phone ?? 1) === 1,
    readReceipts: (u.chat_read_receipts ?? 1) === 1,
    showOnline: (u.chat_show_online ?? 1) === 1,
    vip: !!u.vip_until && (u.vip_until as number) > now,
    // A VIP wallpaper only while VIP lasts; otherwise back to the default.
    wallpaper: (() => {
      const w = wallpaperByKey(u.chat_wallpaper as string | null);
      return w && (!w.vip || (!!u.vip_until && (u.vip_until as number) > now)) ? w.key : DEFAULT_WALLPAPER;
    })(),
  };
}

/** Your chat wallpaper (the gold ones are for VIP members). */
export function setWallpaper(db: DB, userId: number, key: string, now = Date.now()) {
  const u = getActiveUser(db, userId);
  const w = wallpaperByKey(key);
  if (!w) throw badRequest('UNKNOWN_WALLPAPER', 'Choose one of the wallpapers');
  if (w.vip && !(u.vip_until && (u.vip_until as number) > now)) throw forbidden('VIP_ONLY', 'This wallpaper is for VIP members');
  run(db, 'UPDATE users SET chat_wallpaper = ? WHERE id = ?', w.key, userId);
}

/** Chat privacy: being found by your full phone number, and read receipts (off: you neither send nor see them). */
export function setChatPrivacy(db: DB, userId: number, p: { findByPhone?: boolean; readReceipts?: boolean; showOnline?: boolean }, ip: string | null, now = Date.now()) {
  getActiveUser(db, userId);
  if (p.showOnline !== undefined) run(db, 'UPDATE users SET chat_show_online = ? WHERE id = ?', p.showOnline ? 1 : 0, userId);
  if (p.findByPhone !== undefined) run(db, 'UPDATE users SET chat_findable_by_phone = ? WHERE id = ?', p.findByPhone ? 1 : 0, userId);
  if (p.readReceipts !== undefined) run(db, 'UPDATE users SET chat_read_receipts = ? WHERE id = ?', p.readReceipts ? 1 : 0, userId);
  audit(db, userId, 'chat_privacy', p, ip, now);
}
export const setFindByPhone = (db: DB, userId: number, on: boolean, ip: string | null, now = Date.now()) => setChatPrivacy(db, userId, { findByPhone: on }, ip, now);
const receiptsOn = (db: DB, userId: number) => (one(db, 'SELECT chat_read_receipts AS r FROM users WHERE id = ?', userId)?.r ?? 1) === 1;

export function acceptChatTerms(db: DB, userId: number, ip: string | null, now = Date.now()) {
  getActiveUser(db, userId);
  run(db, 'UPDATE users SET chat_accepted_at = COALESCE(chat_accepted_at, ?) WHERE id = ?', now, userId);
  audit(db, userId, 'chat_terms_accepted', null, ip, now);
}

export const blocked = (db: DB, a: number, b: number) =>
  !!one(db, 'SELECT 1 AS x FROM chat_blocks WHERE (user_id = ? AND blocked_id = ?) OR (user_id = ? AND blocked_id = ?)', a, b, b, a);

function member(db: DB, convId: number, userId: number): Row {
  const m = one(db, 'SELECT m.*, c.kind, c.name, c.set_edit_info, c.set_send, c.set_add, c.set_approve, c.photo_media_id FROM chat_members m JOIN chat_conversations c ON c.id = m.conversation_id WHERE m.conversation_id = ? AND m.user_id = ?', convId, userId);
  if (!m) throw notFound('Chat not found');
  return m;
}
const canModerate = (m: Row) => m.kind === 'group' && (m.role === 'owner' || m.role === 'admin');

// ---------- group settings ----------
// Each says who may do it: 'all' members or only 'admins' (the owner counts as an admin).
export type Who = 'all' | 'admins';
export interface GroupSettings { editInfo: Who; send: Who; add: Who; approve: boolean }
const settingsOf = (c: Row): GroupSettings => ({
  editInfo: c.set_edit_info === 'all' ? 'all' : 'admins',
  send: c.set_send === 'admins' ? 'admins' : 'all',
  add: c.set_add === 'all' ? 'all' : 'admins',
  approve: !!c.set_approve,
});
/** What this member may do in the group under its settings. */
function powers(c: Row, role: string | null) {
  const admin = role === 'owner' || role === 'admin';
  const st = settingsOf(c);
  return {
    editInfo: admin || st.editInfo === 'all',
    send: admin || st.send === 'all',
    add: admin || st.add === 'all',
    settings: admin,
    approve: admin,
  };
}
const admins = (db: DB, convId: number) => all(db, "SELECT user_id FROM chat_members WHERE conversation_id = ? AND role IN ('owner', 'admin')", convId).map((r) => r.user_id as number);
const memberIds = (db: DB, convId: number) => all(db, 'SELECT user_id FROM chat_members WHERE conversation_id = ?', convId).map((r) => r.user_id as number);

function playerByUsername(db: DB, username: string): Row {
  const u = one(db, 'SELECT id, username, avatar FROM users WHERE username = ? COLLATE NOCASE AND deleted_at IS NULL AND suspended_at IS NULL', username.trim());
  if (!u) throw notFound(`No player called ${username.trim()}`);
  return u;
}

// ---------- finding people ----------

/** Players whose username starts with `q` (never someone who blocked you, never yourself). */
/** Phone lookups per player: a few an hour, so nobody can check number after number. */
export const PHONE_LOOKUPS_PER_HOUR = 20;
const lookups = new WeakMap<DB, Map<number, number[]>>();
function countLookup(db: DB, userId: number, now: number) {
  let m = lookups.get(db);
  if (!m) lookups.set(db, (m = new Map()));
  const recent = (m.get(userId) ?? []).filter((t) => now - t < 3600_000);
  if (recent.length >= PHONE_LOOKUPS_PER_HOUR) throw tooMany('Too many phone number searches. Try again later, or search by username.');
  recent.push(now);
  m.set(userId, recent);
}

/** Players you found by their number in the last hour: only they can be messaged without a username. */
const foundByNumber = new WeakMap<DB, Map<number, Map<number, number>>>();
function rememberFound(db: DB, searcher: number, target: number, now: number) {
  let m = foundByNumber.get(db);
  if (!m) foundByNumber.set(db, (m = new Map()));
  const mine = m.get(searcher) ?? new Map<number, number>();
  mine.set(target, now);
  m.set(searcher, mine);
}
const wasFound = (db: DB, searcher: number, target: number, now: number) => {
  const at = foundByNumber.get(db)?.get(searcher)?.get(target);
  return at != null && now - at < 3600_000;
};

/** A search result: the username, or the masked number for someone without one. Never the full number. */
function playerResult(u: Row) {
  return {
    id: u.id as number,
    username: (u.username ?? null) as string | null,
    name: (u.username as string | null) ?? maskPhone(u.phone),
    avatar: avatarOf(u.id, u.avatar),
    onChat: !!u.username && !!u.chat_accepted_at,
  };
}

/**
 * Find players to chat with: by the start of a username, or by a full phone
 * number (exact match only, never part of one). A number only finds players who
 * allow it, and the result shows their username, never the number itself.
 */
export function findPlayers(db: DB, userId: number, q: string, now = Date.now()) {
  chatUser(db, userId);
  const phone = /^[+\d\s()-]{9,}$/.test(q.trim()) ? normalizePhone(q) : null;
  if (phone) {
    countLookup(db, userId, now);
    // Anyone with that number who allows it, even without a username or chat yet:
    // they show as their masked number (the searcher typed the full one anyway).
    const rows = all(
      db,
      `SELECT id, username, avatar, phone, chat_accepted_at FROM users
        WHERE phone = ? AND id != ? AND deleted_at IS NULL AND suspended_at IS NULL
          AND COALESCE(chat_findable_by_phone, 1) = 1
          AND id NOT IN (SELECT user_id FROM chat_blocks WHERE blocked_id = ?)`,
      phone, userId, userId,
    );
    for (const u of rows) rememberFound(db, userId, u.id, now);
    return rows.map((u) => playerResult(u));
  }
  if (/^[+\d\s()-]+$/.test(q.trim())) return []; // part of a number: never searched
  const term = q.trim().replace(/[%_\\]/g, (c) => '\\' + c);
  if (term.length < 2) return [];
  return all(
    db,
    `SELECT id, username, avatar, phone, chat_accepted_at FROM users
      WHERE username LIKE ? ESCAPE '\\' AND id != ? AND deleted_at IS NULL AND suspended_at IS NULL AND chat_accepted_at IS NOT NULL
        AND id NOT IN (SELECT user_id FROM chat_blocks WHERE blocked_id = ?)
      ORDER BY length(username), username LIMIT 10`,
    `${term}%`, userId, userId,
  ).map((u) => playerResult(u));
}

// ---------- conversations ----------

/**
 * Calls from new accounts: an account younger than settings.callsMinAccountHours must be
 * allowed by the other person first. needed: I'm new and not allowed yet; state: my request;
 * incoming: the other person (new) is waiting for my answer.
 */
export function callPermit(db: DB, convId: number, me: number, otherId: number, now = Date.now()) {
  const hours = getSettings(db).callsMinAccountHours;
  const isNew = (uid: number) => {
    if (hours <= 0) return false;
    const u = one(db, 'SELECT created_at FROM users WHERE id = ?', uid);
    return !!u && now - (u.created_at as number) < hours * 3600_000;
  };
  const row = (uid: number) => one(db, 'SELECT status, decided_at FROM chat_call_permits WHERE conversation_id = ? AND requester_id = ?', convId, uid);
  const mine = row(me);
  const theirs = row(otherId);
  const state = (mine?.status ?? 'none') as 'none' | 'pending' | 'allowed' | 'declined';
  return {
    needed: isNew(me) && state !== 'allowed',
    state,
    declinedAt: state === 'declined' ? ((mine!.decided_at ?? null) as number | null) : null,
    incoming: theirs?.status === 'pending' && isNew(otherId),
  };
}

function groupCallNow(db: DB, convId: number) {
  const g = one(db, "SELECT id FROM chat_group_calls WHERE conversation_id = ? AND status = 'active' ORDER BY id DESC LIMIT 1", convId);
  if (!g) return null;
  const joined = Number(one(db, "SELECT COUNT(*) AS n FROM chat_group_call_members WHERE call_id = ? AND state = 'joined'", g.id)!.n);
  return { id: g.id as number, joined, max: 8 }; // GROUP_CALL_MAX in group-calls.ts
}

function conversationDTO(db: DB, c: Row, me: number) {
  const last = one(db, 'SELECT m.id, m.body, m.user_id, m.created_at, m.deleted_at, m.event, u.username, md.kind AS media_kind FROM chat_messages m JOIN users u ON u.id = m.user_id LEFT JOIN chat_media md ON md.id = m.media_id WHERE m.conversation_id = ? ORDER BY m.id DESC LIMIT 1', c.id);
  const unread = Number(one(db, 'SELECT COUNT(*) AS n FROM chat_messages WHERE conversation_id = ? AND id > ? AND user_id != ? AND deleted_at IS NULL AND event IS NULL', c.id, c.last_read_id ?? 0, me)!.n);
  let other: { id: number; username: string | null; name: string; onChat: boolean; avatar: string; blocked: boolean } | null = null;
  if (c.kind === 'dm') {
    const o = one(db, 'SELECT u.id, u.username, u.avatar, u.phone, u.chat_accepted_at FROM chat_members m JOIN users u ON u.id = m.user_id WHERE m.conversation_id = ? AND m.user_id != ?', c.id, me);
    if (o) other = { id: o.id, username: o.username ?? null, name: (o.username as string | null) ?? maskPhone(o.phone), onChat: !!o.username && !!o.chat_accepted_at, avatar: avatarOf(o.id, o.avatar), blocked: blocked(db, me, o.id) };
  }
  return {
    id: c.id as number,
    kind: c.kind as 'dm' | 'group',
    name: c.kind === 'group' ? (c.name as string) : (other?.name ?? 'Player'),
    avatar: other?.avatar ?? null,
    other,
    role: (c.role ?? null) as 'owner' | 'admin' | 'member' | null,
    members: Number(one(db, 'SELECT COUNT(*) AS n FROM chat_members WHERE conversation_id = ?', c.id)!.n),
    // The invite code goes to whoever may add members.
    inviteCode: c.kind === 'group' && powers(c, c.role ?? null).add ? ((c.invite_code ?? null) as string | null) : null,
    description: c.kind === 'group' ? ((c.description ?? null) as string | null) : null,
    photoAt: c.kind === 'group' && c.photo_media_id ? ((c.photo_at ?? c.created_at) as number) : null,
    settings: c.kind === 'group' ? settingsOf(c) : null,
    can: c.kind === 'group' ? powers(c, c.role ?? null) : { editInfo: false, send: true, add: false, settings: false, approve: false },
    callPermit: c.kind === 'dm' && other ? callPermit(db, c.id as number, me, other.id as number) : null,
    // A group call going on right now (the chat shows a Join bar).
    groupCall: c.kind === 'group' ? groupCallNow(db, c.id as number) : null,
    pending: c.kind === 'group' && (c.role === 'owner' || c.role === 'admin')
      ? Number(one(db, 'SELECT COUNT(*) AS n FROM chat_join_requests WHERE conversation_id = ?', c.id)!.n)
      : 0,
    unread,
    muted: !!c.muted_until && (c.muted_until as number) > Date.now(),
    mutedUntil: c.muted_until && (c.muted_until as number) > Date.now() ? (c.muted_until as number) : null,
    pinned: !!c.pinned_at,
    archived: c.archived === 1,
    lastAt: (c.last_message_at ?? c.created_at) as number,
    last: last ? { body: last.deleted_at ? null : last.event ? eventText(JSON.parse(last.event), last.username) : (last.body as string), event: !!last.event, media: last.deleted_at ? null : ((last.media_kind ?? null) as 'image' | 'audio' | 'video' | null), from: last.username as string | null, mine: last.user_id === me } : null,
  };
}

export function listConversations(db: DB, userId: number) {
  chatUser(db, userId);
  return all(
    db,
    `SELECT c.*, m.role, m.last_read_id, m.muted_until, m.pinned_at, m.archived FROM chat_conversations c JOIN chat_members m ON m.conversation_id = c.id
      WHERE m.user_id = ? ORDER BY (m.pinned_at IS NULL), m.pinned_at DESC, COALESCE(c.last_message_at, c.created_at) DESC LIMIT 100`,
    userId,
  ).map((c) => conversationDTO(db, c, userId));
}

export function conversation(db: DB, userId: number, convId: number) {
  chatUser(db, userId);
  member(db, convId, userId);
  const c = one(db, 'SELECT c.*, m.role, m.last_read_id, m.muted_until, m.pinned_at, m.archived FROM chat_conversations c JOIN chat_members m ON m.conversation_id = c.id WHERE c.id = ? AND m.user_id = ?', convId, userId)!;
  const members = all(
    db,
    'SELECT u.id, u.username, u.avatar, m.role FROM chat_members m JOIN users u ON u.id = m.user_id WHERE m.conversation_id = ? ORDER BY CASE m.role WHEN \'owner\' THEN 0 WHEN \'admin\' THEN 1 ELSE 2 END, u.username',
    convId,
  ).map((u) => ({ id: u.id as number, username: u.username as string | null, avatar: avatarOf(u.id, u.avatar), role: u.role as string, blockedByMe: !!one(db, 'SELECT 1 AS x FROM chat_blocks WHERE user_id = ? AND blocked_id = ?', userId, u.id) }));
  // Private chats: how far the other person has read (only when both have read receipts on).
  let readUpTo: number | null = null;
  if (c.kind === 'dm') {
    const o = one(db, 'SELECT m.user_id, m.last_read_id FROM chat_members m WHERE m.conversation_id = ? AND m.user_id != ?', convId, userId);
    if (o && receiptsOn(db, userId) && receiptsOn(db, o.user_id)) readUpTo = o.last_read_id as number;
  }
  return { ...conversationDTO(db, c, userId), memberList: members, readUpTo };
}

/** Who should see "typing…" when this player types here (null: nobody / not allowed). */
export function typingTargets(db: DB, userId: number, convId: number, now = Date.now()) {
  const u = one(db, 'SELECT username, chat_accepted_at, chat_banned_until FROM users WHERE id = ? AND deleted_at IS NULL AND suspended_at IS NULL', userId);
  if (!u?.username || !u.chat_accepted_at || (u.chat_banned_until && u.chat_banned_until > now)) return null;
  const m = one(db, 'SELECT m.role, c.kind, c.set_send FROM chat_members m JOIN chat_conversations c ON c.id = m.conversation_id WHERE m.conversation_id = ? AND m.user_id = ?', convId, userId);
  if (!m) return null;
  if (m.kind === 'group' && m.set_send === 'admins' && m.role === 'member') return null;
  const others = memberIds(db, convId).filter((id) => id !== userId && !blocked(db, userId, id));
  return others.length ? { userIds: others, username: u.username as string } : null;
}

/** Opens (or reuses) the private chat with another player. */
/**
 * Opens (or reuses) a private chat: with a player by username, or by account id
 * with someone you found by their phone number in the last hour (who may not have
 * a username or chat yet: your messages wait for them, and they are told).
 */
export function openDm(db: DB, userId: number, to: { username?: string; userId?: number }, now = Date.now()) {
  const me = chatUser(db, userId, now);
  let other: Row | undefined;
  if (to.username) other = playerByUsername(db, to.username);
  else if (to.userId && wasFound(db, userId, to.userId, now)) {
    other = one(db, 'SELECT id, username, avatar FROM users WHERE id = ? AND deleted_at IS NULL AND suspended_at IS NULL', to.userId);
  }
  if (!other) throw notFound('Search for the player by their username or phone number first');
  if (other.id === userId) throw badRequest('SELF', "You can't message yourself");
  if (blocked(db, userId, other.id)) throw forbidden('BLOCKED', "You can't message this player");
  const key = [userId, other.id].sort((a, b) => a - b).join(':');
  const created = tx(db, () => {
    const found = one(db, 'SELECT id FROM chat_conversations WHERE dm_key = ?', key);
    if (found) return { id: found.id as number, isNew: false };
    const { id } = run(db, "INSERT INTO chat_conversations (kind, dm_key, created_by, created_at) VALUES ('dm', ?, ?, ?)", key, userId, now);
    run(db, 'INSERT INTO chat_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, ?, ?), (?, ?, ?, ?)', id, userId, 'member', now, id, other!.id, 'member', now);
    return { id, isNew: true };
  });
  // Not on chat yet: tell them someone wants to talk (once, when the chat starts).
  const o = one(db, 'SELECT username, chat_accepted_at FROM users WHERE id = ?', other.id)!;
  if (created.isNew && (!o.username || !o.chat_accepted_at)) {
    notify(db, other.id, { kind: 'system', title: `${me.username} wants to chat with you`, body: o.username ? 'Open Chat to read and reply.' : 'Choose a username in Chat to read and reply.', link: '/chat' }, now);
  }
  return created.id;
}

const newCode = () => randomBytes(6).toString('base64url').replace(/[-_]/g, 'x').slice(0, 8).toUpperCase();

export function createGroup(db: DB, userId: number, input: { name: string; usernames: string[] }, ip: string | null, now = Date.now()) {
  chatUser(db, userId, now);
  const name = input.name.trim().replace(/\s+/g, ' ');
  if (name.length < 3 || name.length > CHAT_LIMITS.groupName) throw badRequest('INVALID_NAME', `Group name: 3 to ${CHAT_LIMITS.groupName} characters`);
  const owned = Number(one(db, "SELECT COUNT(*) AS n FROM chat_members m JOIN chat_conversations c ON c.id = m.conversation_id WHERE m.user_id = ? AND m.role = 'owner' AND c.kind = 'group'", userId)!.n);
  if (owned >= CHAT_LIMITS.groupsOwned) throw tooMany(`You can own up to ${CHAT_LIMITS.groupsOwned} groups`);
  const id = tx(db, () => {
    const { id } = run(db, "INSERT INTO chat_conversations (kind, name, invite_code, created_by, created_at) VALUES ('group', ?, ?, ?, ?)", name, newCode(), userId, now);
    run(db, "INSERT INTO chat_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)", id, userId, now);
    return id;
  });
  postEvent(db, id, userId, { type: 'created' }, now);
  if (input.usernames.length) addMembers(db, userId, id, input.usernames, now);
  audit(db, userId, 'chat_group_created', { conversationId: id, name }, ip, now);
  return id;
}

/** Adds players by username (skipping anyone who blocked you, or who you blocked). */
export function addMembers(db: DB, userId: number, convId: number, usernames: string[], now = Date.now()) {
  chatUser(db, userId, now);
  const me = member(db, convId, userId);
  if (me.kind !== 'group') throw badRequest('NOT_GROUP', 'Add people to a group');
  const p = powers(me, me.role);
  if (!p.add) throw forbidden('NOT_ALLOWED', 'Only group admins can add people to this group');
  const viaRequest = !!me.set_approve && !p.approve;
  const added: string[] = [];
  const requested: string[] = [];
  const skipped: string[] = [];
  for (const raw of [...new Set(usernames.map((u) => u.trim()).filter(Boolean))].slice(0, 50)) {
    const u = one(db, 'SELECT id, username, chat_accepted_at FROM users WHERE username = ? COLLATE NOCASE AND deleted_at IS NULL AND suspended_at IS NULL', raw);
    if (!u || !u.chat_accepted_at || blocked(db, userId, u.id)) {
      skipped.push(raw);
      continue;
    }
    if (one(db, 'SELECT 1 AS x FROM chat_members WHERE conversation_id = ? AND user_id = ?', convId, u.id)) continue;
    if (viaRequest) {
      const q = run(db, 'INSERT OR IGNORE INTO chat_join_requests (conversation_id, user_id, added_by, created_at) VALUES (?, ?, ?, ?)', convId, u.id, userId, now);
      if (q.changes) requested.push(u.username);
      continue;
    }
    const count = Number(one(db, 'SELECT COUNT(*) AS n FROM chat_members WHERE conversation_id = ?', convId)!.n);
    if (count >= CHAT_LIMITS.groupMembers) throw conflict('GROUP_FULL', `Groups can have up to ${CHAT_LIMITS.groupMembers} members`);
    const r = run(db, "INSERT OR IGNORE INTO chat_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)", convId, u.id, now);
    if (r.changes) {
      added.push(u.username);
      notify(db, u.id, { kind: 'system', title: `You were added to ${me.name}`, body: 'Open Chat to say hello. You can leave the group any time.', link: `/chat/${convId}` }, now);
    }
  }
  if (added.length) postEvent(db, convId, userId, { type: 'added', names: added }, now);
  if (requested.length) tellAdmins(db, convId, me.name, `${requested.length === 1 ? requested[0] : `${requested.length} players`} waiting to join`, now);
  return { added, requested, skipped };
}

function tellAdmins(db: DB, convId: number, group: string, what: string, now: number) {
  for (const a of admins(db, convId)) notify(db, a, { kind: 'system', title: `${group}: ${what}`, body: 'Open the group info to let them in or decline.', link: `/chat/${convId}` }, now);
}

export function joinByCode(db: DB, userId: number, code: string, now = Date.now()): { id: number; pending: boolean } {
  chatUser(db, userId, now);
  const c = one(db, "SELECT * FROM chat_conversations WHERE kind = 'group' AND invite_code = ?", code.trim().toUpperCase());
  if (!c) throw notFound('That invite code is not valid');
  if (one(db, 'SELECT 1 AS x FROM chat_members WHERE conversation_id = ? AND user_id = ?', c.id, userId)) return { id: c.id as number, pending: false };
  const owner = one(db, "SELECT user_id FROM chat_members WHERE conversation_id = ? AND role = 'owner'", c.id);
  if (owner && blocked(db, userId, owner.user_id)) throw forbidden('BLOCKED', "You can't join this group");
  const count = Number(one(db, 'SELECT COUNT(*) AS n FROM chat_members WHERE conversation_id = ?', c.id)!.n);
  if (count >= CHAT_LIMITS.groupMembers) throw conflict('GROUP_FULL', 'This group is full');
  if (c.set_approve) {
    const q = run(db, 'INSERT OR IGNORE INTO chat_join_requests (conversation_id, user_id, added_by, created_at) VALUES (?, ?, NULL, ?)', c.id, userId, now);
    if (q.changes) tellAdmins(db, c.id, c.name, `${chatUser(db, userId, now).username} asked to join`, now);
    return { id: c.id as number, pending: true };
  }
  run(db, "INSERT INTO chat_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)", c.id, userId, now);
  postEvent(db, c.id, userId, { type: 'joined' }, now);
  return { id: c.id as number, pending: false };
}

export function newInviteCode(db: DB, userId: number, convId: number) {
  const me = member(db, convId, userId);
  if (!canModerate(me)) throw forbidden('NOT_GROUP_ADMIN', 'Only the group owner or admins can change the invite code');
  const code = newCode();
  run(db, 'UPDATE chat_conversations SET invite_code = ? WHERE id = ?', code, convId);
  return code;
}

/** Leave a group (an owner hands the group to the longest-standing member). Private chats can't be left, only blocked. */
export function leaveGroup(db: DB, userId: number, convId: number, now = Date.now()) {
  const me = member(db, convId, userId);
  if (me.kind !== 'group') throw badRequest('NOT_GROUP', 'Block the player instead to stop a private chat');
  let heir: number | null = null;
  tx(db, () => {
    run(db, 'DELETE FROM chat_members WHERE conversation_id = ? AND user_id = ?', convId, userId);
    if (me.role === 'owner') {
      const next = one(db, "SELECT user_id FROM chat_members WHERE conversation_id = ? ORDER BY CASE role WHEN 'admin' THEN 0 ELSE 1 END, joined_at LIMIT 1", convId);
      if (next) {
        run(db, "UPDATE chat_members SET role = 'owner' WHERE conversation_id = ? AND user_id = ?", convId, next.user_id);
        heir = next.user_id as number;
      }
    }
  });
  postEvent(db, convId, userId, { type: 'left' }, now);
  if (heir) postEvent(db, convId, heir, { type: 'owner', name: nameOf(db, heir) }, now);
}

export function removeMember(db: DB, userId: number, convId: number, targetId: number) {
  const me = member(db, convId, userId);
  if (!canModerate(me)) throw forbidden('NOT_GROUP_ADMIN', 'Only the group owner or admins can remove people');
  const t = member(db, convId, targetId);
  if (t.role === 'owner' || (t.role === 'admin' && me.role !== 'owner')) throw forbidden('NOT_ALLOWED', "You can't remove this member");
  run(db, 'DELETE FROM chat_members WHERE conversation_id = ? AND user_id = ?', convId, targetId);
  postEvent(db, convId, userId, { type: 'removed', name: nameOf(db, targetId) }, Date.now());
}

export function setMemberRole(db: DB, userId: number, convId: number, targetId: number, role: 'admin' | 'member') {
  const me = member(db, convId, userId);
  if (me.kind !== 'group' || me.role !== 'owner') throw forbidden('NOT_OWNER', 'Only the group owner can choose admins');
  const t = member(db, convId, targetId);
  if (t.role === 'owner') throw badRequest('OWNER', 'The owner is always in charge');
  if (t.role === role) return;
  run(db, 'UPDATE chat_members SET role = ? WHERE conversation_id = ? AND user_id = ?', role, convId, targetId);
  postEvent(db, convId, userId, { type: role === 'admin' ? 'promoted' : 'demoted', name: nameOf(db, targetId) }, Date.now());
}

/** Name and description, by whoever the group's "edit info" setting allows. */
export function updateGroupInfo(db: DB, userId: number, convId: number, input: { name?: string; description?: string | null }, ip: string | null, now = Date.now()) {
  chatUser(db, userId, now);
  const me = member(db, convId, userId);
  if (me.kind !== 'group') throw badRequest('NOT_GROUP', 'Only groups have a name and description');
  if (!powers(me, me.role).editInfo) throw forbidden('NOT_ALLOWED', 'Only group admins can change the group info');
  if (input.name !== undefined) {
    const name = input.name.trim().replace(/\s+/g, ' ');
    if (name.length < 3 || name.length > CHAT_LIMITS.groupName) throw badRequest('INVALID_NAME', `Group name: 3 to ${CHAT_LIMITS.groupName} characters`);
    if (name !== me.name) {
      run(db, 'UPDATE chat_conversations SET name = ? WHERE id = ?', name, convId);
      postEvent(db, convId, userId, { type: 'renamed', name }, now);
    }
  }
  if (input.description !== undefined) {
    const d = (input.description ?? '').trim().replace(/\n{3,}/g, '\n\n');
    if (d.length > 300) throw badRequest('TOO_LONG', 'Description: up to 300 characters');
    const before = one(db, 'SELECT description FROM chat_conversations WHERE id = ?', convId)?.description ?? null;
    if ((before ?? '') !== d) {
      run(db, 'UPDATE chat_conversations SET description = ? WHERE id = ?', d || null, convId);
      postEvent(db, convId, userId, { type: 'description' }, now);
    }
  }
  audit(db, userId, 'chat_group_info', { conversationId: convId, name: input.name, description: input.description !== undefined }, ip, now);
}

export const GROUP_PHOTO_BYTES = 300 * 1024;

/** The group photo (a small square, resized on the phone). Replaces the old one. */
export function setGroupPhoto(db: DB, userId: number, convId: number, data: string | null, ip: string | null, now = Date.now()) {
  chatUser(db, userId, now);
  const me = member(db, convId, userId);
  if (me.kind !== 'group') throw badRequest('NOT_GROUP', 'Only groups have a photo');
  if (!powers(me, me.role).editInfo) throw forbidden('NOT_ALLOWED', 'Only group admins can change the group photo');
  let mediaId: number | null = null;
  if (data) {
    const bytes = Buffer.from(data.replace(/^data:image\/[a-z+]+;base64,/i, ''), 'base64');
    const real = sniffMedia(bytes);
    if (!real || real.kind !== 'image') throw badRequest('INVALID_FILE', 'Use a JPG, PNG or WebP photo');
    if (bytes.length > GROUP_PHOTO_BYTES) throw badRequest('TOO_BIG', 'That photo is too big');
    mediaId = run(db, 'INSERT INTO chat_media (conversation_id, uploader_id, kind, mime, data, size, created_at) VALUES (?, ?, \'image\', ?, ?, ?, ?)', convId, userId, real.mime, bytes, bytes.length, now).id;
  }
  tx(db, () => {
    if (me.photo_media_id) run(db, 'DELETE FROM chat_media WHERE id = ? AND id NOT IN (SELECT media_id FROM chat_messages WHERE media_id IS NOT NULL)', me.photo_media_id);
    run(db, 'UPDATE chat_conversations SET photo_media_id = ?, photo_at = ? WHERE id = ?', mediaId, mediaId ? now : null, convId);
  });
  if (data || me.photo_media_id) postEvent(db, convId, userId, { type: data ? 'photo' : 'photo_removed' }, now);
  audit(db, userId, data ? 'chat_group_photo' : 'chat_group_photo_removed', { conversationId: convId }, ip, now);
}

/** The group photo, for members. */
export function groupPhoto(db: DB, userId: number, convId: number) {
  const me = member(db, convId, userId);
  if (!me.photo_media_id) throw notFound('No photo');
  return staffMedia(db, me.photo_media_id);
}

/** Group settings: admins (and the owner) only. */
export function updateGroupSettings(db: DB, userId: number, convId: number, patch: Partial<GroupSettings>, ip: string | null, now = Date.now()) {
  chatUser(db, userId, now);
  const me = member(db, convId, userId);
  if (me.kind !== 'group') throw badRequest('NOT_GROUP', 'Only groups have settings');
  if (!powers(me, me.role).settings) throw forbidden('NOT_GROUP_ADMIN', 'Only group admins can change the settings');
  const cols: [string, string | number][] = [];
  if (patch.editInfo) cols.push(['set_edit_info', patch.editInfo]);
  if (patch.send) cols.push(['set_send', patch.send]);
  if (patch.add) cols.push(['set_add', patch.add]);
  if (patch.approve !== undefined) cols.push(['set_approve', patch.approve ? 1 : 0]);
  const was = settingsOf(me);
  for (const [col, v] of cols) run(db, `UPDATE chat_conversations SET ${col} = ? WHERE id = ?`, v, convId);
  const who = (w: Who) => (w === 'all' ? 'all members' : 'only admins');
  const changes: string[] = [];
  if (patch.editInfo && patch.editInfo !== was.editInfo) changes.push(`${who(patch.editInfo)} can edit group info`);
  if (patch.send && patch.send !== was.send) changes.push(`${who(patch.send)} can send messages`);
  if (patch.add && patch.add !== was.add) changes.push(`${who(patch.add)} can add members`);
  if (patch.approve !== undefined && patch.approve !== was.approve) changes.push(patch.approve ? 'new members need approval' : 'new members join straight away');
  if (changes.length) postEvent(db, convId, userId, { type: 'settings', changes }, now);
  // Turning approval off lets everyone who was waiting in.
  if (patch.approve === false) {
    for (const r of all(db, 'SELECT user_id FROM chat_join_requests WHERE conversation_id = ?', convId)) decideRequest(db, userId, convId, r.user_id, true, now);
  }
  audit(db, userId, 'chat_group_settings', { conversationId: convId, ...patch }, ip, now);
  return settingsOf(one(db, 'SELECT * FROM chat_conversations WHERE id = ?', convId)!);
}

/** Players waiting to join (for admins). */
export function joinRequests(db: DB, userId: number, convId: number) {
  const me = member(db, convId, userId);
  if (!powers(me, me.role).approve) throw forbidden('NOT_GROUP_ADMIN', 'Only group admins can see join requests');
  return all(
    db,
    'SELECT r.user_id, r.created_at, u.username, u.avatar, a.username AS added_by FROM chat_join_requests r JOIN users u ON u.id = r.user_id LEFT JOIN users a ON a.id = r.added_by WHERE r.conversation_id = ? ORDER BY r.created_at',
    convId,
  ).map((r) => ({ userId: r.user_id as number, username: r.username as string | null, avatar: avatarOf(r.user_id, r.avatar), addedBy: (r.added_by ?? null) as string | null, at: r.created_at as number }));
}

export function decideRequest(db: DB, userId: number, convId: number, targetId: number, approve: boolean, now = Date.now()) {
  const me = member(db, convId, userId);
  if (!powers(me, me.role).approve) throw forbidden('NOT_GROUP_ADMIN', 'Only group admins can let people in');
  const r = one(db, 'SELECT * FROM chat_join_requests WHERE conversation_id = ? AND user_id = ?', convId, targetId);
  if (!r) throw notFound('No request from this player');
  tx(db, () => {
    run(db, 'DELETE FROM chat_join_requests WHERE conversation_id = ? AND user_id = ?', convId, targetId);
    if (approve) {
      const count = Number(one(db, 'SELECT COUNT(*) AS n FROM chat_members WHERE conversation_id = ?', convId)!.n);
      if (count >= CHAT_LIMITS.groupMembers) throw conflict('GROUP_FULL', 'This group is full');
      run(db, "INSERT OR IGNORE INTO chat_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)", convId, targetId, now);
    }
  });
  if (approve) postEvent(db, convId, userId, { type: 'admitted', name: nameOf(db, targetId) }, now);
  notify(db, targetId, approve
    ? { kind: 'system', title: `You joined ${me.name}`, body: 'An admin let you in. Say hello!', link: `/chat/${convId}` }
    : { kind: 'system', title: `${me.name}`, body: 'Your request to join was declined.', link: '/chat' }, now);
}

// ---------- group notices ("Bea added Dee") ----------
export type ChatEvent =
  | { type: 'created' | 'joined' | 'left' | 'photo' | 'photo_removed' | 'description' }
  | { type: 'added'; names: string[] }
  | { type: 'removed' | 'promoted' | 'demoted' | 'admitted' | 'owner'; name: string }
  | { type: 'renamed'; name: string }
  | { type: 'settings'; changes: string[] }
  /** A pool challenge: the friend taps Join to sit down at the table. */
  | { type: 'pool_invite'; code: string }
  /** A voice call between the two (how it ended, and how long it lasted). */
  | { type: 'call'; status: 'ended' | 'missed' | 'declined'; seconds?: number; video?: boolean }
  /** A new account asks to call; the answer (allowed or not now). */
  | { type: 'call_request' }
  | { type: 'call_permit'; allowed: boolean }
  /** A group voice call started, or ended (how long, how many people talked). */
  | { type: 'group_call'; status: 'started' | 'ended'; seconds?: number; people?: number };

/** The notice as text (the app shows the same wording, translated). */
export function eventText(e: ChatEvent, actor: string | null): string {
  const a = actor ?? 'Someone';
  switch (e.type) {
    case 'created': return `${a} created the group`;
    case 'joined': return `${a} joined`;
    case 'left': return `${a} left`;
    case 'added': return `${a} added ${e.names.join(', ')}`;
    case 'removed': return `${a} removed ${e.name}`;
    case 'promoted': return `${a} made ${e.name} an admin`;
    case 'demoted': return `${a} removed ${e.name} as admin`;
    case 'admitted': return `${a} let ${e.name} in`;
    case 'owner': return `${e.name} is now the group owner`;
    case 'renamed': return `${a} renamed the group to "${e.name}"`;
    case 'pool_invite': return `${a} sent a pool challenge`;
    case 'call': {
      const kind = e.video ? 'video' : 'voice';
      return e.status === 'ended' ? `${e.video ? 'Video' : 'Voice'} call · ${Math.floor((e.seconds ?? 0) / 60)}:${String((e.seconds ?? 0) % 60).padStart(2, '0')}` : e.status === 'declined' ? 'Call declined' : `Missed ${kind} call from ${a}`;
    }
    case 'call_request': return `${a} asked to call you`;
    case 'call_permit': return e.allowed ? `${a} allowed calls` : `${a} said not now to calls`;
    case 'group_call': return e.status === 'started' ? `${a} started a group call` : `Group call · ${Math.floor((e.seconds ?? 0) / 60)}:${String((e.seconds ?? 0) % 60).padStart(2, '0')}`;
    case 'description': return `${a} changed the group description`;
    case 'photo': return `${a} changed the group photo`;
    case 'photo_removed': return `${a} removed the group photo`;
    case 'settings': return `${a} changed the settings: ${e.changes.join(', ')}`;
  }
}

/** A notice in the chat (group changes, pool challenges, calls). */
export function postEvent(db: DB, convId: number, actorId: number, e: ChatEvent, now: number) {
  const { id } = run(db, "INSERT INTO chat_messages (conversation_id, user_id, body, event, created_at) VALUES (?, ?, '', ?, ?)", convId, actorId, JSON.stringify(e), now);
  run(db, 'UPDATE chat_conversations SET last_message_at = ? WHERE id = ?', now, convId);
  run(db, 'UPDATE chat_members SET last_read_id = MAX(last_read_id, ?) WHERE conversation_id = ? AND user_id = ?', id, convId, actorId);
  const msg = messageDTO(one(db, `${MSG_SELECT} WHERE m.id = ?`, id)!);
  bus.publish('chat', { userIds: memberIds(db, convId), event: 'chat:message', payload: { ...msg, reactions: [] } });
}
/**
 * A pool challenge card in the private chat with this player (opened if needed),
 * plus a notification so their phone buzzes even when the app is closed.
 */
export function sendPoolInvite(db: DB, userId: number, to: { userId?: number; username?: string }, code: string, now = Date.now()) {
  const me = chatUser(db, userId, now);
  const t = to.userId
    ? one(db, 'SELECT id, username FROM users WHERE id = ? AND deleted_at IS NULL AND suspended_at IS NULL', to.userId)
    : playerByUsername(db, to.username ?? '');
  if (!t) throw notFound('Player not found');
  if (t.id === userId) throw badRequest('SELF', "You can't challenge yourself");
  if (blocked(db, userId, t.id)) throw forbidden('BLOCKED', "You can't message this player");
  const key = [userId, t.id].sort((a, b) => a - b).join(':');
  let conv = one(db, 'SELECT id FROM chat_conversations WHERE dm_key = ?', key)?.id as number | undefined;
  if (!conv) {
    if (!t.username) throw badRequest('NO_USERNAME', "This player hasn't chosen a username yet");
    conv = openDm(db, userId, { username: t.username as string }, now);
  }
  postEvent(db, conv, userId, { type: 'pool_invite', code }, now);
  notify(db, t.id, { kind: 'system', title: `${me.username} challenged you to pool`, body: 'Tap to open the chat and join the table.', link: `/chat/${conv}` }, now);
  return conv;
}

const nameOf = (db: DB, userId: number) => (one(db, 'SELECT username FROM users WHERE id = ?', userId)?.username ?? 'a player') as string;

// ---------- messages ----------

function messageDTO(m: Row, staff = false) {
  const deleted = !!m.deleted_at;
  return {
    id: m.id as number,
    conversationId: m.conversation_id as number,
    userId: m.user_id as number,
    username: (m.username ?? null) as string | null,
    avatar: avatarOf(m.user_id, m.avatar),
    // Players see "deleted"; staff still see what was written (evidence for reports).
    body: deleted && !staff ? null : (m.body as string),
    deleted,
    createdAt: m.created_at as number,
    edited: !!m.edited_at,
    // A group notice instead of a message.
    event: m.event ? (JSON.parse(m.event) as ChatEvent) : null,
    // The message this one answers (a short quote).
    reply: m.reply_to
      ? {
        id: m.reply_to as number,
        username: (m.reply_username ?? null) as string | null,
        body: m.reply_deleted ? null : String(m.reply_body ?? '').slice(0, 160),
        media: m.reply_deleted ? null : ((m.reply_media ?? null) as 'image' | 'audio' | 'video' | null),
        deleted: !!m.reply_deleted,
      }
      : null,
    // A photo or voice note: its details only; the file itself is fetched separately by members.
    media:
      m.media_id && (!deleted || staff)
        ? {
          id: m.media_id as number, kind: m.media_kind as 'image' | 'audio' | 'video', durationMs: (m.media_duration ?? null) as number | null,
          width: (m.media_w ?? null) as number | null, height: (m.media_h ?? null) as number | null,
          // Videos disappear after 72 hours.
          expiresAt: (m.media_exp ?? null) as number | null,
          expired: !!m.media_exp && (m.media_exp as number) <= Date.now(),
        }
        : null,
  };
}
// Never selects the file bytes, only what the list needs.
const MSG_SELECT = `SELECT m.*, u.username, u.avatar, md.kind AS media_kind, md.duration_ms AS media_duration, md.width AS media_w, md.height AS media_h, md.expires_at AS media_exp,
    r.body AS reply_body, r.deleted_at AS reply_deleted, ru.username AS reply_username, rmd.kind AS reply_media
  FROM chat_messages m JOIN users u ON u.id = m.user_id LEFT JOIN chat_media md ON md.id = m.media_id
  LEFT JOIN chat_messages r ON r.id = m.reply_to LEFT JOIN users ru ON ru.id = r.user_id LEFT JOIN chat_media rmd ON rmd.id = r.media_id`;

// ---------- reactions ----------
export const REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🔥', '⚽', '🙏'];
/** Each message's reactions: which emoji, and who chose it. */
function reactionsFor(db: DB, ids: number[]) {
  const map = new Map<number, { emoji: string; users: number[] }[]>();
  if (!ids.length) return map;
  for (const r of all(db, `SELECT message_id, emoji, user_id FROM chat_reactions WHERE message_id IN (${ids.map(() => '?').join(',')}) ORDER BY created_at`, ...ids)) {
    const list = map.get(r.message_id) ?? [];
    const e = list.find((x) => x.emoji === r.emoji);
    if (e) e.users.push(r.user_id);
    else list.push({ emoji: r.emoji as string, users: [r.user_id as number] });
    map.set(r.message_id, list);
  }
  return map;
}

export function messages(db: DB, userId: number, convId: number, before?: number) {
  chatUser(db, userId);
  member(db, convId, userId);
  const rows = all(db, `${MSG_SELECT} WHERE m.conversation_id = ? ${before ? 'AND m.id < ?' : ''} ORDER BY m.id DESC LIMIT ?`, ...(before ? [convId, before, CHAT_LIMITS.page] : [convId, CHAT_LIMITS.page]));
  // Messages from players you blocked are hidden in groups too.
  const mine = new Set(all(db, 'SELECT blocked_id FROM chat_blocks WHERE user_id = ?', userId).map((r) => r.blocked_id as number));
  const reacts = reactionsFor(db, rows.map((m) => m.id as number));
  const list = rows.reverse().map((m) => ({ ...messageDTO(m), hidden: mine.has(m.user_id), reactions: reacts.get(m.id as number) ?? [] }));
  if (!before && list.length) readTo(db, userId, convId, list.at(-1)!.id);
  return { messages: list, more: rows.length === CHAT_LIMITS.page };
}

export function markRead(db: DB, userId: number, convId: number) {
  member(db, convId, userId);
  const last = one(db, 'SELECT MAX(id) AS id FROM chat_messages WHERE conversation_id = ?', convId);
  if (last?.id) readTo(db, userId, convId, last.id as number);
}

/** Marks read up to a message and tells the other members (✓✓), if this player shares read receipts. */
function readTo(db: DB, userId: number, convId: number, lastId: number) {
  const before = one(db, 'SELECT last_read_id FROM chat_members WHERE conversation_id = ? AND user_id = ?', convId, userId)?.last_read_id ?? 0;
  if (lastId <= before) return;
  run(db, 'UPDATE chat_members SET last_read_id = ? WHERE conversation_id = ? AND user_id = ?', lastId, convId, userId);
  if (!receiptsOn(db, userId)) return;
  const to = memberIds(db, convId).filter((id) => id !== userId && receiptsOn(db, id));
  if (to.length) bus.publish('chat', { userIds: to, event: 'chat:read', payload: { conversationId: convId, userId, lastReadId: lastId } });
}

const cleanBody = (raw: string) => raw.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

/** Everything a message must pass before it is stored: chat allowed, a member, not too fast, not blocked. */
function checkSend(db: DB, userId: number, convId: number, body: string, now: number, media = false) {
  const u = chatUser(db, userId, now);
  const m = member(db, convId, userId);
  if (body.length > CHAT_LIMITS.body) throw badRequest('TOO_LONG', `Messages can be up to ${CHAT_LIMITS.body} characters`);
  // New accounts: no photos, voice notes or links at first, and fewer messages a minute.
  const fresh = isNewAccount(u.created_at as number, getSettings(db).chatNewAccountMinutes, now);
  if (fresh && media) throw forbidden('NEW_ACCOUNT', 'New accounts can send photos and voice notes after their first hour.');
  if (fresh && LINK.test(body)) throw forbidden('NEW_ACCOUNT', 'New accounts can send links after their first hour.');
  const recent = Number(one(db, 'SELECT COUNT(*) AS n FROM chat_messages WHERE user_id = ? AND created_at > ? AND event IS NULL', userId, now - 60_000)!.n);
  if (recent >= (fresh ? 5 : CHAT_LIMITS.perMinute)) throw tooMany('You are sending messages too fast. Wait a moment.');
  if (m.kind === 'group' && !powers(m, m.role).send) throw forbidden('ADMINS_ONLY', 'Only admins can send messages in this group');
  if (m.kind === 'dm') {
    const other = one(db, 'SELECT user_id FROM chat_members WHERE conversation_id = ? AND user_id != ?', convId, userId);
    if (other && blocked(db, userId, other.user_id)) throw forbidden('BLOCKED', "You can't message this player");
  }
}

/** A reply must answer a real message in the same chat (not a group notice). */
function replyTarget(db: DB, convId: number, replyTo?: number | null) {
  if (!replyTo) return null;
  const r = one(db, 'SELECT id FROM chat_messages WHERE id = ? AND conversation_id = ? AND event IS NULL', replyTo, convId);
  if (!r) throw badRequest('INVALID_REPLY', 'That message is not in this chat');
  return r.id as number;
}

/** Puts a message in the moderators' queue when it looks like a threat, abuse or a scam. */
function autoFlag(db: DB, messageId: number, convId: number, text: string, now: number) {
  const reasons = flagReasons(text);
  if (!reasons.length) return;
  run(db, "INSERT INTO chat_flags (message_id, conversation_id, reasons, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(message_id) DO UPDATE SET reasons = excluded.reasons, status = 'open'", messageId, convId, JSON.stringify(reasons), now);
  alertAdmins(db, 'chat_report', 'A chat message was flagged automatically', reasons.join(', '), '/admin/chat', now, 'chat');
}

function store(db: DB, userId: number, convId: number, body: string, mediaId: number | null, now: number, replyTo: number | null = null) {
  const id = tx(db, () => {
    const { id } = run(db, 'INSERT INTO chat_messages (conversation_id, user_id, body, media_id, reply_to, created_at) VALUES (?, ?, ?, ?, ?, ?)', convId, userId, body, mediaId, replyTo, now);
    run(db, 'UPDATE chat_conversations SET last_message_at = ? WHERE id = ?', now, convId);
    run(db, 'UPDATE chat_members SET last_read_id = ? WHERE conversation_id = ? AND user_id = ?', id, convId, userId);
    return id;
  });
  if (body) autoFlag(db, id, convId, body, now);
  const msg = { ...messageDTO(one(db, `${MSG_SELECT} WHERE m.id = ?`, id)!), reactions: [] as { emoji: string; users: number[] }[] };
  bus.publish('chat', { userIds: memberIds(db, convId), event: 'chat:message', payload: msg });
  alertMembers(db, convId, userId, body, msg.media?.kind ?? null, now);
  return msg;
}

/**
 * Phone alerts for a new message, for members who aren't in the app right now,
 * haven't muted the chat and haven't blocked the sender. One alert per chat
 * (newer ones replace it), with the text unless they hide previews.
 */
function alertMembers(db: DB, convId: number, fromId: number, body: string, media: 'image' | 'audio' | 'video' | null, now: number) {
  const c = one(db, 'SELECT kind, name FROM chat_conversations WHERE id = ?', convId);
  if (!c) return;
  const sender = nameOf(db, fromId);
  const rows = all(
    db,
    `SELECT user_id FROM chat_members WHERE conversation_id = ? AND user_id != ? AND (muted_until IS NULL OR muted_until <= ?)
      AND user_id NOT IN (SELECT user_id FROM chat_blocks WHERE blocked_id = ?)`,
    convId, fromId, now, fromId,
  );
  const text = body ? (body.length > 90 ? `${body.slice(0, 87)}…` : body) : media === 'image' ? '📷 Photo' : media === 'video' ? '🎬 Video' : '🎤 Voice note';
  for (const r of rows) {
    const to = r.user_id as number;
    if (isOnline(to)) continue;
    const preview = getPrefs(db, to).pushChatPreview ? text : 'New message';
    const n = c.kind === 'group'
      ? { title: c.name as string, body: `${sender}: ${preview}` }
      : { title: sender, body: preview };
    sendPush(db, to, { kind: 'chat', ...n, link: `/chat/${convId}`, tag: `chat-${convId}` }).catch(() => undefined);
  }
}

// ---------- mute, pin, archive (each member's own choice) ----------

export const MUTE_FOR = { '8h': 8 * 3600_000, '1w': 7 * 24 * 3600_000, always: 100 * 365 * 24 * 3600_000 } as const;
export const MAX_PINNED = 5;

export function setChatPrefs(
  db: DB, userId: number, convId: number,
  p: { mute?: keyof typeof MUTE_FOR | 'off'; pinned?: boolean; archived?: boolean }, now = Date.now(),
) {
  chatUser(db, userId, now);
  member(db, convId, userId);
  if (p.mute !== undefined) run(db, 'UPDATE chat_members SET muted_until = ? WHERE conversation_id = ? AND user_id = ?', p.mute === 'off' ? null : now + MUTE_FOR[p.mute], convId, userId);
  if (p.pinned !== undefined) {
    if (p.pinned) {
      const n = Number(one(db, 'SELECT COUNT(*) AS n FROM chat_members WHERE user_id = ? AND pinned_at IS NOT NULL AND conversation_id != ?', userId, convId)!.n);
      if (n >= MAX_PINNED) throw conflict('PIN_LIMIT', `You can pin up to ${MAX_PINNED} chats`);
    }
    run(db, 'UPDATE chat_members SET pinned_at = ? WHERE conversation_id = ? AND user_id = ?', p.pinned ? now : null, convId, userId);
  }
  // Archiving also unpins; it stays archived (quietly) until you open the archive and take it out.
  if (p.archived !== undefined) run(db, 'UPDATE chat_members SET archived = ?, pinned_at = CASE WHEN ? = 1 THEN NULL ELSE pinned_at END WHERE conversation_id = ? AND user_id = ?', p.archived ? 1 : 0, p.archived ? 1 : 0, convId, userId);
}

export function sendMessage(db: DB, userId: number, convId: number, raw: string, now = Date.now(), replyTo?: number | null) {
  const body = cleanBody(raw);
  if (!body) throw badRequest('EMPTY', 'Write a message');
  checkSend(db, userId, convId, body, now);
  return store(db, userId, convId, body, null, now, replyTarget(db, convId, replyTo));
}

// ---------- photos and voice notes ----------

export const MEDIA_LIMITS = { imageBytes: 600 * 1024, audioBytes: 1200 * 1024, audioMs: 60_000, perDay: 60, videoBytes: 9 * 1024 * 1024, videoMs: 31_000 };
/** Videos sent in chats disappear after 72 hours (to keep storage small). */
export const VIDEO_KEEP_MS = 72 * 3600_000;
/** A video container (MP4 or WebM) - the app says it's a video; the bytes must be a real container. */
export function videoMime(b: Buffer): string | null {
  if (b.length > 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'video/webm';
  if (b.length > 12 && b.toString('ascii', 4, 8) === 'ftyp') return 'video/mp4';
  return null;
}

/** What a file really is, from its first bytes (never the name or what the browser claims). */
export function sniffMedia(b: Buffer): { kind: 'image' | 'audio'; mime: string } | null {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { kind: 'image', mime: 'image/jpeg' };
  if (b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { kind: 'image', mime: 'image/png' };
  if (b.length > 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return { kind: 'image', mime: 'image/webp' };
  if (b.length > 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return { kind: 'audio', mime: 'audio/webm' }; // Android / Chrome recordings
  if (b.length > 4 && b.toString('ascii', 0, 4) === 'OggS') return { kind: 'audio', mime: 'audio/ogg' }; // Firefox
  if (b.length > 12 && b.toString('ascii', 4, 8) === 'ftyp') return { kind: 'audio', mime: 'audio/mp4' }; // iPhone recordings
  return null;
}

export function sendMedia(
  db: DB, userId: number, convId: number,
  input: { kind: 'image' | 'audio' | 'video'; data: string | Uint8Array; caption?: string; durationMs?: number; width?: number; height?: number; replyTo?: number | null },
  now = Date.now(),
) {
  const body = cleanBody(input.caption ?? '');
  checkSend(db, userId, convId, body, now, true);
  const replyTo = replyTarget(db, convId, input.replyTo);
  const today = Number(one(db, 'SELECT COUNT(*) AS n FROM chat_media WHERE uploader_id = ? AND created_at > ?', userId, now - DAY)!.n);
  if (today >= MEDIA_LIMITS.perDay) throw tooMany(`You can send up to ${MEDIA_LIMITS.perDay} photos and voice notes a day`);
  let bytes: Buffer;
  if (typeof input.data === 'string') {
    const b64 = input.data.replace(/^data:[a-z]+\/[a-z0-9.+-]+(;[a-z0-9=.+-]+)*;base64,/i, '');
    if (!/^[A-Za-z0-9+/=\s]+$/.test(b64)) throw badRequest('INVALID_FILE', 'That file could not be read');
    bytes = Buffer.from(b64, 'base64');
  } else bytes = Buffer.from(input.data);
  if (bytes.length < 12) throw badRequest('INVALID_FILE', 'That file could not be read');
  let real = sniffMedia(bytes);
  if (input.kind === 'video') {
    const vm = videoMime(bytes);
    if (!vm) throw badRequest('INVALID_FILE', 'Send an MP4 or WebM video');
    if (bytes.length > MEDIA_LIMITS.videoBytes) throw badRequest('TOO_BIG', 'That video is too big. Keep it under 30 seconds.');
    real = { kind: 'video' as never, mime: vm };
  } else if (!real || real.kind !== input.kind) {
    throw badRequest('INVALID_FILE', input.kind === 'image' ? 'Send a JPG, PNG or WebP photo' : 'That voice note could not be read');
  }
  const kind = input.kind;
  const max = kind === 'image' ? MEDIA_LIMITS.imageBytes : kind === 'audio' ? MEDIA_LIMITS.audioBytes : MEDIA_LIMITS.videoBytes;
  if (bytes.length > max) throw badRequest('TOO_BIG', kind === 'image' ? 'That photo is too big' : 'That voice note is too long');
  const durationMs = kind === 'image' ? null : Math.max(0, Math.min(kind === 'video' ? MEDIA_LIMITS.videoMs : MEDIA_LIMITS.audioMs, Math.round(input.durationMs ?? 0)));
  const dim = (n?: number) => (kind !== 'audio' && n && n > 0 && n <= 4096 ? Math.round(n) : null);
  const { id: mediaId } = run(
    db,
    'INSERT INTO chat_media (conversation_id, uploader_id, kind, mime, data, size, duration_ms, width, height, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    convId, userId, kind, real!.mime, bytes, bytes.length, durationMs, dim(input.width), dim(input.height), now, kind === 'video' ? now + VIDEO_KEEP_MS : null,
  );
  return store(db, userId, convId, body, mediaId, now, replyTo);
}

/** The file, for a member of that chat (not once its message is deleted). */
export function getMedia(db: DB, userId: number, mediaId: number) {
  const md = one(db, 'SELECT md.*, m.deleted_at FROM chat_media md JOIN chat_messages m ON m.media_id = md.id WHERE md.id = ?', mediaId);
  if (!md || md.deleted_at) throw notFound('Not found');
  member(db, md.conversation_id, userId);
  if (md.expires_at && (md.expires_at as number) <= Date.now()) throw notFound('This video has expired');
  return { mime: md.mime as string, data: md.data as Uint8Array };
}

/** Expired chat videos: the file is deleted (the message stays, saying the video expired). */
export function pruneChatVideos(db: DB, now = Date.now()) {
  run(db, "UPDATE chat_media SET data = X'', size = 0 WHERE kind = 'video' AND expires_at IS NOT NULL AND expires_at <= ? AND size > 0", now);
}

/** The file for moderators (CEO and Directors), even if the player deleted it. */
export function staffMedia(db: DB, mediaId: number) {
  const md = one(db, 'SELECT mime, data FROM chat_media WHERE id = ?', mediaId);
  if (!md) throw notFound('Not found');
  return { mime: md.mime as string, data: md.data as Uint8Array };
}

export const EDIT_WINDOW_MS = 15 * 60_000;

/** Change your own message within 15 minutes. Every earlier version is kept for moderators. */
export function editMessage(db: DB, userId: number, messageId: number, raw: string, now = Date.now()) {
  const msg = one(db, 'SELECT * FROM chat_messages WHERE id = ?', messageId);
  if (!msg || msg.deleted_at || msg.event) throw notFound('Message not found');
  if (msg.user_id !== userId) throw forbidden('NOT_ALLOWED', 'You can only edit your own messages');
  if (now - msg.created_at > EDIT_WINDOW_MS) throw conflict('TOO_LATE', 'Messages can be edited for 15 minutes after sending');
  const body = cleanBody(raw);
  if (!body && !msg.media_id) throw badRequest('EMPTY', 'Write a message');
  if (body.length > CHAT_LIMITS.body) throw badRequest('TOO_LONG', `Messages can be up to ${CHAT_LIMITS.body} characters`);
  const m = member(db, msg.conversation_id, userId);
  const u = chatUser(db, userId, now);
  if (isNewAccount(u.created_at as number, getSettings(db).chatNewAccountMinutes, now) && LINK.test(body)) {
    throw forbidden('NEW_ACCOUNT', 'New accounts can send links after their first hour.');
  }
  if (body === msg.body) return;
  tx(db, () => {
    run(db, 'INSERT INTO chat_message_edits (message_id, body, edited_at) VALUES (?, ?, ?)', messageId, msg.body, now);
    run(db, 'UPDATE chat_messages SET body = ?, edited_at = ? WHERE id = ?', body, now, messageId);
  });
  if (body) autoFlag(db, messageId, msg.conversation_id, body, now);
  bus.publish('chat', { userIds: memberIds(db, m.conversation_id), event: 'chat:edited', payload: { id: messageId, conversationId: msg.conversation_id, body } });
}

/** One reaction per person per message; the same emoji again (or null) takes it back. */
export function reactToMessage(db: DB, userId: number, messageId: number, emoji: string | null, now = Date.now()) {
  chatUser(db, userId, now);
  const msg = one(db, 'SELECT * FROM chat_messages WHERE id = ?', messageId);
  if (!msg || msg.deleted_at || msg.event) throw notFound('Message not found');
  member(db, msg.conversation_id, userId);
  if (emoji !== null && !REACTIONS.includes(emoji)) throw badRequest('INVALID_REACTION', 'Pick one of the reactions');
  const had = one(db, 'SELECT emoji FROM chat_reactions WHERE message_id = ? AND user_id = ?', messageId, userId);
  if (!emoji || had?.emoji === emoji) run(db, 'DELETE FROM chat_reactions WHERE message_id = ? AND user_id = ?', messageId, userId);
  else run(db, 'INSERT INTO chat_reactions (message_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(message_id, user_id) DO UPDATE SET emoji = excluded.emoji, created_at = excluded.created_at', messageId, userId, emoji, now);
  const reactions = reactionsFor(db, [messageId]).get(messageId) ?? [];
  bus.publish('chat', { userIds: memberIds(db, msg.conversation_id), event: 'chat:reaction', payload: { id: messageId, conversationId: msg.conversation_id, reactions } });
  return reactions;
}

/** Your own message, or any message in a group you run. */
export function deleteMessage(db: DB, userId: number, messageId: number, now = Date.now()) {
  const msg = one(db, 'SELECT * FROM chat_messages WHERE id = ?', messageId);
  if (!msg || msg.deleted_at || msg.event) throw notFound('Message not found');
  const me = member(db, msg.conversation_id, userId);
  if (msg.user_id !== userId && !canModerate(me)) throw forbidden('NOT_ALLOWED', 'You can only delete your own messages');
  run(db, 'UPDATE chat_messages SET deleted_at = ?, deleted_by = ? WHERE id = ?', now, userId, messageId);
  bus.publish('chat', { userIds: memberIds(db, msg.conversation_id), event: 'chat:deleted', payload: { id: messageId, conversationId: msg.conversation_id } });
}

// ---------- blocking and reporting ----------

export function blockPlayer(db: DB, userId: number, targetId: number, ip: string | null, now = Date.now()) {
  if (targetId === userId) throw badRequest('SELF', "You can't block yourself");
  if (!one(db, 'SELECT 1 AS x FROM users WHERE id = ?', targetId)) throw notFound('Player not found');
  run(db, 'INSERT OR IGNORE INTO chat_blocks (user_id, blocked_id, created_at) VALUES (?, ?, ?)', userId, targetId, now);
  audit(db, userId, 'chat_blocked', { blockedId: targetId }, ip, now);
}
export function unblockPlayer(db: DB, userId: number, targetId: number) {
  run(db, 'DELETE FROM chat_blocks WHERE user_id = ? AND blocked_id = ?', userId, targetId);
}
export function myBlocks(db: DB, userId: number) {
  return all(db, 'SELECT u.id, u.username, u.avatar FROM chat_blocks b JOIN users u ON u.id = b.blocked_id WHERE b.user_id = ? ORDER BY b.created_at DESC', userId)
    .map((u) => ({ id: u.id as number, username: u.username as string | null, avatar: avatarOf(u.id, u.avatar) }));
}

export function reportMessage(db: DB, userId: number, messageId: number, reason: string, ip: string | null, now = Date.now()) {
  const msg = one(db, 'SELECT * FROM chat_messages WHERE id = ?', messageId);
  if (!msg || msg.event) throw notFound('Message not found');
  member(db, msg.conversation_id, userId);
  if (msg.user_id === userId) throw badRequest('SELF', "You can't report your own message");
  const why = reason.trim().slice(0, 300);
  if (why.length < 3) throw badRequest('REASON', 'Say what is wrong (3+ characters)');
  run(db, 'INSERT OR IGNORE INTO chat_reports (message_id, conversation_id, reporter_id, reason, created_at) VALUES (?, ?, ?, ?, ?)', messageId, msg.conversation_id, userId, why, now);
  audit(db, userId, 'chat_reported', { messageId, conversationId: msg.conversation_id }, ip, now);
  alertAdmins(db, 'chat_report', 'A chat message was reported', `Reason: ${why.slice(0, 120)}`, '/admin/chat', now, 'chat');
}

export function unreadTotal(db: DB, userId: number, now = Date.now()) {
  return Number(
    one(
      db,
      `SELECT COUNT(*) AS n FROM chat_messages msg JOIN chat_members m ON m.conversation_id = msg.conversation_id AND m.user_id = ?
        WHERE msg.id > m.last_read_id AND msg.user_id != ? AND msg.deleted_at IS NULL AND msg.event IS NULL
          AND (m.muted_until IS NULL OR m.muted_until <= ?) AND m.archived = 0
          AND msg.user_id NOT IN (SELECT blocked_id FROM chat_blocks WHERE user_id = ?)`,
      userId, userId, now, userId,
    )!.n,
  );
}

// ---------- staff (CEO and Directors) ----------

/** Conversations, newest first; optionally those a username is in, or groups by name. */
export function staffConversations(db: DB, q: string | undefined, page: number) {
  const term = (q ?? '').trim();
  const like = `%${term.replace(/[%_\\]/g, (c) => '\\' + c)}%`;
  const where = term
    ? `WHERE c.name LIKE ? ESCAPE '\\' OR c.id IN (SELECT m.conversation_id FROM chat_members m JOIN users u ON u.id = m.user_id WHERE u.username LIKE ? ESCAPE '\\' OR u.phone LIKE ?)`
    : '';
  const params = term ? [like, like, `%${term.replace(/\D/g, '').replace(/^0/, '') || '#'}%`] : [];
  return all(db, `SELECT c.* FROM chat_conversations c ${where} ORDER BY COALESCE(c.last_message_at, c.created_at) DESC LIMIT 30 OFFSET ?`, ...params, (page - 1) * 30).map((c) => ({
    id: c.id as number,
    kind: c.kind as string,
    name: c.name as string | null,
    members: all(db, 'SELECT u.id, u.username FROM chat_members m JOIN users u ON u.id = m.user_id WHERE m.conversation_id = ? LIMIT 6', c.id).map((u) => u.username ?? `#${u.id}`),
    memberCount: Number(one(db, 'SELECT COUNT(*) AS n FROM chat_members WHERE conversation_id = ?', c.id)!.n),
    messages: Number(one(db, 'SELECT COUNT(*) AS n FROM chat_messages WHERE conversation_id = ?', c.id)!.n),
    openReports: Number(one(db, "SELECT COUNT(*) AS n FROM chat_reports WHERE conversation_id = ? AND status = 'open'", c.id)!.n),
    lastAt: (c.last_message_at ?? c.created_at) as number,
  }));
}

/** Reads a whole conversation as staff. Always audited: who read which chat, and when. */
export function staffReadConversation(db: DB, adminId: number, convId: number, ip: string | null, now = Date.now()) {
  const c = one(db, 'SELECT * FROM chat_conversations WHERE id = ?', convId);
  if (!c) throw notFound('Chat not found');
  audit(db, adminId, 'chat_viewed', { conversationId: convId }, ip, now);
  const members = all(db, 'SELECT u.id, u.username, u.phone, m.role, m.joined_at FROM chat_members m JOIN users u ON u.id = m.user_id WHERE m.conversation_id = ?', convId)
    .map((u) => ({ id: u.id as number, username: u.username as string | null, role: u.role as string, joinedAt: u.joined_at as number }));
  const msgs = all(db, `${MSG_SELECT} WHERE m.conversation_id = ? ORDER BY m.id DESC LIMIT 300`, convId).reverse().map((m) => messageDTO(m, true));
  const reported = new Set(all(db, "SELECT message_id FROM chat_reports WHERE conversation_id = ? AND status = 'open'", convId).map((r) => r.message_id as number));
  const flagged = new Map(all(db, "SELECT message_id, reasons FROM chat_flags WHERE conversation_id = ? AND status = 'open'", convId).map((r) => [r.message_id as number, JSON.parse(r.reasons) as string[]]));
  const edits = new Map<number, { body: string; at: number }[]>();
  for (const e of all(db, 'SELECT e.message_id, e.body, e.edited_at FROM chat_message_edits e JOIN chat_messages m ON m.id = e.message_id WHERE m.conversation_id = ? ORDER BY e.id', convId)) {
    const l = edits.get(e.message_id) ?? [];
    l.push({ body: e.body as string, at: e.edited_at as number });
    edits.set(e.message_id, l);
  }
  return {
    id: c.id as number, kind: c.kind as string, name: c.name as string | null, description: (c.description ?? null) as string | null, photoMediaId: (c.photo_media_id ?? null) as number | null,
    members,
    messages: msgs.map((m) => ({
      ...m,
      event: m.event ? eventText(m.event, m.username) : null,
      reported: reported.has(m.id), flags: flagged.get(m.id) ?? [], earlier: edits.get(m.id) ?? [],
    })),
  };
}

export function staffReports(db: DB, status: 'open' | 'closed') {
  return all(
    db,
    `SELECT r.*, m.body, m.user_id AS author_id, m.deleted_at, a.username AS author, p.username AS reporter, c.kind, c.name
       FROM chat_reports r JOIN chat_messages m ON m.id = r.message_id JOIN users a ON a.id = m.user_id JOIN users p ON p.id = r.reporter_id
       JOIN chat_conversations c ON c.id = r.conversation_id
      WHERE r.status = ? ORDER BY r.id DESC LIMIT 100`,
    status,
  ).map((r) => ({
    id: r.id as number, messageId: r.message_id as number, conversationId: r.conversation_id as number, reason: r.reason as string,
    body: r.body as string, deleted: !!r.deleted_at, authorId: r.author_id as number, author: r.author as string | null, reporter: r.reporter as string | null,
    where: r.kind === 'group' ? `Group: ${r.name}` : 'Private chat', createdAt: r.created_at as number, outcome: r.outcome as string | null,
  }));
}

/** Messages flagged automatically (threats, abuse, money or crypto requests). */
export function staffFlags(db: DB, status: 'open' | 'closed') {
  return all(
    db,
    `SELECT f.*, m.body, m.user_id AS author_id, m.deleted_at, a.username AS author, c.kind, c.name
       FROM chat_flags f JOIN chat_messages m ON m.id = f.message_id JOIN users a ON a.id = m.user_id JOIN chat_conversations c ON c.id = f.conversation_id
      WHERE f.status = ? ORDER BY f.created_at DESC LIMIT 100`,
    status,
  ).map((f) => ({
    messageId: f.message_id as number, conversationId: f.conversation_id as number, reasons: JSON.parse(f.reasons) as string[], body: f.body as string,
    deleted: !!f.deleted_at, authorId: f.author_id as number, author: f.author as string | null,
    where: f.kind === 'group' ? `Group: ${f.name}` : 'Private chat', createdAt: f.created_at as number, outcome: (f.outcome ?? null) as string | null,
  }));
}

export function staffCloseFlag(db: DB, adminId: number, messageId: number, outcome: string, ip: string | null, now = Date.now()) {
  const r = run(db, "UPDATE chat_flags SET status = 'closed', outcome = ?, resolved_by = ?, resolved_at = ? WHERE message_id = ? AND status = 'open'", outcome, adminId, now, messageId);
  if (!r.changes) throw notFound('Flag not found or already closed');
  audit(db, adminId, 'chat_flag_closed', { messageId, outcome }, ip, now);
}

export function staffDeleteMessage(db: DB, adminId: number, messageId: number, ip: string | null, now = Date.now()) {
  const msg = one(db, 'SELECT * FROM chat_messages WHERE id = ?', messageId);
  if (!msg) throw notFound('Message not found');
  if (!msg.deleted_at) run(db, 'UPDATE chat_messages SET deleted_at = ?, deleted_by = ? WHERE id = ?', now, adminId, messageId);
  bus.publish('chat', { userIds: memberIds(db, msg.conversation_id), event: 'chat:deleted', payload: { id: messageId, conversationId: msg.conversation_id } });
  audit(db, adminId, 'chat_message_removed', { messageId, conversationId: msg.conversation_id, authorId: msg.user_id }, ip, now);
}

export function staffBan(db: DB, adminId: number, userId: number, days: number, reason: string, ip: string | null, now = Date.now()) {
  if (!one(db, 'SELECT 1 AS x FROM users WHERE id = ?', userId)) throw notFound('Player not found');
  const until = days > 0 ? now + days * DAY : null;
  run(db, 'UPDATE users SET chat_banned_until = ?, chat_ban_reason = ? WHERE id = ?', until, until ? reason : null, userId);
  if (until) notify(db, userId, { kind: 'system', title: 'You are paused from chat', body: `For ${days} day${days === 1 ? '' : 's'}: ${reason}`, link: '/chat' }, now);
  audit(db, adminId, until ? 'chat_banned' : 'chat_unbanned', { userId, days, reason }, ip, now);
}

export function staffCloseReport(db: DB, adminId: number, id: number, outcome: string, ip: string | null, now = Date.now()) {
  const r = one(db, "SELECT * FROM chat_reports WHERE id = ? AND status = 'open'", id);
  if (!r) throw notFound('Report not found or already closed');
  // Closing one closes every open report on the same message.
  run(db, "UPDATE chat_reports SET status = 'closed', outcome = ?, resolved_by = ?, resolved_at = ? WHERE message_id = ? AND status = 'open'", outcome, adminId, now, r.message_id);
  for (const rep of all(db, 'SELECT DISTINCT reporter_id FROM chat_reports WHERE message_id = ?', r.message_id)) {
    notify(db, rep.reporter_id, { kind: 'system', title: 'Thanks for your report', body: `We looked at the message you reported: ${outcome}`, link: '/chat' }, now);
  }
  audit(db, adminId, 'chat_report_closed', { reportId: id, messageId: r.message_id, outcome }, ip, now);
}
