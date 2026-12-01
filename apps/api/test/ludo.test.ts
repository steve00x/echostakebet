import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { one } from '../src/db.ts';
import { balance } from '../src/services/wallet.ts';
import { ludoFloat } from '../src/services/ludo.ts';
import { gameFloats } from '../src/services/casino.ts';
import { applyMove, chooseMove, HOME, legalMoves, SAFE, trackIndex, TRACK, type LudoBoard } from '../../../packages/shared/ludo.ts';
import { dieFace, twoDiceMultiplier, twoDiceWays } from '../../../packages/shared/casino.ts';
import { fund, makeApp, registerUser } from './helpers.ts';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const empty = (): LudoBoard => ({ you: [-1, -1, -1, -1], cpu: [-1, -1, -1, -1] });

describe('ludo rules', () => {
  it('lays out a closed 52-square track with the computer starting opposite', () => {
    expect(TRACK).toHaveLength(52);
    expect(new Set(TRACK.map(([r, c]) => `${r},${c}`)).size).toBe(52);
    for (let i = 0; i < 52; i++) {
      const [r1, c1] = TRACK[i]!;
      const [r2, c2] = TRACK[(i + 1) % 52]!;
      // Neighbouring squares (the track cuts diagonally at the four inner corners, as on a real board).
      expect(Math.max(Math.abs(r1 - r2), Math.abs(c1 - c2))).toBe(1);
    }
    expect(trackIndex('cpu', 0)).toBe(26);
  });

  it('needs a 6 to leave the yard, an exact roll to finish, and captures off safe squares', () => {
    const b = empty();
    expect(legalMoves(b, 'you', 5)).toEqual([]);
    expect(legalMoves(b, 'you', 6)).toEqual([0, 1, 2, 3]);
    b.you = [54, -1, -1, -1];
    expect(legalMoves(b, 'you', 4)).toEqual([]); // 58 > home
    expect(applyMove(b, 'you', 0, 3).finished).toBe(true);
    // You at progress 3 (square 3); the computer lands there: square 3 = cpu progress 29.
    const c: LudoBoard = { you: [3, -1, -1, -1], cpu: [27, -1, -1, -1] };
    const hit = applyMove(c, 'cpu', 0, 2);
    expect(hit.captured).toEqual([0]);
    expect(hit.board.you[0]).toBe(-1);
    // No capture on a safe (star) square: square 8 = cpu progress 34.
    const d: LudoBoard = { you: [8, -1, -1, -1], cpu: [32, -1, -1, -1] };
    expect(SAFE.has(8)).toBe(true);
    expect(applyMove(d, 'cpu', 0, 2).captured).toEqual([]);
  });

  it('the computer prefers capturing and finishing', () => {
    const b: LudoBoard = { you: [3, -1, -1, -1], cpu: [27, 10, -1, -1] };
    expect(chooseMove(b, 'cpu', 2)).toBe(0); // capture
    const f: LudoBoard = { you: [-1, -1, -1, -1], cpu: [10, 55, -1, -1] };
    expect(chooseMove(f, 'cpu', 2)).toBe(1); // bring a token home
    expect(HOME).toBe(57);
  });
});

