// Bet Bot: the multi-bookmaker bot on top of EchoStake. Used by the website (routes/multibook.ts)
// and by Telegram (telegram.ts), so both control exactly the same thing.
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { z } from 'zod';
import { all, one, run, type DB } from '../../db.ts';
import { badRequest, forbidden, notFound } from '../../lib/errors.ts';
import { notify } from '../notifications.ts';
import { getSettings } from '../settings.ts';
import { ensureRoster, licenseWarning, listBooks, type Book } from './roster.ts';
import { filterFixtures, mergeFixtures } from './normalize.ts';
import { collectOdds, type OddsDeps } from './sources.ts';
import { MODES, runStrategy, toBets, type StrategyResult } from './strategy.ts';
import { batchSummary, cancelBatch, claimNext, createBatch, formatSummary, report, type ReportInput } from './execution.ts';

export const botEnv = (env = process.env) => ({
  oddspapiKey: env.ODDSPAPI_API_KEY || null,
  tournamentIds: (env.BOT_TOURNAMENT_IDS ?? '').split(',').map((s) => Number(s.trim())).filter(Boolean),
  cacheMs: Number(env.BOT_ODDS_CACHE_SECONDS ?? 300) * 1000,
  staleClaimMs: Number(env.BOT_STALE_CLAIM_SECONDS ?? 300) * 1000,
  telegramToken: env.TELEGRAM_BOT_TOKEN || null,
  telegramUsername: env.TELEGRAM_BOT_USERNAME || null,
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
  filters: z.object({ excludePattern: z.string().min(1).max(200), minMinutesToKickoff: z.number().int().min(0).max(1440), maxHoursToKickoff: z.number().int().min(1).max(336) }),
  strategies: z.object({
    banker: z.object({ minImpliedProb: z.number().min(0.5).max(0.99), minOdds: z.number().min(1.01).max(5), maxOdds: z.number().min(1.01).max(5),
      marketTypes: z.array(z.string().max(30)).max(20), periods: z.array(z.string().max(20)).max(5), minBooksAgreeing: z.number().int().min(1).max(10) }),
    arb: z.object({ minEdgePct: pct, totalStakeKes: z.number().int().min(20).max(1_000_000), applyTax: z.boolean(), maxLegOdds: z.number().min(1.01).max(100) }),
    value: z.object({ references: z.array(z.string().max(30)).min(1).max(3), referenceMode: z.enum(['primary', 'consensus', 'fallback']),
      minEvPct: pct, fallbackExtraEvPct: pct, maxEvPct: pct, applyTax: z.boolean() }),
  }),
});
export type BotSettings = z.infer<typeof botSettingsSchema>;

export const DEFAULT_BOT_SETTINGS: BotSettings = {
  mode: 'value', dryRun: true, defaultStakeKes: 50, maxBetsPerBatch: 10, maxConsecutiveErrors: 3,
  tax: { whtRate: 0.2, exciseRate: 0 },
  filters: { excludePattern: '\\b(srl|simulated|virtual|cyber|esports)\\b', minMinutesToKickoff: 10, maxHoursToKickoff: 24 },
  strategies: {
    banker: { minImpliedProb: 0.75, minOdds: 1.15, maxOdds: 1.33, marketTypes: ['1x2', 'totals', 'ah'], periods: ['fulltime'], minBooksAgreeing: 1 },
    arb: { minEdgePct: 1, totalStakeKes: 1000, applyTax: true, maxLegOdds: 10 },
    value: { references: ['pinnacle', 'bet365'], referenceMode: 'fallback', minEvPct: 3, fallbackExtraEvPct: 2, maxEvPct: 25, applyTax: true },
  },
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
  const parsed = botSettingsSchema.safeParse(merged);
  return parsed.success ? parsed.data : DEFAULT_BOT_SETTINGS;
}

export function updateBotSettings(db: DB, userId: number, patch: unknown, now = Date.now()): BotSettings {
  const parsed = botSettingsSchema.safeParse(deepMerge(getBotSettings(db, userId), patch));
  if (!parsed.success) throw badRequest('INVALID_SETTINGS', parsed.error.issues[0]?.message ?? 'Invalid settings');
  const s = parsed.data;
  if (s.strategies.banker.minOdds > s.strategies.banker.maxOdds) throw badRequest('INVALID_SETTINGS', 'Banker minimum odds must not exceed the maximum');
  const books = new Map(listBooks(db).map((b) => [b.id, b]));
  if (s.strategies.value.references.some((r) => books.get(r)?.role !== 'reference')) throw badRequest('INVALID_SETTINGS', 'References must be reference bookmakers');
  run(db, `INSERT INTO mb_settings (user_id, settings, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET settings = excluded.settings, updated_at = excluded.updated_at`, userId, JSON.stringify(s), now);
  return s;
}

