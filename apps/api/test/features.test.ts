import { describe, expect, it } from 'vitest';
import { all, one, run } from '../src/db.ts';
import { balance } from '../src/services/wallet.ts';
import { settleMatch } from '../src/services/bets.ts';
import { awardFreeBet } from '../src/services/bonuses.ts';
import { sendPush, setPrefs, subscribe } from '../src/services/push.ts';
import { tick } from '../src/services/engine.ts';
import { finishMatch, firstActiveOutcome, fund, lastCode, makeApp, registerUser, seededRng } from './helpers.ts';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });
let keyN = 0;
const key = () => `feature-test-${++keyN}-${Date.now()}`;

async function deposit(t: Awaited<ReturnType<typeof makeApp>>, token: string, amount: number) {
  const p = (await t.app.inject({ method: 'POST', url: '/api/v1/wallet/deposits', headers: auth(token), payload: { amount } })).json().payment;
  await t.app.inject({ method: 'POST', url: `/api/v1/payments/simulator/stk/${p.checkoutRequestId}`, headers: auth(token), payload: { approve: true } });
}

/** An upcoming football match with 1X2 and a half-line total. */
function soccerMatch(db: Parameters<typeof one>[0]) {
  return one(
    db,
    `SELECT m.id FROM matches m JOIN sports s ON s.id = m.sport_id
      WHERE s.slug = 'soccer' AND m.status = 'upcoming' AND m.start_time > ?
        AND EXISTS (SELECT 1 FROM markets mk WHERE mk.match_id = m.id AND mk.code = '1X2')
        AND EXISTS (SELECT 1 FROM markets mk WHERE mk.match_id = m.id AND mk.code = 'OU' AND mk.line = 2.5)
      ORDER BY m.start_time LIMIT 1`,
    Date.now() + 600_000,
  )!.id as number;
}
const outcome = (db: Parameters<typeof one>[0], matchId: number, market: string, code: string, line: number | null = null) =>
  one(
    db,
    `SELECT o.id, o.odds FROM outcomes o JOIN markets mk ON mk.id = o.market_id WHERE mk.match_id = ? AND mk.code = ? AND o.code = ? ${line == null ? '' : 'AND mk.line = ?'}`,
    ...(line == null ? [matchId, market, code] : [matchId, market, code, line]),
  )!;

describe('bonuses', () => {
  it('gives a welcome free bet on the first deposit only, and pays winnings (not stake) when it wins', async () => {
    const t = await makeApp();
    const { token, userId } = await registerUser(t);
    await deposit(t, token, 150);
    await deposit(t, token, 500);
    const fb = (await t.app.inject({ url: '/api/v1/bonuses', headers: auth(token) })).json();
    expect(fb.active).toHaveLength(1);
    expect(fb.active[0]).toMatchObject({ amount: 15_000, minOdds: 1.5 }); // 100% of KES 150, cap KES 200

    const o = one(t.db, `SELECT o.id, o.odds, o.match_id FROM outcomes o JOIN markets mk ON mk.id = o.market_id JOIN matches m ON m.id = o.match_id
      WHERE mk.code = '1X2' AND o.status = 'active' AND m.status = 'upcoming' AND o.odds BETWEEN 1.6 AND 6 LIMIT 1`)!;
    const before = balance(t.db, userId);
    const place = (payload: object) => t.app.inject({ method: 'POST', url: '/api/v1/bets', headers: auth(token), payload });
    const r = await place({ selections: [{ outcomeId: o.id, odds: o.odds }], stake: 1, freeBetId: fb.active[0].id, idempotencyKey: key() });
    expect(r.statusCode).toBe(201);
    expect(r.json().bet).toMatchObject({ freeBet: true, stake: 15_000, excise: 0 });
    expect(balance(t.db, userId)).toBe(before); // wallet untouched
    expect((await place({ selections: [{ outcomeId: o.id, odds: o.odds }], stake: 1, freeBetId: fb.active[0].id, idempotencyKey: key() })).json().error.code).toBe('FREE_BET_USED');

    const code = one(t.db, 'SELECT code FROM outcomes WHERE id = ?', o.id)!.code;
    finishMatch(t.db, o.match_id, code === '1' ? 2 : 0, code === '2' ? 2 : code === 'X' ? 0 : 1);
    settleMatch(t.db, o.match_id);
    const bet = one(t.db, 'SELECT * FROM bets WHERE id = ?', r.json().bet.id)!;
    expect(bet.status).toBe('won');
    const winnings = Math.round(15_000 * o.odds) - 15_000;
    expect(bet.payout).toBe(winnings - Math.round(winnings * 0.2));
    expect(balance(t.db, userId)).toBe(before + bet.payout);
  });

  it('enforces the free bet minimum odds', async () => {
    const t = await makeApp();
    const { token, userId } = await registerUser(t);
    const id = awardFreeBet(t.db, userId, 5_000, 'Test', 'test:1', Date.now(), { minOdds: 50 })!;
    const o = firstActiveOutcome(t.db);
    const r = await t.app.inject({ method: 'POST', url: '/api/v1/bets', headers: auth(token), payload: { selections: [{ outcomeId: o.id, odds: o.odds }], stake: 1, freeBetId: id, idempotencyKey: key() } });
    expect(r.json().error.code).toBe('FREE_BET_MIN_ODDS');
    expect(awardFreeBet(t.db, userId, 5_000, 'Test', 'test:1')).toBeNull(); // same source key: no double award
  });

  it('refunds a losing first bet as a free bet, once', async () => {
    const t = await makeApp();
    const { token, userId } = await registerUser(t);
    fund(t.db, userId, 500);
    const o = firstActiveOutcome(t.db);
    const r = await t.app.inject({ method: 'POST', url: '/api/v1/bets', headers: auth(token), payload: { selections: [{ outcomeId: o.id, odds: o.odds }], stake: 300, idempotencyKey: key() } });
    const code = one(t.db, 'SELECT code FROM outcomes WHERE id = ?', o.id)!.code;
    finishMatch(t.db, o.match_id, code === '2' ? 2 : 0, code === '2' ? 0 : 3); // make the pick lose
    settleMatch(t.db, o.match_id);
    expect(one(t.db, 'SELECT status FROM bets WHERE id = ?', r.json().bet.id)!.status).toBe('lost');
    const fb = all(t.db, 'SELECT amount, source_key FROM free_bets WHERE user_id = ?', userId);
    expect(fb).toEqual([{ amount: 10_000, source_key: `refund:${userId}` }]); // capped at KES 100
  });

  it('rewards the referrer when an invited friend makes a first deposit', async () => {
    const t = await makeApp();
    const a = await registerUser(t, '0711000001');
    const { code } = (await t.app.inject({ url: '/api/v1/referrals', headers: auth(a.token) })).json();
    expect(code).toMatch(/^[A-Z2-9]{6}$/);

    await t.app.inject({ method: 'POST', url: '/api/v1/auth/register', payload: { phone: '0711000002', password: 'secret-pass-2', acceptTerms: true, confirmAge: true, ref: code } });
    const v = await t.app.inject({ method: 'POST', url: '/api/v1/auth/verify', payload: { phone: '0711000002', code: lastCode(t.sent) } });
    const friend = v.json();
    expect(one(t.db, 'SELECT referred_by FROM users WHERE id = ?', friend.user.id)!.referred_by).toBe(a.userId);
    await deposit(t, friend.accessToken, 100);
    const summary = (await t.app.inject({ url: '/api/v1/referrals', headers: auth(a.token) })).json();
    expect(summary).toMatchObject({ invited: 1, qualified: 1, earned: 10_000 });
    expect(summary.friends[0].phone).not.toContain('11000002');
  });
});

