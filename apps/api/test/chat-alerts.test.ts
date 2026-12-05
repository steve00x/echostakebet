import { beforeEach, describe, expect, it, vi } from 'vitest';
import { run } from '../src/db.ts';
import { presenceJoin, resetPresence } from '../src/services/presence.ts';
import { makeApp, registerUser } from './helpers.ts';

// Capture phone alerts instead of sending them.
const sent = vi.hoisted(() => [] as { endpoint: string; payload: { title: string; body: string; url: string; tag: string } }[]);
vi.mock('web-push', () => ({
  default: {
    sendNotification: async (sub: { endpoint: string }, payload: string) => {
      sent.push({ endpoint: sub.endpoint, payload: JSON.parse(payload) });
      return {};
    },
    generateVAPIDKeys: () => ({ publicKey: 'test-public', privateKey: 'test-private' }),
  },
}));

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

async function setup() {
  const t = await makeApp();
  const req = (token: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) =>
    t.app.inject({ method, url: `/api/v1${url}`, headers: auth(token), ...(payload ? { payload } : {}) });
  const player = async (phone: string, username: string) => {
    const u = await registerUser(t, phone);
    await req(u.token, 'PUT', '/me/username', { username });
    await req(u.token, 'POST', '/chat/accept');
    run(t.db, 'INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?)', u.userId, `https://push.test/${username}`, 'k', 'a', Date.now());
    return u;
  };
  const a = await player('0711000201', 'Amina');
  const b = await player('0711000202', 'Baraka');
  const { id: dm } = (await req(a.token, 'POST', '/chat/dm', { username: 'Baraka' })).json();
  const say = (token: string, conv: number, body: string) => req(token, 'POST', `/chat/${conv}/messages`, { body });
  const flush = () => new Promise((r) => setTimeout(r, 10));
  return { t, req, a, b, dm, say, flush };
}

beforeEach(() => {
  sent.length = 0;
  resetPresence();
});

describe('chat alerts on the phone', () => {
  it("alerts members who aren't in the app, one alert per chat, with or without the text", async () => {
    const { req, a, b, dm, say, flush } = await setup();
    await say(a.token, dm, 'Uko wapi? Mechi inaanza');
    await flush();
    const toB = sent.filter((s) => s.endpoint.endsWith('/Baraka'));
    expect(toB).toHaveLength(1);
    expect(toB[0]!.payload).toEqual({ title: 'Amina', body: 'Uko wapi? Mechi inaanza', url: `/chat/${dm}`, tag: `chat-${dm}` });
    expect(sent.some((s) => s.endpoint.endsWith('/Amina'))).toBe(false); // never to yourself

    // In the app right now: no alert (the message arrives live instead).
    sent.length = 0;
    presenceJoin(b.userId, 'sock-b');
    await say(a.token, dm, 'hello');
    await flush();
    expect(sent).toHaveLength(0);
    resetPresence();

    // Previews off: just "New message". Chat alerts off: nothing.
    await req(b.token, 'PUT', '/alerts', { pushChatPreview: false });
    await say(a.token, dm, 'secret plan');
    await flush();
    expect(sent.at(-1)!.payload.body).toBe('New message');
    sent.length = 0;
    await req(b.token, 'PUT', '/alerts', { pushChat: false });
    await say(a.token, dm, 'anyone?');
    await flush();
    expect(sent).toHaveLength(0);
  });

  it('group alerts say who wrote, in which group', async () => {
    const { req, a, b, flush } = await setup();
    const { id: g } = (await req(a.token, 'POST', '/chat/groups', { name: 'Gor Fans', usernames: ['Baraka'] })).json();
    sent.length = 0;
    await req(a.token, 'POST', `/chat/${g}/messages`, { body: 'Goal!' });
    await flush();
    expect(sent.find((s) => s.endpoint.endsWith('/Baraka'))!.payload).toMatchObject({ title: 'Gor Fans', body: 'Amina: Goal!' });
    void b;
  });
});

