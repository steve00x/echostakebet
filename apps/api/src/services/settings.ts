// Runtime platform settings, editable by admins. Stored as JSON per key with
// defaults from config; cached per database handle.
import { z } from 'zod';
import { all, run, tx, type DB } from '../db.ts';
import { config } from '../config.ts';
import { MAX_PAYOUT_CENTS, MAX_STAKE_KES, MIN_STAKE_KES } from '../../../../packages/shared/money.ts';

export const settingsSchema = z.object({
  bettingEnabled: z.boolean(),
  crashEnabled: z.boolean(),
  registrationsEnabled: z.boolean(),
  minStakeKes: z.number().int().min(1).max(10_000),
  maxStakeKes: z.number().int().min(10).max(10_000_000),
  maxPayoutKes: z.number().int().min(1_000).max(100_000_000),
  exciseRate: z.number().min(0).max(0.5),
  whtRate: z.number().min(0).max(0.5),
  announcement: z.string().max(240),
  announcementLevel: z.enum(['info', 'warning']),
  /** Margin added on top of the bookmaker consensus for real-data odds. */
  oddsMargin: z.number().min(0).max(0.25),
  /** Extra margin on model-derived markets (correct score, team totals, ...), on top of oddsMargin. */
  derivedExtraMargin: z.number().min(0).max(0.25),
  /** Max Odds API credits the feed may spend per day (score checks for settlement always run). */
  feedDailyBudget: z.number().int().min(0).max(100_000),
  /** Accept bets on real matches that are in play (needs fresh odds, costs more credits). */
  feedInPlay: z.boolean(),
});

export type PlatformSettings = z.infer<typeof settingsSchema>;

const defaults = (): PlatformSettings => ({
  bettingEnabled: true,
  crashEnabled: true,
  registrationsEnabled: true,
  minStakeKes: MIN_STAKE_KES,
  maxStakeKes: MAX_STAKE_KES,
  maxPayoutKes: MAX_PAYOUT_CENTS / 100,
  exciseRate: config.tax.excise,
  whtRate: config.tax.wht,
  announcement: '',
  announcementLevel: 'info',
  oddsMargin: 0.06,
  derivedExtraMargin: 0.04,
  feedDailyBudget: 240,
  feedInPlay: false,
});

const cache = new WeakMap<DB, PlatformSettings>();

export function getSettings(db: DB): PlatformSettings {
  let s = cache.get(db);
  if (!s) {
    s = defaults();
    for (const row of all(db, "SELECT key, value FROM settings WHERE key LIKE 'platform.%'")) {
      const k = String(row.key).slice('platform.'.length) as keyof PlatformSettings;
      if (k in s) (s as Record<string, unknown>)[k] = JSON.parse(row.value);
    }
    cache.set(db, s);
  }
  return s;
}

export function updateSettings(db: DB, patch: Partial<PlatformSettings>): PlatformSettings {
  const next = settingsSchema.parse({ ...getSettings(db), ...patch });
  if (next.minStakeKes > next.maxStakeKes) throw Object.assign(new Error('Minimum stake must not exceed maximum stake'), { statusCode: 400 });
  tx(db, () => {
    for (const [k, v] of Object.entries(patch)) {
      run(db, 'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', `platform.${k}`, JSON.stringify(v));
    }
  });
  cache.delete(db);
  return getSettings(db);
}

export const taxOf = (s: PlatformSettings) => ({ excise: s.exciseRate, wht: s.whtRate });
export const maxPayoutCents = (s: PlatformSettings) => s.maxPayoutKes * 100;
