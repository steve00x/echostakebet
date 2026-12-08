// Group voice calls: up to 8 people in a group chat talk together. Each phone
// connects directly to each of the others (WebRTC); the server rings the group,
// keeps the list of who is in the call, and passes connection messages only
// between people who are both in it. Calls are never recorded.
//
// Rules (on top of the 1-to-1 call rules):
//  - only members of the group; blocks either way keep two people out of the same call;
//  - members who muted the group, are on another call, or haven't joined chat aren't rung;
//  - at most 8 people in the call at once (more can join as others leave). Bigger calls
//    need a media server (one upload per phone instead of one per person);
//  - phones check in every few seconds; a phone that goes quiet is taken out of the call;
//  - the call ends when the last person leaves.
import { all, one, run, tx, type DB, type Row } from '../db.ts';
import { conflict, forbidden, notFound, tooMany } from '../lib/errors.ts';
import { bus } from '../lib/events.ts';
import { avatarOf } from '../../../../packages/shared/avatars.ts';
import { getSettings } from './settings.ts';
import { blocked, chatUser, postEvent } from './chat.ts';
import { sendPush } from './push.ts';
import { iceServers, RING_MS } from './calls.ts';

/** Most people talking in one group call (each phone sends its voice to every other one). */
export const GROUP_CALL_MAX = 8;
export const GROUP_CALLS_PER_HOUR = 10;
/** How many members one call rings at most (the rest can join from the chat). */
const RING_LIMIT = 50;
/** A phone in the call that hasn't checked in for this long has dropped out. */
export const GROUP_SEEN_MS = 45_000;
const MAX_CALL_MS = 3 * 3600_000;

type Person = { id: number; username: string; avatar: string };
const person = (u: Row): Person => ({ id: u.id as number, username: (u.username ?? 'Player') as string, avatar: avatarOf(u.id, u.avatar) });

export function groupCallDTO(db: DB, c: Row) {
  const conv = one(db, 'SELECT name FROM chat_conversations WHERE id = ?', c.conversation_id);
  const starter = one(db, 'SELECT id, username, avatar FROM users WHERE id = ?', c.started_by)!;
  const people = all(
    db,
    `SELECT u.id, u.username, u.avatar, gm.state FROM chat_group_call_members gm JOIN users u ON u.id = gm.user_id
      WHERE gm.call_id = ? AND gm.state IN ('joined', 'ringing') ORDER BY gm.state = 'ringing', gm.joined_at, gm.rung_at`,
    c.id,
  );
  return {
    id: c.id as number,
    conversationId: c.conversation_id as number,
    group: (conv?.name ?? 'Group') as string,
    status: c.status as 'active' | 'ended',
    startedBy: person(starter),
    startedAt: c.started_at as number,
    endedAt: (c.ended_at ?? null) as number | null,
    max: GROUP_CALL_MAX,
    people: people.map((p) => ({ ...person(p), state: p.state as 'joined' | 'ringing' })),
  };
}
export type GroupCallDTO = ReturnType<typeof groupCallDTO>;

const getCall = (db: DB, id: number) => one(db, 'SELECT * FROM chat_group_calls WHERE id = ?', id);
const activeIn = (db: DB, convId: number) => one(db, "SELECT * FROM chat_group_calls WHERE conversation_id = ? AND status = 'active' ORDER BY id DESC LIMIT 1", convId);
const joinedIds = (db: DB, callId: number) => all(db, "SELECT user_id FROM chat_group_call_members WHERE call_id = ? AND state = 'joined'", callId).map((r) => r.user_id as number);
const ringingIds = (db: DB, callId: number) => all(db, "SELECT user_id FROM chat_group_call_members WHERE call_id = ? AND state = 'ringing'", callId).map((r) => r.user_id as number);

/** The group call this player is in right now (0 if none). */
export function groupCallOf(db: DB, userId: number, now = Date.now()): number {
  const r = one(
    db,
    "SELECT gm.call_id FROM chat_group_call_members gm JOIN chat_group_calls c ON c.id = gm.call_id WHERE gm.user_id = ? AND gm.state = 'joined' AND c.status = 'active' AND gm.seen_at > ? LIMIT 1",
    userId, now - GROUP_SEEN_MS,
  );
  return (r?.call_id ?? 0) as number;
}
/** On a 1-to-1 call (ringing or talking). */
function onPrivateCall(db: DB, userId: number, now: number) {
  return !!one(
    db,
    "SELECT 1 FROM chat_calls WHERE (caller_id = ? OR callee_id = ?) AND ((status = 'ringing' AND started_at > ?) OR (status = 'active' AND started_at > ?)) LIMIT 1",
    userId, userId, now - RING_MS, now - MAX_CALL_MS,
  );
}

