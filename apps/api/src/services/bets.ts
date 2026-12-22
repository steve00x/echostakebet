import { randomBytes } from 'node:crypto';
import { all, one, placeholders, run, tx, type DB, type Row } from '../db.ts';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.ts';
import { grade } from '../lib/model.ts';
import { getSettings, maxPayoutCents, SPORTSBOOK_OFF, taxOf } from './settings.ts';
import { awardFreeBet, freeBetPayout, onBetLost, usableFreeBet } from './bonuses.ts';
import { priceBuilder } from './builder.ts';
import { notify } from './notifications.ts';
import { balance, post } from './wallet.ts';
import { assertNotExcluded, getActiveUser } from './users.ts';
import { settleJackpotsForMatch } from './jackpots.ts';
import { assertExposure } from './risk.ts';
import {
  MAX_SELECTIONS, combineOdds, computePayout, formatKES, toCents,
} from '../../../../packages/shared/money.ts';

export interface PlaceBetInput {
  selections: { outcomeId: number; odds: number }[];
  stake: number; // KES (ignored for a free bet: the free bet's amount is the stake)
  acceptOddsChanges: boolean;
  idempotencyKey: string;
  /** Use one of the player's free bets as the stake. */
  freeBetId?: number | null;
  /** Same-match bet builder; `builderOdds` is the price the player saw. */
  builder?: boolean;
  builderOdds?: number | null;
}

const SELECTION_SELECT = `
  SELECT o.id AS outcome_id, o.odds, o.status AS outcome_status, o.label, o.code AS outcome_code,
         mk.name AS market_name, mk.code AS market_code,
         m.id AS match_id, m.home, m.away, m.status AS match_status, m.start_time, m.suspended_until, m.source AS match_source,
         m.home_score, m.away_score, m.clock
  FROM outcomes o JOIN markets mk ON mk.id = o.market_id JOIN matches m ON m.id = o.match_id`;

