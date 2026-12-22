import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context.ts';
import { parse } from '../lib/validate.ts';
import { forbidden, notFound } from '../lib/errors.ts';
import { clearRefreshCookie, requireUser } from '../lib/http.ts';
import { badgeHolders, badgesFor, buyVip, findForBadges, setBadges, vipStatus } from '../services/badges.ts';
import { config } from '../config.ts';
import { one, run } from '../db.ts';
import { acceptCashout, createShare, getBet, listBets, placeBet, shareBet } from '../services/bets.ts';
import { listFreeBets, referralSummary } from '../services/bonuses.ts';
import { answer } from '../services/assistant.ts';
import { tournament } from '../services/tournament.ts';
import { Casino } from '../services/casino.ts';
import { Ludo, LUDO_LIMITS } from '../services/ludo.ts';
import { getSettings } from '../services/settings.ts';
import { statementCsv, statementData, statementPdf } from '../services/statement.ts';
import { confirmC2B, validateC2B, type C2BPayload } from '../services/paybill.ts';
import { getPrefs, pushDeviceCount, setPrefs, subscribe, unsubscribe, vapidKeys } from '../services/push.ts';
import { placeJackpotBet } from '../services/jackpots.ts';
import { AUTO_BET_PICKS, getAutoBet, previewAutoBet, renewAutoBet, setAutoBet, stopAutoBet } from '../services/autobet.ts';
import { balance, transactions } from '../services/wallet.ts';
import { audit, getActiveUser, profile } from '../services/users.ts';
import { deletePhoto, getPhoto, savePhoto, setAvatar } from '../services/avatars.ts';
import { checkUsername, setUsername } from '../services/usernames.ts';
import { changePassword, deleteAccount, disableTotp, enableTotp, startTotpSetup, totpStatus } from '../services/auth.ts';
import { userStats } from '../services/stats.ts';
import { addFavorite, feed, listFavorites, removeFavorite } from '../services/favorites.ts';
import { listNotifications, markRead, unreadCount } from '../services/notifications.ts';
import {
  getPayment, handleB2CResult, handleB2CTimeout, handleStkCallback, initiateDeposit, initiateWithdrawal, listPayments, simulateStkResponse, simulatorLocked,
  type B2CResult, type StkCallback,
} from '../services/payments.ts';
import { normalizeKenyanPhone } from '../../../../packages/shared/phone.ts';
import { toCents } from '../../../../packages/shared/money.ts';
import { timingSafeEqual } from 'node:crypto';

