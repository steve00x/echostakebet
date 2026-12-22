// Virtual football: an original, always-on league of fictional teams. A new
// round of 8 matches kicks off every few minutes. Each round's results are
// fixed from a random seed when the round is created; the seed's hash is shown
// before betting opens and the seed itself after the round, so anyone can check
// the results were not changed. Prices come from the same model, plus a margin.
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { all, one, run, tx, type DB, type Row } from '../db.ts';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.ts';
import { getSettings, maxPayoutCents, SPORTSBOOK_OFF, taxOf } from './settings.ts';
import { balance, post } from './wallet.ts';
import { assertNotExcluded, getActiveUser } from './users.ts';
import { notify } from './notifications.ts';
import { computePayout, formatKES, round2, toCents } from '../../../../packages/shared/money.ts';

export const VIRTUAL_TEAMS: { name: string; short: string; strength: number }[] = [
  { name: 'Savannah Lions', short: 'SAV', strength: 1.32 },
  { name: 'Rift Valley Rhinos', short: 'RIF', strength: 1.26 },
  { name: 'Coastline Sharks', short: 'CST', strength: 1.2 },
  { name: 'Highland Eagles', short: 'HIG', strength: 1.16 },
  { name: 'Thunder Elephants', short: 'THU', strength: 1.12 },
  { name: 'Northern Falcons', short: 'NOR', strength: 1.08 },
  { name: 'Sunset Leopards', short: 'SUN', strength: 1.04 },
  { name: 'Lakeside Herons', short: 'LAK', strength: 1.0 },
  { name: 'Mountain Buffaloes', short: 'MOU', strength: 0.97 },
  { name: 'Delta Crocodiles', short: 'DEL', strength: 0.94 },
  { name: 'Riverbank Hippos', short: 'RIV', strength: 0.91 },
  { name: 'Desert Cheetahs', short: 'DES', strength: 0.88 },
  { name: 'Forest Gorillas', short: 'FOR', strength: 0.85 },
  { name: 'Island Dolphins', short: 'ISL', strength: 0.82 },
  { name: 'Valley Zebras', short: 'VAL', strength: 0.79 },
  { name: 'Golden Impalas', short: 'GOL', strength: 0.76 },
];
const byName = new Map(VIRTUAL_TEAMS.map((t) => [t.name, t]));

export const MARKETS = {
  '1X2': ['1', 'X', '2'],
  OU: ['O', 'U'], // total goals over/under 2.5
  GG: ['Y', 'N'], // both teams to score
} as const;
export type VMarket = keyof typeof MARKETS;
export type VOdds = { [K in VMarket]: Record<(typeof MARKETS)[K][number], number> };
export interface VGoal { minute: number; side: 'home' | 'away' }
export interface VSelection { matchId: number; market: VMarket; pick: string }

export const VIRTUAL_LIMITS = { matchesPerRound: 8, maxSelections: 8 };

// ---- Deterministic randomness from the round seed ----
function uniform(seed: string, label: string): number {
  const h = createHmac('sha256', seed).update(label).digest();
  return h.readUInt32BE(0) / 2 ** 32;
}

function poissonPmf(k: number, lambda: number): number {
  let p = Math.exp(-lambda);
  for (let i = 1; i <= k; i++) p *= lambda / i;
  return p;
}

function samplePoisson(u: number, lambda: number): number {
  let k = 0;
  let cdf = poissonPmf(0, lambda);
  while (u > cdf && k < 12) {
    k++;
    cdf += poissonPmf(k, lambda);
  }
  return k;
}

/** Expected goals for a fixture. */
export function expectedGoals(home: string, away: string): { home: number; away: number } {
  const h = byName.get(home)!.strength;
  const a = byName.get(away)!.strength;
  return { home: 1.42 * Math.pow(h / a, 0.95), away: 1.12 * Math.pow(a / h, 0.95) };
}

/** Fair probabilities for every market from a Poisson score grid. */
export function probabilities(lh: number, la: number) {
  const p = { home: 0, draw: 0, away: 0, over: 0, gg: 0 };
  for (let i = 0; i <= 10; i++) {
    for (let j = 0; j <= 10; j++) {
      const q = poissonPmf(i, lh) * poissonPmf(j, la);
      if (i > j) p.home += q;
      else if (i === j) p.draw += q;
      else p.away += q;
      if (i + j > 2.5) p.over += q;
      if (i > 0 && j > 0) p.gg += q;
    }
  }
  return p;
}

