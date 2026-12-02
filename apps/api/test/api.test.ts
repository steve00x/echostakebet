import { describe, expect, it } from 'vitest';
import { all, one, run } from '../src/db.ts';
import { balance } from '../src/services/wallet.ts';
import { settleMatch } from '../src/services/bets.ts';
import { tick } from '../src/services/engine.ts';
import { firstActiveOutcome, finishMatch, fund, lastCode, makeApp, registerUser, seededRng } from './helpers.ts';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

describe('catalog', () => {
  it('lists sports, matches and match detail', async () => {
    const t = await makeApp();
    const sports = (await t.app.inject('/api/v1/sports')).json().sports;
    expect(sports.map((s: { slug: string }) => s.slug)).toContain('soccer');
    const list = (await t.app.inject('/api/v1/matches?sport=soccer&tab=upcoming&limit=5')).json();
    expect(list.matches).toHaveLength(5);
    expect(list.matches[0].mainMarket.outcomes).toHaveLength(3);
    const detail = (await t.app.inject(`/api/v1/matches/${list.matches[0].id}`)).json().match;
    expect(detail.markets.map((m: { code: string }) => m.code)).toEqual(['1X2', 'DC', 'OU', 'BTTS']);
    expect((await t.app.inject('/api/v1/matches/999999')).statusCode).toBe(404);
    expect((await t.app.inject('/api/v1/matches?tab=bogus')).statusCode).toBe(400);
  });

  it('searches teams safely', async () => {
    const t = await makeApp();
    const r = (await t.app.inject('/api/v1/search?q=Rangers')).json();
    expect(r.matches.every((m: { home: string; away: string; competition: { name: string } }) =>
      /rangers/i.test(m.home + m.away + m.competition.name))).toBe(true);
    expect((await t.app.inject('/api/v1/search?q=%25%25')).json().matches).toEqual([]);
  });
});

describe('auth', () => {
  it('registers, verifies, refreshes with rotation and logs out', async () => {
    const t = await makeApp();
    const { token, cookie } = await registerUser(t);
    expect((await t.app.inject({ url: '/api/v1/me', headers: auth(token) })).json().user.phone).toBe('0712345678');

    // Refresh requires the CSRF header.
    const noHeader = await t.app.inject({ method: 'POST', url: '/api/v1/auth/refresh', cookies: { es_rt: cookie.value } });
    expect(noHeader.statusCode).toBe(403);
    const r = await t.app.inject({ method: 'POST', url: '/api/v1/auth/refresh', headers: { 'x-echostake': '1' }, cookies: { es_rt: cookie.value } });
    expect(r.statusCode).toBe(200);
    const rotated = r.cookies.find((c) => c.name === 'es_rt')!.value;
    expect(rotated).not.toBe(cookie.value);

    // Reusing the old token (after the one-minute grace for tabs refreshing together) is
    // detected and kills all sessions.
    t.db.prepare('UPDATE refresh_tokens SET replaced_at = replaced_at - 120000 WHERE replaced_at IS NOT NULL').run();
    const reuse = await t.app.inject({ method: 'POST', url: '/api/v1/auth/refresh', headers: { 'x-echostake': '1' }, cookies: { es_rt: cookie.value } });
    expect(reuse.statusCode).toBe(401);
    const after = await t.app.inject({ method: 'POST', url: '/api/v1/auth/refresh', headers: { 'x-echostake': '1' }, cookies: { es_rt: rotated } });
    expect(after.statusCode).toBe(401);
  });

  it('rejects bad input, duplicate phones and wrong passwords, then locks', async () => {
    const t = await makeApp();
    const bad = await t.app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: { phone: '123', password: 'short', acceptTerms: true, confirmAge: true } });
    expect(bad.statusCode).toBe(400);
    await registerUser(t);
    const dup = await t.app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: { phone: '0712345678', password: 'another-pass', acceptTerms: true, confirmAge: true } });
    expect(dup.json().error.code).toBe('PHONE_TAKEN');
    for (let i = 0; i < 5; i++) {
      const r = await t.app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { phone: '0712345678', password: 'wrong-password' } });
      expect(r.statusCode).toBe(401);
    }
    const locked = await t.app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { phone: '0712345678', password: 'secret-pass-1' } });
    expect(locked.json().error.code).toBe('ACCOUNT_LOCKED');
  });

  it('resets a password with an OTP', async () => {
    const t = await makeApp();
    await registerUser(t);
    await t.app.inject({ method: 'POST', url: '/api/v1/auth/forgot', payload: { phone: '0712345678' } });
    const wrong = await t.app.inject({ method: 'POST', url: '/api/v1/auth/reset', payload: { phone: '0712345678', code: '000000', password: 'new-password-1' } });
    expect(wrong.statusCode).toBe(400);
    const ok = await t.app.inject({ method: 'POST', url: '/api/v1/auth/reset', payload: { phone: '0712345678', code: lastCode(t.sent), password: 'new-password-1' } });
    expect(ok.statusCode).toBe(200);
    const login = await t.app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { phone: '0712345678', password: 'new-password-1' } });
    expect(login.statusCode).toBe(200);
  });

  it('requires a bearer token on private routes', async () => {
    const t = await makeApp();
    expect((await t.app.inject('/api/v1/me')).statusCode).toBe(401);
    expect((await t.app.inject({ url: '/api/v1/me', headers: { authorization: 'Bearer nope' } })).json().error.code).toBe('TOKEN_EXPIRED');
  });
});

