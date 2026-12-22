// The admin's master switch for the betting part of the site.
import { describe, expect, it } from 'vitest';
import { openDb, run } from '../src/db.ts';
import { getSettings } from '../src/services/settings.ts';
import { firstActiveOutcome, fund, makeApp, registerUser } from './helpers.ts';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

describe('sportsbook switch', () => {
  it('is off on a new site', () => {
    expect(getSettings(openDb(':memory:')).sportsbookEnabled).toBe(false);
  });

  it('admins turn the betting part off and on; bets are refused while it is off', async () => {
    const t = await makeApp();
    const a = await registerUser(t, '0700000019');
    run(t.db, "UPDATE users SET role = 'admin' WHERE id = ?", a.userId);
    const p = await registerUser(t, '0711000019');
    fund(t.db, p.userId, 1000);
    const o = firstActiveOutcome(t.db);
    const bet = (key: string) => t.app.inject({ method: 'POST', url: '/api/v1/bets', headers: auth(p.token),
      payload: { selections: [{ outcomeId: o.id, odds: o.odds }], stake: 50, idempotencyKey: key } });

    const off = await t.app.inject({ method: 'PUT', url: '/api/v1/admin/settings', headers: auth(a.token), payload: { sportsbookEnabled: false } });
    expect(off.statusCode).toBe(200);
    const cfg = (await t.app.inject('/api/v1/config')).json();
    expect(cfg.features.sportsbook).toBe(false);
    expect(cfg.features.betting).toBe(false);
    expect((await bet('switch-off-01')).json().error.code).toBe('SPORTSBOOK_OFF');

    // Players can't flip it.
    const denied = await t.app.inject({ method: 'PUT', url: '/api/v1/admin/settings', headers: auth(p.token), payload: { sportsbookEnabled: true } });
    expect(denied.statusCode).toBeGreaterThanOrEqual(401);

    await t.app.inject({ method: 'PUT', url: '/api/v1/admin/settings', headers: auth(a.token), payload: { sportsbookEnabled: true } });
    expect((await t.app.inject('/api/v1/config')).json().features.sportsbook).toBe(true);
    expect((await bet('switch-on-001')).statusCode).toBeLessThan(300);
  });
});
