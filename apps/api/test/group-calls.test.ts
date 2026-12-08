import { describe, expect, it } from 'vitest';
import { bus } from '../src/lib/events.ts';
import { updateSettings } from '../src/services/settings.ts';
import { GROUP_CALL_MAX, GROUP_SEEN_MS, groupCallsTick, groupRelayOk } from '../src/services/group-calls.ts';
import { RING_MS } from '../src/services/calls.ts';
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
  const names = ['Amina', 'Baraka', 'Chebet', 'Daudi', 'Eshe', 'Faraji', 'Halima', 'Imani', 'Juma', 'Kito'];
  const everyone =  await Promise.all(names.map((n, i) => player(`07110004${String(i).padStart(2, '0')}`, n)));
  const [a, b, c, d, e, f] = everyone;
  const { id: g } = (await req(a!.token, 'POST', '/chat/groups', { name: 'Fans', usernames: names.slice(1) })).json();
  const events: { userIds: number[]; event: string; payload: any }[] = [];
  bus.on('gcall', (ev) => events.push(ev));
  const notices = async (token: string) =>
    ((await req(token, 'GET', `/chat/${g}/messages`)).json().messages as { event?: { type: string; status?: string; people?: number } }[])
      .filter((m) => m.event?.type === 'group_call').map((m) => m.event);
  return { t, req, everyone, a: a!, b: b!, c: c!, d: d!, e: e!, f: f!, g, events, notices };
}

