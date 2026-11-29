import type { DB } from './db.ts';
import type { SmsSender } from './services/auth.ts';
import type { PaymentProvider } from './services/payments.ts';
import type { CrashGame } from './services/crash.ts';

export interface AppContext {
  db: DB;
  sms: SmsSender;
  payments: PaymentProvider;
  crash: CrashGame;
}