export function placeBet(db: DB, userId: number, input: PlaceBetInput, now = Date.now()) {
  const user = getActiveUser(db, userId);
  assertNotExcluded(user, now);

  const existing = one(db, 'SELECT id FROM bets WHERE user_id = ? AND idempotency_key = ?', userId, input.idempotencyKey);
  if (existing) return { bet: getBet(db, userId, existing.id, now), duplicate: true };

  const settings = getSettings(db);
  if (!settings.sportsbookEnabled) throw forbidden(SPORTSBOOK_OFF.code, SPORTSBOOK_OFF.message);
  if (!settings.bettingEnabled) throw forbidden('BETTING_PAUSED', 'Betting is temporarily paused. Please try again shortly.');
  if (!input.selections.length) throw badRequest('NO_SELECTIONS', 'Add at least one selection');
  if (input.selections.length > MAX_SELECTIONS) throw badRequest('TOO_MANY_SELECTIONS', `Maximum ${MAX_SELECTIONS} selections`);
  const freeBet = input.freeBetId ? usableFreeBet(db, userId, input.freeBetId, now) : null;
  if (!freeBet && (input.stake < settings.minStakeKes || input.stake > settings.maxStakeKes)) {
    throw badRequest('INVALID_STAKE', `Stake must be between KES ${settings.minStakeKes} and KES ${settings.maxStakeKes.toLocaleString()}`);
  }

  const ids = input.selections.map((s) => s.outcomeId);
  if (new Set(ids).size !== ids.length) throw badRequest('DUPLICATE_SELECTION', 'Duplicate selection');
  const rows = all(db, `${SELECTION_SELECT} WHERE o.id IN (${placeholders(ids.length)})`, ...ids);
  if (rows.length !== ids.length) throw badRequest('UNKNOWN_SELECTION', 'One or more selections no longer exist');
  const byId = new Map(rows.map((r) => [r.outcome_id as number, r]));

  const matchIds = rows.map((r) => r.match_id);
  if (!input.builder && new Set(matchIds).size !== matchIds.length) {
    throw badRequest('SAME_MATCH', 'Only one selection per match is allowed. Use Bet Builder to combine selections from one match.');
  }

  const unavailable = rows.filter(
    // A real match still marked upcoming after kick-off (e.g. the feed fell behind) is closed too.
    (r) =>
      r.outcome_status !== 'active' || r.match_status === 'finished' || r.suspended_until > now ||
      (r.match_source !== 'sim' && r.match_status === 'upcoming' && r.start_time <= now),
  );
  if (unavailable.length) {
    throw conflict('SELECTION_UNAVAILABLE', 'Some selections are suspended or closed', {
      outcomeIds: unavailable.map((r) => r.outcome_id),
    });
  }

  const changed = input.selections
    .map((s) => ({ outcomeId: s.outcomeId, odds: byId.get(s.outcomeId)!.odds as number, was: s.odds }))
    .filter((c) => Math.abs(c.odds - c.was) > 0.001);
  if (changed.length && !input.acceptOddsChanges) {
    throw conflict('ODDS_CHANGED', 'Odds have changed. Review and accept the new odds.', { changes: changed });
  }

  let totalOdds = combineOdds(rows.map((r) => r.odds));
  if (input.builder) {
    const priced = priceBuilder(db, ids, now);
    if (input.builderOdds != null && Math.abs(priced.odds - input.builderOdds) > 0.001 && !input.acceptOddsChanges) {
      throw conflict('ODDS_CHANGED', 'The bet builder price has changed. Review and accept the new price.', { builderOdds: priced.odds });
    }
    totalOdds = priced.odds;
  }
  if (freeBet && totalOdds < freeBet.min_odds - 1e-9) {
    throw badRequest('FREE_BET_MIN_ODDS', `This free bet needs total odds of at least ${Number(freeBet.min_odds).toFixed(2)}`);
  }

  const stake = freeBet ? (freeBet.amount as number) : toCents(input.stake);
  // A free bet pays winnings only and carries no excise (the player paid no stake).
  const breakdown = freeBet
    ? { excise: 0, payout: freeBetPayout(stake, totalOdds, settings.whtRate, maxPayoutCents(settings)).payout }
    : computePayout(stake, totalOdds, taxOf(settings), maxPayoutCents(settings));

  const betId = tx(db, () => {
    if (freeBet) {
      const used = run(db, "UPDATE free_bets SET status = 'used' WHERE id = ? AND status = 'active'", freeBet.id);
      if (used.changes !== 1) throw conflict('FREE_BET_USED', 'This free bet has already been used');
    } else if (balance(db, userId) < stake) throw badRequest('INSUFFICIENT_FUNDS', 'Insufficient balance. Please deposit.');
    // Risk control: no single outcome may carry more than the exposure limit.
    assertExposure(db, rows.map((r) => r.outcome_id as number), breakdown.payout);
    const { id } = run(
      db,
      `INSERT INTO bets (user_id, kind, stake, excise, total_odds, potential_win, idempotency_key, created_at, free_bet_id, builder)
       VALUES (?, 'sports', ?, ?, ?, ?, ?, ?, ?, ?)`,
      userId, stake, breakdown.excise, totalOdds, breakdown.payout, input.idempotencyKey, now, freeBet?.id ?? null, input.builder ? 1 : 0,
    );
    for (const r of rows) {
      run(db, 'INSERT INTO bet_selections (bet_id, match_id, outcome_id, odds) VALUES (?, ?, ?, ?)', id, r.match_id, r.outcome_id, r.odds);
    }
    if (freeBet) run(db, 'UPDATE free_bets SET used_bet_id = ? WHERE id = ?', id, freeBet.id);
    else post(db, userId, -stake, 'bet_stake', `bet:${id}`, `Bet #${id} stake`, now);
    return id;
  });
  return { bet: getBet(db, userId, betId, now), duplicate: false };
}

function betSummary(b: Row) {
  return {
    id: b.id,
    kind: b.kind,
    stake: b.stake,
    excise: b.excise,
    totalOdds: b.total_odds,
    potentialWin: b.potential_win,
    status: b.status,
    payout: b.payout,
    wht: b.wht,
    createdAt: b.created_at,
    settledAt: b.settled_at,
    freeBet: !!b.free_bet_id,
    shareCode: (b.share_code ?? null) as string | null,
    builder: !!b.builder,
    cashedOutPart: b.cashed_out_part ?? 0,
    autoBet: !!b.auto_bet,
  };
}

