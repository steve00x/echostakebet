// Auto Bet: a player's own rule that places single bets for them on upcoming matches, from their own balance.
// Hard limits a player cannot remove: single bets only, a fixed stake (it never raises the stake after a loss),
// at most AUTO_BET_LIMITS.maxBetsPerDay bets a day, a daily loss limit, and it switches itself off after 7 days.
// It also stops for a self-exclusion break, a suspended account, an empty balance, or when the house switch is off.
import { all, one, placeholders, run, type DB, type Row } from '../db.ts';
import { badRequest, forbidden } from '../lib/errors.ts';
import { getSettings } from './settings.ts';
import { notify } from './notifications.ts';
import { placeBet } from './bets.ts';
import { balance } from './wallet.ts';
import { assertNotExcluded, getActiveUser } from './users.ts';
import { formatKES, toCents } from '../../../../packages/shared/money.ts';

export const AUTO_BET_LIMITS = {
  minStakeKes: 10,
  maxStakeKes: 500,
  maxBetsPerDay: 50,
  maxDailyLossKes: 5000,
  days: 7, // it switches itself off after this; the player turns it on again
  minOdds: 1.1,
  maxOdds: 10,
  minMinutesBefore: 10,
  maxMinutesBefore: 720,
  summaryHourEat: 8, // the morning message
};

export const AUTO_BET_PICKS = ['home', 'away', 'draw', 'favourite', 'home_or_draw', 'away_or_draw', 'over', 'under'] as const;
export type AutoBetPick = (typeof AUTO_BET_PICKS)[number];

export interface AutoBetRule {
  pick: AutoBetPick;
  line: number | null; // over / under only, e.g. 2.5
  sport: string | null; // sports.slug, or every sport
  competitions: string[]; // competitions.slug; empty = every league
  minOdds: number;
  maxOdds: number;
  stakeKes: number;
  maxBetsPerDay: number;
  dailyLossLimitKes: number;
  minutesBefore: number; // bet when kick-off is at most this far away
}

const EAT = 3 * 3600_000;
const DAY = 86_400_000;
/** Midnight in Kenya, as a timestamp. */
export const eatDayStart = (now: number) => Math.floor((now + EAT) / DAY) * DAY - EAT;

export function validateRule(r: AutoBetRule): AutoBetRule {
  const L = AUTO_BET_LIMITS;
  if (!AUTO_BET_PICKS.includes(r.pick)) throw badRequest('AUTO_BET_PICK', 'Choose what to bet on');
  const ou = r.pick === 'over' || r.pick === 'under';
  if (ou && !(r.line != null && r.line > 0 && r.line < 400 && Math.abs((r.line % 1) - 0.5) < 1e-9)) {
    throw badRequest('AUTO_BET_LINE', 'Choose a goals/points line ending in .5, e.g. 2.5');
  }
  if (!(r.minOdds >= L.minOdds && r.maxOdds <= L.maxOdds && r.minOdds <= r.maxOdds)) {
    throw badRequest('AUTO_BET_ODDS', `Odds range must be between ${L.minOdds} and ${L.maxOdds}, lowest first`);
  }
  if (!Number.isInteger(r.stakeKes) || r.stakeKes < L.minStakeKes || r.stakeKes > L.maxStakeKes) {
    throw badRequest('AUTO_BET_STAKE', `Stake per bet must be KES ${L.minStakeKes} to ${L.maxStakeKes}`);
  }
  if (!Number.isInteger(r.maxBetsPerDay) || r.maxBetsPerDay < 1 || r.maxBetsPerDay > L.maxBetsPerDay) {
    throw badRequest('AUTO_BET_COUNT', `At most ${L.maxBetsPerDay} bets a day`);
  }
  if (!Number.isInteger(r.dailyLossLimitKes) || r.dailyLossLimitKes < r.stakeKes || r.dailyLossLimitKes > L.maxDailyLossKes) {
    throw badRequest('AUTO_BET_LOSS', `Daily loss limit must be at least one stake and at most KES ${L.maxDailyLossKes.toLocaleString()}`);
  }
  if (!Number.isInteger(r.minutesBefore) || r.minutesBefore < L.minMinutesBefore || r.minutesBefore > L.maxMinutesBefore) {
    throw badRequest('AUTO_BET_WINDOW', `Bet ${L.minMinutesBefore} minutes to ${L.maxMinutesBefore / 60} hours before kick-off`);
  }
  if (r.competitions.length > 30) throw badRequest('AUTO_BET_LEAGUES', 'Choose at most 30 leagues');
  return { ...r, line: ou ? r.line : null };
}