describe('rate limiting', () => {
  it('limits auth attempts per IP within the API scope', async () => {
    const { openDb } = await import('../src/db.ts');
    const { buildApp } = await import('../src/app.ts');
    const { SimulatedMpesa } = await import('../src/services/payments.ts');
    const { CrashGame } = await import('../src/services/crash.ts');
    const { VirtualLeague } = await import('../src/services/virtuals.ts');
    const db = openDb(':memory:');
    const app = await buildApp({ db, sms: { live: false, name: 'test', send: () => {} }, payments: new SimulatedMpesa(0), crash: new CrashGame(db), virtuals: new VirtualLeague(db) });
    const codes: number[] = [];
    for (let i = 0; i < 12; i++) {
      codes.push((await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { phone: '0712345678', password: 'x' } })).statusCode);
    }
    expect(codes.slice(0, 10).every((c) => c === 401)).toBe(true);
    expect(codes.at(-1)).toBe(429);
    // Non-API requests are never rate limited.
    expect((await app.inject('/some-page')).statusCode).not.toBe(429);
  });
});

describe('betting', () => {
  it('places a bet, debits the wallet once (idempotent) and pays out on win', async () => {
    const t = await makeApp();
    const { token, userId } = await registerUser(t);
    const o = firstActiveOutcome(t.db);
    const payload = { selections: [{ outcomeId: o.id, odds: o.odds }], stake: 100, idempotencyKey: 'test-key-0001' };

    const poor = await t.app.inject({ method: 'POST', url: '/api/v1/bets', headers: auth(token), payload });
    expect(poor.json().error.code).toBe('INSUFFICIENT_FUNDS');

    fund(t.db, userId, 500);
    const r = await t.app.inject({ method: 'POST', url: '/api/v1/bets', headers: auth(token), payload });
    expect(r.statusCode).toBe(201);
    const bet = r.json().bet;
    expect(bet.totalOdds).toBe(o.odds);
    expect(balance(t.db, userId)).toBe(40_000);

    const again = await t.app.inject({ method: 'POST', url: '/api/v1/bets', headers: auth(token), payload });
    expect(again.statusCode).toBe(200);
    expect(again.json().bet.id).toBe(bet.id);
    expect(balance(t.db, userId)).toBe(40_000);

    // Home win settles the "1" outcome as won.
    finishMatch(t.db, o.match_id, 2, 0);
    settleMatch(t.db, o.match_id);
    const settled = (await t.app.inject({ url: `/api/v1/bets/${bet.id}`, headers: auth(token) })).json().bet;
    expect(settled.status).toBe('won');
    expect(settled.payout).toBe(bet.potentialWin);
    expect(balance(t.db, userId)).toBe(40_000 + bet.potentialWin);
  });

  it('loses an accumulator when one leg loses', async () => {
    const t = await makeApp();
    const { token, userId } = await registerUser(t);
    fund(t.db, userId, 500);
    const a = firstActiveOutcome(t.db);
    const b = firstActiveOutcome(t.db, '1X2', [a.match_id]);
    const r = await t.app.inject({
      method: 'POST', url: '/api/v1/bets', headers: auth(token),
      payload: { selections: [{ outcomeId: a.id, odds: a.odds }, { outcomeId: b.id, odds: b.odds }], stake: 50, idempotencyKey: 'acca-key-0001' },
    });
    expect(r.statusCode).toBe(201);
    finishMatch(t.db, a.match_id, 1, 0);
    settleMatch(t.db, a.match_id);
    expect(one(t.db, 'SELECT status FROM bets WHERE id = ?', r.json().bet.id)!.status).toBe('open');
    finishMatch(t.db, b.match_id, 0, 3);
    settleMatch(t.db, b.match_id);
    expect(one(t.db, 'SELECT status FROM bets WHERE id = ?', r.json().bet.id)!.status).toBe('lost');
  });

  it('rejects changed odds unless accepted, same-match combos and suspended selections', async () => {
    const t = await makeApp();
    const { token, userId } = await registerUser(t);
    fund(t.db, userId, 1000);
    const o = firstActiveOutcome(t.db);
    const stale = { selections: [{ outcomeId: o.id, odds: o.odds + 0.5 }], stake: 20, idempotencyKey: 'odds-key-0001' };
    const r = await t.app.inject({ method: 'POST', url: '/api/v1/bets', headers: auth(token), payload: stale });
    expect(r.statusCode).toBe(409);
    expect(r.json().error.code).toBe('ODDS_CHANGED');
    const ok = await t.app.inject({ method: 'POST', url: '/api/v1/bets', headers: auth(token), payload: { ...stale, acceptOddsChanges: true } });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().bet.totalOdds).toBe(o.odds);

    const sibling = one(t.db, "SELECT * FROM outcomes WHERE match_id = ? AND id != ? AND status = 'active' LIMIT 1", o.match_id, o.id)!;
    const same = await t.app.inject({
      method: 'POST', url: '/api/v1/bets', headers: auth(token),
      payload: { selections: [{ outcomeId: o.id, odds: o.odds }, { outcomeId: sibling.id, odds: sibling.odds }], stake: 20, idempotencyKey: 'same-key-0001' },
    });
    expect(same.json().error.code).toBe('SAME_MATCH');

    run(t.db, "UPDATE outcomes SET status = 'suspended' WHERE id = ?", sibling.id);
    const susp = await t.app.inject({
      method: 'POST', url: '/api/v1/bets', headers: auth(token),
      payload: { selections: [{ outcomeId: sibling.id, odds: sibling.odds }], stake: 20, idempotencyKey: 'susp-key-0001' },
    });
    expect(susp.json().error.code).toBe('SELECTION_UNAVAILABLE');
  });

  it('cashes out an open bet', async () => {
    const t = await makeApp();
    const { token, userId } = await registerUser(t);
    fund(t.db, userId, 1000);
    const o = firstActiveOutcome(t.db);
    const bet = (await t.app.inject({
      method: 'POST', url: '/api/v1/bets', headers: auth(token),
      payload: { selections: [{ outcomeId: o.id, odds: o.odds }], stake: 100, idempotencyKey: 'cash-key-0001' },
    })).json().bet;
    expect(bet.cashout.payout).toBeGreaterThan(0);
    expect(bet.cashout.payout).toBeLessThan(10_000);
    const before = balance(t.db, userId);
    const r = await t.app.inject({ method: 'POST', url: `/api/v1/bets/${bet.id}/cashout`, headers: auth(token), payload: { expectedPayout: bet.cashout.payout } });
    expect(r.statusCode).toBe(200);
    expect(r.json().bet.status).toBe('cashed_out');
    expect(balance(t.db, userId)).toBe(before + bet.cashout.payout);
    const twice = await t.app.inject({ method: 'POST', url: `/api/v1/bets/${bet.id}/cashout`, headers: auth(token), payload: { expectedPayout: bet.cashout.payout } });
    expect(twice.json().error.code).toBe('CASHOUT_UNAVAILABLE');
  });

  it('blocks betting while on a self-exclusion break', async () => {
    const t = await makeApp();
    const { token, userId } = await registerUser(t);
    fund(t.db, userId, 100);
    await t.app.inject({ method: 'POST', url: '/api/v1/me/break', headers: auth(token), payload: { days: 1 } });
    const o = firstActiveOutcome(t.db);
    const r = await t.app.inject({
      method: 'POST', url: '/api/v1/bets', headers: auth(token),
      payload: { selections: [{ outcomeId: o.id, odds: o.odds }], stake: 20, idempotencyKey: 'excl-key-0001' },
    });
    expect(r.json().error.code).toBe('SELF_EXCLUDED');
  });

  it('shares a betslip by code', async () => {
    const t = await makeApp();
    const o = firstActiveOutcome(t.db);
    const { code } = (await t.app.inject({ method: 'POST', url: '/api/v1/share', payload: { outcomeIds: [o.id] } })).json();
    const shared = (await t.app.inject(`/api/v1/share/${code}`)).json().selections;
    expect(shared[0].outcomeId).toBe(o.id);
  });
});