export function listBets(db: DB, userId: number, filter: 'open' | 'settled' | 'all', page: number, limit: number) {
  const cond = filter === 'open' ? "AND status = 'open'" : filter === 'settled' ? "AND status != 'open'" : '';
  const rows = all(db, `SELECT * FROM bets WHERE user_id = ? ${cond} ORDER BY id DESC LIMIT ? OFFSET ?`, userId, limit, (page - 1) * limit);
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id as number);
  const countRows = (table: string) =>
    all(db, `SELECT bet_id, COUNT(*) AS n FROM ${table} WHERE bet_id IN (${placeholders(ids.length)}) GROUP BY bet_id`, ...ids);
  const counts = new Map(
    [...countRows('bet_selections'), ...countRows('jackpot_picks')].map((r) => [r.bet_id as number, r.n as number]),
  );
  // Open sports bets carry their legs with live scores, so the list can show progress.
  const openIds = rows.filter((r) => r.status === 'open' && r.kind !== 'jackpot').map((r) => r.id as number);
  const legs = new Map<number, ReturnType<typeof legRow>[]>();
  if (openIds.length) {
    for (const s of all(
      db,
      `SELECT bs.bet_id, bs.id, bs.odds AS placed_odds, bs.status AS sel_status, s.*
       FROM bet_selections bs JOIN (${SELECTION_SELECT}) s ON s.outcome_id = bs.outcome_id
       WHERE bs.bet_id IN (${placeholders(openIds.length)}) ORDER BY bs.id`,
      ...openIds,
    )) {
      const list = legs.get(s.bet_id as number) ?? [];
      list.push(legRow(s));
      legs.set(s.bet_id as number, list);
    }
  }
  return rows.map((b) => ({ ...betSummary(b), selectionCount: counts.get(b.id) ?? 0, ...(legs.has(b.id) ? { selections: legs.get(b.id) } : {}) }));
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function legRow(s: any) {
  return {
    id: s.id, matchId: s.match_id, home: s.home, away: s.away, startTime: s.start_time, matchStatus: s.match_status,
    minute: Math.floor(s.clock), homeScore: s.home_score, awayScore: s.away_score, market: s.market_name, pick: s.label,
    odds: s.placed_odds, status: s.sel_status,
  };
}

export function getBet(db: DB, userId: number, betId: number, now = Date.now()) {
  const b = one(db, 'SELECT * FROM bets WHERE id = ? AND user_id = ?', betId, userId);
  if (!b) throw notFound('Bet not found');
  const selections = all(
    db,
    `SELECT bs.id, bs.odds AS placed_odds, bs.status AS sel_status, s.*
     FROM bet_selections bs JOIN (${SELECTION_SELECT}) s ON s.outcome_id = bs.outcome_id
     WHERE bs.bet_id = ? ORDER BY bs.id`,
    betId,
  ).map((s) => ({
    id: s.id,
    matchId: s.match_id,
    home: s.home,
    away: s.away,
    startTime: s.start_time,
    matchStatus: s.match_status,
    minute: Math.floor(s.clock),
    homeScore: s.home_score,
    awayScore: s.away_score,
    market: s.market_name,
    pick: s.label,
    odds: s.placed_odds,
    status: s.sel_status,
    outcomeId: s.outcome_id,
    currentOdds: s.odds,
    available: s.outcome_status === 'active' && s.match_status !== 'finished' && !(s.suspended_until > now),
  }));
  let jackpot = null;
  if (b.kind === 'jackpot') {
    const jp = one(db, 'SELECT id, name FROM jackpots WHERE id = ?', b.jackpot_id);
    const picks = all(
      db,
      `SELECT jp.match_id, jp.pick, jp.correct, m.home, m.away, m.status, m.home_score, m.away_score, m.start_time
       FROM jackpot_picks jp JOIN matches m ON m.id = jp.match_id
       JOIN jackpot_matches jm ON jm.match_id = jp.match_id AND jm.jackpot_id = ?
       WHERE jp.bet_id = ? ORDER BY jm.position`,
      b.jackpot_id, betId,
    ).map((p) => ({
      matchId: p.match_id, home: p.home, away: p.away, pick: p.pick, correct: p.correct,
      matchStatus: p.status, homeScore: p.home_score, awayScore: p.away_score, startTime: p.start_time,
    }));
    jackpot = { id: jp?.id, name: jp?.name, picks };
  }
  return { ...betSummary(b), selections, jackpot, cashout: cashoutQuote(db, b, now) };
}