const ruleOf = (row: Row): AutoBetRule => JSON.parse(row.rule as string);

/** Today's auto bets for a player (Kenya day): count, open stake, and net result of the settled ones (cents). */
export function todayStats(db: DB, userId: number, now = Date.now()) {
  const rows = all(db, 'SELECT stake, status, payout FROM bets WHERE user_id = ? AND auto_bet = 1 AND created_at >= ?', userId, eatDayStart(now));
  let open = 0, net = 0;
  for (const b of rows) {
    if (b.status === 'open') open += b.stake as number;
    else net += (b.payout as number) - (b.stake as number);
  }
  // the loss counted against the limit: settled losses, and every open stake as if it loses (worst case)
  return { bets: rows.length, openStake: open, net, atRisk: Math.max(0, -net) + open };
}

/** A player's Auto Bet results (cents): all time and the last 7 days. */
export function autoBetResults(db: DB, userId: number, now = Date.now()) {
  const period = (since: number) => {
    const r = one(db, `SELECT COUNT(*) AS bets, SUM(CASE WHEN status = 'won' THEN 1 ELSE 0 END) AS won,
        SUM(CASE WHEN status = 'lost' THEN 1 ELSE 0 END) AS lost, SUM(CASE WHEN status = 'open' THEN 1 ELSE 0 END) AS open,
        COALESCE(SUM(stake), 0) AS staked, COALESCE(SUM(CASE WHEN status != 'open' THEN payout - stake ELSE 0 END), 0) AS net
      FROM bets WHERE user_id = ? AND auto_bet = 1 AND created_at >= ?`, userId, since)!;
    return { bets: Number(r.bets), won: Number(r.won ?? 0), lost: Number(r.lost ?? 0), open: Number(r.open ?? 0), staked: Number(r.staked), net: Number(r.net) };
  };
  return { all: period(0), week: period(now - 7 * DAY) };
}

export function getAutoBet(db: DB, userId: number, now = Date.now()) {
  const row = one(db, 'SELECT * FROM auto_bet_rules WHERE user_id = ?', userId);
  const recent = all(db, `SELECT b.id, b.stake, b.total_odds, b.status, b.payout, b.created_at, m.home, m.away, o.label, mk.name AS market
    FROM bets b JOIN bet_selections s ON s.bet_id = b.id JOIN matches m ON m.id = s.match_id
    JOIN outcomes o ON o.id = s.outcome_id JOIN markets mk ON mk.id = o.market_id
    WHERE b.user_id = ? AND b.auto_bet = 1 ORDER BY b.id DESC LIMIT 20`, userId).map((b) => ({
    id: b.id, stake: b.stake, odds: b.total_odds, status: b.status, payout: b.payout, createdAt: b.created_at,
    match: `${b.home} vs ${b.away}`, selection: `${b.market}: ${b.label}`,
  }));
  return {
    rule: row ? ruleOf(row) : null,
    active: !!row?.active && (row.expires_at as number) > now,
    expiresAt: (row?.expires_at as number | undefined) ?? null,
    stoppedReason: (row?.stopped_reason as string | null | undefined) ?? null,
    houseEnabled: getSettings(db).autoBetEnabled,
    today: todayStats(db, userId, now),
    results: autoBetResults(db, userId, now),
    // "keep it on for 7 more days": while it runs, or after it switched itself off at the end of its 7 days
    renewable: !!row && ((!!row.active && (row.expires_at as number) > now) || row.stopped_reason === 'expired'),
    recent,
    limits: AUTO_BET_LIMITS,
  };
}