function groupMember(db: DB, userId: number, convId: number) {
  const m = one(db, "SELECT c.id, c.name, c.kind, c.set_send, m.role FROM chat_conversations c JOIN chat_members m ON m.conversation_id = c.id AND m.user_id = ? WHERE c.id = ?", userId, convId);
  if (!m) throw notFound('Chat not found');
  if (m.kind !== 'group') throw conflict('NOT_GROUP', 'Group calls are for group chats');
  return m;
}

/** Tell everyone ringing or in the call what changed. */
function publishUpdate(db: DB, callId: number) {
  const c = getCall(db, callId)!;
  const ids = [...joinedIds(db, callId), ...ringingIds(db, callId)];
  if (ids.length) bus.publish('gcall', { userIds: ids, event: 'gcall:update', payload: groupCallDTO(db, c) });
}

/** Start a group call (or join the one already going in this group). */
export function startGroupCall(db: DB, userId: number, convId: number, now = Date.now()) {
  const s = getSettings(db);
  if (!s.callsEnabled) throw forbidden('CALLS_OFF', 'Calls are switched off right now.');
  const me = chatUser(db, userId, now);
  const g = groupMember(db, userId, convId);
  const going = activeIn(db, convId);
  if (going) return joinGroupCall(db, userId, going.id as number, now);
  const recent = Number(one(db, 'SELECT COUNT(*) AS n FROM chat_group_calls WHERE started_by = ? AND started_at > ?', userId, now - 3600_000)!.n);
  // Groups where only admins post: only admins start calls (anyone can still join them).
  if (g.set_send === 'admins' && g.role === 'member') throw forbidden('ADMINS_ONLY', 'Only group admins can start calls in this group');
  if (recent >= GROUP_CALLS_PER_HOUR) throw tooMany('You have started a lot of group calls. Try again a bit later.');
  if (onPrivateCall(db, userId, now) || groupCallOf(db, userId, now)) throw conflict('IN_CALL', 'You are already on a call');
  // Who to ring: members on chat, not muted, not blocked either way, not busy; most recently active first.
  const candidates = all(
    db,
    `SELECT u.id, u.username FROM chat_members m JOIN users u ON u.id = m.user_id
      WHERE m.conversation_id = ? AND m.user_id != ? AND u.deleted_at IS NULL AND u.suspended_at IS NULL
        AND u.username IS NOT NULL AND u.chat_accepted_at IS NOT NULL AND (m.muted_until IS NULL OR m.muted_until <= ?)
      ORDER BY m.last_read_id DESC`,
    convId, userId, now,
  ).filter((u) => !blocked(db, userId, u.id as number) && !onPrivateCall(db, u.id as number, now) && !groupCallOf(db, u.id as number, now)).slice(0, RING_LIMIT);
  if (!candidates.length) throw conflict('NOBODY', 'Nobody in this group can take a call right now.');
  return tx(db, () => {
    const { id } = run(db, "INSERT INTO chat_group_calls (conversation_id, started_by, status, started_at) VALUES (?, ?, 'active', ?)", convId, userId, now);
    run(db, "INSERT INTO chat_group_call_members (call_id, user_id, state, joined_at, seen_at) VALUES (?, ?, 'joined', ?, ?)", id, userId, now, now);
    for (const u of candidates) run(db, "INSERT INTO chat_group_call_members (call_id, user_id, state, rung_at) VALUES (?, ?, 'ringing', ?)", id, u.id, now);
    postEvent(db, convId, userId, { type: 'group_call', status: 'started' }, now);
    const call = groupCallDTO(db, getCall(db, id)!);
    const ringing = candidates.map((u) => u.id as number);
    bus.publish('gcall', { userIds: ringing, event: 'gcall:incoming', payload: call });
    for (const uid of ringing) {
      sendPush(db, uid, {
        kind: 'chat', title: `📞 ${me.username} started a group call`, body: `${g.name} · tap to join`,
        link: `/chat/${convId}`, tag: `gcall-${id}`, urgent: true, ttl: Math.ceil(RING_MS / 1000),
      }).catch(() => undefined);
    }
    return { call, ice: iceServers(userId, now), peers: [] as number[] };
  });
}

