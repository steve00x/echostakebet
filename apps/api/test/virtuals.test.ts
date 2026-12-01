import { describe, expect, it } from 'vitest';
import { one } from '../src/db.ts';
import { balance } from '../src/services/wallet.ts';
import { drawRound, priceMatch, probabilities, seedHashOf, selectionWon, VIRTUAL_TEAMS } from '../src/services/virtuals.ts';
import { fund, makeApp, registerUser } from './helpers.ts';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

describe('virtual football model', () => {
  it('draws a full, repeatable round from the seed with all 16 teams once', () => {
    const a = drawRound('seed-1');
    expect(drawRound('seed-1')).toEqual(a);
    expect(drawRound('seed-2')).not.toEqual(a);
    const teams = a.flatMap((m) => [m.home, m.away]);
    expect(new Set(teams).size).toBe(16);
    for (const m of a) {
      expect(m.goals.filter((g) => g.side === 'home')).toHaveLength(m.homeScore);
      expect(m.goals.every((g, i) => i === 0 || g.minute >= m.goals[i - 1]!.minute)).toBe(true);
    }
  });

  it('prices with the house margin and grades every market', () => {
    const p = probabilities(1.4, 1.1);
    expect(p.home + p.draw + p.away).toBeCloseTo(1, 4);
    const odds = priceMatch(VIRTUAL_TEAMS[0]!.name, VIRTUAL_TEAMS[15]!.name, 0.1);
    const book = 1 / odds['1X2']['1'] + 1 / odds['1X2'].X + 1 / odds['1X2']['2'];
    expect(book).toBeGreaterThan(1.08);
    expect(odds['1X2']['1']).toBeLessThan(odds['1X2']['2']); // the stronger side is favourite
    expect(selectionWon('1X2', 'X', 1, 1)).toBe(true);
    expect(selectionWon('OU', 'O', 2, 1)).toBe(true);
    expect(selectionWon('GG', 'N', 2, 0)).toBe(true);
  });

  it('matches its long-run results to the prices (no hidden bias)', () => {
    let homeWins = 0;
    let n = 0;
    let fair = 0;
    for (let i = 0; i < 400; i++) {
      for (const m of drawRound(`sim-${i}`)) {
        n++;
        if (m.homeScore > m.awayScore) homeWins++;
        const o = priceMatch(m.home, m.away, 0);
        fair += 1 / o['1X2']['1'];
      }
    }
    expect(Math.abs(homeWins / n - fair / n)).toBeLessThan(0.03);
  });
});

describe('virtual football betting', () => {
  it('hides results until kick-off, takes bets on open rounds and settles them', async () => {
    const t = await makeApp();
    const u = await registerUser(t);
    fund(t.db, u.userId, 1000);
    const now = Date.now();
    t.virtuals.tick(now);
    const ov = (await t.app.inject('/api/v1/virtuals')).json();
    const open = ov.rounds.find((r: { status: string }) => r.status === 'open');
    expect(open.matches).toHaveLength(8);
    expect(open.matches[0].homeScore).toBeNull();
    expect(open.matches[0].goals).toBeNull();
    expect(open.serverSeed).toBeNull();

    const [m0, m1] = open.matches;
    const place = (payload: object) => t.app.inject({ method: 'POST', url: '/api/v1/virtuals/bets', headers: auth(u.token), payload });
    expect((await place({ roundId: open.id, selections: [{ matchId: m0.id, market: '1X2', pick: '1' }, { matchId: m0.id, market: 'OU', pick: 'O' }], stake: 50, idempotencyKey: 'vbet-0001' })).json().error.code).toBe('SAME_MATCH');
    const r = await place({ roundId: open.id, selections: [{ matchId: m0.id, market: '1X2', pick: '1' }, { matchId: m1.id, market: 'GG', pick: 'Y' }], stake: 100, idempotencyKey: 'vbet-0002' });
    expect(r.statusCode).toBe(201);
    const bet = r.json().bet;
    expect(bet.totalOdds).toBeCloseTo(m0.odds['1X2']['1'] * m1.odds.GG.Y, 1);
    expect(balance(t.db, u.userId)).toBe(900 * 100);
    // Same key again: no second charge.
    await place({ roundId: open.id, selections: [{ matchId: m0.id, market: '1X2', pick: '1' }], stake: 100, idempotencyKey: 'vbet-0002' });
    expect(balance(t.db, u.userId)).toBe(900 * 100);

    // Kick-off: no more bets; results are now visible.
    t.virtuals.tick(open.kickoffAt);
    expect((await place({ roundId: open.id, selections: [{ matchId: m0.id, market: '1X2', pick: '2' }], stake: 50, idempotencyKey: 'vbet-0003' })).json().error.code).toBe('BETTING_CLOSED');
    const playing = (await t.app.inject(`/api/v1/virtuals/rounds/${open.id}`)).json().round;
    expect(playing.status).toBe('playing');
    expect(playing.matches[0].homeScore).not.toBeNull();

    // Full time: settled, seed revealed and it matches the hash shown before.
    t.virtuals.tick(open.endsAt);
    const done = (await t.app.inject(`/api/v1/virtuals/rounds/${open.id}`)).json().round;
    expect(done.status).toBe('done');
    expect(seedHashOf(done.serverSeed)).toBe(open.seedHash);
    const res = drawRound(done.serverSeed);
    expect(res[0]!.homeScore).toBe(done.matches[0].homeScore);

    const won = selectionWon('1X2', '1', res[0]!.homeScore, res[0]!.awayScore) && selectionWon('GG', 'Y', res[1]!.homeScore, res[1]!.awayScore);
    const row = one(t.db, 'SELECT status, payout FROM virtual_bets WHERE id = ?', bet.id)!;
    expect(row.status).toBe(won ? 'won' : 'lost');
    expect(balance(t.db, u.userId)).toBe(900 * 100 + (won ? row.payout : 0));
    const mine = (await t.app.inject({ url: '/api/v1/virtuals/bets', headers: auth(u.token) })).json().items;
    expect(mine[0].selections[0].score).toMatch(/^\d+-\d+$/);
  });
});
