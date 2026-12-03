import { describe, expect, it } from 'vitest';
import { run } from '../src/db.ts';
import { usernameProblem } from '../../../packages/shared/username.ts';
import { fund, makeApp, registerUser } from './helpers.ts';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const DAY = 24 * 3600_000;

describe('username rules', () => {
  it('allows ordinary names and refuses phone numbers, look-alikes of staff, and offensive words', () => {
    for (const ok of ['Steve', 'Dickson_07', 'Kumar', 'Gor.Mahia', 'Mtu_Wa_Bet', 'Supporter']) expect(usernameProblem(ok)).toBeNull();
    for (const bad of ['ab', 'x'.repeat(17), '1steve', 'steve__k', 'steve.', 'has space', 'Steve07123', '0712345678', 'adm1n', 'EchoStakeSupport', 'Support', 'mpesa_ke', 'Safaricom1', 'big_dick', 'kuma']) {
      expect(usernameProblem(bad), bad).not.toBeNull();
    }
  });
});

describe('usernames', () => {
  it('sets a unique name (any capitals), shows it to other players, and limits changes to once a month', async () => {
    const t = await makeApp();
    const a = await registerUser(t, '0711000001');
    const b = await registerUser(t, '0711000002');
    const set = (token: string, username: string) => t.app.inject({ method: 'PUT', url: '/api/v1/me/username', headers: auth(token), payload: { username } });

    expect((await t.app.inject({ url: '/api/v1/me', headers: auth(a.token) })).json().user.username).toBeNull();
    const r = await set(a.token, 'Steve');
    expect(r.statusCode).toBe(200);
    expect(r.json().user).toMatchObject({ username: 'Steve', usernameChangeAt: expect.any(Number) });
    // Taken, whatever the capitals; the live check says so too.
    expect((await set(b.token, 'STEVE')).statusCode).toBe(409);
    expect((await t.app.inject({ url: '/api/v1/me/username/check?name=steve', headers: auth(b.token) })).json()).toMatchObject({ ok: false, message: 'That username is taken' });
    expect((await t.app.inject({ url: '/api/v1/me/username/check?name=Steve_K', headers: auth(b.token) })).json()).toMatchObject({ ok: true });
    expect((await set(b.token, 'adm1n')).statusCode).toBe(400);
    // Changing only the capitals is fine; a new name waits 30 days.
    expect((await set(a.token, 'STEVE')).json().user.username).toBe('STEVE');
    expect((await set(a.token, 'Stevo')).statusCode).toBe(409);
    run(t.db, 'UPDATE users SET username_changed_at = ? WHERE id = ?', Date.now() - 31 * DAY, a.userId);
    expect((await set(a.token, 'Stevo')).json().user.username).toBe('Stevo');
    // The old name is free again.
    expect((await set(b.token, 'Steve')).statusCode).toBe(200);

    // Other players see it in the Crash bet list instead of the masked number.
    fund(t.db, a.userId, 100);
    t.crash.newRound(Date.now());
    await t.app.inject({ method: 'POST', url: '/api/v1/crash/bets', headers: auth(a.token), payload: { stake: 50, autoCashout: null } });
    const players = t.crash.players();
    expect(players[0]!.player).toBe('Stevo');
    expect(JSON.stringify(players)).not.toContain('0711');
  });

  it('an admin can remove a name that breaks the rules; the player is told and can pick again at once', async () => {
    const t = await makeApp();
    const boss = await registerUser(t, '0700000001');
    run(t.db, "UPDATE users SET role = 'admin', admin_role = 'support' WHERE id = ?", boss.userId);
    const trader = await registerUser(t, '0700000002');
    run(t.db, "UPDATE users SET role = 'admin', admin_role = 'trader' WHERE id = ?", trader.userId);
    const p = await registerUser(t, '0711000003');
    await t.app.inject({ method: 'PUT', url: '/api/v1/me/username', headers: auth(p.token), payload: { username: 'Rude_Name' } });
    const reset = (token: string) => t.app.inject({ method: 'POST', url: `/api/v1/admin/users/${p.userId}/username/reset`, headers: auth(token), payload: { reason: 'Offensive' } });
    expect((await reset(trader.token)).statusCode).toBe(403); // traders don't manage players
    expect((await reset(boss.token)).statusCode).toBe(200);
    const me = (await t.app.inject({ url: '/api/v1/me', headers: auth(p.token) })).json().user;
    expect(me).toMatchObject({ username: null, usernameChangeAt: null });
    expect((await t.app.inject({ method: 'PUT', url: '/api/v1/me/username', headers: auth(p.token), payload: { username: 'Nice_Name' } })).statusCode).toBe(200);
    // Admin search finds players by username.
    const found = (await t.app.inject({ url: '/api/v1/admin/users?q=nice', headers: auth(boss.token) })).json().users;
    expect(found.map((u: { id: number }) => u.id)).toEqual([p.userId]);
  });
});
