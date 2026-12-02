import { describe, expect, it } from 'vitest';
import { one, openDb, run } from '../src/db.ts';
import { DarajaClient, darajaTimestamp, type HttpPost } from '../src/lib/daraja.ts';
import { AfricasTalkingSms } from '../src/lib/sms.ts';
import { DarajaMpesa, handleStkCallback, initiateDeposit, initiateWithdrawal, reconcilePending } from '../src/services/payments.ts';
import { balance, post } from '../src/services/wallet.ts';

const CFG = {
  env: 'sandbox' as const, consumerKey: 'ck', consumerSecret: 'cs', shortcode: '174379', passkey: 'pk',
  transactionType: 'CustomerPayBillOnline' as const, partyB: '', b2cShortcode: '600000', initiatorName: 'apiuser',
  securityCredential: 'enc', publicBaseUrl: 'https://echostake.example', callbackSecret: 'cb-secret-0123456789abcdef',
};

/** Fake Daraja that records requests and answers like the sandbox. */
function fakeDaraja(opts: { query?: { ResultCode?: string; ResultDesc?: string; errorCode?: string } } = {}) {
  const calls: { url: string; body: Record<string, unknown> | null; auth: string }[] = [];
  let n = 0;
  const http: HttpPost = async (url, init) => {
    calls.push({ url, body: init.body ? JSON.parse(init.body) : null, auth: init.headers.authorization ?? '' });
    if (url.includes('/oauth/')) return { status: 200, json: async () => ({ access_token: 'tok', expires_in: '3599' }) };
    if (url.includes('/stkpush/v1/processrequest')) return { status: 200, json: async () => ({ MerchantRequestID: 'MR1', CheckoutRequestID: `ws_CO_${++n}`, ResponseCode: '0', ResponseDescription: 'Success', CustomerMessage: 'ok' }) };
    if (url.includes('/stkpushquery/')) {
      const q = opts.query ?? {};
      return q.errorCode ? { status: 500, json: async () => ({ errorCode: q.errorCode, errorMessage: 'The transaction is being processed' }) } : { status: 200, json: async () => q };
    }
    if (url.includes('/b2c/v3/paymentrequest')) return { status: 200, json: async () => ({ ConversationID: 'AG_1', OriginatorConversationID: (JSON.parse(init.body!) as { OriginatorConversationID: string }).OriginatorConversationID, ResponseCode: '0', ResponseDescription: 'Accept' }) };
    return { status: 404, json: async () => ({}) };
  };
  return { client: new DarajaClient(CFG, http), calls };
}

function setup() {
  const db = openDb(':memory:');
  const { id } = run(db, "INSERT INTO users (phone, password_hash, verified, created_at) VALUES ('254712345678', 'x', 1, ?)", Date.now() - 30 * 86_400_000);
  return { db, userId: id };
}

