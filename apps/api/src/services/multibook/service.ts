// Bet Bot: the multi-bookmaker bot on top of EchoStake. Used by the website (routes/multibook.ts)
// and by Telegram (telegram.ts), so both control exactly the same thing.
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { z } from 'zod';
import { all, one, run, tx, type DB } from '../../db.ts';
import { badRequest, forbidden, notFound } from '../../lib/errors.ts';
import { notify } from '../notifications.ts';
import { getSettings } from '../settings.ts';
import { ensureRoster, licenseWarning, listBooks, type Book } from './roster.ts';
import { DEFAULT_EXCLUDE, SPORTS, filterFixtures, fromCanonical, mergeFixtures, type CanonicalFixture, type Fixture } from './normalize.ts';
import { AGENT_ODDS_MAX_AGE_MS, collectOdds, type OddsDeps } from './sources.ts';
import { capBets, MODES, runStrategy, toBets, type BetOrder, type StrategyResult } from './strategy.ts';
import { DEFAULT_ASIAN } from './asian.ts';
import { DEFAULT_STAKING, fitToBalances, sizeScan, walletOf, type Skipped } from './sizing.ts';
import { loadProfile } from './learn.ts';
import { findSurebets, priceSurebet, SUREBET_TYPES, surebetToArb, type PricedSurebet, type SurebetCandidate } from './surebets.ts';
import { liveFeedFor, type FeedConfig, type FeedStatus, type LiveFeed } from './livefeed.ts';
import { holdForBatch, pays, settleBatch, tokenBalance } from './tokens.ts';
import { balancesOf, saveBalances, shortOfMoney, BALANCE_FRESH_MS } from './money.ts';
import { batchSummary, cancelBatch, claimNext, createBatch, formatSummary, report, type ReportInput } from './execution.ts';

// The Odds API leagues read by default: the top 10 soccer competitions, every basketball league and every tennis
// tournament on (tennis keys are per tournament, so only those being played cost credits).
export const TOA_DEFAULT_SPORTS = ['soccer_epl', 'soccer_spain_la_liga', 'soccer_italy_serie_a', 'soccer_germany_bundesliga',
  'soccer_france_ligue_one', 'soccer_uefa_champs_league', 'soccer_uefa_europa_league', 'soccer_efl_champ',
  'soccer_netherlands_eredivisie', 'soccer_portugal_primeira_liga', 'basketball_*', 'tennis_*'].join(',');

export const botEnv = (env = process.env) => ({
  oddspapiKey: env.ODDSPAPI_API_KEY || null,
  tournamentIds: (env.BOT_TOURNAMENT_IDS ?? '').split(',').map((s) => Number(s.trim())).filter(Boolean),
  cacheMs: Number(env.BOT_ODDS_CACHE_SECONDS ?? 300) * 1000,
  staleClaimMs: Number(env.BOT_STALE_CLAIM_SECONDS ?? 300) * 1000,
  telegramToken: env.TELEGRAM_BOT_TOKEN || null,
  telegramUsername: env.TELEGRAM_BOT_USERNAME || null,
  feed: {
    enabled: (env.BOT_FEED ?? 'on') !== 'off',
    apiKey: env.ODDSPAPI_API_KEY || null,
    // Empty = spread what is left of the monthly OddsPapi quota until it resets.
    requestsPerMinute: env.BOT_FEED_REQUESTS_PER_MINUTE ? Number(env.BOT_FEED_REQUESTS_PER_MINUTE) : null,
    hours: Number(env.BOT_FEED_HOURS ?? 48),
    maxFixtures: Number(env.BOT_FEED_MAX_FIXTURES ?? 500),
    tournamentIds: (env.BOT_TOURNAMENT_IDS ?? '').split(',').map((s) => Number(s.trim())).filter(Boolean),
    urlEveryMs: Number(env.BOT_FEED_URL_SECONDS ?? 10) * 1000,
    readerEveryMs: Number(env.BOT_READER_SECONDS || 60) * 1000,
    readerGapMs: Number(env.BOT_READER_GAP_SECONDS || 6) * 1000,
    theOddsApi: {
      apiKey: env.THE_ODDS_API_KEY || null,
      regions: env.BOT_TOA_REGIONS || 'uk,eu',
      markets: env.BOT_TOA_MARKETS || 'h2h',
      sports: (env.BOT_TOA_SPORTS ?? TOA_DEFAULT_SPORTS).split(',').map((s) => s.trim()).filter(Boolean),
      creditsPerMinute: env.BOT_TOA_CREDITS_PER_MINUTE ? Number(env.BOT_TOA_CREDITS_PER_MINUTE) : null,
    },
  } satisfies FeedConfig & { enabled: boolean },
});
export type BotEnv = ReturnType<typeof botEnv>;

