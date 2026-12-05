import { describe, expect, it } from 'vitest';
import { one } from '../src/db.ts';
import { bus } from '../src/lib/events.ts';
import { updateSettings } from '../src/services/settings.ts';
import { createHmac } from 'node:crypto';
import { callsTick, iceServers, RING_MS, relayTarget, TURN_TTL_S } from '../src/services/calls.ts';
import { makeApp, registerUser } from './helpers.ts';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

async function setup() {
  const t = await makeApp();
  updateSettings(t.db, { callsMinAccountHours: 0 });
  const req = (token: string, method: 'GET' | 'POST', url: string, payload?: object) =>
    t.app.inject({ method, url: `/api/v1${url}`, headers: auth(token), ...(payload ? { payload } : {}) });
  const player = async (phone: string, username: string) => {
    const u = await registerUser(t, phone);
    await t.app.inject({ method: 'PUT', url: '/api/v1/me/username', headers: auth(u.token), payload: { username } });
    await req(u.token, 'POST', '/chat/accept');
    return u;
  };
  const a = await player('0711000301', 'Amina');
  const b = await player('0711000302', 'Baraka');
  const c = await player('0711000303', 'Chebet');
  const { id: dm } = (await req(a.token, 'POST', '/chat/dm', { username: 'Baraka' })).json();
  const events: { userIds: number[]; event: string }[] = [];
  bus.on('call', (e) => events.push({ userIds: e.userIds, event: e.event }));
  const lastNotice = async (token: string, conv: number) => {
    const msgs = (await req(token, 'GET', `/chat/${conv}/messages`)).json().messages as { event?: { type: string; status?: string; seconds?: number } }[];
    return [...msgs].reverse().find((m) => m.event?.type === 'call')?.event;
  };
  return { t, req, a, b, c, dm, events, lastNotice };
}

