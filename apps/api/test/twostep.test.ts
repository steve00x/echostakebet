import { afterEach, describe, expect, it } from 'vitest';
import { run } from '../src/db.ts';
import { config } from '../src/config.ts';
import { base32Decode, base32Encode, stepAt, totpCode, verifyTotp } from '../src/lib/totp.ts';
import { makeApp, registerUser } from './helpers.ts';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

afterEach(() => {
  config.admin2faRequired = false;
});

describe('TOTP codes', () => {
  it('matches the RFC 6238 test vector and round-trips base32', () => {
    // RFC 6238 SHA-1 secret "12345678901234567890" at T=59s -> 94287082 (last 6 digits 287082).
    const secret = base32Encode(Buffer.from('12345678901234567890'));
    expect(totpCode(secret, stepAt(59_000))).toBe('287082');
    expect(base32Decode(secret).toString()).toBe('12345678901234567890');
    expect(verifyTotp(secret, '287082', 59_000)).toBe(1);
    expect(verifyTotp(secret, '287082', 59_000, 1)).toBeNull(); // no replay
  });
});

describe('two-step login', () => {
  it('sets up, asks for a code at login, refuses wrong or reused codes, and can be turned off', async () => {
    const t = await makeApp();
    const u = await registerUser(t);
    const setup = (await t.app.inject({ method: 'POST', url: '/api/v1/me/2fa/setup', headers: auth(u.token) })).json();
    expect(setup.uri).toMatch(/^otpauth:\/\/totp\/EchoStake/);
    const now = Date.now();
    const bad = await t.app.inject({ method: 'POST', url: '/api/v1/me/2fa/enable', headers: auth(u.token), payload: { code: '000000' } });
    expect(bad.statusCode).toBe(400);
    const on = await t.app.inject({ method: 'POST', url: '/api/v1/me/2fa/enable', headers: auth(u.token), payload: { code: totpCode(setup.secret, stepAt(now)) } });
    expect(on.json().enabled).toBe(true);

    const login = (await t.app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { phone: '0712345678', password: 'secret-pass-1' } })).json();
    expect(login.mfaRequired).toBe(true);
    expect(login.accessToken).toBeUndefined();
    const mfa = (code: string) => t.app.inject({ method: 'POST', url: '/api/v1/auth/mfa', payload: { mfaToken: login.mfaToken, code } });
    expect((await mfa('123456')).json().error.message).toMatch(/Wrong code. 4 attempts left/);
    // The code used to enable is spent; the next step's code works.
    const next = totpCode(setup.secret, stepAt(now) + 1);
    const ok = await mfa(next);
    expect(ok.statusCode).toBe(200);
    expect(ok.json().accessToken).toBeTruthy();
    expect((await mfa(next)).statusCode).toBe(401); // challenge used

    const off = await t.app.inject({ method: 'POST', url: '/api/v1/me/2fa/disable', headers: auth(u.token), payload: { password: 'secret-pass-1', code: totpCode(setup.secret, stepAt(now) - 1) } });
    expect(off.statusCode).toBe(400); // older than the last used step
  });

  it('blocks the admin area until the admin turns on two-step login', async () => {
    const t = await makeApp();
    config.admin2faRequired = true;
    const a = await registerUser(t, '0700000001');
    run(t.db, "UPDATE users SET role = 'admin' WHERE id = ?", a.userId);
    const r = await t.app.inject({ url: '/api/v1/admin/overview', headers: auth(a.token) });
    expect(r.statusCode).toBe(403);
    expect(r.json().error.code).toBe('ADMIN_2FA_REQUIRED');
    const setup = (await t.app.inject({ method: 'POST', url: '/api/v1/me/2fa/setup', headers: auth(a.token) })).json();
    await t.app.inject({ method: 'POST', url: '/api/v1/me/2fa/enable', headers: auth(a.token), payload: { code: totpCode(setup.secret, stepAt(Date.now())) } });
    expect((await t.app.inject({ url: '/api/v1/admin/overview', headers: auth(a.token) })).statusCode).toBe(200);
  });
});
