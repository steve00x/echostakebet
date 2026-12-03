import { describe, expect, it } from 'vitest';
import { all, one, run } from '../src/db.ts';
import { bus } from '../src/lib/events.ts';
import { makeApp, registerUser } from './helpers.ts';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

async function setup() {
  const t = await makeApp();
  const req = (token: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) =>
    t.app.inject({ method, url: `/api/v1${url}`, headers: auth(token), ...(payload ? { payload } : {}) });
  const player = async (phone: string, username: string) => {
    const u = await registerUser(t, phone);
    await req(u.token, 'PUT', '/me/username', { username });
    await req(u.token, 'POST', '/chat/accept');
    return { ...u, username };
  };
  return { t, req, player };
}

describe('player chat', () => {
  it('needs a username and accepting the moderation notice first', async () => {
    const { t, req } = await setup();
    const u = await registerUser(t, '0711000001');
    expect((await req(u.token, 'GET', '/chat')).json().error.code).toBe('USERNAME_REQUIRED');
    await req(u.token, 'PUT', '/me/username', { username: 'Amina' });
    expect((await req(u.token, 'GET', '/chat')).json().error.code).toBe('CHAT_TERMS');
    expect((await req(u.token, 'GET', '/chat/status')).json()).toMatchObject({ hasUsername: true, accepted: false });
    await req(u.token, 'POST', '/chat/accept');
    expect((await req(u.token, 'GET', '/chat')).statusCode).toBe(200);
  });

  it('private chat: find by username, send live, unread counts; blocking stops it', async () => {
    const { t, req, player } = await setup();
    const a = await player('0711000001', 'Amina');
    const b = await player('0711000002', 'Baraka');
    expect((await req(a.token, 'GET', '/chat/players?q=bar')).json().players).toEqual([expect.objectContaining({ username: 'Baraka' })]);
    const { id } = (await req(a.token, 'POST', '/chat/dm', { username: 'baraka' })).json();
    expect((await req(b.token, 'POST', '/chat/dm', { username: 'Amina' })).json().id).toBe(id); // the same chat both ways

    const live: { userIds: number[]; event: string }[] = [];
    const on = (e: { userIds: number[]; event: string }) => live.push(e);
    bus.on('chat', on);
    const sent = await req(a.token, 'POST', `/chat/${id}/messages`, { body: '  Habari! Who wins tonight?  ' });
    bus.off('chat', on);
    expect(sent.json().message).toMatchObject({ body: 'Habari! Who wins tonight?', username: 'Amina' });
    expect(live[0]).toMatchObject({ event: 'chat:message', userIds: expect.arrayContaining([a.userId, b.userId]) });
    expect((await req(b.token, 'GET', '/chat/unread')).json().unread).toBe(1);
    expect((await req(b.token, 'GET', `/chat/${id}/messages`)).json().messages).toHaveLength(1);
    expect((await req(b.token, 'GET', '/chat/unread')).json().unread).toBe(0); // reading marks it read

    // No phone numbers anywhere in what the other player gets.
    expect(JSON.stringify((await req(b.token, 'GET', '/chat')).json())).not.toContain('0711');

    // Baraka blocks Amina: she can't message him, can't find him, can't open a new chat.
    await req(b.token, 'POST', `/chat/blocks/${a.userId}`);
    expect((await req(a.token, 'POST', `/chat/${id}/messages`, { body: 'hello?' })).statusCode).toBe(403);
    expect((await req(a.token, 'GET', '/chat/players?q=bar')).json().players).toEqual([]);
    expect((await req(a.token, 'POST', '/chat/dm', { username: 'Baraka' })).statusCode).toBe(403);
    await req(b.token, 'DELETE', `/chat/blocks/${a.userId}`);
    expect((await req(a.token, 'POST', `/chat/${id}/messages`, { body: 'hello again' })).statusCode).toBe(200);

    // Outsiders can't read or write in it.
    const c = await player('0711000003', 'Chebet');
    expect((await req(c.token, 'GET', `/chat/${id}/messages`)).statusCode).toBe(404);
    expect((await req(c.token, 'POST', `/chat/${id}/messages`, { body: 'hi' })).statusCode).toBe(404);
  });

  it('find by a full phone number (any format) shows the username only; never part of a number; players can opt out', async () => {
    const { req, player } = await setup();
    const a = await player('0711000001', 'Amina');
    const b = await player('0722000002', 'Baraka');
    const find = async (q: string) => (await req(a.token, 'GET', `/chat/players?q=${encodeURIComponent(q)}`)).json();
    for (const q of ['0722000002', '+254722000002', '254 722 000 002', '722000002']) {
      expect((await find(q)).players, q).toEqual([{ id: b.userId, username: 'Baraka', name: 'Baraka', onChat: true, avatar: expect.any(String) }]);
    }
    expect(JSON.stringify(await find('0722000002'))).not.toContain('0722'); // the number is never sent back
    // Part of a number finds nobody.
    for (const q of ['0722', '07220000', '000002']) expect((await find(q)).players, q).toEqual([]);
    // Baraka turns it off: his number no longer finds him, his username still does.
    expect((await req(b.token, 'GET', '/chat/status')).json().findByPhone).toBe(true);
    expect((await req(b.token, 'PUT', '/chat/privacy', { findByPhone: false })).json().findByPhone).toBe(false);
    expect((await find('0722000002')).players).toEqual([]);
    expect((await find('Bara')).players).toHaveLength(1);
    // Blocked: not found by number either.
    await req(b.token, 'PUT', '/chat/privacy', { findByPhone: true });
    await req(b.token, 'POST', `/chat/blocks/${a.userId}`);
    expect((await find('0722000002')).players).toEqual([]);
    // Checking number after number is limited.
    const codes: number[] = [];
    for (let i = 0; i < 25; i++) codes.push((await req(a.token, 'GET', `/chat/players?q=07330000${String(i).padStart(2, '0')}`)).statusCode);
    expect(codes).toContain(429);
  });

  it('someone without a username is found by their number, shown masked, and can be messaged; they are told and read it once they join', async () => {
    const { t, req, player } = await setup();
    const a = await player('0711000001', 'Amina');
    const c = await player('0733000003', 'Chebet');
    const newbie = await registerUser(t, '0722000009'); // no username, never opened chat
    const res = (await req(a.token, 'GET', '/chat/players?q=0722000009')).json().players;
    expect(res).toEqual([{ id: newbie.userId, username: null, name: '072****009', onChat: false, avatar: expect.any(String) }]);
    // Not by username search, and not messageable by someone who didn't look up the number.
    expect((await req(c.token, 'POST', '/chat/dm', { userId: newbie.userId })).statusCode).toBe(404);
    const { id } = (await req(a.token, 'POST', '/chat/dm', { userId: newbie.userId })).json();
    expect((await req(a.token, 'POST', `/chat/${id}/messages`, { body: "Hi, it's Amina from work" })).statusCode).toBe(200);
    expect((await req(a.token, 'GET', '/chat')).json().conversations[0]).toMatchObject({ name: '072****009', other: { onChat: false } });
    // They are told, once; their number was never shown in full.
    const notes = (await req(newbie.token, 'GET', '/notifications')).json();
    expect(JSON.stringify(notes)).toContain('Amina wants to chat with you');
    // They can't read it until they choose a username and accept how chat works; then it's there.
    expect((await req(newbie.token, 'GET', '/chat')).json().error.code).toBe('USERNAME_REQUIRED');
    await t.app.inject({ method: 'PUT', url: '/api/v1/me/username', headers: auth(newbie.token), payload: { username: 'Newbie' } });
    await req(newbie.token, 'POST', '/chat/accept');
    const mine = (await req(newbie.token, 'GET', '/chat')).json().conversations;
    expect(mine[0]).toMatchObject({ name: 'Amina', unread: 1 });
    // Opting out (works without chat set up) hides them from number search.
    const other = await registerUser(t, '0722000010');
    expect((await req(other.token, 'PUT', '/chat/privacy', { findByPhone: false })).statusCode).toBe(200);
    expect((await req(a.token, 'GET', '/chat/players?q=0722000010')).json().players).toEqual([]);
  });

  it('groups: owner adds people, invite code joins, admins remove, the owner hands over on leaving', async () => {
    const { req, player } = await setup();
    const owner = await player('0711000001', 'Owner');
    const b = await player('0711000002', 'Bea');
    const c = await player('0711000003', 'Chris');
    const d = await player('0711000004', 'Dan');
    const { id } = (await req(owner.token, 'POST', '/chat/groups', { name: 'Gor Mahia fans', usernames: ['Bea', 'nobody_here'] })).json();
    const conv = (await req(owner.token, 'GET', `/chat/${id}`)).json().conversation;
    expect(conv).toMatchObject({ kind: 'group', name: 'Gor Mahia fans', role: 'owner', members: 2, inviteCode: expect.any(String) });
    // Members don't see the invite code and can't add or remove people.
    expect((await req(b.token, 'GET', `/chat/${id}`)).json().conversation.inviteCode).toBeNull();
    expect((await req(b.token, 'POST', `/chat/${id}/members`, { usernames: ['Chris'] })).statusCode).toBe(403);
    expect((await req(c.token, 'POST', '/chat/join', { code: conv.inviteCode })).json().id).toBe(id);
    expect((await req(owner.token, 'POST', `/chat/${id}/members`, { usernames: ['Dan'] })).json().added).toEqual(['Dan']);
    // The owner makes Bea an admin; she removes Dan, but can't remove the owner.
    await req(owner.token, 'PUT', `/chat/${id}/members/${b.userId}/role`, { role: 'admin' });
    expect((await req(b.token, 'DELETE', `/chat/${id}/members/${d.userId}`)).statusCode).toBe(200);
    expect((await req(b.token, 'DELETE', `/chat/${id}/members/${owner.userId}`)).statusCode).toBe(403);
    expect((await req(d.token, 'GET', `/chat/${id}/messages`)).statusCode).toBe(404);
    // A group admin can delete someone's message; players then see it as deleted.
    const m = (await req(c.token, 'POST', `/chat/${id}/messages`, { body: 'spam spam' })).json().message;
    await req(b.token, 'DELETE', `/chat/messages/${m.id}`);
    expect((await req(c.token, 'GET', `/chat/${id}/messages`)).json().messages.at(-1)).toMatchObject({ deleted: true, body: null });
    // The owner leaves: the group passes to the admin.
    await req(owner.token, 'POST', `/chat/${id}/leave`);
    expect((await req(b.token, 'GET', `/chat/${id}`)).json().conversation.role).toBe('owner');
  });

  it('reports reach the CEO and Directors only; staff read every chat (logged), remove messages and pause players', async () => {
    const { t, req, player } = await setup();
    const a = await player('0711000001', 'Amina');
    const bully = await player('0711000002', 'Bully');
    const ceo = await registerUser(t, '0700000001');
    run(t.db, "UPDATE users SET role = 'admin', admin_role = 'ceo' WHERE id = ?", ceo.userId);
    const director = await registerUser(t, '0700000002');
    run(t.db, "UPDATE users SET role = 'admin', admin_role = 'director' WHERE id = ?", director.userId);
    const support = await registerUser(t, '0700000003');
    run(t.db, "UPDATE users SET role = 'admin', admin_role = 'support' WHERE id = ?", support.userId);
    const finance = await registerUser(t, '0700000004');
    run(t.db, "UPDATE users SET role = 'admin', admin_role = 'finance' WHERE id = ?", finance.userId);

    const { id } = (await req(bully.token, 'POST', '/chat/dm', { username: 'Amina' })).json();
    const threat = (await req(bully.token, 'POST', `/chat/${id}/messages`, { body: 'Send me 500 or else' })).json().message;
    await req(bully.token, 'DELETE', `/chat/messages/${threat.id}`); // trying to hide it
    expect((await req(a.token, 'POST', `/chat/messages/${threat.id}/report`, { reason: 'Threatening me for money' })).statusCode).toBe(200);
    // The CEO is alerted.
    expect(one(t.db, "SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND title LIKE '%reported%'", ceo.userId)!.n).toBe(1);

    // Only the CEO and Directors may see chats.
    for (const staff of [support, finance]) expect((await req(staff.token, 'GET', '/admin/chat/reports')).statusCode).toBe(403);
    const reports = (await req(director.token, 'GET', '/admin/chat/reports')).json().reports;
    expect(reports[0]).toMatchObject({ author: 'Bully', reporter: 'Amina', body: 'Send me 500 or else', deleted: true, where: 'Private chat' });
    // Reading the chat: staff see what was written even after it was deleted, and the read is logged (not told to players).
    const conv = (await req(ceo.token, 'GET', `/admin/chat/conversations/${id}`)).json().conversation;
    expect(conv.messages[0]).toMatchObject({ body: 'Send me 500 or else', deleted: true, reported: true });
    expect(one(t.db, "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'chat_viewed' AND user_id = ?", ceo.userId)!.n).toBe(1);
    expect(all(t.db, 'SELECT title FROM notifications WHERE user_id IN (?, ?)', a.userId, bully.userId).map((n) => n.title).join()).not.toMatch(/view|read|check/i);
    // Search finds it by a member's username.
    expect((await req(ceo.token, 'GET', '/admin/chat/conversations?q=bully')).json().conversations.map((c: { id: number }) => c.id)).toContain(id);

    // Pause the bully from chat for 7 days, and close the report (the reporter hears back).
    expect((await req(ceo.token, 'POST', `/admin/chat/users/${bully.userId}/ban`, { days: 7, reason: 'Threats' })).statusCode).toBe(200);
    const blocked = await req(bully.token, 'POST', `/chat/${id}/messages`, { body: 'hi' });
    expect(blocked.json().error).toMatchObject({ code: 'CHAT_BANNED', message: expect.stringMatching(/Threats/) });
    await req(ceo.token, 'POST', `/admin/chat/reports/${reports[0].id}/close`, { outcome: 'The player is paused from chat for 7 days' });
    expect((await req(ceo.token, 'GET', '/admin/chat/reports')).json().reports).toHaveLength(0);
    expect(one(t.db, "SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND title = 'Thanks for your report'", a.userId)!.n).toBe(1);
    // Lifting the pause.
    await req(ceo.token, 'POST', `/admin/chat/users/${bully.userId}/ban`, { days: 0, reason: '' });
    expect((await req(bully.token, 'POST', `/chat/${id}/messages`, { body: 'sorry' })).statusCode).toBe(200);
  });

  it('limits: message length, sending speed, and chat can be paused', async () => {
    const { t, req, player } = await setup();
    const a = await player('0711000001', 'Amina');
    await player('0711000002', 'Baraka');
    const { id } = (await req(a.token, 'POST', '/chat/dm', { username: 'Baraka' })).json();
    expect((await req(a.token, 'POST', `/chat/${id}/messages`, { body: 'x'.repeat(1001) })).statusCode).toBe(400);
    expect((await req(a.token, 'POST', `/chat/${id}/messages`, { body: '   ' })).statusCode).toBe(400);
    const codes: number[] = [];
    for (let i = 0; i < 21; i++) codes.push((await req(a.token, 'POST', `/chat/${id}/messages`, { body: `m${i}` })).statusCode);
    expect(codes.slice(0, 20).every((c) => c === 200)).toBe(true);
    expect(codes[20]).toBe(429);
    const { updateSettings } = await import('../src/services/settings.ts');
    updateSettings(t.db, { chatEnabled: false });
    expect((await req(a.token, 'GET', '/chat')).json().error.code).toBe('CHAT_PAUSED');
  });
});
