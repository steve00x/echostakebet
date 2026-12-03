// Back-office API. Every route re-checks the caller's role from the database,
// and every mutating action is written to the audit log.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context.ts';
import { all, one, run, tx } from '../db.ts';
import { parse } from '../lib/validate.ts';
import { config } from '../config.ts';
import { awardFreeBet } from '../services/bonuses.ts';
import { badRequest, conflict, notFound } from '../lib/errors.ts';
import { requireUser } from '../lib/http.ts';
import { bus } from '../lib/events.ts';
import { audit, requireAdminUser } from '../services/users.ts';
import { balance, post } from '../services/wallet.ts';
import { revokeAll } from '../services/auth.ts';
import { repriceMatch } from '../services/catalog.ts';
import { voidMatch } from '../services/bets.ts';
import { adminOverview, userStats } from '../services/stats.ts';
import { approveWithdrawal, heldWithdrawals, rejectWithdrawal, resolveStuckWithdrawal, stuckWithdrawals } from '../services/payments.ts';
import { financeReport } from '../services/finance.ts';
import { lastStatusChecks } from '../services/mpesa-checks.ts';
import { approvePayout, listPayouts, rejectPayout, sendPayout } from '../services/payouts.ts';
import { localPhone } from '../../../../packages/shared/phone.ts';
import { toCents } from '../../../../packages/shared/money.ts';

const idParam = z.object({ id: z.coerce.number().int().positive() });
const PAGE = 25;
const pageQ = z.object({ page: z.coerce.number().int().min(1).max(1000).default(1) });
const reason = z.string().trim().min(3, 'Give a reason (3+ characters)').max(200);
const FAR_FUTURE = 8_640_000_000_000; // ~year 2243

