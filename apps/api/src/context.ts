import type { DB } from './db.ts';
import type { SmsSender } from './services/auth.ts';
import type { PaymentProvider } from './services/payments.ts';
import type { CrashGame } from './services/crash.ts';
import type { Feed } from './services/feed.ts';

export interface AppContext {
  db: DB;
  sms: SmsSender;
  payments: PaymentProvider;
  crash: CrashGame;
  /** Real-data feed; null when running on the simulated world. */
  feed?: Feed | null;
}