describe('voice calls', () => {
  it('rings the other person, connects when answered, and leaves a notice in the chat when hung up', async () => {
    const { req, a, b, dm, events, lastNotice } = await setup();
    const r = (await req(a.token, 'POST', `/chat/${dm}/call`)).json();
    expect(r.call).toMatchObject({ status: 'ringing', caller: { username: 'Amina' }, callee: { username: 'Baraka' } });
    expect(r.ice[0].urls[0]).toMatch(/^stun:/);
    expect(events.at(-1)).toEqual({ userIds: [b.userId], event: 'call:incoming' });
    // Baraka opens the app: the call is waiting for him.
    expect((await req(b.token, 'GET', '/calls/current')).json().call.id).toBe(r.call.id);
    // Only he can answer.
    expect((await req(a.token, 'POST', `/calls/${r.call.id}/answer`)).statusCode).toBe(403);
    expect((await req(b.token, 'POST', `/calls/${r.call.id}/answer`)).json().call.status).toBe('active');
    expect(events.at(-1)).toEqual({ userIds: [a.userId], event: 'call:answered' });
    // Hang up: the other side is told, and the chat shows the call.
    expect((await req(a.token, 'POST', `/calls/${r.call.id}/end`)).json().call.status).toBe('ended');
    expect(events.at(-1)).toEqual({ userIds: [b.userId], event: 'call:ended' });
    expect(await lastNotice(b.token, dm)).toMatchObject({ type: 'call', status: 'ended' });
    expect((await req(b.token, 'GET', '/calls/current')).json().call).toBeNull();
  });

  it('only between people who chat privately; blocks, new accounts and busy players stop calls', async () => {
    const { t, req, a, b, c, dm } = await setup();
    // Chebet isn't in Amina and Baraka's chat.
    expect((await req(c.token, 'POST', `/chat/${dm}/call`)).statusCode).toBe(404);
    // A group isn't a private chat.
    const { id: g } = (await req(a.token, 'POST', '/chat/groups', { name: 'Fans', usernames: ['Baraka'] })).json();
    expect((await req(a.token, 'POST', `/chat/${g}/call`)).statusCode).toBe(404);
    // Busy: Baraka is already ringing; Chebet (who chats with him) gets "busy".
    const { id: dm2 } = (await req(c.token, 'POST', '/chat/dm', { username: 'Baraka' })).json();
    const first = (await req(a.token, 'POST', `/chat/${dm}/call`)).json().call;
    const busy = await req(c.token, 'POST', `/chat/${dm2}/call`);
    expect(busy.statusCode).toBe(409);
    expect(busy.json().error.message).toMatch(/on another call/);
    await req(a.token, 'POST', `/calls/${first.id}/end`);
    // Blocked either way: no calls.
    await req(b.token, 'POST', `/chat/blocks/${a.userId}`);
    expect((await req(a.token, 'POST', `/chat/${dm}/call`)).statusCode).toBe(403);
    // New accounts wait before they can call.
    updateSettings(t.db, { callsMinAccountHours: 24 });
    const fresh = await req(c.token, 'POST', `/chat/${dm2}/call`);
    expect(fresh.statusCode).toBe(403);
    expect(fresh.json().error.message).toMatch(/24 hours/);
  });

  it('new accounts ask to call; the other person allows it (or says not now, and they can ask again a day later)', async () => {
    const { t, req, a, b, c, dm } = await setup();
    updateSettings(t.db, { callsMinAccountHours: 24 });
    const { id: dm2 } = (await req(c.token, 'POST', '/chat/dm', { username: 'Baraka' })).json();
    const permit = async (token: string, conv: number) => (await req(token, 'GET', `/chat/${conv}`)).json().conversation.callPermit;
    expect(await permit(c.token, dm2)).toMatchObject({ needed: true, state: 'none' });
    expect((await req(c.token, 'POST', `/chat/${dm2}/call`)).json().error.code).toBe('CALL_PERMISSION');

    // Chebet asks; Baraka sees the request; asking twice doesn't post twice.
    expect((await req(c.token, 'POST', `/chat/${dm2}/call-request`)).json().state).toBe('pending');
    expect((await req(c.token, 'POST', `/chat/${dm2}/call-request`)).json().state).toBe('pending');
    const notices = (await req(b.token, 'GET', `/chat/${dm2}/messages`)).json().messages.filter((m: { event?: { type: string } }) => m.event?.type === 'call_request');
    expect(notices).toHaveLength(1);
    expect(await permit(b.token, dm2)).toMatchObject({ incoming: true });
    // Only Baraka answers. Not now: Chebet can't ask again today.
    expect((await req(c.token, 'POST', `/chat/${dm2}/call-request/answer`, { allow: true })).statusCode).toBe(404);
    expect((await req(b.token, 'POST', `/chat/${dm2}/call-request/answer`, { allow: false })).json().state).toBe('declined');
    expect((await req(c.token, 'POST', `/chat/${dm2}/call-request`)).statusCode).toBe(429);
    // A day later she asks again, and Baraka allows it: now she can call.
    t.db.prepare('UPDATE chat_call_permits SET decided_at = ? WHERE requester_id = ?').run(Date.now() - 25 * 3600_000, c.userId);
    await req(c.token, 'POST', `/chat/${dm2}/call-request`);
    await req(b.token, 'POST', `/chat/${dm2}/call-request/answer`, { allow: true });
    expect(await permit(c.token, dm2)).toMatchObject({ needed: false, state: 'allowed' });
    expect((await req(c.token, 'POST', `/chat/${dm2}/call`)).statusCode).toBe(200);
    // Baraka calling a new account needs nothing; older accounts never need to ask.
    t.db.prepare('UPDATE users SET created_at = ? WHERE id IN (?, ?)').run(Date.now() - 48 * 3600_000, a.userId, b.userId);
    expect(await permit(a.token, dm)).toMatchObject({ needed: false });
    expect((await req(a.token, 'POST', `/chat/${dm}/call-request`)).json().state).toBe('allowed');
  });

  it('unanswered calls become missed calls; declining ends it; the caller cancelling is a missed call', async () => {
    const { t, req, a, b, dm, lastNotice } = await setup();
    const r1 = (await req(a.token, 'POST', `/chat/${dm}/call`)).json().call;
    callsTick(t.db, r1.startedAt + RING_MS + 1);
    expect(await lastNotice(b.token, dm)).toMatchObject({ type: 'call', status: 'missed' });
    expect(one(t.db, 'SELECT title FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 1', b.userId)!.title).toBe('Missed call from Amina');
    // Too late to answer.
    expect((await req(b.token, 'POST', `/calls/${r1.id}/answer`)).statusCode).toBe(409);

    const r2 = (await req(a.token, 'POST', `/chat/${dm}/call`)).json().call;
    expect((await req(b.token, 'POST', `/calls/${r2.id}/end`)).json().call.status).toBe('declined');
    expect(await lastNotice(a.token, dm)).toMatchObject({ type: 'call', status: 'declined' });
  });

  it('connection messages only go to the other person in a live call; calls can be reported', async () => {
    const { t, req, a, b, c, dm } = await setup();
    const call = (await req(a.token, 'POST', `/chat/${dm}/call`)).json().call;
    expect(relayTarget(t.db, a.userId, call.id)).toBe(b.userId);
    expect(relayTarget(t.db, b.userId, call.id)).toBe(a.userId);
    expect(relayTarget(t.db, c.userId, call.id)).toBeNull(); // an outsider
    await req(b.token, 'POST', `/calls/${call.id}/answer`);
    await req(b.token, 'POST', `/calls/${call.id}/end`);
    expect(relayTarget(t.db, a.userId, call.id)).toBeNull(); // ended
    expect((await req(b.token, 'POST', `/calls/${call.id}/report`, { reason: 'He threatened me' })).statusCode).toBe(200);
    expect(one(t.db, 'SELECT reported_by, report_reason FROM chat_calls WHERE id = ?', call.id)).toEqual({ reported_by: b.userId, report_reason: 'He threatened me' });
    expect((await req(c.token, 'POST', `/calls/${call.id}/report`, { reason: 'nosy' })).statusCode).toBe(404);
  });
});