/** Join a group call (answering the ring, or from the chat while it's going). */
export function joinGroupCall(db: DB, userId: number, callId: number, now = Date.now()) {
  const s = getSettings(db);
  if (!s.callsEnabled) throw forbidden('CALLS_OFF', 'Calls are switched off right now.');
  chatUser(db, userId, now);
  const c = getCall(db, callId);
  if (!c) throw notFound('Call not found');
  groupMember(db, userId, c.conversation_id as number);
  if (c.status !== 'active') throw conflict('CALL_OVER', 'This call has ended');
  return tx(db, () => {
    const inCall = joinedIds(db, callId).filter((id) => id !== userId);
    if (!inCall.includes(userId) && inCall.length >= GROUP_CALL_MAX) throw conflict('CALL_FULL', `This call is full (${GROUP_CALL_MAX} people). Try again when someone leaves.`);
    if (inCall.some((id) => blocked(db, userId, id))) throw forbidden('BLOCKED', "You can't join this call: someone in it is blocked");
    const elsewhere = groupCallOf(db, userId, now);
    if (onPrivateCall(db, userId, now) || (elsewhere && elsewhere !== callId)) throw conflict('IN_CALL', 'You are already on a call');
    run(
      db,
      `INSERT INTO chat_group_call_members (call_id, user_id, state, joined_at, seen_at) VALUES (?, ?, 'joined', ?, ?)
        ON CONFLICT (call_id, user_id) DO UPDATE SET state = 'joined', joined_at = excluded.joined_at, seen_at = excluded.seen_at, left_at = NULL`,
      callId, userId, now, now,
    );
    publishUpdate(db, callId);
    // The newcomer connects to everyone already in the call.
    return { call: groupCallDTO(db, getCall(db, callId)!), ice: iceServers(userId, now), peers: inCall };
  });
}

function endGroupCall(db: DB, c: Row, now: number) {
  const changed = run(db, "UPDATE chat_group_calls SET status = 'ended', ended_at = ? WHERE id = ? AND status = 'active'", now, c.id);
  if (!Number(changed.changes)) return;
  const still = [...ringingIds(db, c.id as number), ...joinedIds(db, c.id as number)];
  run(db, "UPDATE chat_group_call_members SET state = 'missed' WHERE call_id = ? AND state = 'ringing'", c.id);
  run(db, "UPDATE chat_group_call_members SET state = 'left', left_at = ? WHERE call_id = ? AND state = 'joined'", now, c.id);
  const talked = Number(one(db, 'SELECT COUNT(*) AS n FROM chat_group_call_members WHERE call_id = ? AND joined_at IS NOT NULL', c.id)!.n);
  const seconds = Math.max(0, Math.round((now - (c.started_at as number)) / 1000));
  postEvent(db, c.conversation_id as number, c.started_by as number, { type: 'group_call', status: 'ended', seconds, people: talked }, now);
  if (still.length) bus.publish('gcall', { userIds: still, event: 'gcall:ended', payload: groupCallDTO(db, getCall(db, c.id as number)!) });
}

/** Leave the call (or decline the ring). The call ends when the last person leaves. */
export function leaveGroupCall(db: DB, userId: number, callId: number, now = Date.now()) {
  const c = getCall(db, callId);
  const row = c && one(db, 'SELECT state FROM chat_group_call_members WHERE call_id = ? AND user_id = ?', callId, userId);
  if (!c || !row) throw notFound('Call not found');
  if (c.status !== 'active') return { call: groupCallDTO(db, c) };
  if (row.state === 'ringing') run(db, "UPDATE chat_group_call_members SET state = 'declined' WHERE call_id = ? AND user_id = ?", callId, userId);
  else if (row.state === 'joined') run(db, "UPDATE chat_group_call_members SET state = 'left', left_at = ? WHERE call_id = ? AND user_id = ?", now, callId, userId);
  if (!joinedIds(db, callId).length) endGroupCall(db, c, now);
  else publishUpdate(db, callId);
  return { call: groupCallDTO(db, getCall(db, callId)!) };
}