// ---- per-user settings ------------------------------------------------------------------
const pct = z.number().min(0).max(100);
export const botSettingsSchema = z.object({
  mode: z.enum(MODES),
  dryRun: z.boolean(),
  defaultStakeKes: z.number().int().min(10).max(100_000),
  maxBetsPerBatch: z.number().int().min(1).max(50),
  maxConsecutiveErrors: z.number().int().min(1).max(10),
  tax: z.object({ whtRate: z.number().min(0).max(0.5), exciseRate: z.number().min(0).max(0.5) }),
  filters: z.object({ excludePattern: z.string().min(1).max(200), minMinutesToKickoff: z.number().int().min(0).max(1440), maxHoursToKickoff: z.number().int().min(1).max(336),
    sports: z.array(z.enum(SPORTS)).min(1, 'Choose at least one sport').max(SPORTS.length) }),
  strategies: z.object({
    banker: z.object({ minImpliedProb: z.number().min(0.5).max(0.99), minOdds: z.number().min(1.01).max(5), maxOdds: z.number().min(1.01).max(5),
      marketTypes: z.array(z.string().max(30)).max(20), periods: z.array(z.string().max(20)).max(5), minBooksAgreeing: z.number().int().min(1).max(10) }),
    arb: z.object({ minEdgePct: pct, totalStakeKes: z.number().int().min(20).max(1_000_000), applyTax: z.boolean(), maxLegOdds: z.number().min(1.01).max(100) }),
    value: z.object({ references: z.array(z.string().max(30)).min(1).max(3), referenceMode: z.enum(['primary', 'consensus', 'fallback']),
      minEvPct: pct, fallbackExtraEvPct: pct, maxEvPct: pct, applyTax: z.boolean() }),
    asian: z.object({ references: z.array(z.string().max(30)).min(1).max(3), minEvPct: pct, maxEvPct: pct, modelExtraEvPct: pct,
      tolerancePct: z.number().min(0.5).max(10), maxLine: z.number().min(0.5).max(5), totals: z.boolean(), applyTax: z.boolean(),
      lines: z.enum(['all', 'protection']), heavyFavouriteOdds: z.number().min(1.05).max(2) }),
  }),
  surebets: z.object({
    minEdgePct: z.number().min(0).max(50), maxEdgePct: z.number().min(0.1).max(100),
    /** all: best prices across every bookmaker in the feed; mine: only the bookmakers turned on. */
    scope: z.enum(['all', 'mine']),
    maxLegAgeS: z.number().int().min(5).max(3600),
    totalStakeKes: z.number().int().min(20).max(1_000_000),
    countTax: z.boolean(),
    marketTypes: z.array(z.enum(SUREBET_TYPES as [string, ...string[]])).min(1).max(SUREBET_TYPES.length),
    auto: z.object({
      enabled: z.boolean(), minEdgePct: pct,
      maxPerHour: z.number().int().min(1).max(120), maxStakePerDayKes: z.number().int().min(0).max(10_000_000),
    }),
  }),
  /** Keeping the agent's bookmaker logins alive: it refreshes each site every `everyMinutes` and reports
   *  whether the user is still logged in; `alert` sends a notice (and Telegram message) when a login is lost. */
  session: z.object({ keepAlive: z.boolean(), everyMinutes: z.number().int().min(2).max(60), alert: z.boolean() }),
  /** How much each bet gets (sizing.ts). bankrollKes 0 = add up the bookmaker balances the agent read. */
  staking: z.object({
    method: z.enum(['fixed', 'kelly']), kellyFraction: z.number().min(0.05).max(1), bankrollKes: z.number().int().min(0).max(100_000_000),
    maxStakePct: z.number().min(0.1).max(25), minStakeKes: z.number().int().min(1).max(10_000), fitBalances: z.boolean(), useLearning: z.boolean(),
  }),
});
export type BotSettings = z.infer<typeof botSettingsSchema>;

export const DEFAULT_BOT_SETTINGS: BotSettings = {
  mode: 'value', dryRun: true, defaultStakeKes: 50, maxBetsPerBatch: 10, maxConsecutiveErrors: 3,
  // No tax by default: a payout is stake × odds. Users who pay tax on winnings or stakes set it here.
  tax: { whtRate: 0, exciseRate: 0 },
  filters: { excludePattern: DEFAULT_EXCLUDE, minMinutesToKickoff: 10, maxHoursToKickoff: 24, sports: [...SPORTS] },
  strategies: {
    banker: { minImpliedProb: 0.75, minOdds: 1.15, maxOdds: 1.33, marketTypes: ['1x2', 'totals', 'ah'], periods: ['fulltime'], minBooksAgreeing: 1 },
    arb: { minEdgePct: 1, totalStakeKes: 1000, applyTax: true, maxLegOdds: 10 },
    value: { references: ['pinnacle', 'bet365'], referenceMode: 'fallback', minEvPct: 3, fallbackExtraEvPct: 2, maxEvPct: 25, applyTax: true },
    asian: { ...DEFAULT_ASIAN, references: ['pinnacle', 'bet365'] },
  },
  surebets: {
    minEdgePct: 0.2, maxEdgePct: 15, scope: 'all', maxLegAgeS: 120, totalStakeKes: 1000, countTax: true,
    marketTypes: [...SUREBET_TYPES], auto: { enabled: false, minEdgePct: 1, maxPerHour: 10, maxStakePerDayKes: 10_000 },
  },
  session: { keepAlive: true, everyMinutes: 10, alert: true },
  staking: { ...DEFAULT_STAKING },
};

function deepMerge<T>(base: T, patch: unknown): T {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch) || typeof base !== 'object' || base === null || Array.isArray(base)) return (patch ?? base) as T;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch)) out[k] = k in out ? deepMerge(out[k], v) : v;
  return out as T;
}

export function getBotSettings(db: DB, userId: number): BotSettings {
  const row = one(db, 'SELECT settings FROM mb_settings WHERE user_id = ?', userId);
  const merged = deepMerge(DEFAULT_BOT_SETTINGS, row ? JSON.parse(String(row.settings)) : {});
  // Settings saved before money-line markets existed listed every market type of the time: add the new one.
  const mt = (merged as BotSettings).surebets?.marketTypes;
  if (Array.isArray(mt) && !mt.includes('ml') && ['1x2', 'totals', 'ah', 'btts', 'dnb'].every((x) => mt.includes(x))) mt.push('ml');
  // And before tennis's set handicap.
  if (Array.isArray(mt) && !mt.includes('sh') && ['1x2', 'totals', 'ah', 'btts', 'dnb', 'ml'].every((x) => mt.includes(x))) mt.push('sh');
  // The default exclusion from before basketball: add eBasketball (simulated games) to it.
  const f = (merged as BotSettings).filters;
  if (f?.excludePattern === '\\b(srl|simulated|virtual|cyber|esports)\\b') f.excludePattern = DEFAULT_EXCLUDE;
  const parsed = botSettingsSchema.safeParse(merged);
  return parsed.success ? parsed.data : DEFAULT_BOT_SETTINGS;
}