describe('payments (simulated M-Pesa)', () => {
  it('credits a deposit once when the STK push is approved', async () => {
    const t = await makeApp();
    const { token, userId } = await registerUser(t);
    const r = await t.app.inject({ method: 'POST', url: '/api/v1/wallet/deposits', headers: auth(token), payload: { amount: 250 } });
    expect(r.statusCode).toBe(202);
    const p = r.json().payment;
    expect(p.status).toBe('pending');
    const ok = await t.app.inject({ method: 'POST', url: `/api/v1/payments/simulator/stk/${p.checkoutRequestId}`, headers: auth(token), payload: { approve: true } });
    expect(ok.json().payment.status).toBe('completed');
    expect(balance(t.db, userId)).toBe(25_000);
    // Replayed callback is ignored.
    await t.app.inject({ method: 'POST', url: `/api/v1/payments/simulator/stk/${p.checkoutRequestId}`, headers: auth(token), payload: { approve: true } });
    expect(balance(t.db, userId)).toBe(25_000);
  });

  it('does not credit a declined deposit and rejects callbacks without the secret', async () => {
    const t = await makeApp();
    const { token, userId } = await registerUser(t);
    const p = (await t.app.inject({ method: 'POST', url: '/api/v1/wallet/deposits', headers: auth(token), payload: { amount: 100 } })).json().payment;
    const forged = await t.app.inject({
      method: 'POST', url: '/api/v1/payments/mpesa/stk-callback/wrong-secret',
      payload: { Body: { stkCallback: { CheckoutRequestID: p.checkoutRequestId, ResultCode: 0, ResultDesc: 'ok', CallbackMetadata: { Item: [{ Name: 'Amount', Value: 100 }] } } } },
    });
    expect(forged.statusCode).toBe(404);
    await t.app.inject({ method: 'POST', url: `/api/v1/payments/simulator/stk/${p.checkoutRequestId}`, headers: auth(token), payload: { approve: false } });
    expect(balance(t.db, userId)).toBe(0);
  });

  it('enforces the daily deposit limit', async () => {
    const t = await makeApp();
    const { token } = await registerUser(t);
    await t.app.inject({ method: 'POST', url: '/api/v1/me/limits', headers: auth(token), payload: { dailyDepositLimit: 500 } });
    const r = await t.app.inject({ method: 'POST', url: '/api/v1/wallet/deposits', headers: auth(token), payload: { amount: 600 } });
    expect(r.json().error.code).toBe('DEPOSIT_LIMIT');
  });

  it('holds funds for a withdrawal and completes via B2C result', async () => {
    const t = await makeApp();
    const { token, userId } = await registerUser(t);
    fund(t.db, userId, 300);
    const tooMuch = await t.app.inject({ method: 'POST', url: '/api/v1/wallet/withdrawals', headers: auth(token), payload: { amount: 1000 } });
    expect(tooMuch.json().error.code).toBe('INSUFFICIENT_FUNDS');
    const r = await t.app.inject({ method: 'POST', url: '/api/v1/wallet/withdrawals', headers: auth(token), payload: { amount: 200 } });
    expect(r.statusCode).toBe(202);
    expect(balance(t.db, userId)).toBe(10_000);
    await new Promise((res) => setTimeout(res, 20));
    const p = (await t.app.inject({ url: `/api/v1/wallet/payments/${r.json().payment.id}`, headers: auth(token) })).json().payment;
    expect(p.status).toBe('completed');
  });
});

