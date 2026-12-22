// Runtime platform settings, editable by admins. Stored as JSON per key with
// defaults from config; cached per database handle.
import { z } from 'zod';
import { all, run, tx, type DB } from '../db.ts';
import { config } from '../config.ts';
import { MAX_PAYOUT_CENTS, MAX_STAKE_KES, MIN_STAKE_KES } from '../../../../packages/shared/money.ts';

export const settingsSchema = z.object({
  /** Master switch for the whole sportsbook (sports bets, jackpots, virtuals, Auto Bet, offers). Off: the
   *  site runs without its betting part. Bets already placed still settle and can still be cashed out. */
  sportsbookEnabled: z.boolean(),
  /** Bet Bot: users' own multi-bookmaker bot (dashboard, Telegram, their agent). */
  botEnabled: z.boolean(),
  /** Bet Bot is paid for with tokens: each real bet it places costs botTokensPerBet. Viewing, scans and dry
   *  runs stay free. Packs are bought from the wallet. Admins' own accounts don't pay. */
  botBillingEnabled: z.boolean(),
  botTokensPerBet: z.number().int().min(0).max(10_000),
  botTokenPacks: z.array(z.object({ kes: z.number().int().min(10).max(1_000_000), tokens: z.number().int().min(1).max(10_000_000) })).min(1).max(8),
  bettingEnabled: z.boolean(),
  crashEnabled: z.boolean(),
  registrationsEnabled: z.boolean(),
  /** Numbers from other countries may sign up (free features only: no betting or payments). */
  internationalSignups: z.boolean(),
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

  // ---- Bonuses (all paid as free bets) ----
  /** First deposit bonus: a free bet worth this share of the first deposit, up to the cap. */
  welcomeBonusEnabled: z.boolean(),
  welcomeBonusPct: z.number().min(0).max(2),
  welcomeBonusMaxKes: z.number().int().min(0).max(1_000_000),
  welcomeMinDepositKes: z.number().int().min(1).max(1_000_000),
  /** If a player's first sports bet loses, refund the stake as a free bet up to the cap. */
  firstBetRefundEnabled: z.boolean(),
  firstBetRefundMaxKes: z.number().int().min(0).max(1_000_000),
  /** Refer a friend: free bet for the referrer when the friend's first deposit reaches the minimum. */
  referralEnabled: z.boolean(),
  referralRewardKes: z.number().int().min(0).max(1_000_000),
  referralMinDepositKes: z.number().int().min(1).max(1_000_000),
  freeBetMinOdds: z.number().min(1).max(100),
  freeBetDays: z.number().int().min(1).max(365),

  // ---- Bet features ----
  builderEnabled: z.boolean(),
  /** Margin on bet builder prices (on top of the fair model price). */
  builderMargin: z.number().min(0).max(0.5),
  partialCashoutEnabled: z.boolean(),

  // ---- Withdrawal safety: matching withdrawals wait for an admin ----
  /** Withdrawals at or above this amount need approval. */
  withdrawReviewKes: z.number().int().min(50).max(10_000_000),
  /** Most withdrawals a player may request per day. */
  withdrawDailyCount: z.number().int().min(1).max(100),
  /** Accounts younger than this many hours need approval. 0 = off. */
  withdrawReviewNewAccountHours: z.number().int().min(0).max(24 * 90),
  /** Hold when the player has staked less than they deposited (money in and straight out). */
  withdrawReviewPlaythrough: z.boolean(),
  /** Hold when this many other accounts used the same IP address in the last 7 days. 0 = off. */
  withdrawReviewSharedIp: z.number().int().min(0).max(100),

  // ---- Crash weekly tournament (prizes paid as free bets) ----
  crashTournamentEnabled: z.boolean(),
  crashTournamentMinStakeKes: z.number().int().min(1).max(100_000),
  crashTournamentPrizesKes: z.array(z.number().int().min(0).max(1_000_000)).max(20),

  // ---- Virtual football ----
  virtualsEnabled: z.boolean(),
  virtualsMargin: z.number().min(0).max(0.3),

  // ---- Player chat ----
  chatEnabled: z.boolean(),
  /** New accounts' first N minutes: no photos, voice notes or links, and fewer messages a minute. 0 = off. */
  chatNewAccountMinutes: z.number().int().min(0).max(10_080),
  // ---- Casino: dice and mines ----
  casinoEnabled: z.boolean(),
  /** House edge on dice and mines multipliers. */
  casinoEdge: z.number().min(0.005).max(0.1),

  // ---- Ludo against the computer ----
  ludoEnabled: z.boolean(),
  /** Paid (before tax) when the player beats the computer. */
  ludoMultiplier: z.number().min(1.2).max(1.98),

  /** Most KES all admins together may send by M-Pesa in a day (0 = payouts off). */
  adminPayoutDailyKes: z.number().int().min(0).max(10_000_000),
  /** Payouts and withdrawals of this many KES or more need a second admin (0 = off). */
  dualApprovalKes: z.number().int().min(0).max(10_000_000),
  /** Bets with a stake of this many KES or more show as big-bet alerts. */
  bigBetKes: z.number().int().min(10).max(10_000_000),
  /** Most KES we may have to pay out on any single outcome; bets beyond it are refused (0 = off). */
  maxOutcomeLiabilityKes: z.number().int().min(0).max(100_000_000),
  /** Use Daraja (STK prompts, automatic payouts, balance/status checks). Off = nothing is sent to Safaricom. */
  darajaEnabled: z.boolean(),
  /** Where players send money when paying by SMS-confirmed transfer. */
  manualPayType: z.enum(['phone', 'till', 'paybill']),
  manualPayNumber: z.string().trim().max(20).regex(/^[0-9 ]*$/, 'Digits only'),
  /** The name M-PESA shows before the player confirms, so they can check it's us. */
  manualPayName: z.string().trim().max(60),
  /** Hours (Nairobi) when withdrawals paid by hand are sent; shown to players. Same start and end = 24 hours. */
  payoutHoursStart: z.number().int().min(0).max(23),
  payoutHoursEnd: z.number().int().min(0).max(23),
  /** A withdrawal waiting longer than this is flagged as late for the team. */
  payoutLateMinutes: z.number().int().min(5).max(2880),
  /** Players may cancel a withdrawal nobody has started sending yet. */
  withdrawCancelEnabled: z.boolean(),
  /** Text the player from EchoStake when their withdrawal is sent. */
  smsWithdrawalAlerts: z.boolean(),
  /** Most KES one player may get credited from SMS deposits per day before the rest waits for an admin (0 = off). */
  smsDailyPerPlayerKes: z.number().int().min(0).max(10_000_000),
  /** More SMS deposits than this for one player within an hour wait for an admin (0 = off). */
  smsMaxPerHour: z.number().int().min(0).max(100),
  /** VIP membership (gold crown): on/off and the monthly price in KES. */
  vipEnabled: z.boolean(),
  vipPriceKes: z.number().int().min(1).max(100_000),
  /** Voice calls in private chats, and how old an account must be (hours) before it can call. */
  callsEnabled: z.boolean(),
  callsMinAccountHours: z.number().int().min(0).max(720),
  /** Business M-PESA lines, "key:Label" comma separated (e.g. "A:Line 1 0711…,B:Line 2 0722…"). */
  mpesaLines: z.string().trim().max(300),
  /** M-PESA's daily send limit per business line, to warn before a line runs out (KES, 0 = off). */
  lineDailyLimitKes: z.number().int().min(0).max(10_000_000),
  /** Text admins (not just the app) when something needs them: payments to assign, late payouts, low balance. */
  adminAlertsSms: z.boolean(),
  evBotAutoRestart: z.boolean(), // start the owner's Basketball EV bot again if it stops on its own
  /** Players' Auto Bet (services/autobet.ts): off stops every player's rule at once. */
  autoBetEnabled: z.boolean(),
  /** Auto Bet money allowed on one match, all players together (KES, 0 = no cap): many rules backing the same pick add up. */
  autoBetMatchCapKes: z.number().int().min(0).max(10_000_000),
  /** Warn admins when the business balance drops below this (KES, 0 = off). */
  lowFloatKes: z.number().int().min(0).max(10_000_000),
  /** Warn when the forwarder phone has sent nothing for this many hours during payout hours (0 = off). */
  forwarderQuietHours: z.number().int().min(0).max(48),
  /** Warn when the Odds API credits left drop below this (0 = off). */
  oddsCreditsAlert: z.number().int().min(0).max(10_000_000),
  /** Crash house edge for new rounds (0.06 = 6%). */
  crashHouseEdge: z.number().min(0.01).max(0.15),
  /** Most one Crash bet can win; it cashes out by itself at this amount (KES, 0 = no limit). */
  crashMaxWinKes: z.number().int().min(0).max(10_000_000),
  /** Most one Crash round can pay out in total; all bets cash out when reached (KES, 0 = no limit). */
  crashMaxRoundPayoutKes: z.number().int().min(0).max(100_000_000),
  /** Credit deposits read from the business phone's M-PESA SMS. */
  smsDepositsEnabled: z.boolean(),
  /** Sender names the SMS must come from, comma separated (e.g. "MPESA"). Others are dropped unread. */
  smsSenderIds: z.string().trim().min(2).max(120),
  /** Kept from each SMS deposit before crediting (KES). */
  smsDepositFeeKes: z.number().int().min(0).max(1000),
  /** SMS deposits above this wait for an admin instead of crediting straight away (KES). */
  smsAutoCreditMaxKes: z.number().int().min(10).max(1_000_000),
});