export function updateBotSettings(db: DB, userId: number, patch: unknown, now = Date.now()): BotSettings {
  const parsed = botSettingsSchema.safeParse(deepMerge(getBotSettings(db, userId), patch));
  if (!parsed.success) throw badRequest('INVALID_SETTINGS', parsed.error.issues[0]?.message ?? 'Invalid settings');
  const s = parsed.data;
  if (s.strategies.banker.minOdds > s.strategies.banker.maxOdds) throw badRequest('INVALID_SETTINGS', 'Banker minimum odds must not exceed the maximum');
  const books = new Map(listBooks(db).map((b) => [b.id, b]));
  if ([...s.strategies.value.references, ...s.strategies.asian.references].some((r) => books.get(r)?.role !== 'reference')) throw badRequest('INVALID_SETTINGS', 'References must be reference bookmakers');
  if (s.surebets.minEdgePct > s.surebets.maxEdgePct) throw badRequest('INVALID_SETTINGS', 'Surebet minimum edge must not exceed the maximum');
  run(db, `INSERT INTO mb_settings (user_id, settings, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET settings = excluded.settings, updated_at = excluded.updated_at`, userId, JSON.stringify(s), now);
  return s;
}

// ---- bookmakers per user ---------------------------------------------------------------
/** in: the agent saw the user logged in; out: logged out; offline: no agent online; unknown: not checked yet.
 *  null: the user's agent cannot bet at this bookmaker, so there is no login to keep. */
export type LoginState = 'in' | 'out' | 'offline' | 'unknown';
export interface UserBook extends Book {
  enabled: boolean; stakeOverrideKes: number | null; canOdds: boolean; agentCanBet: boolean; warning: string | null;
  login: LoginState | null; loginCheckedAt: number | null; loginRequested: boolean;
  /** Last balance the agent read there (KES), and when. */
  balanceKes: number | null; balanceAt: number | null;
}

export function agentCapabilities(db: DB, userId: number): { odds: string[]; bets: string[]; lastSeen: number | null } {
  const rows = all(db, 'SELECT capabilities, last_seen FROM mb_agents WHERE user_id = ? AND revoked_at IS NULL', userId);
  const odds = new Set<string>();
  const bets = new Set<string>();
  let lastSeen: number | null = null;
  for (const r of rows) {
    const c = JSON.parse(String(r.capabilities)) as { odds?: string[]; bets?: string[] };
    c.odds?.forEach((x) => odds.add(x));
    c.bets?.forEach((x) => bets.add(x));
    if (r.last_seen && (!lastSeen || Number(r.last_seen) > lastSeen)) lastSeen = Number(r.last_seen);
  }
  return { odds: [...odds], bets: [...bets], lastSeen };
}

const AGENT_ONLINE_MS = 120_000;
/** How long a "log in" request from the app waits for the agent to open the login window and the user to log in. */
const LOGIN_REQUEST_MS = 15 * 60_000;

export function userBooks(db: DB, userId: number, env: BotEnv, now = Date.now()): UserBook[] {
  ensureRoster(db);
  const mine = new Map(all(db, 'SELECT * FROM mb_user_books WHERE user_id = ?', userId).map((r) => [String(r.book_id), r]));
  const caps = agentCapabilities(db, userId);
  const online = caps.lastSeen !== null && now - caps.lastSeen < AGENT_ONLINE_MS;
  const logins = new Map(all(db, 'SELECT * FROM mb_logins WHERE user_id = ?', userId).map((r) => [String(r.book_id), r]));
  const shared = liveFeedFor(db);
  const bal = balancesOf(db, userId);
  return listBooks(db).filter((b) => b.available).map((b) => {
    const m = mine.get(b.id);
    const canOdds = b.sources.some((s) => (s.type === 'oddspapi' && !!env.oddspapiKey) || (s.type === 'theoddsapi' && !!env.feed.theOddsApi.apiKey) || (s.type === 'reader' && env.feed.enabled)
      || s.type === 'feed' || (s.type === 'agent' && caps.odds.includes(b.id))) || shared.hasAgentPrices(b.id, now);
    const agentCanBet = b.role === 'betting' && caps.bets.includes(b.id);
    const l = logins.get(b.id);
    return { ...b, enabled: b.role === 'reference' ? true : !!m?.enabled, stakeOverrideKes: (m?.stake_override as number | null) ?? null,
      canOdds, agentCanBet, warning: b.role === 'betting' ? licenseWarning(b) : null,
      login: !agentCanBet ? null : !online ? 'offline' : ((l?.status as LoginState | undefined) ?? 'unknown'),
      loginCheckedAt: l ? Number(l.checked_at) : null, loginRequested: !!l?.login_requested_at && now - Number(l.login_requested_at) < LOGIN_REQUEST_MS,
      balanceKes: bal.get(b.id)?.balanceKes ?? null, balanceAt: bal.get(b.id)?.readAt ?? null };
  });
}

export function setUserBook(db: DB, userId: number, bookId: string, patch: { enabled?: boolean; stakeOverrideKes?: number | null }) {
  ensureRoster(db);
  const book = listBooks(db).find((b) => b.id === bookId && b.available);
  if (!book) throw notFound('Bookmaker not found');
  if (book.role === 'reference') throw badRequest('REFERENCE_BOOK', `${book.name} is a read-only reference: it is always used for comparison and can never be bet on.`);
  const cur = one(db, 'SELECT * FROM mb_user_books WHERE user_id = ? AND book_id = ?', userId, bookId);
  const enabled = patch.enabled ?? !!cur?.enabled;
  const stake = patch.stakeOverrideKes === undefined ? ((cur?.stake_override as number | null) ?? null) : patch.stakeOverrideKes;
  if (stake !== null && (!Number.isInteger(stake) || stake < 10 || stake > 100_000)) throw badRequest('INVALID_STAKE', 'Stake must be a whole number from KES 10 to 100,000');
  run(db, `INSERT INTO mb_user_books (user_id, book_id, enabled, stake_override) VALUES (?, ?, ?, ?)
    ON CONFLICT(user_id, book_id) DO UPDATE SET enabled = excluded.enabled, stake_override = excluded.stake_override`, userId, bookId, enabled ? 1 : 0, stake);
  return { enabled, stakeOverrideKes: stake, warning: enabled ? licenseWarning(book) : null };
}