/** Switch Auto Bet on with this rule (or change it): runs for the next 7 days. */
export function setAutoBet(db: DB, userId: number, input: AutoBetRule, now = Date.now()) {
  const user = getActiveUser(db, userId);
  assertNotExcluded(user, now);
  if (!getSettings(db).autoBetEnabled) throw forbidden('AUTO_BET_OFF', 'Auto Bet is switched off at the moment');
  const rule = validateRule(input);
  if (rule.sport && !one(db, 'SELECT id FROM sports WHERE slug = ?', rule.sport)) throw badRequest('AUTO_BET_SPORT', 'Unknown sport');
  if (rule.competitions.length) {
    const n = one(db, `SELECT COUNT(*) AS n FROM competitions WHERE slug IN (${placeholders(rule.competitions.length)})`, ...rule.competitions)!.n;
    if (n !== new Set(rule.competitions).size) throw badRequest('AUTO_BET_LEAGUES', 'Unknown league');
  }
  const expires = now + AUTO_BET_LIMITS.days * DAY;
  run(db, `INSERT INTO auto_bet_rules (user_id, rule, active, created_at, updated_at, expires_at, stopped_reason)
    VALUES (?, ?, 1, ?, ?, ?, NULL)
    ON CONFLICT(user_id) DO UPDATE SET rule = excluded.rule, active = 1, updated_at = excluded.updated_at, expires_at = excluded.expires_at, stopped_reason = NULL, renew_reminded = NULL`,
  userId, JSON.stringify(rule), now, now, expires);
  return getAutoBet(db, userId, now);
}

/** Keep the same rule on for 7 more days from now (it's running, or it switched itself off after its 7 days). */
export function renewAutoBet(db: DB, userId: number, now = Date.now()) {
  const row = one(db, 'SELECT * FROM auto_bet_rules WHERE user_id = ?', userId);
  const running = !!row?.active && (row.expires_at as number) > now;
  if (!row || !(running || row.stopped_reason === 'expired')) throw badRequest('AUTO_BET_RENEW', 'Set up your rule and turn Auto Bet on again');
  return setAutoBet(db, userId, ruleOf(row), now);
}

/**
 * What a rule would bet in the next 24 hours at today's prices: each match it picks (in kick-off order) and
 * which ones the daily count allows. Prices can change before it bets; nothing is placed.
 */
export function previewAutoBet(db: DB, input: AutoBetRule, now = Date.now()) {
  const rule = validateRule(input);
  const where = ["m.status = 'upcoming'", 'm.start_time > ?', 'm.start_time <= ?'];
  const params: (string | number)[] = [now + 60_000, now + DAY];
  if (rule.sport) { where.push('s.slug = ?'); params.push(rule.sport); }
  if (rule.competitions.length) { where.push(`c.slug IN (${placeholders(rule.competitions.length)})`); params.push(...rule.competitions); }
  const rows = all(db, `SELECT m.id, m.home, m.away, m.start_time, c.name AS competition FROM matches m JOIN sports s ON s.id = m.sport_id
    JOIN competitions c ON c.id = m.competition_id WHERE ${where.join(' AND ')} ORDER BY m.start_time LIMIT 300`, ...params);
  const picks = [];
  for (const m of rows) {
    const o = pickOutcome(db, m.id as number, rule);
    if (!o || o.status !== 'active' || (o.odds as number) < rule.minOdds || (o.odds as number) > rule.maxOdds) continue;
    picks.push({ matchId: m.id, match: `${m.home} vs ${m.away}`, competition: m.competition, startTime: m.start_time,
      betAt: Math.max(now, (m.start_time as number) - rule.minutesBefore * 60_000), selection: `${o.market_name}: ${o.label}`, odds: o.odds });
  }
  // the daily count, Kenya days: which of these it would actually bet
  const perDay = new Map<number, number>();
  const list = picks.map((p) => {
    const day = eatDayStart(p.betAt as number);
    const n = (perDay.get(day) ?? 0) + 1;
    perDay.set(day, n);
    return { ...p, withinDailyCount: n <= rule.maxBetsPerDay };
  });
  return { stakeKes: rule.stakeKes, total: list.length, wouldBet: list.filter((p) => p.withinDailyCount).length, matches: list.slice(0, 40) };
}

