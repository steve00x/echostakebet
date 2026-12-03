import { describe, expect, it } from 'vitest';
import { run } from '../src/db.ts';
import { makeApp, registerUser } from './helpers.ts';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });
// Real file headers: a tiny JPEG, and the start of a WebM (Android) / MP4 (iPhone) recording.
const JPEG = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64');
const WEBM = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(2000, 7)]);
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypM4A '), Buffer.alloc(2000, 3)]);
const b64 = (b: Buffer, mime: string) => `data:${mime};base64,${b.toString('base64')}`;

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
  return { t, req, player };
}

describe('chat photos and voice notes', () => {
  it('members send and open photos and voice notes; outsiders and fakes are refused; deleting hides the file', async () => {
    const { t, req, player } = await setup();
    const a = await player('0711000001', 'Amina');
    const b = await player('0711000002', 'Baraka');
    const c = await player('0711000003', 'Chebet');
    const { id } = (await req(a.token, 'POST', '/chat/dm', { username: 'Baraka' })).json();

    const photo = await req(a.token, 'POST', `/chat/${id}/media`, { kind: 'image', data: b64(JPEG, 'image/jpeg'), caption: 'Look at this slip', width: 800, height: 600 });
    expect(photo.statusCode).toBe(200);
    const pm = photo.json().message;
    expect(pm).toMatchObject({ body: 'Look at this slip', media: { kind: 'image', width: 800, height: 600 } });
    const voice = (await req(a.token, 'POST', `/chat/${id}/media`, { kind: 'audio', data: b64(WEBM, 'audio/webm;codecs=opus'), durationMs: 4200 })).json().message;
    expect(voice).toMatchObject({ body: '', media: { kind: 'audio', durationMs: 4200 } });
    const long = (await req(b.token, 'POST', `/chat/${id}/media`, { kind: 'audio', data: b64(MP4, 'audio/mp4'), durationMs: 75_000 })).json();
    expect(long, JSON.stringify(long)).toHaveProperty('message');
    expect(long.message.media.durationMs).toBe(60_000); // capped at 60 s

    // The other member gets the file with its real type; the list shows what it is.
    const f = await req(b.token, 'GET', `/chat/media/${pm.media.id}`);
    expect(f.statusCode).toBe(200);
    expect(f.headers['content-type']).toContain('image/jpeg');
    expect(f.rawPayload.equals(JPEG)).toBe(true);
    expect((await req(b.token, 'GET', '/chat')).json().conversations[0].last.media).toBe('audio');
    // Not a member: no file.
    expect((await req(c.token, 'GET', `/chat/media/${pm.media.id}`)).statusCode).toBe(404);
    // A script dressed up as a photo, or a photo sent as a voice note: refused by its bytes.
    expect((await req(a.token, 'POST', `/chat/${id}/media`, { kind: 'image', data: b64(Buffer.from('<script>alert(1)</script>'), 'image/png') })).statusCode).toBe(400);
    expect((await req(a.token, 'POST', `/chat/${id}/media`, { kind: 'audio', data: b64(JPEG, 'audio/webm') })).statusCode).toBe(400);
    // Too big.
    const huge = Buffer.concat([JPEG.subarray(0, 3), Buffer.alloc(700 * 1024)]);
    expect((await req(a.token, 'POST', `/chat/${id}/media`, { kind: 'image', data: b64(huge, 'image/jpeg') })).statusCode).toBe(400);

    // Deleting the photo message hides the file from players, but moderators keep it.
    await req(a.token, 'DELETE', `/chat/messages/${pm.id}`);
    expect((await req(b.token, 'GET', `/chat/media/${pm.media.id}`)).statusCode).toBe(404);
    const ceo = await registerUser(t, '0700000001');
    run(t.db, "UPDATE users SET role = 'admin', admin_role = 'ceo' WHERE id = ?", ceo.userId);
    const support = await registerUser(t, '0700000002');
    run(t.db, "UPDATE users SET role = 'admin', admin_role = 'support' WHERE id = ?", support.userId);
    expect((await req(ceo.token, 'GET', `/admin/chat/media/${pm.media.id}`)).statusCode).toBe(200);
    expect((await req(support.token, 'GET', `/admin/chat/media/${pm.media.id}`)).statusCode).toBe(403);
    const seen = (await req(ceo.token, 'GET', `/admin/chat/conversations/${id}`)).json().conversation.messages[0];
    expect(seen).toMatchObject({ deleted: true, media: { kind: 'image' } });

    // Blocked: no photos either.
    await req(b.token, 'POST', `/chat/blocks/${a.userId}`);
    expect((await req(a.token, 'POST', `/chat/${id}/media`, { kind: 'image', data: b64(JPEG, 'image/jpeg') })).statusCode).toBe(403);
  });
});
