import { describe, expect, it } from 'vitest';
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
  const owner = await player('0711000001', 'Owner');
  const mem = await player('0711000002', 'Member');
  const { id } = (await req(owner.token, 'POST', '/chat/groups', { name: 'Punters', usernames: ['Member'] })).json();
  const conv = async (token: string) => (await req(token, 'GET', `/chat/${id}`)).json().conversation;
  return { t, req, player, owner, mem, id, conv };
}

describe('group profile and settings', () => {
  it('defaults: admins edit info and add people, everyone sends, no approval', async () => {
    const { mem, conv } = await setup();
    const c = await conv(mem.token);
    expect(c.settings).toEqual({ editInfo: 'admins', send: 'all', add: 'admins', approve: false });
    expect(c.can).toMatchObject({ editInfo: false, send: true, add: false, settings: false });
    expect(c.inviteCode).toBeNull();
  });

  it('photo and description: admins by default, members once allowed; members see the photo, outsiders do not', async () => {
    const { req, player, owner, mem, id, conv } = await setup();
    const photo = { data: `data:image/jpeg;base64,${JPEG.toString('base64')}` };
    expect((await req(mem.token, 'PUT', `/chat/${id}/photo`, photo)).statusCode).toBe(403);
    expect((await req(mem.token, 'PATCH', `/chat/${id}/info`, { description: 'hi' })).statusCode).toBe(403);
    expect((await req(owner.token, 'PUT', `/chat/${id}/photo`, photo)).statusCode).toBe(200);
    expect((await req(owner.token, 'PATCH', `/chat/${id}/info`, { name: 'Weekend Punters', description: 'Tips and banter. Be kind.' })).statusCode).toBe(200);
    const c = await conv(mem.token);
    expect(c).toMatchObject({ name: 'Weekend Punters', description: 'Tips and banter. Be kind.', photoAt: expect.any(Number) });
    const f = await req(mem.token, 'GET', `/chat/${id}/photo`);
    expect(f.headers['content-type']).toContain('image/jpeg');
    const outsider = await player('0711000003', 'Outsider');
    expect((await req(outsider.token, 'GET', `/chat/${id}/photo`)).statusCode).toBe(404);
    // A fake photo is refused.
    expect((await req(owner.token, 'PUT', `/chat/${id}/photo`, { data: Buffer.from('<svg onload=x>').toString('base64') })).statusCode).toBe(400);
    // Let members edit: now they can.
    await req(owner.token, 'PUT', `/chat/${id}/settings`, { editInfo: 'all' });
    expect((await req(mem.token, 'PATCH', `/chat/${id}/info`, { description: 'Members can edit now' })).statusCode).toBe(200);
    expect((await req(mem.token, 'DELETE', `/chat/${id}/photo`)).statusCode).toBe(200);
    expect((await conv(owner.token)).photoAt).toBeNull();
    // Only admins change settings.
    expect((await req(mem.token, 'PUT', `/chat/${id}/settings`, { send: 'admins' })).statusCode).toBe(403);
  });

  it('only admins can send: members are refused, admins still can', async () => {
    const { req, owner, mem, id, conv } = await setup();
    await req(owner.token, 'PUT', `/chat/${id}/settings`, { send: 'admins' });
    expect((await conv(mem.token)).can.send).toBe(false);
    const r = await req(mem.token, 'POST', `/chat/${id}/messages`, { body: 'hello?' });
    expect(r.statusCode).toBe(403);
    expect(r.json().error.message).toMatch(/Only admins/);
    expect((await req(mem.token, 'POST', `/chat/${id}/media`, { kind: 'image', data: JPEG.toString('base64') })).statusCode).toBe(403);
    expect((await req(owner.token, 'POST', `/chat/${id}/messages`, { body: 'Announcement: tips at 6pm' })).statusCode).toBe(200);
  });

  it('members can add people when allowed; with approval on, joins and member adds wait for an admin', async () => {
    const { req, player, owner, mem, id, conv } = await setup();
    const c1 = await player('0711000004', 'Cara');
    const d1 = await player('0711000005', 'Dee');
    const e1 = await player('0711000006', 'Eli');
    expect((await req(mem.token, 'POST', `/chat/${id}/members`, { usernames: ['Cara'] })).statusCode).toBe(403);
    await req(owner.token, 'PUT', `/chat/${id}/settings`, { add: 'all' });
    const mc = await conv(mem.token);
    expect(mc.can.add).toBe(true);
    expect(mc.inviteCode).toEqual(expect.any(String)); // whoever may add can share the code
    expect((await req(mem.token, 'POST', `/chat/${id}/members`, { usernames: ['Cara'] })).json().added).toEqual(['Cara']);

    // Approval on: a member's add and a code join both wait.
    await req(owner.token, 'PUT', `/chat/${id}/settings`, { approve: true });
    expect((await req(mem.token, 'POST', `/chat/${id}/members`, { usernames: ['Dee'] })).json()).toMatchObject({ added: [], requested: ['Dee'] });
    expect((await req(e1.token, 'POST', '/chat/join', { code: mc.inviteCode })).json()).toEqual({ id, pending: true });
    expect((await req(e1.token, 'GET', `/chat/${id}/messages`)).statusCode).toBe(404); // not in yet
    expect((await conv(owner.token)).pending).toBe(2);
    const reqs = (await req(owner.token, 'GET', `/chat/${id}/requests`)).json().requests;
    expect(reqs.map((r: { username: string; addedBy: string | null }) => [r.username, r.addedBy])).toEqual([['Dee', 'Member'], ['Eli', null]]);
    expect((await req(mem.token, 'GET', `/chat/${id}/requests`)).statusCode).toBe(403);
    // Admin lets Eli in and declines Dee; an admin's own adds go straight in.
    await req(owner.token, 'POST', `/chat/${id}/requests/${e1.userId}`, { approve: true });
    await req(owner.token, 'POST', `/chat/${id}/requests/${d1.userId}`, { approve: false });
    expect((await req(e1.token, 'GET', `/chat/${id}/messages`)).statusCode).toBe(200);
    expect((await req(d1.token, 'GET', `/chat/${id}/messages`)).statusCode).toBe(404);
    // Turning approval off lets anyone still waiting in.
    const f1 = await player('0711000007', 'Fay');
    await req(f1.token, 'POST', '/chat/join', { code: mc.inviteCode });
    await req(owner.token, 'PUT', `/chat/${id}/settings`, { approve: false });
    expect((await req(f1.token, 'GET', `/chat/${id}/messages`)).statusCode).toBe(200);
    expect(c1).toBeTruthy();
  });
});