describe('jackpot', () => {
  it('accepts a full set of picks and pays bonuses on settlement', async () => {
    const t = await makeApp();
    const { token, userId } = await registerUser(t);
    fund(t.db, userId, 500);
    const jp = (await t.app.inject('/api/v1/jackpots')).json().current;
    expect(jp.matches).toHaveLength(12);
    const partial = await t.app.inject({
      method: 'POST', url: `/api/v1/jackpots/${jp.id}/bets`, headers: auth(token),
      payload: { picks: [{ matchId: jp.matches[0].id, pick: '1' }], idempotencyKey: 'jp-key-00001' },
    });
    expect(partial.json().error.code).toBe('INCOMPLETE_PICKS');
    const picks = jp.matches.map((m: { id: number }) => ({ matchId: m.id, pick: '1' }));
    const r = await t.app.inject({ method: 'POST', url: `/api/v1/jackpots/${jp.id}/bets`, headers: auth(token), payload: { picks, idempotencyKey: 'jp-key-00002' } });
    expect(r.statusCode).toBe(201);
    // 11 home wins + 1 draw => 11/12 correct.
    jp.matches.forEach((m: { id: number }, i: number) => {
      finishMatch(t.db, m.id, i === 0 ? 1 : 2, i === 0 ? 1 : 0);
      settleMatch(t.db, m.id);
    });
    const bet = one(t.db, 'SELECT * FROM bets WHERE id = ?', r.json().bet.id)!;
    expect(bet.status).toBe('won');
    expect(bet.payout).toBeGreaterThan(0);
    expect(one(t.db, 'SELECT status FROM jackpots WHERE id = ?', jp.id)!.status).toBe('settled');
  });
});

