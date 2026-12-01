import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context.ts';
import { parse } from '../lib/validate.ts';
import { forbidden, notFound } from '../lib/errors.ts';
import { clearRefreshCookie, requireUser } from '../lib/http.ts';
import { config } from '../config.ts';
import { one, run } from '../db.ts';
import { acceptCashout, createShare, getBet, listBets, placeBet } from '../services/bets.ts';
import { listFreeBets, referralSummary } from '../services/bonuses.ts';
import { answer } from '../services/assistant.ts';
import { getPrefs, pushDeviceCount, setPrefs, subscribe, unsubscribe, vapidKeys } from '../services/push.ts';
import { placeJackpotBet } from '../services/jackpots.ts';
import { balance, transactions } from '../services/wallet.ts';
import { audit, getActiveUser, profile } from '../services/users.ts';
import { changePassword, deleteAccount } from '../services/auth.ts';
import { userStats } from '../services/stats.ts';
import { addFavorite, feed, listFavorites, removeFavorite } from '../services/favorites.ts';
import { listNotifications, markRead, unreadCount } from '../services/notifications.ts';
import {
  getPayment, handleB2CResult, handleB2CTimeout, handleStkCallback, initiateDeposit, initiateWithdrawal, listPayments, simulateStkResponse,
  type B2CResult, type StkCallback,
} from '../services/payments.ts';
import { normalizeKenyanPhone } from '../../../../packages/shared/phone.ts';
import { toCents } from '../../../../packages/shared/money.ts';
import { timingSafeEqual } from 'node:crypto';

const idParam = z.object({ id: z.coerce.number().int().positive() });
const idempotencyKey = z.string().min(8).max(64).regex(/^[A-Za-z0-9_-]+$/);
const page = z.object({ page: z.coerce.number().int().min(1).max(1000).default(1) });

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function privateRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;

  // ---- Account ----
  app.get('/me', async (req) => ({ user: profile(db, await requireUser(req)) }));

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
      z.object({ pushBets: z.boolean(), pushMatches: z.boolean(), pushPromos: z.boolean(), smsWins: z.boolean() }).partial(),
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
    if (!ctx.payments.simulated) throw notFound();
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