export function priceMatch(home: string, away: string, margin: number): VOdds {
  const xg = expectedGoals(home, away);
  const p = probabilities(xg.home, xg.away);
  const price = (q: number) => Math.min(50, Math.max(1.01, round2(1 / (q * (1 + margin)))));
  return {
    '1X2': { '1': price(p.home), X: price(p.draw), '2': price(p.away) },
    OU: { O: price(p.over), U: price(1 - p.over) },
    GG: { Y: price(p.gg), N: price(1 - p.gg) },
  };
}

/** Pairings and full results for a round, all derived from its seed. */
export function drawRound(seed: string) {
  const teams = VIRTUAL_TEAMS.map((t) => t.name);
  for (let i = teams.length - 1; i > 0; i--) {
    const j = Math.floor(uniform(seed, `pair:${i}`) * (i + 1));
    [teams[i], teams[j]] = [teams[j]!, teams[i]!];
  }
  return Array.from({ length: VIRTUAL_LIMITS.matchesPerRound }, (_, idx) => {
    const home = teams[idx * 2]!;
    const away = teams[idx * 2 + 1]!;
    const xg = expectedGoals(home, away);
    const hs = samplePoisson(uniform(seed, `m${idx}:home`), xg.home);
    const as = samplePoisson(uniform(seed, `m${idx}:away`), xg.away);
    const goals: VGoal[] = [];
    for (let g = 0; g < hs; g++) goals.push({ minute: 1 + Math.floor(uniform(seed, `m${idx}:h${g}`) * 90), side: 'home' });
    for (let g = 0; g < as; g++) goals.push({ minute: 1 + Math.floor(uniform(seed, `m${idx}:a${g}`) * 90), side: 'away' });
    goals.sort((a, b) => a.minute - b.minute || (a.side === 'home' ? -1 : 1));
    return { idx, home, away, homeScore: hs, awayScore: as, goals };
  });
}

export function selectionWon(market: VMarket, pick: string, home: number, away: number): boolean {
  if (market === '1X2') return pick === (home > away ? '1' : home === away ? 'X' : '2');
  if (market === 'OU') return pick === (home + away > 2.5 ? 'O' : 'U');
  return pick === (home > 0 && away > 0 ? 'Y' : 'N');
}

export const seedHashOf = (seed: string) => createHash('sha256').update(seed).digest('hex');

export class VirtualLeague {
  db: DB;
  roundMs: number;
  playMs: number;
  timer: NodeJS.Timeout | null = null;
  lastPrune = 0;

  constructor(db: DB, opts: { roundMs?: number; playMs?: number } = {}) {
    this.db = db;
    this.roundMs = opts.roundMs ?? 180_000;
    this.playMs = opts.playMs ?? 60_000;
  }