export function adminRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;

  async function admin(req: FastifyRequest) {
    const id = await requireUser(req);
    requireAdminUser(db, id);
    return id;
  }

  app.get('/admin/overview', async (req) => {
    await admin(req);
    return adminOverview(db);
  });

  app.get('/admin/finance', async (req) => {
    await admin(req);
    const q = parse(z.object({ days: z.coerce.number().int().refine((d) => [7, 30, 90].includes(d), 'Choose 7, 30 or 90 days').default(30) }), req.query);
    return financeReport(db, q.days);
  });

  // ---- Users ----
  app.get('/admin/users', async (req) => {
    await admin(req);
    const q = parse(pageQ.extend({ q: z.string().trim().max(20).optional(), status: z.enum(['all', 'suspended', 'admin']).default('all') }), req.query);
    const where = ['u.deleted_at IS NULL'];
    const params: (string | number)[] = [];
    if (q.q) {
      const digits = q.q.replace(/\D/g, '').replace(/^0/, '');
      // Phone digits, account id, or (part of) a username.
      where.push("((? != '' AND u.phone LIKE ?) OR u.id = ? OR u.username LIKE ? ESCAPE '\\')");
      params.push(digits, `%${digits}%`, Number(q.q) || -1, `%${q.q.replace(/[%_\\]/g, (c) => '\\' + c)}%`);
    }
    if (q.status === 'suspended') where.push('u.suspended_at IS NOT NULL');
    if (q.status === 'admin') where.push("u.role = 'admin'");
    const w = where.join(' AND ');
    const total = Number(one(db, `SELECT COUNT(*) AS n FROM users u WHERE ${w}`, ...params)!.n);
    const rows = all(
      db,
      `SELECT u.*, (SELECT COALESCE(SUM(amount),0) FROM ledger l WHERE l.user_id = u.id) AS balance,
              (SELECT COUNT(*) FROM bets b WHERE b.user_id = u.id) AS bets,
              (SELECT COALESCE(SUM(stake),0) FROM bets b WHERE b.user_id = u.id) AS staked
       FROM users u WHERE ${w} ORDER BY u.id DESC LIMIT ? OFFSET ?`,
      ...params, PAGE, (q.page - 1) * PAGE,
    );
    return {
      total,
      users: rows.map((u) => ({
        id: u.id, phone: localPhone(u.phone), username: u.username ?? null, role: u.role, verified: !!u.verified, suspended: !!u.suspended_at,
        balance: u.balance, bets: u.bets, staked: u.staked, createdAt: u.created_at,
      })),
    };
  });

  app.get('/admin/users/:id', async (req) => {
    await admin(req);
    const { id } = parse(idParam, req.params);
    const u = one(db, 'SELECT * FROM users WHERE id = ? AND deleted_at IS NULL', id);
    if (!u) throw notFound('User not found');
    return {
      user: {
        id: u.id, phone: localPhone(u.phone), username: u.username ?? null, role: u.role, verified: !!u.verified, createdAt: u.created_at,
        suspended: !!u.suspended_at, suspendedReason: u.suspended_reason, excludedUntil: u.excluded_until,
        dailyDepositLimit: u.daily_deposit_limit, balance: balance(db, u.id),
      },
      stats: userStats(db, u.id),
      bets: all(db, 'SELECT id, kind, stake, total_odds, potential_win, payout, status, created_at FROM bets WHERE user_id = ? ORDER BY id DESC LIMIT 15', id)
        .map((b) => ({ id: b.id, kind: b.kind, stake: b.stake, totalOdds: b.total_odds, potentialWin: b.potential_win, payout: b.payout, status: b.status, createdAt: b.created_at })),
      payments: all(db, 'SELECT id, direction, amount, status, receipt, created_at FROM payments WHERE user_id = ? ORDER BY id DESC LIMIT 15', id)
        .map((p) => ({ id: p.id, direction: p.direction, amount: p.amount, status: p.status, receipt: p.receipt, createdAt: p.created_at })),
      audit: all(db, 'SELECT action, detail, ip, created_at FROM audit_log WHERE user_id = ? ORDER BY id DESC LIMIT 20', id)
        .map((a) => ({ action: a.action, detail: a.detail, ip: a.ip, createdAt: a.created_at })),
    };
  });

  app.post('/admin/users/:id/suspend', async (req) => {
    const adminId = await admin(req);
    const { id } = parse(idParam, req.params);
    const body = parse(z.object({ suspended: z.boolean(), reason }), req.body);
    if (id === adminId) throw badRequest('SELF', 'You cannot suspend your own account');
    const u = one(db, 'SELECT id FROM users WHERE id = ? AND deleted_at IS NULL', id);
    if (!u) throw notFound('User not found');
    tx(db, () => {
      run(db, 'UPDATE users SET suspended_at = ?, suspended_reason = ? WHERE id = ?', body.suspended ? Date.now() : null, body.suspended ? body.reason : null, id);
      if (body.suspended) revokeAll(db, id);
      audit(db, id, body.suspended ? 'suspended_by_admin' : 'unsuspended_by_admin', { adminId, reason: body.reason }, req.ip);
    });
    return { ok: true };
  });

  app.post('/admin/users/:id/adjust', async (req) => {
    const adminId = await admin(req);
    const { id } = parse(idParam, req.params);
    const body = parse(z.object({ amount: z.number().int().min(-1_000_000).max(1_000_000).refine((v) => v !== 0, 'Amount cannot be zero'), reason }), req.body);
    if (!one(db, 'SELECT id FROM users WHERE id = ? AND deleted_at IS NULL', id)) throw notFound('User not found');
    const cents = toCents(body.amount);
    tx(db, () => {
      if (balance(db, id) + cents < 0) throw conflict('NEGATIVE_BALANCE', 'Adjustment would make the balance negative');
      post(db, id, cents, 'adjustment', `admin:${adminId}`, `Balance adjustment: ${body.reason}`);
      audit(db, id, 'balance_adjusted', { adminId, amount: cents, reason: body.reason }, req.ip);
    });
    return { balance: balance(db, id) };
  });

  app.post('/admin/users/:id/free-bets', async (req) => {
    const adminId = await admin(req);
    const { id } = parse(idParam, req.params);
    const body = parse(z.object({ amountKes: z.number().int().min(1).max(100_000), days: z.number().int().min(1).max(90).default(7), reason }), req.body);
    if (!one(db, 'SELECT id FROM users WHERE id = ? AND deleted_at IS NULL', id)) throw notFound('User not found');
    const fbId = awardFreeBet(db, id, body.amountKes * 100, body.reason, null, Date.now(), { days: body.days });
    audit(db, id, 'free_bet_granted', { adminId, amount: body.amountKes * 100, reason: body.reason, freeBetId: fbId }, req.ip);
    return { freeBetId: fbId };
  });

  app.put('/admin/matches/:id/stream', async (req) => {
    const adminId = await admin(req);
    const { id } = parse(idParam, req.params);
    const { url } = parse(z.object({ url: z.string().trim().url().startsWith('https://', 'Stream links must use https://').max(500).nullable() }), req.body);
    if (!one(db, 'SELECT id FROM matches WHERE id = ?', id)) throw notFound('Match not found');
    if (url && !config.streamOrigins.includes(new URL(url).origin)) {
      throw badRequest('STREAM_ORIGIN', config.streamOrigins.length
        ? `Stream links must come from: ${config.streamOrigins.join(', ')}`
        : 'Add your stream provider to STREAM_ALLOWED_ORIGINS in the server settings first.');
    }
    run(db, 'UPDATE matches SET stream_url = ? WHERE id = ?', url, id);
    audit(db, null, 'stream_set', { adminId, matchId: id, url }, req.ip);
    return { ok: true };
  });

  // ---- Bets ----
  app.get('/admin/bets', async (req) => {
    await admin(req);
    const q = parse(pageQ.extend({ status: z.enum(['all', 'open', 'won', 'lost', 'cashed_out', 'void']).default('all') }), req.query);
    const w = q.status === 'all' ? '1=1' : 'b.status = ?';
    const params = q.status === 'all' ? [] : [q.status];
    const total = Number(one(db, `SELECT COUNT(*) AS n FROM bets b WHERE ${w}`, ...params)!.n);
    const rows = all(
      db,
      `SELECT b.*, u.phone, (SELECT COUNT(*) FROM bet_selections bs WHERE bs.bet_id = b.id) AS legs
       FROM bets b JOIN users u ON u.id = b.user_id WHERE ${w} ORDER BY b.id DESC LIMIT ? OFFSET ?`,
      ...params, PAGE, (q.page - 1) * PAGE,
    );
    return {
      total,
      bets: rows.map((b) => ({
        id: b.id, userId: b.user_id, phone: localPhone(b.phone), kind: b.kind, legs: b.legs, stake: b.stake,
        totalOdds: b.total_odds, potentialWin: b.potential_win, payout: b.payout, status: b.status, createdAt: b.created_at,
      })),
    };
  });

  // ---- Matches ----
  app.get('/admin/matches', async (req) => {
    await admin(req);
    const q = parse(pageQ.extend({ status: z.enum(['live', 'upcoming', 'finished']).default('live'), q: z.string().trim().max(40).optional() }), req.query);
    const where = ['m.status = ?'];
    const params: (string | number)[] = [q.status];
    if (q.q) {
      where.push('(m.home LIKE ? OR m.away LIKE ?)');
      params.push(`%${q.q}%`, `%${q.q}%`);
    }
    const w = where.join(' AND ');
    const order = q.status === 'finished' ? 'm.finished_at DESC' : 'm.start_time ASC';
    const total = Number(one(db, `SELECT COUNT(*) AS n FROM matches m WHERE ${w}`, ...params)!.n);
    const rows = all(
      db,
      `SELECT m.*, s.name AS sport, c.name AS competition,
              (SELECT COUNT(*) FROM bet_selections bs WHERE bs.match_id = m.id) AS selections,
              (SELECT COALESCE(SUM(b.stake), 0) FROM bets b WHERE b.status = 'open' AND b.id IN (SELECT bet_id FROM bet_selections WHERE match_id = m.id)) AS open_stake
       FROM matches m JOIN sports s ON s.id = m.sport_id JOIN competitions c ON c.id = m.competition_id
       WHERE ${w} ORDER BY ${order} LIMIT ? OFFSET ?`,
      ...params, PAGE, (q.page - 1) * PAGE,
    );
    const now = Date.now();
    return {
      total,
      matches: rows.map((m) => ({
        id: m.id, sport: m.sport, competition: m.competition, home: m.home, away: m.away, startTime: m.start_time,
        status: m.status, minute: Math.floor(m.clock), homeScore: m.home_score, awayScore: m.away_score,
        suspended: m.suspended_until > now, voided: !!m.voided, selections: m.selections, openStake: m.open_stake, streamUrl: m.stream_url ?? null,
      })),
    };
  });

  app.post('/admin/matches/:id/suspend', async (req) => {
    const adminId = await admin(req);
    const { id } = parse(idParam, req.params);
    const { suspended } = parse(z.object({ suspended: z.boolean() }), req.body);
    const m = one(db, 'SELECT * FROM matches WHERE id = ?', id);
    if (!m) throw notFound('Match not found');
    if (m.status === 'finished') throw conflict('MATCH_FINISHED', 'Match is already finished');
    m.suspended_until = suspended ? FAR_FUTURE : 0;
    run(db, 'UPDATE matches SET suspended_until = ? WHERE id = ?', m.suspended_until, id);
    const odds = repriceMatch(db, m, Date.now());
    if (odds.length) bus.publish('odds', odds);
    bus.publish('matches', [{ id, status: m.status, minute: Math.floor(m.clock), homeScore: m.home_score, awayScore: m.away_score, suspended }]);
    audit(db, adminId, suspended ? 'match_suspended' : 'match_resumed', { matchId: id }, req.ip);
    return { ok: true };
  });

  app.post('/admin/matches/:id/void', async (req) => {
    const adminId = await admin(req);
    const { id } = parse(idParam, req.params);
    const body = parse(z.object({ reason }), req.body);
    voidMatch(db, id);
    bus.publish('matches', [{ id, status: 'finished', minute: 0, homeScore: 0, awayScore: 0, suspended: false }]);
    audit(db, adminId, 'match_voided', { matchId: id, reason: body.reason }, req.ip);
    return { ok: true };
  });

  // ---- Payments & audit ----
  app.get('/admin/payments', async (req) => {
    await admin(req);
    const q = parse(pageQ.extend({ status: z.enum(['all', 'pending', 'completed', 'failed']).default('all') }), req.query);
    const w = q.status === 'all' ? '1=1' : 'p.status = ?';
    const params = q.status === 'all' ? [] : [q.status];
    const total = Number(one(db, `SELECT COUNT(*) AS n FROM payments p WHERE ${w}`, ...params)!.n);
    const rows = all(db, `SELECT p.*, u.phone AS user_phone FROM payments p JOIN users u ON u.id = p.user_id WHERE ${w} ORDER BY p.id DESC LIMIT ? OFFSET ?`, ...params, PAGE, (q.page - 1) * PAGE);
    return {
      total,
      payments: rows.map((p) => ({
        id: p.id, userId: p.user_id, phone: localPhone(p.user_phone), direction: p.direction, amount: p.amount, status: p.status,
        receipt: p.receipt, failureReason: p.failure_reason, createdAt: p.created_at,
        review: p.review_status ?? null,
        // Paybill / SMS deposits can be moved if they landed on the wrong player.
        movable: p.direction === 'deposit' && p.status === 'completed' && String(p.provider_ref).startsWith('C2B:'),
      })),
    };
  });

  // ---- Admin payouts (real M-Pesa to any number) ----
  app.get('/admin/payouts', async (req) => {
    await admin(req);
    return listPayouts(db);
  });

  app.post('/admin/payouts', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const adminId = await admin(req);
    const b = parse(z.object({
      phone: z.string().trim().min(9).max(15),
      amount: z.number().int('Whole shillings only'),
      reason,
      password: z.string().min(1).max(128),
      code: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code').optional(),
      idempotencyKey: z.string().min(8).max(64).regex(/^[A-Za-z0-9_-]+$/),
    }), req.body);
    const payout = await sendPayout(db, ctx.payments, adminId, { phone: b.phone, amountKes: b.amount, reason: b.reason, password: b.password, code: b.code, idempotencyKey: b.idempotencyKey }, req.ip);
    return { payout };
  });

  // Second approval for big payouts (CEO or Director, not the admin who asked).
  app.post('/admin/payouts/:id/approve', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const adminId = await admin(req);
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ password: z.string().min(1).max(128), code: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code').optional() }), req.body);
    return { payout: await approvePayout(db, ctx.payments, id, adminId, b, req.ip) };
  });
  app.post('/admin/payouts/:id/reject', async (req) => {
    const adminId = await admin(req);
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ reason }), req.body);
    return { payout: rejectPayout(db, id, adminId, b.reason, req.ip) };
  });

  // ---- Withdrawal review ----
  app.get('/admin/withdrawals/review', async (req) => {
    await admin(req);
    return { withdrawals: heldWithdrawals(db) };
  });

  // Sent to M-Pesa but Safaricom's result never arrived: settle by hand.
  app.get('/admin/withdrawals/stuck', async (req) => {
    await admin(req);
    const withdrawals = stuckWithdrawals(db);
    const checks = lastStatusChecks(db, withdrawals.map((w) => w.id));
    return { withdrawals: withdrawals.map((w) => ({ ...w, lastCheck: checks[w.id] ?? null })), canCheck: !!ctx.payments.transactionStatus };
  });

  app.post('/admin/withdrawals/:id/resolve', async (req) => {
    const adminId = await admin(req);
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ action: z.enum(['refund', 'paid']), receipt: z.string().trim().max(20).optional(), reason }), req.body);
    resolveStuckWithdrawal(db, id, adminId, b, req.ip);
    return { ok: true };
  });

  app.post('/admin/withdrawals/:id/approve', async (req) => {
    const adminId = await admin(req);
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ receipt: z.string().trim().max(20).optional() }), req.body ?? {});
    const status = await approveWithdrawal(db, ctx.payments, id, adminId, req.ip, Date.now(), b.receipt);
    return { ok: true, status };
  });

  app.post('/admin/withdrawals/:id/reject', async (req) => {
    const adminId = await admin(req);
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ reason }), req.body);
    rejectWithdrawal(db, id, adminId, b.reason, req.ip);
    return { ok: true };
  });

  app.get('/admin/audit', async (req) => {
    await admin(req);
    const q = parse(pageQ, req.query);
    const total = Number(one(db, 'SELECT COUNT(*) AS n FROM audit_log')!.n);
    const rows = all(db, 'SELECT a.*, u.phone FROM audit_log a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT ? OFFSET ?', PAGE, (q.page - 1) * PAGE);
    return {
      total,
      entries: rows.map((a) => ({
        id: a.id, userId: a.user_id, phone: a.phone && !String(a.phone).startsWith('deleted:') ? localPhone(a.phone) : null,
        action: a.action, detail: a.detail, ip: a.ip, createdAt: a.created_at,
      })),
    };
  });
}