/** Grades a finished match and settles every bet that depends on it. */
export function settleMatch(db: DB, matchId: number, now = Date.now()): void {
  tx(db, () => {
    const m = one(db, 'SELECT * FROM matches WHERE id = ?', matchId);
    if (!m || m.status !== 'finished') return;
    const outcomes = all(
      db,
      `SELECT o.id, o.code, mk.code AS market, mk.line FROM outcomes o JOIN markets mk ON mk.id = o.market_id
       WHERE o.match_id = ? AND o.status IN ('active','suspended')`,
      matchId,
    );
    const set = db.prepare('UPDATE outcomes SET status = ? WHERE id = ?');
    for (const o of outcomes) {
      set.run(grade(o.market, o.code, o.line, m.home_score, m.away_score), o.id);
    }
    run(
      db,
      `UPDATE bet_selections SET status = (SELECT o.status FROM outcomes o WHERE o.id = bet_selections.outcome_id)
       WHERE match_id = ? AND status = 'open'`,
      matchId,
    );
    const betIds = all(db, "SELECT DISTINCT bs.bet_id FROM bet_selections bs JOIN bets b ON b.id = bs.bet_id WHERE bs.match_id = ? AND b.status = 'open'", matchId);
    for (const { bet_id } of betIds) evaluateBet(db, bet_id, now);
    settleJackpotsForMatch(db, m, now);
  });
}

/** Cancels a match: every selection on it becomes void (odds 1.00) and affected bets re-evaluate. */
export function voidMatch(db: DB, matchId: number, now = Date.now()): void {
  tx(db, () => {
    const m = one(db, 'SELECT * FROM matches WHERE id = ?', matchId);
    if (!m) throw notFound('Match not found');
    if (m.status === 'finished') throw conflict('MATCH_FINISHED', 'Finished matches cannot be voided');
    const inJackpot = one(db, "SELECT 1 FROM jackpot_matches jm JOIN jackpots j ON j.id = jm.jackpot_id WHERE jm.match_id = ? AND j.status != 'settled'", matchId);
    if (inJackpot) throw conflict('IN_JACKPOT', 'This match is part of an active jackpot and cannot be voided');
    run(db, "UPDATE outcomes SET status = 'void' WHERE match_id = ?", matchId);
    run(db, "UPDATE bet_selections SET status = 'void' WHERE match_id = ? AND status = 'open'", matchId);
    run(db, "UPDATE matches SET status = 'finished', voided = 1, suspended_until = 0, finished_at = ? WHERE id = ?", now, matchId);
    const betIds = all(db, "SELECT DISTINCT bs.bet_id FROM bet_selections bs JOIN bets b ON b.id = bs.bet_id WHERE bs.match_id = ? AND b.status = 'open'", matchId);
    for (const { bet_id } of betIds) evaluateBet(db, bet_id, now);
  });
}

