import { describe, expect, it } from 'vitest';
import { all, one, run } from '../src/db.ts';
import { balance } from '../src/services/wallet.ts';
import { updateSettings } from '../src/services/settings.ts';
import { autoBetTick, eatDayStart } from '../src/services/autobet.ts';
import { settleMatch } from '../src/services/bets.ts';
import { finishMatch, fund, makeApp, registerUser } from './helpers.ts';

const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const rule = (o: Record<string, unknown> = {}) => ({
  pick: 'home', line: null, sport: 'soccer', competitions: [], minOdds: 1.2, maxOdds: 3,
  stakeKes: 50, maxBetsPerDay: 3, dailyLossLimitKes: 500, minutesBefore: 60, ...o,
});

/** Soccer matches: `soon` of them kick off in 30 minutes with the home side at `odds`; every other match far away. */
function arrange(db: Parameters<typeof one>[0], soon: number, odds = 1.8) {
  const now = Date.now();
  run(db, "UPDATE matches SET start_time = ? WHERE status = 'upcoming'", now + 3 * 86_400_000);
  const ms = all(db, `SELECT m.id FROM matches m JOIN sports s ON s.id = m.sport_id
    WHERE s.slug = 'soccer' AND m.status = 'upcoming' AND EXISTS (SELECT 1 FROM markets k WHERE k.match_id = m.id AND k.code = '1X2') LIMIT ?`, soon);
  for (const m of ms) {
    run(db, 'UPDATE matches SET start_time = ?, suspended_until = 0 WHERE id = ?', now + 30 * 60_000, m.id);
    run(db, `UPDATE outcomes SET odds = ?, status = 'active' WHERE match_id = ? AND code = '1'
      AND market_id IN (SELECT id FROM markets WHERE match_id = ? AND code = '1X2')`, odds, m.id, m.id);
  }
  return ms.map((m) => m.id as number);
}

