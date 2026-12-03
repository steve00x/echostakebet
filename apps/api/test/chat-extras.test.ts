import { describe, expect, it } from 'vitest';
import { one, run } from '../src/db.ts';
import { bus } from '../src/lib/events.ts';
import { updateSettings } from '../src/services/settings.ts';
import { typingTargets } from '../src/services/chat.ts';
import { flagReasons } from '../src/services/chat-safety.ts';
import { makeApp, registerUser } from './helpers.ts';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const JPEG = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64');

async function setup() {
  const t = await makeApp();
  const req = (token: string, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
    t.app.inject({ method, url: `/api/v1${url}`, headers: auth(token), ...(payload ? { payload } : {}) });
  const player = async (phone: string, username: string) => {
    const u = await registerUser(t, phone);
    await t.app.inject({ method: 'PUT', url: '/api/v1/me/username', headers: auth(u.token), payload: { username } });
    await req(u.token, 'POST', '/chat/accept');
    return u;
  };
  const a = await player('0711000001', 'Amina');
  const b = await player('0711000002', 'Baraka');
  const { id: dm } = (await req(a.token, 'POST', '/chat/dm', { username: 'Baraka' })).json();
  const send = async (token: string, conv: number, body: string, replyTo?: number) => (await req(token, 'POST', `/chat/${conv}/messages`, { body, ...(replyTo ? { replyTo } : {}) })).json().message;
  const msgs = async (token: string, conv: number) => (await req(token, 'GET', `/chat/${conv}/messages`)).json().messages;
  return { t, req, player, a, b, dm, send, msgs };
}

describe('replies and reactions', () => {
  it('a reply quotes the original; one reaction per person, changeable and removable', async () => {
    const { req, a, b, dm, send, msgs } = await setup();
    const q = await send(a.token, dm, 'Who wins tonight, Gor or Leopards?');
    const r = await send(b.token, dm, 'Gor, easily', q.id);
    expect(r.reply).toEqual({ id: q.id, username: 'Amina', body: 'Who wins tonight, Gor or Leopards?', media: null, deleted: false });
    // Replying to a message from another chat is refused.
    const { id: other } = (await req(a.token, 'POST', '/chat/groups', { name: 'Other group', usernames: [] })).json();
    const foreign = await send(a.token, other, 'elsewhere');
    expect((await req(b.token, 'POST', `/chat/${dm}/messages`, { body: 'x', replyTo: foreign.id })).statusCode).toBe(400);

    await req(a.token, 'POST', `/chat/messages/${r.id}/react`, { emoji: '🔥' });
    await req(b.token, 'POST', `/chat/messages/${r.id}/react`, { emoji: '🔥' });
    let list = await msgs(a.token, dm);
    expect(list.find((m: { id: number }) => m.id === r.id).reactions).toEqual([{ emoji: '🔥', users: [a.userId, b.userId] }]);
    await req(a.token, 'POST', `/chat/messages/${r.id}/react`, { emoji: '😂' }); // change
    await req(b.token, 'POST', `/chat/messages/${r.id}/react`, { emoji: '🔥' }); // same again: take back
    list = await msgs(a.token, dm);
    expect(list.find((m: { id: number }) => m.id === r.id).reactions).toEqual([{ emoji: '😂', users: [a.userId] }]);
    expect((await req(a.token, 'POST', `/chat/messages/${r.id}/react`, { emoji: '💩' })).statusCode).toBe(400);
    // Deleting the original shows the reply's quote as deleted.
    await req(a.token, 'DELETE', `/chat/messages/${q.id}`);
    expect((await msgs(b.token, dm)).find((m: { id: number }) => m.id === r.id).reply).toMatchObject({ deleted: true, body: null });
  });
});

describe('seen ticks and typing', () => {
  it('private chats show how far the other person read, unless either turned read receipts off', async () => {
    const { req, a, b, dm, send, msgs } = await setup();
    const m1 = await send(a.token, dm, 'hello');
    expect((await req(a.token, 'GET', `/chat/${dm}`)).json().conversation.readUpTo).toBe(0);
    const live: { event: string; payload: unknown; userIds: number[] }[] = [];
    const on = (e: (typeof live)[number]) => live.push(e);
    bus.on('chat', on);
    await msgs(b.token, dm); // Baraka reads it
    bus.off('chat', on);
    expect(live.find((e) => e.event === 'chat:read')).toMatchObject({ userIds: [a.userId], payload: { conversationId: dm, userId: b.userId, lastReadId: m1.id } });
    expect((await req(a.token, 'GET', `/chat/${dm}`)).json().conversation.readUpTo).toBe(m1.id);
    // Baraka turns receipts off: Amina no longer sees them (and he doesn't see hers).
    await req(b.token, 'PUT', '/chat/privacy', { readReceipts: false });
    expect((await req(b.token, 'GET', '/chat/status')).json().readReceipts).toBe(false);
    expect((await req(a.token, 'GET', `/chat/${dm}`)).json().conversation.readUpTo).toBeNull();
    expect((await req(b.token, 'GET', `/chat/${dm}`)).json().conversation.readUpTo).toBeNull();
  });

  it('typing reaches the other members, not outsiders, blockers or muted members of admins-only groups', async () => {
    const { t, req, player, a, b, dm } = await setup();
    expect(typingTargets(t.db, a.userId, dm)).toEqual({ userIds: [b.userId], username: 'Amina' });
    const c = await player('0711000003', 'Chebet');
    expect(typingTargets(t.db, c.userId, dm)).toBeNull();
    await req(b.token, 'POST', `/chat/blocks/${a.userId}`);
    expect(typingTargets(t.db, a.userId, dm)).toBeNull();
    const { id: g } = (await req(a.token, 'POST', '/chat/groups', { name: 'Announcements', usernames: ['Chebet'] })).json();
    await req(a.token, 'PUT', `/chat/${g}/settings`, { send: 'admins' });
    expect(typingTargets(t.db, c.userId, g)).toBeNull();
    expect(typingTargets(t.db, a.userId, g)).toEqual({ userIds: [c.userId], username: 'Amina' });
  });
});

describe('group notices', () => {
  it('group actions appear as notices that do not count as unread', async () => {
    const { req, player, a, send, msgs } = await setup();
    const c = await player('0711000003', 'Chebet');
    const { id: g } = (await req(a.token, 'POST', '/chat/groups', { name: 'Weekend Punters', usernames: ['Baraka'] })).json();
    await req(a.token, 'POST', `/chat/${g}/members`, { usernames: ['Chebet'] });
    await req(a.token, 'PATCH', `/chat/${g}/info`, { name: 'Sunday Punters' });
    await req(a.token, 'PUT', `/chat/${g}/photo`, { data: JPEG.toString('base64') });
    await req(a.token, 'PUT', `/chat/${g}/settings`, { send: 'admins' });
    const events = (await msgs(a.token, g)).map((m: { event: { type: string } | null }) => m.event?.type);
    expect(events).toEqual(['created', 'added', 'added', 'renamed', 'photo', 'settings']);
    const chebet = c.token;
    expect((await req(chebet, 'GET', '/chat/unread')).json().unread).toBe(0); // notices aren't unread
    await send(a.token, g, 'Kick-off at 6');
    expect((await req(chebet, 'GET', '/chat/unread')).json().unread).toBe(1);
    // Notices can't be reported, reacted to, edited or deleted.
    const notice = (await msgs(a.token, g))[0];
    expect((await req(a.token, 'POST', `/chat/messages/${notice.id}/react`, { emoji: '👍' })).statusCode).toBe(404);
    expect((await req(a.token, 'DELETE', `/chat/messages/${notice.id}`)).statusCode).toBe(404);
  });
});

describe('editing', () => {
  it('own messages for 15 minutes, marked edited; moderators see every earlier version', async () => {
    const { t, req, a, b, dm, send, msgs } = await setup();
    const m = await send(a.token, dm, 'Arsenal 2-0');
    expect((await req(a.token, 'PATCH', `/chat/messages/${m.id}`, { body: 'Arsenal 2-1' })).statusCode).toBe(200);
    expect((await msgs(b.token, dm)).at(-1)).toMatchObject({ body: 'Arsenal 2-1', edited: true });
    expect((await req(b.token, 'PATCH', `/chat/messages/${m.id}`, { body: 'hacked' })).statusCode).toBe(403);
    run(t.db, 'UPDATE chat_messages SET created_at = ? WHERE id = ?', Date.now() - 16 * 60_000, m.id);
    expect((await req(a.token, 'PATCH', `/chat/messages/${m.id}`, { body: 'too late' })).statusCode).toBe(409);
    const ceo = await registerUser(t, '0700000001');
    run(t.db, "UPDATE users SET role = 'admin', admin_role = 'ceo' WHERE id = ?", ceo.userId);
    const staff = (await req(ceo.token, 'GET', `/admin/chat/conversations/${dm}`)).json().conversation.messages.at(-1);
    expect(staff).toMatchObject({ body: 'Arsenal 2-1', edited: true, earlier: [{ body: 'Arsenal 2-0', at: expect.any(Number) }] });
  });
});

describe('moderation', () => {
  it('flags threats, abuse and money or crypto requests automatically; moderators see and close them', async () => {
    expect(flagReasons('Nice goal!')).toEqual([]);
    expect(flagReasons('Dickson scored twice')).toEqual([]);
    expect(flagReasons('send me money or I will find you')).toEqual(expect.arrayContaining(['Possible threat', 'Asks for money, a PIN or crypto']));
    expect(flagReasons('nitakuua')).toContain('Possible threat');
    expect(flagReasons('pay to 0x52908400098527886E0F7030069857D2E4169EE7')).toContain('Crypto wallet address');

    const { t, req, a, b, dm, send } = await setup();
    const ceo = await registerUser(t, '0700000001');
    run(t.db, "UPDATE users SET role = 'admin', admin_role = 'ceo' WHERE id = ?", ceo.userId);
    const bad = await send(b.token, dm, 'Send me money on 0722000111 or else');
    await send(b.token, dm, 'Good game today');
    const flags = (await req(ceo.token, 'GET', '/admin/chat/flags')).json().flags;
    expect(flags).toHaveLength(1);
    expect(flags[0]).toMatchObject({ messageId: bad.id, author: 'Baraka', where: 'Private chat', reasons: expect.arrayContaining(['Asks for money, a PIN or crypto']) });
    expect(one(t.db, "SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND title LIKE '%flagged%'", ceo.userId)!.n).toBe(1);
    await req(ceo.token, 'POST', `/admin/chat/flags/${bad.id}/close`, { outcome: 'Warned the player' });
    expect((await req(ceo.token, 'GET', '/admin/chat/flags')).json().flags).toHaveLength(0);
    // The message was still delivered: a moderator decides.
    expect((await req(a.token, 'GET', `/chat/${dm}/messages`)).json().messages.some((m: { id: number }) => m.id === bad.id)).toBe(true);
    // Editing into something bad flags it too.
    const ok = await send(a.token, dm, 'hi');
    await req(a.token, 'PATCH', `/chat/messages/${ok.id}`, { body: 'nitumie pesa sasa' });
    expect((await req(ceo.token, 'GET', '/admin/chat/flags')).json().flags.map((f: { messageId: number }) => f.messageId)).toContain(ok.id);
  });

  it('new accounts (first hour): no photos, voice notes or links, and 5 messages a minute', async () => {
    const { t, req, a, dm } = await setup();
    updateSettings(t.db, { chatNewAccountMinutes: 60 });
    const photo = await req(a.token, 'POST', `/chat/${dm}/media`, { kind: 'image', data: JPEG.toString('base64') });
    expect(photo.statusCode).toBe(403);
    expect(photo.json().error.code).toBe('NEW_ACCOUNT');
    expect((await req(a.token, 'POST', `/chat/${dm}/messages`, { body: 'join www.free-tips.bet now' })).statusCode).toBe(403);
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) codes.push((await req(a.token, 'POST', `/chat/${dm}/messages`, { body: `m${i}` })).statusCode);
    expect(codes.slice(0, 5).every((c) => c === 200)).toBe(true);
    expect(codes[5]).toBe(429);
    // An hour later: all allowed.
    run(t.db, 'UPDATE users SET created_at = ? WHERE id = ?', Date.now() - 2 * 3600_000, a.userId);
    run(t.db, 'DELETE FROM chat_messages WHERE user_id = ?', a.userId);
    expect((await req(a.token, 'POST', `/chat/${dm}/media`, { kind: 'image', data: JPEG.toString('base64') })).statusCode).toBe(200);
    expect((await req(a.token, 'POST', `/chat/${dm}/messages`, { body: 'see www.example.com' })).statusCode).toBe(200);
  });
});
