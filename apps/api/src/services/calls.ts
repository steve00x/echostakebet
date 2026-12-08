// Voice calls between players who already chat privately. The audio goes
// directly between the two phones (WebRTC); the server only sets the call up,
// passes the connection messages between the two, and keeps a record.
//
// Safety (calls can't be read like messages, and are never recorded):
//  - only between two players who already have a private chat;
//  - blocking either way stops calls; chat bans apply;
//  - brand-new accounts (settings.callsMinAccountHours) must ask first; the other person allows it;
//  - a few calls per hour at most; a player already on a call is busy;
//  - either side can report a call afterwards: it goes straight to moderators.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { all, one, run, tx, type DB, type Row } from '../db.ts';
import { badRequest, conflict, forbidden, notFound, tooMany } from '../lib/errors.ts';
import { bus } from '../lib/events.ts';
import { avatarOf } from '../../../../packages/shared/avatars.ts';
import { getSettings } from './settings.ts';
import { audit } from './users.ts';
import { notify } from './notifications.ts';
import { alertAdmins } from './admin-alerts.ts';
import { blocked, callPermit, chatUser, postEvent } from './chat.ts';
import { sendPush } from './push.ts';

/** How long a call rings before it's a missed call. */
export const RING_MS = 35_000;
export const CALLS_PER_HOUR = 15;
/** Calls nobody hung up (both phones lost) are closed after this. */
const MAX_CALL_MS = 3 * 3600_000;

/** How long relay credentials handed to a phone stay valid. */
export const TURN_TTL_S = 6 * 3600;

/**
 * Connection helpers for WebRTC. Free public STUN servers work for most
 * connections. A TURN relay (for networks that block direct connections) is
 * added through the environment, without code changes:
 *  - TURN_URLS + TURN_SECRET (recommended, coturn "use-auth-secret"): each
 *    player gets temporary credentials that expire, so nobody can reuse them;
 *  - or TURN_URLS + TURN_USERNAME + TURN_CREDENTIAL (one fixed login).
 * Phones try a direct connection first and only use the relay when needed.
 */
export function iceServers(userId = 0, now = Date.now()) {
  const list: { urls: string[]; username?: string; credential?: string }[] = [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
  ];
  const urls = (process.env.TURN_URLS ?? '').split(',').map((u) => u.trim()).filter(Boolean);
  if (!urls.length) return list;
  const secret = process.env.TURN_SECRET;
  if (secret) {
    // coturn's REST-API scheme: username = "<expiry unix time>:<player>", password = HMAC-SHA1(secret, username).
    const username = `${Math.floor(now / 1000) + TURN_TTL_S}:${userId}`;
    list.push({ urls, username, credential: createHmac('sha1', secret).update(username).digest('base64') });
  } else if (process.env.TURN_USERNAME && process.env.TURN_CREDENTIAL) {
    list.push({ urls, username: process.env.TURN_USERNAME, credential: process.env.TURN_CREDENTIAL });
  }
  return list;
}

function person(db: DB, id: number) {
  const u = one(db, 'SELECT id, username, avatar FROM users WHERE id = ?', id)!;
  return { id: u.id as number, username: (u.username ?? 'Player') as string, avatar: avatarOf(u.id, u.avatar) };
}

export function callDTO(db: DB, c: Row) {
  return {
    id: c.id as number,
    conversationId: c.conversation_id as number,
    status: c.status as 'ringing' | 'active' | 'ended' | 'missed' | 'declined',
    video: c.video === 1,
    caller: person(db, c.caller_id as number),
    callee: person(db, c.callee_id as number),
    startedAt: c.started_at as number,
    answeredAt: (c.answered_at ?? null) as number | null,
    endedAt: (c.ended_at ?? null) as number | null,
  };
}

const getCall = (db: DB, id: number) => one(db, 'SELECT * FROM chat_calls WHERE id = ?', id);
const live = (db: DB, userId: number, now: number) =>
  one(
    db,
    "SELECT * FROM chat_calls WHERE (caller_id = ? OR callee_id = ?) AND ((status = 'ringing' AND started_at > ?) OR (status = 'active' AND started_at > ?)) ORDER BY id DESC LIMIT 1",
    userId, userId, now - RING_MS, now - MAX_CALL_MS,
  );