describe('Auto Bet', () => {
  it('places single bets by the player\'s rule, at most the daily count, marked Auto Bet, one per match', async () => {
    const t = await makeApp();
    const u = await registerUser(t);
    fund(t.db, u.userId, 1000);
    const ids = arrange(t.db, 5);
    const on = await t.app.inject({ method: 'PUT', url: '/api/v1/me/auto-bet', headers: auth(u.token), payload: rule() });
    expect(on.statusCode).toBe(200);
    expect(on.json()).toMatchObject({ active: true, rule: { pick: 'home', stakeKes: 50 } });

    expect(autoBetTick(t.db, Date.now(), true)).toBe(3); // 5 matches, 3 a day
    expect(autoBetTick(t.db, Date.now(), true)).toBe(0); // no more today
    const bets = all(t.db, 'SELECT b.*, s.match_id FROM bets b JOIN bet_selections s ON s.bet_id = b.id WHERE b.user_id = ?', u.userId);
    expect(bets).toHaveLength(3);
    expect(bets.every((b) => b.auto_bet === 1 && b.stake === 5000 && ids.includes(b.match_id as number))).toBe(true);
    expect(new Set(bets.map((b) => b.match_id)).size).toBe(3);
    expect(balance(t.db, u.userId)).toBe(100_000 - 15_000);

    const mine = await t.app.inject({ method: 'GET', url: '/api/v1/me/auto-bet', headers: auth(u.token) });
    expect(mine.json().today).toMatchObject({ bets: 3, openStake: 15_000 });
    expect(mine.json().recent).toHaveLength(3);
    const list = await t.app.inject({ method: 'GET', url: '/api/v1/bets?status=open', headers: auth(u.token) });
    expect(list.json().bets.length).toBe(3);
    expect(list.json().bets.every((b: { autoBet: boolean }) => b.autoBet)).toBe(true);
  });

  it('only odds inside the range; the daily loss limit counts open stakes as lost; never a bigger stake after a loss', async () => {
    const t = await makeApp();
    const u = await registerUser(t);
    fund(t.db, u.userId, 1000);
    arrange(t.db, 4, 3.5);
    await t.app.inject({ method: 'PUT', url: '/api/v1/me/auto-bet', headers: auth(u.token), payload: rule({ maxBetsPerDay: 10, dailyLossLimitKes: 100 }) });
    expect(autoBetTick(t.db, Date.now(), true)).toBe(0); // 3.50 is over the 3.00 limit
    const ids = arrange(t.db, 4, 1.8);
    expect(autoBetTick(t.db, Date.now(), true)).toBe(2); // KES 100 limit / KES 50 = 2 bets at risk
    // one loses: still KES 50 a bet, and the limit stays used up
    const lost = one(t.db, 'SELECT s.match_id FROM bets b JOIN bet_selections s ON s.bet_id = b.id WHERE b.user_id = ? LIMIT 1', u.userId)!;
    const m = one(t.db, 'SELECT * FROM matches WHERE id = ?', lost.match_id)!;
    finishMatch(t.db, m.id as number, 0, 1);
    settleMatch(t.db, m.id as number);
    expect(autoBetTick(t.db, Date.now(), true)).toBe(0);
    expect(all(t.db, 'SELECT stake FROM bets WHERE user_id = ?', u.userId).every((b) => b.stake === 5000)).toBe(true);
    expect(ids.length).toBe(4);
  });

  it('hard limits on the rule: no stake over KES 500, no more than 10 a day, a .5 line for over/under', async () => {
    const t = await makeApp();
    const u = await registerUser(t);
    const put = (p: Record<string, unknown>) => t.app.inject({ method: 'PUT', url: '/api/v1/me/auto-bet', headers: auth(u.token), payload: rule(p) });
    expect((await put({ stakeKes: 501 })).json().error.code).toBe('AUTO_BET_STAKE');
    expect((await put({ maxBetsPerDay: 51 })).json().error.code).toBe('AUTO_BET_COUNT');
    expect((await put({ pick: 'over', line: 2 })).json().error.code).toBe('AUTO_BET_LINE');
    expect((await put({ dailyLossLimitKes: 20 })).json().error.code).toBe('AUTO_BET_LOSS');
    expect((await put({ pick: 'over', line: 2.5 })).statusCode).toBe(200);
  });

  it('stops for a break, when switched off, after 7 days, and when the house switch is off', async () => {
    const t = await makeApp();
    const u = await registerUser(t);
    fund(t.db, u.userId, 1000);
    arrange(t.db, 3);
    await t.app.inject({ method: 'PUT', url: '/api/v1/me/auto-bet', headers: auth(u.token), payload: rule() });

    updateSettings(t.db, { autoBetEnabled: false });
    expect(autoBetTick(t.db, Date.now(), true)).toBe(0);
    updateSettings(t.db, { autoBetEnabled: true });

    run(t.db, 'UPDATE auto_bet_rules SET expires_at = ? WHERE user_id = ?', Date.now() - 1, u.userId);
    expect(autoBetTick(t.db, Date.now(), true)).toBe(0);
    expect(one(t.db, 'SELECT active, stopped_reason FROM auto_bet_rules WHERE user_id = ?', u.userId)).toMatchObject({ active: 0, stopped_reason: 'expired' });
    expect(one(t.db, "SELECT title FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 1", u.userId)!.title).toBe('Auto Bet switched off');

    await t.app.inject({ method: 'PUT', url: '/api/v1/me/auto-bet', headers: auth(u.token), payload: rule() });
    await t.app.inject({ method: 'POST', url: '/api/v1/me/break', headers: auth(u.token), payload: { days: 1 } });
    expect(autoBetTick(t.db, Date.now(), true)).toBe(0);
    expect(one(t.db, 'SELECT stopped_reason FROM auto_bet_rules WHERE user_id = ?', u.userId)!.stopped_reason).toBe('break');
    const again = await t.app.inject({ method: 'PUT', url: '/api/v1/me/auto-bet', headers: auth(u.token), payload: rule() });
    expect(again.json().error.code).toBe('SELF_EXCLUDED');
  });

  it('turned off by the player; a low balance pauses it; the morning message sums up yesterday', async () => {
    const t = await makeApp();
    const u = await registerUser(t);
    fund(t.db, u.userId, 30);
    arrange(t.db, 2);
    await t.app.inject({ method: 'PUT', url: '/api/v1/me/auto-bet', headers: auth(u.token), payload: rule() });
    expect(autoBetTick(t.db, Date.now(), true)).toBe(0); // KES 30 < KES 50 stake
    expect(one(t.db, 'SELECT stopped_reason FROM auto_bet_rules WHERE user_id = ?', u.userId)!.stopped_reason).toBe('balance');

    fund(t.db, u.userId, 500);
    await t.app.inject({ method: 'PUT', url: '/api/v1/me/auto-bet', headers: auth(u.token), payload: rule() });
    const off = await t.app.inject({ method: 'DELETE', url: '/api/v1/me/auto-bet', headers: auth(u.token) });
    expect(off.json()).toMatchObject({ active: false, stoppedReason: 'player' });
    expect(autoBetTick(t.db, Date.now(), true)).toBe(0);

    // a bet yesterday -> the morning message (once)
    const morning = eatDayStart(Date.now()) + 86_400_000 + 9 * 3600_000;
    run(t.db, 'UPDATE auto_bet_rules SET summary_day = NULL WHERE user_id = ?', u.userId);
    run(t.db, `INSERT INTO bets (user_id, kind, stake, excise, total_odds, potential_win, status, payout, idempotency_key, created_at, auto_bet)
      VALUES (?, 'sports', 5000, 0, 2, 10000, 'won', 10000, 'auto-x', ?, 1)`, u.userId, morning - 12 * 3600_000);
    autoBetTick(t.db, morning, true);
    autoBetTick(t.db, morning + 60_000, true);
    const msgs = all(t.db, "SELECT body FROM notifications WHERE user_id = ? AND title = 'Auto Bet yesterday'", u.userId);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.body).toMatch(/^1 bet placed: won KES 50/);
  });

  it('admin (risk): sees who has it on, switches one player off, or everyone with the house switch', async () => {
    const t = await makeApp();
    const u = await registerUser(t);
    const a = await registerUser(t, '0722000111');
    run(t.db, "UPDATE users SET role = 'admin', admin_role = 'trader' WHERE id = ?", a.userId);
    fund(t.db, u.userId, 1000);
    await t.app.inject({ method: 'PUT', url: '/api/v1/me/auto-bet', headers: auth(u.token), payload: rule() });
    const list = await t.app.inject({ method: 'GET', url: '/api/v1/admin/risk/auto-bet', headers: auth(a.token) });
    expect(list.statusCode).toBe(200);
    expect(list.json()).toMatchObject({ enabled: true, players: [{ userId: u.userId, active: true }] });
    expect(list.json().report).toMatchObject({ active: 1, picks: [{ pick: 'home', n: 1 }], week: { bets: 0, houseResult: 0, margin: null } });
    // a settled auto bet the player lost: the house kept the stake
    run(t.db, `INSERT INTO bets (user_id, kind, stake, excise, total_odds, potential_win, status, payout, idempotency_key, created_at, auto_bet)
      VALUES (?, 'sports', 5000, 0, 2, 10000, 'lost', 0, 'auto-r1', ?, 1)`, u.userId, Date.now() - 3600_000);
    const rep = (await t.app.inject({ method: 'GET', url: '/api/v1/admin/risk/auto-bet', headers: auth(a.token) })).json().report;
    expect(rep.week).toMatchObject({ bets: 1, players: 1, staked: 5000, lost: 1, houseResult: 5000, margin: 1 });
    const one1 = await t.app.inject({ method: 'POST', url: `/api/v1/admin/risk/auto-bet/${u.userId}/off`, headers: auth(a.token) });
    expect(one1.json().players[0]).toMatchObject({ active: false, stoppedReason: 'admin' });
    const sw = await t.app.inject({ method: 'POST', url: '/api/v1/admin/risk/auto-bet/switch', headers: auth(a.token), payload: { enabled: false } });
    expect(sw.json().enabled).toBe(false);
    const player = await t.app.inject({ method: 'PUT', url: '/api/v1/me/auto-bet', headers: auth(u.token), payload: rule() });
    expect(player.json().error.code).toBe('AUTO_BET_OFF');
    const noAdmin = await t.app.inject({ method: 'GET', url: '/api/v1/admin/risk/auto-bet', headers: auth(u.token) });
    expect(noAdmin.statusCode).toBe(403);
  });
});

