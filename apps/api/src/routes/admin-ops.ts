// Back-office operations: M-Pesa balance and daily reconciliation, Safaricom
// status checks, player profile (notes, tags, linked accounts, timeline),
// support inbox, bonus campaigns and promo codes, and risk. Permissions are
// enforced centrally by path (see packages/shared/roles.ts).
//
// Also the player side of support and promo codes.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context.ts';
import { parse } from '../lib/validate.ts';
import { resetUsername } from '../services/usernames.ts';
import { requireUser } from '../lib/http.ts';
import { safeEqual } from './private.ts';
import { config } from '../config.ts';
import { notFound } from '../lib/errors.ts';
import { adminRoleOf, getActiveUser } from '../services/users.ts';
import { forwarderHealth, type HealthItem } from '../services/admin-alerts.ts';
import { can } from '../../../../packages/shared/roles.ts';
import { handleCheckResult, latestBalance, reconciliation, requestBalance, requestStatus, type CheckResult } from '../services/mpesa-checks.ts';
import { addNote, allTags, linkedAccounts, listNotes, setTags, tagsOf, timeline } from '../services/players.ts';
import { createTicket, getTicket, inbox, myTickets, playerReply, setTicketStatus, staffReply, SUPPORT_TOPICS, unreadReplies } from '../services/support.ts';
import { createPromoCode, listCampaigns, listPromoCodes, previewSegment, redeemPromoCode, runCampaign, stopPromoCode, type Segment } from '../services/campaigns.ts';
import { markBigBetSeen, riskSummary } from '../services/risk.ts';
import { ingestPastedSms, ingestSms, recentSms } from '../services/sms-deposits.ts';
import { moveDeposit } from '../services/paybill.ts';
import { claimDeposit, claimsToReview, myClaims, rejectClaim } from '../services/deposit-claims.ts';
import { applyStatement, previewStatement } from '../services/statement-import.ts';
import { cancelWithdrawal, claimNext, payoutReport, claimPayout, dismissSent, linkSent, markPayoutSent, myPendingWithdrawals, myWithdrawals, payoutQueue, recentlySent, refundPayout, releasePayout, sendWithdrawalMessage } from '../services/payout-queue.ts';
import { balance } from '../services/wallet.ts';
import { one } from '../db.ts';

const idParam = z.object({ id: z.coerce.number().int().positive() });
const text = (max: number) => z.string().trim().min(1, 'Write something').max(max);
const segment: z.ZodType<Segment> = z.discriminatedUnion('type', [
  z.object({ type: z.literal('all') }),
  z.object({ type: z.literal('deposited'), days: z.number().int().min(1).max(365) }),
  z.object({ type: z.literal('inactive'), days: z.number().int().min(1).max(365) }),
  z.object({ type: z.literal('never_deposited') }),
  z.object({ type: z.literal('tag'), tag: z.string().trim().min(2).max(24) }),
]);
const bonus = {
  amountKes: z.number().int().min(10).max(10_000),
  minOdds: z.number().min(1.01).max(100),
  daysValid: z.number().int().min(1).max(60),
};