/** In a group call right now (phones in one check in every few seconds). */
const inGroupCall = (db: DB, userId: number, now: number) =>
  !!one(db, "SELECT 1 FROM chat_group_call_members gm JOIN chat_group_calls c ON c.id = gm.call_id WHERE gm.user_id = ? AND gm.state = 'joined' AND c.status = 'active' AND gm.seen_at > ? LIMIT 1", userId, now - 45_000);

/** Start a call in a private chat. */
export function startCall(db: DB, callerId: number, convId: number, now = Date.now(), video = false) {
  const s = getSettings(db);
  if (!s.callsEnabled) throw forbidden('CALLS_OFF', 'Calls are switched off right now.');
  const me = chatUser(db, callerId, now);
  const conv = one(db, "SELECT c.id FROM chat_conversations c JOIN chat_members m ON m.conversation_id = c.id AND m.user_id = ? WHERE c.id = ? AND c.kind = 'dm'", callerId, convId);
  if (!conv) throw notFound('You can only call someone you already chat with privately');
  const other = one(
    db,
    'SELECT u.id, u.username, u.chat_accepted_at FROM chat_members m JOIN users u ON u.id = m.user_id WHERE m.conversation_id = ? AND m.user_id != ? AND u.deleted_at IS NULL AND u.suspended_at IS NULL',
    convId, callerId,
  );
  if (!other) throw notFound('Player not found');
  if (!other.username || !other.chat_accepted_at) throw conflict('NOT_ON_CHAT', "They haven't joined chat yet, so they can't take calls.");
  if (blocked(db, callerId, other.id)) throw forbidden('BLOCKED', "You can't call this player");
  if (callPermit(db, convId, callerId, other.id as number, now).needed) {
    throw forbidden('CALL_PERMISSION', `New accounts need permission to call for the first ${s.callsMinAccountHours} hours. Ask ${other.username} to allow calls.`);
  }
  const recent = Number(one(db, 'SELECT COUNT(*) AS n FROM chat_calls WHERE caller_id = ? AND started_at > ?', callerId, now - 3600_000)!.n);
  if (recent >= CALLS_PER_HOUR) throw tooMany('You have made a lot of calls. Try again a bit later.');
  return tx(db, () => {
    if (live(db, callerId, now)) throw conflict('IN_CALL', 'You are already on a call');
    if (live(db, other.id as number, now)) throw conflict('BUSY', `${other.username} is on another call`);
    if (inGroupCall(db, callerId, now)) throw conflict('IN_CALL', 'You are already on a call');
    if (inGroupCall(db, other.id as number, now)) throw conflict('BUSY', `${other.username} is on another call`);
    const token = randomBytes(16).toString('hex');
    const { id } = run(db, "INSERT INTO chat_calls (conversation_id, caller_id, callee_id, status, started_at, video, push_token) VALUES (?, ?, ?, 'ringing', ?, ?, ?)", convId, callerId, other.id, now, video ? 1 : 0, token);
    const call = callDTO(db, getCall(db, id)!);
    bus.publish('call', { userIds: [other.id as number], event: 'call:incoming', payload: call });
    // Their phone rings even when the app is closed (as a notification).
    // A heads-up call alert with Answer and Decline, sent as urgent and short-lived (it's useless after the ring).
    sendPush(db, other.id as number, {
      kind: 'chat', title: video ? `📹 ${me.username} is video calling you` : `📞 ${me.username} is calling you`, body: 'EchoStake call · tap Answer',
      link: `/chat/${convId}?call=${id}`, tag: `call-${id}`, urgent: true, ttl: Math.ceil(RING_MS / 1000),
      extra: { type: 'call', callId: id, token, video },
    }).catch(() => undefined);
    return { call, ice: iceServers(callerId, now) };
  });
}

/** The DM and the other person, for call requests. */
function dmOther(db: DB, userId: number, convId: number) {
  chatUser(db, userId);
  const conv = one(db, "SELECT c.id FROM chat_conversations c JOIN chat_members m ON m.conversation_id = c.id AND m.user_id = ? WHERE c.id = ? AND c.kind = 'dm'", userId, convId);
  if (!conv) throw notFound('Chat not found');
  const other = one(db, 'SELECT u.id, u.username FROM chat_members m JOIN users u ON u.id = m.user_id WHERE m.conversation_id = ? AND m.user_id != ? AND u.deleted_at IS NULL', convId, userId);
  if (!other) throw notFound('Player not found');
  if (blocked(db, userId, other.id as number)) throw forbidden('BLOCKED', "You can't call this player");
  return other;
}

