import { describe, expect, it } from 'vitest';
import { one, run } from '../src/db.ts';
import { permissionFor, ROLE_PERMISSIONS } from '../../../packages/shared/roles.ts';
import { makeApp, registerUser } from './helpers.ts';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

async function team() {
  const t = await makeApp();
  const ceo = await registerUser(t, '0700000001');
  run(t.db, "UPDATE users SET role = 'admin', admin_role = 'ceo' WHERE id = ?", ceo.userId);
  const mk = async (phone: string, role: string) => {
    const u = await registerUser(t, phone);
    run(t.db, "UPDATE users SET role = 'admin', admin_role = ? WHERE id = ?", role, u.userId);
    return u;
  };
  return { t, ceo, mk };
}

describe('admin roles', () => {
  it('maps every admin page to a permission, and new pages default to the most restricted', () => {
    expect(permissionFor('POST', '/admin/payouts')).toBe('payouts');
    expect(permissionFor('POST', '/admin/payouts/4/approve')).toBe('approve');
    expect(permissionFor('POST', '/admin/users/3/adjust')).toBe('players.manage');
    expect(permissionFor('GET', '/admin/users/3')).toBe('players');
    expect(permissionFor('GET', '/admin/fixtures')).toBe('trading');
    expect(permissionFor('GET', '/admin/something-new')).toBe('settings');
    expect(ROLE_PERMISSIONS.trader).not.toContain('payouts');
  });

  it('each role reaches only its own parts of the admin panel', async () => {
    const { t, mk } = await team();
    const fin = await mk('0711000001', 'finance');
    const sup = await mk('0711000002', 'support');
    const tra = await mk('0711000003', 'trader');
    const get = (token: string, url: string) => t.app.inject({ url: `/api/v1${url}`, headers: auth(token) });
    expect((await get(fin.token, '/admin/payments')).statusCode).toBe(200);
    expect((await get(fin.token, '/admin/settings')).statusCode).toBe(403);
    expect((await get(sup.token, '/admin/users')).statusCode).toBe(200);
    expect((await get(sup.token, '/admin/payouts')).statusCode).toBe(403);
    expect((await get(tra.token, '/admin/matches')).statusCode).toBe(200);
    const denied = await get(tra.token, '/admin/payments');
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error.message).toMatch(/Your role \(Trader\) can't do this/);
    // Profile tells the screens what to show.
    const me = (await get(sup.token, '/me')).json().user;
    expect(me).toMatchObject({ adminRole: 'support' });
    expect(me.permissions).toContain('support');
  });

  it('Directors manage every admin except the CEO; only the CEO makes a CEO; there is always a CEO', async () => {
    const { t, ceo, mk } = await team();
    const dir = await mk('0711000010', 'director');
    const target = await registerUser(t, '0711000011');
    const other = await registerUser(t, '0711000012');
    const post = (token: string, payload: object) => t.app.inject({ method: 'POST', url: '/api/v1/admin/team', headers: auth(token), payload });
    const patch = (token: string, id: number, role: string) => t.app.inject({ method: 'PATCH', url: `/api/v1/admin/team/${id}`, headers: auth(token), payload: { role } });
    // A Director can't appoint a CEO, but can add a Finance admin and another Director.
    expect((await post(dir.token, { phone: '0711000011', role: 'ceo' })).json().error.message).toMatch(/Only the CEO can appoint, change or remove a CEO/);
    expect((await post(dir.token, { phone: '0711000011', role: 'finance' })).statusCode).toBe(200);
    expect(one(t.db, 'SELECT admin_role FROM users WHERE id = ?', target.userId)!.admin_role).toBe('finance');
    expect((await post(dir.token, { phone: '0711000012', role: 'director' })).statusCode).toBe(200);
    // ...change their roles (but never up to CEO), and remove them.
    expect((await patch(dir.token, target.userId, 'trader')).statusCode).toBe(200);
    expect((await patch(dir.token, target.userId, 'ceo')).statusCode).toBe(403);
    expect((await t.app.inject({ method: 'DELETE', url: `/api/v1/admin/team/${other.userId}`, headers: auth(dir.token) })).statusCode).toBe(200);
    // Director can't touch the CEO; CEO can't demote themselves; last CEO stays.
    expect((await patch(dir.token, ceo.userId, 'support')).statusCode).toBe(403);
    expect((await t.app.inject({ method: 'DELETE', url: `/api/v1/admin/team/${ceo.userId}`, headers: auth(dir.token) })).statusCode).toBe(403);
    expect((await t.app.inject({ method: 'POST', url: `/api/v1/admin/team/${ceo.userId}/logout-everywhere`, headers: auth(dir.token) })).statusCode).toBe(403);
    expect((await t.app.inject({ method: 'PATCH', url: `/api/v1/admin/team/${ceo.userId}`, headers: auth(ceo.token), payload: { role: 'support' } })).statusCode).toBe(409);
    // CEO promotes the Director to CEO, then the old CEO can be changed.
    expect((await t.app.inject({ method: 'PATCH', url: `/api/v1/admin/team/${dir.userId}`, headers: auth(ceo.token), payload: { role: 'ceo' } })).statusCode).toBe(200);
    // Removing an admin ends their sessions.
    const rm = await t.app.inject({ method: 'DELETE', url: `/api/v1/admin/team/${target.userId}`, headers: auth(ceo.token) });
    expect(rm.statusCode).toBe(200);
    expect(one(t.db, 'SELECT role FROM users WHERE id = ?', target.userId)!.role).toBe('user');
    expect(one(t.db, 'SELECT COUNT(*) AS n FROM refresh_tokens WHERE user_id = ? AND revoked = 0', target.userId)!.n).toBe(0);
  });

  it('shows login history with the device, and logs an admin out everywhere', async () => {
    const { t, ceo } = await team();
    await t.app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { 'user-agent': 'Mozilla/5.0 (Android 14) TestPhone' }, payload: { phone: '0700000001', password: 'secret-pass-1' } });
    await t.app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { phone: '0700000001', password: 'nope-nope-1' } });
    const list = (await t.app.inject({ url: '/api/v1/admin/team', headers: auth(ceo.token) })).json().admins;
    expect(list[0]).toMatchObject({ phone: '0700000001', role: 'ceo' });
    expect(list[0].lastLogin.device).toMatch(/TestPhone/);
    expect(list[0].sessions).toBeGreaterThan(0);
    const logins = (await t.app.inject({ url: `/api/v1/admin/team/${ceo.userId}/logins`, headers: auth(ceo.token) })).json().logins;
    expect(logins.map((l: { what: string }) => l.what)).toEqual(expect.arrayContaining(['Logged in', 'Wrong password']));
    await t.app.inject({ method: 'POST', url: `/api/v1/admin/team/${ceo.userId}/logout-everywhere`, headers: auth(ceo.token) });
    expect(one(t.db, 'SELECT COUNT(*) AS n FROM refresh_tokens WHERE user_id = ? AND revoked = 0', ceo.userId)!.n).toBe(0);
  });
});
