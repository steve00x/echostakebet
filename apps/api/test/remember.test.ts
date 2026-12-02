import { describe, expect, it } from 'vitest';
import { one } from '../src/db.ts';
import { makeApp, registerUser } from './helpers.ts';

const login = (t: Awaited<ReturnType<typeof makeApp>>, remember?: boolean) =>
  t.app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { phone: '0712345678', password: 'secret-pass-1', ...(remember == null ? {} : { remember }) } });
const refresh = (t: Awaited<ReturnType<typeof makeApp>>, token: string) =>
  t.app.inject({ method: 'POST', url: '/api/v1/auth/refresh', headers: { 'x-echostake': '1' }, cookies: { es_rt: token } });

describe('remember me', () => {
  it('keeps a remembered login for months and pushes the expiry back on every visit', async () => {
    const t = await makeApp();
    await registerUser(t);
    const r = await login(t); // remembered by default
    const c = r.cookies.find((x) => x.name === 'es_rt')!;
    expect(c.maxAge).toBeGreaterThan(150 * 86400);
    const first = one(t.db, 'SELECT expires_at, remember FROM refresh_tokens ORDER BY id DESC LIMIT 1')!;
    expect(first.remember).toBe(1);
    await new Promise((res) => setTimeout(res, 5));
    const again = await refresh(t, c.value);
    expect(again.statusCode).toBe(200);
    expect(again.cookies.find((x) => x.name === 'es_rt')!.maxAge).toBeGreaterThan(150 * 86400);
    const second = one(t.db, 'SELECT expires_at, remember FROM refresh_tokens ORDER BY id DESC LIMIT 1')!;
    expect(second.remember).toBe(1);
    expect(second.expires_at).toBeGreaterThan(first.expires_at);
  });

  it('without "keep me logged in" the cookie ends with the browser and the login within 12 hours', async () => {
    const t = await makeApp();
    await registerUser(t);
    const r = await login(t, false);
    const c = r.cookies.find((x) => x.name === 'es_rt')!;
    expect(c.maxAge).toBeUndefined(); // session cookie
    const row = one(t.db, 'SELECT expires_at, created_at, remember FROM refresh_tokens ORDER BY id DESC LIMIT 1')!;
    expect(row.remember).toBe(0);
    expect(row.expires_at - row.created_at).toBe(12 * 3600 * 1000);
    const again = await refresh(t, c.value);
    expect(again.cookies.find((x) => x.name === 'es_rt')!.maxAge).toBeUndefined();
  });

  it('two tabs refreshing together stay logged in; logging out ends the session', async () => {
    const t = await makeApp();
    await registerUser(t);
    const c = (await login(t)).cookies.find((x) => x.name === 'es_rt')!.value;
    const [a, b] = await Promise.all([refresh(t, c), refresh(t, c)]);
    expect(a.statusCode).toBe(200);
    expect(b.statusCode).toBe(200);
    const tokenA = a.cookies.find((x) => x.name === 'es_rt')!.value;
    const out = await t.app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: { 'x-echostake': '1' }, cookies: { es_rt: tokenA } });
    expect(out.statusCode).toBe(200);
    expect((await refresh(t, tokenA)).statusCode).toBe(401); // logged out: no grace
  });
});