/** A phone in the call checks in (so dropped phones can be taken out). */
export function pingGroupCall(db: DB, userId: number, callId: number, now = Date.now()) {
  const c = getCall(db, callId);
  const r = c && c.status === 'active' && one(db, "SELECT 1 FROM chat_group_call_members gm JOIN chat_members m ON m.conversation_id = ? AND m.user_id = gm.user_id WHERE gm.call_id = ? AND gm.user_id = ? AND gm.state = 'joined'", c.conversation_id, callId, userId);
  if (!r) {
    // Not in it any more (left the group, or was dropped): say so, so the phone hangs up.
    if (c?.status === 'active') leaveGroupCall(db, userId, callId, now);
    return { inCall: false };
  }
  run(db, 'UPDATE chat_group_call_members SET seen_at = ? WHERE call_id = ? AND user_id = ?', now, callId, userId);
  return { inCall: true };
}

/** Unanswered rings become missed; phones that went quiet are taken out. Run every second. */
export function groupCallsTick(db: DB, now = Date.now()) {
  const missed = all(
    db,
    "SELECT gm.call_id, gm.user_id, c.conversation_id FROM chat_group_call_members gm JOIN chat_group_calls c ON c.id = gm.call_id WHERE gm.state = 'ringing' AND gm.rung_at <= ?",
    now - RING_MS,
  );
  for (const m of missed) {
    run(db, "UPDATE chat_group_call_members SET state = 'missed' WHERE call_id = ? AND user_id = ? AND state = 'ringing'", m.call_id, m.user_id);
    const c = getCall(db, m.call_id as number)!;
    bus.publish('gcall', { userIds: [m.user_id as number], event: 'gcall:ended', payload: groupCallDTO(db, c) });
    sendPush(db, m.user_id as number, {
      kind: 'chat', title: 'Missed group call', body: `${groupCallDTO(db, c).group} · open the chat to join while it's going`,
      link: `/chat/${m.conversation_id}`, tag: `gcall-${m.call_id}`, extra: { type: 'call-end', callId: m.call_id },
    }).catch(() => undefined);
  }
  const touched = new Set<number>(missed.map((m) => m.call_id as number));
  const quiet = all(db, "SELECT gm.call_id, gm.user_id FROM chat_group_call_members gm JOIN chat_group_calls c ON c.id = gm.call_id WHERE c.status = 'active' AND gm.state = 'joined' AND gm.seen_at <= ?", now - GROUP_SEEN_MS);
  for (const q of quiet) {
    run(db, "UPDATE chat_group_call_members SET state = 'left', left_at = ? WHERE call_id = ? AND user_id = ?", now, q.call_id, q.user_id);
    touched.add(q.call_id as number);
  }
  for (const c of all(db, "SELECT id FROM chat_group_calls WHERE status = 'active' AND started_at <= ?", now - MAX_CALL_MS)) touched.add(c.id as number);
  for (const id of touched) {
    const c = getCall(db, id)!;
    if (c.status !== 'active') continue;
    if (!joinedIds(db, id).length || (c.started_at as number) <= now - MAX_CALL_MS) endGroupCall(db, c, now);
    else publishUpdate(db, id);
  }
}

/** May this connection message pass? Only between two people who are both in the call. */
export function groupRelayOk(db: DB, from: number, callId: number, to: number): boolean {
  if (from === to) return false;
  const c = getCall(db, callId);
  if (!c || c.status !== 'active') return false;
  const ids = joinedIds(db, callId);
  return ids.includes(from) && ids.includes(to);
}

/** A group call ringing for me, or the one I'm in (e.g. after opening the app from the notification). */
export function currentGroupCall(db: DB, userId: number, now = Date.now()) {
  const r = one(
    db,
    `SELECT c.* , gm.state FROM chat_group_call_members gm JOIN chat_group_calls c ON c.id = gm.call_id
      WHERE gm.user_id = ? AND c.status = 'active' AND ((gm.state = 'ringing' AND gm.rung_at > ?) OR (gm.state = 'joined' AND gm.seen_at > ?))
      ORDER BY c.id DESC LIMIT 1`,
    userId, now - RING_MS, now - GROUP_SEEN_MS,
  );
  return { call: r ? groupCallDTO(db, r) : null, state: (r?.state ?? null) as 'ringing' | 'joined' | null, ice: iceServers(userId, now) };
}

/** The call going on in a group right now (for the Join bar in the chat). */
export function groupCallInfo(db: DB, convId: number) {
  const c = activeIn(db, convId);
  if (!c) return null;
  return { id: c.id as number, joined: joinedIds(db, c.id as number).length, max: GROUP_CALL_MAX };
}
