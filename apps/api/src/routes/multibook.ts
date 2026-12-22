// Bet Bot routes: the website dashboard (signed-in users), the user's own agent (agent token),
// and the bookmaker catalogue for admins.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context.ts';
import { requireUser } from '../lib/http.ts';
import { parse } from '../lib/validate.ts';
import { badRequest, conflict, forbidden, notFound, unauthorized } from '../lib/errors.ts';
import { one, run } from '../db.ts';
import { getSettings } from '../services/settings.ts';
import { ensureRoster, listBooks } from '../services/multibook/roster.ts';
import { canonicalListSchema } from '../services/multibook/normalize.ts';
import { OddsPapi, saveAgentOdds } from '../services/multibook/sources.ts';
import { backtestSchema, collectHistory, collectSchema, collectStatus, dataSummary, predictions, runBacktest } from '../services/multibook/backtest.ts';
import {
  agentClaim, agentFromToken, agentLogins, agentWork, requestLogin, agentReport, batchSummary, botEnv, cancelBatch, chatForUser, createAgentToken, createLinkCode,
  getBotSettings, goLive, batchDone, listAgents, listBatches, previewGoLive, revokeAgent, scan, setAgentCapabilities,
  setUserBook, unlinkTelegram, updateBotSettings, userBooks, userSurebets, betSurebets, type BotEnv,
} from '../services/multibook/service.ts';
import { liveFeedFor } from '../services/multibook/livefeed.ts';
import { asianLines } from '../services/multibook/asian.ts';
import { READER_TEMPLATES, resolveReader } from '../services/multibook/readers.ts';
import { platformReport, savePrint, scanPlatforms } from '../services/multibook/platforms.ts';
import { learn, loadProfile, saveProfile } from '../services/multibook/learn.ts';
import { addManualBet, businessView, deleteManualBet, manualBetSchema, moneyView, settleJournal, settleSchema } from '../services/multibook/money.ts';
import { adminAdjustTokens, buyTokens, tokenAccounts, tokenInfo } from '../services/multibook/tokens.ts';

const id = z.object({ id: z.coerce.number().int().positive() });
const bookParam = z.object({ id: z.string().min(1).max(30) });
const limited = (max: number) => ({ config: { rateLimit: { max, timeWindow: '1 minute' } } });
const slug = z.string().regex(/^[a-z0-9][a-z0-9+._-]{0,29}$/);
const sourceSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('oddspapi'), slug }),
  z.object({ type: z.literal('theoddsapi'), key: z.string().regex(/^[a-z0-9_]{1,40}$/) }),
  z.object({ type: z.literal('reader'), site: z.string().max(120).refine((s) => resolveReader(s) !== null, 'unknown reader, or a template without a valid address (e.g. betika-platform:api.example.co.ke)') }),
  z.object({ type: z.literal('agent') }),
  z.object({ type: z.literal('feed'), url: z.string().url().max(300).refine((u) => u.startsWith('https://'), 'Feed URL must use https') }),
]);