describe('Auto Bet leagues', () => {
  it('only bets in the chosen leagues', async () => {
    const t = await makeApp();
    const u = await registerUser(t);
    fund(t.db, u.userId, 1000);
    const [id] = arrange(t.db, 1);
    const mine = one(t.db, 'SELECT c.slug FROM matches m JOIN competitions c ON c.id = m.competition_id WHERE m.id = ?', id!)!.slug as string;
    const other = one(t.db, "SELECT slug FROM competitions WHERE slug != ? LIMIT 1", mine)!.slug as string;
    await t.app.inject({ method: 'PUT', url: '/api/v1/me/auto-bet', headers: auth(u.token), payload: rule({ competitions: [other] }) });
    expect(autoBetTick(t.db, Date.now(), true)).toBe(0);
    await t.app.inject({ method: 'PUT', url: '/api/v1/me/auto-bet', headers: auth(u.token), payload: rule({ competitions: [mine] }) });
    expect(autoBetTick(t.db, Date.now(), true)).toBe(1);
    const bad = await t.app.inject({ method: 'PUT', url: '/api/v1/me/auto-bet', headers: auth(u.token), payload: rule({ competitions: ['no-such-league'] }) });
    expect(bad.json().error.code).toBe('AUTO_BET_LEAGUES');
  });
});

