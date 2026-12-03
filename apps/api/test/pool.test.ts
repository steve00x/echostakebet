import { describe, expect, it } from 'vitest';
import { one, run } from '../src/db.ts';
import { botShot, poolTick, QUICK_WAIT_MS, TOURNAMENT } from '../src/services/pool.ts';
import { applyShot, canPlace, newGame, simulate, TABLE, type Ball, type PoolState } from '../../../packages/shared/pool.ts';
import { levelOf } from '../../../packages/shared/pool-items.ts';
import { makeApp, registerUser } from './helpers.ts';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const R = TABLE.ballR;

/** A state with only these balls on the table, the cue ball at `cue`, and groups set. */
function table(cue: { x: number; y: number }, others: Ball[], groups: PoolState['groups'] = ['solids', 'stripes']): PoolState {
  const s = newGame(0);
  s.breakShot = false;
  s.kitchen = false;
  s.ballInHand = false;
  s.groups = groups;
  s.balls = [{ n: 0, x: cue.x, y: cue.y, on: true }, ...others];
  return s;
}
/** Aim the cue ball so the object ball goes into pocket `pk`. */
const potShot = (s: PoolState, n: number, pk: { x: number; y: number }, power = 0.45) => {
  const cue = s.balls.find((b) => b.n === 0)!;
  const ob = s.balls.find((b) => b.n === n)!;
  const dx = pk.x - ob.x;
  const dy = pk.y - ob.y;
  const l = Math.sqrt(dx * dx + dy * dy);
  return { dx: ob.x - (dx / l) * 2 * R - cue.x, dy: ob.y - (dy / l) * 2 * R - cue.y, power, spin: 0 };
};
const CORNER = { x: TABLE.length / 2, y: TABLE.width / 2 };

describe('8-ball rules', () => {
  it('potting your own ball keeps the table; the wrong group first is a foul with ball in hand', () => {
    const s = table({ x: 0.3, y: 0.1 }, [{ n: 3, x: 0.7, y: 0.3, on: true }, { n: 11, x: -0.6, y: -0.3, on: true }, { n: 8, x: -0.5, y: 0.2, on: true }]);
    const good = applyShot(s, potShot(s, 3, CORNER));
    expect(good.outcome).toMatchObject({ foul: null, again: true, potted: [3] });
    expect(good.state.turn).toBe(0);
    const wrong = table({ x: 0.3, y: 0.1 }, [{ n: 11, x: 0.7, y: 0.3, on: true }, { n: 3, x: -0.6, y: -0.3, on: true }, { n: 8, x: -0.5, y: 0.2, on: true }]);
    const bad = applyShot(wrong, potShot(wrong, 11, CORNER));
    expect(bad.outcome.foul).toMatch(/wrong group/);
    expect(bad.state).toMatchObject({ turn: 1, ballInHand: true });
  });

  it('the first legal pot after the break decides the groups', () => {
    const s = table({ x: 0.3, y: 0.1 }, [{ n: 12, x: 0.7, y: 0.3, on: true }, { n: 2, x: -0.6, y: -0.3, on: true }, { n: 8, x: -0.5, y: 0.2, on: true }], [null, null]);
    const r = applyShot(s, potShot(s, 12, CORNER));
    expect(r.outcome.assigned).toBe('stripes');
    expect(r.state.groups).toEqual(['stripes', 'solids']);
  });

  it('a scratch is a foul; the cue ball comes back and the opponent has ball in hand', () => {
    // Straight into the corner with nothing in the way.
    const s = table({ x: 0.6, y: 0.0 }, [{ n: 3, x: -0.6, y: -0.3, on: true }, { n: 8, x: -0.5, y: 0.2, on: true }]);
    const r = applyShot(s, { dx: CORNER.x - 0.6, dy: CORNER.y, power: 0.5, spin: 0 });
    expect(r.outcome.foul).toMatch(/Scratch|did not hit/);
    expect(r.state.turn).toBe(1);
    expect(r.state.ballInHand).toBe(true);
    expect(r.state.balls.find((b) => b.n === 0)!.on).toBe(true);
  });

  it('the 8 ball: too early loses, after clearing your group wins', () => {
    const early = table({ x: 0.3, y: 0.1 }, [{ n: 8, x: 0.7, y: 0.3, on: true }, { n: 3, x: -0.6, y: -0.3, on: true }]);
    const lost = applyShot(early, potShot(early, 8, CORNER));
    expect(lost.state.winner).toBe(1);
    const late = table({ x: 0.3, y: 0.1 }, [{ n: 8, x: 0.7, y: 0.3, on: true }, { n: 12, x: -0.6, y: -0.3, on: true }]);
    const won = applyShot(late, potShot(late, 8, CORNER));
    expect(won.state.winner).toBe(0);
    expect(won.state.endReason).toMatch(/8 ball/);
  });

  it('the same shot always gives the same result (server and phone agree)', () => {
    const g = newGame(0);
    const shot = { dx: 1, dy: 0.0031, power: 0.93, spin: 0.4 };
    expect(JSON.stringify(simulate(g.balls, shot).balls)).toBe(JSON.stringify(simulate(g.balls, shot).balls));
  });

  it('ball in hand: only on free cloth, and behind the line on the break', () => {
    const g = newGame(0);
    expect(canPlace(g.balls, { x: -0.8, y: 0 }, true)).toBe(true);
    expect(canPlace(g.balls, { x: 0.2, y: 0 }, true)).toBe(false); // past the head string
    expect(canPlace(g.balls, { x: 0.56, y: 0 }, false)).toBe(false); // on top of the 1 ball
    expect(canPlace(g.balls, { x: 2, y: 0 }, false)).toBe(false); // off the table
  });

  it('the computer finds an easy pot', () => {
    const s = table({ x: 0.3, y: 0.1 }, [{ n: 3, x: 0.7, y: 0.3, on: true }, { n: 11, x: -0.6, y: -0.3, on: true }, { n: 8, x: -0.5, y: 0.2, on: true }]);
    let pots = 0;
    for (let i = 0; i < 6; i++) if (applyShot(s, botShot(s, 3)).outcome.potted.includes(3)) pots++;
    expect(pots).toBeGreaterThanOrEqual(4);
  });
});