/** Auto Bet money already on a match (open auto bets, all players). */
export function autoStakeOnMatch(db: DB, matchId: number) {
  return Number(one(db, `SELECT COALESCE(SUM(b.stake), 0) AS n FROM bets b JOIN bet_selections s ON s.bet_id = b.id
    WHERE b.auto_bet = 1 AND b.status = 'open' AND s.match_id = ?`, matchId)!.n);
}

export function stopAutoBet(db: DB, userId: number, reason: string, now = Date.now()) {
  run(db, 'UPDATE auto_bet_rules SET active = 0, stopped_reason = ?, updated_at = ? WHERE user_id = ? AND active = 1', reason, now, userId);
  return getAutoBet(db, userId, now);
}

/** The outcome a rule picks on one match, or null. Main lines only (the OU / TOTAL market with that line). */
export function pickOutcome(db: DB, matchId: number, rule: AutoBetRule): Row | null {
  const outs = all(db, `SELECT o.id, o.code, o.odds, o.status, o.label, mk.code AS market, mk.name AS market_name, mk.line FROM outcomes o JOIN markets mk ON mk.id = o.market_id
    WHERE o.match_id = ? AND mk.code IN ('1X2', 'WIN', 'DC', 'OU', 'TOTAL')`, matchId);
  const find = (markets: string[], code: string) => outs.find((o) => markets.includes(o.market as string) && o.code === code) ?? null;
  switch (rule.pick) {
    case 'home': return find(['1X2', 'WIN'], '1');
    case 'away': return find(['1X2', 'WIN'], '2');
    case 'draw': return find(['1X2'], 'X');
    case 'home_or_draw': return find(['DC'], '1X');
    case 'away_or_draw': return find(['DC'], 'X2');
    case 'favourite': {
      const sides = outs.filter((o) => ['1X2', 'WIN'].includes(o.market as string) && ['1', '2'].includes(o.code as string));
      return sides.length === 2 ? sides.reduce((a, b) => ((a.odds as number) <= (b.odds as number) ? a : b)) : null;
    }
    case 'over': case 'under':
      return outs.find((o) => ['OU', 'TOTAL'].includes(o.market as string) && o.code === rule.pick && Math.abs((o.line as number) - (rule.line ?? -1)) < 1e-9) ?? null;
  }
}

const say = (db: DB, userId: number, title: string, body: string, now: number) =>
  notify(db, userId, { kind: 'bet', title, body, link: '/account/auto-bet', event: 'auto_bet' }, now);