describe('video calls', () => {
  it('a video call rings as video, and its chat notice and missed-call alert say so', async () => {
    const { t, req, b, dm, a, lastNotice } = await setup();
    const call = (await req(a.token, 'POST', `/chat/${dm}/call`, { video: true })).json().call;
    expect(call).toMatchObject({ video: true, status: 'ringing' });
    expect((await req(b.token, 'GET', '/calls/current')).json().call.video).toBe(true);
    callsTick(t.db, call.startedAt + RING_MS + 1);
    expect(await lastNotice(b.token, dm)).toMatchObject({ type: 'call', status: 'missed', video: true });
    expect(one(t.db, 'SELECT title FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 1', b.userId)!.title).toBe('Missed video call from Amina');
    // Voice stays voice.
    expect((await req(a.token, 'POST', `/chat/${dm}/call`)).json().call.video).toBe(false);
  });
});

describe('call relay (TURN) credentials', () => {
  it('without a relay configured, phones only get the free STUN servers', () => {
    const saved = { ...process.env };
    delete process.env.TURN_URLS;
    expect(iceServers(5)).toHaveLength(1);
    process.env = saved;
  });

  it('with a shared secret, each player gets temporary credentials coturn can check', () => {
    const saved = { ...process.env };
    process.env.TURN_URLS = 'turn:relay.example:3478?transport=udp, turn:relay.example:3478?transport=tcp';
    process.env.TURN_SECRET = 'test-secret-not-real';
    const now = 1_800_000_000_000;
    const turn = iceServers(42, now)[1]!;
    expect(turn.urls).toEqual(['turn:relay.example:3478?transport=udp', 'turn:relay.example:3478?transport=tcp']);
    expect(turn.username).toBe(`${1_800_000_000 + TURN_TTL_S}:42`);
    expect(turn.credential).toBe(createHmac('sha1', 'test-secret-not-real').update(turn.username!).digest('base64'));
    // Different players get different credentials.
    expect(iceServers(43, now)[1]!.credential).not.toBe(turn.credential);
    process.env = saved;
  });
});