function evaluateBet(db: DB, betId: number, now: number): void {
  const bet = one(db, 'SELECT * FROM bets WHERE id = ?', betId);
  if (!bet || bet.status !== 'open' || bet.kind !== 'sports') return;
  const sels = all(db, 'SELECT odds, status FROM bet_selections WHERE bet_id = ?', betId);
  const link = `/mybets/${betId}`;
  if (sels.some((s) => s.status === 'lost')) {
    run(db, "UPDATE bets SET status = 'lost', settled_at = ? WHERE id = ?", now, betId);
    notify(db, bet.user_id, { kind: 'bet', title: `Bet #${betId} lost`, body: 'Better luck next time.', link, event: 'bet_lost' }, now);
    onBetLost(db, bet, now);
    return;
  }
  if (sels.some((s) => s.status === 'open')) return;
  // A bet builder is priced as one event, so any void leg voids the whole bet.
  const allVoid = sels.every((s) => s.status === 'void') || (!!bet.builder && sels.some((s) => s.status === 'void'));
  if (allVoid) {
    if (bet.free_bet_id) {
      run(db, "UPDATE bets SET status = 'void', payout = 0, settled_at = ? WHERE id = ?", now, betId);
      awardFreeBet(db, bet.user_id, bet.stake, `Bet #${betId} was void, so your free bet is back`, `void:${betId}`, now);
    } else {
      run(db, "UPDATE bets SET status = 'void', payout = stake, settled_at = ? WHERE id = ?", now, betId);
      post(db, bet.user_id, bet.stake, 'bet_refund', `bet:${betId}`, `Bet #${betId} voided - stake refunded`, now);
      notify(db, bet.user_id, { kind: 'bet', title: `Bet #${betId} voided`, body: `${formatKES(bet.stake)} has been refunded.`, link, event: 'bet_void' }, now);
    }
    return;
  }
  const odds = bet.builder ? bet.total_odds : combineOdds(sels.filter((s) => s.status === 'won').map((s) => s.odds));
  const s = getSettings(db);
  const p = bet.free_bet_id ? freeBetPayout(bet.stake, odds, s.whtRate, maxPayoutCents(s)) : computePayout(bet.stake, odds, taxOf(s), maxPayoutCents(s));
  run(db, "UPDATE bets SET status = 'won', payout = ?, wht = ?, settled_at = ? WHERE id = ?", p.payout, p.wht, now, betId);
  if (p.payout > 0) post(db, bet.user_id, p.payout, 'bet_payout', `bet:${betId}`, `Bet #${betId} won${bet.free_bet_id ? ' (free bet)' : ''}`, now);
  notify(db, bet.user_id, { kind: 'bet', title: `Bet #${betId} won!`, body: `${formatKES(p.payout)} has been added to your balance.`, link, event: 'bet_won' }, now);
}

const CASHOUT_MARGIN = 0.95;


export function cashoutQuote(db: DB, bet: Row, now = Date.now()) {
  if (bet.kind !== 'sports' || bet.status !== 'open' || bet.free_bet_id || bet.builder) return null;
  const sels = all(
    db,
    `SELECT bs.odds AS placed, bs.status, o.odds AS current, o.status AS ostatus, m.suspended_until
     FROM bet_selections bs JOIN outcomes o ON o.id = bs.outcome_id JOIN matches m ON m.id = bs.match_id
     WHERE bs.bet_id = ?`,
    bet.id,
  );
  const netStake = bet.stake - bet.excise;
  let value = netStake;
  for (const s of sels) {
    if (s.status === 'lost') return null;
    if (s.status === 'void') continue;
    value *= s.placed;
    if (s.status === 'open') {
      if (s.ostatus !== 'active' || s.suspended_until > now) return null;
      value /= s.current;
    }
  }
  const maxGross = Math.round(netStake * bet.total_odds);
  const gross = Math.min(Math.round(value * CASHOUT_MARGIN), maxGross);
  const wht = Math.round(Math.max(0, gross - netStake) * getSettings(db).whtRate);
  const payout = gross - wht;
  return payout >= 100 ? { gross, wht, payout } : null;
}

/**
 * Cash out all of a bet (fraction 1) or part of it. A partial cash-out pays
 * that share of the current offer and leaves the rest of the stake riding:
 * stake, excise and potential win shrink by the same share.
 */
