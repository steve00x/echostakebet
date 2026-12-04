// Horse racing routes. The race card is public; betting needs an account.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context.ts';
import { parse } from '../lib/validate.ts';
import { requireUser } from '../lib/http.ts';
import { myRacingBets, placeRacingBet, racingOverview, racingRace } from '../services/racing.ts';

const id = z.object({ id: z.coerce.number().int().positive() });
const betBody = z.object({
  raceId: z.number().int().positive(),
  type: z.enum(['win', 'place', 'forecast']),
  picks: z.array(z.number().int().min(1).max(8)).min(1).max(2),
  stake: z.number().int().positive(),
  idempotencyKey: z.string().min(8).max(64),
});

export function racingRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;
  // Signed-in players also get their credits / wallet mode.
  app.get('/racing', async (req) => {
    let userId: number | null = null;
    if (req.headers.authorization) userId = await requireUser(req).catch(() => null);
    return racingOverview(db, userId);
  });
  app.get('/racing/races/:id', async (req) => ({ race: racingRace(db, parse(id, req.params).id) }));
  app.post('/racing/bets', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req) => ({ bet: placeRacingBet(db, await requireUser(req), parse(betBody, req.body)) }));
  app.get('/racing/bets', async (req) => ({ bets: myRacingBets(db, await requireUser(req)) }));
}
