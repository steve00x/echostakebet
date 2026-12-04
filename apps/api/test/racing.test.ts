import { describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { one, run } from '../src/db.ts';
import { balance } from '../src/services/wallet.ts';
import { updateSettings } from '../src/services/settings.ts';
import { CLOSE_BEFORE_MS, drawRace, placeRacingBet, FREE_CREDITS, RACE_EVERY_MS, RACE_PLAY_MS, racingTick, seedHashOf, verifyRace } from '../src/services/racing.ts';
import { fund, makeApp, registerUser } from './helpers.ts';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

describe('race model', () => {
  it('the same seed always gives the same race; the order is a full finish of the 8 runners', () => {
    const seed = 'a'.repeat(64);
    const a = drawRace(seed, 0.1);
    const b = drawRace(seed, 0.1);
    expect(a.order).toEqual(b.order);
    expect([...a.order].sort()).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(new Set(a.runners.map((r) => r.horse)).size).toBe(8);
    expect(verifyRace(seed, 0.1)).toEqual({ seedHash: seedHashOf(seed), finish: a.order });
    // Shorter odds for stronger horses; placing is easier than winning.
    const byRating = [...a.runners].sort((x, y) => y.rating - x.rating);
    expect(byRating[0]!.win).toBeLessThanOrEqual(byRating[7]!.win);
    for (const r of a.runners) expect(r.place).toBeLessThanOrEqual(r.win);
  });

  it('is fair over many races: winners match the odds, and the return is about 1 - margin', () => {
    let staked = 0;
    let returned = 0;
    let favWins = 0;
    let favP = 0;
    const N = 3000;
    for (let i = 0; i < N; i++) {
      const d = drawRace(randomBytes(32).toString('hex'), 0.1);
      // Back every horse to win with 1 unit.
      for (const r of d.runners) {
        staked += 1;
        if (d.order[0] === r.no) returned += r.win;
      }
      const fav = d.pWin.indexOf(Math.max(...d.pWin));
      favP += d.pWin[fav]!;
      if (d.order[0] === d.runners[fav]!.no) favWins++;
    }
    expect(returned / staked).toBeGreaterThan(0.84);
    expect(returned / staked).toBeLessThan(0.96);
    expect(Math.abs(favWins - favP) / N).toBeLessThan(0.03);
  });
});

async function setup() {
  const t = await makeApp();
  const req = (token: string | null, method: 'GET' | 'POST', url: string, payload?: object) =>
    t.app.inject({ method, url: `/api/v1${url}`, ...(token ? { headers: auth(token) } : {}), ...(payload ? { payload } : {}) });
  const player = await registerUser(t, '0712300401');
  return { t, req, player };
}
let keyN = 0;
const key = () => `racing-key-${++keyN}-${Date.now()}`;

describe('racing: free play and real money', () => {
  it('free play by default: bets use free credits, settle from the fixed result, and credits top up daily', async () => {
    const { t, req, player } = await setup();
    const t0 = Math.ceil(Date.now() / RACE_EVERY_MS) * RACE_EVERY_MS - 60_000;
    racingTick(t.db, t0);
    const ov = (await req(player.token, 'GET', '/racing')).json();
    expect(ov.mode).toBe('free');
    expect(ov.me).toMatchObject({ currency: 'free', credits: FREE_CREDITS });
    const race = ov.races.find((r: { status: string }) => r.status === 'open');
    expect(race.runners).toHaveLength(8);
    expect(race.finish).toBeNull(); // hidden while betting is open
    expect(race.serverSeed).toBeNull();

    const fav = [...race.runners].sort((a: { win: number }, b: { win: number }) => a.win - b.win)[0];
    const bet = (await req(player.token, 'POST', '/racing/bets', { raceId: race.id, type: 'win', picks: [fav.no], stake: 100, idempotencyKey: key() })).json().bet;
    expect(bet).toMatchObject({ type: 'win', currency: 'free', stake: 10_000, odds: fav.win, status: 'open' });
    expect(one(t.db, 'SELECT fun_credits AS c FROM users WHERE id = ?', player.userId)!.c).toBe(FREE_CREDITS - 10_000);
    expect(balance(t.db, player.userId)).toBe(0); // real wallet untouched

    // Forecast needs two different horses.
    expect((await req(player.token, 'POST', '/racing/bets', { raceId: race.id, type: 'forecast', picks: [1, 1], stake: 10, idempotencyKey: key() })).statusCode).toBe(400);
    // Betting closes 15 s before the off.
    expect(() => placeRacingBet(t.db, player.userId, { raceId: race.id, type: 'win', picks: [1], stake: 10, idempotencyKey: key() }, race.offAt - CLOSE_BEFORE_MS + 1)).toThrow(/closed/);

    // Race off: the result is shown; after it, the bet settles.
    racingTick(t.db, race.offAt);
    const running = (await req(player.token, 'GET', `/racing/races/${race.id}`)).json().race;
    expect(running.status).toBe('running');
    expect(running.finish).toHaveLength(8);
    racingTick(t.db, race.offAt + RACE_PLAY_MS);
    const done = (await req(player.token, 'GET', `/racing/races/${race.id}`)).json().race;
    expect(done.status).toBe('done');
    expect(seedHashOf(done.serverSeed)).toBe(race.seedHash);
    const settled = (await req(player.token, 'GET', '/racing/bets')).json().bets[0];
    const won = done.finish[0] === fav.no;
    expect(settled.status).toBe(won ? 'won' : 'lost');
    expect(one(t.db, 'SELECT fun_credits AS c FROM users WHERE id = ?', player.userId)!.c).toBe(FREE_CREDITS - 10_000 + (won ? Math.round(10_000 * fav.win) : 0));

    // Next day: topped back up to 1,000 if below.
    run(t.db, 'UPDATE users SET fun_credits = 500, fun_refill_at = 0 WHERE id = ?', player.userId);
    expect((await req(player.token, 'GET', '/racing')).json().me.credits).toBe(FREE_CREDITS);
  });

  it('real money only when switched on, and only for players allowed to bet money', async () => {
    const { t, req, player } = await setup();
    updateSettings(t.db, { racingMode: 'real' });
    const t0 = Math.ceil(Date.now() / RACE_EVERY_MS) * RACE_EVERY_MS - 60_000;
    racingTick(t.db, t0);
    fund(t.db, player.userId, 500);
    const ov = (await req(player.token, 'GET', '/racing')).json();
    expect(ov.me.currency).toBe('real');
    const race = ov.races.find((r: { status: string }) => r.status === 'open');
    const bet = (await req(player.token, 'POST', '/racing/bets', { raceId: race.id, type: 'place', picks: [3], stake: 50, idempotencyKey: key() })).json().bet;
    expect(bet).toMatchObject({ currency: 'real', stake: 5_000 });
    expect(balance(t.db, player.userId)).toBe(50_000 - 5_000);
    expect(one(t.db, "SELECT kind FROM ledger WHERE user_id = ? ORDER BY id DESC LIMIT 1", player.userId)!.kind).toBe('racing_stake');

    // A player outside Kenya keeps playing with free credits.
    const abroad = await registerUser(t, '+447700900123').catch(() => null);
    if (abroad) expect((await req(abroad.token, 'GET', '/racing')).json().me.currency).toBe('free');

    // Switched off: no bets at all.
    updateSettings(t.db, { racingEnabled: false });
    expect((await req(player.token, 'POST', '/racing/bets', { raceId: race.id, type: 'win', picks: [1], stake: 50, idempotencyKey: key() })).statusCode).toBe(403);
  });
});
