// A live server (NODE_ENV=production) with no Daraja keys: the M-Pesa simulator must never make money.
// Players pay with the site's existing method (send money to the business number, credited from the
// M-PESA SMS) and can then buy Bet Bot tokens.
import { afterEach, describe, expect, it } from 'vitest';
import { config } from '../src/config.ts';
import { updateSettings } from '../src/services/settings.ts';
import { makeApp, registerUser } from './helpers.ts';

const live = config as { isProd: boolean; smsWebhookSecret: string; allowSimulatedPayments: boolean };
const was = { isProd: config.isProd, sms: config.smsWebhookSecret };
afterEach(() => { live.isProd = was.isProd; live.smsWebhookSecret = was.sms; live.allowSimulatedPayments = false; });

function mpesaWhen(ms: number) {
  const d = new Date(ms + 3 * 3600_000);
  const h = d.getUTCHours();
  return `${d.getUTCDate()}/${d.getUTCMonth() + 1}/${String(d.getUTCFullYear()).slice(2)} at ${h % 12 || 12}:${String(d.getUTCMinutes()).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

describe('payments on a live server without Daraja keys', () => {
  it('turns the simulator off, shows the send-money details, credits from the SMS, and tokens can be bought', async () => {
    const t = await makeApp();
    const u = await registerUser(t, '0712345678');
    const api = (method: string, url: string, payload?: unknown) =>
      t.app.inject({ method: method as 'GET', url: `/api/v1${url}`, headers: { authorization: `Bearer ${u.token}` }, payload: payload as object });
    // Settings as on a new site: Daraja switched on (the default), SMS deposits to the business Till.
    updateSettings(t.db, { darajaEnabled: true, smsDepositsEnabled: true, manualPayType: 'till', manualPayNumber: '5123456', manualPayName: 'ECHOSTAKE' });
    live.smsWebhookSecret = 'test-sms-secret-0123456789';
    live.isProd = true;

    const cfg = (await api('GET', '/config')).json();
    expect(cfg.payments).toMatchObject({ daraja: false, simulatorLocked: true, sendTo: { type: 'till', number: '5123456', name: 'ECHOSTAKE' } });
    expect(cfg.testMode.payments).toBe(false);
    // No STK prompt, so nothing for the simulator to approve; the simulator route is gone.
    expect((await api('POST', '/wallet/deposits', { amount: 500 })).json().error.code).toBe('DARAJA_OFF');
    expect((await api('POST', '/payments/simulator/stk/anything', { approve: true })).statusCode).toBe(404);

    // The player sends KES 150 to the Till; the business phone forwards the M-PESA SMS.
    const sms = `QGH7AB12CD Confirmed. Ksh150.00 received from 254712345678 JOHN DOE on ${mpesaWhen(Date.now() - 60_000)}. New M-PESA balance is Ksh5,000.00.`;
    const r = await t.app.inject({ method: 'POST', url: '/api/v1/payments/sms/test-sms-secret-0123456789', payload: { from: 'MPESA', text: sms } });
    expect(r.statusCode).toBe(200);
    const bought = (await api('POST', '/bot/tokens/buy', { pack: 1 })).json();
    expect(bought).toMatchObject({ balance: 500, wallet: 0 });
  });

  it('keeps the simulator on a development machine, or a demo server that asks for it', async () => {
    const t = await makeApp();
    const u = await registerUser(t, '0712345679');
    const cfg = async () => (await t.app.inject({ method: 'GET', url: '/api/v1/config' })).json();
    expect((await cfg()).payments).toMatchObject({ daraja: true, simulatorLocked: false });
    live.isProd = true;
    live.allowSimulatedPayments = true;
    expect((await cfg()).payments).toMatchObject({ daraja: true, simulatorLocked: false });
    const dep = await t.app.inject({ method: 'POST', url: '/api/v1/wallet/deposits', headers: { authorization: `Bearer ${u.token}` }, payload: { amount: 100 } });
    expect(dep.statusCode).toBeLessThan(300);
  });
});
