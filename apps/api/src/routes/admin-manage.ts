// Back-office management: sports & leagues, teams, fixtures, notification
// broadcasts and platform settings. Every route re-checks the admin role and
// every change is audited.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context.ts';
import { all, one, run, tx } from '../db.ts';
import { parse } from '../lib/validate.ts';
import { badRequest, conflict, notFound } from '../lib/errors.ts';
import { requireUser } from '../lib/http.ts';
import { slugify } from '../lib/names.ts';
import { audit, requireAdminUser } from '../services/users.ts';
import { ensureTeam, clearWorldCaches } from '../services/world.ts';
import { scheduleFixture } from '../services/engine.ts';
import { addFixture, clearMatchOdds, clearResult, clearTableBase, setTableBase, enterResult, setMatchOdds, localLeaguesOverview, publishFixture, removeFixture, setRating } from '../services/local-leagues.ts';
import { syncLeagues } from '../services/league-feed.ts';
import { evBotStatus, setEvBotAutoRestart, startEvBot, stopEvBot } from '../services/evbot.ts';
import { askJarvis, clearJarvis, jarvisThread } from '../services/evbot-jarvis.ts';
import { adminAutoBets, autoBetReport, stopAutoBet } from '../services/autobet.ts';
import { priceCheck } from '../services/pricecheck.ts';
import { broadcast, listBroadcasts } from '../services/notifications.ts';
import { getSettings, settingsSchema, updateSettings } from '../services/settings.ts';
import { backupNow, backupStatus } from '../services/backup.ts';
import { assignUnmatched, confirmC2B, paybillRegistration, paybillTestProblem, registerPaybill, unmatchedPayments } from '../services/paybill.ts';
import { DarajaMpesa, simulatorLocked } from '../services/payments.ts';
import { config, missingDarajaConfig, missingSmsConfig } from '../config.ts';

const idParam = z.object({ id: z.coerce.number().int().positive() });
const name = z.string().trim().min(2).max(60);
const TEAM_GAP_MS = 3 * 3600_000;

