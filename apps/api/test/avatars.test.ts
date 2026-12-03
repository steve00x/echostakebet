import { describe, expect, it } from 'vitest';
import { AVATAR_KEYS, defaultAvatar } from '../../../packages/shared/avatars.ts';
import { fund, makeApp, registerUser } from './helpers.ts';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });
// A real (tiny) 1x1 JPEG.
const JPEG = '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';

describe('profile pictures', () => {
  it('everyone starts with an avatar and can pick another; bad keys are refused', async () => {
    const t = await makeApp();
    const u = await registerUser(t);
    const me = (await t.app.inject({ url: '/api/v1/me', headers: auth(u.token) })).json().user;
    expect(me.avatar).toBe(defaultAvatar(u.userId));
    expect(me.photoAt).toBeNull();
    const r = await t.app.inject({ method: 'PUT', url: '/api/v1/me/avatar', headers: auth(u.token), payload: { avatar: AVATAR_KEYS[5] } });
    expect(r.json().user.avatar).toBe(AVATAR_KEYS[5]);
    expect((await t.app.inject({ method: 'PUT', url: '/api/v1/me/avatar', headers: auth(u.token), payload: { avatar: 'zz' } })).statusCode).toBe(400);
  });

  it('a photo is private to its owner; non-images are refused; it can be removed', async () => {
    const t = await makeApp();
    const a = await registerUser(t, '0711000001');
    const b = await registerUser(t, '0711000002');
    const up = await t.app.inject({ method: 'PUT', url: '/api/v1/me/photo', headers: auth(a.token), payload: { data: `data:image/jpeg;base64,${JPEG}` } });
    expect(up.statusCode).toBe(200);
    expect(up.json().user.photoAt).toEqual(expect.any(Number));

    const mine = await t.app.inject({ url: '/api/v1/me/photo', headers: auth(a.token) });
    expect(mine.statusCode).toBe(200);
    expect(mine.headers['content-type']).toContain('image/jpeg');
    expect(mine.headers['cache-control']).toContain('private');
    expect(mine.rawPayload.equals(Buffer.from(JPEG, 'base64'))).toBe(true);
    // Another player gets their own (none), never someone else's; no login gets nothing.
    expect((await t.app.inject({ url: '/api/v1/me/photo', headers: auth(b.token) })).statusCode).toBe(404);
    expect((await t.app.inject({ url: '/api/v1/me/photo' })).statusCode).toBe(401);

    // A script dressed up as an image is refused by its bytes.
    const fake = Buffer.from('<svg onload="alert(1)"></svg>').toString('base64');
    expect((await t.app.inject({ method: 'PUT', url: '/api/v1/me/photo', headers: auth(a.token), payload: { data: `data:image/png;base64,${fake}` } })).statusCode).toBe(400);
    // Too big.
    const huge = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(260 * 1024)]).toString('base64');
    expect((await t.app.inject({ method: 'PUT', url: '/api/v1/me/photo', headers: auth(a.token), payload: { data: huge } })).statusCode).toBeGreaterThanOrEqual(400);

    const gone = await t.app.inject({ method: 'DELETE', url: '/api/v1/me/photo', headers: auth(a.token) });
    expect(gone.json().user.photoAt).toBeNull();
    expect((await t.app.inject({ url: '/api/v1/me/photo', headers: auth(a.token) })).statusCode).toBe(404);
  });

  it('other players see the avatar (never the photo) in the Crash bet list', async () => {
    const t = await makeApp();
    const u = await registerUser(t);
    fund(t.db, u.userId, 100);
    await t.app.inject({ method: 'PUT', url: '/api/v1/me/avatar', headers: auth(u.token), payload: { avatar: 'a09' } });
    await t.app.inject({ method: 'PUT', url: '/api/v1/me/photo', headers: auth(u.token), payload: { data: JPEG } });
    t.crash.newRound(Date.now());
    expect((await t.app.inject({ method: 'POST', url: '/api/v1/crash/bets', headers: auth(u.token), payload: { stake: 50, autoCashout: null } })).statusCode).toBe(200);
    const players = t.crash.players();
    expect(players[0]).toMatchObject({ avatar: 'a09' });
    expect(JSON.stringify(players)).not.toContain('photo');
  });
});