/** A new account asks the other person for permission to call (once; again a day after "not now"). */
export function requestCallPermission(db: DB, userId: number, convId: number, now = Date.now()) {
  const other = dmOther(db, userId, convId);
  const p = callPermit(db, convId, userId, other.id as number, now);
  if (!p.needed) return { state: 'allowed' as const };
  if (p.state === 'pending') return { state: 'pending' as const };
  if (p.state === 'declined' && p.declinedAt && now - p.declinedAt < 24 * 3600_000) {
    throw tooMany(`${other.username} said not now. You can ask again tomorrow.`);
  }
  run(db, `INSERT INTO chat_call_permits (conversation_id, requester_id, status, created_at) VALUES (?, ?, 'pending', ?)
    ON CONFLICT (conversation_id, requester_id) DO UPDATE SET status = 'pending', created_at = excluded.created_at, decided_at = NULL`, convId, userId, now);
  postEvent(db, convId, userId, { type: 'call_request' }, now);
  const me = one(db, 'SELECT username FROM users WHERE id = ?', userId);
  sendPush(db, other.id as number, { kind: 'chat', title: `📞 ${me?.username ?? 'A player'} wants to call you`, body: 'Open the chat to allow calls', link: `/chat/${convId}`, tag: `call-permit-${convId}` }).catch(() => undefined);
  return { state: 'pending' as const };
}

/** The other person allows calls from the new account, or says not now. */
export function answerCallPermission(db: DB, userId: number, convId: number, allow: boolean, now = Date.now()) {
  const other = dmOther(db, userId, convId);
  const r = run(db, "UPDATE chat_call_permits SET status = ?, decided_at = ? WHERE conversation_id = ? AND requester_id = ? AND status = 'pending'", allow ? 'allowed' : 'declined', now, convId, other.id);
  if (!r.changes) throw notFound('There is no call request to answer');
  postEvent(db, convId, userId, { type: 'call_permit', allowed: allow }, now);
  if (allow) {
    const me = one(db, 'SELECT username FROM users WHERE id = ?', userId);
    sendPush(db, other.id as number, { kind: 'chat', title: `${me?.username ?? 'They'} allowed calls`, body: 'You can call them now', link: `/chat/${convId}`, tag: `call-permit-${convId}` }).catch(() => undefined);
  }
  return { state: allow ? ('allowed' as const) : ('declined' as const) };
}

function participant(db: DB, userId: number, callId: number) {
  const c = getCall(db, callId);
  if (!c || (c.caller_id !== userId && c.callee_id !== userId)) throw notFound('Call not found');
  return c;
}

export function answerCall(db: DB, userId: number, callId: number, now = Date.now()) {
  const c = participant(db, userId, callId);
  if (c.callee_id !== userId) throw forbidden('NOT_YOURS', 'Only the person being called can answer');
  if (c.status !== 'ringing' || now - (c.started_at as number) > RING_MS) throw conflict('NOT_RINGING', 'This call has ended');
  run(db, "UPDATE chat_calls SET status = 'active', answered_at = ? WHERE id = ?", now, callId);
  const call = callDTO(db, getCall(db, callId)!);
  bus.publish('call', { userIds: [c.caller_id as number], event: 'call:answered', payload: call });
  return { call, ice: iceServers(userId, now) };
}