  start(): void {
    this.tick(Date.now());
    this.timer = setInterval(() => {
      try {
        this.tick(Date.now());
      } catch (e) {
        console.error('[virtuals] tick failed', e);
      }
    }, 1000);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Keeps the next few rounds scheduled and settles finished ones. */
  tick(now: number): void {
    const first = Math.ceil(now / this.roundMs) * this.roundMs;
    for (let k = 0; k < 3; k++) this.ensureRound(first + k * this.roundMs, now);
    run(this.db, "UPDATE virtual_rounds SET status = 'playing' WHERE status = 'open' AND kickoff_at <= ?", now);
    for (const r of all(this.db, "SELECT id FROM virtual_rounds WHERE status != 'done' AND ends_at <= ? ORDER BY id", now)) this.settle(r.id, now);
    if (now - this.lastPrune > 3600_000) {
      this.lastPrune = now;
      // Rounds nobody bet on are only kept for a day.
      const old = now - 86_400_000;
      run(this.db, 'DELETE FROM virtual_matches WHERE round_id IN (SELECT r.id FROM virtual_rounds r WHERE r.ends_at < ? AND NOT EXISTS (SELECT 1 FROM virtual_bets b WHERE b.round_id = r.id))', old);
      run(this.db, 'DELETE FROM virtual_rounds WHERE ends_at < ? AND NOT EXISTS (SELECT 1 FROM virtual_bets b WHERE b.round_id = virtual_rounds.id)', old);
    }
  }

  private ensureRound(kickoff: number, now: number): void {
    if (one(this.db, 'SELECT 1 FROM virtual_rounds WHERE kickoff_at = ?', kickoff)) return;
    const seed = randomBytes(32).toString('hex');
    const margin = getSettings(this.db).virtualsMargin;
    tx(this.db, () => {
      const r = this.db
        .prepare("INSERT OR IGNORE INTO virtual_rounds (server_seed, seed_hash, kickoff_at, ends_at, status, created_at) VALUES (?, ?, ?, ?, 'open', ?)")
        .run(seed, seedHashOf(seed), kickoff, kickoff + this.playMs, now);
      if (Number(r.changes) !== 1) return;
      const roundId = Number(r.lastInsertRowid);
      for (const m of drawRound(seed)) {
        run(
          this.db,
          'INSERT INTO virtual_matches (round_id, idx, home, away, odds, goals, home_score, away_score) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          roundId, m.idx, m.home, m.away, JSON.stringify(priceMatch(m.home, m.away, margin)), JSON.stringify(m.goals), m.homeScore, m.awayScore,
        );
      }
    });
  }

  settle(roundId: number, now: number): void {
    const tax = taxOf(getSettings(this.db));
    const cap = maxPayoutCents(getSettings(this.db));
    const wins: Row[] = [];
    tx(this.db, () => {
      const r = one(this.db, "SELECT * FROM virtual_rounds WHERE id = ? AND status != 'done'", roundId);
      if (!r) return;
      const matches = new Map(all(this.db, 'SELECT * FROM virtual_matches WHERE round_id = ?', roundId).map((m) => [m.id as number, m]));
      for (const b of all(this.db, "SELECT * FROM virtual_bets WHERE round_id = ? AND status = 'open'", roundId)) {
        const sels = JSON.parse(b.selections) as (VSelection & { odds: number })[];
        const won = sels.every((s) => {
          const m = matches.get(s.matchId);
          return m ? selectionWon(s.market, s.pick, m.home_score, m.away_score) : false;
        });
        if (won) {
          const p = computePayout(b.stake, b.total_odds, tax, cap);
          run(this.db, "UPDATE virtual_bets SET status = 'won', payout = ?, wht = ?, settled_at = ? WHERE id = ?", p.payout, p.wht, now, b.id);
          post(this.db, b.user_id, p.payout, 'virtual_payout', `virtual:${b.id}`, `Virtual football bet #${b.id} won`, now);
          wins.push({ ...b, payout: p.payout });
        } else {
          run(this.db, "UPDATE virtual_bets SET status = 'lost', settled_at = ? WHERE id = ?", now, b.id);
        }
      }
      run(this.db, "UPDATE virtual_rounds SET status = 'done' WHERE id = ?", roundId);
    });
    for (const w of wins) {
      notify(this.db, w.user_id, { kind: 'bet', title: 'Virtual bet won', body: `Your virtual football bet #${w.id} won ${formatKES(w.payout)}.`, link: '/virtuals', event: 'bet_won' }, now);
    }
  }

  private roundDTO(r: Row, now: number) {
    const status = r.status === 'open' && r.kickoff_at <= now ? 'playing' : (r.status as string);
    const revealed = status !== 'open'; // results only once betting has closed
    const matches = all(this.db, 'SELECT * FROM virtual_matches WHERE round_id = ? ORDER BY idx', r.id).map((m) => ({
      id: m.id as number, idx: m.idx as number, home: m.home as string, away: m.away as string,
      homeShort: byName.get(m.home)?.short ?? '', awayShort: byName.get(m.away)?.short ?? '',
      odds: JSON.parse(m.odds) as VOdds,
      goals: revealed ? (JSON.parse(m.goals) as VGoal[]) : null,
      homeScore: revealed ? (m.home_score as number) : null,
      awayScore: revealed ? (m.away_score as number) : null,
    }));
    return {
      id: r.id as number, kickoffAt: r.kickoff_at as number, endsAt: r.ends_at as number, status,
      seedHash: r.seed_hash as string, serverSeed: status === 'done' ? (r.server_seed as string) : null, matches,
    };
  }

  /** Recent results, the round in play, and the rounds open for betting. */
  overview(now = Date.now()) {
    const rows = [
      ...all(this.db, "SELECT * FROM virtual_rounds WHERE status = 'done' ORDER BY kickoff_at DESC LIMIT 3").reverse(),
      ...all(this.db, "SELECT * FROM virtual_rounds WHERE status != 'done' ORDER BY kickoff_at LIMIT 4"),
    ];
    return {
      enabled: getSettings(this.db).virtualsEnabled,
      serverNow: now,
      roundMs: this.roundMs,
      playMs: this.playMs,
      league: 'EchoStake Virtual League',
      rounds: rows.map((r) => this.roundDTO(r, now)),
    };
  }

  round(id: number, now = Date.now()) {
    const r = one(this.db, 'SELECT * FROM virtual_rounds WHERE id = ?', id);
    if (!r) throw notFound('Round not found');
    return this.roundDTO(r, now);
  }

  placeBet(userId: number, input: { roundId: number; selections: VSelection[]; stake: number; idempotencyKey: string }, now = Date.now()) {
    const user = getActiveUser(this.db, userId);
    assertNotExcluded(user, now);
    const s = getSettings(this.db);
    if (!s.sportsbookEnabled) throw forbidden(SPORTSBOOK_OFF.code, SPORTSBOOK_OFF.message);
    if (!s.virtualsEnabled) throw forbidden('VIRTUALS_PAUSED', 'Virtual football is temporarily unavailable');
    const existing = one(this.db, 'SELECT id FROM virtual_bets WHERE user_id = ? AND idempotency_key = ?', userId, input.idempotencyKey);
    if (existing) return this.betDTO(existing.id);
    if (!Number.isInteger(input.stake) || input.stake < s.minStakeKes || input.stake > s.maxStakeKes) {
      throw badRequest('INVALID_STAKE', `Stake between KES ${s.minStakeKes} and KES ${s.maxStakeKes.toLocaleString()}`);
    }
    const r = one(this.db, 'SELECT * FROM virtual_rounds WHERE id = ?', input.roundId);
    if (!r) throw notFound('Round not found');
    if (r.status !== 'open' || r.kickoff_at <= now) throw conflict('BETTING_CLOSED', 'This round has kicked off. Bet on the next one.');
    if (!input.selections.length || input.selections.length > VIRTUAL_LIMITS.maxSelections) {
      throw badRequest('INVALID_SELECTIONS', `Pick between 1 and ${VIRTUAL_LIMITS.maxSelections} selections`);
    }
    const matches = new Map(all(this.db, 'SELECT * FROM virtual_matches WHERE round_id = ?', r.id).map((m) => [m.id as number, m]));
    const seen = new Set<number>();
    const priced = input.selections.map((sel) => {
      const m = matches.get(sel.matchId);
      if (!m) throw badRequest('INVALID_SELECTION', 'That match is not in this round');
      if (seen.has(sel.matchId)) throw badRequest('SAME_MATCH', 'Only one pick per match');
      seen.add(sel.matchId);
      const odds = (JSON.parse(m.odds) as Record<string, Record<string, number>>)[sel.market]?.[sel.pick];
      if (!odds) throw badRequest('INVALID_SELECTION', 'Unknown market or pick');
      return { matchId: sel.matchId, market: sel.market, pick: sel.pick, odds };
    });
    const totalOdds = round2(priced.reduce((a, p) => a * p.odds, 1));
    const stake = toCents(input.stake);
    const p = computePayout(stake, totalOdds, taxOf(s), maxPayoutCents(s));
    const id = tx(this.db, () => {
      if (balance(this.db, userId) < stake) throw badRequest('INSUFFICIENT_FUNDS', 'Insufficient balance. Please deposit.');
      const { id } = run(
        this.db,
        'INSERT INTO virtual_bets (user_id, round_id, selections, stake, excise, total_odds, potential_win, idempotency_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        userId, r.id, JSON.stringify(priced), stake, p.excise, totalOdds, p.payout, input.idempotencyKey, now,
      );
      post(this.db, userId, -stake, 'virtual_stake', `virtual:${id}`, `Virtual football bet #${id} stake`, now);
      return id;
    });
    return this.betDTO(id);
  }

  betDTO(id: number) {
    const b = one(this.db, 'SELECT b.*, r.kickoff_at, r.status AS round_status FROM virtual_bets b JOIN virtual_rounds r ON r.id = b.round_id WHERE b.id = ?', id)!;
    const sels = JSON.parse(b.selections) as (VSelection & { odds: number })[];
    const done = b.round_status === 'done';
    const matches = new Map(all(this.db, 'SELECT * FROM virtual_matches WHERE round_id = ?', b.round_id).map((m) => [m.id as number, m]));
    return {
      id: b.id as number, roundId: b.round_id as number, kickoffAt: b.kickoff_at as number, status: b.status as string,
      stake: b.stake as number, excise: b.excise as number, totalOdds: b.total_odds as number,
      potentialWin: b.potential_win as number, payout: b.payout as number, createdAt: b.created_at as number,
      selections: sels.map((s) => {
        const m = matches.get(s.matchId);
        return {
          ...s, home: m?.home ?? '', away: m?.away ?? '',
          score: done && m ? `${m.home_score}-${m.away_score}` : null,
          won: done && m ? selectionWon(s.market, s.pick, m.home_score, m.away_score) : null,
        };
      }),
    };
  }

  myBets(userId: number, limit = 30) {
    return all(this.db, 'SELECT id FROM virtual_bets WHERE user_id = ? ORDER BY id DESC LIMIT ?', userId, limit).map((b) => this.betDTO(b.id));
  }
}
