import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context.ts';
import { parse } from '../lib/validate.ts';
import { notFound } from '../lib/errors.ts';
import { all, one } from '../db.ts';
import { getMatch, listMatches, searchEntities, searchMatches, sportsTree } from '../services/catalog.ts';
import { jackpotOverview } from '../services/jackpots.ts';
import { getShare } from '../services/bets.ts';
import { MAX_SELECTIONS } from '../../../../packages/shared/money.ts';
import { darajaOn, LIMITS, simulatorLocked } from '../services/payments.ts';
import { getSettings, maxPayoutCents, taxOf } from '../services/settings.ts';
import {
  compareTeams, competitionCentre, dayFixtures, leaders, listTeams, matchCentre, playerProfile, teamProfile,
} from '../services/centre.ts';
import { CRASH_LIMITS } from '../services/crash.ts';
import { popularPicks } from '../services/popular.ts';
import { priceBuilder } from '../services/builder.ts';
import { config } from '../config.ts';

const idParam = z.object({ id: z.coerce.number().int().positive() });

const promoDTO = (p: Record<string, unknown>) => ({
  slug: p.slug, title: p.title, summary: p.summary, body: p.body, ctaLabel: p.cta_label, ctaLink: p.cta_link, hue: p.hue, image: p.image ?? null,
});