describe('engine', () => {
  it('starts, plays and settles matches end to end', async () => {
    const t = await makeApp();
    const { token, userId } = await registerUser(t);
    fund(t.db, userId, 100);
    const o = firstActiveOutcome(t.db);
    const bet = (await t.app.inject({
      method: 'POST', url: '/api/v1/bets', headers: auth(token),
      payload: { selections: [{ outcomeId: o.id, odds: o.odds }], stake: 50, idempotencyKey: 'eng-key-0001' },
    })).json().bet;
    const m = one(t.db, 'SELECT start_time FROM matches WHERE id = ?', o.match_id)!;
    const rng = seededRng(3);
    tick(t.db, m.start_time + 1000, rng);
    expect(one(t.db, 'SELECT status FROM matches WHERE id = ?', o.match_id)!.status).toBe('live');
    tick(t.db, m.start_time + 24 * 3600_000, rng);
    expect(one(t.db, 'SELECT status FROM matches WHERE id = ?', o.match_id)!.status).toBe('finished');
    expect(one(t.db, 'SELECT status FROM bets WHERE id = ?', bet.id)!.status).not.toBe('open');
    // Fixture pool is replenished.
    expect(all(t.db, "SELECT id FROM matches WHERE status = 'upcoming'").length).toBeGreaterThan(50);
  });
});

describe('fixtures', () => {
  it('never schedules a team twice within 3 hours', async () => {
    const t = await makeApp();
    const rows = all(t.db, "SELECT home, away, start_time FROM matches WHERE status != 'finished'");
    const byTeam = new Map<string, number[]>();
    for (const r of rows) for (const team of [r.home, r.away]) byTeam.set(team, [...(byTeam.get(team) ?? []), r.start_time]);
    for (const [team, times] of byTeam) {
      times.sort((a, b) => a - b);
      for (let i = 1; i < times.length; i++) {
        expect(times[i]! - times[i - 1]!, `${team} double-booked`).toBeGreaterThanOrEqual(3 * 3600_000);
      }
    }
  });
});