/** One player's rule, once: place what it allows now. Returns how many bets were placed. */
function runRule(db: DB, row: Row, now: number): number {
  const userId = row.user_id as number;
  if ((row.expires_at as number) <= now) {
    run(db, "UPDATE auto_bet_rules SET active = 0, stopped_reason = 'expired', updated_at = ? WHERE user_id = ?", now, userId);
    say(db, userId, 'Auto Bet switched off', `Auto Bet ran for ${AUTO_BET_LIMITS.days} days and has switched itself off. Turn it on again any time.`, now);
    return 0;
  }
  const user = one(db, 'SELECT * FROM users WHERE id = ? AND deleted_at IS NULL', userId);
  if (!user || user.suspended_at) { stopAutoBet(db, userId, 'account', now); return 0; }
  if (user.excluded_until && user.excluded_until > now) { stopAutoBet(db, userId, 'break', now); return 0; }
  const rule = ruleOf(row);
  const capCents = toCents(getSettings(db).autoBetMatchCapKes);
  const t = todayStats(db, userId, now);
  const stake = toCents(rule.stakeKes);
  let left = rule.maxBetsPerDay - t.bets;
  let atRisk = t.atRisk;
  if (left <= 0 || atRisk + stake > toCents(rule.dailyLossLimitKes)) return 0;
  // matches kicking off within the window (not in the next minute: odds and the slip need time)
  const where = ["m.status = 'upcoming'", 'm.start_time > ?', 'm.start_time <= ?', 'm.suspended_until <= ?'];
  const params: (string | number)[] = [now + 60_000, now + rule.minutesBefore * 60_000, now];
  if (rule.sport) { where.push('s.slug = ?'); params.push(rule.sport); }
  if (rule.competitions.length) { where.push(`c.slug IN (${placeholders(rule.competitions.length)})`); params.push(...rule.competitions); }
  const matches = all(db, `SELECT m.id, m.home, m.away FROM matches m JOIN sports s ON s.id = m.sport_id JOIN competitions c ON c.id = m.competition_id
    WHERE ${where.join(' AND ')} AND NOT EXISTS (SELECT 1 FROM bets b WHERE b.user_id = ? AND b.idempotency_key = 'auto-' || m.id)
    ORDER BY m.start_time LIMIT 50`, ...params, userId);
  let placed = 0;
  for (const m of matches) {
    if (left <= 0 || atRisk + stake > toCents(rule.dailyLossLimitKes)) break;
    const o = pickOutcome(db, m.id as number, rule);
    if (!o || o.status !== 'active' || (o.odds as number) < rule.minOdds || (o.odds as number) > rule.maxOdds) continue;
    // the house cap: Auto Bet money on one match, all players together
    if (capCents > 0 && autoStakeOnMatch(db, m.id as number) + stake > capCents) continue;
    if (balance(db, userId) < stake) {
      stopAutoBet(db, userId, 'balance', now);
      say(db, userId, 'Auto Bet paused', `Your balance is below the KES ${rule.stakeKes} stake, so Auto Bet has stopped. Deposit and turn it on again if you wish.`, now);
      break;
    }
    try {
      const r = placeBet(db, userId, { selections: [{ outcomeId: o.id as number, odds: o.odds as number }], stake: rule.stakeKes, acceptOddsChanges: false, idempotencyKey: `auto-${m.id}` }, now);
      if (r.duplicate) continue;
      run(db, 'UPDATE bets SET auto_bet = 1 WHERE id = ?', r.bet.id);
      placed++; left--; atRisk += stake;
      notify(db, userId, { kind: 'bet', title: 'Auto Bet placed', body: `${m.home} vs ${m.away} - ${o.market_name}: ${o.label} @ ${(o.odds as number).toFixed(2)}, ${formatKES(stake)}`,
        link: `/mybets/${r.bet.id}`, event: 'auto_bet' }, now);
    } catch (e) {
      // the house paused betting, the selection closed, an exposure limit: skip this match, the rule carries on
      const code = (e as { code?: string }).code;
      if (code === 'BETTING_PAUSED' || code === 'SELF_EXCLUDED' || code === 'ACCOUNT_SUSPENDED' || code === 'NOT_IN_YOUR_COUNTRY') break;
    }
  }
  return placed;
}

/** The morning message: yesterday's auto bets, once a day, to anyone who had some. */
function morningSummaries(db: DB, now: number) {
  const today = eatDayStart(now);
  if (now - today < AUTO_BET_LIMITS.summaryHourEat * 3600_000) return;
  const rows = all(db, 'SELECT user_id, active FROM auto_bet_rules WHERE summary_day IS NULL OR summary_day < ?', today);
  for (const r of rows) {
    run(db, 'UPDATE auto_bet_rules SET summary_day = ? WHERE user_id = ?', today, r.user_id);
    const y = all(db, 'SELECT stake, status, payout FROM bets WHERE user_id = ? AND auto_bet = 1 AND created_at >= ? AND created_at < ?', r.user_id, today - DAY, today);
    if (!y.length) continue;
    const settled = y.filter((b) => b.status !== 'open');
    const net = settled.reduce((a, b) => a + (b.payout as number) - (b.stake as number), 0);
    const open = y.length - settled.length;
    say(db, r.user_id as number, 'Auto Bet yesterday',
      `${y.length} bet${y.length > 1 ? 's' : ''} placed: ${net >= 0 ? 'won' : 'lost'} ${formatKES(Math.abs(net))}${open ? ` (${open} still open)` : ''}.`
      + `${r.active ? ' Tap to see them or turn Auto Bet off.' : ''}`, now);
  }
}

