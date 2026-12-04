import { afterEach, describe, expect, it } from 'vitest';
import { one, run } from '../src/db.ts';
import { presenceActive, presenceJoin, presenceLeave, resetPresence } from '../src/services/presence.ts';
import { makeApp, registerUser } from './helpers.ts';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

async function setup() {
  const t = await makeApp();
  const req = (token: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) =>
    t.app.inject({ method, url: `/api/v1${url}`, headers: auth(token), ...(payload ? { payload } : {}) });
  const player = async (phone: string, username: string) => {
    const u = await registerUser(t, phone);
    await req(u.token, 'PUT', '/me/username', { username });
    await req(u.token, 'POST', '/chat/accept');
    return u;
  };
  const a = await player('0711000101', 'Amina');
  const b = await player('0711000102', 'Baraka');
  const c = await player('0711000103', 'Chebet');
  const presence = async (token: string, ids: number[]) => (await req(token, 'GET', `/presence?ids=${ids.join(',')}`)).json().presence;
  return { t, req, a, b, c, presence };
}

afterEach(() => resetPresence());

describe('online status', () => {
  it('shows online / last active only to people you know, and both sides can turn it off', async () => {
    const { t, req, a, b, c, presence } = await setup();
    // Strangers see nothing.
    presenceJoin(b.userId, 's1');
    expect(await presence(a.token, [b.userId])).toEqual({});
    // Once they share a chat: online.
    await req(a.token, 'POST', '/chat/dm', { username: 'Baraka' });
    expect(await presence(a.token, [b.userId, c.userId])).toEqual({ [b.userId]: { online: true, lastSeen: null } });
    // In the background: not online, and the time is kept.
    presenceActive(t.db, b.userId, 's1', false, 1_000_000);
    expect((await presence(a.token, [b.userId]))[b.userId].online).toBe(false);
    expect(one(t.db, 'SELECT last_seen_at AS s FROM users WHERE id = ?', b.userId)!.s).toBe(1_000_000);
    // Two tabs: online while either is in front; last seen when the last one leaves.
    presenceActive(t.db, b.userId, 's1', true);
    presenceJoin(b.userId, 's2');
    presenceLeave(t.db, b.userId, 's1');
    expect((await presence(a.token, [b.userId]))[b.userId].online).toBe(true);
    const now = Date.now();
    presenceLeave(t.db, b.userId, 's2', now);
    expect(await presence(a.token, [b.userId])).toEqual({ [b.userId]: { online: false, lastSeen: now } });

    // Baraka hides his status: Amina no longer sees it...
    await req(b.token, 'PUT', '/chat/privacy', { showOnline: false });
    expect(await presence(a.token, [b.userId])).toEqual({});
    expect((await req(b.token, 'GET', '/chat/status')).json().showOnline).toBe(false);
    // ...and it works both ways: he doesn't see hers either.
    presenceJoin(a.userId, 's3');
    expect(await presence(b.token, [a.userId])).toEqual({});
    await req(b.token, 'PUT', '/chat/privacy', { showOnline: true });
    expect((await presence(b.token, [a.userId]))[a.userId].online).toBe(true);
    // Blocking hides it.
    await req(a.token, 'POST', `/chat/blocks/${b.userId}`);
    expect(await presence(b.token, [a.userId])).toEqual({});
    expect(await presence(a.token, [b.userId])).toEqual({});
  });
});

describe('pool friends and challenges', () => {
  it('lists chat contacts with their status, and a challenge sends a Join card the friend can use', async () => {
    const { t, req, a, b } = await setup();
    await req(a.token, 'POST', '/chat/dm', { username: 'Baraka' });
    presenceJoin(b.userId, 'sb');
    const friends = (await req(a.token, 'GET', '/pool/friends')).json().friends;
    expect(friends).toHaveLength(1);
    expect(friends[0]).toMatchObject({ userId: b.userId, name: 'Baraka', chat: true, presence: { online: true } });

    const r = (await req(a.token, 'POST', '/pool/challenge', { userId: b.userId })).json();
    expect(r.match).toMatchObject({ mode: 'friends', status: 'waiting' });
    expect(r.match.code).toBeTruthy();
    // Baraka gets the card in the chat and a notification.
    const msgs = (await req(b.token, 'GET', `/chat/${r.conversationId}/messages`)).json().messages;
    const card = msgs.find((m: { event?: { type: string } }) => m.event?.type === 'pool_invite');
    expect(card.event).toEqual({ type: 'pool_invite', code: r.match.code });
    expect(one(t.db, "SELECT title FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 1", b.userId)!.title).toBe('Amina challenged you to pool');
    // Joining with the card's code starts the match.
    const joined = (await req(b.token, 'POST', '/pool/rooms/join', { code: card.event.code })).json().match;
    expect(joined).toMatchObject({ id: r.match.id, status: 'playing' });
    // Opponents can see each other's status.
    expect((await req(b.token, 'GET', `/presence?ids=${a.userId}`)).json().presence[a.userId].online).toBe(false);
    presenceJoin(a.userId, 'sa');
    expect((await req(b.token, 'GET', `/presence?ids=${a.userId}`)).json().presence[a.userId].online).toBe(true);
  });

  it("a challenge that can't be delivered closes the room again", async () => {
    const { req, a, c } = await setup();
    // Chebet has no chat with Amina and Amina has never played her: still allowed by username...
    // ...but if Chebet blocked Amina, the challenge fails and no empty room is left behind.
    await req(a.token, 'POST', '/chat/dm', { username: 'Chebet' });
    await req(c.token, 'POST', `/chat/blocks/${a.userId}`);
    const res = await req(a.token, 'POST', '/pool/challenge', { userId: c.userId });
    expect(res.statusCode).toBe(403);
    expect((await req(a.token, 'GET', '/pool/me')).json().current).toBeNull();
  });
});

describe('admin "right now" panel', () => {
  it('counts players online, VIP members and chat messages today', async () => {
    const { t, req, a, b } = await setup();
    run(t.db, "UPDATE users SET role = 'admin', admin_role = 'ceo' WHERE id = ?", a.userId);
    run(t.db, 'UPDATE users SET vip_until = ? WHERE id = ?', Date.now() + 86_400_000, b.userId);
    presenceJoin(b.userId, 'sock-b');
    const { id: dm } = (await req(a.token, 'POST', '/chat/dm', { username: 'Baraka' })).json();
    await req(a.token, 'POST', `/chat/${dm}/messages`, { body: 'Habari' });
    const live = (await req(a.token, 'GET', '/admin/overview')).json().live;
    expect(live.online).toBe(1);
    expect(live.vip.members).toBe(1);
    expect(live.chat.messagesToday).toBe(1);
    expect(live.vip.verified).toBeGreaterThanOrEqual(1); // the admin's blue tick
    // Players can't see it.
    expect((await req(b.token, 'GET', '/admin/overview')).statusCode).toBe(403);
  });
});
