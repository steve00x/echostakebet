import { describe, expect, it } from 'vitest';
import { one, run } from '../src/db.ts';
import { config } from '../src/config.ts';
import { balance } from '../src/services/wallet.ts';
import { DarajaClient, type HttpPost } from '../src/lib/daraja.ts';
import { makeApp, registerUser } from './helpers.ts';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const confirm = (t: Awaited<ReturnType<typeof makeApp>>, body: object, secret = config.mpesaCallbackSecret) =>
  t.app.inject({ method: 'POST', url: `/api/v1/payments/paybill/confirm/${secret}`, payload: body });

describe('Paybill (C2B) deposits', () => {
  it('credits the player whose phone number is the account number, once per M-Pesa transaction', async () => {
    const t = await makeApp();
    const u = await registerUser(t, '0712345678');
    const body = { TransactionType: 'Pay Bill', TransID: 'SKL7ABC123', TransAmount: '250.00', BusinessShortCode: '600000', BillRefNumber: '0712 345 678', MSISDN: '2547 ***** 126', FirstName: 'JOHN' };
    const r = await confirm(t, body);
    expect(r.json()).toEqual({ ResultCode: 0, ResultDesc: 'Accepted' });
    expect(balance(t.db, u.userId)).toBe(25_000);
    await confirm(t, body); // Safaricom retries: no double credit
    expect(balance(t.db, u.userId)).toBe(25_000);
    const p = one(t.db, "SELECT * FROM payments WHERE provider_ref = 'C2B:SKL7ABC123'")!;
    expect(p).toMatchObject({ status: 'completed', receipt: 'SKL7ABC123', amount: 25_000 });
    // Counts as a deposit: the welcome free bet is awarded.
    expect(one(t.db, 'SELECT COUNT(*) AS n FROM free_bets WHERE user_id = ?', u.userId)!.n).toBe(1);
    // Wrong secret is refused.
    expect((await confirm(t, { ...body, TransID: 'SKL7ABC999' }, 'nope')).statusCode).toBe(404);
  });

  it('keeps payments with an unknown account for an admin to assign', async () => {
    const t = await makeApp();
    const a = await registerUser(t, '0700000001');
    run(t.db, "UPDATE users SET role = 'admin' WHERE id = ?", a.userId);
    const u = await registerUser(t, '0722000111');
    await confirm(t, { TransID: 'SKL7XYZ001', TransAmount: 100, BillRefNumber: 'JOHN', MSISDN: '2547****111' });
    const h = auth(a.token);
    const list = (await t.app.inject({ url: '/api/v1/admin/paybill/unmatched', headers: h })).json().payments;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ transId: 'SKL7XYZ001', amount: 10_000, billRef: 'JOHN' });
    const ok = await t.app.inject({ method: 'POST', url: `/api/v1/admin/paybill/unmatched/${list[0].id}/assign`, headers: h, payload: { phone: '0722000111' } });
    expect(ok.statusCode).toBe(200);
    expect(balance(t.db, u.userId)).toBe(10_000);
    expect((await t.app.inject({ method: 'POST', url: `/api/v1/admin/paybill/unmatched/${list[0].id}/assign`, headers: h, payload: { phone: '0722000111' } })).statusCode).toBe(409);
    expect((await t.app.inject({ url: '/api/v1/admin/paybill/unmatched', headers: h })).json().payments).toHaveLength(0);
  });

  it('validation accepts known accounts only; admins can test a payment in simulated mode', async () => {
    const t = await makeApp();
    const a = await registerUser(t, '0700000001');
    run(t.db, "UPDATE users SET role = 'admin' WHERE id = ?", a.userId);
    const v = (body: object) => t.app.inject({ method: 'POST', url: `/api/v1/payments/paybill/validate/${config.mpesaCallbackSecret}`, payload: body });
    expect((await v({ TransAmount: 50, BillRefNumber: '0700000001' })).json().ResultCode).toBe(0);
    expect((await v({ TransAmount: 50, BillRefNumber: 'ABC' })).json().ResultCode).toBe('C2B00012');
    const sim = await t.app.inject({ method: 'POST', url: '/api/v1/admin/integrations/paybill/simulate', headers: auth(a.token), payload: { account: '0700000001', amount: 300 } });
    expect(sim.json().message).toMatch(/Credited/);
    expect(balance(t.db, a.userId)).toBe(30_000);
  });

  it('registers C2B URLs without the word "mpesa" (Safaricom rejects it)', async () => {
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    const http: HttpPost = async (url, init) => {
      if (url.includes('/oauth/')) return { status: 200, json: async () => ({ access_token: 't', expires_in: '3599' }) };
      calls.push({ url, body: JSON.parse(init.body!) });
      return { status: 200, json: async () => ({ ResponseCode: '0', ResponseDescription: 'Success' }) };
    };
    const c = new DarajaClient({ env: 'sandbox', consumerKey: 'k', consumerSecret: 's', c2bShortcode: '600999', publicBaseUrl: 'https://echostake.example', callbackSecret: 'sec' }, http);
    await c.registerC2BUrls();
    expect(calls[0]!.url).toContain('/mpesa/c2b/v1/registerurl');
    expect(calls[0]!.body).toMatchObject({ ShortCode: '600999', ResponseType: 'Completed', ConfirmationURL: 'https://echostake.example/api/v1/payments/paybill/confirm/sec' });
    expect(String(calls[0]!.body.ConfirmationURL)).not.toMatch(/mpesa/i);
  });
});

describe('Paybill URL registration at startup', () => {
  it('registers once per shortcode and address, retries after a failure, and skips without https', async () => {
    const { ensurePaybillRegistered, paybillRegistration } = await import('../src/services/paybill.ts');
    const t = await makeApp();
    let calls = 0;
    let fail = false;
    const client = (shortcode: string) => ({
      cfg: { c2bShortcode: shortcode },
      c2bUrl: () => 'https://echostake.example/api/v1/payments/paybill/confirm/s',
      registerC2BUrls: async () => {
        calls++;
        if (fail) throw new Error('Invalid ShortCode');
        return { ResponseDescription: 'Success' };
      },
    });
    const opts = { publicBaseUrl: 'https://echostake.example', enabled: true };
    expect(await ensurePaybillRegistered(t.db, client('111222'), { ...opts, publicBaseUrl: 'http://localhost:4000' })).toBeNull();
    expect(await ensurePaybillRegistered(t.db, client(''), opts)).toBeNull();
    expect(await ensurePaybillRegistered(t.db, client('111222'), { ...opts, enabled: false })).toBeNull();
    expect(calls).toBe(0);

    expect((await ensurePaybillRegistered(t.db, client('111222'), opts))!.ok).toBe(true);
    await ensurePaybillRegistered(t.db, client('111222'), opts); // restart: already done
    expect(calls).toBe(1);

    fail = true;
    expect((await ensurePaybillRegistered(t.db, client('333444'), opts))!.ok).toBe(false); // new paybill
    expect(paybillRegistration(t.db)).toMatchObject({ ok: false, message: 'Invalid ShortCode', shortcode: '333444' });
    fail = false;
    expect((await ensurePaybillRegistered(t.db, client('333444'), opts))!.ok).toBe(true); // retried next start
    expect(calls).toBe(3);
  });
});