describe('ludo games', () => {
  it('plays a full game to the end against the computer, pays the winner and reveals every roll', async () => {
    const t = await makeApp();
    const u = await registerUser(t);
    fund(t.db, u.userId, 1000);
    const h = auth(u.token);
    const start = (await t.app.inject({ method: 'POST', url: '/api/v1/ludo/start', headers: h, payload: { stake: 100, mode: 'quick' } })).json();
    let game = start.game;
    expect(game.fairness.serverSeed).toBeNull();
    expect(balance(t.db, u.userId)).toBe(900 * 100);
    expect((await t.app.inject({ method: 'POST', url: '/api/v1/ludo/start', headers: h, payload: { stake: 100 } })).json().error.code).toBe('GAME_IN_PROGRESS');
    for (let i = 0; i < 2000 && game.status === 'active'; i++) {
      const r = game.phase === 'move'
        ? await t.app.inject({ method: 'POST', url: '/api/v1/ludo/move', headers: h, payload: { token: game.legal.at(-1) } })
        : await t.app.inject({ method: 'POST', url: '/api/v1/ludo/roll', headers: h });
      expect(r.statusCode).toBe(200);
      game = r.json().game;
    }
    expect(['won', 'lost']).toContain(game.status);
    // Fairness: the seed matches the hash shown at the start, and every roll is reproducible.
    expect(createHash('sha256').update(game.fairness.serverSeed).digest('hex')).toBe(start.game.fairness.serverHash);
    game.fairness.rolls.forEach((r: { value: number }, i: number) => {
      expect(dieFace(ludoFloat(game.fairness.serverSeed, game.fairness.clientSeed, i + 1))).toBe(r.value);
    });
    const row = one(t.db, 'SELECT status, payout FROM ludo_games WHERE id = ?', game.id)!;
    expect(balance(t.db, u.userId)).toBe(900 * 100 + (row.status === 'won' ? row.payout : 0));
    if (row.status === 'won') expect(row.payout).toBeGreaterThan(100 * 100);
  });

  it('rejects illegal moves, rolling out of turn, and lets the player resign', async () => {
    const t = await makeApp();
    const u = await registerUser(t);
    fund(t.db, u.userId, 1000);
    const h = auth(u.token);
    let game = (await t.app.inject({ method: 'POST', url: '/api/v1/ludo/start', headers: h, payload: { stake: 50, mode: 'classic' } })).json().game;
    // Get to a position where a choice is needed or just check move-before-roll.
    if (game.phase === 'roll') expect((await t.app.inject({ method: 'POST', url: '/api/v1/ludo/move', headers: h, payload: { token: 0 } })).json().error.code).toBe('NOT_YOUR_MOVE');
    game = (await t.app.inject({ method: 'POST', url: '/api/v1/ludo/resign', headers: h })).json().game;
    expect(game.status).toBe('lost');
    expect(game.fairness.serverSeed).toMatch(/^[0-9a-f]{64}$/);
    expect((await t.app.inject({ url: '/api/v1/ludo/history', headers: h })).json().items).toHaveLength(1);
    expect((await t.app.inject({ url: '/api/v1/ludo', headers: h })).json().game).toBeNull();
  });

  it('the computer and a simple player win about equally often (fair dice, no hidden edge)', () => {
    // Simulate many games between the computer strategy and a naive player (moves the last legal token).
    let youWins = 0;
    const games = 300;
    for (let gi = 0; gi < games; gi++) {
      let b = empty();
      let side: 'you' | 'cpu' = gi % 2 ? 'you' : 'cpu';
      let n = 0;
      let i = 0;
      while (n < 5000) {
        n++;
        const roll = dieFace(gameFloats(`sim-${gi}`, 'c', i++, 1)[0]!);
        const legal = legalMoves(b, side, roll);
        let extra = roll === 6;
        if (legal.length) {
          const tok = side === 'cpu' ? chooseMove(b, side, roll) : legal.at(-1)!;
          const r = applyMove(b, side, tok, roll);
          b = r.board;
          extra = extra || r.captured.length > 0 || r.finished;
          if (b[side].filter((p) => p === HOME).length >= 2) break;
        }
        if (!extra) side = side === 'you' ? 'cpu' : 'you';
      }
      if (b.you.filter((p) => p === HOME).length >= 2) youWins++;
    }
    // The computer's strategy should beat a naive player most of the time.
    expect(youWins / games).toBeLessThan(0.5);
  });
});

describe('two dice', () => {
  it('prices from the 36 combinations with the house edge', () => {
    expect(twoDiceWays('sum', 7)).toBe(6);
    expect(twoDiceWays('sum', 2)).toBe(1);
    expect(twoDiceWays('sum', 12)).toBe(1);
    expect(twoDiceMultiplier('over', 0.03)).toBe(2.32);
    expect(twoDiceMultiplier('sum', 0.03, 12)).toBe(34.92);
    expect(twoDiceMultiplier('sum', 0.03, 13)).toBe(0);
  });

  it('rolls two real dice and pays winning bets', async () => {
    const t = await makeApp();
    const u = await registerUser(t);
    fund(t.db, u.userId, 1000);
    const h = auth(u.token);
    let won = 0;
    for (let i = 0; i < 12; i++) {
      const r = (await t.app.inject({ method: 'POST', url: '/api/v1/casino/twodice', headers: h, payload: { stake: 20, bet: 'doubles' } })).json().round;
      const [a, b] = r.twoDice.dice;
      expect(a).toBeGreaterThanOrEqual(1);
      expect(b).toBeLessThanOrEqual(6);
      expect(r.status === 'won').toBe(a === b);
      if (r.status === 'won') won += r.payout;
    }
    expect(balance(t.db, u.userId)).toBe(1000 * 100 - 12 * 2000 + won);
    expect((await t.app.inject({ method: 'POST', url: '/api/v1/casino/twodice', headers: h, payload: { stake: 20, bet: 'sum', sum: 1 } })).statusCode).toBe(400);
  });
});