export function adminManageRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;

  async function admin(req: FastifyRequest) {
    const id = await requireUser(req);
    requireAdminUser(db, id);
    return id;
  }

  // ---- Sports & leagues ----
  app.get('/admin/catalog', async (req) => {
    await admin(req);
    const sports = all(db, 'SELECT * FROM sports ORDER BY sort');
    const comps = all(
      db,
      `SELECT c.*, cat.name AS category,
         (SELECT COUNT(*) FROM teams t WHERE t.competition_id = c.id) AS team_count,
         (SELECT COUNT(*) FROM matches m WHERE m.competition_id = c.id AND m.status = 'upcoming') AS upcoming,
         (SELECT COUNT(*) FROM matches m WHERE m.competition_id = c.id AND m.status = 'live') AS live
       FROM competitions c JOIN categories cat ON cat.id = c.category_id ORDER BY c.sport_id, cat.name, c.name`,
    );
    return {
      sports: sports.map((s) => ({
        id: s.id, slug: s.slug, name: s.name, active: !!s.active,
        competitions: comps.filter((c) => c.sport_id === s.id).map((c) => ({
          id: c.id, slug: c.slug, name: c.name, category: c.category, featured: !!c.featured, active: !!c.active,
          teams: JSON.parse(c.teams) as string[], teamCount: c.team_count, upcoming: c.upcoming, live: c.live,
        })),
      })),
    };
  });

  app.patch('/admin/sports/:id', async (req) => {
    const adminId = await admin(req);
    const { id } = parse(idParam, req.params);
    const { active } = parse(z.object({ active: z.boolean() }), req.body);
    if (!run(db, 'UPDATE sports SET active = ? WHERE id = ?', active ? 1 : 0, id).changes) throw notFound('Sport not found');
    audit(db, adminId, active ? 'sport_enabled' : 'sport_disabled', { sportId: id }, req.ip);
    return { ok: true };
  });

  app.post('/admin/competitions', async (req, reply) => {
    const adminId = await admin(req);
    const b = parse(
      z.object({
        sport: z.string().max(40),
        category: name,
        name,
        featured: z.boolean().default(false),
        teams: z.array(name).min(4, 'Add at least 4 teams').max(30),
      }),
      req.body,
    );
    const teams = [...new Set(b.teams)];
    if (teams.length !== b.teams.length) throw badRequest('DUPLICATE_TEAMS', 'Team names must be unique');
    const sport = one(db, 'SELECT id FROM sports WHERE slug = ?', b.sport);
    if (!sport) throw notFound('Sport not found');
    const slug = slugify(b.name);
    if (!slug) throw badRequest('BAD_NAME', 'Name must contain letters or numbers');
    if (one(db, 'SELECT 1 FROM competitions WHERE slug = ?', slug)) throw conflict('EXISTS', 'A competition with this name already exists');
    const id = tx(db, () => {
      run(db, 'INSERT OR IGNORE INTO categories (sport_id, name) VALUES (?, ?)', sport.id, b.category);
      const cat = one(db, 'SELECT id FROM categories WHERE sport_id = ? AND name = ?', sport.id, b.category)!;
      const { id } = run(db, 'INSERT INTO competitions (sport_id, category_id, slug, name, featured, teams) VALUES (?, ?, ?, ?, ?, ?)', sport.id, cat.id, slug, b.name, b.featured ? 1 : 0, JSON.stringify(teams));
      for (const t of teams) ensureTeam(db, sport.id, id, t);
      return id;
    });
    clearWorldCaches();
    audit(db, adminId, 'competition_created', { competitionId: id, name: b.name }, req.ip);
    reply.code(201);
    return { id, slug };
  });

  app.patch('/admin/competitions/:id', async (req) => {
    const adminId = await admin(req);
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ name: name.optional(), featured: z.boolean().optional(), active: z.boolean().optional() }), req.body);
    const c = one(db, 'SELECT * FROM competitions WHERE id = ?', id);
    if (!c) throw notFound('Competition not found');
    run(
      db, 'UPDATE competitions SET name = ?, featured = ?, active = ? WHERE id = ?',
      b.name ?? c.name, b.featured === undefined ? c.featured : b.featured ? 1 : 0, b.active === undefined ? c.active : b.active ? 1 : 0, id,
    );
    audit(db, adminId, 'competition_updated', { competitionId: id, ...b }, req.ip);
    return { ok: true };
  });

  app.get('/admin/competitions/:id/teams', async (req) => {
    await admin(req);
    const { id } = parse(idParam, req.params);
    const c = one(db, 'SELECT teams, sport_id FROM competitions WHERE id = ?', id);
    if (!c) throw notFound('Competition not found');
    const names = JSON.parse(c.teams) as string[];
    return { teams: all(db, 'SELECT id, name, slug FROM teams WHERE sport_id = ? ORDER BY name', c.sport_id).filter((t) => names.includes(t.name)) };
  });

  app.post('/admin/competitions/:id/teams', async (req, reply) => {
    const adminId = await admin(req);
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ name }), req.body);
    const c = one(db, 'SELECT * FROM competitions WHERE id = ?', id);
    if (!c) throw notFound('Competition not found');
    const teams = JSON.parse(c.teams) as string[];
    if (teams.includes(b.name)) throw conflict('EXISTS', 'Team is already in this competition');
    const teamId = tx(db, () => {
      run(db, 'UPDATE competitions SET teams = ? WHERE id = ?', JSON.stringify([...teams, b.name]), id);
      // Real clubs (data feed or admin-run league) never get a made-up squad.
      return ensureTeam(db, c.sport_id, id, b.name, { squad: !c.external_key });
    });
    clearWorldCaches();
    audit(db, adminId, 'team_added', { competitionId: id, team: b.name }, req.ip);
    reply.code(201);
    return { id: teamId };
  });

  // ---- Admin-run real leagues (Kenyan Premier League): ratings, kick-off times, results ----
  // ---- The owner's Basketball EV bot (CEO and Directors; off unless EVBOT_DIR is set) ----
  app.get('/admin/ev-bot', async (req) => {
    await admin(req);
    return evBotStatus(db);
  });
  app.post('/admin/ev-bot/start', async (req) => {
    const adminId = await admin(req);
    const b = parse(z.object({ mode: z.enum(['scan', 'dashboard']) }), req.body);
    try {
      await startEvBot(db, b.mode);
    } catch (e) {
      throw conflict('ev_bot_start', e instanceof Error ? e.message : 'Could not start the bot');
    }
    audit(db, adminId, 'ev_bot_started', { mode: b.mode }, req.ip);
    return evBotStatus(db);
  });
  app.post('/admin/ev-bot/stop', async (req) => {
    const adminId = await admin(req);
    if (!(await stopEvBot())) throw conflict('ev_bot_not_running', 'The bot is not running from EchoStake. Stop it where it was started.');
    audit(db, adminId, 'ev_bot_stopped', {}, req.ip);
    return evBotStatus(db);
  });
  app.put('/admin/ev-bot/auto-restart', async (req) => {
    const adminId = await admin(req);
    const b = parse(z.object({ on: z.boolean() }), req.body);
    setEvBotAutoRestart(db, b.on);
    audit(db, adminId, b.on ? 'ev_bot_auto_restart_on' : 'ev_bot_auto_restart_off', {}, req.ip);
    return evBotStatus(db);
  });

  // Jarvis in chat: each CEO / Director has a private thread with the bot (asks only; bets stay on the bot's dashboard)
  app.get('/admin/ev-bot/jarvis', async (req) => jarvisThread(db, await admin(req)));
  app.post('/admin/ev-bot/jarvis', async (req) => {
    const adminId = await admin(req);
    const b = parse(z.object({ body: z.string().max(2000) }), req.body);
    return askJarvis(db, adminId, b.body);
  });
  app.delete('/admin/ev-bot/jarvis', async (req) => {
    clearJarvis(db, await admin(req));
    return { ok: true };
  });

  // ---- Price check (risk): EchoStake prices a bettor could beat - better than the sharp price, stale, or under 100% ----
  app.get('/admin/risk/price-check', async (req) => {
    await admin(req);
    return priceCheck(db);
  });

  // ---- Players' Auto Bet (risk): who has it on, switch one off, or all of it (the house switch) ----
  app.get('/admin/risk/auto-bet', async (req) => {
    await admin(req);
    return { enabled: getSettings(db).autoBetEnabled, players: adminAutoBets(db), report: autoBetReport(db) };
  });
  app.post('/admin/risk/auto-bet/switch', async (req) => {
    const adminId = await admin(req);
    const { enabled } = parse(z.object({ enabled: z.boolean() }), req.body);
    updateSettings(db, { autoBetEnabled: enabled });
    audit(db, adminId, 'auto_bet_switch', { enabled }, req.ip);
    return { enabled, players: adminAutoBets(db), report: autoBetReport(db) };
  });
  app.post('/admin/risk/auto-bet/cap', async (req) => {
    const adminId = await admin(req);
    const { capKes } = parse(z.object({ capKes: z.number().int().min(0).max(10_000_000) }), req.body);
    updateSettings(db, { autoBetMatchCapKes: capKes });
    audit(db, adminId, 'auto_bet_match_cap', { capKes }, req.ip);
    return { enabled: getSettings(db).autoBetEnabled, players: adminAutoBets(db), report: autoBetReport(db) };
  });
  app.post('/admin/risk/auto-bet/:userId/off', async (req) => {
    const adminId = await admin(req);
    const { userId } = parse(z.object({ userId: z.coerce.number().int().positive() }), req.params);
    stopAutoBet(db, userId, 'admin');
    audit(db, adminId, 'auto_bet_off_by_admin', { userId }, req.ip);
    return { enabled: getSettings(db).autoBetEnabled, players: adminAutoBets(db), report: autoBetReport(db) };
  });

  app.get('/admin/local-leagues', async (req) => {
    await admin(req);
    return localLeaguesOverview(db);
  });
  app.put('/admin/local-leagues/:id/ratings', async (req) => {
    const adminId = await admin(req);
    const b = parse(z.object({ team: name, rating: z.number().min(1).max(100) }), req.body);
    return setRating(db, adminId, parse(idParam, req.params).id, b.team, b.rating, req.ip);
  });
  app.post('/admin/local-leagues/:id/fixtures', async (req, reply) => {
    const adminId = await admin(req);
    const b = parse(z.object({ home: name, away: name, date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }), req.body);
    reply.code(201);
    return addFixture(db, adminId, parse(idParam, req.params).id, b.home, b.away, b.date, req.ip);
  });
  app.delete('/admin/local-leagues/fixtures/:id', async (req) => removeFixture(db, await admin(req), parse(idParam, req.params).id, req.ip));
  app.post('/admin/local-leagues/fixtures/:id/publish', async (req) => {
    const adminId = await admin(req);
    const b = parse(z.object({ time: z.string().regex(/^\d{2}:\d{2}$/), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }), req.body);
    return publishFixture(db, adminId, parse(idParam, req.params).id, b.time, b.date ?? null, req.ip);
  });
  app.post('/admin/local-leagues/matches/:id/result', async (req) => {
    const adminId = await admin(req);
    const b = parse(z.object({ home: z.number().int().min(0).max(30), away: z.number().int().min(0).max(30) }), req.body);
    return enterResult(db, adminId, parse(idParam, req.params).id, b.home, b.away, req.ip);
  });
  // A trader's own 1X2 for one match (every other market follows); DELETE goes back to the ratings.
  app.put('/admin/local-leagues/matches/:id/odds', async (req) => {
    const adminId = await admin(req);
    const odd = z.number().min(1.01).max(100);
    const b = parse(z.object({ home: odd, draw: odd, away: odd }), req.body);
    return setMatchOdds(db, adminId, parse(idParam, req.params).id, b, req.ip);
  });
  app.delete('/admin/local-leagues/matches/:id/odds', async (req) => clearMatchOdds(db, await admin(req), parse(idParam, req.params).id, req.ip));
  // Fetch fixtures, results and the table from the data feed now (it also runs every hour).
  app.post('/admin/local-leagues/sync', async (req) => {
    const adminId = await admin(req);
    const reports = await syncLeagues(db);
    audit(db, adminId, 'local_feed_sync', { leagues: reports.length }, req.ip);
    return { reports };
  });
  app.put('/admin/local-leagues/:id/table', async (req) => {
    const b = parse(
      z.object({
        asOf: z.number().int().positive(),
        rows: z.array(z.object({ team: name, won: z.number().int().min(0).max(999), drawn: z.number().int().min(0).max(999), lost: z.number().int().min(0).max(999), gf: z.number().int().min(0).max(999), ga: z.number().int().min(0).max(999) })).min(2).max(40),
      }),
      req.body,
    );
    return setTableBase(db, await admin(req), parse(idParam, req.params).id, b.asOf, b.rows, req.ip);
  });
  app.delete('/admin/local-leagues/:id/table', async (req) => clearTableBase(db, await admin(req), parse(idParam, req.params).id, req.ip));
  app.delete('/admin/local-leagues/matches/:id/result', async (req) => clearResult(db, await admin(req), parse(idParam, req.params).id, req.ip));

  // ---- Fixtures ----
  app.post('/admin/fixtures', async (req, reply) => {
    const adminId = await admin(req);
    const b = parse(
      z.object({ competitionId: z.number().int().positive(), home: name, away: name, startTime: z.number().int().positive() }),
      req.body,
    );
    const c = one(db, 'SELECT * FROM competitions WHERE id = ?', b.competitionId);
    if (!c) throw notFound('Competition not found');
    const teams = JSON.parse(c.teams) as string[];
    if (!teams.includes(b.home) || !teams.includes(b.away)) throw badRequest('UNKNOWN_TEAM', 'Both teams must belong to the competition');
    if (b.home === b.away) throw badRequest('SAME_TEAM', 'Pick two different teams');
    if (b.startTime < Date.now() + 60_000) throw badRequest('IN_PAST', 'Kick-off must be at least a minute from now');
    const clash = one(
      db, "SELECT id FROM matches WHERE status != 'finished' AND ABS(start_time - ?) < ? AND (home IN (?, ?) OR away IN (?, ?)) AND sport_id = ?",
      b.startTime, TEAM_GAP_MS, b.home, b.away, b.home, b.away, c.sport_id,
    );
    if (clash) throw conflict('CLASH', 'One of these teams already plays within 3 hours of that time');
    const id = tx(db, () => scheduleFixture(db, c, b.home, b.away, b.startTime, Math.random));
    audit(db, adminId, 'fixture_created', { matchId: id, home: b.home, away: b.away, startTime: b.startTime }, req.ip);
    reply.code(201);
    return { id };
  });

  app.patch('/admin/fixtures/:id', async (req) => {
    const adminId = await admin(req);
    const { id } = parse(idParam, req.params);
    const { startTime } = parse(z.object({ startTime: z.number().int().positive() }), req.body);
    const m = one(db, 'SELECT * FROM matches WHERE id = ?', id);
    if (!m) throw notFound('Match not found');
    if (m.status !== 'upcoming') throw conflict('NOT_UPCOMING', 'Only upcoming fixtures can be rescheduled');
    if (startTime < Date.now() + 60_000) throw badRequest('IN_PAST', 'Kick-off must be at least a minute from now');
    const inJackpot = one(db, "SELECT 1 FROM jackpot_matches jm JOIN jackpots j ON j.id = jm.jackpot_id WHERE jm.match_id = ? AND j.status = 'open'", id);
    if (inJackpot) throw conflict('IN_JACKPOT', 'This fixture is part of an open jackpot');
    run(db, 'UPDATE matches SET start_time = ? WHERE id = ?', startTime, id);
    audit(db, adminId, 'fixture_rescheduled', { matchId: id, from: m.start_time, to: startTime }, req.ip);
    return { ok: true };
  });

  // ---- Notifications ----
  app.get('/admin/broadcasts', async (req) => {
    await admin(req);
    return { broadcasts: listBroadcasts(db) };
  });

  app.post('/admin/broadcasts', async (req, reply) => {
    const adminId = await admin(req);
    const b = parse(
      z.object({
        title: z.string().trim().min(3).max(80),
        body: z.string().trim().min(3).max(300),
        link: z.string().trim().regex(/^\/[A-Za-z0-9/_?=&.-]*$/, 'Link must be an internal path like /jackpots').max(120).nullable().optional(),
        audience: z.enum(['all', 'depositors', 'bettors', 'team_followers']),
        teamId: z.number().int().positive().nullable().optional(),
      }),
      req.body,
    );
    if (b.audience === 'team_followers' && !b.teamId) throw badRequest('TEAM_REQUIRED', 'Pick a team');
    const r = broadcast(db, adminId, { title: b.title, body: b.body, link: b.link ?? null }, b.audience, b.teamId ?? null);
    audit(db, adminId, 'broadcast_sent', { broadcastId: r.id, audience: b.audience, sent: r.sent }, req.ip);
    reply.code(201);
    return r;
  });

  // ---- Integrations (payments, SMS, data) ----
  app.get('/admin/integrations', async (req) => {
    await admin(req);
    const base = config.publicBaseUrl;
    return {
      payments: {
        provider: ctx.payments.name,
        live: !ctx.payments.simulated,
        environment: config.mpesaMode === 'daraja' ? config.daraja.env : null,
        missing: missingDarajaConfig(),
        // Never expose the callback secret: show the URL shape only.
        callbackUrl: base ? `${base}/api/v1/payments/mpesa/stk-callback/<secret>` : null,
        shortcode: config.daraja.shortcode || null,
        pendingDeposits: Number(one(db, "SELECT COUNT(*) AS n FROM payments WHERE direction = 'deposit' AND status = 'pending'")!.n),
        pendingWithdrawals: Number(one(db, "SELECT COUNT(*) AS n FROM payments WHERE direction = 'withdrawal' AND status = 'pending'")!.n),
      },
      sms: { provider: ctx.sms.name, live: ctx.sms.live, missing: config.sms.provider === 'africastalking' ? missingSmsConfig() : ['AT_USERNAME', 'AT_API_KEY'] },
      data: { source: ctx.feed ? 'oddsapi' : 'simulated' },
      brand: config.brand,
      publicBaseUrl: base || null,
      paybill: {
        shortcode: config.daraja.c2bShortcode || null,
        autoRegister: config.c2bAutoRegister,
        confirmUrl: base ? `${base}/api/v1/payments/paybill/confirm/…` : null,
        registration: paybillRegistration(db),
      },
      trustProxy: config.trustProxy,
    };
  });

  app.post('/admin/integrations/mpesa/test', async (req) => {
    const adminId = await admin(req);
    if (!ctx.payments.testConnection) throw badRequest('SIMULATED', 'M-Pesa is in simulated mode: set MPESA_MODE=daraja and the Daraja keys first');
    try {
      await ctx.payments.testConnection();
    } catch (e) {
      throw badRequest('MPESA_TEST_FAILED', e instanceof Error ? e.message : 'Connection failed');
    }
    audit(db, adminId, 'mpesa_connection_test', { ok: true }, req.ip);
    return { ok: true, message: `Connected to Safaricom Daraja (${config.daraja.env})` };
  });

  // ---- Paybill (C2B) ----
  app.post('/admin/integrations/paybill/register', async (req) => {
    const adminId = await admin(req);
    if (!(ctx.payments instanceof DarajaMpesa)) throw badRequest('SIMULATED', 'M-Pesa is in simulated mode: set MPESA_MODE=daraja and the Daraja keys first');
    if (!config.daraja.c2bShortcode) throw badRequest('NO_PAYBILL', 'Set MPESA_C2B_SHORTCODE (your Paybill number) first');
    const r = await registerPaybill(db, ctx.payments.client);
    audit(db, adminId, 'paybill_urls_registered', { shortcode: r.shortcode, ok: r.ok }, req.ip);
    if (!r.ok) throw badRequest('PAYBILL_REGISTER_FAILED', r.message);
    return { ok: true, message: r.message };
  });

  // Test a Paybill payment: the sandbox simulator, or straight to the handler in simulated mode.
  app.post('/admin/integrations/paybill/simulate', async (req) => {
    const adminId = await admin(req);
    const b = parse(z.object({ account: z.string().trim().min(3).max(20), amount: z.number().int().min(1).max(150_000) }), req.body);
    if (ctx.payments instanceof DarajaMpesa) {
      if (config.daraja.env !== 'sandbox') throw badRequest('LIVE', 'Simulated Paybill payments only work in the Daraja sandbox');
      // Safaricom must be able to call us back, or the payment never arrives: say so up front.
      const problem = paybillTestProblem(db);
      if (problem) throw badRequest('PAYBILL_NOT_READY', problem);
      try {
        const r = await ctx.payments.client.simulateC2B({ amountKes: b.amount, billRef: b.account });
        audit(db, adminId, 'paybill_simulated', b, req.ip);
        return { ok: true, message: r.ResponseDescription ?? 'Sent to the sandbox. The payment arrives when Safaricom calls back.' };
      } catch (e) {
        throw badRequest('PAYBILL_SIMULATE_FAILED', e instanceof Error ? e.message : 'Simulation failed');
      }
    }
    if (simulatorLocked()) throw badRequest('LIVE', 'The simulator is off on a live server: real M-Pesa only.');
    const transId = `SIM${Date.now().toString(36).toUpperCase()}`;
    const r = confirmC2B(db, { TransID: transId, TransAmount: b.amount, BillRefNumber: b.account, MSISDN: '2547****000', FirstName: 'TEST' });
    audit(db, adminId, 'paybill_simulated', b, req.ip);
    return { ok: true, message: r.credited ? `Credited (${transId})` : 'No player has that account number: it is waiting under Unmatched Paybill payments.' };
  });

  app.get('/admin/paybill/unmatched', async (req) => {
    await admin(req);
    return { payments: unmatchedPayments(db) };
  });

  app.post('/admin/paybill/unmatched/:id/assign', async (req) => {
    const adminId = await admin(req);
    const { id } = parse(z.object({ id: z.coerce.number().int().positive() }), req.params);
    const b = parse(z.object({ phone: z.string().trim().min(9).max(15) }), req.body);
    return { ok: true, ...assignUnmatched(db, id, b.phone, adminId, req.ip) };
  });

  // ---- Real-data feed ----
  app.get('/admin/feed', async (req) => {
    await admin(req);
    return ctx.feed ? { mode: 'oddsapi', ...ctx.feed.status() } : { mode: 'simulated' };
  });

  app.post('/admin/feed/sync/:key', async (req) => {
    const adminId = await admin(req);
    if (!ctx.feed) throw badRequest('NO_FEED', 'The real-data feed is not enabled (DATA_SOURCE=oddsapi)');
    const { key } = parse(z.object({ key: z.string().regex(/^[a-z0-9_]{3,60}$/) }), req.params);
    try {
      await ctx.feed.syncNow(key);
    } catch (e) {
      throw badRequest('SYNC_FAILED', e instanceof Error ? e.message : 'Sync failed');
    }
    audit(db, adminId, 'feed_sync', { league: key }, req.ip);
    return { mode: 'oddsapi', ...ctx.feed.status() };
  });

  // ---- Platform settings ----
  app.get('/admin/settings', async (req) => {
    await admin(req);
    return { settings: getSettings(db) };
  });

  app.put('/admin/settings', async (req) => {
    const adminId = await admin(req);
    const patch = parse(settingsSchema.partial(), req.body);
    if (!Object.keys(patch).length) throw badRequest('EMPTY', 'Nothing to update');
    const merged = { ...getSettings(db), ...patch };
    if (merged.minStakeKes > merged.maxStakeKes) throw badRequest('BAD_LIMITS', 'Minimum stake cannot exceed maximum stake');
    const settings = updateSettings(db, patch);
    audit(db, adminId, 'settings_updated', patch, req.ip);
    return { settings };
  });

  // ---- Database backups ----
  app.get('/admin/backups', async (req) => {
    await admin(req);
    return backupStatus(db);
  });

  app.post('/admin/backups', async (req) => {
    const adminId = await admin(req);
    const b = backupNow(db);
    audit(db, adminId, 'backup_created', { name: b.name, copied: b.copied }, req.ip);
    return { backup: b };
  });
}