describe('bet builder', () => {
  it('prices correlated legs from the score model and settles on the builder price', async () => {
    const t = await makeApp();
    const { token, userId } = await registerUser(t);
    fund(t.db, userId, 1000);
    const m = soccerMatch(t.db);
    const home = outcome(t.db, m, '1X2', '1');
    const over = outcome(t.db, m, 'OU', 'over', 2.5);
    const price = (await t.app.inject({ method: 'POST', url: '/api/v1/builder/price', payload: { outcomeIds: [home.id, over.id] } })).json();
    expect(price.odds).toBeGreaterThan(1.01);
    expect(price.odds).toBeLessThanOrEqual(Math.floor(home.odds * over.odds * 100) / 100);

    const r = await t.app.inject({
      method: 'POST', url: '/api/v1/bets', headers: auth(token),
      payload: { selections: [{ outcomeId: home.id, odds: home.odds }, { outcomeId: over.id, odds: over.odds }], stake: 100, builder: true, builderOdds: price.odds, idempotencyKey: key() },
    });
    expect(r.statusCode).toBe(201);
    expect(r.json().bet).toMatchObject({ builder: true, totalOdds: price.odds });
    expect(r.json().bet.cashout).toBeNull(); // no cash out on builders

    finishMatch(t.db, m, 3, 1);
    settleMatch(t.db, m);
    const bet = one(t.db, 'SELECT * FROM bets WHERE id = ?', r.json().bet.id)!;
    expect(bet.status).toBe('won');
    expect(bet.total_odds).toBe(price.odds);
  });

  it('refuses impossible combinations, other matches and push markets', async () => {
    const t = await makeApp();
    const m = soccerMatch(t.db);
    const price = (ids: number[]) => t.app.inject({ method: 'POST', url: '/api/v1/builder/price', payload: { outcomeIds: ids } });
    const draw = outcome(t.db, m, '1X2', 'X');
    const odd = one(t.db, "SELECT o.id FROM outcomes o JOIN markets mk ON mk.id = o.market_id WHERE mk.match_id = ? AND mk.code = 'OE' AND o.code = 'odd'", m);
    if (odd) expect((await price([draw.id, odd.id])).json().error.code).toBe('BUILDER_UNLIKELY'); // a draw always has an even total
    const other = one(t.db, "SELECT o.id FROM outcomes o JOIN markets mk ON mk.id = o.market_id WHERE mk.match_id != ? AND mk.code = '1X2' AND o.status = 'active' LIMIT 1", m)!;
    expect((await price([draw.id, other.id])).json().error.code).toBe('BUILDER_ONE_MATCH');
    const home = outcome(t.db, m, '1X2', '1');
    const dc = one(t.db, "SELECT o.id FROM outcomes o JOIN markets mk ON mk.id = o.market_id WHERE mk.match_id = ? AND mk.code = 'DC' AND o.code = '1X'", m);
    if (dc) expect((await price([home.id, dc.id])).json().error.code).toBe('BUILDER_REDUNDANT'); // a home win already covers 1X
    const ah = one(t.db, "SELECT o.id FROM outcomes o JOIN markets mk ON mk.id = o.market_id WHERE mk.match_id = ? AND mk.code IN ('AH', 'AHA', 'DNB') LIMIT 1", m);
    if (ah) expect((await price([draw.id, ah.id])).json().error.code).toBe('BUILDER_MARKET');
  });
});