function finish(db: DB, c: Row, status: 'ended' | 'missed' | 'declined', by: number | null, now: number) {
  const changed = run(db, "UPDATE chat_calls SET status = ?, ended_at = ? WHERE id = ? AND status IN ('ringing', 'active')", status, now, c.id);
  if (!Number(changed.changes)) return;
  const seconds = status === 'ended' && c.answered_at ? Math.max(0, Math.round((now - (c.answered_at as number)) / 1000)) : undefined;
  postEvent(db, c.conversation_id as number, c.caller_id as number, { type: 'call', status, ...(seconds !== undefined ? { seconds } : {}), ...(c.video === 1 ? { video: true } : {}) }, now);
  const call = callDTO(db, getCall(db, c.id as number)!);
  const others = [c.caller_id as number, c.callee_id as number].filter((id) => id !== by);
  bus.publish('call', { userIds: others, event: 'call:ended', payload: call });
  if (status === 'missed') {
    // Replace the ringing call alert on their phone with a missed-call one.
    sendPush(db, c.callee_id as number, {
      kind: 'chat', title: `Missed ${call.video ? 'video ' : ''}call from ${call.caller.username}`, body: 'Tap to open the chat and call back',
      link: `/chat/${c.conversation_id}`, tag: `call-${c.id}`, extra: { type: 'call-end', callId: c.id },
    }).catch(() => undefined);
  }
  if (status === 'missed') notify(db, c.callee_id as number, { kind: 'system', title: `Missed ${call.video ? 'video ' : ''}call from ${call.caller.username}`, body: 'Open the chat to call back.', link: `/chat/${c.conversation_id}` }, now);
}

/** Hang up (or cancel while it's still ringing). */
export function endCall(db: DB, userId: number, callId: number, now = Date.now()) {
  const c = participant(db, userId, callId);
  if (c.status === 'ringing') finish(db, c, c.callee_id === userId ? 'declined' : 'missed', userId, now);
  else if (c.status === 'active') finish(db, c, 'ended', userId, now);
  return callDTO(db, getCall(db, callId)!);
}

/** "Decline" tapped on the phone's call alert (no login: the call's one-time secret proves it's the callee's alert). */
export function declineFromAlert(db: DB, callId: number, token: string, now = Date.now()) {
  const c = getCall(db, callId);
  const ok = !!c?.push_token && token.length === (c.push_token as string).length && timingSafeEqual(Buffer.from(token), Buffer.from(c.push_token as string));
  if (!c || !ok) throw notFound('Call not found');
  if (c.status === 'ringing') finish(db, c, 'declined', c.callee_id as number, now);
}

/** Unanswered calls become missed; forgotten calls are closed. Run every second. */
export function callsTick(db: DB, now = Date.now()) {
  for (const c of all(db, "SELECT * FROM chat_calls WHERE status = 'ringing' AND started_at <= ?", now - RING_MS)) finish(db, c, 'missed', null, now);
  for (const c of all(db, "SELECT * FROM chat_calls WHERE status = 'active' AND started_at <= ?", now - MAX_CALL_MS)) finish(db, c, 'ended', null, now);
}

/** Who should get this connection message (null: not allowed). */
export function relayTarget(db: DB, userId: number, callId: number): number | null {
  const c = getCall(db, callId);
  if (!c || (c.status !== 'ringing' && c.status !== 'active')) return null;
  if (c.caller_id === userId) return c.callee_id as number;
  if (c.callee_id === userId) return c.caller_id as number;
  return null;
}

/** A voice call switched to video part-way (so its chat notice says "Video call"). */
export function markCallVideo(db: DB, userId: number, callId: number) {
  const c = participant(db, userId, callId);
  if (c.status !== 'active') throw conflict('NOT_ACTIVE', 'The call is not connected');
  run(db, 'UPDATE chat_calls SET video = 1 WHERE id = ?', callId);
  return { ok: true };
}

/** A call ringing for me, or my call in progress (e.g. after opening the app from the notification). */
export function currentCall(db: DB, userId: number, now = Date.now()) {
  const c = live(db, userId, now);
  return { call: c ? callDTO(db, c) : null, ice: iceServers(userId, now) };
}

/** Report a call to the moderators (calls aren't recorded, so the report is what they act on). */
export function reportCall(db: DB, userId: number, callId: number, reason: string, ip: string | null, now = Date.now()) {
  const c = participant(db, userId, callId);
  const text = reason.trim();
  if (text.length < 3) throw badRequest('REASON', 'Say briefly what happened');
  run(db, 'UPDATE chat_calls SET reported_by = ?, report_reason = ? WHERE id = ?', userId, text.slice(0, 300), callId);
  audit(db, userId, 'call_reported', { callId, reason: text.slice(0, 300) }, ip, now);
  const other = c.caller_id === userId ? c.callee_id : c.caller_id;
  alertAdmins(db, 'chat_report', 'A voice call was reported', `Call #${callId} with player #${other}: ${text.slice(0, 120)}`, '/admin/chat', now, 'chat');
}
