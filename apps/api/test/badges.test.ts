import { describe, expect, it } from 'vitest';
import { one, run } from '../src/db.ts';
import { balance } from '../src/services/wallet.ts';
import { updateSettings } from '../src/services/settings.ts';
import { fund, makeApp, registerUser } from './helpers.ts';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

async function setup() {
  const t = await makeApp();
  const req = (token: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) =>
    t.app.inject({ method, url: `/api/v1${url}`, headers: auth(token), ...(payload ? { payload } : {}) });
  const ceo = await registerUser(t, '0700000011');
  run(t.db, "UPDATE users SET role = 'admin', admin_role = 'ceo' WHERE id = ?", ceo.userId);
  const finance = await registerUser(t, '0700000012');
  run(t.db, "UPDATE users SET role = 'admin', admin_role = 'finance' WHERE id = ?", finance.userId);
  const player = await registerUser(t, '0712000013');
  const badges = async (ids: number[]) => (await req(player.token, 'GET', `/badges?ids=${ids.join(',')}`)).json().badges;
  return { t, req, ceo, finance, player, badges };
}

describe('VIP membership and badges', () => {
  it('players buy a month of VIP from the wallet (needs the money), and buying again extends it', async () => {
    const { t, req, player, badges } = await setup();
    updateSettings(t.db, { vipPriceKes: 150 });
    expect((await req(player.token, 'GET', '/vip')).json()).toMatchObject({ enabled: true, price: 15_000, days: 30, until: null });
    const poor = await req(player.token, 'POST', '/vip/subscribe');
    expect(poor.statusCode).toBe(400);
    expect(poor.json().error.message).toMatch(/Deposit with M-Pesa/);

    fund(t.db, player.userId, 1000);
    const r1 = (await req(player.token, 'POST', '/vip/subscribe')).json();
    expect(balance(t.db, player.userId)).toBe(100_000 - 15_000);
    expect(r1.until).toBeGreaterThan(Date.now() + 29 * 24 * 3600_000);
    expect(await badges([player.userId])).toEqual({ [player.userId]: { vip: true, verified: false } });
    expect(one(t.db, "SELECT kind, amount FROM ledger WHERE user_id = ? ORDER BY id DESC LIMIT 1", player.userId)).toMatchObject({ kind: 'vip_subscription', amount: -15_000 });

    const r2 = (await req(player.token, 'POST', '/vip/subscribe')).json();
    expect(r2.until - r1.until).toBe(30 * 24 * 3600_000);
    // Expired: no crown.
    run(t.db, 'UPDATE users SET vip_until = ? WHERE id = ?', Date.now() - 1000, player.userId);
    expect(await badges([player.userId])).toEqual({});
    // Switched off by the CEO's settings: can't buy.
    updateSettings(t.db, { vipEnabled: false });
    expect((await req(player.token, 'POST', '/vip/subscribe')).statusCode).toBe(403);
  });

  it('staff have the blue tick; only the CEO gives or removes badges', async () => {
    const { req, ceo, finance, player, badges } = await setup();
    expect(await badges([ceo.userId, finance.userId, player.userId])).toEqual({
      [ceo.userId]: { vip: false, verified: true },
      [finance.userId]: { vip: false, verified: true },
    });
    // A Director/finance admin can't hand out badges; a player can't either.
    expect((await req(finance.token, 'PUT', `/admin/badges/${player.userId}`, { verified: true })).statusCode).toBe(403);
    expect((await req(player.token, 'PUT', `/admin/badges/${player.userId}`, { vipDays: 30 })).statusCode).toBe(403);
    // The CEO gives VIP for free and the blue tick.
    const r = (await req(ceo.token, 'PUT', `/admin/badges/${player.userId}`, { vipDays: 30, verified: true })).json();
    expect(r.badges).toEqual({ vip: true, verified: true });
    const holders = (await req(ceo.token, 'GET', '/admin/badges')).json().holders;
    expect(holders.find((h: { id: number }) => h.id === player.userId)).toMatchObject({ verified: true, staff: false });
    // ...and takes them away. Staff keep their tick.
    expect((await req(ceo.token, 'PUT', `/admin/badges/${player.userId}`, { vipDays: 0, verified: false })).json().badges).toEqual({ vip: false, verified: false });
    expect((await req(ceo.token, 'PUT', `/admin/badges/${finance.userId}`, { verified: false })).statusCode).toBe(409);
  });

  it('VIP unlocks the VIP cue and cloth; when VIP ends they go back to the defaults', async () => {
    const { t, req, ceo, player } = await setup();
    const equip = (item: string) => req(player.token, 'POST', `/pool/items/${item}/equip`);
    const prof = async () => (await req(player.token, 'GET', '/pool/me')).json().profile;
    expect((await equip('cue-vip-crown')).statusCode).toBe(403);
    expect((await prof()).owned).not.toContain('cue-vip-crown');
    expect((await req(player.token, 'POST', '/pool/items/cue-vip-crown/buy')).json().error.message).toBe('For VIP members only');

    await req(ceo.token, 'PUT', `/admin/badges/${player.userId}`, { vipDays: 30 });
    expect((await equip('cue-vip-crown')).statusCode).toBe(200);
    expect((await equip('cloth-vip-royal')).statusCode).toBe(200);
    expect((await prof()).equipped).toMatchObject({ cue: 'cue-vip-crown', cloth: 'cloth-vip-royal' });

    run(t.db, 'UPDATE users SET vip_until = ? WHERE id = ?', Date.now() - 1000, player.userId);
    const p = await prof();
    expect(p.vip).toBe(false);
    expect(p.equipped).toMatchObject({ cue: 'cue-maple', cloth: 'cloth-emerald' });
  });

  it('chat wallpapers: anyone picks the free ones; gold ones need VIP and fall back when it ends', async () => {
    const { t: app, req, ceo, player } = await setup();
    await app.app.inject({ method: 'PUT', url: '/api/v1/me/username', headers: auth(player.token), payload: { username: 'Wanjiku' } });
    await req(player.token, 'POST', '/chat/accept');
    const set = (key: string) => req(player.token, 'PUT', '/chat/wallpaper', { key });
    expect((await set('midnight')).json().wallpaper).toBe('midnight');
    expect((await set('gold-royale')).statusCode).toBe(403);
    expect((await set('nope')).statusCode).toBe(400);
    await req(ceo.token, 'PUT', `/admin/badges/${player.userId}`, { vipDays: 30 });
    expect((await set('gold-royale')).json()).toMatchObject({ wallpaper: 'gold-royale', vip: true });
    run(app.db, 'UPDATE users SET vip_until = ? WHERE id = ?', Date.now() - 1000, player.userId);
    expect((await req(player.token, 'GET', '/chat/status')).json()).toMatchObject({ wallpaper: 'echostake', vip: false });
  });
});
