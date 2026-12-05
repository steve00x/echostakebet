import { describe, expect, it } from 'vitest';
import { one, run } from '../src/db.ts';
import { STATUS_LIFE_MS, statusFeed } from '../src/services/status.ts';
import { makeApp, registerUser } from './helpers.ts';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const JPEG = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64');

async function setup() {
  const t = await makeApp();
  const req = (token: string, method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object) =>
    t.app.inject({ method, url: `/api/v1${url}`, headers: auth(token), ...(payload ? { payload } : {}) });
  const player = async (phone: string, username: string) => {
    const u = await registerUser(t, phone);
    await t.app.inject({ method: 'PUT', url: '/api/v1/me/username', headers: auth(u.token), payload: { username } });
    await req(u.token, 'POST', '/chat/accept');
    return u;
  };
  const a = await player('0711000401', 'Amina');
  const b = await player('0711000402', 'Baraka');
  const c = await player('0711000403', 'Chebet');
  const { id: dm } = (await req(a.token, 'POST', '/chat/dm', { username: 'Baraka' })).json();
  const feed = async (token: string) => (await req(token, 'GET', '/status')).json();
  return { t, req, a, b, c, dm, feed };
}

describe('status', () => {
  it('text and photo statuses reach private-chat contacts only; views are counted for the author', async () => {
    const { req, a, b, c, feed } = await setup();
    const s1 = (await req(a.token, 'POST', '/status', { kind: 'text', body: 'Gor Mahia leo!', bg: 'gold' })).json().status;
    expect(s1).toMatchObject({ kind: 'text', body: 'Gor Mahia leo!', bg: 'gold', views: 0 });
    const s2 = (await req(a.token, 'POST', '/status', { kind: 'image', body: 'Uwanjani', data: JPEG.toString('base64'), width: 1, height: 1 })).json().status;
    expect(s2.kind).toBe('image');

    // Baraka (a contact) sees both, unseen; Chebet (a stranger) sees nothing.
    const fb = await feed(b.token);
    expect(fb.contacts).toHaveLength(1);
    expect(fb.contacts[0]).toMatchObject({ user: { username: 'Amina' }, allSeen: false });
    expect(fb.contacts[0].statuses.map((s: { id: number }) => s.id)).toEqual([s1.id, s2.id]);
    expect((await feed(c.token)).contacts).toHaveLength(0);
    // The photo: for contacts and the author only.
    expect((await req(b.token, 'GET', `/status/${s2.id}/image`)).statusCode).toBe(200);
    expect((await req(c.token, 'GET', `/status/${s2.id}/image`)).statusCode).toBe(404);
    expect((await req(c.token, 'POST', `/status/${s1.id}/view`)).statusCode).toBe(404);

    // Baraka views them: they're seen for him, and Amina sees who viewed.
    await req(b.token, 'POST', `/status/${s1.id}/view`);
    await req(b.token, 'POST', `/status/${s2.id}/view`);
    await req(b.token, 'POST', `/status/${s1.id}/view`); // twice counts once
    expect((await feed(b.token)).contacts[0].allSeen).toBe(true);
    const mine = (await feed(a.token)).mine;
    expect(mine.map((s: { views: number }) => s.views)).toEqual([1, 1]);
    expect((await req(a.token, 'GET', `/status/${s1.id}/viewers`)).json().viewers).toEqual([expect.objectContaining({ username: 'Baraka' })]);
    expect((await req(b.token, 'GET', `/status/${s1.id}/viewers`)).statusCode).toBe(404); // only the author
  });

  it('replies go to the private chat; blocking hides statuses; they expire after 24 hours; authors can delete', async () => {
    const { t, req, a, b, dm, feed } = await setup();
    const s = (await req(a.token, 'POST', '/status', { kind: 'text', body: 'Who is watching tonight?' })).json().status;
    const r = (await req(b.token, 'POST', `/status/${s.id}/reply`, { body: 'Me!' })).json();
    expect(r.conversationId).toBe(dm);
    expect(r.message.body).toContain('Who is watching tonight?');
    expect(r.message.body).toContain('Me!');
    expect((await req(a.token, 'POST', `/status/${s.id}/reply`, { body: 'self' })).statusCode).toBe(404);

    // Expired after 24 hours.
    expect(statusFeed(t.db, b.userId, s.createdAt + STATUS_LIFE_MS + 1).contacts).toHaveLength(0);
    // Blocking hides them (either way).
    await req(b.token, 'POST', `/chat/blocks/${a.userId}`);
    expect((await feed(b.token)).contacts).toHaveLength(0);
    // The author deletes it.
    expect((await req(a.token, 'DELETE', `/status/${s.id}`)).statusCode).toBe(200);
    expect((await feed(a.token)).mine).toHaveLength(0);
  });

  it('public statuses: anyone on chat can see them (not blocked people), and replying opens a private chat', async () => {
    const { t, req, a, b, c, feed } = await setup();
    run(t.db, 'UPDATE users SET created_at = ?', Date.now() - 48 * 3600_000);
    const pub = (await req(a.token, 'POST', '/status', { kind: 'text', body: 'Derby day!', audience: 'everyone' })).json().status;
    expect(pub.audience).toBe('everyone');
    await req(a.token, 'POST', '/status', { kind: 'text', body: 'Contacts only' });
    // Chebet isn't a contact: she sees only the public one, under "everyone".
    const fc = await feed(c.token);
    expect(fc.contacts).toHaveLength(0);
    expect(fc.everyone).toHaveLength(1);
    expect(fc.everyone[0].statuses.map((s: { id: number }) => s.id)).toEqual([pub.id]);
    // Baraka (a contact) sees both under contacts, and not twice.
    const fb = await feed(b.token);
    expect(fb.contacts[0].statuses).toHaveLength(2);
    expect(fb.everyone).toHaveLength(0);
    // Chebet views it and replies: a new private chat with Amina.
    expect((await req(c.token, 'POST', `/status/${pub.id}/view`)).statusCode).toBe(200);
    const rr = await req(c.token, "POST", `/status/${pub.id}/reply`, { body: "Tutashinda!" });
    const r = rr.json();
    expect(r.conversationId).toBeGreaterThan(0);
    // Blocked: gone.
    await req(a.token, 'POST', `/chat/blocks/${c.userId}`);
    expect((await feed(c.token)).everyone).toHaveLength(0);
    expect((await req(c.token, 'POST', `/status/${pub.id}/view`)).statusCode).toBe(404);
  });

  it('moderation: reports and auto-flags reach staff, who can remove a status; players cannot', async () => {
    const { t, req, a, b, feed } = await setup();
    const ceo = await registerUser(t, '0700000444');
    run(t.db, "UPDATE users SET role = 'admin', admin_role = 'ceo' WHERE id = ?", ceo.userId);
    const s = (await req(a.token, 'POST', '/status', { kind: 'text', body: 'Nice goal' })).json().status;
    expect((await req(b.token, 'POST', `/status/${s.id}/report`, { reason: 'Spam' })).statusCode).toBe(200);
    // A threat is flagged automatically.
    const bad = (await req(a.token, 'POST', '/status', { kind: 'text', body: 'I will find you, send me money' })).json().status;
    expect(one(t.db, 'SELECT reason FROM chat_status_reports WHERE status_id = ?', bad.id)!.reason).toMatch(/^Auto: /);

    expect((await req(b.token, 'GET', '/admin/chat/statuses')).statusCode).toBe(403);
    const reports = (await req(ceo.token, 'GET', '/admin/chat/statuses')).json().reports;
    expect(reports.map((r: { statusId: number }) => r.statusId).sort()).toEqual([s.id, bad.id].sort());
    expect((await req(ceo.token, 'POST', `/admin/chat/statuses/${s.id}/remove`)).statusCode).toBe(200);
    expect((await feed(b.token)).contacts[0].statuses.map((x: { id: number }) => x.id)).toEqual([bad.id]);
  });
});