describe('Daraja client', () => {
  it('builds a correct STK push and caches the OAuth token', async () => {
    const { client, calls } = fakeDaraja();
    const r = await client.stkPush({ phone: '254712345678', amountKes: 250, accountRef: 'ECHO12345678901' });
    await client.stkPush({ phone: '254712345678', amountKes: 100, accountRef: 'ECHO1' });
    expect(r.checkoutRequestId).toBe('ws_CO_1');
    expect(calls.filter((c) => c.url.includes('/oauth/'))).toHaveLength(1);
    expect(calls[0]!.auth).toBe(`Basic ${Buffer.from('ck:cs').toString('base64')}`);
    const body = calls[1]!.body!;
    expect(calls[1]!.url).toBe('https://sandbox.safaricom.co.ke/mpesa/stkpush/v1/processrequest');
    expect(body).toMatchObject({ BusinessShortCode: '174379', TransactionType: 'CustomerPayBillOnline', Amount: 250, PartyA: '254712345678', PartyB: '174379', PhoneNumber: '254712345678', AccountReference: 'ECHO12345678' });
    expect(body.CallBackURL).toBe('https://echostake.example/api/v1/payments/mpesa/stk-callback/cb-secret-0123456789abcdef');
    expect(Buffer.from(String(body.Password), 'base64').toString()).toBe(`174379pk${body.Timestamp}`);
    expect(String(body.Timestamp)).toMatch(/^\d{14}$/);
  });

  it('formats timestamps in East Africa Time', () => {
    expect(darajaTimestamp(Date.UTC(2026, 0, 2, 21, 30, 5))).toBe('20260103003005');
  });

  it('sends B2C with our originator id and the result/timeout URLs', async () => {
    const { client, calls } = fakeDaraja();
    await client.b2c({ phone: '254712345678', amountKes: 500, originatorId: 'OC_abc' });
    const body = calls.at(-1)!.body!;
    expect(body).toMatchObject({ OriginatorConversationID: 'OC_abc', InitiatorName: 'apiuser', SecurityCredential: 'enc', CommandID: 'BusinessPayment', Amount: 500, PartyA: '600000', PartyB: '254712345678' });
    expect(body.ResultURL).toContain('/b2c-result/');
    expect(body.QueueTimeOutURL).toContain('/b2c-timeout/');
  });

  it('treats "being processed" as no result yet', async () => {
    const { client } = fakeDaraja({ query: { errorCode: '500.001.1001' } });
    expect(await client.stkQuery('ws_CO_1')).toBeNull();
  });

  it('treats result 4999 "still under processing" as no result yet', async () => {
    const { client } = fakeDaraja({ query: { ResultCode: '4999', ResultDesc: 'The transaction is still under processing' } });
    expect(await client.stkQuery('ws_CO_1')).toBeNull();
  });
});

describe('real M-Pesa deposits', () => {
  it('credits a deposit when the STK query reports success (callback lost)', async () => {
    const { db, userId } = setup();
    const { client } = fakeDaraja({ query: { ResultCode: '0', ResultDesc: 'The service request is processed successfully.' } });
    const mpesa = new DarajaMpesa(client);
    const p = await initiateDeposit(db, mpesa, userId, 300, '254712345678', null);
    expect(p.status).toBe('pending');
    await reconcilePending(db, mpesa, Date.now() + 10_000); // too early: callback still expected
    expect(one(db, 'SELECT status FROM payments WHERE id = ?', p.id)!.status).toBe('pending');
    await reconcilePending(db, mpesa, Date.now() + 70_000);
    expect(one(db, 'SELECT status FROM payments WHERE id = ?', p.id)!.status).toBe('completed');
    expect(balance(db, userId)).toBe(30_000);
  });

  it('fails a cancelled prompt but still credits a success that arrives later', async () => {
    const { db, userId } = setup();
    const { client } = fakeDaraja({ query: { errorCode: '500.001.1001' } });
    const mpesa = new DarajaMpesa(client);
    const p = await initiateDeposit(db, mpesa, userId, 200, '254712345678', null);
    // No answer for 10+ minutes: we give up...
    await reconcilePending(db, mpesa, Date.now() + 11 * 60_000);
    expect(one(db, 'SELECT status, failure_reason FROM payments WHERE id = ?', p.id)).toMatchObject({ status: 'failed', failure_reason: 'No response from M-Pesa' });
    // ...but the customer did pay: the late callback is honoured.
    handleStkCallback(db, { Body: { stkCallback: { MerchantRequestID: 'MR1', CheckoutRequestID: p.checkoutRequestId!, ResultCode: 0, ResultDesc: 'ok', CallbackMetadata: { Item: [{ Name: 'Amount', Value: 200 }, { Name: 'MpesaReceiptNumber', Value: 'SKL1234XYZ' }] } } } });
    expect(one(db, 'SELECT status, receipt FROM payments WHERE id = ?', p.id)).toMatchObject({ status: 'completed', receipt: 'SKL1234XYZ' });
    expect(balance(db, userId)).toBe(20_000);
    // A cancellation is a final failure.
    const p2 = await initiateDeposit(db, mpesa, userId, 50, '254712345678', null);
    handleStkCallback(db, { Body: { stkCallback: { MerchantRequestID: 'MR2', CheckoutRequestID: p2.checkoutRequestId!, ResultCode: 1032, ResultDesc: 'Request cancelled by user' } } });
    handleStkCallback(db, { Body: { stkCallback: { MerchantRequestID: 'MR2', CheckoutRequestID: p2.checkoutRequestId!, ResultCode: 0, ResultDesc: 'ok', CallbackMetadata: { Item: [{ Name: 'Amount', Value: 50 }] } } } });
    expect(one(db, 'SELECT status FROM payments WHERE id = ?', p2.id)!.status).toBe('failed');
    expect(balance(db, userId)).toBe(20_000);
  });

  it('holds and refunds a withdrawal when Daraja rejects it', async () => {
    const { db, userId } = setup();
    post(db, userId, 100_000, 'deposit', 't', 'test');
    const http: HttpPost = async (url) =>
      url.includes('/oauth/') ? { status: 200, json: async () => ({ access_token: 't', expires_in: '3599' }) } : { status: 400, json: async () => ({ errorCode: '400.002.02', errorMessage: 'Bad Request - Invalid PartyB' }) };
    const mpesa = new DarajaMpesa(new DarajaClient(CFG, http));
    await expect(initiateWithdrawal(db, mpesa, userId, 500, null)).rejects.toThrow(/Invalid PartyB/);
    expect(balance(db, userId)).toBe(100_000);
    expect(one(db, "SELECT status FROM payments WHERE direction = 'withdrawal'")!.status).toBe('failed');
  });
});