/** A scan's bets with their stakes (fixed or Kelly, the backtest's advice, caps). Balances are fitted in startBatch. */
function sizedScan(db: DB, userId: number, result: StrategyResult, s: BotSettings, books: UserBook[], now: number) {
  const wallet = walletOf(balancesOf(db, userId), now);
  return sizeScan(result, s, books, wallet, s.staking.useLearning ? loadProfile(db, userId) : null);
}
const plain = (b: BetOrder & { why?: string[] }): BetOrder => { const { why: _w, ...rest } = b; return rest; };

function assertBotOn(db: DB): void {
  if (!getSettings(db).botEnabled) throw forbidden('BOT_OFF', 'Bet Bot is switched off on this site.');
}

// ---- scan and go live -----------------------------------------------------------------
export interface ScanOutcome { scanId: number; mode: string; fixtures: number; result: StrategyResult; used: Record<string, string>; errors: string[] }

export async function scan(db: DB, userId: number, env: BotEnv, deps: Pick<OddsDeps, 'fetchImpl' | 'now'> = {}): Promise<ScanOutcome> {
  assertBotOn(db);
  const s = getBotSettings(db, userId);
  const books = userBooks(db, userId, env);
  const betting = books.filter((b) => b.role === 'betting' && b.enabled);
  if (!betting.length) throw badRequest('NO_BOOKS', 'Turn on at least one bookmaker first.');
  const refIds = s.mode === 'value' ? s.strategies.value.references : s.mode === 'asian' ? s.strategies.asian.references : [];
  const refs = books.filter((b) => refIds.includes(b.id));
  const now = deps.now?.() ?? Date.now();
  const odds = await collectOdds(db, userId, [...betting, ...refs], { ...deps, oddspapiKey: env.oddspapiKey, tournamentIds: env.tournamentIds, cacheMs: env.cacheMs });
  const fixtures = filterFixtures(mergeFixtures(odds.lists), s.filters, now);
  const result = runStrategy(s.mode, fixtures, s, betting.map((b) => b.id));
  const { id } = run(db, 'INSERT INTO mb_scans (user_id, mode, result, created_at) VALUES (?, ?, ?, ?)', userId, s.mode, JSON.stringify(result), now);
  return { scanId: id, mode: s.mode, fixtures: fixtures.length, result, used: odds.used, errors: odds.errors };
}

export interface GoLivePreview {
  scanId: number; dryRun: boolean; bets: number; taken: number; totalKes: number;
  method: string; bankroll: { kes: number | null; from: 'setting' | 'balances' | null };
  stakes: { match: string; pick: string; bookId: string; odds: number; stakeKes: number; why: string[] }[];
  skipped: Skipped[];
}

function scanFor(db: DB, userId: number, scanId: number, env: BotEnv, now: number) {
  const row = one(db, 'SELECT * FROM mb_scans WHERE id = ? AND user_id = ?', scanId, userId);
  if (!row) throw notFound('Scan not found');
  if (row.executed_at) throw badRequest('ALREADY_EXECUTED', 'This scan was already executed. Run a new scan.');
  if (now - Number(row.created_at) > env.cacheMs) throw badRequest('SCAN_TOO_OLD', 'That scan is too old: prices may have moved. Run a new scan.');
  return JSON.parse(String(row.result)) as StrategyResult;
}

export function previewGoLive(db: DB, userId: number, scanId: number, env: BotEnv, now = Date.now()): GoLivePreview {
  const s = getBotSettings(db, userId);
  const books = userBooks(db, userId, env);
  const sized = sizedScan(db, userId, scanFor(db, userId, scanId, env, now), s, books, now);
  const names = new Map(books.map((b) => [b.id, b.name]));
  const fit = s.staking.fitBalances ? fitToBalances(sized.bets, walletOf(balancesOf(db, userId), now), s.staking.minStakeKes, (id) => names.get(id) ?? id) : { bets: sized.bets, skipped: [] };
  const { taken } = capBets(fit.bets, s.maxBetsPerBatch);
  return {
    scanId, dryRun: s.dryRun, bets: fit.bets.length, taken: taken.length, totalKes: taken.reduce((t, b) => t + b.stakeKes, 0),
    method: sized.method, bankroll: sized.bankroll,
    stakes: taken.map((b) => ({ match: `${b.home} v ${b.away}`, pick: b.outcome, bookId: b.bookId, odds: b.odds, stakeKes: b.stakeKes, why: b.why ?? [] })),
    skipped: [...sized.skipped, ...fit.skipped],
  };
}

export function goLive(db: DB, userId: number, scanId: number, env: BotEnv, now = Date.now(), onDone: (batchId: number) => void = (b) => batchDone(db, b)): number {
  assertBotOn(db);
  const s = getBotSettings(db, userId);
  const books = userBooks(db, userId, env);
  const sized = sizedScan(db, userId, scanFor(db, userId, scanId, env, now), s, books, now);
  const bets = sized.bets;
  if (!bets.length) throw badRequest('NOTHING_TO_BET', sized.skipped.length ? `Nothing left to bet: ${sized.skipped[0]!.why}.` : 'That scan found nothing to bet.');
  run(db, 'UPDATE mb_scans SET executed_at = ? WHERE id = ?', now, scanId);
  return startBatch(db, userId, books, s, bets, scanId, now, onDone);
}

