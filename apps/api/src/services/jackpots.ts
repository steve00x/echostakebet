import { all, one, placeholders, run, tx, type DB, type Row } from '../db.ts';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.ts';
import { getSettings, SPORTSBOOK_OFF } from './settings.ts';
import { notify } from './notifications.ts';
import { balance, post } from './wallet.ts';
import { assertNotExcluded, getActiveUser } from './users.ts';
import { toCents } from '../../../../packages/shared/money.ts';

export const JACKPOT = {
  name: 'Midweek Jackpot',
  size: 12,
  stakeKes: 99,
  prizeKes: 2_000_000,
  bonusKes: { 11: 50_000, 10: 5_000 } as Record<number, number>,
};

function resultOf(m: Row): '1' | 'X' | '2' {
  return m.home_score > m.away_score ? '1' : m.home_score < m.away_score ? '2' : 'X';
}

/** Closes expired jackpots and opens a new one when none is open. */
export function ensureJackpot(db: DB, now = Date.now()): void {
  run(db, "UPDATE jackpots SET status = 'closed' WHERE status = 'open' AND closes_at <= ?", now);
  if (one(db, "SELECT id FROM jackpots WHERE status = 'open'")) return;
  const matches = all(
    db,
    `SELECT m.id, m.start_time FROM matches m JOIN sports s ON s.id = m.sport_id
     WHERE s.slug = 'soccer' AND m.status = 'upcoming' AND m.start_time >= ?
       AND m.id NOT IN (SELECT jm.match_id FROM jackpot_matches jm JOIN jackpots j ON j.id = jm.jackpot_id WHERE j.status != 'settled')
     ORDER BY m.start_time LIMIT ?`,
    now + 10 * 60_000, JACKPOT.size,
  );
  if (matches.length < JACKPOT.size) return;
  tx(db, () => {
    const { id } = run(
      db,
      'INSERT INTO jackpots (name, stake, prize, closes_at, created_at) VALUES (?, ?, ?, ?, ?)',
      JACKPOT.name, toCents(JACKPOT.stakeKes), toCents(JACKPOT.prizeKes), matches[0]!.start_time, now,
    );
    matches.forEach((m, i) => run(db, 'INSERT INTO jackpot_matches (jackpot_id, match_id, position) VALUES (?, ?, ?)', id, m.id, i + 1));
  });
}

export function settleJackpotsForMatch(db: DB, match: Row, now: number): void {
  const result = resultOf(match);
  run(db, 'UPDATE jackpot_picks SET correct = (pick = ?) WHERE match_id = ?', result, match.id);
  const jackpots = all(
    db,
    "SELECT j.* FROM jackpots j JOIN jackpot_matches jm ON jm.jackpot_id = j.id WHERE jm.match_id = ? AND j.status != 'settled'",
    match.id,
  );
  for (const j of jackpots) {
    const pending = one(
      db,
      "SELECT COUNT(*) AS n FROM jackpot_matches jm JOIN matches m ON m.id = jm.match_id WHERE jm.jackpot_id = ? AND m.status != 'finished'",
      j.id,
    );
    if (Number(pending?.n) > 0) continue;
    const bets = all(db, "SELECT * FROM bets WHERE jackpot_id = ? AND status = 'open'", j.id);
    for (const b of bets) {
      const correct = Number(one(db, 'SELECT COUNT(*) AS n FROM jackpot_picks WHERE bet_id = ? AND correct = 1', b.id)?.n ?? 0);
      const gross = correct === JACKPOT.size ? j.prize : toCents(JACKPOT.bonusKes[correct] ?? 0);
      if (gross > 0) {
        const wht = Math.round(Math.max(0, gross - (b.stake - b.excise)) * getSettings(db).whtRate);
        run(db, "UPDATE bets SET status = 'won', payout = ?, wht = ?, settled_at = ? WHERE id = ?", gross - wht, wht, now, b.id);
        post(db, b.user_id, gross - wht, 'bet_payout', `bet:${b.id}`, `${j.name} - ${correct}/${JACKPOT.size} correct`, now);
        notify(db, b.user_id, { kind: 'bet', title: `${j.name}: ${correct}/${JACKPOT.size} correct!`, body: 'Your prize has been paid to your balance.', link: `/mybets/${b.id}` }, now);
      } else {
        run(db, "UPDATE bets SET status = 'lost', settled_at = ? WHERE id = ?", now, b.id);
        notify(db, b.user_id, { kind: 'bet', title: `${j.name} settled`, body: `You got ${correct}/${JACKPOT.size} correct.`, link: `/mybets/${b.id}` }, now);
      }
    }
    run(db, "UPDATE jackpots SET status = 'settled', settled_at = ? WHERE id = ?", now, j.id);
  }
}

