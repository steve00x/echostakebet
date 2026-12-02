// Safaricom Daraja client: OAuth, STK Push (deposits), STK query (reconciliation)
// and B2C v3 (withdrawals). Works against sandbox or production by config.
import { config } from '../config.ts';
import { fetchOrExplain } from './net.ts';

export interface DarajaConfig {
  env: 'sandbox' | 'production';
  consumerKey: string;
  consumerSecret: string;
  shortcode: string;
  passkey: string;
  transactionType: 'CustomerPayBillOnline' | 'CustomerBuyGoodsOnline';
  partyB: string;
  b2cShortcode: string;
  c2bShortcode: string;
  initiatorName: string;
  securityCredential: string;
  /** e.g. https://echostake.co.ke */
  publicBaseUrl: string;
  callbackSecret: string;
}

export type HttpPost = (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<{ status: number; json(): Promise<unknown> }>;

export class DarajaError extends Error {
  status: number;
  code: string | null;
  constructor(status: number, message: string, code: string | null = null) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const BASE = { sandbox: 'https://sandbox.safaricom.co.ke', production: 'https://api.safaricom.co.ke' };

/** yyyyMMddHHmmss in East Africa Time, as Daraja expects. */
export function darajaTimestamp(now = Date.now()): string {
  return new Date(now + 3 * 3600_000).toISOString().replace(/\D/g, '').slice(0, 14);
}

export class DarajaClient {
  cfg: DarajaConfig;
  private http: HttpPost;
  private token: { value: string; expiresAt: number } | null = null;

  constructor(cfg: Partial<DarajaConfig> = {}, http?: HttpPost) {
    this.cfg = {
      ...config.daraja,
      publicBaseUrl: config.publicBaseUrl,
      callbackSecret: config.mpesaCallbackSecret,
      ...cfg,
    };
    this.http =
      http ??
      ((url, init) => fetchOrExplain(url, init, 30_000));
  }

  get base() {
    return BASE[this.cfg.env];
  }

  /** Paybill (C2B) URLs. Safaricom refuses URLs containing words like "mpesa", so these use "paybill". */
  c2bUrl(kind: 'confirm' | 'validate') {
    return `${this.cfg.publicBaseUrl}/api/v1/payments/paybill/${kind}/${this.cfg.callbackSecret}`;
  }

  /** Tells Safaricom where to send Paybill payments. Run once per shortcode (admin button). */
  async registerC2BUrls() {
    const path = this.cfg.env === 'production' ? '/mpesa/c2b/v2/registerurl' : '/mpesa/c2b/v1/registerurl';
    return this.post<{ ResponseCode?: string; ResponseDescription?: string }>(path, {
      ShortCode: this.cfg.c2bShortcode,
      ResponseType: 'Completed',
      ConfirmationURL: this.c2bUrl('confirm'),
      ValidationURL: this.c2bUrl('validate'),
    });
  }

  /** Sandbox only: pretends a customer paid the Paybill. */
  async simulateC2B(p: { amountKes: number; billRef: string; msisdn?: string }) {
    return this.post<{ ResponseCode?: string; ResponseDescription?: string }>('/mpesa/c2b/v1/simulate', {
      ShortCode: this.cfg.c2bShortcode,
      CommandID: 'CustomerPayBillOnline',
      Amount: p.amountKes,
      Msisdn: p.msisdn ?? '254708374149',
      BillRefNumber: p.billRef,
    });
  }

  callbackUrl(kind: 'stk-callback' | 'b2c-result' | 'b2c-timeout') {
    return `${this.cfg.publicBaseUrl}/api/v1/payments/mpesa/${kind}/${this.cfg.callbackSecret}`;
  }

  /** OAuth access token, cached until shortly before expiry. */
  async accessToken(now = Date.now()): Promise<string> {
    if (this.token && this.token.expiresAt > now + 60_000) return this.token.value;
    const basic = Buffer.from(`${this.cfg.consumerKey}:${this.cfg.consumerSecret}`).toString('base64');
    const res = await this.http(`${this.base}/oauth/v1/generate?grant_type=client_credentials`, {
      method: 'GET',
      headers: { authorization: `Basic ${basic}` },
    });
    const body = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: string | number; errorMessage?: string };
    if (res.status !== 200 || !body.access_token) throw new DarajaError(res.status, body.errorMessage ?? 'M-Pesa authentication failed');
    this.token = { value: body.access_token, expiresAt: now + Number(body.expires_in ?? 3599) * 1000 };
    return this.token.value;
  }

  private async post<T>(path: string, payload: Record<string, unknown>): Promise<T> {
    const token = await this.accessToken();
    const res = await this.http(`${this.base}${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const body = (await res.json().catch(() => ({}))) as T & { errorMessage?: string; errorCode?: string };
    if (res.status !== 200) throw new DarajaError(res.status, body.errorMessage ?? `M-Pesa request failed (${res.status})`, body.errorCode ?? null);
    return body;
  }

  private password(ts: string) {
    return Buffer.from(`${this.cfg.shortcode}${this.cfg.passkey}${ts}`).toString('base64');
  }

  /** Sends the PIN prompt to the customer's phone. */
  async stkPush(p: { phone: string; amountKes: number; accountRef: string; description?: string }) {
    const ts = darajaTimestamp();
    const r = await this.post<{ MerchantRequestID: string; CheckoutRequestID: string; ResponseCode: string; ResponseDescription: string; CustomerMessage: string }>(
      '/mpesa/stkpush/v1/processrequest',
      {
        BusinessShortCode: this.cfg.shortcode,
        Password: this.password(ts),
        Timestamp: ts,
        TransactionType: this.cfg.transactionType,
        Amount: Math.round(p.amountKes),
        PartyA: p.phone,
        PartyB: this.cfg.partyB || this.cfg.shortcode,
        PhoneNumber: p.phone,
        CallBackURL: this.callbackUrl('stk-callback'),
        AccountReference: p.accountRef.slice(0, 12),
        TransactionDesc: (p.description ?? 'Deposit').slice(0, 13),
      },
    );
    if (r.ResponseCode !== '0') throw new DarajaError(200, r.ResponseDescription || 'STK push was not accepted');
    return { checkoutRequestId: r.CheckoutRequestID, merchantRequestId: r.MerchantRequestID };
  }

  /**
   * Asks Daraja for the result of an STK push. Returns null while the customer
   * has not responded yet ("request is being processed").
   */
  async stkQuery(checkoutRequestId: string): Promise<{ resultCode: number; resultDesc: string } | null> {
    const ts = darajaTimestamp();
    try {
      const r = await this.post<{ ResultCode?: string; ResultDesc?: string }>('/mpesa/stkpushquery/v1/query', {
        BusinessShortCode: this.cfg.shortcode,
        Password: this.password(ts),
        Timestamp: ts,
        CheckoutRequestID: checkoutRequestId,
      });
      if (r.ResultCode == null) return null;
      // 4999 = "The transaction is still under processing": no result yet, keep waiting.
      if (Number(r.ResultCode) === 4999 || /under processing|being processed/i.test(r.ResultDesc ?? '')) return null;
      return { resultCode: Number(r.ResultCode), resultDesc: r.ResultDesc ?? '' };
    } catch (e) {
      // 500.001.1001 = "The transaction is being processed"
      if (e instanceof DarajaError && e.code === '500.001.1001') return null;
      throw e;
    }
  }

  /** Where Safaricom sends the answer to a balance or status question (our check id is in the path). */
  checkUrl(kind: 'result' | 'timeout', checkId: number) {
    return `${this.cfg.publicBaseUrl}/api/v1/payments/mpesa/check-${kind}/${this.cfg.callbackSecret}/${checkId}`;
  }

  /** Asks for the business account balance. The answer arrives at checkUrl. */
  async accountBalance(checkId: number) {
    const r = await this.post<{ ResponseCode?: string; ResponseDescription?: string }>('/mpesa/accountbalance/v1/query', {
      Initiator: this.cfg.initiatorName,
      SecurityCredential: this.cfg.securityCredential,
      CommandID: 'AccountBalance',
      PartyA: this.cfg.b2cShortcode,
      IdentifierType: '4',
      Remarks: 'Balance check',
      QueueTimeOutURL: this.checkUrl('timeout', checkId),
      ResultURL: this.checkUrl('result', checkId),
    });
    if (r.ResponseCode != null && r.ResponseCode !== '0') throw new DarajaError(200, r.ResponseDescription || 'Balance check was not accepted');
  }

  /** Asks what happened to a payment we sent (by our OriginatorConversationID). The answer arrives at checkUrl. */
  async transactionStatus(p: { originatorId: string; checkId: number }) {
    const r = await this.post<{ ResponseCode?: string; ResponseDescription?: string }>('/mpesa/transactionstatus/v1/query', {
      Initiator: this.cfg.initiatorName,
      SecurityCredential: this.cfg.securityCredential,
      CommandID: 'TransactionStatusQuery',
      TransactionID: '',
      OriginalConversationID: p.originatorId,
      PartyA: this.cfg.b2cShortcode,
      IdentifierType: '4',
      ResultURL: this.checkUrl('result', p.checkId),
      QueueTimeOutURL: this.checkUrl('timeout', p.checkId),
      Remarks: 'Status check',
      Occasion: 'Withdrawal',
    });
    if (r.ResponseCode != null && r.ResponseCode !== '0') throw new DarajaError(200, r.ResponseDescription || 'Status check was not accepted');
  }

  /** Sends money to the customer (B2C v3). Our id becomes the OriginatorConversationID. */
  async b2c(p: { phone: string; amountKes: number; originatorId: string; remarks?: string }) {
    const r = await this.post<{ ConversationID: string; OriginatorConversationID: string; ResponseCode: string; ResponseDescription: string }>(
      '/mpesa/b2c/v3/paymentrequest',
      {
        OriginatorConversationID: p.originatorId,
        InitiatorName: this.cfg.initiatorName,
        SecurityCredential: this.cfg.securityCredential,
        CommandID: 'BusinessPayment',
        Amount: Math.round(p.amountKes),
        PartyA: this.cfg.b2cShortcode,
        PartyB: p.phone,
        Remarks: (p.remarks ?? 'Withdrawal').slice(0, 100),
        QueueTimeOutURL: this.callbackUrl('b2c-timeout'),
        ResultURL: this.callbackUrl('b2c-result'),
        Occasion: 'Withdrawal',
      },
    );
    if (r.ResponseCode !== '0') throw new DarajaError(200, r.ResponseDescription || 'Withdrawal request was not accepted');
    return { conversationId: r.ConversationID };
  }
}