describe("Africa's Talking SMS", () => {
  it('posts to the gateway with the API key', async () => {
    const sent: { url: string; headers: Record<string, string>; body: string }[] = [];
    const sms = new AfricasTalkingSms({ username: 'sandbox', apiKey: 'atk', senderId: '' }, async (url, init) => {
      sent.push({ url, headers: init.headers, body: init.body });
      return { status: 201, json: async () => ({ SMSMessageData: { Recipients: [{ status: 'Success' }] } }) };
    });
    sms.send('254712345678', 'Your code is 123456');
    await new Promise((r) => setTimeout(r, 0));
    expect(sms.live).toBe(true);
    expect(sent[0]!.url).toBe('https://api.sandbox.africastalking.com/version1/messaging');
    expect(sent[0]!.headers.apiKey).toBe('atk');
    const params = new URLSearchParams(sent[0]!.body);
    expect(params.get('to')).toBe('+254712345678');
    expect(params.get('username')).toBe('sandbox');
  });
});

describe('M-Pesa failure messages', () => {
  it('explains common STK failures in plain language', async () => {
    const { stkFailureMessage } = await import('../src/services/payments.ts');
    expect(stkFailureMessage(2001, 'The initiator information is invalid.')).toMatch(/PIN was incorrect/);
    expect(stkFailureMessage(1, 'The balance is insufficient for the transaction.')).toMatch(/balance is too low/);
    expect(stkFailureMessage(1037, 'DS timeout user cannot be reached.')).toMatch(/could not reach your phone/);
    expect(stkFailureMessage(1032, 'Request cancelled by user')).toMatch(/cancelled/);
    expect(stkFailureMessage(9999, 'Something new')).toBe('Something new');
  });
});

describe('one M-Pesa prompt at a time', () => {
  it("doesn't send a second prompt while the first is still waiting for the PIN", async () => {
    const { db, userId } = setup();
    let n = 0;
    const provider = {
      simulated: false, name: 'test',
      stkPush: async () => ({ checkoutRequestId: `ws_CO_${++n}` }),
      b2c: async () => ({ conversationId: 'c' }),
    };
    const now = Date.now();
    await initiateDeposit(db, provider, userId, 100, '254712345678', null, now);
    await expect(initiateDeposit(db, provider, userId, 100, '254712345678', null, now + 30_000)).rejects.toThrow(/already waiting on your phone/);
    expect(n).toBe(1); // no second prompt sent
    // After the prompt has had time to expire, a new one is allowed.
    await initiateDeposit(db, provider, userId, 100, '254712345678', null, now + 80_000);
    expect(n).toBe(2);
    // Once the first is answered, the player can deposit again straight away.
    run(db, "UPDATE payments SET status = 'failed' WHERE direction = 'deposit'");
    await initiateDeposit(db, provider, userId, 100, '254712345678', null, now + 85_000);
    expect(n).toBe(3);
  });
});