describe('group calls', () => {
  it('rings the group, lets people join and leave, and ends when the last person leaves', async () => {
    const { req, a, b, c, g, events, notices } = await setup();
    const r = (await req(a.token, 'POST', `/chat/${g}/group-call`)).json();
    expect(r.call.status).toBe('active');
    expect(r.peers).toEqual([]);
    expect(r.ice[0].urls[0]).toMatch(/^stun:/);
    const ring = events.find((x) => x.event === 'gcall:incoming')!;
    expect(ring.userIds).toEqual(expect.arrayContaining([b.userId, c.userId]));
    expect(ring.userIds).not.toContain(a.userId);
    expect((await notices(b.token)).at(-1)).toMatchObject({ status: 'started' });
    // The chat shows the call going on.
    expect((await req(b.token, 'GET', `/chat/${g}`)).json().conversation.groupCall).toMatchObject({ id: r.call.id, joined: 1, max: GROUP_CALL_MAX });
    // Baraka opens the app: the call is ringing for him.
    expect((await req(b.token, 'GET', '/gcalls/current')).json()).toMatchObject({ state: 'ringing', call: { id: r.call.id } });
    // He joins and connects to Amina; Chebet joins and connects to both.
    expect((await req(b.token, 'POST', `/gcalls/${r.call.id}/join`)).json().peers).toEqual([a.userId]);
    const cj = (await req(c.token, 'POST', `/gcalls/${r.call.id}/join`)).json();
    expect(cj.peers.sort()).toEqual([a.userId, b.userId].sort());
    expect(cj.call.people.filter((p: { state: string }) => p.state === 'joined')).toHaveLength(3);
    expect(events.at(-1)!.event).toBe('gcall:update');
    // Leaving keeps the call going for the others; the last one out ends it.
    await req(a.token, 'POST', `/gcalls/${r.call.id}/leave`);
    expect((await req(b.token, 'GET', `/chat/${g}`)).json().conversation.groupCall.joined).toBe(2);
    await req(b.token, 'POST', `/gcalls/${r.call.id}/leave`);
    expect((await req(c.token, 'POST', `/gcalls/${r.call.id}/leave`)).json().call.status).toBe('ended');
    expect(events.some((x) => x.event === 'gcall:ended')).toBe(true);
    expect((await notices(b.token)).at(-1)).toMatchObject({ status: 'ended', people: 3 });
    expect((await req(b.token, 'GET', `/chat/${g}`)).json().conversation.groupCall).toBeNull();
  });

  it('holds 8 people at most, and starting again joins the call going on', async () => {
    const { req, everyone, a, b, g } = await setup();
    expect(GROUP_CALL_MAX).toBe(8);
    const id = (await req(a.token, 'POST', `/chat/${g}/group-call`)).json().call.id;
    // Baraka taps call in the group too: he joins the same call.
    expect((await req(b.token, 'POST', `/chat/${g}/group-call`)).json().call.id).toBe(id);
    for (const p of everyone.slice(2, GROUP_CALL_MAX)) expect((await req(p.token, 'POST', `/gcalls/${id}/join`)).statusCode).toBe(200);
    const ninth = everyone[GROUP_CALL_MAX]!;
    const full = await req(ninth.token, 'POST', `/gcalls/${id}/join`);
    expect(full.statusCode).toBe(409);
    expect(full.json().error.code).toBe('CALL_FULL');
    await req(everyone[3]!.token, 'POST', `/gcalls/${id}/leave`);
    expect((await req(ninth.token, 'POST', `/gcalls/${id}/join`)).statusCode).toBe(200);
  });

  it('only members; blocked people are kept apart; busy players are not rung', async () => {
    const { t, req, a, b, c, d, f, g, events } = await setup();
    const outsider = await registerUser(t, '0711000499');
    await t.app.inject({ method: 'PUT', url: '/api/v1/me/username', headers: auth(outsider.token), payload: { username: 'Gitau' } });
    await req(outsider.token, 'POST', '/chat/accept');
    expect((await req(outsider.token, 'POST', `/chat/${g}/group-call`)).statusCode).toBe(404);
    // A 1-to-1 chat isn't a group.
    const { id: dm } = (await req(a.token, 'POST', '/chat/dm', { username: 'Baraka' })).json();
    expect((await req(a.token, 'POST', `/chat/${dm}/group-call`)).json().error.code).toBe('NOT_GROUP');
    // Faraji is on a private call with Daudi, so the group call doesn't ring them.
    const { id: dm2 } = (await req(f.token, 'POST', '/chat/dm', { username: 'Daudi' })).json();
    await req(d.token, 'POST', '/chat/dm', { username: 'Faraji' });
    expect((await req(f.token, 'POST', `/chat/${dm2}/call`)).statusCode).toBe(200);
    // Chebet blocked Amina.
    await req(c.token, 'POST', `/chat/blocks/${a.userId}`);
    const r = (await req(a.token, 'POST', `/chat/${g}/group-call`)).json();
    const rung = events.find((x) => x.event === 'gcall:incoming')!.userIds;
    expect(rung).toContain(b.userId);
    expect(rung).not.toContain(c.userId);
    expect(rung).not.toContain(d.userId);
    expect(rung).not.toContain(f.userId);
    expect((await req(c.token, 'POST', `/gcalls/${r.call.id}/join`)).json().error.code).toBe('BLOCKED');
    // In a group call, a private call can't reach you.
    await req(b.token, 'POST', `/gcalls/${r.call.id}/join`);
    expect((await req(a.token, 'POST', `/chat/${dm}/call`)).json().error.code).toBe('IN_CALL');
  });

  it('passes connection messages only between people in the call; rings time out; quiet phones drop out', async () => {
    const { t, req, a, b, c, g } = await setup();
    const id = (await req(a.token, 'POST', `/chat/${g}/group-call`)).json().call.id;
    expect(groupRelayOk(t.db, a.userId, id, b.userId)).toBe(false); // Baraka hasn't joined
    await req(b.token, 'POST', `/gcalls/${id}/join`);
    expect(groupRelayOk(t.db, a.userId, id, b.userId)).toBe(true);
    expect(groupRelayOk(t.db, c.userId, id, b.userId)).toBe(false);
    // Nobody else answers: their ring becomes missed.
    groupCallsTick(t.db, Date.now() + RING_MS + 1);
    expect((await req(c.token, 'GET', '/gcalls/current')).json().call).toBeNull();
    // Baraka's phone keeps checking in; Amina's goes quiet and she drops out.
    const later = Date.now() + GROUP_SEEN_MS - 5000;
    (await import('../src/services/group-calls.ts')).pingGroupCall(t.db, b.userId, id, later);
    groupCallsTick(t.db, Date.now() + GROUP_SEEN_MS + 1);
    expect(groupRelayOk(t.db, a.userId, id, b.userId)).toBe(false);
    expect((await req(b.token, 'GET', `/chat/${g}`)).json().conversation.groupCall.joined).toBe(1);
    // When Baraka goes quiet too, the call ends.
    groupCallsTick(t.db, later + GROUP_SEEN_MS + 1);
    expect((await req(b.token, 'GET', `/chat/${g}`)).json().conversation.groupCall).toBeNull();
  });
});