function jackpotMatches(db: DB, jackpotId: number) {
  return all(
    db,
    `SELECT m.id, m.home, m.away, m.start_time, m.status, m.home_score, m.away_score, c.name AS competition, jm.position
     FROM jackpot_matches jm JOIN matches m ON m.id = jm.match_id JOIN competitions c ON c.id = m.competition_id
     WHERE jm.jackpot_id = ? ORDER BY jm.position`,
    jackpotId,
  ).map((m) => ({
    id: m.id, home: m.home, away: m.away, startTime: m.start_time, status: m.status, competition: m.competition,
    homeScore: m.home_score, awayScore: m.away_score, result: m.status === 'finished' ? resultOf(m) : null,
  }));
}

export function jackpotOverview(db: DB) {
  const current = one(db, "SELECT * FROM jackpots WHERE status = 'open' ORDER BY id DESC LIMIT 1");
  const results = all(db, "SELECT * FROM jackpots WHERE status != 'open' ORDER BY id DESC LIMIT 5");
  const shape = (j: Row) => ({
    id: j.id, name: j.name, stake: j.stake, prize: j.prize, closesAt: j.closes_at, status: j.status, settledAt: j.settled_at,
    bonuses: Object.entries(JACKPOT.bonusKes).map(([n, kes]) => ({ correct: Number(n), amount: toCents(kes) })).sort((a, b) => b.correct - a.correct),
    matches: jackpotMatches(db, j.id),
    entries: Number(one(db, 'SELECT COUNT(*) AS n FROM bets WHERE jackpot_id = ?', j.id)?.n ?? 0),
  });
  return { current: current ? shape(current) : null, results: results.map(shape) };
}

export function placeJackpotBet(
  db: DB, userId: number, jackpotId: number, picks: { matchId: number; pick: '1' | 'X' | '2' }[], idempotencyKey: string, now = Date.now(),
): number {
  const user = getActiveUser(db, userId);
  assertNotExcluded(user, now);
  const existing = one(db, 'SELECT id FROM bets WHERE user_id = ? AND idempotency_key = ?', userId, idempotencyKey);
  if (existing) return existing.id;
  if (!getSettings(db).sportsbookEnabled) throw forbidden(SPORTSBOOK_OFF.code, SPORTSBOOK_OFF.message);

  const j = one(db, 'SELECT * FROM jackpots WHERE id = ?', jackpotId);
  if (!j) throw notFound('Jackpot not found');
  if (j.status !== 'open' || j.closes_at <= now) throw conflict('JACKPOT_CLOSED', 'This jackpot is closed');
  const matchIds = all(db, 'SELECT match_id FROM jackpot_matches WHERE jackpot_id = ?', jackpotId).map((r) => r.match_id as number);
  const pickIds = picks.map((p) => p.matchId);
  if (new Set(pickIds).size !== pickIds.length || pickIds.length !== matchIds.length || !pickIds.every((id) => matchIds.includes(id))) {
    throw badRequest('INCOMPLETE_PICKS', `Pick a result for all ${matchIds.length} matches`);
  }
  const started = one(db, `SELECT COUNT(*) AS n FROM matches WHERE id IN (${placeholders(matchIds.length)}) AND status != 'upcoming'`, ...matchIds);
  if (Number(started?.n) > 0) throw conflict('JACKPOT_CLOSED', 'This jackpot is closed');

  return tx(db, () => {
    if (balance(db, userId) < j.stake) throw badRequest('INSUFFICIENT_FUNDS', 'Insufficient balance. Please deposit.');
    const netStake = Math.round(j.stake / (1 + getSettings(db).exciseRate));
    const { id } = run(
      db,
      `INSERT INTO bets (user_id, kind, stake, excise, total_odds, potential_win, jackpot_id, idempotency_key, created_at)
       VALUES (?, 'jackpot', ?, ?, 0, ?, ?, ?, ?)`,
      userId, j.stake, j.stake - netStake, j.prize, jackpotId, idempotencyKey, now,
    );
    for (const p of picks) run(db, 'INSERT INTO jackpot_picks (bet_id, match_id, pick) VALUES (?, ?, ?)', id, p.matchId, p.pick);
    post(db, userId, -j.stake, 'bet_stake', `bet:${id}`, `${j.name} entry #${id}`, now);
    return id;
  });
}