/** A batch for the user's agent, with the same refusals for scans, picked surebets and auto-bet. */
function startBatch(db: DB, userId: number, books: UserBook[], s: BotSettings, bets: (BetOrder & { why?: string[] })[], scanId: number | null, now: number,
  onDone: (batchId: number) => void): number {
  const byId = new Map(books.map((b) => [b.id, b]));
  const money = balancesOf(db, userId);
  if (s.staking.fitBalances) {
    // Lower bets (and scale surebets) to the money in each account, before anything is held or claimed.
    const fit = fitToBalances(bets, walletOf(money, now), s.staking.minStakeKes, (id) => byId.get(id)?.name ?? id);
    if (!fit.bets.length) throw badRequest('NOT_ENOUGH_MONEY', fit.skipped.length ? `Nothing could be placed: ${fit.skipped[0]!.why}. Top up, or lower your stakes.` : 'Nothing to place.');
    bets = fit.bets;
  }
  bets = bets.map(plain);
  const moneyCheck = new Map<BetOrder, string | null>();
  // Real bets cost tokens: held here for every bet the batch will try, refunded at the end for those not
  // placed. Not enough tokens: no batch at all (NO_TOKENS).
  const batchId = tx(db, () => {
    const id = createBatchFor();
    if (!s.dryRun) holdForBatch(db, userId, id, Number(one(db, "SELECT COUNT(*) AS n FROM mb_bets WHERE batch_id = ? AND status = 'pending'", id)!.n), now);
    return id;
  });
  function createBatchFor() { return createBatch(db, {
    userId, scanId, bets, dryRun: s.dryRun, maxBetsPerBatch: s.maxBetsPerBatch, maxConsecutiveErrors: s.maxConsecutiveErrors,
    refuse: (b) => {
      const book = byId.get(b.bookId);
      if (!book || book.role !== 'betting') return 'not a betting bookmaker';
      if (!book.enabled) return 'bookmaker switched off';
      if (!s.dryRun && !book.agentCanBet) return 'your agent cannot place bets here yet';
      if (!s.dryRun && book.login === 'out') return `logged out of ${book.name}: log in again (Bet Bot → Bookmakers → Log in)`;
      if (!s.dryRun) {
        // Legs at the same bookmaker add up: each one must fit in what's left. createBatch asks twice per
        // bet, so the answer is remembered.
        if (!moneyCheck.has(b)) {
          const left = money.get(book.id);
          const short = shortOfMoney(left, b.stakeKes, book.name, now);
          if (!short && left && now - left.readAt <= BALANCE_FRESH_MS) left.balanceKes -= b.stakeKes;
          moneyCheck.set(b, short);
        }
        const short = moneyCheck.get(b);
        if (short) return short;
      }
      return null;
    },
  }, now); }
  const sum = batchSummary(db, userId, batchId)!;
  if (sum.status !== 'running') onDone(batchId);
  return batchId;
}

// ---- live surebets ---------------------------------------------------------------------
export interface UserSurebet extends PricedSurebet { canBet: boolean; problems: string[]; bookNames: Record<string, string>; /** Total lowered to fit balances. */ fittedTo: number | null }
export interface SurebetList {
  feed: { theOddsApi: boolean } & Pick<FeedStatus, 'running' | 'oddspapi' | 'fixtures' | 'bookmakers' | 'avgAgeS' | 'avgRefreshS' | 'lastUpdateAt' | 'requestsPerMinute'>;
  total: number; canBet: number; surebets: UserSurebet[]; generatedAt: number;
}

function agentLists(db: DB, userId: number, now: number): Fixture[][] {
  return all(db, 'SELECT book_id, fixtures, received_at FROM mb_agent_odds WHERE user_id = ? AND received_at > ?', userId, now - AGENT_ODDS_MAX_AGE_MS)
    .map((r) => fromCanonical(JSON.parse(String(r.fixtures)) as CanonicalFixture[], String(r.book_id), `agent:${r.book_id}`, Number(r.received_at)));
}

/** The surebets this user sees now: the shared feed plus odds from their own agent, filtered by their settings. */
export function userSurebets(db: DB, userId: number, env: BotEnv, feed: LiveFeed, now = Date.now(), limit = 300): SurebetList {
  const s = getBotSettings(db, userId);
  const sb = s.surebets;
  const books = userBooks(db, userId, env);
  const byId = new Map(books.map((b) => [b.id, b]));
  const refs = new Set(listBooks(db).filter((b) => b.role === 'reference' || !b.available).map((b) => b.id));
  const mine = books.filter((b) => b.role === 'betting' && b.enabled).map((b) => b.id);
  const view = feed.view(now);
  const agentStamp = Number(one(db, 'SELECT COALESCE(MAX(received_at), 0) AS n FROM mb_agent_odds WHERE user_id = ?', userId)!.n);
  // Polled every few seconds: reuse the last result until the feed, the user's agent odds or their settings change.
  const cacheKey = `${view.builtAt}|${agentStamp}|${Math.floor(now / 5000)}|${mine.join(',')}|${JSON.stringify(sb)}|${JSON.stringify(s.filters)}`;
  const hit = sureCache.get(userId);
  const found = hit?.key === cacheKey ? hit.found : findUserSurebets(db, userId, s, view, refs, mine, now);
  if (hit?.key !== cacheKey) sureCache.set(userId, { key: cacheKey, found });
  return priceForUser(found, s, byId, feed, now, limit, s.staking.fitBalances ? walletOf(balancesOf(db, userId), now) : null);
}

const sureCache = new Map<number, { key: string; found: SurebetCandidate[] }>();

function findUserSurebets(db: DB, userId: number, s: BotSettings, view: ReturnType<LiveFeed['view']>, refs: Set<string>, mine: string[], now: number): SurebetCandidate[] {
  const sb = s.surebets;
  const own = agentLists(db, userId, now);
  const fixtures = filterFixtures(own.length ? mergeFixtures([view.fixtures, ...own]) : view.fixtures, s.filters, now);
  const types = new Set(sb.marketTypes);
  const opts = { exclude: refs, minEdgePct: sb.minEdgePct, maxEdgePct: sb.maxEdgePct, maxAgeMs: sb.maxLegAgeS * 1000, now };
  const found: SurebetCandidate[] = [];
  for (const fx of fixtures) {
    const base = view.byKey.get(fx.key);
    const changed = !base || Object.keys(base.books).length !== Object.keys(fx.books).length;
    let list: SurebetCandidate[];
    if (sb.scope === 'mine') list = findSurebets([fx], { ...opts, books: mine });
    else if (changed) list = findSurebets([fx], opts);
    else {
      // Cached for the whole feed; drop legs that are now too old or at bookmakers no longer offered.
      list = (view.sure.get(fx.key) ?? []).filter((c) => c.edgePct >= sb.minEdgePct && c.edgePct <= sb.maxEdgePct
        && c.legs.every((l) => !refs.has(l.bookId) && (l.at === null || now - l.at <= sb.maxLegAgeS * 1000)));
    }
    for (const c of list) if (types.has(c.marketType)) found.push(c);
  }
  return found;
}

