// EchoStake Pool routes. Free to play; open to every signed-in account (worldwide).
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context.ts';
import { parse } from '../lib/validate.ts';
import { requireUser } from '../lib/http.ts';
import {
  botMatch, buyItem, cancelMatch, createRoom, currentMatch, emote, equipItem, history, joinRoom, joinTournament, leaderboard,
  leaveTournament, myMatch, poolFriends, poolProfile, quickMatch, quickWaitSeconds, recordPractice, resign, takeShot, tournaments,
} from '../services/pool.ts';
import { sendPoolInvite } from '../services/chat.ts';
import { ACHIEVEMENTS, EMOTES, POOL_ITEMS, TURN_SECONDS } from '../../../../packages/shared/pool-items.ts';

const id = z.object({ id: z.coerce.number().int().positive() });
const num = z.number().finite();
const shotBody = z.object({
  seq: z.number().int().min(0),
  dx: num, dy: num,
  power: z.number().min(0).max(1),
  spin: z.number().min(-1).max(1),
  side: z.number().min(-1).max(1).optional(),
  place: z.object({ x: num, y: num }).nullable().optional(),
});
const limited = (max: number) => ({ config: { rateLimit: { max, timeWindow: '1 minute' } } });

export function poolRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;
  const me = (req: Parameters<typeof requireUser>[0]) => requireUser(req);

  app.get('/pool/catalog', async () => ({ items: POOL_ITEMS, achievements: ACHIEVEMENTS, emotes: EMOTES, turnSeconds: TURN_SECONDS, quickWaitSeconds }));
  app.get('/pool/me', async (req) => {
    const userId = await me(req);
    return { profile: poolProfile(db, userId), current: currentMatch(db, userId) };
  });
  app.get('/pool/history', async (req) => ({ matches: history(db, await me(req)) }));
  app.get('/pool/leaderboard', async (req) => ({ rows: leaderboard(db, parse(z.object({ period: z.enum(['daily', 'weekly', 'all']).default('weekly') }), req.query).period) }));

  // Matches
  app.post('/pool/quick', limited(20), async (req) => ({ match: quickMatch(db, await me(req)) }));
  app.post('/pool/bot', limited(20), async (req) => ({ match: botMatch(db, await me(req)) }));
  app.post('/pool/rooms', limited(10), async (req) => ({ match: createRoom(db, await me(req)) }));
  app.post('/pool/rooms/join', limited(20), async (req) => ({ match: joinRoom(db, await me(req), parse(z.object({ code: z.string().trim().min(4).max(10) }), req.body).code) }));
  // Invite a friend to your room through chat: a "Join" card in your private chat.
  app.post('/pool/rooms/:id/invite', limited(10), async (req) => {
    const userId = await me(req);
    const m = myMatch(db, userId, parse(id, req.params).id);
    if (!m.code || m.status !== 'waiting') return { ok: false };
    const { username } = parse(z.object({ username: z.string().trim().min(3).max(20) }), req.body);
    return { ok: true, conversationId: sendPoolInvite(db, userId, { username }, m.code) };
  });
  // Friends to play: chat contacts and recent opponents, online first.
  app.get('/pool/friends', limited(60), async (req) => ({ friends: poolFriends(db, await me(req)) }));
  // Challenge a friend: opens your private room and sends them a Join card.
  app.post('/pool/challenge', limited(10), async (req) => {
    const userId = await me(req);
    const { userId: to } = parse(z.object({ userId: z.number().int().positive() }), req.body);
    const before = Date.now();
    const match = createRoom(db, userId);
    try {
      return { match, conversationId: sendPoolInvite(db, userId, { userId: to }, match.code!) };
    } catch (e) {
      // Couldn't reach them (blocked, no username...): close the room we just opened.
      if (match.createdAt >= before) cancelMatch(db, userId, match.id);
      throw e;
    }
  });
  app.get('/pool/matches/:id', async (req) => ({ match: myMatch(db, await me(req), parse(id, req.params).id) }));
  app.post('/pool/matches/:id/shot', limited(40), async (req) => {
    const b = parse(shotBody, req.body);
    return takeShot(db, await me(req), parse(id, req.params).id, { dx: b.dx, dy: b.dy, power: b.power, spin: b.spin, side: b.side ?? 0, place: b.place ?? null }, b.seq);
  });
  app.post('/pool/matches/:id/cancel', async (req) => {
    cancelMatch(db, await me(req), parse(id, req.params).id);
    return { ok: true };
  });
  app.post('/pool/matches/:id/resign', async (req) => {
    resign(db, await me(req), parse(id, req.params).id);
    return { ok: true };
  });
  app.post('/pool/matches/:id/emote', limited(30), async (req) => {
    emote(db, await me(req), parse(id, req.params).id, parse(z.object({ key: z.string().max(12) }), req.body).key);
    return { ok: true };
  });

  // Practice (played on the phone): only the totals come back, for XP and statistics.
  app.post('/pool/practice', limited(20), async (req) => {
    const b = parse(z.object({ shots: z.number().int().min(0).max(500), pots: z.number().int().min(0).max(500) }), req.body);
    return { profile: recordPractice(db, await me(req), b.shots, b.pots) };
  });

  // Tournaments
  app.get('/pool/tournaments', async (req) => ({ tournaments: tournaments(db, await me(req)) }));
  app.post('/pool/tournaments/:id/join', limited(20), async (req) => ({ tournament: joinTournament(db, await me(req), parse(id, req.params).id) }));
  app.post('/pool/tournaments/:id/leave', async (req) => {
    leaveTournament(db, await me(req), parse(id, req.params).id);
    return { ok: true };
  });

  // Cue collection
  app.post('/pool/items/:item/buy', async (req) => ({ profile: buyItem(db, await me(req), parse(z.object({ item: z.string().max(40) }), req.params).item) }));
  app.post('/pool/items/:item/equip', async (req) => ({ profile: equipItem(db, await me(req), parse(z.object({ item: z.string().max(40) }), req.params).item) }));
}