// ---- bookmakers per user ---------------------------------------------------------------
export interface UserBook extends Book { enabled: boolean; stakeOverrideKes: number | null; canOdds: boolean; agentCanBet: boolean; warning: string | null }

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

export function userBooks(db: DB, userId: number, env: BotEnv): UserBook[] {
  ensureRoster(db);
  const mine = new Map(all(db, 'SELECT * FROM mb_user_books WHERE user_id = ?', userId).map((r) => [String(r.book_id), r]));
  const caps = agentCapabilities(db, userId);
  return listBooks(db).filter((b) => b.available).map((b) => {
    const m = mine.get(b.id);
    const canOdds = b.sources.some((s) => (s.type === 'oddspapi' && !!env.oddspapiKey) || s.type === 'feed' || (s.type === 'agent' && caps.odds.includes(b.id)));
    return { ...b, enabled: b.role === 'reference' ? true : !!m?.enabled, stakeOverrideKes: (m?.stake_override as number | null) ?? null,
      canOdds, agentCanBet: b.role === 'betting' && caps.bets.includes(b.id), warning: b.role === 'betting' ? licenseWarning(b) : null };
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

const stakeFor = (books: UserBook[], s: BotSettings) => (id: string) => books.find((b) => b.id === id)?.stakeOverrideKes ?? s.defaultStakeKes;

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
  const refs = s.mode === 'value' ? books.filter((b) => s.strategies.value.references.includes(b.id)) : [];
  const now = deps.now?.() ?? Date.now();
  const odds = await collectOdds(db, userId, [...betting, ...refs], { ...deps, oddspapiKey: env.oddspapiKey, tournamentIds: env.tournamentIds, cacheMs: env.cacheMs });
  const fixtures = filterFixtures(mergeFixtures(odds.lists), s.filters, now);
  const result = runStrategy(s.mode, fixtures, s, betting.map((b) => b.id));
  const { id } = run(db, 'INSERT INTO mb_scans (user_id, mode, result, created_at) VALUES (?, ?, ?, ?)', userId, s.mode, JSON.stringify(result), now);
  return { scanId: id, mode: s.mode, fixtures: fixtures.length, result, used: odds.used, errors: odds.errors };
}

export interface GoLivePreview { scanId: number; dryRun: boolean; bets: number; taken: number; totalKes: number }

function scanFor(db: DB, userId: number, scanId: number, env: BotEnv, now: number) {
  const row = one(db, 'SELECT * FROM mb_scans WHERE id = ? AND user_id = ?', scanId, userId);
  if (!row) throw notFound('Scan not found');
  if (row.executed_at) throw badRequest('ALREADY_EXECUTED', 'This scan was already executed. Run a new scan.');
  if (now - Number(row.created_at) > env.cacheMs) throw badRequest('SCAN_TOO_OLD', 'That scan is too old: prices may have moved. Run a new scan.');
  return JSON.parse(String(row.result)) as StrategyResult;
}

export function previewGoLive(db: DB, userId: number, scanId: number, env: BotEnv, now = Date.now()): GoLivePreview {
  const s = getBotSettings(db, userId);
  const bets = toBets(scanFor(db, userId, scanId, env, now), stakeFor(userBooks(db, userId, env), s));
  const taken = bets.length ? Math.min(bets.length, s.maxBetsPerBatch) : 0;
  return { scanId, dryRun: s.dryRun, bets: bets.length, taken, totalKes: bets.slice(0, taken).reduce((t, b) => t + b.stakeKes, 0) };
}

export function goLive(db: DB, userId: number, scanId: number, env: BotEnv, now = Date.now(), onDone: (batchId: number) => void = (b) => batchDone(db, b)): number {
  assertBotOn(db);
  const s = getBotSettings(db, userId);
  const books = userBooks(db, userId, env);
  const bets = toBets(scanFor(db, userId, scanId, env, now), stakeFor(books, s));
  if (!bets.length) throw badRequest('NOTHING_TO_BET', 'That scan found nothing to bet.');
  const byId = new Map(books.map((b) => [b.id, b]));
  run(db, 'UPDATE mb_scans SET executed_at = ? WHERE id = ?', now, scanId);
  const batchId = createBatch(db, {
    userId, scanId, bets, dryRun: s.dryRun, maxBetsPerBatch: s.maxBetsPerBatch, maxConsecutiveErrors: s.maxConsecutiveErrors,
    refuse: (b) => {
      const book = byId.get(b.bookId);
      if (!book || book.role !== 'betting') return 'not a betting bookmaker';
      if (!book.enabled) return 'bookmaker switched off';
      if (!s.dryRun && !book.agentCanBet) return 'your agent cannot place bets here yet';
      return null;
    },
  }, now);
  const sum = batchSummary(db, userId, batchId)!;
  if (sum.status !== 'running') onDone(batchId);
  return batchId;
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