describe('crash', () => {
  it('accepts a bet in the betting phase and pays a cash-out', async () => {
    const t = await makeApp();
    const { token, userId } = await registerUser(t);
    fund(t.db, userId, 100);
    const now = Date.now();
    t.crash.newRound(now);
    // Force a high crash point for determinism.
    run(t.db, 'UPDATE crash_rounds SET crash_point = 50 WHERE id = ?', t.crash.round!.id);
    t.crash.round!.crash_point = 50;
    const r = await t.app.inject({ method: 'POST', url: '/api/v1/crash/bets', headers: auth(token), payload: { stake: 50, autoCashout: null } });
    expect(r.statusCode).toBe(200);
    expect(balance(t.db, userId)).toBe(5_000);
    t.crash.tick(t.crash.round!.betting_ends_at);
    expect(t.crash.phase).toBe('running');
    const out = t.crash.cashout(userId, 0, t.crash.round!.started_at + 12_000);
    expect(out!.status).toBe('cashed_out');
    expect(out!.cashoutAt).toBeGreaterThan(2);
    expect(balance(t.db, userId)).toBeGreaterThan(5_000 + 5_000);
    const late = await t.app.inject({ method: 'POST', url: '/api/v1/crash/bets', headers: auth(token), payload: { stake: 50 } });
    expect(late.json().error.code).toBe('BETTING_CLOSED');
  });

  it('supports two independent bets per round, cancel, history and top wins', async () => {
    const t = await makeApp();
    const { token, userId } = await registerUser(t);
    fund(t.db, userId, 1_000);
    const now = Date.now();
    t.crash.newRound(now);
    run(t.db, 'UPDATE crash_rounds SET crash_point = 3 WHERE id = ?', t.crash.round!.id);
    t.crash.round!.crash_point = 3;
    const bet = (payload: object) => t.app.inject({ method: 'POST', url: '/api/v1/crash/bets', headers: auth(token), payload });
    expect((await bet({ stake: 100, slot: 0 })).statusCode).toBe(200);
    expect((await bet({ stake: 200, autoCashout: 2, slot: 1 })).statusCode).toBe(200);
    expect((await bet({ stake: 50, slot: 1 })).json().error.code).toBe('ALREADY_BET');
    expect((await bet({ stake: 50, slot: 2 })).statusCode).toBe(400);
    expect(balance(t.db, userId)).toBe(70_000);

    // Cancel bet 1 before take-off, then place it again.
    const c = await t.app.inject({ method: 'POST', url: '/api/v1/crash/bets/cancel', headers: auth(token), payload: { slot: 0 } });
    expect(c.statusCode).toBe(200);
    expect(balance(t.db, userId)).toBe(80_000);
    await bet({ stake: 100, slot: 0 });
    const me = (await t.app.inject({ url: '/api/v1/crash/me', headers: auth(token) })).json();
    expect(me.bets.map((b: { slot: number }) => b.slot)).toEqual([0, 1]);

    t.crash.tick(t.crash.round!.betting_ends_at);
    const start = t.crash.round!.started_at;
    expect((await t.app.inject({ method: 'POST', url: '/api/v1/crash/bets/cancel', headers: auth(token), payload: { slot: 0 } })).json().error.code).toBe('BETTING_CLOSED');
    // Bet 2 auto-cashes at 2x; bet 1 rides to the crash and loses.
    t.crash.tick(start + 12_000);
    expect(t.crash.myBet(userId, 1)!.status).toBe('cashed_out');
    expect(t.crash.myBet(userId, 1)!.cashoutAt).toBe(2);
    expect(t.crash.myBet(userId, 0)!.status).toBe('active');
    t.crash.tick(start + 20_000);
    expect(t.crash.phase).toBe('crashed');

    const hist = (await t.app.inject({ url: '/api/v1/crash/history', headers: auth(token) })).json().items;
    expect(hist).toHaveLength(2);
    expect(hist.find((h: { slot: number }) => h.slot === 0).status).toBe('lost');
    const top = (await t.app.inject({ url: '/api/v1/crash/top?by=multiplier' })).json().items;
    expect(top[0]).toMatchObject({ cashoutAt: 2, stake: 20_000, crashPoint: 3 });
    expect(top[0].player).not.toContain(String(userId).padStart(9, '0'));
    const round = (await t.app.inject({ url: `/api/v1/crash/rounds/${t.crash.round!.id}` })).json().round;
    expect(round).toMatchObject({ crashPoint: 3, bets: 2, staked: 30_000 });
    expect(round.serverSeed).toHaveLength(64);
  });

  it('lists a mid-round cash-out without revealing the crash point', async () => {
    const t = await makeApp();
    const { token, userId } = await registerUser(t);
    fund(t.db, userId, 100);
    t.crash.newRound(Date.now());
    run(t.db, 'UPDATE crash_rounds SET crash_point = 40 WHERE id = ?', t.crash.round!.id);
    t.crash.round!.crash_point = 40;
    await t.app.inject({ method: 'POST', url: '/api/v1/crash/bets', headers: auth(token), payload: { stake: 50 } });
    t.crash.tick(t.crash.round!.betting_ends_at);
    t.crash.cashout(userId, 0, t.crash.round!.started_at + 12_000);
    expect(t.crash.phase).toBe('running');

    const hist = (await t.app.inject({ url: '/api/v1/crash/history', headers: auth(token) })).json().items;
    expect(hist).toHaveLength(1);
    expect(hist[0]).toMatchObject({ status: 'cashed_out', crashPoint: null });
    const top = (await t.app.inject({ url: '/api/v1/crash/top?by=wins' })).json().items;
    expect(top[0].crashPoint).toBeNull();
  });

  it('hides the seed of a round that has not finished', async () => {
    const t = await makeApp();
    t.crash.newRound(Date.now());
    const round = (await t.app.inject({ url: `/api/v1/crash/rounds/${t.crash.round!.id}` })).json().round;
    expect(round.serverSeed).toBeNull();
    expect(round.crashPoint).toBeNull();
    expect((await t.app.inject({ url: '/api/v1/crash/rounds/999999' })).statusCode).toBe(404);
  });

  it('migrates the old one-bet-per-round table without losing bets', async () => {
    const { DatabaseSync } = await import('node:sqlite');
    const { openDb } = await import('../src/db.ts');
    const { mkdtempSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');
    const file = join(mkdtempSync(join(tmpdir(), 'es-')), 'old.db');
    const old = new DatabaseSync(file);
    old.exec(`CREATE TABLE crash_rounds (id INTEGER PRIMARY KEY, server_seed TEXT NOT NULL, seed_hash TEXT NOT NULL, crash_point REAL NOT NULL, betting_ends_at INTEGER NOT NULL, started_at INTEGER, crashed_at INTEGER);
      CREATE TABLE crash_bets (id INTEGER PRIMARY KEY, round_id INTEGER NOT NULL, user_id INTEGER NOT NULL, stake INTEGER NOT NULL, auto_cashout REAL, cashout_at REAL, payout INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'active', created_at INTEGER NOT NULL, UNIQUE (round_id, user_id));
      INSERT INTO crash_rounds VALUES (1, 's', 'h', 2, 0, 0, 1);
      INSERT INTO crash_bets (round_id, user_id, stake, status, created_at) VALUES (1, 7, 500, 'lost', 1);`);
    old.close();
    const db = openDb(file);
    const rows = db.prepare('SELECT user_id, stake, slot FROM crash_bets').all();
    expect(rows).toEqual([{ user_id: 7, stake: 500, slot: 0 }]);
    db.exec('PRAGMA foreign_keys = OFF'); // the fixture has no users table rows
    db.prepare("INSERT INTO crash_bets (round_id, user_id, stake, created_at, slot) VALUES (1, 7, 100, 2, 1)").run();
    expect(() => db.prepare("INSERT INTO crash_bets (round_id, user_id, stake, created_at, slot) VALUES (1, 7, 100, 2, 1)").run()).toThrow();
    db.close();
  });
});