/** A day before a rule switches itself off: one "keep it on?" message per expiry. */
function renewReminders(db: DB, now: number) {
  const rows = all(db, `SELECT user_id, expires_at FROM auto_bet_rules WHERE active = 1 AND expires_at > ? AND expires_at <= ?
    AND (renew_reminded IS NULL OR renew_reminded != expires_at)`, now, now + DAY);
  for (const r of rows) {
    run(db, 'UPDATE auto_bet_rules SET renew_reminded = ? WHERE user_id = ?', r.expires_at, r.user_id);
    say(db, r.user_id as number, 'Auto Bet ends tomorrow', `Your Auto Bet switches itself off in under a day. Tap to keep the same rule on for ${AUTO_BET_LIMITS.days} more days, or let it stop.`, now);
  }
}

let lastRun = 0;
/** Called every second with the other ticks; does its work once a minute. */
export function autoBetTick(db: DB, now = Date.now(), force = false) {
  if (!force && now - lastRun < 60_000) return 0;
  lastRun = now;
  morningSummaries(db, now);
  renewReminders(db, now);
  const st = getSettings(db);
  if (!st.sportsbookEnabled || !st.autoBetEnabled || !st.bettingEnabled) return 0;
  let n = 0;
  for (const row of all(db, 'SELECT * FROM auto_bet_rules WHERE active = 1')) {
    try { n += runRule(db, row, now); } catch (e) { console.error('[auto-bet] rule failed', row.user_id, e); }
  }
  return n;
}

/** Admin: who has Auto Bet on, and how it is going today. */
export function adminAutoBets(db: DB, now = Date.now()) {
  return all(db, `SELECT r.user_id, r.rule, r.active, r.expires_at, r.stopped_reason, r.updated_at, u.phone, u.username
    FROM auto_bet_rules r JOIN users u ON u.id = r.user_id ORDER BY r.active DESC, r.updated_at DESC LIMIT 200`).map((r) => ({
    userId: r.user_id, username: r.username ?? null, phone: r.phone, rule: ruleOf(r), active: !!r.active && (r.expires_at as number) > now,
    expiresAt: r.expires_at, stoppedReason: r.stopped_reason, today: todayStats(db, r.user_id as number, now),
  }));
}

/** Admin: how Auto Bet is doing for the house - last 7 and 30 days, and the rules players pick. */
export function autoBetReport(db: DB, now = Date.now()) {
  const period = (days: number) => {
    const r = one(db, `SELECT COUNT(*) AS bets, COUNT(DISTINCT user_id) AS players, COALESCE(SUM(stake), 0) AS staked,
        COALESCE(SUM(CASE WHEN status != 'open' THEN stake ELSE 0 END), 0) AS settled_stake,
        COALESCE(SUM(CASE WHEN status != 'open' THEN payout ELSE 0 END), 0) AS paid,
        COALESCE(SUM(CASE WHEN status = 'open' THEN stake ELSE 0 END), 0) AS open_stake,
        SUM(CASE WHEN status = 'won' THEN 1 ELSE 0 END) AS won, SUM(CASE WHEN status = 'lost' THEN 1 ELSE 0 END) AS lost
      FROM bets WHERE auto_bet = 1 AND created_at >= ?`, now - days * DAY)!;
    const settled = Number(r.settled_stake), paid = Number(r.paid);
    return {
      days, bets: Number(r.bets), players: Number(r.players), staked: Number(r.staked), openStake: Number(r.open_stake),
      won: Number(r.won ?? 0), lost: Number(r.lost ?? 0),
      houseResult: settled - paid, // what EchoStake kept on settled auto bets (negative = players won)
      margin: settled ? (settled - paid) / settled : null,
    };
  };
  const picks: Record<string, number> = {};
  for (const r of all(db, 'SELECT rule FROM auto_bet_rules WHERE active = 1 AND expires_at > ?', now)) {
    const p = ruleOf(r).pick;
    picks[p] = (picks[p] ?? 0) + 1;
  }
  const active = Object.values(picks).reduce((a, b) => a + b, 0);
  return { week: period(7), month: period(30), active, picks: Object.entries(picks).sort((a, b) => b[1] - a[1]).map(([pick, n]) => ({ pick, n })),
    matchCapKes: getSettings(db).autoBetMatchCapKes };
}