function priceForUser(found: SurebetCandidate[], s: BotSettings, byId: Map<string, UserBook>, feed: LiveFeed, now: number, limit: number,
  wallet: Map<string, number> | null): SurebetList {
  const sb = s.surebets;
  const priced = found.map((c) => {
    let p = priceSurebet(c, { totalStakeKes: sb.totalStakeKes, tax: s.tax, countTax: sb.countTax, now });
    const problems: string[] = [];
    let fittedTo: number | null = null;
    if (wallet) {
      // The most this surebet can take with the money in each account (each surebet on its own).
      const need = new Map<string, number>();
      for (const l of p.legs) need.set(l.bookId, (need.get(l.bookId) ?? 0) + l.stakeKes);
      let scale = 1;
      for (const [id, n] of need) if (wallet.has(id) && n > 0) scale = Math.min(scale, wallet.get(id)! / n);
      if (scale < 1) {
        const total = Math.floor(p.totalStakeKes * scale);
        p = priceSurebet(c, { totalStakeKes: total, tax: s.tax, countTax: sb.countTax, now });
        fittedTo = p.totalStakeKes;
        const low = p.legs.find((l) => l.stakeKes < s.staking.minStakeKes);
        if (low) problems.push(`${byId.get(low.bookId)?.name ?? low.bookId}: not enough money`);
      }
    }
    const bookNames: Record<string, string> = {};
    for (const id of p.books) {
      const b = byId.get(id);
      bookNames[id] = b?.name ?? id;
      if (!b || b.role !== 'betting') problems.push(`${bookNames[id]}: not offered here`);
      else if (!b.enabled) problems.push(`${b.name}: not turned on`);
      else if (!s.dryRun && !b.agentCanBet) problems.push(`${b.name}: your agent can't bet here`);
    }
    return { ...p, canBet: !problems.length, problems, bookNames, fittedTo };
  }).sort((a, b) => b.edgePct - a.edgePct);
  const st = feed.status(now);
  return {
    feed: { running: st.running, oddspapi: st.oddspapi, theOddsApi: st.theOddsApi.enabled, fixtures: st.fixtures, bookmakers: st.bookmakers, avgAgeS: st.avgAgeS,
      avgRefreshS: st.avgRefreshS, lastUpdateAt: st.lastUpdateAt, requestsPerMinute: st.requestsPerMinute },
    total: priced.length, canBet: priced.filter((p) => p.canBet).length, surebets: priced.slice(0, limit), generatedAt: now,
  };
}

/** Bets the surebets the user picked, at today's best prices (each pick is a match and market). */
export function betSurebets(db: DB, userId: number, env: BotEnv, feed: LiveFeed, keys: string[], now = Date.now(),
  onDone: (batchId: number) => void = (b) => batchDone(db, b)) {
  assertBotOn(db);
  const s = getBotSettings(db, userId);
  const current = new Map(userSurebets(db, userId, env, feed, now, 100_000).surebets.map((x) => [x.key, x]));
  const chosen = [...new Set(keys)].map((k) => current.get(k)).filter((x): x is UserSurebet => !!x);
  if (!chosen.length) throw badRequest('SUREBET_GONE', 'Those surebets are gone: prices moved. Pick again from the current list.');
  const bets = toBets({ mode: 'arb', arbs: chosen.map((c) => surebetToArb(c, s.surebets.countTax)) }, () => 0);
  const batchId = startBatch(db, userId, userBooks(db, userId, env), s, bets, null, now, onDone);
  return { batchId, taken: chosen.length, gone: keys.length - chosen.length };
}

/** Auto-bet: for each user who turned it on, bets new surebets that every leg can take, within their limits.
 *  One batch at a time per user; each match and market at most once. Returns the batches started. */
export function autoSurebetPass(db: DB, env: BotEnv, feed: LiveFeed, now = Date.now(), onDone: (batchId: number) => void = (b) => batchDone(db, b)): number[] {
  if (!getSettings(db).botEnabled) return [];
  const started: number[] = [];
  const users = all(db, "SELECT user_id FROM mb_settings WHERE json_extract(settings, '$.surebets.auto.enabled') = 1").map((r) => Number(r.user_id));
  for (const userId of users) {
    try {
      if (one(db, "SELECT 1 AS x FROM mb_batches WHERE user_id = ? AND status = 'running'", userId)) continue;
      const s = getBotSettings(db, userId);
      const a = s.surebets.auto;
      if (!a.enabled) continue;
      if (!s.dryRun) {
        const seen = agentCapabilities(db, userId).lastSeen;
        if (!seen || now - seen > 120_000) continue; // no agent online to place them
      }
      const list = userSurebets(db, userId, env, feed, now, 100_000).surebets;
      let hour = Number(one(db, 'SELECT COUNT(*) AS n FROM mb_sure_auto WHERE user_id = ? AND created_at > ?', userId, now - 3600e3)!.n);
      let day = Number(one(db, 'SELECT COALESCE(SUM(stake), 0) AS n FROM mb_sure_auto WHERE user_id = ? AND created_at > ?', userId, now - 864e5)!.n);
      const picked: UserSurebet[] = [];
      let legs = 0;
      // Paying users: only as many legs as their tokens cover.
      const perBet = getSettings(db).botTokensPerBet;
      const maxLegs = !s.dryRun && pays(db, userId) ? Math.floor(tokenBalance(db, userId) / perBet) : Infinity;
      let short = false;
      for (const sb of list) {
        if (hour >= a.maxPerHour) break;
        if (sb.canBet && legs + sb.legs.length > maxLegs) { short = true; continue; }
        if (!sb.canBet || (s.surebets.countTax ? sb.taxedEdgePct : sb.edgePct) < a.minEdgePct) continue;
        if (day + sb.totalStakeKes > a.maxStakePerDayKes || legs + sb.legs.length > s.maxBetsPerBatch) continue;
        if (one(db, 'SELECT 1 AS x FROM mb_sure_auto WHERE user_id = ? AND sure_key = ?', userId, sb.key)) continue;
        picked.push(sb);
        legs += sb.legs.length;
        hour += 1;
        day += sb.totalStakeKes;
      }
      if (!picked.length) {
        if (short) outOfTokens(db, userId, now);
        continue;
      }
      for (const p of picked) run(db, 'INSERT INTO mb_sure_auto (user_id, sure_key, stake, created_at) VALUES (?, ?, ?, ?)', userId, p.key, p.totalStakeKes, now);
      const bets = toBets({ mode: 'arb', arbs: picked.map((p) => surebetToArb(p, s.surebets.countTax)) }, () => 0);
      started.push(startBatch(db, userId, userBooks(db, userId, env), s, bets, null, now, onDone));
    } catch (e) {
      console.error('[bot] auto-bet failed for user', userId, e);
    }
  }
  return started;
}

