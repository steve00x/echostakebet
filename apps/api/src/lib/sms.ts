// SMS senders. "console" prints messages (codes are then shown on screen for
// testing); Africa's Talking sends real SMS. Sending is fire-and-forget so a
// slow gateway never blocks sign-up; failures are logged.
import { config } from '../config.ts';
import { fetchOrExplain } from './net.ts';

export interface SmsSender {
  /** True when messages actually reach phones. */
  readonly live: boolean;
  readonly name: string;
  send(phone: string, message: string): void;
}

export const consoleSms: SmsSender = {
  live: false,
  name: 'console',
  send(phone, message) {
    console.log(`[sms -> ${phone}] ${message}`);
  },
};

type Post = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ status: number; json(): Promise<unknown> }>;

export class AfricasTalkingSms implements SmsSender {
  readonly live = true;
  readonly name = 'africastalking';
  private url: string;
  private post: Post;

  constructor(private_: { username: string; apiKey: string; senderId?: string } = config.sms, post?: Post) {
    this.creds = private_;
    // The literal username "sandbox" targets the Africa's Talking simulator.
    this.url = private_.username === 'sandbox'
      ? 'https://api.sandbox.africastalking.com/version1/messaging'
      : 'https://api.africastalking.com/version1/messaging';
    this.post = post ?? ((url, init) => fetchOrExplain(url, init));
  }

  private creds: { username: string; apiKey: string; senderId?: string };

  send(phone: string, message: string): void {
    const body = new URLSearchParams({ username: this.creds.username, to: `+${phone}`, message });
    if (this.creds.senderId) body.set('from', this.creds.senderId);
    this.post(this.url, {
      method: 'POST',
      headers: { apiKey: this.creds.apiKey, accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    })
      .then(async (res) => {
        const j = (await res.json().catch(() => null)) as { SMSMessageData?: { Recipients?: { status: string }[]; Message?: string } } | null;
        const status = j?.SMSMessageData?.Recipients?.[0]?.status;
        if (res.status >= 300 || status !== 'Success') console.error(`[sms] delivery to ${phone.slice(0, 6)}*** failed: ${status ?? j?.SMSMessageData?.Message ?? res.status}`);
      })
      .catch((e) => console.error('[sms] gateway error:', e instanceof Error ? e.message : e));
  }
}

export function smsFromConfig(): SmsSender {
  return config.sms.provider === 'africastalking' ? new AfricasTalkingSms() : consoleSms;
}