describe('video clips', () => {
  // A tiny WebM header and an MP4 ("ftyp") header: enough to be recognised as video containers.
  const WEBM = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(200, 1)]);
  const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypmp42'), Buffer.alloc(200, 2)]);

  it('a video in chat plays for members, then expires after 72 hours and its file is cleared', async () => {
    const { t, req, a, b, c, dm } = await setup();
    const { VIDEO_KEEP_MS, pruneChatVideos } = await import('../src/services/chat.ts');
    const msg = (await req(a.token, 'POST', `/chat/${dm}/media`, { kind: 'video', data: WEBM.toString('base64'), durationMs: 12_000, width: 480, height: 640 })).json().message;
    expect(msg.media).toMatchObject({ kind: 'video', durationMs: 12_000, expired: false });
    expect(msg.media.expiresAt - Date.now()).toBeGreaterThan(VIDEO_KEEP_MS - 60_000);
    expect((await req(b.token, 'GET', `/chat/media/${msg.media.id}`)).statusCode).toBe(200);
    expect((await req(c.token, 'GET', `/chat/media/${msg.media.id}`)).statusCode).toBe(404); // not a member
    // Not a real video container: refused.
    expect((await req(a.token, 'POST', `/chat/${dm}/media`, { kind: 'video', data: Buffer.alloc(300, 7).toString('base64') })).statusCode).toBe(400);
    // 72 hours later: expired for everyone, and the hourly clean-up deletes the file.
    run(t.db, 'UPDATE chat_media SET expires_at = ? WHERE id = ?', Date.now() - 1000, msg.media.id);
    expect((await req(b.token, 'GET', `/chat/media/${msg.media.id}`)).statusCode).toBe(404);
    const list = (await req(b.token, 'GET', `/chat/${dm}/messages`)).json().messages;
    expect(list.find((m: { id: number }) => m.id === msg.id).media.expired).toBe(true);
    pruneChatVideos(t.db);
    expect(one(t.db, 'SELECT size FROM chat_media WHERE id = ?', msg.media.id)!.size).toBe(0);
  });

  it('videos upload as raw bytes and stream through a signed link with byte ranges', async () => {
    const { t, req, a, b, c, dm } = await setup();
    const up = await t.app.inject({
      method: 'POST', url: `/api/v1/chat/${dm}/media/video?durationMs=8000&width=360&height=640&caption=Goal`,
      headers: { ...auth(a.token), 'content-type': 'application/octet-stream' }, payload: MP4,
    });
    expect(up.statusCode).toBe(200);
    const msg = up.json().message;
    expect(msg).toMatchObject({ body: 'Goal', media: { kind: 'video', durationMs: 8000, width: 360 } });
    // Only members get a link; the link works without the sign-in header.
    expect((await req(c.token, 'GET', `/chat/media/${msg.media.id}/link`)).statusCode).toBe(404);
    const { path } = (await req(b.token, 'GET', `/chat/media/${msg.media.id}/link`)).json();
    const full = await t.app.inject({ method: 'GET', url: `/api/v1${path}` });
    expect(full.statusCode).toBe(200);
    expect(full.headers['content-type']).toMatch(/^video\/mp4/);
    expect(full.rawPayload.length).toBe(MP4.length);
    const part = await t.app.inject({ method: 'GET', url: `/api/v1${path}`, headers: { range: 'bytes=4-11' } });
    expect(part.statusCode).toBe(206);
    expect(part.headers['content-range']).toBe(`bytes 4-11/${MP4.length}`);
    expect(part.rawPayload.toString()).toBe('ftypmp42');
    // A tampered link is refused; so is a link once the video expires.
    expect((await t.app.inject({ method: 'GET', url: `/api/v1${path.replace(/s=./, 's=X')}` })).statusCode).toBe(403);
    run(t.db, 'UPDATE chat_media SET expires_at = ? WHERE id = ?', Date.now() - 1000, msg.media.id);
    expect((await t.app.inject({ method: 'GET', url: `/api/v1${path}` })).statusCode).toBe(404);
  });

  it('video statuses work like photo ones (24 hours, contacts only)', async () => {
    const { req, a, b, c } = await setup();
    const s = (await req(a.token, 'POST', '/status', { kind: 'video', data: MP4.toString('base64'), durationMs: 9000, body: 'Goal!' })).json().status;
    expect(s).toMatchObject({ kind: 'video', body: 'Goal!' });
    expect(s.expiresAt - s.createdAt).toBe(STATUS_LIFE_MS);
    expect((await req(b.token, 'GET', `/status/${s.id}/image`)).headers['content-type']).toMatch(/^video\/mp4/);
    expect((await req(c.token, 'GET', `/status/${s.id}/image`)).statusCode).toBe(404);
  });
});