export function adminOpsRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;
  const me = (req: Parameters<typeof requireUser>[0]) => requireUser(req);

  // ---------- M-Pesa balance & reconciliation ----------
  app.get('/admin/mpesa/balance', async () => ({ ...latestBalance(db), available: !!ctx.payments.accountBalance }));
  app.post('/admin/mpesa/balance', { config: { rateLimit: { max: 6, timeWindow: '1 minute' } } }, async (req) => {
    await requestBalance(db, ctx.payments, await me(req));
    return { ok: true };
  });
  app.get('/admin/reconciliation', async (req) => {
    const today = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
    const q = parse(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).default(today) }), req.query);
    return reconciliation(db, q.date);
  });

  // ---------- Ask Safaricom about a stuck withdrawal ----------
  app.post('/admin/withdrawals/:id/check', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    const { id } = parse(idParam, req.params);
    await requestStatus(db, ctx.payments, id, await me(req));
    return { ok: true };
  });

  // Safaricom's answers (server to server; the secret path segment authenticates).
  for (const kind of ['result', 'timeout'] as const) {
    app.post(`/payments/mpesa/check-${kind}/:secret/:id`, async (req) => {
      const { secret, id } = parse(z.object({ secret: z.string().max(200), id: z.coerce.number().int().positive() }), req.params);
      if (!safeEqual(secret, config.mpesaCallbackSecret)) throw notFound();
      handleCheckResult(db, id, (req.body ?? {}) as CheckResult, kind === 'timeout');
      return { ResultCode: 0, ResultDesc: 'Accepted' };
    });
  }

  // ---------- Plan B: deposits read from the business phone's M-PESA SMS ----------
  // The phone's SMS forwarder posts here. JSON like {"from": "MPESA", "text": "..."} (common
  // field names accepted), or the raw text with ?from=MPESA. Always answers 200 once the secret
  // is right, so the forwarder doesn't retry messages we chose to drop.
  app.post('/payments/sms/:secret', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req) => {
    const { secret } = parse(z.object({ secret: z.string().max(200) }), req.params);
    if (!config.smsWebhookSecret || config.smsWebhookSecret.length < 16 || !safeEqual(secret, config.smsWebhookSecret)) throw notFound();
    const b = req.body;
    const q = (req.query ?? {}) as Record<string, unknown>;
    const pick = (o: unknown, keys: string[]) => {
      if (!o || typeof o !== 'object') return null;
      for (const k of keys) {
        const v = (o as Record<string, unknown>)[k];
        if (typeof v === 'string' && v.trim()) return v;
      }
      return null;
    };
    const body = typeof b === 'string' ? b : pick(b, ['text', 'message', 'body', 'msg', 'content', 'sms']);
    const sender = pick(b, ['from', 'sender', 'number', 'address', 'phone']) ?? pick(q, ['from', 'sender']);
    if (!body) return { ok: false, status: 'unreadable', message: 'No message text in the request' };
    // Which business line (phone) sent it: {"line": "A"} in the JSON or ?line=A on the address.
    const line = pick(b, ['line']) ?? pick(q, ['line']);
    const r = ingestSms(db, { sender, body: body.slice(0, 2000), source: 'phone', ip: req.ip, line });
    return { ok: true, ...r };
  });
  app.get('/admin/sms-deposits', async () => ({ ...recentSms(db), configured: config.smsWebhookSecret.length >= 16 }));

  // Banners at the top of Admin: things quietly broken that this admin's role can fix.
  app.get('/admin/health', async (req) => {
    const role = adminRoleOf(getActiveUser(db, await me(req)));
    const items: HealthItem[] = [forwarderHealth(db), ctx.feed?.creditsHealth() ?? null].filter((x): x is HealthItem => !!x && can(role, x.need));
    return { items };
  });
  app.post('/admin/sms-deposits', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req) => {
    const b = parse(z.object({ text: z.string().trim().min(20, 'Paste the whole M-PESA message').max(2000) }), req.body);
    return ingestPastedSms(db, await me(req), b.text, req.ip);
  });

  // A Paybill / SMS deposit credited to the wrong player: move it (only while unused).
  app.post('/admin/payments/:id/move', async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ phone: z.string().trim().min(9).max(15), reason: z.string().trim().min(3, 'Give a reason (3+ characters)').max(200) }), req.body);
    return moveDeposit(db, id, b.phone, b.reason, await me(req), req.ip);
  });

  // ---------- Withdrawals paid by hand from the business phone ----------
  app.get('/admin/withdrawals/queue', async () => ({ ...payoutQueue(db), sent: recentlySent(db) }));
  app.post('/admin/withdrawals/:id/sending', async (req) => claimPayout(db, parse(idParam, req.params).id, await me(req)));
  app.post('/admin/withdrawals/:id/release', async (req) => {
    releasePayout(db, parse(idParam, req.params).id, await me(req));
    return { ok: true };
  });
  app.post('/admin/withdrawals/:id/sent', async (req) => {
    const b = parse(z.object({ receipt: z.string().trim().min(8).max(12) }), req.body);
    return markPayoutSent(db, parse(idParam, req.params).id, b.receipt, await me(req), req.ip);
  });
  app.post('/admin/withdrawals/:id/refund', async (req) => {
    const b = parse(z.object({ reason: z.string().trim().min(3, 'Give a reason (3+ characters)').max(200) }), req.body);
    refundPayout(db, parse(idParam, req.params).id, await me(req), b.reason, req.ip);
    return { ok: true };
  });
  // "Send EchoStake message": texts the player that their withdrawal went out (after the M-PESA SMS).
  app.post('/admin/withdrawals/:id/message', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req) =>
    sendWithdrawalMessage(db, ctx.sms, parse(idParam, req.params).id, await me(req), req.ip));
  app.post('/admin/withdrawals/sent-sms/:id/link', async (req) => {
    const b = parse(z.object({ paymentId: z.number().int().positive() }), req.body);
    return linkSent(db, parse(idParam, req.params).id, b.paymentId, await me(req), req.ip);
  });
  app.post('/admin/withdrawals/sent-sms/:id/dismiss', async (req) => {
    dismissSent(db, parse(idParam, req.params).id, await me(req), req.ip);
    return { ok: true };
  });
  // Player side: what's waiting, and cancelling before anyone starts sending.
  app.get('/wallet/withdrawals/pending', async (req) => myPendingWithdrawals(db, await me(req)));
  // The withdrawal tracker: on the way, plus the last 30 days, step by step.
  app.get('/wallet/withdrawals/track', async (req) => myWithdrawals(db, await me(req)));
  app.post('/wallet/withdrawals/:id/cancel', async (req) => {
    const userId = await me(req);
    const r = cancelWithdrawal(db, userId, parse(idParam, req.params).id, req.ip);
    return { ...r, balance: balance(db, userId) };
  });

  // ---------- "Send next", payout report ----------
  app.post('/admin/withdrawals/next', async (req) => ({ next: claimNext(db, await me(req)) }));
  app.get('/admin/withdrawals/report', async (req) => {
    const today = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
    const q = parse(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).default(today) }), req.query);
    return payoutReport(db, q.date);
  });

  // ---------- "I've paid" claims ----------
  app.post('/wallet/deposits/claim', { config: { rateLimit: { max: 10, timeWindow: '10 minutes' } } }, async (req) => {
    const b = parse(z.object({ code: z.string().trim().min(6).max(20) }), req.body);
    return { claim: claimDeposit(db, await me(req), b.code, req.ip), balance: balance(db, await me(req)) };
  });
  app.get('/wallet/deposits/claims', async (req) => ({ claims: myClaims(db, await me(req)) }));
  app.get('/admin/payments/claims', async () => ({ claims: claimsToReview(db) }));
  app.post('/admin/payments/claims/:id/reject', async (req) => {
    const b = parse(z.object({ reason: z.string().trim().min(3, 'Give a reason (3+ characters)').max(200) }), req.body);
    rejectClaim(db, parse(idParam, req.params).id, await me(req), b.reason, req.ip);
    return { ok: true };
  });

  // ---------- M-PESA statement import (catches payments whose SMS never came) ----------
  const statementBody = z.object({ csv: z.string().min(20, 'The file is empty').max(5_000_000) });
  app.post('/admin/payments/statement/preview', { bodyLimit: 6 * 1024 * 1024 }, async (req) => previewStatement(db, parse(statementBody, req.body).csv));
  app.post('/admin/payments/statement/apply', { bodyLimit: 6 * 1024 * 1024 }, async (req) => applyStatement(db, parse(statementBody, req.body).csv, await me(req), req.ip));

  // ---------- Player profile ----------
  app.get('/admin/users/:id/profile', async (req) => {
    const { id } = parse(idParam, req.params);
    const u = one(db, 'SELECT tags FROM users WHERE id = ?', id);
    if (!u) throw notFound('Player not found');
    return { tags: tagsOf(u.tags), notes: listNotes(db, id), linked: linkedAccounts(db, id), timeline: timeline(db, id), knownTags: allTags(db).slice(0, 30) };
  });
  app.post('/admin/users/:id/notes', async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ body: text(1000) }), req.body);
    return addNote(db, await me(req), id, b.body);
  });
  app.put('/admin/users/:id/tags', async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ tags: z.array(z.string().max(40)).max(20) }), req.body);
    return { tags: setTags(db, await me(req), id, b.tags, req.ip) };
  });

  app.post('/admin/users/:id/username/reset', async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ reason: text(200).refine((r) => r.trim().length >= 3, 'Give a reason (3+ characters)') }), req.body);
    resetUsername(db, id, await me(req), b.reason, req.ip);
    return { ok: true };
  });

  // ---------- Support inbox (staff) ----------
  app.get('/admin/support', async (req) => {
    const q = parse(z.object({ status: z.enum(['open', 'answered', 'closed', 'all']).default('open') }), req.query);
    return inbox(db, q.status);
  });
  app.get('/admin/support/:id', async (req) => ({ ticket: getTicket(db, parse(idParam, req.params).id) }));
  app.post('/admin/support/:id/reply', async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ body: text(4000), close: z.boolean().default(false) }), req.body);
    return { ticket: staffReply(db, await me(req), id, b.body, b.close) };
  });
  app.post('/admin/support/:id/status', async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ status: z.enum(['open', 'closed']) }), req.body);
    return { ticket: setTicketStatus(db, id, b.status) };
  });

  // ---------- Support (player) ----------
  app.get('/support/tickets', async (req) => {
    const userId = await me(req);
    return { tickets: myTickets(db, userId), unread: unreadReplies(db, userId) };
  });
  app.post('/support/tickets', { config: { rateLimit: { max: 5, timeWindow: '10 minutes' } } }, async (req) => {
    const userId = await me(req);
    getActiveUser(db, userId);
    const b = parse(z.object({ subject: z.string().trim().min(3, 'Add a short subject').max(120), topic: z.enum(SUPPORT_TOPICS).default('other'), body: text(4000) }), req.body);
    return { ticket: createTicket(db, userId, b) };
  });
  app.get('/support/tickets/:id', async (req) => ({ ticket: getTicket(db, parse(idParam, req.params).id, await me(req)) }));
  app.post('/support/tickets/:id/reply', { config: { rateLimit: { max: 20, timeWindow: '10 minutes' } } }, async (req) => {
    const userId = await me(req);
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ body: text(4000) }), req.body);
    return { ticket: playerReply(db, userId, id, b.body) };
  });

  // ---------- Campaigns & promo codes ----------
  app.get('/admin/campaigns', async () => ({ campaigns: listCampaigns(db), tags: allTags(db) }));
  app.post('/admin/campaigns/preview', async (req) => previewSegment(db, parse(z.object({ segment }), req.body).segment));
  app.post('/admin/campaigns', async (req) => {
    const b = parse(z.object({ name: z.string().trim().min(3).max(80), segment, ...bonus, message: z.string().trim().max(160).optional() }), req.body);
    return runCampaign(db, await me(req), b, req.ip);
  });
  app.get('/admin/promo-codes', async () => ({ codes: listPromoCodes(db) }));
  app.post('/admin/promo-codes', async (req) => {
    const b = parse(z.object({ code: z.string().trim().min(4).max(20), ...bonus, maxUses: z.number().int().min(1).max(1_000_000), expiresInDays: z.number().int().min(1).max(365) }), req.body);
    return createPromoCode(db, await me(req), b, req.ip);
  });
  app.post('/admin/promo-codes/:id/stop', async (req) => {
    stopPromoCode(db, await me(req), parse(idParam, req.params).id, req.ip);
    return { ok: true };
  });
  app.post('/me/promo-code', { config: { rateLimit: { max: 10, timeWindow: '10 minutes' } } }, async (req) => {
    const b = parse(z.object({ code: z.string().trim().min(2).max(30) }), req.body);
    return redeemPromoCode(db, await me(req), b.code, req.ip);
  });

  // ---------- Risk ----------
  app.get('/admin/risk', async () => riskSummary(db));
  app.post('/admin/risk/bets/:id/seen', async (req) => {
    markBigBetSeen(db, await me(req), parse(idParam, req.params).id);
    return { ok: true };
  });
}