async function setup() {
  const t = await makeApp();
  const req = (token: string, method: 'GET' | 'POST', url: string, payload?: object) => t.app.inject({ method, url: `/api/v1${url}`, headers: auth(token), ...(payload ? { payload } : {}) });
  return { t, req };
}

describe('pool matches', () => {
  it('Quick Match pairs two players; only the player whose turn it is may shoot; the server decides', async () => {
    const { t, req } = await setup();
    const a = await registerUser(t, '0711000001');
    const b = await registerUser(t, '0711000002');
    const m1 = (await req(a.token, 'POST', '/pool/quick')).json().match;
    expect(m1.status).toBe('waiting');
    const m2 = (await req(b.token, 'POST', '/pool/quick')).json().match;
    expect(m2).toMatchObject({ id: m1.id, status: 'playing' });
    run(t.db, 'UPDATE pool_matches SET turn_started_at = ? WHERE id = ?', Date.now() - 1000, m1.id);
    const st = (await req(a.token, 'GET', `/pool/matches/${m1.id}`)).json().match;
    const shooter = st.state.turn === 0 ? a : b;
    const other = shooter === a ? b : a;
    const shot = { seq: 0, dx: 1, dy: 0.002, power: 1, spin: 0, place: { x: -0.8, y: 0 } };
    expect((await req(other.token, 'POST', `/pool/matches/${m1.id}/shot`, shot)).statusCode).toBe(403); // not your turn
    expect((await req(shooter.token, 'POST', `/pool/matches/${m1.id}/shot`, { ...shot, place: { x: 0.3, y: 0 } })).statusCode).toBe(400); // past the line
    expect((await req(shooter.token, 'POST', `/pool/matches/${m1.id}/shot`, { ...shot, power: 3 })).statusCode).toBe(400);
    const res = (await req(shooter.token, 'POST', `/pool/matches/${m1.id}/shot`, shot)).json();
    expect(res.seq).toBe(1);
    expect(res.state.breakShot).toBe(false);
    // The same shot again with the old number is refused (no double shots / replays).
    expect((await req(shooter.token, 'POST', `/pool/matches/${m1.id}/shot`, shot)).statusCode).toBe(409);
  });

  it('nobody else waiting: the computer joins and takes its turns; resigning ends the match with rewards', async () => {
    const { t, req } = await setup();
    const a = await registerUser(t, '0711000001');
    const m = (await req(a.token, 'POST', '/pool/quick')).json().match;
    poolTick(t.db, Date.now() + QUICK_WAIT_MS + 100);
    let st = (await req(a.token, 'GET', `/pool/matches/${m.id}`)).json().match;
    expect(st.status).toBe('playing');
    expect(st.players[1]).toMatchObject({ bot: true, name: expect.stringContaining('EchoBot') });
    // Make it the computer's turn and let it play.
    const s: PoolState = st.state;
    s.turn = 1;
    run(t.db, 'UPDATE pool_matches SET state = ?, turn_started_at = ? WHERE id = ?', JSON.stringify(s), Date.now() - 5000, m.id);
    poolTick(t.db);
    st = (await req(a.token, 'GET', `/pool/matches/${m.id}`)).json().match;
    expect(st.seq).toBe(1);
    const played: PoolState = JSON.parse(one(t.db, 'SELECT state FROM pool_matches WHERE id = ?', m.id)!.state);
    played.shots = 6;
    run(t.db, 'UPDATE pool_matches SET state = ? WHERE id = ?', JSON.stringify(played), m.id);
    expect((await req(a.token, 'POST', `/pool/matches/${m.id}/resign`)).statusCode).toBe(200);
    st = (await req(a.token, 'GET', `/pool/matches/${m.id}`)).json().match;
    expect(st).toMatchObject({ status: 'finished', winner: 1 });
    const me = (await req(a.token, 'GET', '/pool/me')).json().profile;
    expect(me).toMatchObject({ losses: 1, wins: 0, streak: 0, xp: 20, coins: 5 });
  });

  it('running out of time gives ball in hand; three in a row loses', async () => {
    const { t, req } = await setup();
    const a = await registerUser(t, '0711000001');
    const m = (await req(a.token, 'POST', '/pool/bot')).json().match;
    const s: PoolState = m.state;
    s.turn = 0;
    run(t.db, 'UPDATE pool_matches SET state = ? WHERE id = ?', JSON.stringify(s), m.id);
    for (let i = 0; i < 3; i++) {
      run(t.db, 'UPDATE pool_matches SET turn_started_at = ? WHERE id = ?', Date.now() - 60_000, m.id);
      const now = one(t.db, 'SELECT state FROM pool_matches WHERE id = ?', m.id)!;
      const st: PoolState = JSON.parse(now.state);
      st.turn = 0; // always the player's turn for this test
      run(t.db, 'UPDATE pool_matches SET state = ? WHERE id = ?', JSON.stringify(st), m.id);
      poolTick(t.db);
    }
    const end = (await req(a.token, 'GET', `/pool/matches/${m.id}`)).json().match;
    expect(end).toMatchObject({ status: 'finished', winner: 1, endReason: 'Opponent ran out of time' });
  });

  it('a resign before 4 shots earns nothing and is not on the record', async () => {
    const { t, req } = await setup();
    const a = await registerUser(t, '0711000001');
    const b = await registerUser(t, '0711000002');
    const room = (await req(a.token, 'POST', '/pool/rooms')).json().match;
    await req(b.token, 'POST', '/pool/rooms/join', { code: room.code });
    await req(b.token, 'POST', `/pool/matches/${room.id}/resign`);
    expect((await req(a.token, 'GET', '/pool/me')).json().profile).toMatchObject({ wins: 0, xp: 0, coins: 0, rating: 1200, achievements: [] });
  });

  it('private rooms: a code to share, the friend joins with it; strangers can not see the code', async () => {
    const { t, req } = await setup();
    const a = await registerUser(t, '0711000001');
    const b = await registerUser(t, '0711000002');
    const room = (await req(a.token, 'POST', '/pool/rooms')).json().match;
    expect(room.code).toMatch(/^[A-Z0-9]{6}$/);
    const joined = (await req(b.token, 'POST', '/pool/rooms/join', { code: room.code.toLowerCase() })).json().match;
    expect(joined).toMatchObject({ id: room.id, status: 'playing', code: null });
    expect((await req(b.token, 'POST', '/pool/rooms/join', { code: 'NOPE99' })).statusCode).toBe(404);
  });

  it('wins earn XP, coins and rating; coins unlock cues; locked items can not be equipped', async () => {
    const { t, req } = await setup();
    const a = await registerUser(t, '0711000001');
    const b = await registerUser(t, '0711000002');
    const room = (await req(a.token, 'POST', '/pool/rooms')).json().match;
    await req(b.token, 'POST', '/pool/rooms/join', { code: room.code });
    // Resigning straight away earns nothing (anti-farming)...
    const quick = (await req(a.token, 'GET', '/pool/me')).json().profile;
    expect(quick.xp).toBe(0);
    // ...but after a real game the winner is rewarded.
    const played: PoolState = JSON.parse(one(t.db, 'SELECT state FROM pool_matches WHERE id = ?', room.id)!.state);
    played.shots = 8;
    run(t.db, 'UPDATE pool_matches SET state = ? WHERE id = ?', JSON.stringify(played), room.id);
    await req(b.token, 'POST', `/pool/matches/${room.id}/resign`);
    const pa = (await req(a.token, 'GET', '/pool/me')).json().profile;
    expect(pa).toMatchObject({ wins: 1, streak: 1, xp: 120, coins: 60, achievements: ['first-win'] });
    expect(pa.rating).toBeGreaterThan(1200);
    expect((await req(b.token, 'GET', '/pool/me')).json().profile.rating).toBeLessThan(1200);
    // Buying: not enough coins, then enough.
    expect((await req(a.token, 'POST', '/pool/items/cue-carbon/buy')).statusCode).toBe(400);
    run(t.db, 'UPDATE pool_profiles SET coins = 1000 WHERE user_id = ?', a.userId);
    const bought = (await req(a.token, 'POST', '/pool/items/cue-carbon/buy')).json().profile;
    expect(bought.coins).toBe(400);
    expect((await req(a.token, 'POST', '/pool/items/cue-carbon/equip')).json().profile.equipped.cue).toBe('cue-carbon');
    expect((await req(a.token, 'POST', '/pool/items/cue-sovereign/equip')).statusCode).toBe(403); // level 12
    expect((await req(a.token, 'POST', '/pool/items/cue-sovereign/buy')).statusCode).toBe(400);
    // Leaderboards.
    expect((await req(a.token, 'GET', '/pool/leaderboard?period=weekly')).json().rows[0]).toMatchObject({ userId: a.userId, wins: 1 });
    expect((await req(a.token, 'GET', '/pool/leaderboard?period=all')).json().rows[0].userId).toBe(a.userId);
    expect(levelOf(0)).toBe(1);
    expect(levelOf(100)).toBe(2);
    expect(levelOf(300)).toBe(3);
  });

  it('tournaments: join, empty seats fill with the computer, win every round with real shots, become champion', async () => {
    const { t, req } = await setup();
    const a = await registerUser(t, '0711000001');
    const open = (await req(a.token, 'GET', '/pool/tournaments')).json().tournaments.find((x: { status: string }) => x.status === 'open');
    expect((await req(a.token, 'POST', `/pool/tournaments/${open.id}/join`)).json().tournament.joined).toBe(true);
    poolTick(t.db, Date.now() + TOURNAMENT.fillAfterMs + 1000);
    let tour = (await req(a.token, 'GET', '/pool/tournaments')).json().tournaments.find((x: { id: number }) => x.id === open.id);
    expect(tour).toMatchObject({ status: 'running', roundName: 'Quarter-final' });
    expect(tour.players).toHaveLength(8);
    for (let round = 1; round <= 3; round++) {
      const m = one(t.db, "SELECT * FROM pool_matches WHERE tournament_id = ? AND status = 'playing' AND (p1 = ? OR p2 = ?)", open.id, a.userId, a.userId);
      expect(m, `round ${round}`).toBeTruthy();
      const seat = (m!.p1 === a.userId ? 0 : 1) as 0 | 1;
      // Set up a finish: only the 8 ball left for the player, lined up for the corner.
      const s = table({ x: 0.3, y: 0.1 }, [{ n: 8, x: 0.7, y: 0.3, on: true }, { n: 12, x: -0.6, y: -0.3, on: true }], seat === 0 ? ['solids', 'stripes'] : ['stripes', 'solids']);
      s.turn = seat;
      run(t.db, 'UPDATE pool_matches SET state = ?, turn_started_at = ? WHERE id = ?', JSON.stringify(s), Date.now() - 1000, m!.id);
      const shot = { seq: m!.seq, ...potShot(s, 8, CORNER) };
      const r = (await req(a.token, 'POST', `/pool/matches/${m!.id}/shot`, shot)).json();
      expect(r.state.winner, `round ${round}`).toBe(seat);
    }
    tour = (await req(a.token, 'GET', '/pool/tournaments')).json().tournaments.find((x: { id: number }) => x.id === open.id);
    expect(tour).toMatchObject({ status: 'finished', winner: expect.any(String) });
    expect(tour.matches).toHaveLength(7); // 4 + 2 + 1
    const me = (await req(a.token, 'GET', '/pool/me')).json().profile;
    expect(me.achievements).toContain('champion');
    expect(me.coins).toBeGreaterThanOrEqual(TOURNAMENT.prize);
    // A new open tournament is always there for the next players.
    expect((await req(a.token, 'GET', '/pool/tournaments')).json().tournaments.some((x: { status: string }) => x.status === 'open')).toBe(true);
  });
});