export function multibookRoutes(app: FastifyInstance, ctx: AppContext, env: BotEnv = botEnv()): void {
  const { db } = ctx;
  ensureRoster(db);

  // ---- dashboard ----
  app.get('/bot', async (req) => {
    const userId = await requireUser(req);
    return {
      enabled: getSettings(db).botEnabled,
      settings: getBotSettings(db, userId),
      books: userBooks(db, userId, env),
      agents: listAgents(db, userId),
      telegram: { available: !!env.telegramToken, linked: !!chatForUser(db, userId), username: env.telegramUsername },
      server: { oddspapi: !!env.oddspapiKey, tournaments: env.tournamentIds.length },
      tokens: tokenInfo(db, userId),
    };
  });
  // ---- backtest and predictions (free) ----
  app.get('/bot/backtest', async (req) => { await requireUser(req); return { data: dataSummary(db) }; });
  app.post('/bot/backtest/run', limited(20), async (req) => {
    await requireUser(req);
    const p = parse(backtestSchema, req.body);
    return { result: runBacktest(db, p) };
  });
  // What the backtest learned for this user's bookmakers (used by stake sizing when turned on).
  app.get('/bot/learn', async (req) => ({ profile: loadProfile(db, await requireUser(req)), data: dataSummary(db) }));
  app.post('/bot/learn', limited(10), async (req) => {
    const userId = await requireUser(req);
    if (!dataSummary(db).ready) throw badRequest('NO_DATA', 'No past matches collected yet: an admin collects them in Admin → Bet Bot → Backtest data.');
    const books = userBooks(db, userId, env).filter((b) => b.role === 'betting' && b.enabled).map((b) => b.id);
    const profile = learn(db, { books });
    saveProfile(db, userId, profile);
    return { profile };
  });
  app.get('/bot/predictions', async (req) => {
    const userId = await requireUser(req);
    const q = parse(z.object({ reference: z.enum(['pinnacle', 'bet365']).default('pinnacle'), minEv: z.coerce.number().min(0).max(50).default(3) }), req.query);
    const books = userBooks(db, userId, env).filter((b) => b.role === 'betting' && b.enabled).map((b) => b.id);
    return predictions(db, liveFeedFor(db).view().fixtures, { reference: q.reference, books, minEvPct: q.minEv });
  });
  // Asian handicap lines for each upcoming football match: what each protection line pays, its edge, and the
  // line that suits the match (free, like predictions).
  app.get('/bot/asian/lines', async (req) => {
    const userId = await requireUser(req);
    const s = getBotSettings(db, userId);
    const books = userBooks(db, userId, env).filter((b) => b.role === 'betting' && b.enabled).map((b) => b.id);
    const fixtures = liveFeedFor(db).view().fixtures;
    return { matches: asianLines(fixtures, s.strategies.asian, [...books, ...s.strategies.asian.references], s.tax).slice(0, 100),
      heavyFavouriteOdds: s.strategies.asian.heavyFavouriteOdds, books };
  });
  // ---- money: balances and the bet journal ----
  app.get('/bot/money', async (req) => ({ money: moneyView(db, await requireUser(req)) }));
  app.post('/bot/money/bets', async (req) => {
    const userId = await requireUser(req);
    const b = parse(manualBetSchema, req.body);
    if (!listBooks(db).some((x) => x.id === b.bookId) && b.bookId !== 'other') throw notFound('Bookmaker not found');
    return { id: addManualBet(db, userId, b), money: moneyView(db, userId) };
  });
  app.put('/bot/money/bets/:id', async (req) => {
    const userId = await requireUser(req);
    const { id } = parse(z.object({ id: z.coerce.number().int().positive() }), req.params);
    settleJournal(db, userId, id, parse(settleSchema, req.body));
    return { money: moneyView(db, userId) };
  });
  app.delete('/bot/money/bets/:id', async (req) => {
    const userId = await requireUser(req);
    const { id } = parse(z.object({ id: z.coerce.number().int().positive() }), req.params);
    deleteManualBet(db, userId, id);
    return { money: moneyView(db, userId) };
  });
  app.get('/bot/tokens', async (req) => ({ tokens: tokenInfo(db, await requireUser(req)) }));
  app.post('/bot/tokens/buy', limited(10), async (req) => {
    const userId = await requireUser(req);
    const { pack } = parse(z.object({ pack: z.number().int().min(0).max(7) }), req.body);
    const r = buyTokens(db, userId, pack, req.ip);
    return { ...r, tokens: tokenInfo(db, userId) };
  });
  app.put('/bot/settings', async (req) => ({ settings: updateBotSettings(db, await requireUser(req), req.body) }));
  app.put('/bot/books/:id', async (req) => {
    const userId = await requireUser(req);
    const body = parse(z.object({ enabled: z.boolean().optional(), stakeOverrideKes: z.number().int().nullable().optional() }), req.body);
    return setUserBook(db, userId, parse(bookParam, req.params).id, body);
  });
  app.post('/bot/books/:id/login', limited(10), async (req) => {
    const userId = await requireUser(req);
    const r = requestLogin(db, userId, parse(bookParam, req.params).id, env);
    return { ok: true, message: `The ${r.name} login window is opening on the computer running your agent. Log in there; this page updates when it's done.` };
  });
  app.post('/bot/scan', limited(6), async (req) => scan(db, await requireUser(req), env));
  app.get('/bot/scans/:id/preview', async (req) => ({ preview: previewGoLive(db, await requireUser(req), parse(id, req.params).id, env) }));
  app.post('/bot/scans/:id/golive', limited(10), async (req) => {
    const userId = await requireUser(req);
    parse(z.object({ confirm: z.literal(true) }), req.body);
    const batchId = goLive(db, userId, parse(id, req.params).id, env);
    return { batch: batchSummary(db, userId, batchId) };
  });
  // Live surebets across every bookmaker in the feed. Cheap to call every few seconds.
  app.get('/bot/surebets', limited(120), async (req) => {
    const userId = await requireUser(req);
    const q = parse(z.object({ limit: z.coerce.number().int().min(1).max(1000).default(300) }), req.query);
    return userSurebets(db, userId, env, liveFeedFor(db), Date.now(), q.limit);
  });
  app.post('/bot/surebets/bet', limited(20), async (req) => {
    const userId = await requireUser(req);
    const body = parse(z.object({ keys: z.array(z.string().min(1).max(400)).min(1).max(50), confirm: z.literal(true) }), req.body);
    const r = betSurebets(db, userId, env, liveFeedFor(db), body.keys);
    return { ...r, batch: batchSummary(db, userId, r.batchId) };
  });
  app.get('/bot/batches', async (req) => ({ batches: listBatches(db, await requireUser(req)) }));
  app.get('/bot/batches/:id', async (req) => {
    const b = batchSummary(db, await requireUser(req), parse(id, req.params).id);
    if (!b) throw notFound('Batch not found');
    return { batch: b };
  });
  app.post('/bot/batches/:id/cancel', async (req) => {
    const userId = await requireUser(req);
    const batchId = parse(id, req.params).id;
    const cancelled = cancelBatch(db, userId, batchId);
    if (cancelled) batchDone(db, batchId);
    return { cancelled };
  });
  app.post('/bot/agents', limited(10), async (req) => {
    const userId = await requireUser(req);
    return createAgentToken(db, userId, parse(z.object({ name: z.string().trim().min(1).max(40) }), req.body).name);
  });
  app.delete('/bot/agents/:id', async (req) => ({ removed: revokeAgent(db, await requireUser(req), parse(id, req.params).id) }));
  app.post('/bot/telegram/code', limited(10), async (req) => ({ code: createLinkCode(db, await requireUser(req)), username: env.telegramUsername }));
  app.delete('/bot/telegram', async (req) => ({ unlinked: unlinkTelegram(db, await requireUser(req)) }));

  // ---- the user's agent (runs on their computer) ----
  const agent = (req: FastifyRequest) => {
    const h = req.headers.authorization;
    const a = agentFromToken(db, h?.startsWith('Bearer ') ? h.slice(7) : undefined);
    if (!a) throw unauthorized('AGENT_TOKEN', 'Unknown or removed agent token. Create one on the website: Bet Bot → Settings → Agents.');
    return a;
  };
  const bookIds = z.array(z.string().max(30)).max(60);
  app.post('/bot/agent/hello', async (req) => {
    const a = agent(req);
    const caps = parse(z.object({ odds: bookIds, bets: bookIds, version: z.string().max(20).optional() }), req.body);
    const known = new Set(listBooks(db).filter((b) => b.role === 'betting').map((b) => b.id));
    setAgentCapabilities(db, a.agentId, { odds: caps.odds.filter((b) => known.has(b)), bets: caps.bets.filter((b) => known.has(b)), version: caps.version });
    return { ok: true, work: agentWork(db, a.userId), enabled: getSettings(db).botEnabled, books: userBooks(db, a.userId, env).filter((b) => b.enabled && b.role === 'betting').map((b) => b.id) };
  });
  // What the agent needs to use a platform template for a bookmaker it has no site file for.
  app.post('/bot/agent/sites', async (req) => {
    agent(req);
    return { books: listBooks(db).filter((b) => b.role === 'betting' && b.available).map((b) => ({ id: b.id, name: b.name, url: b.url, platform: b.platform })) };
  });
  // Home-page fingerprints read by an admin's agent in Kenya (sites that refuse servers abroad).
  app.post('/bot/agent/platforms', { bodyLimit: 2 * 1024 * 1024 }, async (req) => {
    const a = agent(req);
    if (one(db, 'SELECT role FROM users WHERE id = ?', a.userId)?.role !== 'admin') throw forbidden('ADMIN_ONLY', 'Only an admin\'s agent can share platform fingerprints');
    const body = parse(z.object({ prints: z.array(z.object({
      bookId: z.string().max(30), url: z.string().max(200), status: z.enum(['ok', 'blocked', 'error']), note: z.string().max(160).default(''),
      features: z.array(z.string().max(300)).max(400), info: z.array(z.string().max(80)).max(20).default([]),
    })).max(80) }), req.body);
    const known = new Set(listBooks(db).filter((b) => b.role === 'betting').map((b) => b.id));
    const now = Date.now();
    let saved = 0;
    for (const p of body.prints) {
      if (!known.has(p.bookId)) continue;
      savePrint(db, { ...p, source: 'agent', readAt: now });
      saved += 1;
    }
    return { ok: true, saved };
  });
  app.post('/bot/agent/odds', { bodyLimit: 5 * 1024 * 1024 }, async (req) => {
    const a = agent(req);
    const body = parse(z.object({ bookId: z.string().max(30), fixtures: canonicalListSchema }), req.body);
    if (!listBooks(db).some((b) => b.id === body.bookId && b.role === 'betting')) throw notFound('Unknown bookmaker');
    saveAgentOdds(db, a.userId, body.bookId, body.fixtures);
    return { ok: true, fixtures: body.fixtures.length };
  });
  // Prices read by the agent's readers (sites that only answer from Kenya). An admin's agent feeds the shared
  // live feed that every user sees; anyone else's only feeds their own surebets, so no user can put prices
  // in front of others.
  app.post('/bot/agent/feed', { bodyLimit: 8 * 1024 * 1024 }, async (req) => {
    const a = agent(req);
    const body = parse(z.object({ bookId: z.string().max(30), site: z.string().max(120), readAt: z.number().int(), fixtures: canonicalListSchema }), req.body);
    if (!listBooks(db).some((b) => b.id === body.bookId && b.role === 'betting')) throw notFound('Unknown bookmaker');
    const now = Date.now();
    const readAt = Math.min(now, Math.max(now - 5 * 60_000, body.readAt));
    const admin = one(db, 'SELECT role FROM users WHERE id = ?', a.userId)?.role === 'admin';
    if (admin) return { ok: true, shared: true, matches: liveFeedFor(db).ingest(body.bookId, body.site, body.fixtures, readAt) };
    saveAgentOdds(db, a.userId, body.bookId, body.fixtures, readAt);
    return { ok: true, shared: false, matches: body.fixtures.length };
  });
  app.post('/bot/agent/claim', async (req) => {
    const a = agent(req);
    return { bet: agentClaim(db, a.userId, env), work: agentWork(db, a.userId) };
  });
  app.post('/bot/agent/logins', async (req) => {
    const a = agent(req);
    const body = parse(z.object({ logins: z.record(z.string().max(30), z.boolean()), balances: z.record(z.string().max(30), z.number().min(0).max(1e9)).default({}) }), req.body);
    agentLogins(db, a.userId, body.logins, Date.now(), body.balances);
    return { ok: true, work: agentWork(db, a.userId) };
  });
  app.post('/bot/agent/report', async (req) => {
    const a = agent(req);
    const r = parse(z.object({ betId: z.number().int().positive(), status: z.enum(['placed', 'error']), detail: z.string().max(300).optional() }), req.body);
    return { ok: agentReport(db, a.userId, r.betId, { status: r.status, detail: r.detail }) };
  });

  // ---- admin: tokens (packs and price per bet are platform settings: PUT /admin/settings) ----
  app.get('/admin/bot/tokens', async (req) => {
    const { q } = parse(z.object({ q: z.string().max(40).default('') }), req.query);
    return { accounts: tokenAccounts(db, q) };
  });
  app.post('/admin/bot/tokens/:userId', async (req) => {
    const adminId = await requireUser(req);
    const { userId } = parse(z.object({ userId: z.coerce.number().int().positive() }), req.params);
    const b = parse(z.object({ delta: z.number().int().min(-1_000_000).max(1_000_000), note: z.string().trim().max(200).default('') }), req.body);
    return adminAdjustTokens(db, adminId, userId, b.delta, b.note, req.ip);
  });

  // ---- admin: the business dashboard ----
  app.get('/admin/bot/business', async () => ({ business: businessView(db) }));

  // ---- admin: collecting past matches for the backtest ----
  app.get('/admin/bot/backtest', async () => ({ status: collectStatus(db), data: dataSummary(db), oddspapi: !!env.oddspapiKey, tournamentIds: env.tournamentIds }));
  app.post('/admin/bot/backtest/collect', async (req) => {
    const o = parse(collectSchema, req.body);
    if (!env.oddspapiKey) throw badRequest('NO_ODDSPAPI', 'Set ODDSPAPI_API_KEY on the server first.');
    if (o.from > o.to) throw badRequest('BAD_DATES', 'The start date is after the end date.');
    if (collectStatus(db).running) throw conflict('RUNNING', 'A collection is already running.');
    void collectHistory(db, new OddsPapi(env.oddspapiKey), o).catch((e) => console.error('[backtest] collect failed', e));
    return { status: collectStatus(db) };
  });

  // ---- admin: the bookmaker catalogue and the live feed ----
  app.get('/admin/bot/books', async () => ({ books: listBooks(db) }));
  app.get('/admin/bot/feed', async () => ({ feed: liveFeedFor(db).status() }));
  app.put('/admin/bot/books/:id', async (req) => {
    const bookId = parse(bookParam, req.params).id;
    const p = parse(z.object({
      name: z.string().trim().min(1).max(40).optional(), url: z.union([z.literal(''), z.string().url().max(200)]).optional(),
      licenseStatus: z.enum(['listed', 'not_listed', 'unknown']).optional(), available: z.boolean().optional(),
      sources: z.array(sourceSchema).max(5).optional(), platform: platformName.nullable().optional(),
    }), req.body);
    if (!listBooks(db).some((b) => b.id === bookId)) throw notFound('Bookmaker not found');
    const sets: string[] = [];
    const vals: (string | number)[] = [];
    if (p.name !== undefined) { sets.push('name = ?'); vals.push(p.name); }
    if (p.url !== undefined) { sets.push('url = ?'); vals.push(p.url); }
    if (p.licenseStatus !== undefined) { sets.push('license_status = ?'); vals.push(p.licenseStatus); }
    if (p.available !== undefined) { sets.push('available = ?'); vals.push(p.available ? 1 : 0); }
    if (p.sources !== undefined) { sets.push('sources = ?'); vals.push(JSON.stringify(p.sources)); }
    if (p.platform !== undefined) { sets.push('platform = ?'); vals.push(p.platform || ''); }
    if (sets.length) run(db, `UPDATE mb_books SET ${sets.join(', ')} WHERE id = ?`, ...vals, bookId);
    return { book: listBooks(db).find((b) => b.id === bookId) };
  });

  // ---- platforms: bookmakers built on the same betting software (see services/multibook/platforms.ts) ----
  app.get('/admin/bot/platforms', async () => ({
    ...platformReport(db), scanning: scanning.has(db),
    templates: Object.entries(READER_TEMPLATES).map(([id, t]) => ({ id, label: t.label, argument: t.argument, example: `reader:${id}:${t.example}` })),
  }));
  app.post('/admin/bot/platforms/scan', limited(4), async (req) => {
    const only = parse(z.object({ books: z.array(z.string().max(30)).max(60).optional() }).default({}), req.body ?? {}).books;
    if (scanning.has(db)) return { started: false, scanning: true };
    scanning.add(db);
    void scanPlatforms(db, { only }).catch((e) => req.log.warn({ err: e }, 'platform scan failed')).finally(() => scanning.delete(db));
    return { started: true, scanning: true };
  });
  // A bookmaker added by an admin, typically a clone of one already covered (same platform).
  app.post('/admin/bot/books', async (req) => {
    const p = parse(z.object({
      id: z.string().regex(/^[a-z0-9][a-z0-9-]{1,29}$/, 'lowercase letters, digits and dashes'), name: z.string().trim().min(1).max(40),
      url: z.string().url().max(200).refine((u) => u.startsWith('https://'), 'an https address'), tier: z.number().int().min(1).max(3).default(2),
      platform: platformName.optional(), sources: z.array(sourceSchema).max(5).optional(),
    }), req.body);
    if (listBooks(db).some((b) => b.id === p.id)) throw conflict('BOOK_EXISTS', 'A bookmaker with that id already exists');
    run(db, "INSERT INTO mb_books (id, name, tier, role, url, sources, platform) VALUES (?, ?, ?, 'betting', ?, ?, ?)",
      p.id, p.name, p.tier, p.url, JSON.stringify(p.sources ?? [{ type: 'agent' }]), p.platform ?? null);
    return { book: listBooks(db).find((b) => b.id === p.id) };
  });
}

const scanning = new WeakSet<object>();
const platformName = z.union([z.literal(''), z.string().regex(/^[a-z0-9][a-z0-9-]{1,29}$/, 'a platform name: lowercase letters, digits and dashes')]);