describe('Auto Bet upgrade', () => {
  it('preview: lists what the rule would bet in the next day, marks those past the daily count, places nothing', async () => {
    const t = await makeApp();
    const u = await registerUser(t);
    fund(t.db, u.userId, 1000);
    const ids = arrange(t.db, 4);
    const r = await t.app.inject({ method: 'POST', url: '/api/v1/me/auto-bet/preview', headers: auth(u.token), payload: rule({ maxBetsPerDay: 2 }) });
    expect(r.statusCode).toBe(200);
    const p = r.json();
    expect(p).toMatchObject({ stakeKes: 50, total: 4, wouldBet: 2 });
    expect(p.matches.every((m: { matchId: number; odds: number }) => ids.includes(m.matchId) && m.odds === 1.8)).toBe(true);
    expect(p.matches.filter((m: { withinDailyCount: boolean }) => m.withinDailyCount)).toHaveLength(2);
    expect(one(t.db, 'SELECT COUNT(*) AS n FROM bets WHERE user_id = ?', u.userId)!.n).toBe(0);
    const none = await t.app.inject({ method: 'POST', url: '/api/v1/me/auto-bet/preview', headers: auth(u.token), payload: rule({ minOdds: 2 }) });
    expect(none.json()).toMatchObject({ total: 0, wouldBet: 0 });
  });

  it('a message for each bet placed, and the rule\'s results (all time and this week)', async () => {
    const t = await makeApp();
    const u = await registerUser(t);
    fund(t.db, u.userId, 1000);
    arrange(t.db, 2);
    await t.app.inject({ method: 'PUT', url: '/api/v1/me/auto-bet', headers: auth(u.token), payload: rule() });
    expect(autoBetTick(t.db, Date.now(), true)).toBe(2);
    const msgs = all(t.db, "SELECT body, link FROM notifications WHERE user_id = ? AND title = 'Auto Bet placed'", u.userId);
    expect(msgs).toHaveLength(2);
    expect(msgs[0]!.link).toMatch(/^\/mybets\/\d+$/);
    expect(msgs[0]!.body).toMatch(/@ 1\.80, KES 50/);
    // one won (pays 90), one still open
    const [b] = all(t.db, 'SELECT id FROM bets WHERE user_id = ? ORDER BY id LIMIT 1', u.userId);
    run(t.db, "UPDATE bets SET status = 'won', payout = 9000 WHERE id = ?", b!.id);
    const mine = (await t.app.inject({ method: 'GET', url: '/api/v1/me/auto-bet', headers: auth(u.token) })).json();
    expect(mine.results.all).toEqual({ bets: 2, won: 1, lost: 0, open: 1, staked: 10_000, net: 4000 });
    expect(mine.results.week).toEqual(mine.results.all);
  });

  it('a reminder the day before it ends (once); keep it on for 7 more days; no renew after the player turned it off', async () => {
    const t = await makeApp();
    const u = await registerUser(t);
    fund(t.db, u.userId, 1000);
    await t.app.inject({ method: 'PUT', url: '/api/v1/me/auto-bet', headers: auth(u.token), payload: rule() });
    const ends = Date.now() + 12 * 3600_000;
    run(t.db, 'UPDATE auto_bet_rules SET expires_at = ? WHERE user_id = ?', ends, u.userId);
    autoBetTick(t.db, Date.now(), true);
    autoBetTick(t.db, Date.now() + 60_000, true);
    expect(all(t.db, "SELECT id FROM notifications WHERE user_id = ? AND title = 'Auto Bet ends tomorrow'", u.userId)).toHaveLength(1);

    const re = await t.app.inject({ method: 'POST', url: '/api/v1/me/auto-bet/renew', headers: auth(u.token) });
    expect(re.statusCode).toBe(200);
    expect(re.json()).toMatchObject({ active: true, renewable: true, rule: { stakeKes: 50 } });
    expect(re.json().expiresAt).toBeGreaterThan(Date.now() + 6 * 86_400_000);

    // after it switched itself off at the end: can still renew
    run(t.db, 'UPDATE auto_bet_rules SET expires_at = ? WHERE user_id = ?', Date.now() - 1, u.userId);
    autoBetTick(t.db, Date.now(), true);
    expect((await t.app.inject({ method: 'POST', url: '/api/v1/me/auto-bet/renew', headers: auth(u.token) })).json().active).toBe(true);

    await t.app.inject({ method: 'DELETE', url: '/api/v1/me/auto-bet', headers: auth(u.token) });
    const no = await t.app.inject({ method: 'POST', url: '/api/v1/me/auto-bet/renew', headers: auth(u.token) });
    expect(no.json().error.code).toBe('AUTO_BET_RENEW');
  });

  it('house cap: Auto Bet money on one match, all players together; admin sets it', async () => {
    const t = await makeApp();
    const a = await registerUser(t, '0722000111');
    run(t.db, "UPDATE users SET role = 'admin', admin_role = 'trader' WHERE id = ?", a.userId);
    const cap = await t.app.inject({ method: 'POST', url: '/api/v1/admin/risk/auto-bet/cap', headers: auth(a.token), payload: { capKes: 100 } });
    expect(cap.statusCode).toBe(200);
    expect(cap.json().report.matchCapKes).toBe(100);
    arrange(t.db, 1);
    const players = [];
    for (const phone of ['0722000201', '0722000202', '0722000203']) {
      const p = await registerUser(t, phone);
      fund(t.db, p.userId, 1000);
      await t.app.inject({ method: 'PUT', url: '/api/v1/me/auto-bet', headers: auth(p.token), payload: rule() });
      players.push(p);
    }
    expect(autoBetTick(t.db, Date.now(), true)).toBe(2); // 2 x KES 50 = the KES 100 cap; the third is skipped
    await t.app.inject({ method: 'POST', url: '/api/v1/admin/risk/auto-bet/cap', headers: auth(a.token), payload: { capKes: 0 } });
    expect(autoBetTick(t.db, Date.now(), true)).toBe(1); // 0 = no cap
    const plain = await t.app.inject({ method: 'POST', url: '/api/v1/admin/risk/auto-bet/cap', headers: auth(players[0]!.token), payload: { capKes: 5 } });
    expect(plain.statusCode).toBe(403);
  });
});