const idParam = z.object({ id: z.coerce.number().int().positive() });
const idempotencyKey = z.string().min(8).max(64).regex(/^[A-Za-z0-9_-]+$/);
const page = z.object({ page: z.coerce.number().int().min(1).max(1000).default(1) });

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function privateRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;

  // ---- Account ----
  // ---- Badges: VIP (gold crown, monthly from the wallet) and the blue tick ----
  app.get('/badges', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req) => {
    const { ids } = parse(z.object({ ids: z.string().max(2400) }), req.query);
    return { badges: badgesFor(db, ids.split(',').map(Number)) };
  });
  app.get('/vip', async (req) => vipStatus(db, await requireUser(req)));
  app.post('/vip/subscribe', { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (req) => buyVip(db, await requireUser(req), req.ip));
  // CEO only: give or remove badges, and see who has them.
  app.get('/admin/badges', async (req) => ({ holders: badgeHolders(db, await requireUser(req)) }));
  app.get('/admin/badges/find', async (req) => ({ players: findForBadges(db, await requireUser(req), parse(z.object({ q: z.string().max(30) }), req.query).q) }));
  app.put('/admin/badges/:id', async (req) => {
    const target = parse(z.object({ id: z.coerce.number().int().positive() }), req.params).id;
    const b = parse(z.object({ vipDays: z.number().int().min(0).max(3650).optional(), verified: z.boolean().optional() }), req.body);
    return { badges: setBadges(db, await requireUser(req), target, b, req.ip) };
  });

  app.get('/me', async (req) => ({ user: profile(db, await requireUser(req)) }));

  // ---- Username: shown to other players instead of the masked number ----
  app.get('/me/username/check', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req) => {
    const userId = await requireUser(req);
    return checkUsername(db, userId, parse(z.object({ name: z.string().max(40) }), req.query).name);
  });
  app.put('/me/username', { config: { rateLimit: { max: 10, timeWindow: '1 hour' } } }, async (req) => {
    const userId = await requireUser(req);
    setUsername(db, userId, parse(z.object({ username: z.string().max(40) }), req.body).username, req.ip);
    return { user: profile(db, userId) };
  });

  // ---- Profile picture: a built-in avatar (public) and an optional private photo ----
  app.put('/me/avatar', async (req) => {
    const userId = await requireUser(req);
    setAvatar(db, userId, parse(z.object({ avatar: z.string().max(8) }), req.body).avatar);
    return { user: profile(db, userId) };
  });
  app.put('/me/photo', { bodyLimit: 400 * 1024, config: { rateLimit: { max: 20, timeWindow: '1 hour' } } }, async (req) => {
    const userId = await requireUser(req);
    savePhoto(db, userId, parse(z.object({ data: z.string().min(16).max(380_000) }), req.body).data, req.ip);
    return { user: profile(db, userId) };
  });
  app.get('/me/photo', async (req, reply) => {
    const p = getPhoto(db, await requireUser(req));
    reply.header('cache-control', 'private, no-store').header('x-content-type-options', 'nosniff').type(p.mime);
    return reply.send(Buffer.from(p.data));
  });
  app.delete('/me/photo', async (req) => {
    const userId = await requireUser(req);
    deletePhoto(db, userId, req.ip);
    return { user: profile(db, userId) };
  });

  // ---- Two-step login ----
  const sixDigits = z.string().regex(/^\d{6}$/, 'Enter the 6-digit code');
  app.get('/me/2fa', async (req) => totpStatus(db, await requireUser(req)));
  app.post('/me/2fa/setup', async (req) => startTotpSetup(db, await requireUser(req)));
  app.post('/me/2fa/enable', async (req) => {
    const userId = await requireUser(req);
    const b = parse(z.object({ code: sixDigits }), req.body);
    return enableTotp(db, userId, b.code, req.ip);
  });
  app.post('/me/2fa/disable', async (req) => {
    const userId = await requireUser(req);
    const b = parse(z.object({ password: z.string().min(1).max(128), code: sixDigits }), req.body);
    return disableTotp(db, userId, b.password, b.code, req.ip);
  });

  // ---- Help assistant (guests welcome; logged-in players get account answers) ----
  app.post('/assistant', async (req) => {
    const b = parse(z.object({ message: z.string().trim().min(1).max(300), lang: z.enum(['en', 'sw']).default('en') }), req.body);
    // An expired token gets a 401 so the client refreshes and retries; no token means guest.
    const userId = req.headers.authorization ? await requireUser(req) : null;
    return { reply: answer(db, { message: b.message, userId, lang: b.lang }) };
  });

  // ---- Favourites, feed & notifications ----
  const favBody = z.object({ kind: z.enum(['team', 'competition']), id: z.number().int().positive() });

  app.get('/me/favorites', async (req) => listFavorites(db, await requireUser(req)));

  app.post('/me/favorites', async (req) => {
    const userId = await requireUser(req);
    getActiveUser(db, userId);
    const b = parse(favBody, req.body);
    addFavorite(db, userId, b.kind, b.id);
    return listFavorites(db, userId);
  });

  app.delete('/me/favorites/:kind/:id', async (req) => {
    const userId = await requireUser(req);
    const p = parse(z.object({ kind: z.enum(['team', 'competition']), id: z.coerce.number().int().positive() }), req.params);
    removeFavorite(db, userId, p.kind, p.id);
    return listFavorites(db, userId);
  });

  app.get('/me/feed', async (req) => feed(db, await requireUser(req)));

  app.get('/notifications', async (req) => {
    const userId = await requireUser(req);
    return listNotifications(db, userId, parse(page, req.query).page);
  });

  app.get('/notifications/unread', async (req) => ({ count: unreadCount(db, await requireUser(req)) }));

  app.post('/notifications/read', async (req) => {
    const userId = await requireUser(req);
    const { ids } = parse(z.object({ ids: z.array(z.number().int().positive()).max(100).optional() }), req.body);
    return { unread: markRead(db, userId, ids ?? null) };
  });

  app.get('/me/stats', async (req) => {
    const userId = await requireUser(req);
    getActiveUser(db, userId);
    return userStats(db, userId);
  });

  app.post('/me/password', async (req) => {
    const userId = await requireUser(req);
    const body = parse(z.object({ current: z.string().min(1), next: z.string().min(8, 'Password must be at least 8 characters').max(128) }), req.body);
    await changePassword(db, userId, body.current, body.next, req.ip);
    return { ok: true };
  });

  app.post('/me/limits', async (req) => {
    const userId = await requireUser(req);
    const body = parse(z.object({ dailyDepositLimit: z.number().int().min(10).max(1_000_000).nullable() }), req.body);
    run(db, 'UPDATE users SET daily_deposit_limit = ? WHERE id = ?', body.dailyDepositLimit == null ? null : toCents(body.dailyDepositLimit), userId);
    audit(db, userId, 'deposit_limit_set', body, req.ip);
    return { user: profile(db, userId) };
  });

  // ---- Auto Bet: the player's own rule that places single bets for them, with hard limits ----
  const autoBetRule = z.object({
    pick: z.enum(AUTO_BET_PICKS),
    line: z.number().nullable().default(null),
    sport: z.string().max(40).nullable().default(null),
    competitions: z.array(z.string().max(80)).max(30).default([]),
    minOdds: z.number(),
    maxOdds: z.number(),
    stakeKes: z.number().int(),
    maxBetsPerDay: z.number().int(),
    dailyLossLimitKes: z.number().int(),
    minutesBefore: z.number().int(),
  });
  app.get('/me/auto-bet', async (req) => getAutoBet(db, await requireUser(req)));
  // what a rule would bet in the next 24 hours (nothing is placed)
  app.post('/me/auto-bet/preview', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req) => {
    await requireUser(req);
    return previewAutoBet(db, parse(autoBetRule, req.body));
  });
  app.post('/me/auto-bet/renew', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const userId = await requireUser(req);
    const r = renewAutoBet(db, userId);
    audit(db, userId, 'auto_bet_renewed', {}, req.ip);
    return r;
  });
  app.put('/me/auto-bet', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    const userId = await requireUser(req);
    const rule = parse(autoBetRule, req.body);
    const r = setAutoBet(db, userId, rule);
    audit(db, userId, 'auto_bet_on', rule, req.ip);
    return r;
  });
  app.delete('/me/auto-bet', async (req) => {
    const userId = await requireUser(req);
    audit(db, userId, 'auto_bet_off', {}, req.ip);
    return stopAutoBet(db, userId, 'player');
  });

  app.post('/me/break', async (req) => {
    const userId = await requireUser(req);
    const body = parse(z.object({ days: z.union([z.literal(1), z.literal(7), z.literal(30), z.literal(90), z.literal(180)]) }), req.body);
    const user = getActiveUser(db, userId);
    const until = Math.max(user.excluded_until ?? 0, Date.now() + body.days * 86_400_000);
    run(db, 'UPDATE users SET excluded_until = ? WHERE id = ?', until, userId);
    audit(db, userId, 'self_exclusion', body, req.ip);
    return { user: profile(db, userId) };
  });

  app.post('/me/delete', async (req, reply) => {
    const userId = await requireUser(req);
    const body = parse(z.object({ password: z.string().min(1), confirm: z.literal('DELETE', { message: 'Type DELETE to confirm' }) }), req.body);
    await deleteAccount(db, userId, body.password, balance(db, userId), req.ip);
    clearRefreshCookie(reply);
    return { ok: true };
  });

  // ---- Bets ----
  app.post('/bets', async (req, reply) => {
    const userId = await requireUser(req);
    const body = parse(
      z.object({
        selections: z.array(z.object({ outcomeId: z.number().int().positive(), odds: z.number().positive() })).min(1).max(30),
        stake: z.number().positive().max(1_000_000).refine((v) => Math.abs(Math.round(v * 100) - v * 100) < 1e-6, 'At most 2 decimal places'),
        acceptOddsChanges: z.boolean().default(false),
        idempotencyKey,
        freeBetId: z.number().int().positive().nullable().optional(),
        builder: z.boolean().optional(),
        builderOdds: z.number().positive().nullable().optional(),
      }),
      req.body,
    );
    const r = placeBet(db, userId, body);
    reply.code(r.duplicate ? 200 : 201);
    return { bet: r.bet, balance: balance(db, userId) };
  });

  app.get('/bets', async (req) => {
    const userId = await requireUser(req);
    const q = parse(page.extend({ status: z.enum(['open', 'settled', 'all']).default('all') }), req.query);
    return { bets: listBets(db, userId, q.status, q.page, 20) };
  });

  app.get('/bets/:id', async (req) => {
    const userId = await requireUser(req);
    return { bet: getBet(db, userId, parse(idParam, req.params).id) };
  });

  // A code (and link) for a placed bet, so friends can load the same selections.
  app.post('/bets/:id/share', async (req) => {
    const userId = await requireUser(req);
    return { code: shareBet(db, userId, parse(idParam, req.params).id) };
  });

  app.post('/bets/:id/cashout', async (req) => {
    const userId = await requireUser(req);
    const { id } = parse(idParam, req.params);
    const { expectedPayout, fraction } = parse(
      z.object({ expectedPayout: z.number().int().positive(), fraction: z.number().min(0.1).max(1).default(1) }),
      req.body,
    );
    return { bet: acceptCashout(db, userId, id, expectedPayout, Date.now(), fraction), balance: balance(db, userId) };
  });

  // ---- Bonuses & referrals ----
  app.get('/bonuses', async (req) => listFreeBets(db, await requireUser(req)));
  app.get('/referrals', async (req) => referralSummary(db, await requireUser(req)));

  // ---- Alerts: push devices and SMS ----
  app.get('/alerts', async (req) => {
    const userId = await requireUser(req);
    return { prefs: getPrefs(db, userId), devices: pushDeviceCount(db, userId), publicKey: vapidKeys(db).publicKey };
  });
  app.put('/alerts', async (req) => {
    const userId = await requireUser(req);
    const patch = parse(
      z.object({ pushBets: z.boolean(), pushMatches: z.boolean(), pushPromos: z.boolean(), smsWins: z.boolean(), pushChat: z.boolean(), pushChatPreview: z.boolean() }).partial(),
      req.body,
    );
    return { prefs: setPrefs(db, userId, patch) };
  });
  app.post('/push/subscribe', async (req) => {
    const userId = await requireUser(req);
    const sub = parse(
      z.object({ endpoint: z.string().url().max(1000).startsWith('https://'), keys: z.object({ p256dh: z.string().min(10).max(200), auth: z.string().min(8).max(100) }) }),
      req.body,
    );
    subscribe(db, userId, sub);
    return { devices: pushDeviceCount(db, userId) };
  });
  app.post('/push/unsubscribe', async (req) => {
    const userId = await requireUser(req);
    const { endpoint } = parse(z.object({ endpoint: z.string().max(1000) }), req.body);
    unsubscribe(db, userId, endpoint);
    return { devices: pushDeviceCount(db, userId) };
  });

  // ---- Live stream (provider embed), for signed-in players with a funded account ----
  app.get('/matches/:id/stream', async (req) => {
    const userId = await requireUser(req);
    const { id } = parse(idParam, req.params);
    const m = one(db, 'SELECT stream_url, status FROM matches WHERE id = ?', id);
    if (!m?.stream_url || m.status === 'finished') throw notFound('No stream for this match');
    const recentBet = one(db, 'SELECT 1 FROM bets WHERE user_id = ? AND created_at >= ?', userId, Date.now() - 86_400_000);
    if (balance(db, userId) <= 0 && !recentBet) throw forbidden('STREAM_FUNDED_ONLY', 'Streams are available to players with a funded account or a bet in the last 24 hours.');
    return { url: m.stream_url };
  });

  app.post('/share', async (req) => {
    const { outcomeIds } = parse(z.object({ outcomeIds: z.array(z.number().int().positive()).min(1).max(30) }), req.body);
    return { code: createShare(db, [...new Set(outcomeIds)]) };
  });

  app.post('/jackpots/:id/bets', async (req, reply) => {
    const userId = await requireUser(req);
    const { id } = parse(idParam, req.params);
    const body = parse(
      z.object({ picks: z.array(z.object({ matchId: z.number().int().positive(), pick: z.enum(['1', 'X', '2']) })).min(1).max(30), idempotencyKey }),
      req.body,
    );
    const betId = placeJackpotBet(db, userId, id, body.picks, body.idempotencyKey);
    reply.code(201);
    return { bet: getBet(db, userId, betId), balance: balance(db, userId) };
  });

  // ---- Wallet ----
  app.get('/wallet', async (req) => {
    const userId = await requireUser(req);
    return { balance: balance(db, userId), payments: listPayments(db, userId) };
  });

  app.get('/wallet/transactions', async (req) => {
    const userId = await requireUser(req);
    return transactions(db, userId, parse(page, req.query).page, 25);
  });

  app.post('/wallet/deposits', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const userId = await requireUser(req);
    const body = parse(z.object({ amount: z.number().int('Whole shillings only'), phone: z.string().optional() }), req.body);
    const user = getActiveUser(db, userId);
    const phone = body.phone ? normalizeKenyanPhone(body.phone) : user.phone;
    if (!phone) throw forbidden('INVALID_PHONE', 'Enter a valid M-Pesa number');
    reply.code(202);
    return { payment: await initiateDeposit(db, ctx.payments, userId, body.amount, phone, req.ip) };
  });

  app.post('/wallet/withdrawals', { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (req, reply) => {
    const userId = await requireUser(req);
    const body = parse(z.object({ amount: z.number().int('Whole shillings only') }), req.body);
    reply.code(202);
    return { payment: await initiateWithdrawal(db, ctx.payments, userId, body.amount, req.ip), balance: balance(db, userId) };
  });

  app.get('/wallet/payments/:id', async (req) => {
    const userId = await requireUser(req);
    return { payment: getPayment(db, userId, parse(idParam, req.params).id), balance: balance(db, userId) };
  });

  // Simulator only: stands in for the customer answering the STK prompt on their phone.
  app.post('/payments/simulator/stk/:ref', async (req) => {
    if (!ctx.payments.simulated || simulatorLocked()) throw notFound();
    const userId = await requireUser(req);
    const { ref } = parse(z.object({ ref: z.string().max(80) }), req.params);
    const { approve } = parse(z.object({ approve: z.boolean() }), req.body);
    return { payment: simulateStkResponse(db, userId, ref, approve), balance: balance(db, userId) };
  });

  // Daraja callbacks (server-to-server). The secret path segment authenticates the caller;
  // production should also restrict by Safaricom source IPs.
  app.post('/payments/mpesa/stk-callback/:secret', async (req) => {
    const { secret } = parse(z.object({ secret: z.string().max(200) }), req.params);
    if (!safeEqual(secret, config.mpesaCallbackSecret)) throw notFound();
    handleStkCallback(db, req.body as StkCallback);
    return { ResultCode: 0, ResultDesc: 'Accepted' };
  });

  // Paybill (C2B): Safaricom confirms payments players made from the M-Pesa menu.
  app.post('/payments/paybill/validate/:secret', async (req) => {
    const { secret } = parse(z.object({ secret: z.string().max(200) }), req.params);
    if (!safeEqual(secret, config.mpesaCallbackSecret)) throw notFound();
    return validateC2B(db, (req.body ?? {}) as C2BPayload);
  });
  app.post('/payments/paybill/confirm/:secret', async (req) => {
    const { secret } = parse(z.object({ secret: z.string().max(200) }), req.params);
    if (!safeEqual(secret, config.mpesaCallbackSecret)) throw notFound();
    confirmC2B(db, (req.body ?? {}) as C2BPayload);
    return { ResultCode: 0, ResultDesc: 'Accepted' };
  });

  app.post('/payments/mpesa/b2c-result/:secret', async (req) => {
    const { secret } = parse(z.object({ secret: z.string().max(200) }), req.params);
    if (!safeEqual(secret, config.mpesaCallbackSecret)) throw notFound();
    handleB2CResult(db, req.body as B2CResult);
    return { ResultCode: 0, ResultDesc: 'Accepted' };
  });

  app.post('/payments/mpesa/b2c-timeout/:secret', async (req) => {
    const { secret } = parse(z.object({ secret: z.string().max(200) }), req.params);
    if (!safeEqual(secret, config.mpesaCallbackSecret)) throw notFound();
    handleB2CTimeout(db, req.body as { Result?: { OriginatorConversationID?: string } });
    return { ResultCode: 0, ResultDesc: 'Accepted' };
  });

  // ---- Crash ----
  const crashSlot = z.union([z.literal(0), z.literal(1)]).default(0);

  // ---- Account statement (PDF or CSV download) ----
  app.get('/me/statement', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const userId = await requireUser(req);
    const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
    const q = parse(z.object({ from: date, to: date, format: z.enum(['pdf', 'csv']).default('pdf') }), req.query);
    const d = statementData(db, userId, q.from, q.to);
    const name = `echostake-statement-${q.from}-to-${q.to}.${q.format}`;
    reply.header('content-disposition', `attachment; filename="${name}"`).header('cache-control', 'no-store');
    if (q.format === 'csv') return reply.type('text/csv; charset=utf-8').send(statementCsv(d));
    return reply.type('application/pdf').send(statementPdf(d));
  });

  // ---- Casino: dice & mines ----
  const casino = new Casino(db);
  const casinoLimit = { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } };
  const wholeKes = z.number().int('Whole shillings only');
  app.get('/casino/seed', async (req) => casino.seedInfo(await requireUser(req)));
  app.post('/casino/seed/rotate', async (req) => {
    const userId = await requireUser(req);
    const b = parse(z.object({ clientSeed: z.string().trim().regex(/^[A-Za-z0-9_-]{1,32}$/, 'Letters and numbers only (up to 32)').optional() }), req.body ?? {});
    return casino.rotateSeed(userId, b.clientSeed);
  });
  app.post('/casino/dice', casinoLimit, async (req) => {
    const userId = await requireUser(req);
    const b = parse(z.object({ stake: wholeKes, target: z.number().min(0).max(100), over: z.boolean() }), req.body);
    return casino.dice(userId, b);
  });
  app.post('/casino/twodice', casinoLimit, async (req) => {
    const userId = await requireUser(req);
    const b = parse(z.object({ stake: wholeKes, bet: z.enum(['under', 'seven', 'over', 'doubles', 'sum']), sum: z.number().int().min(2).max(12).optional() }), req.body);
    return casino.twoDice(userId, b);
  });
  app.post('/casino/wheel', casinoLimit, async (req) => {
    const userId = await requireUser(req);
    const b = parse(z.object({ stake: wholeKes, risk: z.enum(['low', 'medium', 'high']) }), req.body);
    return casino.wheel(userId, b);
  });
  app.get('/casino/mines', async (req) => ({ round: casino.activeMines(await requireUser(req)) }));
  app.post('/casino/mines/start', casinoLimit, async (req) => {
    const userId = await requireUser(req);
    const b = parse(z.object({ stake: wholeKes, mines: z.number().int() }), req.body);
    return casino.minesStart(userId, b);
  });
  app.post('/casino/mines/reveal', casinoLimit, async (req) => {
    const userId = await requireUser(req);
    const b = parse(z.object({ tile: z.number().int().min(0).max(24) }), req.body);
    return casino.minesReveal(userId, b.tile);
  });
  app.post('/casino/mines/cashout', async (req) => casino.minesCashout(await requireUser(req)));
  app.get('/casino/history', async (req) => ({ items: casino.history(await requireUser(req)) }));

  // ---- Ludo against the computer ----
  const ludo = new Ludo(db);
  app.get('/ludo', async (req) => {
    const userId = req.headers.authorization ? await requireUser(req) : null;
    const s = getSettings(db);
    return { game: userId ? ludo.active(userId) : null, config: { enabled: s.ludoEnabled, multiplier: s.ludoMultiplier, ...LUDO_LIMITS } };
  });
  app.post('/ludo/start', casinoLimit, async (req) => {
    const userId = await requireUser(req);
    const b = parse(z.object({ stake: wholeKes, mode: z.enum(['quick', 'classic']).default('quick') }), req.body);
    return ludo.start(userId, b);
  });
  app.post('/ludo/roll', casinoLimit, async (req) => ludo.rollDice(await requireUser(req)));
  app.post('/ludo/move', casinoLimit, async (req) => {
    const userId = await requireUser(req);
    const b = parse(z.object({ token: z.number().int().min(0).max(3) }), req.body);
    return ludo.moveToken(userId, b.token);
  });
  app.post('/ludo/resign', async (req) => ludo.resign(await requireUser(req)));
  app.get('/ludo/history', async (req) => ({ items: ludo.history(await requireUser(req)) }));

  // ---- Virtual football ----
  const vSel = z.object({ matchId: z.number().int().positive(), market: z.enum(['1X2', 'OU', 'GG']), pick: z.string().min(1).max(2) });
  app.post('/virtuals/bets', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    const userId = await requireUser(req);
    const b = parse(z.object({
      roundId: z.number().int().positive(),
      selections: z.array(vSel).min(1).max(8),
      stake: z.number().int('Whole shillings only'),
      idempotencyKey,
    }), req.body);
    const bet = ctx.virtuals.placeBet(userId, b);
    reply.code(201);
    return { bet, balance: balance(db, userId) };
  });
  app.get('/virtuals/bets', async (req) => ({ items: ctx.virtuals.myBets(await requireUser(req)) }));

  // Weekly tournament: open to guests; a logged-in player also sees their own rank.
  app.get('/crash/tournament', async (req) => {
    const userId = req.headers.authorization ? await requireUser(req) : null;
    return tournament(db, userId);
  });

  app.get('/crash/me', async (req) => {
    const userId = await requireUser(req);
    const bets = ctx.crash.myBets(userId);
    return { bets, bet: bets[0] ?? null, balance: balance(db, userId) };
  });

  app.get('/crash/history', async (req) => {
    const userId = await requireUser(req);
    return { items: ctx.crash.myHistory(userId) };
  });

  app.post('/crash/bets', async (req) => {
    const userId = await requireUser(req);
    const body = parse(z.object({ stake: z.number().int('Whole shillings only'), autoCashout: z.number().nullable().default(null), slot: crashSlot }), req.body);
    return { bet: ctx.crash.placeBet(userId, body.stake, body.autoCashout, body.slot), balance: balance(db, userId) };
  });

  app.post('/crash/bets/cancel', async (req) => {
    const userId = await requireUser(req);
    const body = parse(z.object({ slot: crashSlot }), req.body ?? {});
    ctx.crash.cancelBet(userId, body.slot);
    return { ok: true, balance: balance(db, userId) };
  });

  app.post('/crash/cashout', async (req) => {
    const userId = await requireUser(req);
    const body = parse(z.object({ slot: crashSlot }), req.body ?? {});
    return { bet: ctx.crash.cashout(userId, body.slot), balance: balance(db, userId) };
  });
}