export function acceptCashout(db: DB, userId: number, betId: number, expectedPayout: number, now = Date.now(), fraction = 1) {
  tx(db, () => {
    const bet = one(db, 'SELECT * FROM bets WHERE id = ? AND user_id = ?', betId, userId);
    if (!bet) throw notFound('Bet not found');
    const q = cashoutQuote(db, bet, now);
    if (!q) throw conflict('CASHOUT_UNAVAILABLE', 'Cashout is not available for this bet right now');
    if (q.payout < Math.floor(expectedPayout * 0.99)) {
      throw conflict('CASHOUT_CHANGED', 'The cashout amount has changed', { cashout: q });
    }
    const s = getSettings(db);
    if (fraction >= 0.999) {
      run(db, "UPDATE bets SET status = 'cashed_out', payout = ?, wht = ?, settled_at = ? WHERE id = ?", q.payout, q.wht, now, betId);
      post(db, userId, q.payout, 'cashout', `bet:${betId}`, `Bet #${betId} cashed out`, now);
      return;
    }
    if (!s.partialCashoutEnabled) throw conflict('PARTIAL_OFF', 'Partial cash out is not available right now');
    if (fraction < 0.1) throw badRequest('INVALID_FRACTION', 'Cash out at least 10%');
    const keep = 1 - fraction;
    const stake = Math.round(bet.stake * keep);
    if (stake < s.minStakeKes * 100) throw badRequest('REMAINING_TOO_SMALL', `The stake left riding must be at least KES ${s.minStakeKes}. Cash out in full instead.`);
    const part = Math.floor(q.payout * fraction);
    const excise = Math.round(bet.excise * keep);
    const potential = computePayout(stake, bet.total_odds, taxOf(s), maxPayoutCents(s)).payout;
    run(
      db,
      'UPDATE bets SET stake = ?, excise = ?, potential_win = ?, cashed_out_part = cashed_out_part + ? WHERE id = ?',
      stake, excise, potential, part, betId,
    );
    post(db, userId, part, 'cashout', `bet:${betId}`, `Bet #${betId} partly cashed out (${Math.round(fraction * 100)}%)`, now);
  });
  return getBet(db, userId, betId, now);
}

const SHARE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function createShare(db: DB, outcomeIds: number[], now = Date.now()): string {
  const found = all(db, `SELECT id FROM outcomes WHERE id IN (${placeholders(outcomeIds.length)})`, ...outcomeIds);
  if (found.length !== outcomeIds.length) throw badRequest('UNKNOWN_SELECTION', 'Unknown selections');
  for (let attempt = 0; attempt < 5; attempt++) {
    const bytes = randomBytes(7);
    const code = Array.from(bytes, (b) => SHARE_ALPHABET[b % SHARE_ALPHABET.length]).join('');
    const r = db.prepare('INSERT OR IGNORE INTO share_codes (code, outcome_ids, created_at) VALUES (?, ?, ?)').run(code, JSON.stringify(outcomeIds), now);
    if (Number(r.changes) === 1) return code;
  }
  throw new Error('Could not allocate share code');
}

/**
 * The share code of a placed sports bet: made the first time, then always the same.
 * Whoever loads it gets the same selections at current odds; never the stake or the player.
 */
export function shareBet(db: DB, userId: number, betId: number, now = Date.now()): string {
  const b = one(db, 'SELECT id, kind, share_code FROM bets WHERE id = ? AND user_id = ?', betId, userId);
  if (!b) throw notFound('Bet not found');
  if (b.kind !== 'sports') throw badRequest('NOT_SHAREABLE', 'Only sports bets can be shared');
  if (b.share_code) return b.share_code as string;
  const ids = all(db, 'SELECT outcome_id FROM bet_selections WHERE bet_id = ? ORDER BY id', betId).map((r) => r.outcome_id as number);
  const code = createShare(db, ids, now);
  run(db, 'UPDATE bets SET share_code = ? WHERE id = ?', code, betId);
  return code;
}

export function getShare(db: DB, code: string) {
  const row = one(db, 'SELECT outcome_ids FROM share_codes WHERE code = ?', code.toUpperCase());
  if (!row) throw notFound('Shared betslip not found');
  const ids = JSON.parse(row.outcome_ids) as number[];
  const rows = ids.length ? all(db, `${SELECTION_SELECT} WHERE o.id IN (${placeholders(ids.length)})`, ...ids) : [];
  return rows.map((r) => ({
    outcomeId: r.outcome_id,
    matchId: r.match_id,
    home: r.home,
    away: r.away,
    market: r.market_name,
    pick: r.label,
    odds: r.odds,
    available: r.outcome_status === 'active' && r.match_status !== 'finished',
  }));
}