describe('cash out', () => {
  async function openBet(t: Awaited<ReturnType<typeof makeApp>>, token: string, outcomeId: number, odds: number, stake = 200) {
    return (await t.app.inject({ method: 'POST', url: '/api/v1/bets', headers: auth(token), payload: { selections: [{ outcomeId, odds }], stake, idempotencyKey: key() } })).json().bet;
  }

  it('partially cashes out and leaves the rest riding', async () => {
    const t = await makeApp();
    const { token, userId } = await registerUser(t);
    fund(t.db, userId, 500);
    const o = firstActiveOutcome(t.db);
    const bet = await openBet(t, token, o.id, o.odds);
    expect(bet.cashout).not.toBeNull();
    const before = balance(t.db, userId);
    const r = await t.app.inject({ method: 'POST', url: `/api/v1/bets/${bet.id}/cashout`, headers: auth(token), payload: { expectedPayout: bet.cashout.payout, fraction: 0.5 } });
    expect(r.statusCode).toBe(200);
    const after = r.json().bet;
    expect(after.status).toBe('open');
    expect(after.stake).toBe(10_000);
    expect(after.cashedOutPart).toBe(Math.floor(bet.cashout.payout * 0.5));
    expect(balance(t.db, userId)).toBe(before + after.cashedOutPart);
    const tooMuch = await t.app.inject({ method: 'POST', url: `/api/v1/bets/${bet.id}/cashout`, headers: auth(token), payload: { expectedPayout: after.cashout.payout, fraction: 0.95 } });
    expect(tooMuch.json().error.code).toBe('REMAINING_TOO_SMALL');
  });
});

describe('alerts', () => {
  it('pushes to subscribed devices, honours preferences and drops dead subscriptions', async () => {
    const t = await makeApp();
    const { userId } = await registerUser(t);
    subscribe(t.db, userId, { endpoint: 'https://push.example/a', keys: { p256dh: 'p'.repeat(20), auth: 'a'.repeat(16) } });
    subscribe(t.db, userId, { endpoint: 'https://push.example/dead', keys: { p256dh: 'p'.repeat(20), auth: 'a'.repeat(16) } });
    const sent: string[] = [];
    const sender = async (sub: { endpoint: string }, payload: string) => {
      if (sub.endpoint.endsWith('dead')) throw Object.assign(new Error('gone'), { statusCode: 410 });
      sent.push(payload);
    };
    const n = { kind: 'bet', title: 'Bet #1 won!', body: 'KES 100', link: '/mybets/1' };
    expect(await sendPush(t.db, userId, n, sender)).toBe(1);
    expect(JSON.parse(sent[0]!)).toMatchObject({ title: 'Bet #1 won!', url: '/mybets/1' });
    expect(all(t.db, 'SELECT endpoint FROM push_subscriptions')).toEqual([{ endpoint: 'https://push.example/a' }]);
    setPrefs(t.db, userId, { pushPromos: false });
    expect(await sendPush(t.db, userId, { ...n, kind: 'promo' }, sender)).toBe(0);
  });

  it('reminds followers 15 minutes before kick-off, once', async () => {
    const t = await makeApp();
    const { token, userId } = await registerUser(t);
    const m = one(t.db, "SELECT m.id, m.home, t.id AS team_id FROM matches m JOIN teams t ON t.name = m.home AND t.sport_id = m.sport_id WHERE m.status = 'upcoming' LIMIT 1")!;
    await t.app.inject({ method: 'POST', url: '/api/v1/me/favorites', headers: auth(token), payload: { kind: 'team', id: m.team_id } });
    const now = Date.now();
    run(t.db, 'UPDATE matches SET start_time = ?, reminded = 0 WHERE id = ?', now + 10 * 60_000, m.id);
    tick(t.db, now, seededRng());
    tick(t.db, now + 1000, seededRng());
    const notes = all(t.db, "SELECT title, link FROM notifications WHERE user_id = ? AND title = 'Kick-off soon'", userId);
    expect(notes.filter((x) => x.link === `/m/${m.id}`)).toHaveLength(1);
  });
});