/** Tells a user, at most once a day, that auto-bet found surebets but their tokens ran out. */
function outOfTokens(db: DB, userId: number, now: number): void {
  const last = one(db, "SELECT MAX(created_at) AS t FROM notifications WHERE user_id = ? AND title = 'Auto-bet: out of tokens'", userId)?.t;
  if (last && now - Number(last) < 864e5) return;
  notify(db, userId, { kind: 'system', title: 'Auto-bet: out of tokens', body: 'Auto-bet found surebets but your Bet Bot tokens have run out. Buy a pack to carry on.', link: '/bot?tab=tokens', event: 'bot_tokens' }, now);
}

export const listBatches = (db: DB, userId: number) =>
  all(db, 'SELECT id FROM mb_batches WHERE user_id = ? ORDER BY id DESC LIMIT 30', userId).map((r) => batchSummary(db, userId, Number(r.id))!);

export { batchSummary, cancelBatch, formatSummary };

/** Called once per finished batch: the site notification plus whatever else is registered (Telegram). */
const doneHooks: ((db: DB, userId: number, text: string) => void)[] = [];
export function onBatchDone(fn: (db: DB, userId: number, text: string) => void): void { doneHooks.push(fn); }

export function batchDone(db: DB, batchId: number): void {
  const b = one(db, 'SELECT user_id, summary_sent FROM mb_batches WHERE id = ?', batchId);
  if (!b || b.summary_sent) return;
  run(db, 'UPDATE mb_batches SET summary_sent = 1 WHERE id = ?', batchId);
  const userId = Number(b.user_id);
  settleBatch(db, userId, batchId);
  const text = formatSummary(batchSummary(db, userId, batchId)!);
  notify(db, userId, { kind: 'system', title: `Bet Bot batch #${batchId} finished`, body: text.slice(0, 500), link: '/bot?tab=batches', event: 'bot_batch' });
  for (const fn of doneHooks) {
    try { fn(db, userId, text); } catch (e) { console.error('[bot] batch hook failed', e); }
  }
}

// ---- agents ----------------------------------------------------------------------------
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

export function createAgentToken(db: DB, userId: number, name: string, now = Date.now()) {
  if (Number(one(db, 'SELECT COUNT(*) AS n FROM mb_agents WHERE user_id = ? AND revoked_at IS NULL', userId)!.n) >= 5) {
    throw badRequest('TOO_MANY_AGENTS', 'At most 5 agents. Remove one first.');
  }
  const token = `esa_${randomBytes(32).toString('base64url')}`;
  const { id } = run(db, 'INSERT INTO mb_agents (user_id, token_hash, name, created_at) VALUES (?, ?, ?, ?)', userId, sha(token), name.slice(0, 40) || 'agent', now);
  return { id, token };
}

export const listAgents = (db: DB, userId: number) =>
  all(db, 'SELECT id, name, capabilities, last_seen, created_at FROM mb_agents WHERE user_id = ? AND revoked_at IS NULL ORDER BY id', userId)
    .map((r) => ({ id: Number(r.id), name: String(r.name), capabilities: JSON.parse(String(r.capabilities)), lastSeen: r.last_seen ?? null, createdAt: Number(r.created_at) }));

export function revokeAgent(db: DB, userId: number, id: number, now = Date.now()): boolean {
  return run(db, 'UPDATE mb_agents SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL', now, id, userId).changes > 0;
}

export function agentFromToken(db: DB, token: string | undefined, now = Date.now()): { agentId: number; userId: number } | null {
  if (!token?.startsWith('esa_')) return null;
  const r = one(db, 'SELECT id, user_id FROM mb_agents WHERE token_hash = ? AND revoked_at IS NULL', sha(token));
  if (!r) return null;
  run(db, 'UPDATE mb_agents SET last_seen = ? WHERE id = ?', now, r.id);
  return { agentId: Number(r.id), userId: Number(r.user_id) };
}

export function setAgentCapabilities(db: DB, agentId: number, caps: { odds: string[]; bets: string[]; version?: string }): void {
  run(db, 'UPDATE mb_agents SET capabilities = ? WHERE id = ?', JSON.stringify(caps), agentId);
}

export function agentClaim(db: DB, userId: number, env: BotEnv, now = Date.now()) {
  assertBotOn(db);
  const caps = agentCapabilities(db, userId);
  return claimNext(db, userId, caps.bets, env.staleClaimMs, now, (id) => batchDone(db, id));
}

export function agentReport(db: DB, userId: number, betId: number, r: ReportInput, now = Date.now()): boolean {
  return report(db, userId, betId, r, now, (id) => batchDone(db, id));
}

// ---- keeping bookmaker logins alive ------------------------------------------------------------
/** What the agent should do besides bets: refresh logins every N minutes (0 = only check now and then),
 *  and open the login window for these bookmakers (asked from the app or Telegram). */
