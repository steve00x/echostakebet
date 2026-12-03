import { describe, expect, it } from 'vitest';
import { updateSettings } from '../src/services/settings.ts';
import { COUNTRY_LIST, countryOfPhone, flagOf, normalizePhone, phoneForCountry } from '../../../packages/shared/phone.ts';
import { firstActiveOutcome, fund, lastCode, makeApp, registerUser } from './helpers.ts';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

describe('phone numbers from any country', () => {
  it('reads Kenyan numbers in any form, others only with their country code', () => {
    expect(normalizePhone('0712 345 678')).toBe('254712345678');
    expect(normalizePhone('+44 7700 900123')).toBe('447700900123');
    expect(normalizePhone('0044 7700 900123')).toBe('447700900123');
    expect(normalizePhone('+1 (415) 555-2671')).toBe('14155552671');
    expect(normalizePhone('07700900123')).toBeNull(); // a UK number without its code is ambiguous
    expect(normalizePhone('+25407')).toBeNull();
    expect(countryOfPhone('256772123456').name).toBe('Uganda');
    expect(countryOfPhone('447700900123').code).toBe('GB');
  });

  it('builds the full number from the country picked and the number typed the local way', () => {
    expect(COUNTRY_LIST[0]!.code).toBe('KE');
    expect(flagOf('GB')).toBe('🇬🇧');
    expect(phoneForCountry('KE', '0712 345 678')).toBe('254712345678');
    expect(phoneForCountry('GB', '07700 900123')).toBe('447700900123');
    expect(phoneForCountry('UG', '0772 123456')).toBe('256772123456');
    expect(phoneForCountry('NG', '0803 123 4567')).toBe('2348031234567');
    expect(phoneForCountry('US', '(415) 555-2671')).toBe('14155552671');
    expect(phoneForCountry('GB', '+256 772 123456')).toBe('256772123456'); // its own code wins
    expect(phoneForCountry('GB', '12')).toBeNull();
  });
});

describe('players outside Kenya', () => {
  it('sign up with their own number and the SMS goes to it; they see what is and is not available', async () => {
    const t = await makeApp();
    const r = await t.app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: { phone: '+44 7700 900123', password: 'secret-pass-1', acceptTerms: true, confirmAge: true } });
    expect(r.statusCode).toBe(200);
    expect(t.sent.at(-1)!.phone).toBe('447700900123');
    const v = await t.app.inject({ method: 'POST', url: '/api/v1/auth/verify', payload: { phone: '+447700900123', code: lastCode(t.sent) } });
    expect(v.statusCode).toBe(200);
    expect(v.json().user).toMatchObject({ phone: '+447700900123', country: { code: 'GB', name: 'United Kingdom' }, canBet: false });
    // Logging in with the same number in another format works.
    const login = await t.app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { phone: '0044 7700 900 123', password: 'secret-pass-1' } });
    expect(login.statusCode).toBe(200);
  });

  it('cannot bet, play money games, deposit, withdraw or claim payments; can chat; Kenyans are unchanged', async () => {
    const t = await makeApp();
    const uk = await registerUser(t, '+447700900123');
    const ke = await registerUser(t, '0712345678');
    fund(t.db, uk.userId, 1000); // e.g. an admin adjustment: still can't be staked
    fund(t.db, ke.userId, 1000);
    const o = firstActiveOutcome(t.db);
    const post = (token: string, url: string, payload: object) => t.app.inject({ method: 'POST', url: `/api/v1${url}`, headers: auth(token), payload });
    const bet = { selections: [{ outcomeId: o.id, odds: o.odds }], stake: 50, acceptOddsChanges: true, idempotencyKey: 'worldwide-key-1' };

    const refused = [
      await post(uk.token, '/bets', bet),
      await post(uk.token, '/casino/dice', { stake: 20, target: 50, over: false }),
      await post(uk.token, '/casino/wheel', { stake: 20, risk: 'low' }),
      await post(uk.token, '/wallet/deposits', { amount: 100 }),
      await post(uk.token, '/wallet/withdrawals', { amount: 100 }),
      await post(uk.token, '/wallet/deposits/claim', { code: 'QAB1234567' }),
    ];
    for (const r of refused) {
      expect(r.statusCode, r.body).toBe(403);
      expect(r.json().error.code).toBe('NOT_IN_YOUR_COUNTRY');
    }
    // Kenya as before.
    expect((await post(ke.token, '/bets', { ...bet, idempotencyKey: 'worldwide-key-2' })).statusCode).toBe(201);

    // Chat works across countries.
    await t.app.inject({ method: 'PUT', url: '/api/v1/me/username', headers: auth(uk.token), payload: { username: 'LondonFan' } });
    await post(uk.token, '/chat/accept', {});
    await t.app.inject({ method: 'PUT', url: '/api/v1/me/username', headers: auth(ke.token), payload: { username: 'NairobiFan' } });
    await post(ke.token, '/chat/accept', {});
    const found = (await t.app.inject({ url: '/api/v1/chat/players?q=%2B447700900123', headers: auth(ke.token) })).json().players;
    expect(found).toEqual([expect.objectContaining({ username: 'LondonFan' })]);
    const { id } = (await post(ke.token, '/chat/dm', { username: 'LondonFan' })).json();
    expect((await post(uk.token, `/chat/${id}/messages`, { body: 'Hello from London!' })).statusCode).toBe(200);
  });

  it('international sign-ups can be switched off; Kenyan sign-ups are unaffected', async () => {
    const t = await makeApp();
    updateSettings(t.db, { internationalSignups: false });
    const reg = (phone: string) => t.app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: { phone, password: 'secret-pass-1', acceptTerms: true, confirmAge: true } });
    expect((await reg('+256772123456')).statusCode).toBe(403);
    expect((await reg('0712345678')).statusCode).toBe(200);
  });

  it('behind Cloudflare, staking from outside Kenya is refused even on a Kenyan account; everything else works', async () => {
    const t = await makeApp();
    const ke = await registerUser(t, '0712345678');
    fund(t.db, ke.userId, 1000);
    const o = firstActiveOutcome(t.db);
    const bet = (country?: string) => t.app.inject({
      method: 'POST', url: '/api/v1/bets',
      headers: { ...auth(ke.token), ...(country ? { 'cf-ipcountry': country } : {}) },
      payload: { selections: [{ outcomeId: o.id, odds: o.odds }], stake: 50, acceptOddsChanges: true, idempotencyKey: `cf-key-${country ?? 'none'}` },
    });
    const abroad = await bet('GB');
    expect(abroad.statusCode).toBe(403);
    expect(abroad.json().error.code).toBe('NOT_IN_YOUR_COUNTRY');
    expect((await bet('KE')).statusCode).toBe(201);
    expect((await bet()).statusCode).toBe(201); // no header (ngrok, local): the phone decides
    // Reading, chatting and the free features still work from abroad.
    expect((await t.app.inject({ url: '/api/v1/me', headers: { ...auth(ke.token), 'cf-ipcountry': 'GB' } })).statusCode).toBe(200);
    expect((await t.app.inject({ url: '/api/v1/matches?tab=upcoming', headers: { 'cf-ipcountry': 'GB' } })).statusCode).toBe(200);
  });
});