export type PlatformSettings = z.infer<typeof settingsSchema>;

const defaults = (): PlatformSettings => ({
  sportsbookEnabled: false,
  botEnabled: true,
  botBillingEnabled: true,
  botTokensPerBet: 10,
  botTokenPacks: [{ kes: 50, tokens: 150 }, { kes: 150, tokens: 500 }, { kes: 200, tokens: 1000 }],
  bettingEnabled: true,
  crashEnabled: true,
  registrationsEnabled: true,
  internationalSignups: true,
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
  welcomeBonusEnabled: true,
  welcomeBonusPct: 1,
  welcomeBonusMaxKes: 200,
  welcomeMinDepositKes: 100,
  firstBetRefundEnabled: true,
  firstBetRefundMaxKes: 100,
  referralEnabled: true,
  referralRewardKes: 100,
  referralMinDepositKes: 100,
  freeBetMinOdds: 1.5,
  freeBetDays: 7,
  builderEnabled: true,
  builderMargin: 0.12,
  partialCashoutEnabled: true,
  withdrawReviewKes: 20_000,
  withdrawDailyCount: 5,
  withdrawReviewNewAccountHours: 24,
  withdrawReviewPlaythrough: true,
  withdrawReviewSharedIp: 3,
  crashTournamentEnabled: true,
  crashTournamentMinStakeKes: 20,
  crashTournamentPrizesKes: [1000, 500, 300, 200, 100, 100, 100, 100, 100, 100],
  virtualsEnabled: true,
  virtualsMargin: 0.1,
  chatEnabled: true,
  chatNewAccountMinutes: 60,
  casinoEnabled: true,
  casinoEdge: 0.03,
  ludoEnabled: true,
  ludoMultiplier: 1.9,
  adminPayoutDailyKes: 50_000,
  dualApprovalKes: 20_000,
  bigBetKes: 10_000,
  maxOutcomeLiabilityKes: 2_000_000,
  darajaEnabled: true,
  manualPayType: 'paybill',
  manualPayNumber: '',
  manualPayName: '',
  payoutHoursStart: 8,
  payoutHoursEnd: 22,
  payoutLateMinutes: 120,
  withdrawCancelEnabled: true,
  smsWithdrawalAlerts: true,
  smsDailyPerPlayerKes: 20_000,
  smsMaxPerHour: 5,
  vipEnabled: true,
  vipPriceKes: 100,
  callsEnabled: true,
  callsMinAccountHours: 24,
  mpesaLines: '',
  lineDailyLimitKes: 0,
  adminAlertsSms: false,
  evBotAutoRestart: false,
  autoBetEnabled: true,
  autoBetMatchCapKes: 20_000,
  lowFloatKes: 2_000,
  forwarderQuietHours: 3,
  oddsCreditsAlert: 2_000,
  crashHouseEdge: 0.06,
  crashMaxWinKes: 50_000,
  crashMaxRoundPayoutKes: 200_000,
  smsDepositsEnabled: false,
  smsSenderIds: 'MPESA',
  smsDepositFeeKes: 0,
  smsAutoCreditMaxKes: 5_000,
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

/** Error thrown by every sportsbook action while the admin has the sportsbook switched off. */
export const SPORTSBOOK_OFF = { code: 'SPORTSBOOK_OFF', message: 'Sports betting is not available on this site.' } as const;