export function publicRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;

  app.get('/health', async () => ({ ok: true, time: Date.now() }));

  app.get('/config', async () => {
    const s = getSettings(db);
    return {
      tax: taxOf(s),
      stake: { min: s.minStakeKes, max: s.maxStakeKes, maxSelections: MAX_SELECTIONS, maxPayout: maxPayoutCents(s) },
      payments: {
        ...LIMITS, simulated: ctx.payments.simulated,
        // With Daraja off there's no STK prompt and no Daraja Paybill: players send money to our number instead.
        daraja: darajaOn(db),
        paybill: darajaOn(db) ? config.daraja.c2bShortcode || null : null,
        simulatorLocked: simulatorLocked(),
        sendTo: s.smsDepositsEnabled && s.manualPayNumber.trim() ? { type: s.manualPayType, number: s.manualPayNumber, name: s.manualPayName || null } : null,
      },
      crash: CRASH_LIMITS,
      features: {
        sportsbook: s.sportsbookEnabled, bot: s.botEnabled, betting: s.sportsbookEnabled && s.bettingEnabled, crash: s.crashEnabled, registrations: s.registrationsEnabled,
        builder: s.builderEnabled, partialCashout: s.partialCashoutEnabled,
        virtuals: s.virtualsEnabled, casino: s.casinoEnabled, ludo: s.ludoEnabled, admin2fa: config.admin2faRequired,
      },
      bonuses: {
        welcome: { enabled: s.welcomeBonusEnabled, pct: s.welcomeBonusPct, maxKes: s.welcomeBonusMaxKes, minDepositKes: s.welcomeMinDepositKes },
        firstBetRefund: { enabled: s.firstBetRefundEnabled, maxKes: s.firstBetRefundMaxKes },
        referral: { enabled: s.referralEnabled, rewardKes: s.referralRewardKes, minDepositKes: s.referralMinDepositKes },
        freeBetMinOdds: s.freeBetMinOdds,
        freeBetDays: s.freeBetDays,
      },
      dataSource: ctx.feed ? 'oddsapi' : 'simulated',
      // Honest labelling: the UI notes when payments or SMS are simulated.
      testMode: { payments: ctx.payments.simulated && !simulatorLocked(), sms: !ctx.sms.live },
      brand: config.brand,
      announcement: s.announcement ? { text: s.announcement, level: s.announcementLevel } : null,
    };
  });

  app.get('/sports', async () => ({ sports: sportsTree(db) }));

  app.get('/matches', async (req) => {
    const q = parse(
      z.object({
        sport: z.string().max(40).optional(),
        competition: z.string().max(80).optional(),
        tab: z.enum(['highlights', 'today', 'next24', 'upcoming', 'live', 'results']).default('highlights'),
        sort: z.enum(['time', 'popular']).default('time'),
        page: z.coerce.number().int().min(1).max(500).default(1),
        limit: z.coerce.number().int().min(1).max(100).default(30),
      }),
      req.query,
    );
    return listMatches(db, q, Date.now());
  });

  app.get('/matches/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    return { match: getMatch(db, id, Date.now()) };
  });

  app.post('/builder/price', async (req) => {
    const { outcomeIds } = parse(z.object({ outcomeIds: z.array(z.number().int().positive()).min(1).max(6) }), req.body);
    const r = priceBuilder(db, [...new Set(outcomeIds)]);
    return { odds: r.odds, matchId: r.matchId };
  });

  app.get('/search', async (req) => {
    const { q } = parse(z.object({ q: z.string().trim().min(2, 'Type at least 2 characters').max(60) }), req.query);
    return { matches: searchMatches(db, q, Date.now()), ...searchEntities(db, q) };
  });

  // ---- Sports Centre ----
  const slugParam = z.object({ slug: z.string().regex(/^[a-z0-9-]{1,80}$/) });

  app.get('/centre/day', async (req) => {
    const q = parse(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), sport: z.string().max(40).optional() }), req.query);
    return { matches: dayFixtures(db, q.date, q.sport) };
  });

  app.get('/matches/:id/centre', async (req) => matchCentre(db, parse(idParam, req.params).id));

  app.get('/competitions/:slug', async (req) => competitionCentre(db, parse(slugParam, req.params).slug));

  app.get('/teams', async (req) => {
    const q = parse(z.object({ sport: z.string().max(40).optional() }), req.query);
    return { teams: listTeams(db, q.sport) };
  });

  app.get('/teams/compare', async (req) => {
    const q = parse(z.object({ a: z.string().regex(/^[a-z0-9-]{1,80}$/), b: z.string().regex(/^[a-z0-9-]{1,80}$/) }), req.query);
    return compareTeams(db, q.a, q.b);
  });

  app.get('/teams/:slug', async (req) => teamProfile(db, parse(slugParam, req.params).slug));

  app.get('/players/:id', async (req) => playerProfile(db, parse(idParam, req.params).id));

  app.get('/stats/leaders', async (req) => {
    const q = parse(z.object({ competition: z.string().regex(/^[a-z0-9-]{1,80}$/).optional() }), req.query);
    return leaders(db, q.competition);
  });

  app.get('/jackpots', async () => jackpotOverview(db));

  app.get('/popular', async () => ({ picks: popularPicks(db) }));

  app.get('/promotions', async () => ({
    promotions: all(db, 'SELECT * FROM promotions ORDER BY sort').map(promoDTO),
  }));

  app.get('/promotions/:slug', async (req) => {
    const { slug } = parse(z.object({ slug: z.string().max(80) }), req.params);
    const p = one(db, 'SELECT * FROM promotions WHERE slug = ?', slug);
    if (!p) throw notFound('Promotion not found');
    return { promotion: promoDTO(p) };
  });

  app.get('/share/:code', async (req) => {
    const { code } = parse(z.object({ code: z.string().regex(/^[A-Za-z0-9]{4,16}$/) }), req.params);
    return { selections: getShare(db, code) };
  });

  app.get('/crash/state', async () => ({
    state: ctx.crash.state(),
    history: ctx.crash.history(20),
    players: ctx.crash.players(),
  }));

  app.get('/crash/top', async (req) => {
    const q = parse(z.object({ by: z.enum(['wins', 'multiplier']).default('wins') }), req.query);
    return { items: ctx.crash.top(q.by) };
  });

  // ---- Virtual football ----
  app.get('/virtuals', async () => ctx.virtuals.overview());
  app.get('/virtuals/rounds/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    return { round: ctx.virtuals.round(id) };
  });

  app.get('/crash/rounds/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    const round = ctx.crash.roundInfo(id);
    if (!round) throw notFound('Round not found');
    return { round };
  });
}