export function agentWork(db: DB, userId: number, now = Date.now()) {
  const s = getBotSettings(db, userId);
  const asked = all(db, 'SELECT book_id FROM mb_logins WHERE user_id = ? AND login_requested_at > ?', userId, now - LOGIN_REQUEST_MS);
  return { keepAliveMinutes: s.session.keepAlive ? s.session.everyMinutes : 0, loginRequests: asked.map((r) => String(r.book_id)) };
}

type LoginHook = (db: DB, userId: number, bookId: string, name: string, change: 'lost' | 'back') => void;
const loginHooks: LoginHook[] = [];
/** Called when a login is lost, and when the user is logged in again after that or after asking to log in (Telegram registers one). */
export function onLoginChange(fn: LoginHook): void { loginHooks.push(fn); }
const runLoginHooks = (...a: Parameters<LoginHook>) => {
  for (const fn of loginHooks) {
    try { fn(...a); } catch (e) { console.error('[bot] login hook failed', e); }
  }
};

/** The agent's login check: true = logged in. Alerts once per lost login. */
export function agentLogins(db: DB, userId: number, logins: Record<string, boolean>, now = Date.now(), balances: Record<string, number> = {}): void {
  saveBalances(db, userId, balances, now);
  const books = new Map(listBooks(db).map((b) => [b.id, b]));
  const s = getBotSettings(db, userId);
  for (const [bookId, ok] of Object.entries(logins)) {
    const book = books.get(bookId);
    if (!book || book.role !== 'betting') continue;
    const prev = one(db, 'SELECT status, alerted, login_requested_at FROM mb_logins WHERE user_id = ? AND book_id = ?', userId, bookId);
    if (ok) {
      run(db, `INSERT INTO mb_logins (user_id, book_id, status, checked_at, alerted, login_requested_at) VALUES (?, ?, 'in', ?, 0, NULL)
        ON CONFLICT(user_id, book_id) DO UPDATE SET status = 'in', checked_at = excluded.checked_at, alerted = 0, login_requested_at = NULL`, userId, bookId, now);
      if (prev?.status === 'out' || prev?.login_requested_at) {
        notify(db, userId, { kind: 'system', title: `Logged in to ${book.name}`, body: 'Bet Bot can place bets there.', link: '/bot?tab=books', event: 'bot_login' });
        runLoginHooks(db, userId, bookId, book.name, 'back');
      }
      continue;
    }
    run(db, `INSERT INTO mb_logins (user_id, book_id, status, checked_at) VALUES (?, ?, 'out', ?)
      ON CONFLICT(user_id, book_id) DO UPDATE SET status = 'out', checked_at = excluded.checked_at`, userId, bookId, now);
    if (prev?.alerted || !s.session.alert) continue;
    run(db, 'UPDATE mb_logins SET alerted = 1 WHERE user_id = ? AND book_id = ?', userId, bookId);
    notify(db, userId, {
      kind: 'system', title: `Logged out of ${book.name}`,
      body: `Bets at ${book.name} are paused. Open Bet Bot → Bookmakers and press "Log in": the login window opens on the computer running your agent.`,
      link: '/bot?tab=books', event: 'bot_login',
    });
    runLoginHooks(db, userId, bookId, book.name, 'lost');
  }
}

/** "Log in" from the app or Telegram: the user's agent opens the bookmaker's login window on its computer. */
export function requestLogin(db: DB, userId: number, bookId: string, env: BotEnv, now = Date.now()): { name: string } {
  const book = userBooks(db, userId, env, now).find((b) => b.id === bookId);
  if (!book || book.role !== 'betting') throw notFound('Unknown bookmaker');
  if (!book.agentCanBet) throw badRequest('NO_AGENT_BOOK', `Your agent is not set up for ${book.name}. Add it to AGENT_BOOKS on the agent's computer first.`);
  if (book.login === 'offline') throw badRequest('AGENT_OFFLINE', 'Your agent is offline. Start it on your computer, then try again.');
  run(db, `INSERT INTO mb_logins (user_id, book_id, status, checked_at, login_requested_at) VALUES (?, ?, 'unknown', ?, ?)
    ON CONFLICT(user_id, book_id) DO UPDATE SET login_requested_at = excluded.login_requested_at`, userId, bookId, now, now);
  return { name: book.name };
}

// ---- Telegram linking ------------------------------------------------------------------
export function createLinkCode(db: DB, userId: number, now = Date.now()): string {
  run(db, 'DELETE FROM mb_link_codes WHERE user_id = ? OR expires_at < ?', userId, now);
  const code = String(randomInt(100_000, 1_000_000));
  run(db, 'INSERT INTO mb_link_codes (code, user_id, expires_at) VALUES (?, ?, ?)', code, userId, now + 10 * 60e3);
  return code;
}

export function useLinkCode(db: DB, code: string, chatId: string, now = Date.now()): number | null {
  const r = one(db, 'SELECT user_id FROM mb_link_codes WHERE code = ? AND expires_at > ?', code, now);
  if (!r) return null;
  run(db, 'DELETE FROM mb_link_codes WHERE code = ?', code);
  run(db, 'DELETE FROM mb_telegram WHERE chat_id = ? OR user_id = ?', chatId, r.user_id);
  run(db, 'INSERT INTO mb_telegram (user_id, chat_id, linked_at) VALUES (?, ?, ?)', r.user_id, chatId, now);
  return Number(r.user_id);
}

export const userForChat = (db: DB, chatId: string) => {
  const r = one(db, 'SELECT user_id FROM mb_telegram WHERE chat_id = ?', chatId);
  return r ? Number(r.user_id) : null;
};
export const chatForUser = (db: DB, userId: number) => (one(db, 'SELECT chat_id FROM mb_telegram WHERE user_id = ?', userId)?.chat_id as string | undefined) ?? null;
export const unlinkTelegram = (db: DB, userId: number) => run(db, 'DELETE FROM mb_telegram WHERE user_id = ?', userId).changes > 0;