describe('mute, pin and archive', () => {
  it('muting stops alerts and leaves the chat out of the unread badge; pin sorts first; archive hides quietly', async () => {
    const { req, a, b, dm, say, flush } = await setup();
    const unread = async () => (await req(b.token, 'GET', '/chat/unread')).json().unread;
    await say(a.token, dm, 'one');
    expect(await unread()).toBe(1);

    let c = (await req(b.token, 'PUT', `/chat/${dm}/prefs`, { mute: '8h' })).json().conversation;
    expect(c.muted).toBe(true);
    expect(c.mutedUntil).toBeGreaterThan(Date.now());
    sent.length = 0;
    await say(a.token, dm, 'two');
    await flush();
    expect(sent).toHaveLength(0); // muted: no alert
    expect(await unread()).toBe(0); // and not in the badge
    // Only Baraka's view changed.
    expect((await req(a.token, 'GET', `/chat/${dm}`)).json().conversation.muted).toBe(false);
    c = (await req(b.token, 'PUT', `/chat/${dm}/prefs`, { mute: 'off' })).json().conversation;
    expect(c.muted).toBe(false);
    expect(await unread()).toBe(2);

    // Pinned chats come first in the list.
    const { id: g } = (await req(b.token, 'POST', '/chat/groups', { name: 'Newer group', usernames: [] })).json();
    let list = (await req(b.token, 'GET', '/chat')).json().conversations;
    expect(list[0].id).toBe(g);
    await req(b.token, 'PUT', `/chat/${dm}/prefs`, { pinned: true });
    list = (await req(b.token, 'GET', '/chat')).json().conversations;
    expect(list[0]).toMatchObject({ id: dm, pinned: true });

    // Archiving unpins it and takes it out of the badge.
    c = (await req(b.token, 'PUT', `/chat/${dm}/prefs`, { archived: true })).json().conversation;
    expect(c).toMatchObject({ archived: true, pinned: false });
    expect(await unread()).toBe(0);
    // Someone else's chat: refused.
    expect((await req(a.token, 'PUT', `/chat/${g}/prefs`, { pinned: true })).statusCode).toBe(404);
  });

  it('caps pinned chats', async () => {
    const { req, a } = await setup();
    const ids: number[] = [];
    for (let i = 0; i < 6; i++) ids.push((await req(a.token, 'POST', '/chat/groups', { name: `Group ${i}`, usernames: [] })).json().id);
    for (const id of ids.slice(0, 5)) expect((await req(a.token, 'PUT', `/chat/${id}/prefs`, { pinned: true })).statusCode).toBe(200);
    expect((await req(a.token, 'PUT', `/chat/${ids[5]}/prefs`, { pinned: true })).statusCode).toBe(409);
  });
});

describe('call alerts on the phone', () => {
  it('a call sends an Answer/Decline alert; Decline works from the alert; an unanswered call turns it into a missed call', async () => {
    const { t, req, a, b, dm, flush } = await setup();
    const { updateSettings } = await import('../src/services/settings.ts');
    const { callsTick, RING_MS } = await import('../src/services/calls.ts');
    updateSettings(t.db, { callsMinAccountHours: 0 });
    sent.length = 0;
    const call = (await req(a.token, 'POST', `/chat/${dm}/call`)).json().call;
    await flush();
    const alert = sent.find((s) => s.endpoint.endsWith('/Baraka'))!.payload as unknown as { type: string; callId: number; token: string; tag: string; title: string };
    expect(alert).toMatchObject({ type: 'call', callId: call.id, tag: `call-${call.id}`, title: '📞 Amina is calling you' });
    expect(alert.token).toMatch(/^[a-f0-9]{32}$/);

    // Decline straight from the alert (no login): a wrong secret is refused, the right one ends the call.
    const decline = (token: string) => t.app.inject({ method: 'POST', url: `/api/v1/calls/${call.id}/decline-alert`, payload: { token } });
    expect((await decline('0'.repeat(32))).statusCode).toBe(404);
    expect((await decline(alert.token)).statusCode).toBe(200);
    expect((await req(a.token, 'GET', '/calls/current')).json().call).toBeNull();

    // Unanswered: the ringing alert becomes a missed-call alert (same tag, so it replaces it).
    sent.length = 0;
    const c2 = (await req(a.token, 'POST', `/chat/${dm}/call`)).json().call;
    callsTick(t.db, c2.startedAt + RING_MS + 1);
    await flush();
    const missed = sent.filter((s) => s.endpoint.endsWith('/Baraka')).at(-1)!.payload as unknown as { type: string; tag: string; title: string };
    expect(missed).toMatchObject({ type: 'call-end', tag: `call-${c2.id}`, title: 'Missed call from Amina' });
    void b;
  });
});
